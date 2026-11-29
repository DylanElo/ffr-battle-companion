const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const Passives = require('../docs/passives.js');
const stock = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');

const catalog = { ...stock, skillRules };
const omega = catalog.enemies.find(enemy => enemy.id === 4023);
const sakura = 1008, nichol = 1005;
const meteor = 220350, faith = 230110;
const magicAttackPlusTen = 1310, tenebrousRites = 1430;

function member(id, level, attack, abilities) {
  const character = stock.characters.find(row => row.id === id);
  const growth = stock.statGrowth[character.levelParamId].rows;
  const experience = growth.filter(row => row.level <= level).reduce((sum, row) => sum + row.requiredExperience, 0);
  return {
    id, experience, joinStatus: 'Join', usable: true, baseParameters: [],
    activeSkillIds: [attack], equippedSkillIds: [...abilities, ...Array(8 - abilities.length).fill(-1)],
    equipment: { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [-1, -1] },
  };
}

function scenario(people, options, resonances = [
  { id: 13108, awakeningPoints: 0, sync: [{ characterId: sakura, points: 10 }] },
  { id: 13127, awakeningPoints: 0, sync: [{ characterId: sakura, points: 395 }] },
]) {
  const snapshot = {
    characters: people, party: people.map(person => person.id), inventory: [],
    resonances,
    player: { difficulty: 'Normal' },
  };
  // Hold incoming damage at zero to isolate outgoing spells and the order of allies' actions.
  return Battle.createModel(catalog, snapshot, omega, {
    goals: ['damage'], difficulty: 'Normal', incomingMode: 'fixed', incomingDamage: 0,
    rounds: 1, partySize: people.length, ...options,
  });
}

function loadout(model, person, attack) {
  const input = {
    characterId: person.id, equipment: person.equipment, visionId: person.equipment.visionId,
    equippedSkillIds: person.equippedSkillIds.filter(id => id > 0), fixedActionId: attack,
  };
  const evaluation = model.evaluate(input);
  assert.equal(evaluation.valid, true, evaluation.reason);
  assert.equal(evaluation.skillId, attack);
  return { ...input, evaluation };
}

test('the stock Omega uses its native Colosseum stats and weighted AI moves', () => {
  assert.ok(omega && omega.isBoss);
  assert.deepEqual([omega.name, omega.category, omega.race, omega.level], ['Omega', 'Boss', 'Machina', 99]);
  assert.deepEqual([omega.stats.MaxHitPoint, omega.stats.MaxBreakPoint, omega.stats.Mind], [9999999, 15000, 1210]);
  assert.deepEqual([omega.resistances.Thunder, omega.statusResistances.MindDown], ['Weakness', 30]);
  assert.deepEqual(omega.missingSkillIds, [571510]);
  const model = scenario([member(sakura, 99, 407010, [meteor])], { incomingMode: 'boss' });
  const threat = model.scenario.bossThreat;
  assert.deepEqual(threat.pools.map(pool => pool.map(move => [move.id, move.share])), [
    [[500380, 0.5], [500400, 0.3], [500750, 0.2]],
    [[571520, 0.4], [571530, 0.3], [505200, 0.3]],
  ]);
  // Wave Cannon is scripted. A static AI pool cannot tell when its countdown reaches zero.
  assert.ok(threat.excludedSkillIds.includes(505120));
  assert.ok(!threat.skillIds.includes(505120));
});

test('Deshell reverses the ranking of two legal Sakura Meteor builds against Omega', () => {
  const deshell = Passives.battleEffectOptions(catalog).find(effect => effect.status === 'MindDown');
  assert.equal(deshell.skillId, 230090);
  function damage(passive, assumedEffects) {
    const caster = member(sakura, 99, 407010, [meteor, passive]);
    const model = scenario([caster], { assumedEffects, debuffOutcome: 'landed' });
    return loadout(model, caster, meteor).evaluation.fightDamage;
  }
  // Tenebrous Rites activates on a debuffed opponent. Magic Attack +10% is unconditional.
  assert.ok(damage(magicAttackPlusTen, []) > damage(tenebrousRites, []));
  assert.ok(damage(tenebrousRites, ['MindDown']) > damage(magicAttackPlusTen, ['MindDown']));
});

