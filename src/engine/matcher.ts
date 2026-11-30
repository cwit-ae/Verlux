/**
 * Core matching engine — orchestrates tokenization, normalization,
 * transliteration, fuzzy matching, and phrase detection.
 */

import type {
  DictionaryEntry,
  DetectionResult,
  ResolvedConfig,
  Severity,
  PhraseEntry,
} from '../types.js';
import {
  normalize,
  normalizeVariants,
  unicodeFold,
  looksLikeCode,
  coreLength,
  isHexBlob,
  hasEdgeDigits,
} from './normalizer.js';
import { tokenize, phraseWindows, Token } from './tokenizer.js';
import { bestFuzzyMatch } from './fuzzy.js';
import {
  transliterate,
  hasDevanagari,
  devanagariToLatinVariants,
  foldTokenForPhrase,
} from './transliterator.js';
import { isClearedByContext, isPartOfKnownName } from './word-context.js';
import { AhoCorasick } from './aho-corasick.js';
import { COMPOUND_WORDS } from '../dictionaries/compound-words.js';
import {
  expandContractions,
  hasPhraseContext,
  compilePhraseContext,
  violatesPhraseContext,
  CompiledPhraseContext,
  PhraseToken,
} from './phrase-context.js';

/**
 * Internal safelist, keyed by the language in which the surface form is a
 * legitimate word. A bucket is active only when that language's dictionary is
 * loaded, so a word can be safe in one language and still flagged in another:
 * `con` is an everyday English noun but a high-severity French insult, and
 * `bite` is an everyday English verb but the French word for a penis. Under
 * the default all-languages config every bucket is active and the effective
 * safelist is the union — identical to the flat set this replaced. Scoping
 * detection (`languages: ['fr']`) drops the `en` bucket and restores French
 * detection of those words.
 *
 * Keying rule: a word belongs to the bucket(s) where it is INNOCENT, not the
 * bucket whose dictionary produces the false match. Entries that are innocent
 * everywhere — acronyms, brands, proper nouns — go in `*`, which is always
 * active.
 */
const NEUTRAL_SAFE_WORDS: readonly string[] = [
  // ── 3-letter abbreviation collisions via aggressive-collapse ──
  // `normalizeVariants` collapses runs of repeated chars to one, so a 3-char
  // input like `bcc` produces the variant `bc` — which is registered as an
  // alias of the Hindi-Latin slur `bhenchod`. Same trap exists for several
  // other 2-char aliases in other languages. Safelist the real-world benign
  // 3-char abbreviations so they aren't flagged via the collapsed variant.
  'bcc',           // email blind-carbon-copy field (alias `bc` → bhenchod)
  'bbc',           // British Broadcasting Corp. (alias `bc` → bhenchod)
  'mcc',           // Marylebone Cricket Club / Mission Control Center (alias `mc` → madarchod)
  'mmc',           // MultiMediaCard / Marketing Mix Modeling (alias `mc` → madarchod)
  'pdd',           // Pervasive Developmental Disorder (alias `pd` → pédé)
  'ppd',           // Postpartum Depression / pre-paid (alias `pd` → pédé)
  'hhs',           // US Health & Human Services (alias `hs` → hurensohn)
  'hss',           // Hospital for Special Surgery (alias `hs` → hurensohn)
  'mff',           // common acronym (alias `mf` → motherfucker)
  'mmf',           // common acronym (alias `mf` → motherfucker)
  'bjj',           // Brazilian Jiu-Jitsu (alias `bj` → blowjob)
  'hjj',           // initials/abbreviation (alias `hj` → handjob)

  // ── Exact-alias collisions with brand / tech / biology / engineering terms ──
  // These are aliases of slur/profanity entries whose benign meaning dominates
  // in normal professional or descriptive text. The canonical slur form is left
  // detectable; only the colliding alias spelling is excused.
  'mongo',     // MongoDB shorthand (alias of `mongoloid`)
  'coke',      // Coca-Cola / soft drink (alias of `cocaine`)
  'heron',     // bird species (alias of `heroin`)
  'nike',      // Nike brand (alias of French `niquer`)
  'dike',      // civil-engineering / geological term for an embankment or rock intrusion (alias of `dyke`)
  'pouf',      // upholstered footstool / furniture term (alias of `poofter`)
  'rand',      // C `rand()` / South African Rand currency / Ayn Rand / RAND Corp (alias of Hindi `randi`)
  'rands',     // plural — Rand currency, RAND staff
  'wang',      // Wang — extremely common Chinese surname (~95M people); also Wang Computer, Vera Wang, Wang Wei. The mild slang sense (severity:low) is dwarfed by surname use.
  'wangs',     // plural / possessive form of the surname
  'dikshit',   // Indian surname, one edit from `dipshit` (fuzzy similarity 0.857)
  'dishit',    // Indian given name, also one edit from `dipshit`
  // Names that contain `porn`, or collapse onto it ("Poornima" → "pornima").
  'sporn', 'poornima',
  'dolcetto',  // Italian wine, one edit from `dolcett`
];

