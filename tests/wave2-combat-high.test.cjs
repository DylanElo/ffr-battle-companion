const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const MpCosts = require('../docs/mp-costs.js');
const BossThreat = require('../docs/boss-threat.js');
const native = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');

const baseChar = native.characters.find(c => c.id === 1001);
const rainBase = native.characters.find(c => c.name === 'Rain') || baseChar;
const eqEmpty = { weaponId: -1, armorId: -1, accessoryIds: [], visionId: -1 };
const dummyEnemy = (extra = {}) => ({
  id: 99000, name: 'Test Dummy', level: 50,
  stats: { MaxHitPoint: 1e9, MaxBreakPoint: 100, Defence: 50, Mind: 50, Agility: 0, ...(extra.stats || {}) },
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

test('H2.8: ratio-based LB stagger-fill passives (params[2] === 2) scale with limitMax (200 vs 100)', () => {
  const atk = { ...native.skills.find(s => s.id === 414700), id: 97001, name: 'Slash', cost: 0, equipCost: 0, breakDmg: 120, criticalHitRate: 0 };
  const lb200 = { ...native.skills.find(s => s.id === 401030), cost: 200, mag: 500, criticalHitRate: 0 };
  const lb100 = { ...lb200, id: 97002, hasUnit: 'Tester100', cost: 100 };
  const staggerRatioEff = { ...native.effects.find(e => e.id === 1385), id: 97010, params: [20, 4, 2, -1, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1] }; // 20% on break
  const ratioPassive = {
    id: 97020, name: 'Ratio LB', equipCost: 0, effects: [staggerRatioEff.id],
    effectBundles: [
      { effectId: staggerRatioEff.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } },
    ],
  };
  const catalog = {
    ...native, skillRules: rules,
    characters: [
      { ...rainBase, id: 1, name: rainBase.name, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [ratioPassive.id], stats: { ...rainBase.stats, Attack: 200, MagicPoint: 100, Agility: 50 } },
      { ...rainBase, id: 2, name: 'Tester100', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [ratioPassive.id], stats: { ...rainBase.stats, Attack: 200, MagicPoint: 100, Agility: 50 } },
    ],
    skills: [atk, lb200, lb100],
    passives: [ratioPassive],
    effects: [...native.effects, staggerRatioEff],
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snap = { characters: [makePerson(1, [atk.id, lb200.id]), makePerson(2, [atk.id, lb100.id])], inventory: [], resonances: [], party: [1, 2], player: { difficulty: 'Normal' } };
  const model = Battle.createModel(catalog, snap, dummyEnemy(), { goals: ['damage', 'limit'], rounds: 2 });
  const r200 = model.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, current: true });
  const r100 = model.evaluate({ characterId: 2, visionId: -1, equipment: eqEmpty, current: true });
  assert.equal(r200.valid, true);
  assert.equal(r100.valid, true);
  assert.deepEqual([r200.limit.max, r200.limit.fillOnStagger], [200, 40]);
  assert.deepEqual([r100.limit.max, r100.limit.fillOnStagger], [100, 20]);
});