test('Expert Omega distinguishes Terra and Roselia opening buffs from four landed debuffs on Meteor', () => {
  const synced = stock.visions.map(vision => ({
    id: vision.id, awakeningPoints: vision.awakening.at(-1).requiredPoints,
    sync: [{ characterId: sakura, points: vision.synchro.at(-1).requiredPoints }],
  }));
  const tipTop = 1428, aggravation = 1468;
  const openings = ['IntelligenceUp', 'MindFocus', 'SageEye'];
  const debuffs = ['AttackDown', 'DeffenceDown', 'IntelligenceDown', 'MindDown'];
  function cast(abilities, assumedEffects) {
    const caster = member(sakura, 99, 407010, [meteor, ...abilities]);
    caster.equipment = { visionId: 13108, weaponId: 10890, armorId: 11502, accessoryIds: [12096, 12056] };
    const model = scenario([caster], { difficulty: 'Expert', assumedEffects }, synced);
    return loadout(model, caster, meteor).evaluation;
  }
  const none = cast([], []), tip = cast([tipTop], []), idle = cast([tipTop, aggravation], []);
  const debuffed = cast([tipTop], debuffs), both = cast([tipTop, aggravation], debuffs);
  const factor = result => result.leafResults[0].common.outgoingFactor;
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} versus ${expected}`);
  assert.equal(idle.skillBudget, 516);
  assert.equal(idle.skillCost, 55);
  assert.deepEqual(debuffs.map(status => omega.statusResistances[status]), [30, 30, 30, 30]);
  close(factor(tip) - factor(none), 0.45);
  assert.equal(tip.fightDamage, idle.fightDamage);
  assert.equal(cast([tipTop, aggravation], openings).fightDamage, idle.fightDamage);
  close(factor(both) - factor(debuffed), 0.6);
  assert.ok(both.fightDamage > debuffed.fightDamage);
});

test('Nichol must provide Faith before Sakura casts for the party to count the effect', () => {
  function forecast(nicholLevel, canCastFaith) {
    const caster = member(sakura, 99, 407010, [meteor]);
    const support = member(nichol, nicholLevel, 405010, canCastFaith ? [faith] : []);
    const model = scenario([caster, support], { effectRequests: { [sakura]: ['IntelligenceUp'] } });
    const party = model.evaluateParty([loadout(model, caster, meteor), loadout(model, support, 405010)]);
    const coverage = party.effectCoverage.find(row => row.characterId === sakura && row.status === 'IntelligenceUp');
    assert.ok(coverage && coverage.totalActions > 0);
    return { party, coverage };
  }
  const noProvider = forecast(99, false);
  const early = forecast(99, true);
  // Nichol learns Faith at level 13; this slower provider can still cast it legally.
  const late = forecast(13, true);
  assert.equal(noProvider.coverage.coveredActions, 0);
  assert.equal(noProvider.coverage.state, 'unavailable');
  assert.ok(early.coverage.providers.some(p => p.characterId === nichol && p.skillId === faith));
  assert.equal(early.coverage.coveredActions, early.coverage.totalActions);
  assert.equal(late.coverage.coveredActions, 0);
  assert.equal(late.coverage.state, 'late');
  const meteorDamage = ({ party }) => party.stateLeafResults[sakura].find(leaf => leaf.skillId === meteor).damage;
  assert.ok(meteorDamage(early) > meteorDamage(noProvider));
  assert.equal(meteorDamage(late), meteorDamage(noProvider));
  assert.ok(early.party.remainingMp[nichol] < noProvider.party.remainingMp[nichol]);
});