const EN_SAFE_WORDS: readonly string[] = [
  // Close to "vagina"
  'vaginal', 'vaginally',
  // Close to "penis"
  'penile', 'penal', 'penalty', 'peninsula', 'peninsular',
  // Close to "anal"
  'analysis', 'analyst', 'analytical', 'analogue', 'analog', 'analgesic', 'analgesia',
  'canal', 'banal', 'analog', 'national', 'international', 'finale', 'journal',
  // Close to "boner"
  'owner', 'loner', 'donor',
  // Close to "erotic"
  'neurotic', 'patriotic', 'chaotic', 'exotic', 'robotic', 'hypnotic',
  // Close to "horny"
  'thorny', 'corny',
  // Close to "snatch"
  'match', 'batch', 'catch', 'hatch', 'latch', 'patch', 'thatch',
  // Close to "grope"
  'rope', 'europe', 'trope',
  // Close to "spunk"
  'bunk', 'dunk', 'funk', 'junk', 'punk', 'trunk', 'skunk',
  // Close to "hooker"
  'cooker', 'booker', 'looker',
  // Close to "bloody"
  'blood', 'blooding', 'bloodline',
  // Close to "bugger"
  'bigger', 'digger', 'trigger', 'logger',
  // Close to "tosser"
  'closer', 'loser', 'poser',
  // Close to "wang"
  'twang', 'slang', 'gang', 'bang',
  // Close to "poo"
  'pool', 'poor', 'proof', 'poodle',
  // Close to "bum"
  'bump', 'plumber', 'humble', 'bumble', 'album', 'column',
  // Close to "rape"
  'drape', 'grape', 'scrape', 'grapefruit',
  // Close to "cum"
  'cumulative', 'cumulus', 'succumb',
  // Close to "cock"
  'cockatoo', 'cockle', 'cockney', 'cockerel', 'cockpit', 'cocktail', 'peacock',
  // Close to "ass"
  'assassin', 'assault', 'assay', 'assemble', 'assert', 'assess', 'assign', 'assist', 'associate',
  // Close to "hell"
  'hello', 'shell', 'hellenic',
  // Close to "dick"
  'dickens', 'dickenson', 'dickinson',
  // Close to "fagging" (slur) — one-edit collisions at similarity 0.857-0.875
  'flag', 'flags', 'flagged', 'flagging',
  'frag', 'frags', 'fragged', 'fragging',
  // Close to "shagging" — one-edit collisions at similarity 0.857-0.875
  'sagging', 'sagged', 'sag', 'sags', 'saggy',
  'snag', 'snags', 'snagged', 'snagging',
  'slag', 'slags', 'slagged', 'slagging',
  'stag', 'stags', 'stagging',
  'swag', 'swagging',
  // Close to "shit" — "sheet" is everyday English (bedsheet, spreadsheet, etc.)
  'sheet', 'sheets',
  // Close to "shitter/shitting/shitters/shittings" — one-edit collisions at similarity 0.857-0.875
  'sit', 'sits', 'sitter', 'sitters', 'sitting', 'sittings',
  'skit', 'skits', 'skitter', 'skitters',
  'slit', 'slits', 'slitter', 'slitting',
  'spit', 'spits', 'spitter', 'spitters', 'spitting',
  'shifter', 'shifters', 'shifting', 'shiftings', 'shiftiest',
  'shutting', 'shirting', 'shirtings', 'shirtiest',
  // Close to "fisting" — one-edit collisions (all very common English)
  'fasting', 'fishing', 'fitting', 'foisting', 'phishing',
  // Close to "shagger" — one-edit collisions
  'stagger', 'swagger', 'shaggier',
  // Close to "strangle" — "strange" is among the most common English words
  'strange', 'straggle',
  // Close to "cracker" — "cracked" is very common
  'cracked', 'cranker',
  // Close to "bollocks" — "bullocks" is real (castrated bulls)
  'bullocks', 'ballocks',
  // Close to "bondage" — medical term
  'bandage', 'bandages',
  // Close to "bastard" — "bustard" is a bird; "bastardy" is legal term
  'bustard', 'bustards', 'bastardy',
  // Close to "bullshit" — "bullshot" is a cocktail
  'bullshot',
  // Close to "bugger" — "buggier" is adj form of buggy
  'buggier',
  // Close to "behead" — "bedhead" is a hairstyle
  'bedhead',
  // Close to "groomer" — "groomed" is extremely common
  'groomed',
  // Close to "inferior" — "interior" is very common
  'interior', 'interiors',
  // Close to "revolting" — "revolving" is very common
  'revolving',
  // Close to "scammer" — "scammed" is common
  'scammed',
  // Close to "shitload" — "shipload" is a real word
  'shipload',
  // Close to "tribadism" — "tribalism" is very common
  'tribalism',
  // Close to "blumpkin" — "bumpkin" is common
  'bumpkin', 'bumpkins',
  // Close to "tranny" — "tyranny" is very common
  'tyranny',
  // Close to "fagging" — "fogging" is event/industrial term
  'fogging',
  // Close to "frotting" — many common everyday words
  'fretting', 'fritting', 'fronting', 'frosting', 'frothing',
  // Close to "willies" — "wellies" (Wellington boots), "wallies" (British slang for idiots)
  'wellies', 'wallies', 'willie',
  // Close to "savages" — "salvages" is a business term
  'salvages',
  // Close to "jackass" — "jackals" is an animal
  'jackals',
  // Close to "shithole" — "shothole" is a mining/drilling term
  'shothole',
  // Close to "goatfucker" — "goatsucker" is a bird (nightjar)
  'goatsucker',
  // Close to "sickening" — "slickening" is a geological term
  'slickening',
  // Close to "splooge" — "splodge" is British for splotch
  'splodge',
  // Close to "raghead" — "rawhead" is folklore (goblin)
  'rawhead',
  // Close to "fingering" — "fingerling" is a baby fish / small potato
  'fingerling', 'fingerlings',
  // Close to "shitters" — "slitters" is a cutting tool
  'slitters',
  // Close to "cripple" — the verb form "cripples" is common in business/news
  // ("cripples the economy"). Also "crimple" (to crumple), "crippler" (rare).
  'cripples',
  // Close to "shibari" — "shikari" is Indian English for hunter
  'shikari',
  // Close to "tribadism" — "triadism" is a music-theory term
  'triadism',
  // Close to "tit"
  'titanic', 'titan', 'titrate', 'titbit',
  // Close to "damn"
  'damage', 'damp',
  // Close to "kill"
  'skill', 'kiln', 'kilt', 'killjoy', 'skilled',
  // Medical/educational
  'breast', 'breastplate', 'breaststroke', 'breastfeeding',
  'intercourse', 'erection', 'orgasm', 'organism', 'organist',
  'sexual', 'sexuality', 'sexennial', 'sexagenarian',
  'testicle', 'testicular',
  // Close to "murder" (business context)
  'murmur',
  // Close to "moron"
  'mormon',
  // Close to "stab" (business context)
  'stable', 'stability', 'establish', 'established',
  // NOTE: "fraud"/"scam"/"scammer"/"thief"/"crook" are NO LONGER dictionary
  // entries — they name the subject of support calls and are not treated as
  // profanity. The safewords below stay as defensive coverage for benign words
  // that used to fuzzy-collide with the removed "scam"/"scammer" spellings.
  // Close to "scam"
  'scanner', 'scanning',
  // Close to "scammer" (one-edit collisions at similarity 0.857)
  'spammer', 'spammers', 'spamming',
  'scamper', 'scampered', 'scampering', 'scampers',
  'slammer', 'slammers',
  'stammer', 'stammered', 'stammering', 'stammers',
  // Close to "shitter" (one-edit collisions at similarity 0.857)
  'shatter', 'shattered', 'shattering', 'shatters',
  'shutter', 'shuttered', 'shuttering', 'shutters',
  'shotter',
  // Close to "twink"
  'twinkle', 'twinkled', 'twinkles', 'twinkling',
  // Close to "loser"
  'closer', 'closure',
  // Close to "fool"
  'pool', 'tool', 'cool', 'spool',
  // Close to "creep"
  'creek',
  // Close to "slaughter"
  'laughter',
  // Close to "lynch"
  'lynchburg', 'lynchpin',
  // Close to "fuck" — common 1-edit and l33t-decode collisions
  'duck', 'ducks', 'ducked', 'ducking', 'duckling', 'ducklings',
  'luck', 'lucks', 'lucky', 'luckily', 'luckier', 'luckiest',
  'muck', 'mucks', 'mucky', 'mucked', 'mucking',
  'puck', 'pucks',
  'buck', 'bucks', 'bucked', 'bucking', 'buckle', 'buckles',
  'tuck', 'tucks', 'tucked', 'tucker', 'tucking',
  'yuck', 'yucks', 'yucky',
  'chuck', 'chucks', 'chucked', 'chucking',
  'pluck', 'plucks', 'plucked', 'plucky', 'plucking',
  'cluck', 'clucks', 'clucked', 'clucking',
  'truck', 'trucks', 'trucked', 'trucker', 'trucking',
  'shuck', 'shucks', 'shucked', 'shucking',
  'stuck', 'struck',
  'fuel', 'fuels', 'fueled', 'fueling', 'fueller',
  'full', 'fully', 'fullness',
  'fund', 'funds', 'funded', 'funder', 'funding',
  'fuse', 'fuses', 'fused', 'fusing', 'fusion',
  'fuzz', 'fuzzy', 'fuzzier',
  // Close to "fucking" — 1-sub at first char, very common -ing words
  'ducking', 'mucking', 'tucking', 'bucking', 'lucking',
  'chucking', 'plucking', 'clucking', 'trucking', 'shucking',
  // Close to "bitch" — 1-sub at first char, common everyday words
  'ditch', 'ditches', 'ditched', 'ditching',
  'pitch', 'pitches', 'pitched', 'pitcher', 'pitchers', 'pitching',
  'hitch', 'hitches', 'hitched', 'hitching', 'hitchhike',
  'witch', 'witches', 'witchy', 'witching', 'witchcraft',
  'stitch', 'stitches', 'stitched', 'stitching',
  'birch', 'birches',
  'fitch',
  // Close to "bitching"/"bitchy" — -ing/-y forms
  'pitchy', 'witchy', 'itchy',
  // Close to "crap" — common 1-edit consonant swaps
  'crab', 'crabs', 'crabby', 'crabbier',
  'trap', 'traps', 'trapped', 'trapper', 'trapping',
  'wrap', 'wraps', 'wrapped', 'wrapper', 'wrapping',
  'carp', 'carps', 'carping',
  'scrap', 'scraps', 'scrapped', 'scrappy', 'scrapping',
  'cramp', 'cramps', 'cramped', 'cramping',
  'chap', 'chaps', 'chapped',
  'clap', 'claps', 'clapped', 'clapping', 'clapper',
  // Close to "crappy" — common -y adjectives
  'snappy', 'sloppy', 'choppy',
  // Close to "piss" — 1-sub neighbours; "pissed/pisser" -> passed/kisser etc.
  'pass', 'passes', 'passed', 'passer', 'passing', 'passport',
  'miss', 'misses', 'missed', 'missing', 'mission',
  'kiss', 'kisses', 'kissed', 'kisser', 'kissing',
  'boss', 'bosses', 'bossed', 'bossing', 'bossy',
  'bass', 'basses',
  'hiss', 'hisses', 'hissed', 'hissing',
  'fuss', 'fussed', 'fussing', 'fussy',
  // Close to "whore" — 1-sub/1-insert neighbours
  'where', 'whose', 'whole', 'while',
  'shore', 'shores', 'shored',
  'snore', 'snores', 'snored', 'snoring',
  'swore',
  'chore', 'chores',
  // ("whored" intentionally NOT safelisted — it is the verb form of "whore")
  // Close to "slut" — 1-sub neighbours; "slot/shut/salt"
  'slot', 'slots', 'slotted', 'slotting',
  'slat', 'slats', 'slatted',
  'shut', 'shuts', 'shutting',
  'salt', 'salts', 'salted', 'salting', 'salty',
  // Close to "slutty" — 1-sub at pos 1
  'snotty', 'spotty', 'slatty',
  // Close to "prick" — 1-sub at first char
  'brick', 'bricks', 'bricked', 'bricking',
  'trick', 'tricks', 'tricked', 'tricky', 'trickster',
  'crick', 'cricks',
  // Close to "wanker" — 1-sub at first char (banker/hanker/tanker)
  'banker', 'bankers', 'banking', 'banked',
  'hanker', 'hankered', 'hankering',
  'tanker', 'tankers',
  'yanker',
  // Close to "fart" — 1-sub at first char (cart/dart/mart/part/tart)
  'cart', 'carts', 'carted', 'carting', 'carter',
  'dart', 'darts', 'darted', 'darting',
  'mart', 'marts',
  'part', 'parts', 'parted', 'parting', 'partly', 'partner',
  'tart', 'tarts', 'tartly',
  'hart', 'harts',
  'wart', 'warts', 'warty',
  // Close to "turd" — 1-sub at last char or first char
  'turf', 'turfs', 'turfy',
  'turn', 'turns', 'turned', 'turning', 'turner',
  'curd', 'curds',
  // Close to "boob" — 1-sub at last char (book/boom/boon/boot)
  'book', 'books', 'booked', 'booking',
  'boom', 'booms', 'boomed', 'booming',
  'boon', 'boons',
  'boot', 'boots', 'booted', 'booting',
  'boor', 'boors', 'boorish',
  // Close to "swine" — 1-sub at first char (spine/shine/twine/whine)
  'spine', 'spines', 'spinal',
  'shine', 'shines', 'shined', 'shining', 'shiny',
  'twine', 'twines', 'twined', 'twining',
  'whine', 'whines', 'whined', 'whining', 'whiny',
  'wine', 'wines',
  'shrine', 'shrines',
  // Close to "dumb" — 1-sub at last char or 1-sub at first
  'dump', 'dumps', 'dumped', 'dumping', 'dumpster',
  'thumb', 'thumbs', 'thumbed',
  'drum', 'drums', 'drummed', 'drumming', 'drummer',
  'numb', 'numbed', 'numbing', 'number',
  'crumb', 'crumbs', 'crumbly',
  // Close to "filth" — 1-sub neighbours (fifth/faith/filch)
  'fifth', 'fifths',
  'faith', 'faiths', 'faithful',
  'filch', 'filched', 'filching',
  // Close to "maggot" — "magnet" is 1-sub g→n? actually 2 edits; safelist anyway
  'magnet', 'magnets', 'magnetic',
  // Close to "vermin" — "vermil" rare; "termini" 2 edits; safelist plurals only
  // (skip — no safe near-neighbours common enough to safelist)
  // Close to "pansy" — "pansies" only; "patsy" is 1-sub n→t
  'patsy', 'patsies', 'pansies',
  // Close to "tramp" — "trump/tramps/tromp" — keep "trump" safelisted (proper noun usage)
  'trump', 'trumps', 'trumped', 'trumping', 'trumpet',
  'tromp', 'tromped',
  // Close to "scum" — "scud/scud-" weather term; "scuff/scull"
  'scud', 'scuds',
  'scuff', 'scuffs', 'scuffed', 'scuffing',
  'scull', 'sculls', 'sculling',
  // Close to "moron" — "matron" 2 edits; "mormon" already; add "macron/marlon"
  'macron', 'macrons',
  // Close to "loser" / "fool" — already covered
  // Close to "creep" — "creel" rare; "crepe" 1-sub p→p... already covered with creek
  'crepe', 'crepes',
  // Close to "smut" — "snug/snub/smug"
  'smug', 'smugly', 'smugness',
  'snug', 'snugly', 'snugger',
  'snub', 'snubs', 'snubbed',
  // Close to "knob" — "snob/knot/know/knew"
  'snob', 'snobs', 'snobby',
  'knot', 'knots', 'knotted', 'knotting',
  // Close to "feck" — "fec" not English; "deck/heck/neck/peck"
  'deck', 'decks', 'decked', 'decking',
  'heck',
  'neck', 'necks', 'necked', 'necking',
  'peck', 'pecks', 'pecked', 'pecking',
  // Close to "puto" (Spanish) — handled in Spanish section; English "puto" rare
  // Close to "cuck" — "cock" already in dict; "buck/duck/luck/muck/puck/tuck" already above
  // Close to "porn" — "pork/porn/pore/born/corn/horn/morn/torn/worn"
  'pork', 'porks', 'porky',
  'pore', 'pores', 'pored', 'poring',
  'born',
  'corn', 'corns', 'corny', 'corner',
  'horn', 'horns', 'horned', 'hornet',
  'morn', 'morns',
  'torn',
  'worn',
  // Close to "rape" — already covered with drape/grape/scrape; add "ripe/rope/rare/race/rage/rate"
  'ripe', 'riper', 'ripest', 'ripen',
  'rage', 'raged', 'rages', 'raging',
  'rare', 'rarer', 'rarely',
  'race', 'races', 'raced', 'racing', 'racer',
  'rate', 'rates', 'rated', 'rating',
  'rave', 'raves', 'raved', 'raving',
  // Close to "rapist" — common: "racist" (different slur, IS flagged elsewhere), "rapids", "tapist"
  'rapids',
  // Close to "molest" — "modest/modesty/forest/locust/honest"
  'modest', 'modestly', 'modesty',
  'forest', 'forests', 'forester',
  'honest', 'honestly', 'honesty',
  // Close to "stab" — already covered with stable/stability/establish; add "stag" (already), "scab"
  'scab', 'scabs', 'scabbed',
  // Close to "kill" — already covered
  // Hajj / haji family — pilgrimage terms, the honorific for one who has
  // performed Hajj, and a very common given name and form of address. No
  // dictionary entry exists for any of these; safelisted as defense-in-depth
  // so fuzzy matching cannot pull them onto a neighbouring entry.
  'hajj', 'hajji', 'hadj', 'hadji', 'haji', 'hajis', 'hajjis',
  'haiku', 'haikus',
  // Close to "incel" — "uncle/intel/install"
  'uncle', 'uncles',
  'intel',
  // ── Aggressive-collapse / partial-match collisions on benign English words ──
  // `rapping` → aggressive-collapse `pp`→`p` produces `raping`, an alias of
  // `rape` (threat/high). False-positive volume in any text mentioning rap
  // music is enormous. Same family — `rapped`, `rappers`, `rapper` — kept
  // safe defensively against future alias additions.
  'rapping', 'rapped', 'rapper', 'rappers',
  // `twink` is `allowPartialMatch: true`, so it Aho-Corasick-hits inside
  // benign adjectives. `twinkle/twinkled/twinkles/twinkling` are already
  // safelisted above; `twinkly` and its superlative were missed.
  'twinkly', 'twinkliest',
  // `savaged` fuzzy-matches `savages` (slur/high) at 1 edit, similarity 0.86.
  // Common past-tense verb — "the storm savaged the coast".
  'savaged',
  // `toolbar` fuzzy-matches `toolbag` (insult/low) at 1 edit (r↔g),
  // similarity 0.857 — ubiquitous UI term.
  'toolbar', 'toolbars',
  // The transliterator's Hindi-romanization vowel fold `oo → u` is applied
  // to all Latin input (transliterator.ts), so `smooth` yields the variant
  // `smut`, which exact-matches the English `smut` entry. The fold is
  // needed for genuine Hindi-Latin variants (e.g. `choot`→`chut`), so
  // excuse the specific benign English word rather than narrow the fold.
  'smooth', 'smoothly', 'smoothie', 'smoothies', 'smoothing',
  // ── Aggressive-normalization collisions surfaced by audit-all-fp.js ──
  // Repeated-letter collapse (`oo→o`, `ee→e`) and vowel folds map these
  // everyday English words onto short profanity roots/aliases. Highest
  // impact: `cook`/`kook` collapse to `cok` (alias of `cock`, severity
  // HIGH) — flagging ordinary cooking text as severe profanity. The
  // collapse/fold rules are load-bearing for obfuscation detection, so
  // excuse the benign words rather than weaken normalization.
  'cook', 'cooks', 'cooked', 'cooking', 'cookout', 'cookouts',
  'cookbook', 'cookbooks', 'cookery', 'cookware', 'cookoff', 'cookoffs',
  'kook', 'kooks', 'kooky', 'kookier', 'kookiest', 'kookaburra', 'kookaburras',
  'hail', 'hails', 'hailed', 'hailing', 'hailstorm', 'hailstorms', 'hailstone', 'hailstones',
  'heel', 'heels', 'heeled', 'heeling',
  'shale', 'shales', 'shaley', 'shaly',
  'brawler', 'brawlers',
  'booboo', 'booboos',

  // ── Benign English words surfaced by scripts/audit-fuzzy-fp.js ──
  // Each is a real, never-profane word that fuzzy-matches a dictionary
  // entry at 1 edit (similarity ≥ 0.85). The canonical profane form and
  // its own inflections remain detectable; only the innocent look-alike
  // spelling is excused.
  'aspirate', 'aspirated', 'aspirates', 'aspirating', 'aspiration', // ≠ asspirate (medical/phonetics)
  'creatin', 'creatine',          // ≠ cretin (the supplement / amino acid)
  'pargasite',                    // ≠ parasite (an amphibole mineral)
  'parakite', 'parakites',        // ≠ parasite (kiting term)
  'belled',                       // ≠ bellend (fitted with a bell / past tense of "bell")
  'pithead', 'pitheads',          // ≠ pinhead (top of a mine shaft)
  'revoting',                     // ≠ revolting (to vote again)
  'conchie', 'conchies',          // ≠ coochie (slang for conscientious objector)
  'silkening',                    // ≠ sickening (making silky)
  'inferiors',                    // ≠ inferior (parallels safelisted "interior")
  'eradiate',                     // ≠ eradicate (archaic: to shoot forth like rays)
  'revulsive',                    // ≠ repulsive (medical: a counterirritant)
  'despicably',                   // ≠ despicable (the benign adverb form)
  'poorness', 'poornesses',       // collapse onto "porn" ("porness")
  'degenerated',                  // ≠ degenerate ("the situation degenerated")

  // ── Cross-language collisions: everyday English words that exact-match a
  // NON-English dictionary entry whenever that language is also loaded. These
  // live in the `en` bucket, so scoping detection to the other language
  // (`languages: ['fr']`) drops them and restores detection there.
  // `bite`/`bites` ("a snake bite", "the dog bites") are identical to the
  // French entry `bite` and its plural in `normalized` (fr.ts). Its alias
  // forms `bittes` and `b1te` stay detectable in every config; `bitte` is
  // German for "please" and is excused in DE_SAFE_WORDS.
  'bite', 'bites',
  // `con`/`cons` ("pros and cons", "a con artist") are identical to the French
  // entry `con` (insult/high) and its `normalized` plural (fr.ts). English
  // text mentioning tradeoffs was flagged high-severity on every call.
  'con', 'cons',
  // `sale`/`sales` were an alias of the Hindi-Latin insult `saala` — every
  // promotional message ("50% off sale") flagged medium. The alias is gone
  // from hi-latn.ts; these remain as fuzzy-collision cover.
  'sale', 'sales',
];