test('H2.9: timed SpawnUnit BeginTurn MP-cost passive expires after duration rounds', () => {
  const spell = { ...native.skills.find(s => s.id === 220030), id: 97101, name: 'Timed Spell', attr: 'Magic', dmgType: 'Magic', cost: 20, equipCost: 0, mag: 300, breakDmg: 0, criticalHitRate: 0, target: 'Single' };
  const costEff = { ...native.effects.find(e => e.id === 61008), id: 97110, duration: 2, proceedTiming: 'BeginTurn', params: [2, 150, 0, 0, -1, -1, 0, -1, 0, -1, -1, -1, -1, -1, -1] };
  const costPassive = {
    id: 97120, name: '2-Turn Magic Cost x1.5', equipCost: 0, effects: [costEff.id],
    effectBundles: [{ effectId: costEff.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } }],
  };
  const catalog = {
    ...native, skillRules: rules,
    characters: [{ ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [costPassive.id], stats: { ...baseChar.stats, HitPoint: 5000, MagicPoint: 200, Intelligence: 200, Agility: 50 } }],
    skills: [spell], passives: [costPassive], effects: [...native.effects, costEff],
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const r1 = MpCosts.costForSkill(catalog, [costPassive.id], spell, { round: 1, difficulty: 'Normal' });
  const r3 = MpCosts.costForSkill(catalog, [costPassive.id], spell, { round: 3, difficulty: 'Normal' });
  assert.equal(r1.cost, 30, 'Round 1 should apply 1.5x cost (20 -> 30)');
  assert.equal(r3.cost, 20, 'Round 3 should expire duration-2 SpawnUnit BeginTurn passive back to 20');

  const snap = { characters: [makePerson(1, [spell.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
  const m = Battle.createModel(catalog, snap, dummyEnemy(), { goals: ['damage'], rounds: 3, incomingMode: 'fixed', incomingDamage: 1 });
  const ev = m.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, fixedActionId: spell.id });
  assert.deepEqual(ev.resourceEvents.filter(e => e.skillId === spell.id).map(e => e.mpCost), [30, 30, 20], 'battle simulation must spend [30, 30, 20] MP across 3 rounds');
});

test('H2.11: stronger active AttackUp overrides weaker opening AttackUp rather than being shadowed', () => {
  const hit = { ...native.skills.find(s => s.id === 414700), id: 97201, cost: 0, equipCost: 0, mag: 200, breakDmg: 0, criticalHitRate: 0 };
  const weakOpenEff = { ...native.effects.find(e => e.id === 16101), id: 97210, status: 'AttackUp', params: [10, 0, -1, 0, -1, 1, -1, -1, -1, 0, -1, -1, -1, -1, -1], duration: -1 };
  const strongActiveEff = { ...weakOpenEff, id: 97211, status: 'AttackUp', params: [80, 0, -1, 0, -1, 1, -1, -1, -1, 0, -1, -1, -1, -1, -1], duration: 3 };
  const opener = {
    id: 97220, name: 'Weak Auto-Brave', equipCost: 0, effects: [weakOpenEff.id],
    effectBundles: [{ effectId: weakOpenEff.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } }],
  };
  const braveGroup = {
    ...native.skills.find(s => s.id === 230100), id: 97202, name: 'Mega Bravery All', cost: 0, equipCost: 0, relation: 'Friendlies', target: 'Group',
    effects: [strongActiveEff.id],
    effectBundles: [{ effectId: strongActiveEff.id, TargetType: 'SkillTarget', targetRelation: 'Friendlies', activeSkillAddTiming: 'AfterDamageCalculation', passiveSkillAddTiming: 'None', conditionData: { Condition: 'None' } }],
  };
  const makeCat = withOpener => ({
    ...native, skillRules: rules,
    characters: [
      { ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: withOpener ? [opener.id] : [], stats: { ...baseChar.stats, Attack: 300, MagicPoint: 100, Agility: 30 } },
      { ...baseChar, id: 2, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 100, MagicPoint: 100, Agility: 90 } },
      { ...baseChar, id: 3, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 100, MagicPoint: 100, Agility: 10 } },
    ],
    skills: [hit, braveGroup], passives: withOpener ? [opener] : [], effects: [...native.effects, weakOpenEff, strongActiveEff],
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  });
  const runUnit1 = withOpener => {
    const snap = { characters: [makePerson(1, [hit.id]), makePerson(2, [hit.id, braveGroup.id]), makePerson(3, [hit.id])], inventory: [], resonances: [], party: [1, 2, 3], player: { difficulty: 'Normal' } };
    const m = Battle.createModel(makeCat(withOpener), snap, dummyEnemy(), { goals: ['damage'], partySize: 3, rounds: 1, effectRequests: { 3: ['AttackUp'] } });
    const res = m.evaluateParty([1, 2, 3].map(id => ({
      characterId: id, visionId: -1, equipment: eqEmpty,
      evaluation: m.evaluate({ characterId: id, visionId: -1, equipment: eqEmpty, fixedActionId: hit.id }),
    })));
    return res.stateLeafResults[1][0];
  };
  const noOpener = runUnit1(false);
  const withOpener = runUnit1(true);
  assert.equal(withOpener.context.activeEffectIds.includes(strongActiveEff.id), true, 'stronger active party buff effectId must replace weaker opening AttackUp');
  assert.ok(withOpener.damage >= noOpener.damage, `weaker opening buff shadowed stronger active buff (${withOpener.damage} < ${noOpener.damage})`);
});

