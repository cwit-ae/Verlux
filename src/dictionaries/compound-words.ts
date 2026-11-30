/**
 * Ordinary words that may sit next to a `compoundMatch` entry inside a longer
 * word: "shit" + "magnet" is a compound, "Har" + "shit" is a name.
 *
 * Every word here widens what is flagged, so keep the list small and review
 * each addition:
 *  - at least three letters (enforced when matching);
 *  - an everyday English word, not a name or part of one. Leave out short
 *    words that start real names: "van" (Vanshit), "her" (Hershit), "dar"
 *    (Darshit), "man", "mar", "par", "dev", "ram", "raj", "ash", "nik";
 *  - run `node scripts/audit-partial-entries.mjs <names.txt>` afterwards.
 */
const WORDS = `
  bat bug cat cow dog hog pig rat bird bull camel chicken donkey duck fish goat
  goose horse monkey moose mouse rabbit sheep tiger turtle whale wolf worm

  bag bin box cup jar pot bowl brick bucket chair couch hose house magnet
  machine mobile pants paper pile pipe plate rag sack shirt shoe shovel sock
  spoon stick stain table toilet tool towel truck wagon wall window

  app blog book bot chat code computer email film forum game internet laptop
  meme movie music phone photo podcast post program radio screen show site
  software song stream tape video website

  bank boss brand business club coach company customer doctor driver guy job
  king landlord lawyer lord manager office people person player police
  politician product queen school service shop staff store system teacher
  team town weather work worker world

  beer biscuit bread burger cake cheese coffee cookie food milk muffin nugget
  pasta pie pizza pudding salad sandwich sauce soup stew taco

  arse ass brain breath face finger hair hand head leg lips mouth neck nose
  skin teeth tongue

  bad big cheap cold crazy dirty dumb fake fat good great hot huge lazy little
  mega nasty old real sad same silly smelly some stupid super total tough ugly
  utter weird

  blast bomb clown cloud eater fest fire flood fountain goblin gremlin hawk
  heap hill hole hurricane mountain party pit storm streak talker thrower
  train troll tsunami waffle wizard
`;

export const COMPOUND_WORDS: ReadonlySet<string> = new Set(WORDS.trim().split(/\s+/));