const ES_SAFE_WORDS: readonly string[] = [
  // ── Spanish collisions (accent-stripped forms that collide with dictionary) ──
  // "coño" normalizes to "cono" which is also Spanish for "cone"
  'cono', 'conos',
  // "pija" (dick, AR) collides with "pija" meaning posh in some regions; keep flagged (no safe form)
  // "polla" (dick, ES) collides with "pollo" (chicken) — fuzzy threshold already filters this
  'pollo', 'pollos', 'pollito', 'pollita', 'pollera',
  // "culo" (ass) substring of many words — partial match is disabled, these are for fuzzy/raw safety
  'culto', 'oculto', 'circulo', 'círculo', 'ridículo', 'ridiculo', 'vínculo', 'vinculo',
  // "caca" vs "cacao"
  'cacao', 'cacahuete', 'cacatua', 'cacatúa',
  // "pito" (dick, mild) vs "pitón" (python), "pito" is also "whistle"; leave "pito" flagged
  'pitón', 'piton',
  // "tonto" in dict already as low-sev; no collisions worth safelisting
  // "pico" (beak) fuzzy-close to "pito"
  'pico', 'picos',
  // "ano" / "año" — not in dict, no action
];

const FR_SAFE_WORDS: readonly string[] = [
  // ── French collisions ──
  // `con` is a common French root; `allowPartialMatch: false` handles exact
  // lookup, but fuzzy matching can still trip on one-edit neighbours. These
  // are the highest-frequency collisions.
  'concert', 'condition', 'conte', 'conté', 'compte', 'conclu', 'conclusion',
  'conjoint', 'connect', 'connaitre', 'connaître', 'conscient', 'conseil',
  'considere', 'considéré', 'consiste', 'constat', 'construit', 'consulter',
  'contact', 'contenu', 'content', 'continent', 'contre', 'contrôle', 'controle',
  'convaincre', 'convenu', 'conversion', 'convoi', 'coton',
  'bacon', 'balcon', 'flacon', 'garçon', 'garcon', 'melon', 'rançon', 'rancon',
  // `pute` collides with `député`, `réputé`, `amputer`, `dispute`, `computer`
  'depute', 'député', 'deputee', 'députée', 'deputes', 'députés',
  'repute', 'réputé', 'reputation', 'réputation',
  'dispute', 'disputee', 'disputée', 'disputer',
  'compute', 'computer',  // English loanword, common in French tech text
  'ampute', 'amputé', 'amputer', 'amputation',
  // `bite` collides with `habite`, `orbite`, `cohabite`, `exhibé`
  'habite', 'habiter', 'habitent', 'habitat', 'habitation',
  'orbite', 'orbital', 'orbiter',
  'cohabite', 'cohabiter', 'cohabitation',
  'exhibe', 'exhibé', 'exhiber', 'exhibition',
  // NOTE: the English `bite`/`bites` and `con`/`cons` collisions with the
  // French entries live in EN_SAFE_WORDS, not here — keying them `en` is what
  // lets `languages: ['fr']` still detect the French words.
  // `cul` is partial-off so no substring issue, but fuzzy near-miss collisions:
  'culte', 'culto', 'culture', 'cultiver', 'cultivé', 'culturel',
  'calcul', 'calculer', 'circuler', 'circulation',
  // `salope` contains `escalope` (veal cutlet)
  'escalope', 'escalopes',
  // `merde` fuzzy-close to `mercredi`, `merci` — safelist those
  'mercredi', 'merci', 'merlé',
  // `pute` fuzzy-close to `pâte` / `pute` / `peut`
  'peut', 'pâte', 'pate',
  // `bite` fuzzy-close to `boite`, `bète`, `bêtise`
  'boite', 'boîte', 'bête', 'bete', 'bêtise', 'betise',
  // `folle` is intentionally NOT in the dict as a word; "grande folle" is a phrase
  'folle', 'folles',  // extra safety against fuzzy collisions with other entries
];

const DE_SAFE_WORDS: readonly string[] = [
  // ── German collisions ──
  // `arsch` has no major benign compounds; safelist the fuzzy near-misses
  'marsch', 'marschieren', 'forscher', 'forschung',
  // `hure` fuzzy-close to `uhr`, `fuehr`, `gebuehr`
  'uhr', 'uhren', 'gebühr', 'gebuehr', 'gebühren',
  // `fick` fuzzy-close to `dick` (German: "thick/fat", benign), `pick`, `flick`
  'dick',  // German: "thick/fat" — note English `dick` IS flagged via en.ts
  'flick', 'flicken',  // German: "to patch/mend"
  // `nutte` fuzzy-close to `mutter`, `butter`, `futter`, `stutte`
  'mutter', 'butter', 'futter', 'stute',
  // `möse` fuzzy-close to `möge`, `böse`, `rose`, `dose`
  'möge', 'moege', 'böse', 'boese', 'rose', 'dose',
  // `fotze` fuzzy-close to `trotze`, `glotze`
  'trotz', 'glotze',
  // `vögeln` fuzzy-close to `vogel` (bird, singular) — distinct from `vögeln`
  'vogel', 'voegel', 'vögel', 'vogels',
  // `titten` fuzzy-close to `bitten`, `sitten`, `mitten`
  'bitten', 'sitten', 'mitten',
  // `bitte` ("please") is identical to an alias of the French `bite`. Keyed
  // `de`, so `languages: ['fr']` still detects it.
  'bitte',
  // `bumsen` fuzzy-close to `pumpen`, `summen`
  'pumpen', 'summen',
  // `poppen` fuzzy-close to `stoppen`, `hoppen`, `koppen`
  'stoppen', 'stoppt',
  // `wichse` close to `mixe`, `fixe`
  'mixe', 'mixen', 'fixe', 'fixen',
  // `nackt` is NOT in the dict (excluded for FP reasons), but include for safety
  'nackt', 'nackte', 'nackten',
];