test('H2.12: AddActOnSkill grant refreshes without multi-cast selector, and final round skips unrequested buff on acted ally', () => {
  const formations = [405060, 405080, 405110];
  const fluid = 405120;
  const chars = [7, 9].map((id, i) => ({
    id, name: 'U' + id, levelParamId: id, baseSkillEquipCost: 500,
    passiveIds: i ? [1468] : [1509],
    stats: { HitPoint: 2000, MagicPoint: 700, Agility: i ? 10 : 1000, Intelligence: 100, Attack: i ? 120 : 5, Defence: 20, Mind: 20 },
  }));
  const catA = {
    ...native, skillRules: rules, characters: chars, visions: [], equipment: [], masterSkills: [], artifacts: [],
    statGrowth: Object.fromEntries(chars.map(c => [c.id, { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] }])),
  };
  const pplA = chars.map((c, i) => ({
    id: c.id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
    activeSkillIds: i ? [220010] : [401010, fluid, ...formations], equipment: eqEmpty, equippedSkillIds: [],
  }));
  const mA = Battle.createModel(catA, { characters: pplA, party: [7, 9], resonances: [], inventory: [], player: { difficulty: 'Normal' } },
    dummyEnemy(), { rounds: 5, goals: ['damage'], incomingDamage: 0, partySize: 2, fixedBuilds: { 9: { actionId: 220010 } }, effectRequests: { 9: ['OffensiveFormation', 'IronWallFormation', 'BreathRecoveryFormation'] } });
  const pvA = mA.evaluateParty(pplA.map((p, i) => ({
    characterId: p.id, visionId: -1, equipment: eqEmpty, fixedActionId: i ? 220010 : 401010,
    evaluation: mA.evaluate({ characterId: p.id, visionId: -1, equipment: eqEmpty, fixedActionId: i ? 220010 : 401010 }),
  })));
  assert.ok(pvA.supportOpeners.some(o => o.round === 3 && o.actions.some(a => a.skillId === fluid)), 'AddActOnSkill grant must refresh without Dualcast/Arms Akimbo selector');
  assert.ok(pvA.supportOpeners.some(o => o.round === 4 && o.grantEffectId === 54207), 'Refreshed AddActOnSkill grant must trigger extra turn on Round 4');

  // Part B: 1-round fight where slower support moves after faster attacker: unrequested Regroup must not waste final turn
  const atk = { ...native.skills.find(s => s.id === 414700), id: 97301, cost: 0, equipCost: 0, mag: 200, breakDmg: 0, criticalHitRate: 0 };
  const regroup = { ...native.skills.find(s => s.id === 405110), cost: 0, equipCost: 0 };
  const slowCat = {
    ...native, skillRules: rules,
    characters: [
      { ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 300, MagicPoint: 100, Agility: 90 } },
      { ...baseChar, id: 2, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 100, MagicPoint: 100, Agility: 10 } },
    ],
    skills: [atk, regroup], passives: [], effects: native.effects, equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snapB = { characters: [makePerson(1, [atk.id]), makePerson(2, [atk.id, regroup.id])], inventory: [], resonances: [], party: [1, 2], player: { difficulty: 'Normal' } };
  const mB = Battle.createModel(slowCat, snapB, dummyEnemy(), { goals: ['damage'], partySize: 2, rounds: 1 });
  const resB = mB.evaluateParty([
    { characterId: 1, visionId: -1, equipment: eqEmpty, evaluation: mB.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, fixedActionId: atk.id }) },
    { characterId: 2, visionId: -1, equipment: eqEmpty, evaluation: mB.evaluate({ characterId: 2, visionId: -1, equipment: eqEmpty, fixedActionId: atk.id }) },
  ]);
  assert.equal((resB.resourceEvents[2] || []).some(e => e.skillId === regroup.id), false, 'slow support must not waste final round on unrequested buff for already-acted attacker');
});

