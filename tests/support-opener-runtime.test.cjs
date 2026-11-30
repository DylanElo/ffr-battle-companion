const test = require('node:test');
const assert = require('node:assert/strict');
const stock = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');
const Battle = require('../docs/battle.js');

const arms = 400650, dualcast = 400730, doubleAction = 400710, fluid = 405120;
const formations = [405060, 405070, 405080, 405110];
const statuses = ['OffensiveFormation', 'ChargeFormation', 'IronWallFormation', 'BreathRecoveryFormation'];
const empty = { weaponId: -1, armorId: -1, accessoryIds: [], visionId: -1 };

function fight({commands = formations, requests = statuses, passives = [], mp = 500, rounds = 1, speed = 100000,
  recipientSkills = [220010], compare = true, filler = 401010} = {}) {
  const characters = [7, 9].map((id, i) => ({ id, name: 'Unit ' + id, levelParamId: id, baseSkillEquipCost: 500,
    passiveIds: i ? [1468] : passives, stats: {HitPoint: 2000, MagicPoint: i ? 500 : mp, Agility: i ? 1000 : speed,
      Intelligence: 100, Attack: i ? 120 : 5, Defence: 20, Mind: 20} }));
  const catalog = {...stock, skillRules: rules, characters, visions: [], equipment: [], masterSkills: [], artifacts: [],
    statGrowth: Object.fromEntries(characters.map(c => [c.id, {rows: [{level: 1, requiredExperience: 0, adds: {}, skillIds: []}]}]))};
  const people = characters.map((c, i) => ({id: c.id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
    activeSkillIds: i ? recipientSkills : [filler, ...commands], equipment: empty, equippedSkillIds: []}));
  const snapshot = {characters: people, party: [7, 9], resonances: [], inventory: [], player: {difficulty: 'Normal'}};
  const enemy = {id: 44, level: 1, passiveIds: [], resistances: {}, statusResistances: {},
    stats: {MaxHitPoint: 1e8, MaxBreakPoint: 1e8, Mind: 10, Defence: 10, Agility: 0}};
  const model = Battle.createModel(catalog, snapshot, enemy, {rounds, goals: ['damage'], incomingDamage: 0, partySize: 2,
    fixedBuilds: {9: {actionId: recipientSkills[0]}}, effectRequests: {9: requests}});
  const members = people.map((p, i) => {
    const input = {characterId: p.id, visionId: -1, equipment: empty, equippedSkillIds: [], fixedActionId: i ? recipientSkills[0] : filler};
    const evaluation = model.evaluate(input);
    assert.ok(evaluation.valid, evaluation.reason);
    return {...input, evaluation};
  });
  return model.evaluateParty(members, {compareSupportPolicies: compare, requestedOnly: true});
}

test('two formations use one complete Arms command and pay for its wrapper and both leaves', () => {
  const sim = fight({commands: [arms, ...formations.slice(0, 2)], requests: statuses.slice(0, 2)});
  assert.deepEqual(sim.effectCoverage.map(r => r.roundCoverage), [[1], [1]]);
  const turn = sim.supportOpeners[0];
  assert.equal(turn.characterId, 7);
  assert.deepEqual(turn.beforeCharacterIds, [9]);
  assert.deepEqual(turn.wrappers, [{skillId: arms, mpCost: 40}]);
  assert.deepEqual(new Set(turn.actions.map(a => a.skillId)), new Set(formations.slice(0, 2)));
  assert.equal(turn.mpSpent, 52);
  assert.equal(sim.remainingMp[7], 448);
});

test('a short MP budget or an ineligible selector leaves just one formation before the ally', () => {
  for (const options of [{commands: [arms, ...formations], mp: 51}, {commands: [dualcast, doubleAction, ...formations]}]) {
    const sim = fight(options);
    assert.equal(sim.effectCoverage.reduce((sum, row) => sum + row.coveredActions, 0), 1);
    assert.ok(sim.supportOpeners.every(turn => turn.actions.filter(action => formations.includes(action.skillId)).length === 1));
    if (!options.commands.includes(arms)) assert.ok(sim.supportOpeners.every(turn => !turn.wrapperIds.length));
  }
});