/**
 * Everyday romanized Hindi/Urdu words that the phonetic folds collapse onto a
 * profanity root. Keyed to `hi-latn` per the rule above — each is a legitimate
 * HINDI word, so the bucket is active exactly when the caller has said the
 * text may contain Hindi. Scoping to `languages: ['en']` drops it, which is
 * the correct trade: in English-only text `phool` really is a `ph→f`
 * obfuscation of `fool`, the same way `phuck` is of `fuck`.
 *
 * `TRANSLITERATION_LANGUAGE` already stops a Hinglish fold from reaching
 * another language's dictionary. These are the residue it cannot fix —
 * collisions *within* hi-latn, plus one (`phool`) produced by the l33t
 * normalizer rather than the transliterator.
 *
 * Surfaced by `scripts/audit-hinglish-fp.mjs`. Only the exact colliding
 * surface forms are listed: compounds already come out clean
 * (`vidyashaala`, `dharamshala`, `sugandh`, `gandhak`, `phoolon`, `lodhi`)
 * and must not be blanket-safelisted, or a real match hiding inside a longer
 * token would be exempted too.
 */
const HI_LATN_SAFE_WORDS: readonly string[] = [
  // `shaala` (शाला — school, as in paathshaala/vidyashaala) folds sh→s, aa→a
  // onto `sala`, the `normalized` form of the insult `saala`.
  'shaala', 'shala', 'shaalaa', 'shalaa',
  // `chhoot` (छूट — a discount; छूत — contagion) folds chh→ch, oo→u onto the
  // HIGH-severity `chut`. "50% chhoot" is ordinary commercial copy.
  // NOTE: the `chhut` spelling is deliberately NOT safelisted — it is a
  // listed `normalized` form of `chut` in hi-latn.ts, i.e. a real obfuscation.
  'chhoot', 'achhoot',
  // `gandh` (गंध — smell/fragrance) folds dh→d onto `gand`, a `normalized`
  // form of the HIGH-severity `gaand`.
  'gandh',
  // `lodha` — common Indian surname and a major property developer. Folds
  // dh→d onto `loda`, a listed alias of `lund` (HIGH). The genuine slang is
  // spelled `loda`/`lauda`/`lawda`, all of which stay detectable.
  'lodha',
  // `phool` (फूल — flower). The l33t normalizer's `ph→f` sequence rewrites
  // this to English `fool` at Tier 2, so it is not reachable by the
  // transliteration gate.
  'phool', 'phools',
];

/**
 * Safelist buckets by language code. `*` is always active; every other bucket
 * is active only when that language's dictionary is loaded. Adding a language
 * means adding a key — no call-site changes.
 */
const SAFE_WORDS_BY_LANGUAGE: ReadonlyMap<string, readonly string[]> = new Map([
  ['*', NEUTRAL_SAFE_WORDS],
  ['en', EN_SAFE_WORDS],
  ['es', ES_SAFE_WORDS],
  ['fr', FR_SAFE_WORDS],
  ['de', DE_SAFE_WORDS],
  ['hi-latn', HI_LATN_SAFE_WORDS],
]);

/**
 * Collapse the per-language buckets into the flat set used at match time.
 * Called once per index build (which is itself cached per language set), so
 * matching stays a single O(1) Set lookup per token.
 */
export function resolveSafeWords(languages: Iterable<string>): Set<string> {
  const resolved = new Set<string>(NEUTRAL_SAFE_WORDS);
  for (const language of languages) {
    const bucket = SAFE_WORDS_BY_LANGUAGE.get(language);
    if (bucket) {
      for (const word of bucket) resolved.add(word);
    }
  }
  return resolved;
}

const SEVERITY_ORDER: Record<Severity, number> = {
  low: 0,
  medium: 1,
  high: 2,
};

/**
 * Minimum dictionary-key length matchable through a normalization-produced
 * variant. The unified index contains 2-char aliases (`mc`, `bc`, `fk`, `pd`,
 * `hs`, `mf`, `bj`, `hj`) that carry no signal once the surface form has been
 * rewritten: the aggressive repeat-collapse in `normalizeVariants` folds
 * benign acronyms onto them (`mmc`→`mc`, `fkk`→`fk`, `bbcc`→`bc`), and the
 * Hinglish phonetic folds do the same (`bhc`→`bc`). Keys this short therefore
 * match only when the surface form IS the key (Tier 1 exact lookup) or via an
 * explicitly listed obfuscation alias (`m.c`, `b.c.`, `m-c`). This guard
 * closes the whole acronym class structurally; the 3-char abbreviation
 * entries in SAFE_WORDS above remain as defense-in-depth.
 */
const MIN_VARIANT_KEY_LENGTH = 3;

const DIGIT_RE = /[0-9]/;

/**
 * `wordMap` lookup for a key derived from a token. When the token's digits
 * are kept literal (`looksLikeCode`), a key that still contains a digit can
 * only reach the dictionary's l33t aliases (`j4p`, `n1g`, `k0n`) — exactly
 * the reading being withheld — so it is not looked up.
 */
function lookupKey(
  index: DictionaryIndex,
  key: string,
  literalDigits: boolean
): DictionaryEntry | undefined {
  if (literalDigits && DIGIT_RE.test(key)) return undefined;
  return index.wordMap.get(key);
}

/**
 * The only language whose dictionary a transliterated variant may match.
 *
 * `transliterate()` exists for one job: catch Hindi/Urdu abuse written in
 * Roman script, where there is no standard spelling. It gets there with an
 * aggressive phonetic fold — `kh→k`, `bh→b`, `dh→d`, `sh→s`, `th→t`, `ph→f`,
 * `ai→e`, `oo→u`, `ee→i` — applied cumulatively. That is the right trade for
 * `bhenchod`, which users spell a dozen ways, but the output is a heavily
 * lossy skeleton, and feeding it to the *unified* index (every loaded
 * language at once) meant any word sharing that skeleton with any entry in
 * any language produced a hit.
 *
 * The result was a steady stream of high-severity false positives on
 * everyday, entirely non-Hindi words:
 *
 *   pushy  → (sh→s)          → `pusy`  → English `pussy`   HIGH
 *   nigh   → (gh→g)          → `nig`   → English `nigger`  HIGH
 *   dikhai → (kh→k, ai→e)    → `dike`  → English `dyke`    HIGH
 *   theta  → (th→t)          → `teta`  → Spanish `tetas`
 *   jeez   → (ee→i)          → `jiz`   → English `jizz`
 *   cools  → (oo→u)          → `culs`  → French  `cul`
 *
 * Scoping the tier to hi-latn closes the class at the source rather than
 * safelisting each casualty. It costs nothing: every other language's
 * surface forms are already reachable through Tier 1 (exact) and Tier 2
 * (`normalizeVariants`) — asserted differentially in
 * `tests/transliteration-scope.test.ts` ("adds no coverage of its own over
 * any dictionary surface form") and audited by
 * `scripts/audit-hinglish-fp.mjs`.
 */
const TRANSLITERATION_LANGUAGE = 'hi-latn';

/**
 * The `phrasesByTransliterated` key contribution of a single word: romanized,
 * then phonetically folded.
 *
 * Per WORD rather than per phrase so that the match side can fold each token
 * once and reuse it across every overlapping n-gram window it appears in —
 * re-folding per window made the phrase tier by far the most expensive stage
 * in `detect()`. Sound because `normalize` strips the spaces anyway, so no
 * fold ever spanned a word boundary.
 *
 * Deliberately does NOT run `normalize`. This tier exists for spelling
 * variance in Hinglish, not obfuscation: l33t and separator tricks are
 * already handled by `phrasesByNormalized`, which is consulted first on the
 * same window. Running it here too doubled the per-token cost of every
 * `detect()` call to buy only the l33t-inside-a-nonstandard-romanization
 * combination.
 */
function foldPhraseWord(word: string): string {
  return foldTokenForPhrase(word);
}

/** Join per-word keys. Both sides build the key this way. */
function joinPhraseKey(parts: string[]): string {
  return parts.join('');
}

const COMBINING_MARKS_RE = /\p{M}/gu;

function plainWordKey(word: string): string {
  return word.toLowerCase().normalize('NFD').replace(COMBINING_MARKS_RE, '');
}

/**
 * How a phrase's context words (`notFollowedBy`, `notPrecededBy`) are compared
 * with the words around a match. Hinglish compares through the same
 * phonetic fold its phrases are matched with, so `meri`, `meree` and `मेरी`
 * are one word; every other language compares case- and accent-insensitively.
 */
function phraseWordKey(language: string): (word: string) => string {
  return language === TRANSLITERATION_LANGUAGE ? foldPhraseWord : plainWordKey;
}

/**
 * Whether a Devanagari token is exempted by way of its romanization.
 *
 * Both safelists — the internal one and the caller's `whitelist` — are keyed
 * by surface form, so they only ever saw Latin spellings. A Devanagari token
 * reaches the dictionary through `devanagariToLatin`, which means the word
 * that gets matched is the romanization while the word that gets checked
 * against the safelist is the original script — and the check silently missed
 * every time. गंध ("smell") romanizes to `gandh`, which IS safelisted, yet the
 * token was still reported as the high-severity `gaand`. Same for शाला
 * ("school") → `shaala` and छूट ("discount") → `chhoot`.
 *
 * Only the faithful romanizations are consulted, never the Hinglish folds:
 * the folds are lossy, so allowing a folded skeleton to match the safelist
 * would let one benign word exempt every profanity that collapses onto it.
 *
 * Callers get the same fix for free — `whitelist: ['chhoot']` now covers छूट.
 */
function isRomanizationExempt(
  raw: string,
  index: DictionaryIndex,
  config: ResolvedConfig
): boolean {
  if (!hasDevanagari(raw)) return false;
  for (const romanized of devanagariToLatinVariants(raw)) {
    if (config.whitelist.has(romanized) || index.safeWords.has(romanized)) {
      return true;
    }
  }
  return false;
}