test('H2.13: KO ally is excluded from sameSideProtectCount and 1-action ActionBegin self-protect lasts through own action', () => {
  const bastion = native.passives.find(p => p.id === 1454);
  const autoProtect = native.passives.find(p => p.id === 1072);
  const strike = { ...native.skills.find(s => s.id === 414700), id: 97401, cost: 0, equipCost: 0, breakDmg: 100 };
  const selfProtectEff = { ...native.effects.find(e => e.id === 1171), id: 97410, duration: 1, proceedTiming: 'ActionBegin' };
  const selfShieldSkill = {
    ...strike, id: 97402, name: 'ActionBegin Protect Strike',
    effects: [selfProtectEff.id],
    effectBundles: [{ effectId: selfProtectEff.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'BeforeDamageCalculation', passiveSkillAddTiming: 'None', conditionData: { Condition: 'None' } }],
  };
  const catalog = {
    ...native, skillRules: rules,
    characters: [
      { ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [bastion.id], stats: { ...baseChar.stats, HitPoint: 5000, Attack: 100, MagicPoint: 100, Agility: 50 } },
      { ...baseChar, id: 2, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [autoProtect.id], stats: { ...baseChar.stats, HitPoint: 1, Defence: 1, MagicPoint: 100, Agility: 5 } },
    ],
    skills: [strike, selfShieldSkill], passives: [bastion, autoProtect], effects: [...native.effects, selfProtectEff],
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snapKO = { characters: [makePerson(1, [strike.id]), makePerson(2, [strike.id])], inventory: [], resonances: [], party: [1, 2], player: { difficulty: 'Normal' } };
  const mKO = Battle.createModel(catalog, snapKO, dummyEnemy({ stats: { MaxBreakPoint: 1e6 } }), { goals: ['stagger'], partySize: 2, rounds: 2, incomingMode: 'fixed', incomingDamage: 500, incomingType: 'Physics' });
  const rKO = mKO.evaluateParty([
    { characterId: 1, visionId: -1, equipment: eqEmpty, evaluation: mKO.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, fixedActionId: strike.id }) },
    { characterId: 2, visionId: -1, equipment: eqEmpty, evaluation: mKO.evaluate({ characterId: 2, visionId: -1, equipment: eqEmpty, fixedActionId: strike.id }) },
  ]);
  const r1Event = rKO.resourceEvents[1].find(e => e.round === 1 && e.skillId === strike.id);
  const r2Event = rKO.resourceEvents[1].find(e => e.round === 2 && e.skillId === strike.id);
  assert.equal(r1Event.context.sameSideProtectCount, 1);
  assert.equal(r2Event.context.sameSideProtectCount, 0, 'KOd Protect ally must not count toward sameSideProtectCount');

  // Solo 1-action ActionBegin DeffenceUp must still count protectCount === 1 during caster's own action
  const snapSelf = { characters: [makePerson(1, [selfShieldSkill.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
  const mSelf = Battle.createModel(catalog, snapSelf, dummyEnemy(), { goals: ['stagger'], rounds: 1 });
  const shieldEval = mSelf.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, fixedActionId: selfShieldSkill.id });
  const pSelf = mSelf.evaluateParty([{ characterId: 1, visionId: -1, equipment: eqEmpty, evaluation: shieldEval }]);
  assert.equal(pSelf.stateLeafResults[1][0].context.sameSideProtectCount, 1, '1-action ActionBegin self-protect must remain active for caster own action');
});

test('H2.14: dmgType Magic uses magic reduction, Invalid resistance blocks crits, and BossThreat tolerates missing conditionData', () => {
  const lv = { ...native.skills.find(s => s.id === 300010), cost: 0, criticalHitRate: 100 };
  const physRed = { id: 97501, name: 'Phys Red 30%', equipCost: 0, effects: [16023], effectBundles: [{ effectId: 16023, TargetType: 'Self', targetRelation: 'Friendlies', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } }] };
  const magRed = { id: 97502, name: 'Mag Red 30%', equipCost: 0, effects: [16033], effectBundles: [{ effectId: 16033, TargetType: 'Self', targetRelation: 'Friendlies', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } }] };
  const runLV = (enemyPassives, res = {}) => {
    const catalog = {
      ...native, skillRules: rules,
      characters: [{ ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 400, Intelligence: 400, Agility: 50 } }],
      skills: [lv], passives: [physRed, magRed], effects: native.effects,
      equipment: [], visions: [], masterSkills: [], artifacts: [],
      statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
    };
    const snap = { characters: [makePerson(1, [lv.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
    return Battle.createModel(catalog, snap, dummyEnemy({ passiveIds: enemyPassives, resistances: res }), { goals: ['damage'], rounds: 1 }).evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, fixedActionId: lv.id });
  };
  const none = runLV([]);
  const vsPhys = runLV([physRed.id]);
  const vsMag = runLV([magRed.id]);
  assert.equal(vsPhys.fightDamage, none.fightDamage, 'Physical reduction passive must NOT reduce dmgType: Magic skill Lunatic Voice');
  assert.ok(vsMag.fightDamage < none.fightDamage, 'Magic reduction passive MUST reduce dmgType: Magic skill Lunatic Voice');

  const vsInvalid = runLV([], { Wind: 'Invalid' });
  assert.equal(vsInvalid.criticalChance, 0, 'Invalid resistance must block critical hits');

  const reflectPassive = { id: 97503, name: 'Auto-Reflect Boss', equipCost: 0, effects: [1170], effectBundles: [{ effectId: 1170, TargetType: 'Self', targetRelation: 'Friendlies', passiveSkillAddTiming: 'SpawnUnit' }] };
  const prof = BossThreat.profile(
    { ...dummyEnemy({ passiveIds: [reflectPassive.id] }), skillIds: [] },
    new Map(),
    { passives: new Map([[reflectPassive.id, reflectPassive]]), effects: new Map([[1170, { id: 1170, type: 'Reflect', status: 'Reflect', params: Array(15).fill(-1) }]]) }
  );
  assert.match(prof.summary, /permanent Reflect/i, 'Reflect passive with omitted conditionData/prob must still be included in boss profile');
});

