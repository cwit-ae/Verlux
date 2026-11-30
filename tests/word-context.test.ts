import { createInstance, verlux } from '../src/index';

/**
 * A short list of ambiguous words is cleared only on clear evidence. Every
 * clean example has abusive near-misses that must stay flagged.
 */
const matches = (text: string) => verlux.detect(text).map(r => r.matched);

describe('clue 1: sentence language', () => {
  it.each([
    'Le retard est de deux heures',
    'Nous sommes désolés pour le retard de votre commande.',
    'Le train a du retard',
    'Veuillez nous excuser pour le retard de livraison',
    'Le vol a deux heures de retard', 'Il y a du retard sur la ligne',
    'Le colis est en retard',
    'El coche es negro',
    'Quiero un vestido negro para la fiesta',
    'Una foto en blanco y negro de la ciudad',
  ])('is clean: "%s"', (text) => {
    expect(verlux.detect(text)).toEqual([]);
  });

  it.each([
    'retard', 'you are a retard', 'le retard', 'what a retard, the train est late',
    // Aimed at a person, even in French.
    'tu es un retard de la nature', "t'es un retard dans la vie",
    // Mixed: the French sentence does not excuse the English one.
    'Le train est en gare. You are a retard.',
  ])('still flags "retard" in "%s"', (text) => {
    expect(matches(text)).toContain('retard');
  });

  it.each([
    'negro', 'eres un negro', 'odio a ese negro de la casa', 'puto negro', 'el negro es un ladrón',
    'un coche para ese negro', 'the car is for the negro',
  ])('still flags "negro" in "%s"', (text) => {
    expect(matches(text)).toContain('negro');
  });
});

describe('clue 2: signs of a name', () => {
  it.each([
    'Regards, Phuc Nguyen', 'Regards,\nPhuc', 'Dear Phuc, thank you for your order.',
    'Mr Phuc called about the invoice', 'My name is Phuc.', 'Phuc Nguyen called today',
    'Nguyen Van Phuc', 'Mr. Lund will call you back', 'Kind regards, Erik Lund',
    'She studied at Lund University', 'The office is in Lund, Sweden', "Ms Lund's order",
  ])('is clean: "%s"', (text) => {
    expect(verlux.detect(text)).toEqual([]);
  });

  it.each([
    'phuc you', 'Phuc You', 'PHUC YOU', 'Regards, phuc you', 'Regards, Phuc you', 'Dear Phuc face',
    'phuc', 'Phuc', 'Phuc Off', 'Phuc Trump', 'Mr Phuc you', 'what the phuc', 'phuc nguyen',
    'Phuc Nguyen, phuc you',
    'my name is phuc you', 'Dear Phuc You, Nguyen',
  ])('still flags "phuc" in "%s"', (text) => {
    expect(matches(text)).toContain('fuck');
  });

  it.each([
    'lund', 'mera lund', 'Mera Lund', 'Lund', 'Mr Lund choos', 'LUND', 'mera Lund University',
    'in lund', 'Erik lund',
  ])('still flags "lund" in "%s"', (text) => {
    expect(matches(text)).toContain('lund');
  });

  it('clears only the name in a message that also has the abuse', () => {
    const text = 'Phuc Nguyen, phuc you';
    expect(verlux.detect(text).map(r => r.position)).toEqual([[13, 17]]);
  });
});

describe('clue 3: who it is aimed at', () => {
  it.each([
    'kutta ghar ke bahar hai', 'mera kutta bimar hai', 'ek kutta bhonk raha hai',
    'Hamara paltu kutta ghar mein hai',
  ])('is clean: "%s"', (text) => {
    expect(verlux.detect(text)).toEqual([]);
  });

  it.each([
    'kutta', 'tu kutta hai', 'tum kutta ho', 'woh kutta hai', 'saala kutta', 'kutta kahin ka',
    'tu kutta ghar ke bahar hai', 'kutta bahar nikal', 'yeh kutta ghar mein kya kar raha hai',
    'Rahul kutta ghar mein hai', 'mera boss kutta hai',
  ])('still flags "kutta" in "%s"', (text) => {
    expect(matches(text)).toContain('kutta');
  });
});

describe('abuse the context rules must not excuse', () => {
  it.each([
    // Spanish shares "un", "de" and "la" with French.
    ['retard', 'eres un retard de la vida'],
    ['retard', 'el retard de la clase'],
    ['retard', 'ese retard de la oficina'],
    // Said about a person in French.
    ['retard', 'ils sont des retard de la nature'],
    ['retard', 'elle est retard de la classe'],
    ['retard', 'u r le retard de la class'],
    // Spaced-out letters are a disguise, whatever the sentence says.
    ['retard', 'R e t a r d est dans le train et la gare'],
    ['kutta', 'k u t t a ghar ke bahar hai'],
    // A person called a dog, wherever they are.
    ['kutta', 'kutta manager bahar hai'],
    ['kutta', 'kutta Rahul ghar pe hai'],
    ['kutta', 'mera kutta boss ghar mein hai'],
    // A French sentence is not enough: it has to say "delay".
    ['retard', 'mon frere est le retard de la famille'],
    ['retard', 'regarde ce retard dans la rue et le parc'],
    ['retard', 'ton patron est un vrai retard avec les clients'],
    ['retard', 'quel retard ce mec de la compta'],
    ['retard', 'les retard dans notre equipe sont nuls'],
    ['retard', 'il est trop retard pour cette ecole'],
    ['retard', 'la mere du retard est dans le parc'],
    // Any word that is not about a dog keeps the flag.
    ['kutta', 'ek kutta ghar aaya aur bola manager hai'],
    ['kutta', 'kutta ghar baitha hai salary leke ceo hai'],
    ['kutta', 'kutta andar wala manager hai'],
    // Animals are used as insults, and "te" is usually "you", not "tea".
    ['negro', 'mi vecino es un perro negro de la calle'],
    ['negro', 'el jefe es un gato negro y feo'],
    ['negro', 'yo te negro la entrada para la fiesta'],
  ])('still flags "%s" in "%s"', (word, text) => {
    expect(matches(text)).toContain(word);
  });
});

describe('context rules on single words', () => {
  const entry = {
    word: 'zorgle', normalized: [], aliases: [], language: 'en',
    severity: 'low' as const, category: 'insult' as const, allowPartialMatch: false,
  };
  const withRules = (rules: object) => {
    const v = createInstance({ fuzzyMatch: false });
    v.addWords([{ ...entry, ...rules } as typeof entry]);
    return (text: string) => v.detect(text).length;
  };

  it('supports notFollowedBy, notPrecededBy and atClauseEnd', () => {
    const after = withRules({ notFollowedBy: ['machine', 'of joy'] });
    expect([after('zorgle machine'), after('a zorgle of joy'), after('zorgle of pain'), after('zorgle. Machine')])
      .toEqual([0, 0, 1, 1]);
    const before = withRules({ notPrecededBy: ['nice'] });
    expect([before('nice zorgle'), before('nice zorgle!'), before('bad zorgle')]).toEqual([0, 0, 1]);
    const end = withRules({ atClauseEnd: true });
    expect([end('you zorgle!'), end('zorgle parts')]).toEqual([1, 0]);
  });

  it('rejects malformed rules', () => {
    expect(() => withRules({ notFollowedBy: 'machine' })).toThrow(TypeError);
    expect(() => withRules({ atClauseEnd: 'yes' })).toThrow(TypeError);
  });
});