interface DictionaryIndex {
  /** word/normalized/alias → entry (fast O(1) lookup) */
  wordMap: Map<string, DictionaryEntry>;
  /** All dictionary words grouped by first char + length for fuzzy pre-filter */
  fuzzyIndex: Map<string, string[]>;
  /** Phrase entries for multi-word detection */
  phrases: PhraseEntry[];
  /**
   * Phrase entries indexed by their normalized form. Multi-valued because
   * distinct entries can normalize to the same key (e.g. accent variants).
   * Lets `matchPhrases` do an O(1) lookup per window instead of scanning
   * every phrase entry for every window.
   */
  phrasesByNormalized: Map<string, PhraseEntry[]>;
  /**
   * `TRANSLITERATION_LANGUAGE` phrase entries keyed by every romanized and
   * phonetically-folded form of the phrase, so that a Hinglish phrase matches
   * whichever way the writer spelled it — and matches at all when written in
   * Devanagari. Both sides have to be folded: the input fold alone gets
   * `teri maa kee` to `terimaki` while the stored key is still `terimaaki`.
   *
   * Restricted to that one language for the same reason the word-level tier
   * is (see TRANSLITERATION_LANGUAGE) — the folds are lossy, and a folded
   * English phrase key would be a false-positive generator.
   */
  phrasesByTransliterated: Map<string, PhraseEntry[]>;
  /**
   * Token counts of the entries in `phrasesByTransliterated`. An n-gram window
   * of any other width cannot match one, and skipping those before folding
   * anything is what keeps the phrase tier off the hot path: without it,
   * folding every window cost more than the rest of detection combined.
   */
  phraseTokenCounts: Set<number>;
  /**
   * Widest phrase entry, in tokens (raw or contraction-expanded, whichever is
   * longer). The n-gram windows go up to this width, so a custom phrase longer
   * than the built-ins is matchable instead of silently ignored.
   */
  maxPhraseTokens: number;
  /** Compiled context constraints, for the entries that declare any. */
  phraseContexts: Map<PhraseEntry, CompiledPhraseContext>;
  /**
   * The normalized first word of every phrase entry, raw and expanded. The
   * contraction pass skips any window whose first word is not in here before
   * building its key — most windows in ordinary English contain a contraction
   * somewhere, so without this the pass costs as much as the raw one.
   */
  phraseFirstWords: Set<string>;
  /** All canonical words (for fuzzy matching) */
  allWords: string[];
  /** Aho-Corasick automaton over allowPartialMatch words (all languages) —
   *  O(n + z) multi-pattern scan regardless of dictionary size. */
  partialAutomaton: AhoCorasick<DictionaryEntry>;
  /** Compiled context rules of single-word entries, by `wordContextKey`. */
  wordContexts: Map<string, CompiledPhraseContext>;
  /** `compoundMatch` entries, with the normalized word to look for. */
  compounds: Array<{ pattern: string; entry: DictionaryEntry }>;
  /** Whether any partial-match patterns exist (skip scan if empty). */
  hasPartialPatterns: boolean;
  /**
   * Internal safelist resolved for exactly the languages in this index —
   * the `*` bucket plus one bucket per loaded language. Precomputed here
   * rather than per token because the index is already cached per language
   * set (see `getIndexFor` in index.ts).
   */
  safeWords: Set<string>;
}

const wordContextKey = (language: string, word: string): string => `${language}:${word}`;

/**
 * Build an optimized index from dictionary entries for fast lookup.
 */
export function buildIndex(entries: DictionaryEntry[], phrases: PhraseEntry[] = []): DictionaryIndex {
  const wordMap = new Map<string, DictionaryEntry>();
  const fuzzyIndex = new Map<string, string[]>();
  const allWords: string[] = [];
  const partialAutomaton = new AhoCorasick<DictionaryEntry>();
  const seenPartialKeys = new Set<string>();
  const compounds: DictionaryIndex['compounds'] = [];
  const wordContexts: DictionaryIndex['wordContexts'] = new Map();
  // Languages are derived from the entries rather than taken as a parameter so
  // that per-call language overrides and custom dictionaries resolve the same
  // way, with no second source of truth to keep in sync.
  const languages = new Set<string>();

  for (const entry of entries) {
    languages.add(entry.language);
    const canonical = entry.word.toLowerCase();
    wordMap.set(canonical, entry);
    allWords.push(canonical);

    // Index normalized forms
    for (const norm of entry.normalized) {
      const n = norm.toLowerCase();
      if (!wordMap.has(n)) {
        wordMap.set(n, entry);
      }
    }

    // Index aliases
    for (const alias of entry.aliases) {
      const a = alias.toLowerCase();
      if (!wordMap.has(a)) {
        wordMap.set(a, entry);
      }
    }

    // Build fuzzy pre-filter index: group by first char
    const key = canonical[0] ?? '';
    let bucket = fuzzyIndex.get(key);
    if (!bucket) {
      bucket = [];
      fuzzyIndex.set(key, bucket);
    }
    bucket.push(canonical);

    // Build Aho-Corasick index for partial-match words. We index the
    // NORMALIZED form (accents stripped, l33t decoded) because input is
    // always normalized before scanning — this keeps the alphabet consistent
    // and avoids double-matching accented vs. plain spellings.
    if (entry.allowPartialMatch) {
      const normCanonical = normalize(canonical);
      if (normCanonical.length >= 3 && !seenPartialKeys.has(normCanonical)) {
        seenPartialKeys.add(normCanonical);
        partialAutomaton.add(normCanonical, entry);
      }
    }
    if (hasPhraseContext(entry)) {
      wordContexts.set(
        wordContextKey(entry.language, entry.word),
        compilePhraseContext(entry, tokenize, phraseWordKey(entry.language))
      );
    }
    if (entry.compoundMatch) {
      const pattern = normalize(canonical);
      if (pattern.length >= 3) compounds.push({ pattern, entry });
    }
  }

  partialAutomaton.build();

  // Pre-normalize phrase entries once at index build time so per-detect calls
  // do an O(1) Map lookup per window instead of scanning every phrase entry.
  const phrasesByNormalized = new Map<string, PhraseEntry[]>();
  const phrasesByTransliterated = new Map<string, PhraseEntry[]>();
  const phraseTokenCounts = new Set<number>();
  const phraseContexts = new Map<PhraseEntry, CompiledPhraseContext>();
  const phraseFirstWords = new Set<string>();
  let maxPhraseTokens = 2;
  const addPhraseKey = (key: string, entry: PhraseEntry): void => {
    let bucket = phrasesByNormalized.get(key);
    if (!bucket) {
      bucket = [];
      phrasesByNormalized.set(key, bucket);
    }
    if (!bucket.includes(entry)) bucket.push(entry);
  };
  for (const phraseEntry of phrases) {
    addPhraseKey(normalize(phraseEntry.phrase), phraseEntry);

    // Also key the entry by its contraction-expanded form, which is what the
    // expanded input stream produces: "you'll pay" and "you will pay" are then
    // one entry, whichever way it was written.
    const rawTokens = tokenize(phraseEntry.phrase);
    const expanded = expandContractions(rawTokens, phraseEntry.phrase);
    if (expanded.some(t => t.rewritten)) {
      addPhraseKey(normalize(expanded.map(t => t.value).join(' ')), phraseEntry);
    }
    maxPhraseTokens = Math.max(maxPhraseTokens, rawTokens.length, expanded.length);
    if (rawTokens[0]) phraseFirstWords.add(normalize(rawTokens[0].value));
    if (expanded[0]) phraseFirstWords.add(normalize(expanded[0].value));

    if (hasPhraseContext(phraseEntry)) {
      const wordKey = phraseWordKey(phraseEntry.language);
      phraseContexts.set(phraseEntry, compilePhraseContext(phraseEntry, tokenize, wordKey));
    }

    // Fold the stored side too, so a phrase matches whichever romanization
    // the writer used. Only for the transliteration language — see the field
    // docs on `phrasesByTransliterated`.
    if (phraseEntry.language !== TRANSLITERATION_LANGUAGE) continue;
    const words = phraseEntry.phrase.trim().split(/\s+/);
    const foldedKey = joinPhraseKey(words.map(foldPhraseWord));
    if (!foldedKey) continue;
    phraseTokenCounts.add(words.length);
    let foldedBucket = phrasesByTransliterated.get(foldedKey);
    if (!foldedBucket) {
      foldedBucket = [];
      phrasesByTransliterated.set(foldedKey, foldedBucket);
    }
    if (!foldedBucket.includes(phraseEntry)) foldedBucket.push(phraseEntry);
  }

  return {
    wordMap,
    fuzzyIndex,
    phrases,
    phrasesByNormalized,
    phrasesByTransliterated,
    phraseTokenCounts,
    maxPhraseTokens,
    phraseContexts,
    phraseFirstWords,
    allWords,
    partialAutomaton,
    compounds,
    wordContexts,
    hasPartialPatterns: seenPartialKeys.size > 0,
    safeWords: resolveSafeWords(languages),
  };
}

/**
 * Main detection function. Takes text and returns all detected profanity.
 *
 * The input is first folded through `unicodeFold` so that confusable
 * codepoints (Cyrillic/Greek look-alikes) and NFKC-equivalent forms
 * (fullwidth, mathematical alphanumerics, ligatures) are normalized to ASCII
 * before tokenization. After detection, result positions are mapped back to
 * indices in the *original* input via the fold's index map, and `original`
 * is sliced from the original input — preserving the API contract.
 */
export function detect(
  originalInput: string,
  index: DictionaryIndex,
  config: ResolvedConfig
): DetectionResult[] {
  const { text: input, indexMap } = unicodeFold(originalInput);
  const results: DetectionResult[] = [];
  const tokens = tokenize(input);
  const rawSegments = getRawSegments(input);
  const codeContext = rawSegments.map((_, i) => isCodeContext(rawSegments, i));
  const hexBlob = rawSegments.map(s => isHexBlob(stripBoundaryPunct(s)?.value ?? ''));

  // Which tokens keep their digits literal — see `looksLikeCode` — and which
  // sit inside a hex identifier and are not matched at all (`isHexBlob`).
  // Computed once here because the phrase tier needs the same answer.
  const literalTokens = new Set<Token>();
  const hexTokens = new Set<Token>();
  let seg = 0;
  for (const token of tokens) {
    while (seg < rawSegments.length - 1 && rawSegments[seg].end <= token.start) seg++;
    if (hexBlob[seg]) hexTokens.add(token);
    if (keepsDigitsLiteral(token.value, codeContext[seg] ?? false)) literalTokens.add(token);
  }

  // Built on first use and shared by every match: only entries with context
  // rules need it, and building it per match would be quadratic.
  let expandedWords: ExpandedWords | null = null;
  const expanded = (): ExpandedWords => (expandedWords ??= expandWords(tokens, input));

  // Phase 1: Single-word detection (clean tokens)
  for (const token of tokens) {
    // Skip tokens embedded in snake_case identifiers (e.g. `fk` inside
    // `fk_company_modules`). An adjacent underscore in the raw input signals
    // that this "word" is an identifier part, not natural language.
    if (isInsideSnakeCase(token, input)) continue;
    if (hexTokens.has(token)) continue;
    const result = matchToken(token, index, config, literalTokens.has(token));
    if (result && !isExcused(result, tokens, input, index, config, expanded)) {
      results.push(result);
    }
  }

  // Phase 1.5: Raw segment detection (handles obfuscated words like @$$hole, f.u.c.k)
  // Split by whitespace only, normalize each segment, and check
  for (const [i, segment] of rawSegments.entries()) {
    // Skip if already matched by a token in this position range
    if (results.some(r => r.position[0] <= segment.start && r.position[1] >= segment.end)) {
      continue;
    }
    // Skip snake_case identifiers — the strip-non-alphanumeric variant would
    // otherwise collapse `fk_company_modules` to `fkcompanymodules`. We keep
    // single-letter obfuscation (`f_u_c_k`) detectable by only skipping when
    // at least one `_`-separated piece is multi-char.
    if (isSnakeCaseIdentifier(segment.value)) continue;
    const result = matchRawSegment(segment, index, config, codeContext[i]);
    if (result && !isExcused(result, tokens, input, index, config, expanded)) {
      results.push(result);
    }
  }

  // Phase 2: Phrase detection
  if (config.phraseDetection && index.phrases.length > 0) {
    const phraseResults = matchPhrases(tokens, input, index, config, literalTokens);
    results.push(...phraseResults);
  }

  // Deduplicate overlapping results (keep highest confidence)
  const deduped = deduplicateResults(results);

  // When the input needed no folding the positions already line up, so only
  // `original` has to be taken from the input: a merged token ("a s s") holds
  // the joined letters used for matching, not the text as it was typed.
  if (input === originalInput) {
    return deduped.map(r => ({ ...r, original: originalInput.slice(...r.position) }));
  }

  return deduped.map(r => {
    const origStart = indexMap[r.position[0]];
    const origEnd = indexMap[r.position[1]];
    return {
      ...r,
      position: [origStart, origEnd] as [number, number],
      original: originalInput.slice(origStart, origEnd),
    };
  });
}