test('the opening Fluid Warfare grants one further paid normal selection after the complete Arms root', () => {
  const sim = fight({commands: [arms, ...formations], passives: [1509, 1049], mp: 120});
  assert.deepEqual(sim.effectCoverage.map(r => r.roundCoverage), [[1], [1], [1], [1]]);
  const turns = sim.supportOpeners;
  assert.equal(turns.length, 2);
  assert.ok(turns.every(turn => turn.wrapperIds[0] === arms && turn.beforeCharacterIds.includes(9)));
  assert.equal(turns[1].grantEffectId, 54225);
  assert.ok(formations.includes(turns[1].grantSkillId));
  assert.equal(turns.reduce((sum, turn) => sum + turn.mpSpent, 0), 120);
  assert.equal(sim.remainingMp[7], 0);
});

test('a faster recipient misses opener coverage even though the provider completes both roots later that round', () => {
  const sim = fight({commands: [arms, ...formations], passives: [1509], speed: 1});
  assert.deepEqual(sim.effectCoverage.map(r => r.roundCoverage), [[0], [0], [0], [0]]);
  assert.ok(sim.supportOpeners.every(turn => !turn.beforeCharacterIds.includes(9)));
});

test('an equipped Fluid Warfare cast can occupy the first Arms slot and earn another complete root', () => {
  const sim = fight({commands: [arms, fluid, ...formations]});
  assert.equal(sim.effectCoverage.reduce((sum, row) => sum + row.coveredActions, 0), 3);
  const [first, refunded] = sim.supportOpeners;
  assert.deepEqual(first.wrapperIds, [arms]);
  assert.equal(first.actions[0].skillId, fluid);
  assert.ok(formations.includes(first.actions[1].skillId));
  assert.equal(refunded.grantEffectId, 54207);
  assert.equal(refunded.grantSkillId, first.actions[1].skillId);
  assert.equal(first.actions[0].mpCost, 30);
});

test('the opening refund expires after three rounds; a paid refresh extends it without a second refund in the same round', () => {
  const base = {passives: [1509], rounds: 5, mp: 700};
  const opener = fight({...base, commands: [arms, ...formations]});
  assert.equal(opener.supportOpeners.some(turn => turn.round > 3 && turn.grantEffectId), false);
  const refreshed = fight({...base, commands: [arms, fluid, ...formations]});
  assert.ok(refreshed.supportOpeners.some(turn => turn.round === 3 && turn.actions.some(action => action.skillId === fluid)));
  const refunds = refreshed.supportOpeners.filter(turn => turn.grantEffectId);
  assert.equal(new Set(refunds.map(turn => turn.round)).size, refunds.length);
  assert.ok(refunds.some(turn => turn.round === 4));
});

test('when only the opening refund exists, refreshing paid formations before expiry can cover all five turns', () => {
  const sim = fight({commands: [arms, ...formations], passives: [1509], rounds: 5, mp: 400});
  assert.deepEqual(sim.effectCoverage.map(row => row.roundCoverage), statuses.map(() => [1, 1, 1, 1, 1]));
  const refreshed = sim.supportOpeners.filter(root => root.round === 3);
  assert.deepEqual(new Set(refreshed.flatMap(root => root.actions.map(action => action.skillId))), new Set(formations));
  assert.equal(refreshed.reduce((sum, root) => sum + root.mpSpent, 0), 120);
  assert.ok(refreshed.flatMap(root => root.actions).every(action => action.earlyRefresh));
  assert.ok(sim.remainingMp[7] <= 400 - 240);
});

test('one useful spell may be paired with a paid damaging child in Dualcast', () => {
  const faith = 230110, fire = 220010;
  const sim = fight({commands: [dualcast, faith], filler: fire, requests: ['IntelligenceUp']});
  assert.deepEqual(sim.effectCoverage[0].roundCoverage, [1]);
  assert.deepEqual(sim.supportOpeners[0].wrapperIds, [dualcast]);
  assert.deepEqual(sim.supportOpeners[0].actions.map(action => [action.skillId, action.support]), [[faith, true], [fire, false]]);
});
