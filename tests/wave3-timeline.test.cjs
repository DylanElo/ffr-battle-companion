const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const native = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');

const baseChar = native.characters.find(c => c.id === 1001);
const eqEmpty = { weaponId: -1, armorId: -1, accessoryIds: [], visionId: -1 };
const dummyEnemy = (extra = {}) => ({
  id: 99000, name: 'Timeline Boss', level: 50,
  stats: { MaxHitPoint: 1e9, MaxBreakPoint: 100, Defence: 50, Mind: 50, Agility: 30, ...(extra.stats || {}) },
  resistances: extra.resistances || {},
  statusResistances: extra.statusResistances || {},
  passiveIds: extra.passiveIds || [],
  skillIds: extra.skillIds || [],
  effectBundles: extra.effectBundles || [],
});
const makePerson = (id, active, equipped = []) => ({
  id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
  activeSkillIds: active,
  equippedSkillIds: [...equipped, ...Array(Math.max(0, 8 - equipped.length)).fill(-1)],
  equipment: { ...eqEmpty },
});

const TIMELINE_KEYS = [
  'round', 'phase', 'actorId', 'actorKind', 'skillId', 'wrapperIds',
  'targetIds', 'damage', 'breakDamage', 'staggerGaugeAfter', 'triggeredStagger',
  'hpBefore', 'hpAfter', 'mpBefore', 'mpAfter', 'appliedStatuses',
  'missed', 'reflected', 'skipReason',
];