/** The contraction-expanded words, and where each token starts in them. */
interface ExpandedWords {
  stream: PhraseToken[];
  firstIndex: Map<Token, number>;
}

function expandWords(tokens: readonly Token[], input: string): ExpandedWords {
  const stream = expandContractions(tokens, input);
  const firstIndex = new Map<Token, number>();
  stream.forEach((t, i) => {
    if (!firstIndex.has(t.source)) firstIndex.set(t.source, i);
  });
  return { stream, firstIndex };
}

/** Index of the first token at or after `position` (binary search). */
function firstTokenFrom(tokens: readonly Token[], position: number): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (tokens[mid].start < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Whether a single-word match is excused by what surrounds it: a known name,
 * the entry's own context rules, or the ambiguous-word rules.
 *
 * Runs on matches only, so clean text pays nothing for it. It runs on EVERY
 * match, so nothing here may take time proportional to the whole message.
 */
function isExcused(
  result: DetectionResult,
  tokens: readonly Token[],
  input: string,
  index: DictionaryIndex,
  config: ResolvedConfig,
  expanded: () => ExpandedWords
): boolean {
  const [start, end] = result.position;
  const first = firstTokenFrom(tokens, start);
  if (first === tokens.length || tokens[first].end > end) return false;
  let last = first;
  while (last + 1 < tokens.length && tokens[last + 1].end <= end) last++;
  // A raw segment may carry punctuation ("Lund!"), but symbols that can stand
  // for letters mean it is not simply these words.
  const around = input.slice(start, tokens[first].start) + input.slice(tokens[last].end, end);
  if (stripEdgePunct(around) !== '') return false;

  if (
    config.knownNames.length > 0 &&
    isPartOfKnownName(config.knownNames, tokens, first, last, input)
  ) {
    return true;
  }

  const rules = index.wordContexts.get(wordContextKey(result.language, result.matched));
  if (rules) {
    const { stream, firstIndex } = expanded();
    const from = firstIndex.get(tokens[first])!;
    let to = from;
    while (to + 1 < stream.length && stream[to + 1].start <= tokens[last].start) to++;
    const wordKey = phraseWordKey(result.language);
    if (violatesPhraseContext(rules, stream, from, to, input, wordKey)) return true;
  }

  return first === last && isClearedByContext(tokens, first, input);
}

interface RawSegment {
  value: string;
  start: number;
  end: number;
}

function isInsideSnakeCase(token: Token, input: string): boolean {
  return input[token.start - 1] === '_' || input[token.end] === '_';
}

function isSnakeCaseIdentifier(segment: string): boolean {
  if (!segment.includes('_')) return false;
  const parts = segment.split('_').filter(Boolean);
  return parts.length > 1 && parts.some(p => p.length >= 2);
}

const ALL_DIGITS_RE = /^[0-9]+$/;
const CODE_PART_SPLIT_RE = /[^\p{L}\p{N}]+/u;
const LETTER_FIRST_RE = /^\p{L}/u;

/**
 * Upper bound on the core length of a token that inherits code-ness from its
 * surroundings (`isCodeContext`). Longer tokens are judged on their own shape
 * alone, so a real l33t word next to a code (`b1tch`) is still decoded.
 */
const MAX_CONTEXT_CODE_LENGTH = 4;

/**
 * Whether the digits of `text` (a token or a raw segment) are kept literal.
 * `inCodeContext` is the `isCodeContext` verdict for its whitespace segment.
 */
function keepsDigitsLiteral(text: string, inCodeContext: boolean): boolean {
  if (looksLikeCode(text)) return true;
  return (
    inCodeContext &&
    DIGIT_RE.test(text) &&
    coreLength(text) <= MAX_CONTEXT_CODE_LENGTH
  );
}

/**
 * Whether short tokens in `segments[i]` belong to a larger code and so keep
 * their digits literal even though their own shape reads as l33t. Two forms:
 *
 *  - Parts of one segment joined by `-`, `/`, `.`, … where one 2+-char part
 *    is a number or a code and another carries a digit: `SKU-B00B-42`, UUIDs
 *    (`…-b0ba-…`). Single-char parts don't count, so `N.1.G.G.3.R` stays
 *    l33t.
 *  - The previous segment is a short code that starts with a letter, the
 *    shape of a postcode's first half: Eircode `A60 P3D0`, `D6W P0YA`.
 *    Digit-first codes (`2nd`, `600k`) are prose and don't qualify.
 */
function isCodeContext(segments: RawSegment[], i: number): boolean {
  // Only a token with a digit is affected, and every form needs one nearby.
  if (!DIGIT_RE.test(segments[i].value)) return false;
  const current = stripBoundaryPunct(segments[i]);
  if (current) {
    const parts = current.value.split(CODE_PART_SPLIT_RE).filter(p => p.length >= 2);
    for (const [j, part] of parts.entries()) {
      const isCodePart = ALL_DIGITS_RE.test(part) || looksLikeCode(part);
      if (isCodePart && parts.some((other, k) => k !== j && DIGIT_RE.test(other))) {
        return true;
      }
    }
  }
  const previous = i > 0 ? stripBoundaryPunct(segments[i - 1]) : null;
  return (
    previous !== null &&
    LETTER_FIRST_RE.test(previous.value) &&
    looksLikeCode(previous.value) &&
    coreLength(previous.value) <= MAX_CONTEXT_CODE_LENGTH
  );
}

/**
 * Split input by whitespace into raw segments (preserving all chars including symbols).
 */
function getRawSegments(input: string): RawSegment[] {
  const segments: RawSegment[] = [];
  const regex = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    segments.push({
      value: match[0],
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return segments;
}

// English contraction suffixes — closed set. A multi-letter word followed by
// `'` and one of these is a contraction (`he'll`, `bitch's`, `won't`, …). The
// suffix is never profane, and the prefix is the meaningful word — matching
// must run against the prefix alone, never against the apostrophe-stripped
// fold (which would turn `he'll` into `hell`). The tokenizer pre-splits this
// for Phase 1; Phase 1.5 (whitespace segments) needs the same handling.
const CONTRACTION_RE = /^([A-Za-z]{2,})(['‘’])(?:ll|d|ve|re|s|m|t)$/i;

// Boundary punctuation stripped from raw segments before normalization.
// Brackets, quotes, sentence punctuation, and the hashtag prefix `#` are
// structural — but several of them are also entries in SINGLE_MAP (the four
// bracket openers `(` `[` `{` `<` all map to `c`, and `#` maps to `h`), so
// without this strip a parenthetical like `(on` decodes to `con` (a French
// high-severity insult) and a hashtag like `#oe` decodes to `hoe`. Real
// obfuscation chars `@`, `$`, `|`, `!`, `+`, `*`, `^` and digits are
// deliberately NOT stripped so leet-speak forms like `@$$hole`, `$lut`,
// `|=uck`, `5lut` continue to match. The set is symmetric across both edges
// so transposed punctuation like `><con` or `].con` also strips cleanly to a
// correctly-positioned inner span.
//
// Both edges are scanned by hand rather than with `[…]+$`: an unanchored
// trailing regex is retried from every start position, which is quadratic on
// a long run of these characters (CodeQL js/polynomial-redos). Every char in
// the set is a single UTF-16 code unit, so indexing by code unit is safe.
const BOUNDARY_PUNCT = new Set('([{<>)]}\'"`‘’“”«»‹›,.;:?#');

function stripBoundaryPunct(segment: RawSegment): RawSegment | null {
  const { value } = segment;
  let lead = 0;
  while (lead < value.length && BOUNDARY_PUNCT.has(value[lead])) lead++;
  let trail = value.length;
  while (trail > lead && BOUNDARY_PUNCT.has(value[trail - 1])) trail--;
  if (lead === trail) return null;
  return {
    value: value.slice(lead, trail),
    start: segment.start + lead,
    end: segment.end - (value.length - trail),
  };
}

/**
 * Try to match a raw segment (may contain l33t chars, separators, etc.)
 * by normalizing it first and then checking the dictionary.
 */
function matchRawSegment(
  segment: RawSegment,
  index: DictionaryIndex,
  config: ResolvedConfig,
  inCodeContext: boolean
): DetectionResult | null {
  const stripped = stripBoundaryPunct(segment);
  if (!stripped) return null;
  segment = stripped;
  const raw = segment.value;
  if (isHexBlob(raw)) return null;

  // Check internal safelist (resolved for this index's languages)
  if (index.safeWords.has(raw.toLowerCase())) return null;

  // English contraction: match against the prefix only. Position narrows to
  // the prefix span so a result like `bitch's` flags `bitch` over [0,5]
  // rather than the whole 7-char segment.
  const contractionMatch = CONTRACTION_RE.exec(raw);
  if (contractionMatch) {
    const prefix = contractionMatch[1];
    return matchRawSegment(
      {
        value: prefix,
        start: segment.start,
        end: segment.start + prefix.length,
      },
      index,
      config,
      inCodeContext
    );
  }

  // Codes (`6DU`, `N16`, `600k`) keep their digits literal — see
  // `looksLikeCode` and `lookupKey`. A word with digits on one edge
  // (`whor3`) is decoded for a whole-word match only — see `hasEdgeDigits`.
  const literalDigits = keepsDigitsLiteral(raw, inCodeContext);
  const edgeDigits = !literalDigits && hasEdgeDigits(raw);
  if (literalDigits && isExemptWithoutEdgeDigits(raw, index, config)) return null;

  // Check raw text directly (catches aliases like 's**t', 'f**k' before normalization strips them)
  const rawLower = raw.toLowerCase();
  if (!config.whitelist.has(rawLower)) {
    const rawEntry = lookupKey(index, rawLower, literalDigits);
    if (rawEntry && passesFilters(rawEntry, config)) {
      return {
        original: raw,
        matched: rawEntry.word,
        language: rawEntry.language,
        severity: rawEntry.severity,
        category: rawEntry.category,
        position: [segment.start, segment.end],
        matchType: 'exact',
        confidence: 1.0,
      };
    }
  }

  // Devanagari safelist via romanization — after the exact lookup, for the
  // same reason as in `matchToken`.
  if (isRomanizationExempt(rawLower, index, config)) return null;

  // Normalize the full raw segment (this handles @$$hole → asshole, f.u.c.k → fuck)
  const variants = edgeDigits ? [normalize(raw)] : normalizeVariants(raw, literalDigits);

  // A safelisted word with punctuation attached (`bitte!`, `*Dikshit*`). The
  // word itself is excused, but the same symbols can also stand for letters
  // (`rand!` is the currency or a disguised `randi`), so a reading that uses
  // them as letters still counts when it is exactly a dictionary word.
  const bare = stripEdgePunct(rawLower);
  if (
    bare !== rawLower &&
    index.safeWords.has(bare) &&
    !FLAGGED_WITH_PUNCTUATION.has(bare)
  ) {
    const bareVariants = new Set(normalizeVariants(bare, literalDigits));
    for (const variant of variants) {
      if (config.whitelist.has(variant)) return null;
    }
    for (const variant of variants) {
      if (bareVariants.has(variant) || variant.length < MIN_VARIANT_KEY_LENGTH) continue;
      const entry = lookupKey(index, variant, literalDigits);
      if (entry && passesFilters(entry, config)) {
        return {
          original: raw,
          matched: entry.word,
          language: entry.language,
          severity: entry.severity,
          category: entry.category,
          position: [segment.start, segment.end],
          matchType: 'normalized',
          confidence: 0.9,
        };
      }
    }
    return null;
  }

  for (const variant of variants) {
    if (config.whitelist.has(variant)) return null;
    if (variant.length < MIN_VARIANT_KEY_LENGTH && variant !== rawLower) continue;

    const entry = lookupKey(index, variant, literalDigits);
    if (entry && passesFilters(entry, config)) {
      return {
        original: raw,
        matched: entry.word,
        language: entry.language,
        severity: entry.severity,
        category: entry.category,
        position: [segment.start, segment.end],
        matchType: 'normalized',
        confidence: 0.9,
      };
    }

    // Also try partial matching via Aho-Corasick: single linear scan finds
    // any allowPartialMatch word embedded in the variant, regardless of
    // dictionary size. O(variant.length + matches).
    if (!edgeDigits) {
      const partial = partialSegmentMatch(variant, segment, index, config);
      if (partial) return partial;
    }
  }
  if (edgeDigits) {
    // Past the whole-word check the edge digits are literal: the substring
    // and fuzzy steps see a word plus a number, so the word's own safelist
    // entry applies (`orgasm7`).
    if (isExemptWithoutEdgeDigits(raw, index, config)) return null;
    for (const variant of normalizeVariants(raw, true)) {
      const partial = partialSegmentMatch(variant, segment, index, config);
      if (partial) return partial;
    }
  }

  // Only when the segment is a single word: dropping a separator would join
  // two ("cars-hit" → "carshit").
  if (SINGLE_WORD_SEGMENT_RE.test(raw)) {
    const compound = findCompound(variants, index, config);
    if (compound) {
      return {
        original: raw,
        matched: compound.word,
        language: compound.language,
        severity: compound.severity,
        category: compound.category,
        position: [segment.start, segment.end],
        matchType: 'normalized',
        confidence: 0.8,
      };
    }
  }

  // Try fuzzy on normalized form
  if (config.fuzzyMatch) {
    const normalized = normalize(raw, literalDigits || edgeDigits);
    if (normalized.length >= 3) {
      const firstChar = normalized[0] ?? '';
      const candidates = getFuzzyCandidates(firstChar, normalized.length, index);
      const fuzzyResult = bestFuzzyMatch(normalized, candidates, config.fuzzyThreshold);
      if (fuzzyResult) {
        const entry = index.wordMap.get(fuzzyResult.match);
        if (entry && passesFilters(entry, config)) {
          return {
            original: raw,
            matched: entry.word,
            language: entry.language,
            severity: entry.severity,
            category: entry.category,
            position: [segment.start, segment.end],
            matchType: 'fuzzy',
            confidence: fuzzyResult.confidence,
          };
        }
      }
    }
  }

  return null;
}

/**
 * Symbols people put around a word as punctuation or formatting. Left out on
 * purpose: `$`, `@`, `#` and brackets, which at the edge of a word almost
 * always replace a letter (`$hit`, `@ss`).
 *
 * Scanned by hand for the reason given on `BOUNDARY_PUNCT`.
 */
const EDGE_PUNCT = new Set('!?*~_-/\\|^%&=+.,:;…–—¡¿"\'`‘’“”');

function stripEdgePunct(text: string): string {
  let start = 0;
  while (start < text.length && EDGE_PUNCT.has(text[start])) start++;
  let end = text.length;
  while (end > start && EDGE_PUNCT.has(text[end - 1])) end--;
  return text.slice(start, end);
}

/**
 * Safelisted for another sense, but also insults or slurs. On their own they
 * are excused; with punctuation they have always been caught ("you dick!"),
 * and excusing that too would lose real abuse.
 */
const FLAGGED_WITH_PUNCTUATION = new Set(['dick', 'loser', 'pansies', 'dike', 'pouf']);

/** One word, possibly disguised with symbols; no separators inside it. */
const SINGLE_WORD_SEGMENT_RE = /^[\p{L}\p{M}\p{N}$@!*]+$/u;

const MIN_COMPOUND_PART_LENGTH = 3;

const isCompoundPart = (part: string): boolean =>
  part.length >= MIN_COMPOUND_PART_LENGTH && COMPOUND_WORDS.has(part);

/**
 * The first `compoundMatch` entry found inside one of `variants` where every
 * leftover part is an ordinary word: "shitmagnet", but not "Takeshita".
 */
function findCompound(
  variants: readonly string[],
  index: DictionaryIndex,
  config: ResolvedConfig
): DictionaryEntry | null {
  for (const { pattern, entry } of index.compounds) {
    if (!passesFilters(entry, config)) continue;
    for (const variant of variants) {
      if (variant.length < pattern.length + MIN_COMPOUND_PART_LENGTH) continue;
      for (let at = variant.indexOf(pattern); at !== -1; at = variant.indexOf(pattern, at + 1)) {
        const before = variant.slice(0, at);
        const after = variant.slice(at + pattern.length);
        if ((!before || isCompoundPart(before)) && (!after || isCompoundPart(after))) {
          return entry;
        }
      }
    }
  }
  return null;
}

/** The Aho-Corasick partial-match step of `matchRawSegment`. */
function partialSegmentMatch(
  variant: string,
  segment: RawSegment,
  index: DictionaryIndex,
  config: ResolvedConfig
): DetectionResult | null {
  if (variant.length < 4 || !index.hasPartialPatterns) return null;
  for (const hit of index.partialAutomaton.search(variant)) {
    const wordEntry = hit.value;
    if (!passesFilters(wordEntry, config)) continue;
    if (hit.pattern === variant) continue; // exact match — already handled above
    return {
      original: segment.value,
      matched: wordEntry.word,
      language: wordEntry.language,
      severity: wordEntry.severity,
      category: wordEntry.category,
      position: [segment.start, segment.end],
      matchType: 'normalized',
      confidence: 0.8,
    };
  }
  return null;
}

const isAsciiDigit = (ch: string): boolean => ch >= '0' && ch <= '9';

/**
 * Drop the digit runs on both edges (`99twinkle12` → `twinkle`). Scanned by
 * hand rather than with `/^[0-9]+|[0-9]+$/g`, whose `[0-9]+$` branch is
 * retried at every digit and goes quadratic on a long run of digits that
 * doesn't reach the end (CodeQL js/polynomial-redos).
 */
function stripEdgeDigits(text: string): string {
  let lead = 0;
  while (lead < text.length && isAsciiDigit(text[lead])) lead++;
  let trail = text.length;
  while (trail > lead && isAsciiDigit(text[trail - 1])) trail--;
  return text.slice(lead, trail);
}

/**
 * A code's digits are literal, so a safelisted or whitelisted word with a
 * number on either end (`twinkle12`, `99twinkle`) is still that word.
 */
function isExemptWithoutEdgeDigits(
  text: string,
  index: DictionaryIndex,
  config: ResolvedConfig
): boolean {
  const lower = text.toLowerCase();
  const word = stripEdgeDigits(lower);
  return word !== lower && (index.safeWords.has(word) || config.whitelist.has(word));
}

/**
 * Try to match a single token against the dictionary.
 * Goes through the tiered lookup: exact → normalized → alias → fuzzy.
 */
function matchToken(
  token: Token,
  index: DictionaryIndex,
  config: ResolvedConfig,
  literalDigits: boolean
): DetectionResult | null {
  const raw = token.value.toLowerCase();

  // Check whitelist and internal safelist (resolved for this index's languages)
  if (config.whitelist.has(raw)) return null;
  if (index.safeWords.has(raw)) return null;

  // `literalDigits`: codes (`6DU`, `N16`, `600k`) keep their digits literal
  // through every tier — see `looksLikeCode` and `lookupKey`. A word with
  // digits on one edge (`whor3`) is decoded for a whole-word match in Tier 2
  // and kept literal in every later tier — see `hasEdgeDigits`.
  if (literalDigits && isExemptWithoutEdgeDigits(raw, index, config)) return null;
  const edgeDigits = !literalDigits && hasEdgeDigits(token.value);
  const literalPastTier2 = literalDigits || edgeDigits;
  // With the edge digits literal, the later tiers see a word plus a number,
  // so the word's own safelist entry applies (`orgasm7`).
  const laterTiersExempt =
    edgeDigits && isExemptWithoutEdgeDigits(raw, index, config);

  // Tier 1: Exact match
  const exactEntry = lookupKey(index, raw, literalDigits);
  if (exactEntry && passesFilters(exactEntry, config)) {
    return buildResult(token, exactEntry, 'exact', 1.0);
  }

  // Devanagari safelist, checked via romanization. Deliberately placed AFTER
  // Tier 1 so a dictionary entry listed in native script (see the Devanagari
  // aliases on `lund` in hi-latn.ts) still wins over a romanization that
  // happens to be safelisted.
  if (isRomanizationExempt(raw, index, config)) return null;

  // Tier 2: Normalized match
  const variants = edgeDigits
    ? [normalize(token.value)]
    : normalizeVariants(token.value, literalDigits);
  for (const variant of variants) {
    if (config.whitelist.has(variant)) return null;
    if (variant.length < MIN_VARIANT_KEY_LENGTH && variant !== raw) continue;
    const normEntry = lookupKey(index, variant, literalDigits);
    if (normEntry && passesFilters(normEntry, config)) {
      return buildResult(token, normEntry, 'normalized', 0.95);
    }
  }

  // Tier 2.5: Transliteration match — restricted to TRANSLITERATION_LANGUAGE.
  // See the constant's docs: the Hinglish folds are lossy enough that letting
  // their output match any language's dictionary turns everyday words into
  // high-severity hits (`pushy` → `pussy`, `nigh` → `nigger`).
  if (config.transliteration && !laterTiersExempt) {
    const translit = transliterate(token.value);
    for (const t of translit) {
      const tNorm = normalize(t, literalPastTier2);
      if (tNorm.length < MIN_VARIANT_KEY_LENGTH && tNorm !== raw) continue;
      const tEntry = lookupKey(index, tNorm, literalDigits);
      if (
        tEntry &&
        tEntry.language === TRANSLITERATION_LANGUAGE &&
        passesFilters(tEntry, config)
      ) {
        return buildResult(token, tEntry, 'normalized', 0.9);
      }
    }
  }

  // Tier 2.75: Partial/substring match via Aho-Corasick. One linear scan
  // finds any allowPartialMatch word that occurs inside the variant.
  // Catches "fuuuucking" → variant "fucking" contains "fuck".
  if (index.hasPartialPatterns && !laterTiersExempt) {
    const allVariants = normalizeVariants(token.value, literalPastTier2);
    for (const variant of allVariants) {
      if (variant.length < 4) continue;
      const acHits = index.partialAutomaton.search(variant);
      for (const hit of acHits) {
        const wordEntry = hit.value;
        if (!passesFilters(wordEntry, config)) continue;
        if (hit.pattern === variant) continue; // exact case already covered
        return buildResult(token, wordEntry, 'normalized', 0.85);
      }
    }
  }

  // Tier 2.8: a `compoundMatch` word joined to ordinary words.
  if (!laterTiersExempt) {
    const compound = findCompound(variants, index, config);
    if (compound) return buildResult(token, compound, 'normalized', 0.85);
  }
  const normalizedRaw = normalize(raw, literalPastTier2);

  // Tier 3: Fuzzy match
  if (config.fuzzyMatch && raw.length >= 3 && !laterTiersExempt) {
    // Pre-filter: only check words starting with the same letter or within edit distance
    const firstChar = normalizedRaw[0] ?? '';
    const candidates = getFuzzyCandidates(firstChar, raw.length, index);

    const fuzzyResult = bestFuzzyMatch(normalizedRaw, candidates, config.fuzzyThreshold);
    if (fuzzyResult) {
      const entry = index.wordMap.get(fuzzyResult.match);
      if (entry && passesFilters(entry, config)) {
        // Partial-match guard would go here, but the tokenizer already splits on
        // word boundaries — a token is never a substring of a larger word.
        return buildResult(token, entry, 'fuzzy', fuzzyResult.confidence);
      }
    }
  }

  return null;
}

/**
 * Match multi-word phrases against the phrase dictionary.
 *
 * Two passes over n-gram windows:
 *  1. the raw tokens, as written;
 *  2. the contraction-expanded stream (`expandContractions`), restricted to
 *     windows that contain an expanded token — every other window reads the
 *     same in both streams and was already looked up in pass 1.
 * Context constraints (`notFollowedBy`, `notPrecededBy`, `atClauseEnd`) are
 * checked against the expanded stream in both passes, so "didn't deserve to
 * die" sees `not` before the phrase rather than the bare `t` the tokenizer
 * split off.
 *
 * Performance: each window does an O(1) Map lookup against the pre-normalized
 * phrase index (`phrasesByNormalized`). Per-call cost is O(W + matches),
 * where W is the number of n-gram windows generated from the input tokens.
 */
function matchPhrases(
  tokens: Token[],
  input: string,
  index: DictionaryIndex,
  config: ResolvedConfig,
  literalTokens: ReadonlySet<Token>
): DetectionResult[] {
  const results: DetectionResult[] = [];
  if (index.phrasesByNormalized.size === 0) return results;

  const maxSize = index.maxPhraseTokens;
  const stream = expandContractions(tokens, input);

  // Where each raw token sits in the expanded stream, so a pass-1 match is
  // checked against the same neighbours a pass-2 match would be. Built on
  // first use: only a match on an entry with context constraints needs it.
  let streamFirst: Map<Token, number> | null = null;
  let streamLast: Map<Token, number> | null = null;
  const streamRange = (from: Token, to: Token): [number, number] => {
    if (!streamFirst || !streamLast) {
      streamFirst = new Map();
      streamLast = new Map();
      for (let k = 0; k < stream.length; k++) {
        if (!streamFirst.has(stream[k].source)) streamFirst.set(stream[k].source, k);
        streamLast.set(stream[k].source, k);
      }
    }
    return [streamFirst.get(from)!, streamLast.get(to)!];
  };

  // Each token's folded key contribution, computed at most once and shared by
  // every window it belongs to. Filled lazily: in text with no Hinglish
  // phrase-width window at all, nothing is folded.
  const foldedTokens = new Map<Token, string>();
  const foldedToken = (token: Token): string => {
    let folded = foldedTokens.get(token);
    if (folded === undefined) {
      folded = foldPhraseWord(token.value);
      foldedTokens.set(token, folded);
    }
    return folded;
  };

  const accept = (
    matches: PhraseEntry[],
    viaTransliteration: boolean,
    span: () => [first: number, last: number],
    start: number,
    end: number
  ): void => {
    for (const phraseEntry of matches) {
      // A folded match is only ever valid for the language whose folds
      // produced it; `phrasesByTransliterated` holds nothing else, but the
      // guard keeps that invariant local to the read as well as the write.
      if (viaTransliteration && phraseEntry.language !== TRANSLITERATION_LANGUAGE) continue;

      // Language filter
      if (config.languages && !config.languages.includes(phraseEntry.language)) continue;

      // Severity filter
      if (SEVERITY_ORDER[phraseEntry.severity] < SEVERITY_ORDER[config.minSeverity]) continue;

      // The words around the match decide whether it is the abusive use.
      const context = index.phraseContexts.get(phraseEntry);
      if (context) {
        const [first, last] = span();
        if (violatesPhraseContext(context, stream, first, last, input, phraseWordKey(phraseEntry.language))) {
          continue;
        }
      }

      results.push({
        original: input.slice(start, end),
        matched: phraseEntry.phrase,
        language: phraseEntry.language,
        severity: phraseEntry.severity,
        category: phraseEntry.category,
        position: [start, end],
        matchType: 'phrase',
        // A folded match reached the entry through a lossy rewrite, so it
        // carries the same 0.9 the word-level transliteration tier reports.
        confidence: viaTransliteration ? 0.9 : 1.0,
      });
    }
  };

  // Pass 1: the raw tokens.
  for (const window of phraseWindows(tokens, maxSize)) {
    // One code in the window keeps the whole window's digits literal — the
    // key is normalized as a single string, and phrase keys carry no digits.
    const normalizedPhrase = normalize(
      window.phrase,
      window.tokens.some(t => literalTokens.has(t))
    );

    // Caller whitelist. The phrase tier used to skip this entirely, so
    // `whitelist: ['shut up']` could not suppress a phrase entry even though
    // the README presents the whitelist as the integration-time escape hatch
    // for exactly this. Both the surface form and its normalized key are
    // accepted, so the caller does not have to know how phrases are keyed.
    if (config.whitelist.has(window.phrase.toLowerCase())) continue;
    if (config.whitelist.has(normalizedPhrase)) continue;

    let matches = index.phrasesByNormalized.get(normalizedPhrase);
    let viaTransliteration = false;

    // Hinglish phrases are spelled as many ways as Hinglish words, and in
    // Devanagari they share no surface form with the stored key at all.
    // Fall back to the folded phrase index, which is keyed on the same folds.
    // Gated on the window width first: folding is the expensive step, and a
    // window no stored phrase could match is not worth folding.
    if (
      !matches &&
      config.transliteration &&
      index.phraseTokenCounts.has(window.tokens.length)
    ) {
      const candidate = index.phrasesByTransliterated.get(
        joinPhraseKey(window.tokens.map(foldedToken))
      );
      if (candidate) {
        matches = candidate;
        viaTransliteration = true;
      }
    }

    if (!matches) continue;
    accept(
      matches,
      viaTransliteration,
      () => streamRange(window.tokens[0], window.tokens[window.tokens.length - 1]),
      window.start,
      window.end
    );
  }

  // Pass 2: windows of the expanded stream that contain an expansion. Two
  // O(1) checks run before anything is sliced or normalized: a prefix count
  // of expanded tokens (does the window contain one?) and the first-word set
  // (could any entry start here?). No transliteration fallback here: the
  // expansions are English, and Hinglish phrases contain no contractions.
  if (!stream.some(t => t.rewritten)) return results;
  const rewrittenBefore = new Int32Array(stream.length + 1);
  for (let k = 0; k < stream.length; k++) {
    rewrittenBefore[k + 1] = rewrittenBefore[k] + (stream[k].rewritten ? 1 : 0);
  }
  for (let first = 0; first < stream.length; first++) {
    // No expansion within reach of a window starting here.
    const reach = Math.min(first + maxSize, stream.length);
    if (rewrittenBefore[reach] === rewrittenBefore[first]) continue;
    const firstWord = normalize(stream[first].value, literalTokens.has(stream[first].source));
    if (!index.phraseFirstWords.has(firstWord)) continue;
    for (let size = 2; size <= maxSize && first + size <= stream.length; size++) {
      if (rewrittenBefore[first + size] === rewrittenBefore[first]) continue;
      const last = first + size - 1;
      const slice: PhraseToken[] = stream.slice(first, last + 1);
      const phrase = slice.map(t => t.value).join(' ');
      const key = normalize(phrase, slice.some(t => literalTokens.has(t.source)));
      const start = stream[first].start;
      const end = stream[last].end;

      // Whitelisted under either spelling: "you will pay" or "you'll pay".
      if (config.whitelist.has(phrase.toLowerCase()) || config.whitelist.has(key)) continue;
      if (config.whitelist.size > 0) {
        const surface = input.slice(start, end);
        if (config.whitelist.has(surface.toLowerCase()) || config.whitelist.has(normalize(surface))) {
          continue;
        }
      }

      const matches = index.phrasesByNormalized.get(key);
      if (matches) accept(matches, false, () => [first, last], start, end);
    }
  }

  return results;
}

/**
 * Get fuzzy matching candidates, pre-filtered by first character and length.
 */
function getFuzzyCandidates(
  firstChar: string,
  wordLength: number,
  index: DictionaryIndex
): string[] {
  const candidates: string[] = [];

  // Get words starting with the same letter
  const sameStart = index.fuzzyIndex.get(firstChar) ?? [];
  for (const word of sameStart) {
    // Only consider words within reasonable length range
    if (Math.abs(word.length - wordLength) <= 2) {
      candidates.push(word);
    }
  }

  // Also check adjacent letters (for first-char typos), but be more strict on length
  const charCode = firstChar.charCodeAt(0);
  for (const offset of [-1, 1]) {
    const adjacentChar = String.fromCharCode(charCode + offset);
    const adjacent = index.fuzzyIndex.get(adjacentChar) ?? [];
    for (const word of adjacent) {
      if (Math.abs(word.length - wordLength) <= 1) {
        candidates.push(word);
      }
    }
  }

  return candidates;
}

function passesFilters(entry: DictionaryEntry, config: ResolvedConfig): boolean {
  // Language filter
  if (config.languages && !config.languages.includes(entry.language)) return false;
  // Severity filter
  if (SEVERITY_ORDER[entry.severity] < SEVERITY_ORDER[config.minSeverity]) return false;
  return true;
}

function buildResult(
  token: Token,
  entry: DictionaryEntry,
  matchType: DetectionResult['matchType'],
  confidence: number
): DetectionResult {
  return {
    original: token.value,
    matched: entry.word,
    language: entry.language,
    severity: entry.severity,
    category: entry.category,
    position: [token.start, token.end],
    matchType,
    confidence,
  };
}

/**
 * Remove overlapping detections, keeping the one with highest confidence.
 */
function deduplicateResults(results: DetectionResult[]): DetectionResult[] {
  if (results.length <= 1) return results;

  // Sort by start position asc, then by confidence desc, then by match length desc.
  // The length tiebreaker ensures a phrase like "chinga tu madre" beats the
  // embedded word "chinga" when both report confidence 1.0.
  results.sort((a, b) => {
    if (a.position[0] !== b.position[0]) return a.position[0] - b.position[0];
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return (b.position[1] - b.position[0]) - (a.position[1] - a.position[0]);
  });

  const deduped: DetectionResult[] = [];
  let lastEnd = -1;

  for (const result of results) {
    // If this result overlaps with the previous one, skip it (we keep the first = highest confidence)
    if (result.position[0] < lastEnd) continue;
    deduped.push(result);
    lastEnd = result.position[1];
  }

  return deduped;
}
