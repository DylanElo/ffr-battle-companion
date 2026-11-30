const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const stock = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');

const strike = 401010, faith = 230110, assail = 405060, charge = 405070, sageEye = 407080, deshell = 230090;
const equipment = { weaponId: -1, armorId: -1, accessoryIds: [], visionId: -1 };

function forecast(units, requests, { rounds = 1, resistances = {}, initiativeJitter = true, ...options } = {}) {
  const characters = units.map((unit, i) => ({
    id: i + 1, name: 'Party member ' + (i + 1), levelParamId: i + 1, baseSkillEquipCost: 500,
    passiveIds: unit.innate || [],
    stats: { HitPoint: 1000, MagicPoint: unit.mp ?? 100, Attack: 100, Intelligence: 100, Defence: 10, Mind: 10, Agility: unit.speed },
  }));
  const people = characters.map(({ id }, i) => ({
    id, experience: 0, joinStatus: 'Join', usable: true, baseParameters: [], activeSkillIds: [strike],
    equippedSkillIds: units[i].equipped || [], equipment,
  }));
  const catalog = {
    ...stock, skillRules, characters, visions: [], equipment: [], artifacts: [], masterSkills: [],
    battleRules: initiativeJitter ? stock.battleRules : {
      ...stock.battleRules, actionTimeCalcValueWithAgilityRatio: 0, actionTimeCalcValueWithFixValue: 0,
    },
    statGrowth: Object.fromEntries(people.map((person, i) => [
      person.id, { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: units[i].learned || [] }] },
    ])),
  };
  const snapshot = { characters: people, party: people.map(person => person.id), inventory: [], resonances: [], player: { difficulty: 'Normal' } };
  const enemy = {
    id: 90, level: 1, passiveIds: [], resistances: {}, statusResistances: resistances,
    stats: { MaxHitPoint: 1000000, MaxBreakPoint: 1000000, Mind: 10, Defence: 10, Agility: 0 },
  };
  const model = Battle.createModel(catalog, snapshot, enemy, {
    rounds, incomingDamage: 0, goals: ['damage'], partySize: units.length, effectRequests: requests, ...options,
  });
  const members = people.map(person => {
    const input = { characterId: person.id, visionId: -1, equipment, equippedSkillIds: person.equippedSkillIds, fixedActionId: strike };
    const evaluation = model.evaluate(input);
    assert.ok(evaluation.valid, evaluation.reason);
    return { ...input, evaluation };
  });
  return model.evaluateParty(members);
}

test('Nichol’s group formations occupy different normal turns and a paid formation persists for three rounds', () => {
  const party = forecast([{ speed: 2000, equipped: [assail, charge] }, { speed: 1 }], {
    2: ['OffensiveFormation', 'ChargeFormation'],
  }, { rounds: 4 });
  const casts = party.resourceEvents[1].filter(event => event.kind === 'ally-buff');
  assert.deepEqual(casts.map(event => event.round), [1, 2, 4]);
  assert.deepEqual(new Set(casts.map(event => event.skillId)), new Set([assail, charge]));
  assert.deepEqual(casts.map(event => event.mpCost), [6, 6, 6]);
  assert.equal(casts[0].skillId, casts[2].skillId);
  assert.deepEqual(party.effectCoverage.map(row => row.coveredActions).sort(), [3, 4]);
  assert.deepEqual(party.effectCoverage.find(row => row.coveredActions === 3).roundCoverage, [0, 1, 1, 1]);
  assert.equal(party.effectCoverageFraction, 7 / 8);
  assert.equal(party.remainingMp[1], 82);
  assert.equal(party.supportPolicies.filter(policy => policy.kind === 'requested').length, 2);
});

test('a slower provider misses the opening window and covers the following rounds', () => {
  const party = forecast([{ speed: 1, equipped: [faith] }, { speed: 2000 }], { 2: ['IntelligenceUp'] }, { rounds: 3 });
  const [row] = party.effectCoverage;
  assert.deepEqual(row.roundCoverage, [0, 1, 1]);
  assert.equal(row.coveredActions, 2);
  assert.equal(row.lateActions, 1);
  assert.equal(party.effectCoverageFraction, 2 / 3);
});

test('different providers can satisfy two requests in the same round and a duplicate provider keeps its attack', () => {
  const party = forecast([
    { speed: 5000, equipped: [assail] }, { speed: 1000, equipped: [assail, charge] }, { speed: 1 },
  ], { 3: ['OffensiveFormation', 'ChargeFormation'] }, { rounds: 2 });
  assert.equal(party.effectCoverageFraction, 1);
  assert.deepEqual([1, 2].map(id => party.resourceEvents[id].filter(event => event.kind === 'ally-buff').map(e => [e.round, e.skillId])),
    [[[1, assail]], [[1, charge]]]);
  const formation = party.effectCoverage.find(row => row.status === 'OffensiveFormation');
  assert.deepEqual(formation.providers.map(source => [source.characterId, source.supplied]), [[1, true], [2, false]]);
});