test('Phase 3A: recordTimeline defaults to false and leaves search outputs free of timeline overhead', () => {
  const atk = { ...native.skills.find(s => s.id === 414700), id: 98001, name: 'Strike', cost: 10, equipCost: 0, mag: 200, breakDmg: 60, criticalHitRate: 0 };
  const catalog = {
    ...native, skillRules: rules,
    characters: [{ ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 200, MagicPoint: 100, Agility: 50 } }],
    skills: [atk], passives: [], effects: native.effects, equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snap = { characters: [makePerson(1, [atk.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
  const model = Battle.createModel(catalog, snap, dummyEnemy(), { goals: ['damage'], rounds: 2 });

  const soloDefault = model.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, current: true });
  assert.equal(soloDefault.valid, true);
  assert.equal(soloDefault.timeline, undefined);

  const partyDefault = model.evaluateParty([{ characterId: 1, visionId: -1, equipment: eqEmpty, evaluation: soloDefault }]);
  assert.equal(partyDefault.timeline, undefined);
});

test('Phase 3A: solo evaluate with recordTimeline captures chronological damage, stagger, LB, and MP skip events', () => {
  const atk = { ...native.skills.find(s => s.id === 414700), id: 98101, name: 'Breaker Slash', cost: 30, equipCost: 0, mag: 250, breakDmg: 120, criticalHitRate: 0 };
  const lb = { ...native.skills.find(s => s.id === 401030), id: 98102, name: 'Mega Flare', hasUnit: 'ChronoTester', cost: 100, mag: 900, breakDmg: 0, criticalHitRate: 0 };
  const catalog = {
    ...native, skillRules: rules,
    characters: [{ ...baseChar, id: 1, name: 'ChronoTester', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 220, MagicPoint: 12, Agility: 60 } }],
    skills: [atk, lb], passives: [], effects: native.effects, equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snap = { characters: [makePerson(1, [atk.id, lb.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
  // MP=12 allows atk (10 MP) in round 1 (which breaks boss? breakDmg=120 >= 100 triggers stagger -> +25 LB / wait enemyCount=1 -> +50 LB; or passive/setup):
  // Test round 1 attack -> stagger, round 1 additional attack (skipped for MP!), round 2 skipped for MP!
  const model = Battle.createModel(catalog, snap, dummyEnemy({ stats: { MaxBreakPoint: 10 } }), { goals: ['damage', 'stagger'], rounds: 2, mpPercent: 100 });
  const ev = model.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, current: true, fixedActionId: atk.id, recordTimeline: true });

  assert.equal(ev.valid, true);
  assert.ok(Array.isArray(ev.timeline) && ev.timeline.length >= 2);
  for (const row of ev.timeline) {
    for (const key of TIMELINE_KEYS) assert.ok(key in row, `timeline event missing key ${key}`);
  }
  const first = ev.timeline[0];
  assert.equal(first.round, 1);
  assert.equal(first.phase, 'normal');
  assert.equal(first.actorId, 1);
  assert.equal(first.actorKind, 'ally');
  assert.equal(first.skillId, atk.id);
  assert.deepEqual(first.targetIds, [99000]);
  assert.ok(first.damage > 0);
  assert.equal(first.triggeredStagger, true);
  assert.equal(first.staggerGaugeAfter, 0);
  assert.equal(first.mpBefore, 47);
  assert.equal(first.mpAfter, 17);

  const skips = ev.timeline.filter(e => e.skipReason);
  assert.ok(skips.length >= 1, 'subsequent unaffordable additional/round-2 turn must record skipReason');
  assert.match(skips[0].skipReason, /MP/i);
});

test('Phase 3A: party evaluateParty with recordTimeline captures wrappers, ally buffs, and staggered boss turns chronologically', () => {
  const fire = native.skills.find(s => s.id === 220030);
  const dualcast = native.skills.find(s => s.id === 400730);
  const braveEff = { ...native.effects.find(e => e.id === 16101), id: 98210, status: 'AttackUp', params: [40, 0, -1, 0, -1, 1, -1, -1, -1, 0, -1, -1, -1, -1, -1], duration: 3 };
  const brave = {
    ...native.skills.find(s => s.id === 230100), id: 98201, name: 'Party Brave', cost: 5, equipCost: 0, relation: 'Friendlies', target: 'Group',
    effects: [braveEff.id],
    effectBundles: [{ effectId: braveEff.id, TargetType: 'SkillTarget', targetRelation: 'Friendlies', activeSkillAddTiming: 'AfterDamageCalculation', passiveSkillAddTiming: 'None', conditionData: { Condition: 'None' } }],
  };
  const smash = { ...native.skills.find(s => s.id === 414700), id: 98202, name: 'Hard Smash', cost: 0, equipCost: 0, mag: 300, breakDmg: 150, criticalHitRate: 0 };
  const spell = { ...fire, id: 98203, name: 'Bolt', cost: 5, equipCost: 0, mag: 200, breakDmg: 0, criticalHitRate: 0 };
  const bossHit = { ...native.skills.find(s => s.id === 500130), id: 98290, name: 'Boss Swipe', target: 'Group', mag: 100, breakDmg: 0, dmgType: 'Physic', calcType: 'Physic', relation: 'Enemies' };

  const catalog = {
    ...native, skillRules: rules,
    characters: [
      { ...baseChar, id: 1, name: 'Buffer', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, HitPoint: 5000, Attack: 120, Intelligence: 250, MagicPoint: 200, Agility: 90 } },
      { ...baseChar, id: 2, name: 'Attacker', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, HitPoint: 5000, Attack: 280, Intelligence: 100, MagicPoint: 200, Agility: 70 } },
    ],
    skills: [dualcast, spell, brave, smash, bossHit], passives: [], effects: [...native.effects, braveEff],
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snap = {
    characters: [
      makePerson(1, [dualcast.id, spell.id, brave.id]),
      makePerson(2, [smash.id]),
    ],
    inventory: [], resonances: [], party: [1, 2], player: { difficulty: 'Normal' },
  };
  const enemy = { ...dummyEnemy({ stats: { Attack: 100, MaxBreakPoint: 10, Agility: 10 }, skillIds: [bossHit.id] }), isBoss: true };
  const m = Battle.createModel(catalog, snap, enemy, { goals: ['damage'], rounds: 2, partySize: 2, incomingMode: 'boss', assumedEffects: [{ characterId: 2, status: 'AttackUp' }] });
  const e1 = m.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, current: true });
  const e2 = m.evaluate({ characterId: 2, visionId: -1, equipment: eqEmpty, current: true });
  const party = m.evaluateParty(
    [{ characterId: 1, visionId: -1, equipment: eqEmpty, evaluation: e1 }, { characterId: 2, visionId: -1, equipment: eqEmpty, evaluation: e2 }],
    { recordTimeline: true }
  );

  assert.ok(Array.isArray(party.timeline) && party.timeline.length >= 4);
  const buffEvents = party.timeline.filter(row => row.actorId === 1 && row.skillId === brave.id);
  assert.ok(buffEvents.length >= 1, 'Buffer should record casting Party Brave');
  assert.ok(buffEvents[0].appliedStatuses.includes('AttackUp'), 'appliedStatuses must include delivered AttackUp buff');

  const bossEvents = party.timeline.filter(row => row.actorKind === 'boss');
  assert.ok(bossEvents.length >= 1, 'Boss turn (or Staggered skip) should be recorded in timeline');
  assert.equal(bossEvents.some(row => row.skipReason === 'Staggered'), true, 'Attacker breaking on Round 1 should leave Boss staggered/skipped on Round 1');
});

test('Phase 3A: timeline records Dualcast wrapperIds and Limit Burst execution chronologically', () => {
  const fire = native.skills.find(s => s.id === 220030);
  const dualcast = native.skills.find(s => s.id === 400730);
  const lb = { ...native.skills.find(s => s.id === 401030), id: 98302, name: 'Limit Flare', hasUnit: 'WrapperTester', cost: 100, mag: 1200, breakDmg: 0, criticalHitRate: 0 };
  const initLbEff = { ...native.effects.find(e => e.id === 1385), id: 98310, type: 'InitialLimitBurstPoint', params: [60, -1, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1], duration: -1, proceedTiming: 'None', applyTiming: 'SpawnUnit' };
  const initLbPassive = {
    id: 98320, name: 'Auto LB 60', equipCost: 0, effects: [initLbEff.id],
    effectBundles: [{ effectId: initLbEff.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } }],
  };
  const catalog = {
    ...native, skillRules: rules,
    characters: [{ ...baseChar, id: 1, name: 'WrapperTester', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [initLbPassive.id], stats: { ...baseChar.stats, Intelligence: 250, MagicPoint: 200, Agility: 70 } }],
    skills: [dualcast, fire, lb], passives: [initLbPassive], effects: [...native.effects, initLbEff],
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snap = { characters: [makePerson(1, [dualcast.id, fire.id, lb.id], [dualcast.id, fire.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
  const model = Battle.createModel(catalog, snap, dummyEnemy({ stats: { MaxBreakPoint: 4 } }), { goals: ['damage', 'limit'], rounds: 2 });
  const ev = model.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, current: true, fixedActionId: fire.id, recordTimeline: true });

  assert.equal(ev.valid, true);
  assert.ok(ev.timeline.some(row => row.round === 1 && row.skillId === fire.id && row.wrapperIds.includes(dualcast.id)),
    'Round 1 Dualcast Fire should record Dualcast in wrapperIds');
  assert.ok(ev.timeline.some(row => row.skillId === lb.id && row.isLimitBurst === true && row.damage > 0),
    'Timeline should record Limit Burst execution after stagger fills gauge to 100');
});
