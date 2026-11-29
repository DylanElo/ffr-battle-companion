const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const native = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');

function fixture({staggerOpener = false, mpPercent = 100, knowsCheap = true} = {}) {
  const fire = native.skills.find(skill => skill.id === 220010);
  const skill = (id, name, mag, cost) => ({...fire, id, name, mag, cost, element: 'None', breakDmg: 0, criticalHitRate: 0});
  const strong = skill(91001, 'Strong', 500, 10), cheap = skill(91002, 'Cheap', 10, 0);
  if (staggerOpener) cheap.breakDmg = 100;
  const burst = {...skill(91003, 'Burst', 100, 100), attr: 'LimitBurst', hasUnit: 'Tester'};
  const equipment = {weaponId: -1, armorId: -1, visionId: -1, accessoryIds: []};
  const character = {id: 1, name: 'Tester', levelParamId: 1, baseSkillEquipCost: 100, passiveIds: [1004],
    stats: {HitPoint: 500, MagicPoint: 10, Attack: 100, Intelligence: 100, Defence: 10, Mind: 10, Agility: 50}};
  const catalog = {...native, characters: [character], skills: [strong, cheap, burst], skillRules: rules,
    passives: native.passives.filter(p => p.id === 1004),
    effects: native.effects.map(e => e.id === 1014 ? {...e, params: [staggerOpener ? 50 : 100, ...e.params.slice(1)]} : e),
    statGrowth: {1: {rows: [{level: 1, requiredExperience: 0, adds: {}, skillIds: []}]}},
    visions: [], masterSkills: [], artifacts: [], equipment: []};
  const saved = {id: 1, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
    activeSkillIds: knowsCheap ? [strong.id, cheap.id] : [strong.id], equippedSkillIds: [-1, -1], equipment};
  const snapshot = {characters: [saved], resonances: [], inventory: [], party: [1], player: {difficulty: 'Normal'}};
  const enemy = {id: 2, name: 'Target', level: 1, stats: {MaxHitPoint: 1e9, MaxBreakPoint: staggerOpener ? 1 : 1e9, Defence: 1, Mind: 1, Agility: 0}, resistances: {}, passiveIds: []};
  const model = Battle.createModel(catalog, snapshot, enemy, {rounds: staggerOpener ? 1 : 2, goals: ['damage'], broken: !staggerOpener, mpPercent});
  const input = {characterId: 1, visionId: -1, equipment, equippedSkillIds: []};
  const command = id => model.evaluate({...input, fixedActionId: id}).turn;
  function fixed(phases) {
    const first = phases[0];
    return model.evaluate({...input, fixedRoute: {skillId: first.leaves[0].skillId,
      turn: {...first, explicitPolicy: true, rotationTurns: phases, stateful: true}}});
  }
  return {model, input, strong, cheap, burst, command, fixed};
}

test('a ready LB beats the cheap second command without displacing the stronger first command', () => {
  const {strong, cheap, burst, command, fixed} = fixture();
  const result = fixed([command(strong.id), command(cheap.id)]);
  assert.equal(result.valid, true, result.reason);
  assert.deepEqual(result.limitUses.map(row => [row.round, row.skillId]), [[2, burst.id]]);
  assert.deepEqual(result.resourceEvents.filter(row => row.skillId === strong.id).map(row => row.round), [1]);
  assert.equal(result.remainingMp, 0);
});

test('damage policy can use a ready LB when the next strong command cannot be paid', () => {
  const {model, input, strong, burst, command, fixed} = fixture();
  const repeated = fixed([command(strong.id), command(strong.id)]);
  assert.deepEqual(repeated.limitUses.map(row => [row.round, row.skillId]), [[2, burst.id]]);
  assert.equal(repeated.mpExhaustedRounds.length, 0);
  const result = model.evaluate({...input, fixedActionId: strong.id, exhaustiveActions: true});
  assert.equal(result.actionSearch.complete, true);
  assert.deepEqual(result.limitUses.map(row => [row.round, row.skillId]), [[2, burst.id]]);
  assert.equal(result.mpExhaustedRounds.length, 0);
});

test('an LB charged by a weak opener leaves a stronger Additional selection in place', () => {
  const {strong, cheap, command, fixed} = fixture({staggerOpener: true});
  const result = fixed([command(cheap.id), command(strong.id)]);
  assert.equal(result.valid, true, result.reason);
  assert.deepEqual(result.limitUses, []);
  assert.ok(result.resourceEvents.some(row => row.skillId === strong.id && row.phase === 'additional'));
});

test('a charged opening LB is a legal attack when the only ordinary spell is unaffordable at zero MP', () => {
  const {model, input, burst, strong} = fixture({mpPercent: 0, knowsCheap: false});
  const result = model.evaluate({...input, exhaustiveActions: true});
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.actionSearch.complete, true);
  assert.ok(result.actionSearch.legal > 0);
  assert.deepEqual(result.limitUses.map(row => [row.round, row.skillId]), [[1, burst.id]]);
  assert.equal(result.availableMp, 0);
  assert.ok(result.fightDamage > 0);
  assert.ok(!result.resourceEvents.some(row => row.skillId === strong.id));
});