test('H2.18: model evaluate preserves fixedActionId and lockedSkillIds under optimization/refinement', () => {
  const weakSkill = { ...native.skills.find(s => s.id === 414700), id: 97601, name: 'Weak Hit', cost: 0, equipCost: 0, mag: 50, breakDmg: 0, criticalHitRate: 0 };
  const strongSkill = { ...weakSkill, id: 97602, name: 'Strong Hit', cost: 0, equipCost: 0, mag: 500 };
  const catalog = {
    ...native, skillRules: rules,
    characters: [{ ...baseChar, id: 1, levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 300, MagicPoint: 100, Agility: 50 } }],
    skills: [weakSkill, strongSkill], passives: [], effects: native.effects,
    equipment: [], visions: [], masterSkills: [], artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snap = { characters: [makePerson(1, [weakSkill.id, strongSkill.id])], inventory: [], resonances: [], party: [1], player: { difficulty: 'Normal' } };
  const model = Battle.createModel(catalog, snap, dummyEnemy(), { goals: ['damage'], rounds: 1 });
  const ev = model.evaluate({ characterId: 1, visionId: -1, equipment: eqEmpty, fixedActionId: weakSkill.id });
  assert.equal(ev.valid, true);
  assert.equal(ev.skillId, weakSkill.id, 'fixedActionId must pin chosen skill even when stronger skill exists');
});