test('a faster versatile provider leaves a shared spell to a slower specialist', () => {
  const party = forecast([
    { speed: 5000, equipped: [assail, charge] }, { speed: 1000, equipped: [assail] }, { speed: 1 },
  ], { 3: ['OffensiveFormation', 'ChargeFormation'] });
  assert.equal(party.effectCoverageFraction, 1);
  assert.deepEqual([1, 2].map(id => party.resourceEvents[id].filter(event => event.requested).map(event => event.skillId)),
    [[charge], [assail]]);
});

test('Haste moves a formation caster ahead next round after the opening turn order was set', () => {
  const haste = 230130;
  const units = [{ speed: 900, equipped: [haste] }, { speed: 100, equipped: [assail, charge] }, { speed: 125 }];
  const formations = ['OffensiveFormation', 'ChargeFormation'];
  const options = { rounds: 2, initiativeJitter: false };
  const withHaste = forecast(units, { 2: ['Haste'], 3: formations }, options);
  const without = forecast([{ speed: 900 }, ...units.slice(1)], { 3: formations }, options);
  const covered = result => result.effectCoverage.filter(row => row.characterId === 3).map(row => row.roundCoverage);
  assert.deepEqual(covered(withHaste), [[0, 1], [0, 1]]);
  assert.deepEqual(covered(without), [[0, 1], [0, 0]]);
});

test('a single landed Purging Blade keeps its attack damage and supplies two real debuffs for one payment', () => {
  const purgingBlade = 446310;
  const party = forecast([{ speed: 2000, equipped: [purgingBlade, deshell] }, { speed: 1 }],
    { 2: ['DeffenceDown', 'MindDown'] });
  const casts = party.resourceEvents[1].filter(event => event.requested);
  assert.equal(casts.length, 1);
  assert.equal(casts[0].skillId, purgingBlade);
  assert.equal(casts[0].mpCost, 40);
  assert.ok(casts[0].damage > 0);
  assert.equal(party.effectCoverageFraction, 1);
  assert.ok(party.effectCoverage.every(row => row.providers.some(source => source.skillId === purgingBlade && source.supplied)));
});

test('self-only, unequipped, unaffordable and immune sources have different coverage explanations', () => {
  const party = forecast([
    { speed: 1000, equipped: [sageEye, deshell, faith], mp: 0, learned: [assail] }, { speed: 1 },
  ], { 2: ['SageEye', 'OffensiveFormation', 'IntelligenceUp', 'MindDown'] },
  { resistances: { MindDown: 100 }, debuffOutcome: 'landed', assumedEffects: ['IntelligenceUp'] });
  const rows = Object.fromEntries(party.effectCoverage.map(row => [row.status, row]));
  assert.deepEqual([rows.SageEye, rows.OffensiveFormation].map(row => [row.state, row.providers.length]),
    [['unavailable', 0], ['unavailable', 0]]);
  assert.equal(rows.IntelligenceUp.state, 'unmet');
  assert.equal(rows.IntelligenceUp.providers[0].skillId, faith);
  assert.equal(rows.MindDown.state, 'unavailable');
  assert.match(rows.MindDown.providers[0].blockedReason, /resist/i);
  assert.equal(party.effectCoverageFraction, 0);
});

test('coverage explains when teammates cannot supply a self-only effect to a kept build', () => {
  const party = forecast([{ speed: 1000, equipped: [sageEye] }, { speed: 10 }],
    { 2: ['SageEye', 'IntelligenceUp'] }, { fixedBuilds: { 2: { ...equipment, equippedSkillIds: [] } } });
  const [selfOnly, allyBuff] = party.effectCoverage;
  assert.match(selfOnly.reason, /only affects its user/i);
  assert.match(allyBuff.reason, /no equipped source/i);
});

test('a native opening passive is usable immediately without borrowing another character’s turn or MP', () => {
  const party = forecast([{ speed: 1, equipped: [faith] }, { speed: 1000, innate: [1304] }], {
    2: ['IntelligenceUp'],
  }, { rounds: 3 });
  const [row] = party.effectCoverage;
  assert.equal(row.state, 'covered');
  assert.ok(row.providers.some(source => source.passiveId === 1304 && source.supplied));
  assert.ok(row.providers.some(source => source.skillId === faith && !source.supplied));
  assert.equal(party.resourceEvents[1].filter(event => event.skillId === faith).length, 0);
});
