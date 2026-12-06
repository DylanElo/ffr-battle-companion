const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Search = require('../docs/search.js');
const Battle = require('../docs/battle.js');
const Core = require('../docs/core.js');
const Passives = require('../docs/passives.js');
const Stats = require('../docs/stats.js');
const Damage = require('../docs/damage.js');
const MpCosts = require('../docs/mp-costs.js');
const BossThreat = require('../docs/boss-threat.js');
const stock = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');

test('finalizeBuilds caps empty-slot probes to top 6 items and passes fixedRoute + quickSearch on filled slots', () => {
  const accessories = Array.from({ length: 20 }, (_, i) => ({
    id: 500 + i,
    name: `Ring ${i}`,
    type: 'Accessory',
    detailType: 'None',
    sexLimit: 'None',
    stats: { Attack: i + 1 },
    passiveIds: [],
  }));
  const catalog = {
    characters: [{ id: 1, name: 'Hero', sex: 'Male', weaponType: 'Sword', armorTypes: ['Light'] }],
    visions: [],
    equipment: [
      { id: 100, name: 'Iron Sword', type: 'Weapon', detailType: 'Sword', sexLimit: 'None', stats: { PhysicalAttack: 10 }, passiveIds: [] },
      ...accessories,
    ],
  };
  const equipment = { weaponId: 100, armorId: -1, accessoryIds: [-1], visionId: -1 };
  const snapshot = {
    party: [1],
    resonances: [],
    inventory: [{ id: 100, quantity: 1 }, ...accessories.map(a => ({ id: a.id, quantity: 1 }))],
    characters: [{ id: 1, joinStatus: 'Join', usable: true, equipment }],
  };
  const member = {
    characterId: 1,
    visionId: -1,
    equipment,
    score: 50,
    roles: [],
    evaluation: { valid: true, score: 50, equippedSkillIds: [1], skillId: 1, damage: 50, breakDamage: 10 },
  };
  const calls = [];
  const callbacks = {
    options: { partySize: 1, maxEvaluations: 500 },
    evaluate(args) {
      calls.push(args);
      // Reject all accessories so the slot stays empty and exercises both fill + reason paths.
      const acc = args.equipment.accessoryIds[0];
      if (acc > 0) return { valid: true, score: 40, equippedSkillIds: [1], skillId: 1, damage: 40, breakDamage: 10 };
      return { valid: true, score: 30, equippedSkillIds: [1], skillId: 1, damage: 30, breakDamage: 10 };
    },
  };
  const stockMap = Search.inventory(snapshot);
  const out = Search.finalizeBuilds(catalog, snapshot, [member], stockMap, callbacks);
  const accessoryCalls = calls.filter(c => c.equipment.accessoryIds[0] > 0);
  const removalCalls = calls.filter(c => c.equipment.weaponId === -1 && c.equipment.accessoryIds[0] === -1);
  assert.ok(accessoryCalls.length <= 6, `expected <= 6 accessory probes, got ${accessoryCalls.length}`);
  assert.ok(accessoryCalls.every(c => c.quickSearch === true && c.fixedRoute === member.evaluation));
  assert.equal(removalCalls.length, 1);
  assert.equal(removalCalls[0].quickSearch, true);
  assert.equal(removalCalls[0].fixedRoute, member.evaluation);
  const accReason = out[0].gearReasons.find(r => r.slot === 'accessory');
  assert.equal(accReason.reason, 'lowers-model');
});

test('Step 3 reports numeric finish progress and includes bench step when benchIds are configured', () => {
  const equipment = { weaponId: -1, armorId: -1, accessoryIds: [-1], visionId: -1 };
  const catalog = {
    characters: [{ id: 1, name: 'One', sex: 'Male', weaponType: 'Sword', armorTypes: [] }],
    visions: [],
    equipment: [{ id: 10, type: 'Accessory', detailType: 'None', sexLimit: 'None', stats: { Attack: 1 }, passiveIds: [] }],
  };
  const snapshot = {
    characters: [{ id: 1, joinStatus: 'Join', usable: true, equipment }],
    inventory: [{ id: 10, quantity: 1 }],
    resonances: [],
    party: [1],
  };
  const stages = [];
  const evaluation = { valid: true, score: 10, equippedSkillIds: [], skillId: 1, turn: { leaves: [], steps: [] } };
  Search.rankParties(catalog, snapshot, {
    options: { partySize: 1, fixedCharacterIds: [1], benchIds: [2], maxResults: 1, maxEvaluations: 20, perLoadoutBudget: 2, jointOptimization: true },
    evaluate: () => evaluation,
    evaluateParty: () => ({ score: 10 }),
    progress: (_msg, stage) => { if (stage) stages.push(stage); },
  });
  const finishStages = stages.filter(s => s.key === 'finish');
  assert.ok(finishStages.length > 0, 'finish stage should be reported');
  assert.ok(finishStages.every(s => Number.isInteger(s.done) && Number.isInteger(s.total) && s.total > 0), 'finish stage must carry numeric done/total');
  assert.equal(finishStages[0].steps, 4, 'stepKeys should include bench (4 total steps)');
  assert.equal(finishStages.at(-1).done, finishStages.at(-1).total, 'finish stage should reach completion');
});

test('optimizer worker enforces wallClockBudgetMs and completes without hanging', async () => {
  const workerSrc = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');
  const messages = [];
  const sandbox = {
    self: {
      postMessage(msg) { messages.push(msg); },
      onmessage: null,
    },
    importScripts() {},
    performance,
    Companion: Core,
    CompanionPassives: Passives,
    CompanionDamage: Damage,
    CompanionMpCosts: MpCosts,
    CompanionStats: Stats,
    CompanionBossThreat: BossThreat,
    CompanionBattle: Battle,
    CompanionSearch: Search,
    console,
    Date, Math, Map, Set, WeakMap, JSON, Number, Array, Object, String, Boolean, Error, RegExp, Promise,
  };
  vm.runInNewContext(workerSrc, sandbox);
  const party = [1001, 1002];
  const attacks = [401010, 402010];
  const weapons = [10115, 10296];
  const enemy = { id: 999, name: 'Budget Target', level: 1, stats: { MaxHitPoint: 100000, MaxBreakPoint: 100000, Defence: 50, Mind: 50, Agility: 10 }, resistances: {}, passiveIds: [] };
  const catalog = {
    ...stock,
    skillRules,
    visions: [],
    masterSkills: [],
    enemies: [enemy],
    equipment: stock.equipment.filter(e => weapons.includes(e.id) || e.type === 'Accessory').slice(0, 12),
    characters: stock.characters.filter(c => party.includes(c.id)),
    skills: stock.skills.filter(s => attacks.includes(s.id)),
  };
  const snapshot = {
    party,
    resonances: [],
    inventory: catalog.equipment.map(e => ({ id: e.id, quantity: 1 })),
    characters: party.map((id, i) => ({
      id,
      joinStatus: 'Join',
      usable: true,
      experience: 0,
      baseParameters: [],
      activeSkillIds: [attacks[i]],
      equippedSkillIds: Array(8).fill(-1),
      equipment: { weaponId: weapons[i], armorId: -1, accessoryIds: [-1, -1], visionId: -1 },
    })),
    player: { difficulty: 'Normal' },
  };
  const t0 = performance.now();
  sandbox.self.onmessage({
    data: {
      id: 1,
      catalog,
      snapshot,
      enemyId: enemy.id,
      options: {
        goals: ['damage'],
        manualPartyIds: party,
        benchIds: [],
        partySize: 2,
        maxResults: 2,
        maxEvaluations: 500,
        perLoadoutBudget: 20,
        wallClockBudgetMs: 2500,
      },
    },
  });
  const elapsed = performance.now() - t0;
  const finalMsg = messages.find(m => m.type === 'result');
  assert.ok(finalMsg, `expected result message, got: ${messages.map(m => m.type).join(', ')}`);
  assert.ok(finalMsg.result.results.length >= 1, 'expected at least one legal party');
  assert.ok(elapsed < 4000, `expected bounded completion, took ${Math.round(elapsed)}ms`);
});

test('workbench-ui renders search budget selector, live best-so-far, and valid div wrappers for active moves', async () => {
  const { renderWorkbench } = await import('../docs/workbench-ui.js');
  const prevCompanion = globalThis.Companion;
  const prevStats = globalThis.CompanionStats;
  globalThis.Companion = Core;
  globalThis.CompanionStats = Stats;
  try {
    const catalog = {
      characters: [{ id: 1, name: 'Cloud', sex: 'Male', weaponType: 'Sword', armorTypes: ['Light'], stats: { HitPoint: 100, MagicPoint: 50, Attack: 50, Intelligence: 20, Defence: 20, Mind: 20, Agility: 30 } }],
      visions: [],
      equipment: [],
      skills: [{ id: 1, name: 'Braver' }],
      passives: [],
      masterSkills: [],
      effects: [],
      enemies: [{ id: 10, name: 'Boss', isBoss: true, stats: { MaxHitPoint: 10000 } }],
    };
    const indexes = Object.fromEntries(Object.keys(catalog).map(k => [k, new Map(catalog[k].map(r => [r.id, r]))]));
    const snapshot = {
      party: [1],
      resonances: [],
      inventory: [],
      characters: [{ id: 1, joinStatus: 'Join', usable: true, equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1], visionId: -1 }, equippedSkillIds: [] }],
    };
    const moveEval = { skillId: 1, damage: 42150, breakDamage: 100, hits: [{ damage: 42150 }], accuracyProbability: 1, criticalChance: 0.1, equippedSkillIds: [] };
    const html = renderWorkbench({
      catalog,
      snapshot,
      indexes,
      state: {
        manualPartyIds: [1, 0, 0, 0],
        benchIds: [],
        goals: ['damage'],
        against: 'enemy',
        enemyId: 10,
        searchBudget: 'fast',
        startedAt: Date.now() - 2000,
        stage: { key: 'finish', step: 3, steps: 3, done: 2, total: 5 },
        progress: 'Finishing the top parties…',
      },
      draftEval: { members: [{ characterId: 1, evaluation: moveEval }] },
      result: { results: [{ members: [{ characterId: 1, visionId: -1, equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1], visionId: -1 }, evaluation: moveEval }], evaluation: { damage: 42150 } }] },
      busy: true,
    });
    assert.match(html, /id="optimizer-budget"/);
    assert.match(html, /Fast \(~8s\)/);
    assert.match(html, /Deep \(~25s\)/);
    assert.match(html, /Full \(no time cap\)/);
    assert.match(html, /id="party-best"/);
    assert.match(html, /Best so far:.*42,150.*dmg\/rd/);
    assert.match(html, /id="party-bar" max="100" value="40"/);
    assert.match(html, /<div class="wb-active-move small">/);
    assert.doesNotMatch(html, /<p\b[^>]*>(?:(?!<\/p>).)*<details\b/is);
  } finally {
    globalThis.Companion = prevCompanion;
    globalThis.CompanionStats = prevStats;
  }
});

test('STAT_BASIS ranks Attack% passives ahead of >24 flat Attack fillers in quickSearch', () => {
  const hero = stock.characters.find(c => c.id === 1001);
  const atkSkill = stock.skills.find(s => s.id === 401010);
  const atkPctPassive = 1067; // Poison Powered uses PhysicalAttack param name; let's build unconditional flat vs % Attack passives
  const fillerEffects = [];
  const fillerPassives = [];
  for (let i = 0; i < 26; i++) {
    const effectId = 99000 + i;
    fillerEffects.push({
      id: effectId,
      row: `FlatAtk${i}`,
      type: 'ParameterContinuousVariation',
      params: [10, 5, 1, 0, 0, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1],
      status: 'None',
      prob: 100,
      activationProbability: 100,
      duration: -1,
      applyTiming: 'None',
      proceedTiming: 'None',
      condition: { Condition: 'None', param1: -1, param2: -1, param3: -1 },
    });
    fillerPassives.push({
      id: 98000 + i,
      name: `FlatAtkPassive${i}`,
      equipCost: 5,
      effectBundles: [{ effectId, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None', param1: -1, param2: -1, param3: -1 } }],
    });
  }
  const atkPctEffect = {
    id: 99950,
    row: 'PctAtk50',
    type: 'ParameterContinuousVariation',
    params: [50, 5, 2, 0, 0, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    status: 'None',
    prob: 100,
    activationProbability: 100,
    duration: -1,
    applyTiming: 'None',
    proceedTiming: 'None',
    condition: { Condition: 'None', param1: -1, param2: -1, param3: -1 },
  };
  const strongPassiveId = 99950;
  const strongPassive = {
    id: strongPassiveId,
    name: 'Atk50Pct',
    equipCost: 5,
    effectBundles: [{ effectId: atkPctEffect.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None', param1: -1, param2: -1, param3: -1 } }],
  };
  assert.equal(Passives.decode(atkPctEffect).kind, 'statPercent');
  assert.equal(Passives.decode(atkPctEffect).parameter, 'Attack');
  assert.equal(Passives.decode(fillerEffects[0]).kind, 'statFlat');
  assert.equal(Passives.decode(fillerEffects[0]).parameter, 'Attack');

  const statGrowth = { ...stock.statGrowth };
  const growth = statGrowth[hero.levelParamId];
  const learnedPassives = [...fillerPassives.map(p => p.id), strongPassiveId];
  statGrowth[hero.levelParamId] = { ...growth, rows: growth.rows.map((r, i) => i ? r : { ...r, skillIds: [...r.skillIds, ...learnedPassives] }) };
  const catalog = {
    ...stock,
    skillRules,
    statGrowth,
    visions: [],
    masterSkills: [],
    equipment: stock.equipment.filter(e => e.id === 10115),
    skills: [atkSkill],
    effects: [...stock.effects, ...fillerEffects, atkPctEffect],
    passives: [...stock.passives, ...fillerPassives, strongPassive],
  };
  const snapshot = {
    party: [1001],
    inventory: [{ id: 10115, quantity: 1 }],
    resonances: [],
    characters: [{
      id: 1001,
      joinStatus: 'Join',
      usable: true,
      experience: 500000000,
      baseParameters: [],
      activeSkillIds: [atkSkill.id],
      equippedSkillIds: Array(8).fill(-1),
      equipment: { weaponId: 10115, armorId: -1, accessoryIds: [-1, -1], visionId: -1 },
    }],
  };
  const enemy = { id: 999, name: 'Dummy', level: 80, stats: { MaxHitPoint: 500000, MaxBreakPoint: 50000, Defence: 300, Mind: 300, Agility: 10 }, resistances: {}, passiveIds: [] };
  const model = Battle.createModel(catalog, snapshot, enemy, { rounds: 1, goals: ['damage'], incomingMode: 'fixed', incomingDamage: 0, quickSearch: true });
  const ev = model.evaluate({ characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, quickSearch: true });
  assert.ok(ev.valid);
  assert.ok(ev.equippedSkillIds.includes(strongPassiveId), `expected +50% Attack passive (${strongPassiveId}) in ${JSON.stringify(ev.equippedSkillIds)}`);
});

test('rankParties phased phase1End deadline slices per-character budget so slow Char 1-2 do not starve Char 3-4', () => {
  const ids = [1, 2, 3, 4];
  const accessories = Array.from({ length: 12 }, (_, i) => ({ id: 200 + i, name: `Acc ${i}`, type: 'Accessory', detailType: 'None', sexLimit: 'None', stats: { Attack: i + 1 }, passiveIds: [] }));
  const blank = { weaponId: -1, armorId: -1, accessoryIds: [-1], visionId: -1 };
  const catalog = {
    characters: ids.map(id => ({ id, name: `C${id}`, sex: 'Male', weaponType: 'Sword', armorTypes: [] })),
    visions: [],
    equipment: accessories,
  };
  const snapshot = {
    party: ids,
    resonances: [],
    inventory: accessories.map(a => ({ id: a.id, quantity: 4 })),
    characters: ids.map(id => ({ id, joinStatus: 'Join', usable: true, equipment: blank })),
  };
  let clock = 0;
  const evalsByChar = new Map(ids.map(id => [id, 0]));
  const out = Search.rankParties(catalog, snapshot, {
    options: { partySize: 4, manualPartyIds: ids, maxResults: 1, maxEvaluations: 200, perLoadoutBudget: 30, jointOptimization: false },
    now: () => clock,
    phaseDeadlines: { phase1End: 240, phase2End: 400, phase3End: 500 },
    searchExpired: () => clock >= 600,
    evaluate(args) {
      clock += 20;
      evalsByChar.set(args.characterId, (evalsByChar.get(args.characterId) || 0) + 1);
      const acc = args.equipment.accessoryIds[0];
      return { valid: true, score: acc > 0 ? acc : 1, equippedSkillIds: [], skillId: 1 };
    },
    evaluateParty: members => ({ score: members.reduce((s, m) => s + m.score, 0) }),
  });
  for (const id of ids) {
    assert.ok((evalsByChar.get(id) || 0) >= 1, `expected character ${id} to receive evaluations, got ${JSON.stringify([...evalsByChar])}`);
  }
  assert.ok(out.results.length >= 1 && out.results[0].members.length === 4);
});

test('evaluateParty screens policy alternatives on 4 samples and checks runnerUp at full samples', () => {
  const faith = 230110;
  const doubleAction = 400710;
  const party = [1001, 1002];
  const attacks = [401010, 402010];
  const weapons = [10115, 10296];
  const statGrowth = { ...stock.statGrowth };
  for (const native of stock.characters.filter(c => c.id === 1002)) {
    const g = statGrowth[native.levelParamId];
    statGrowth[native.levelParamId] = { ...g, rows: g.rows.map((r, i) => i ? r : { ...r, skillIds: [...r.skillIds, doubleAction, faith] }) };
  }
  const catalog = {
    ...stock,
    skillRules,
    statGrowth,
    visions: [],
    masterSkills: [],
    equipment: stock.equipment.filter(e => weapons.includes(e.id)),
    skills: stock.skills.filter(s => [...attacks, doubleAction, faith].includes(s.id)),
  };
  const snapshot = {
    party,
    resonances: [],
    inventory: catalog.equipment.map(e => ({ id: e.id, quantity: 1 })),
    characters: party.map((id, i) => ({
      id, joinStatus: 'Join', usable: true, experience: 500000000, baseParameters: [],
      activeSkillIds: id === 1002 ? [attacks[i], doubleAction, faith] : [attacks[i]],
      equippedSkillIds: Array(8).fill(-1),
      equipment: { weaponId: weapons[i], armorId: -1, accessoryIds: [-1, -1], visionId: -1 },
    })),
  };
  const enemy = { id: 999, name: 'Screening Target', level: 80, stats: { MaxHitPoint: 500000, MaxBreakPoint: 50000, Defence: 300, Mind: 300, Agility: 10 }, resistances: {}, passiveIds: [] };
  const model = Battle.createModel(catalog, snapshot, enemy, {
    rounds: 4, goals: ['damage'], incomingMode: 'fixed', incomingDamage: 0,
    effectRequests: { 1001: ['IntelligenceUp'] },
  });
  const m1 = { characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, evaluation: model.evaluate({ characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, equippedSkillIds: [], fixedActionId: attacks[0] }) };
  const m2 = { characterId: 1002, visionId: -1, equipment: snapshot.characters[1].equipment, evaluation: model.evaluate({ characterId: 1002, visionId: -1, equipment: snapshot.characters[1].equipment, equippedSkillIds: [doubleAction, faith], fixedActionId: attacks[1] }) };
  assert.ok(m2.evaluation.supportSelectorIds?.length, 'expected supportSelectorIds so screening engages');

  let stop4 = 0;
  model.evaluateParty([m1, m2], { samples: 4, compareSupportPolicies: true, shouldStop: () => { stop4++; return false; } });
  let stop16 = 0;
  const full = model.evaluateParty([m1, m2], { samples: 16, compareSupportPolicies: true, shouldStop: () => { stop16++; return false; } });
  // Screening runs policy alternatives at 4 samples (same count as samples=4) plus one 16-sample runner-up check, far fewer than full 16-sample comparisons (4 * stop4).
  assert.ok(stop4 > 0);
  assert.ok(stop16 > stop4 && stop16 < stop4 * 3, `expected 4-sample screening + single 16-sample runnerUp check (${stop16} vs unscreened >= ${stop4 * 4})`);
  assert.ok(full.representativeSample >= 0 && full.representativeSample < 16);

  const fullTimeline = model.evaluateParty([m1, m2], { samples: 16, compareSupportPolicies: true, recordTimeline: true });
  assert.equal(full.replayPolicyFlags.forceActionPlan, true);
  const replay = model.evaluateParty([m1, m2], {
    compareSupportPolicies: false,
    useRequestedPolicies: !full.supportSearchTruncated,
    replayActionOverrides: full.actionOverrides,
    replayPolicyFlags: full.replayPolicyFlags || null,
    replaySample: full.representativeSample,
    samples: 1,
    recordTimeline: true,
  });
  assert.ok(Array.isArray(replay.timeline) && replay.timeline.length > 0, 'replay should populate timeline');
  assert.equal(replay.damage, fullTimeline.damage);
  assert.deepEqual(replay.timeline, fullTimeline.timeline);
});

test('refinePartyGear probes unlocked weaponId/armorId, respects partyStopped with finalist=true, and unique skips redundant full re-score', () => {
  const swordWeak = { id: 10, name: 'Weak Sword', type: 'Weapon', detailType: 'Sword', sexLimit: 'None', stats: { PhysicalAttack: 5 }, passiveIds: [] };
  const swordStrong = { id: 11, name: 'Strong Sword', type: 'Weapon', detailType: 'Sword', sexLimit: 'None', stats: { PhysicalAttack: 100 }, passiveIds: [] };
  const catalog = {
    characters: [{ id: 1, name: 'Hero', sex: 'Male', weaponType: 'Sword', armorTypes: [] }],
    visions: [],
    equipment: [swordWeak, swordStrong],
  };
  const equipWeak = { weaponId: 10, armorId: -1, accessoryIds: [-1], visionId: -1 };
  const snapshot = {
    party: [1],
    resonances: [],
    inventory: [{ id: 10, quantity: 1 }, { id: 11, quantity: 1 }],
    characters: [{ id: 1, joinStatus: 'Join', usable: true, equipment: equipWeak }],
  };
  const makeEval = eq => {
    const score = eq.weaponId === 11 ? 200 : 20;
    return { valid: true, score, equippedSkillIds: [1], skillId: 1, damage: score, breakDamage: 10, turn: { leaves: [], steps: [] } };
  };
  const evalPartyCalls = [];
  const evalGearCalls = [];
  const res = Search.rankParties(catalog, snapshot, {
    options: { partySize: 1, manualPartyIds: [1], maxResults: 1, maxEvaluations: 100, perLoadoutBudget: 10, jointOptimization: true },
    supportCandidates: () => [{ characterId: 1, visionId: -1, equipment: equipWeak, evaluation: makeEval(equipWeak), score: 20, roles: [] }],
    evaluate: args => makeEval(args.equipment),
    evaluateGear: args => { evalGearCalls.push(args.equipment.weaponId); return makeEval(args.equipment); },
    evaluateParty: (members, opts) => {
      evalPartyCalls.push({ opts, weaponId: members[0].equipment.weaponId });
      return { score: members[0].evaluation.score, valid: true };
    },
  });
  assert.ok(evalGearCalls.includes(11), `expected unlocked weaponId to be probed, got ${JSON.stringify(evalGearCalls)}`);
  assert.equal(res.results[0].members[0].equipment.weaponId, 11);
  assert.ok(evalPartyCalls.some(c => c.opts.finalist === true), 'refinePartyGear should still tag finalist: true');
  assert.equal(evalPartyCalls.filter(c => c.opts.recordTimeline).length, 0, 'unique loop should skip redundant full re-score when result is not estimated and unchanged');

  // Verify finalist=true in refinePartyGear still obeys partyStopped() when time expires in Step 3
  let clock = 0;
  let inFinish = false;
  let expired = false;
  const expiredPartyCalls = [];
  Search.rankParties(catalog, snapshot, {
    options: { partySize: 1, manualPartyIds: [1], maxResults: 1, maxEvaluations: 100, perLoadoutBudget: 10, jointOptimization: true },
    now: () => clock,
    phaseDeadlines: { phase1End: 100, phase2End: 200, phase3End: 250 },
    progress: (_msg, stage) => { if (stage?.key === 'finish') inFinish = true; },
    supportCandidates: () => [{ characterId: 1, visionId: -1, equipment: equipWeak, evaluation: makeEval(equipWeak), score: 20, roles: [] }],
    evaluate: args => makeEval(args.equipment),
    evaluateGear: args => {
      if (inFinish) { expired = true; clock = 300; }
      return makeEval(args.equipment);
    },
    evaluateParty: (members, opts) => {
      if (expired && opts.finalist && !opts.recordTimeline) expiredPartyCalls.push(opts);
      return { score: members[0].evaluation.score, valid: true };
    },
  });
  assert.ok(expired, 'expected refinePartyGear to probe in Step 3 finish phase');
  assert.equal(expiredPartyCalls.length, 0, 'finalist: true in refinePartyGear must not bypass partyStopped() once phase3End expires');
});

test('effectChangesWithCombat marks GoodLuck dynamic so rollState updates damage across combat turns', () => {
  const hero = stock.characters.find(c => c.id === 1001);
  const luckAtk = {
    ...stock.skills.find(s => s.id === 401010),
    id: 499040,
    name: 'Luck Strike',
    effectBundles: [{ effectId: 12930, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'BeforeDamageCalculation', passiveSkillAddTiming: 'None', conditionData: { Condition: 'None', param1: -1, param2: -1, param3: -1 } }],
  };
  const extraLuck = stock.passives.find(p => p.id === 1499);   // Extraordinary Luck (+1 GoodLuck per ActionBegin)
  assert.ok(extraLuck);
  const statGrowth = { ...stock.statGrowth };
  const growth = statGrowth[hero.levelParamId];
  statGrowth[hero.levelParamId] = { ...growth, rows: growth.rows.map((r, i) => i ? r : { ...r, skillIds: [extraLuck.id] }) };
  const equip = { weaponId: 10115, armorId: -1, accessoryIds: [-1, -1], visionId: -1 };
  const catalog = {
    ...stock,
    skillRules,
    statGrowth,
    visions: [],
    masterSkills: [],
    equipment: stock.equipment.filter(e => e.id === 10115),
    skills: [luckAtk],
  };
  const snapshot = {
    party: [1001],
    resonances: [],
    inventory: [{ id: 10115, quantity: 1 }],
    characters: [{ id: 1001, joinStatus: 'Join', usable: true, experience: 500000000, baseParameters: [], activeSkillIds: [luckAtk.id], equippedSkillIds: Array(8).fill(-1), equipment: equip }],
  };
  const enemy = { id: 999, name: 'Luck Target', level: 80, stats: { MaxHitPoint: 1000000, MaxBreakPoint: 50000, Defence: 300, Mind: 300, Agility: 5 }, resistances: {}, passiveIds: [] };
  const model = Battle.createModel(catalog, snapshot, enemy, { rounds: 3, goals: ['damage'], incomingMode: 'fixed', incomingDamage: 0 });
  const ev = model.evaluate({ characterId: 1001, visionId: -1, equipment: equip, equippedSkillIds: [extraLuck.id], fixedActionId: luckAtk.id });
  assert.ok(ev.valid, ev.reason);
  const party = model.evaluateParty([{ characterId: 1001, visionId: -1, equipment: equip, evaluation: ev }], { samples: 1, compareSupportPolicies: false, recordTimeline: true });
  const roundDamages = [1, 2, 3].map(r => party.timeline.filter(row => row.round === r && row.actorId === 1001).reduce((s, a) => s + a.damage, 0));
  assert.ok(roundDamages[2] > roundDamages[1] && roundDamages[1] > roundDamages[0], `expected rising damage as GoodLuck stacks across rounds, got ${JSON.stringify(roundDamages)}`);
});

test('providerCandidates pairs Magic Visions with magicDamage gear on a physical-first character', async () => {
  const workerSrc = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');
  const magicVision = stock.visions.find(v => v.id === 13017 && v.attackType === 'Magic');
  assert.ok(magicVision);
  const physSword = { id: 70001, name: 'Buster', type: 'Weapon', detailType: 'Sword', sexLimit: 'None', stats: { PhysicalAttack: 200 }, passiveIds: [] };
  const physAcc = { id: 70002, name: 'Power Wrist', type: 'Accessory', detailType: 'None', sexLimit: 'None', stats: { PhysicalAttack: 80, MagicalAttack: 0 }, passiveIds: [] };
  const magAcc = { id: 70003, name: 'Mage Earring', type: 'Accessory', detailType: 'None', sexLimit: 'None', stats: { PhysicalAttack: 0, MagicalAttack: 150 }, passiveIds: [] };
  const hero = { ...stock.characters.find(c => c.id === 1001), stats: { HitPoint: 500, MagicPoint: 100, Attack: 200, Intelligence: 20, Defence: 50, Mind: 50, Agility: 50 } };
  const physSkill = stock.skills.find(s => s.id === 401010);
  const grantSkill = stock.skills.find(s => s.id === magicVision.finishBlow || s.id === 220010);
  const catalog = {
    ...stock,
    skillRules,
    visions: [magicVision],
    masterSkills: [],
    equipment: [physSword, physAcc, magAcc],
    characters: [hero],
    skills: [physSkill, grantSkill].filter(Boolean),
    enemies: [{ id: 999, name: 'Target', level: 1, stats: { MaxHitPoint: 100000, MaxBreakPoint: 50000, Defence: 30, Mind: 30, Agility: 10 }, resistances: {}, passiveIds: [] }],
  };
  const snapshot = {
    party: [1001],
    resonances: [{ id: magicVision.id, awakeningPoints: 0, sync: [{ characterId: 1001, points: 200 }] }],
    inventory: catalog.equipment.map(e => ({ id: e.id, quantity: 1 })),
    characters: [{ id: 1001, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [], activeSkillIds: [physSkill.id], equippedSkillIds: Array(8).fill(-1), equipment: { weaponId: physSword.id, armorId: -1, accessoryIds: [physAcc.id, -1], visionId: -1 } }],
    player: { difficulty: 'Normal' },
  };
  const evaluatedWithVision = [];
  const wrappedBattle = {
    ...Battle,
    createModel(...args) {
      const m = Battle.createModel(...args);
      return {
        ...m,
        evaluate(t) {
          if (t.visionId === magicVision.id) evaluatedWithVision.push(t.equipment);
          return m.evaluate(t);
        },
      };
    },
  };
  const messages = [];
  const sandbox = {
    self: { postMessage(msg) { messages.push(msg); }, onmessage: null },
    importScripts() {},
    performance,
    Companion: Core,
    CompanionPassives: Passives,
    CompanionDamage: Damage,
    CompanionMpCosts: MpCosts,
    CompanionStats: Stats,
    CompanionBossThreat: BossThreat,
    CompanionBattle: wrappedBattle,
    CompanionSearch: Search,
    console,
    Date, Math, Map, Set, WeakMap, JSON, Number, Array, Object, String, Boolean, Error, RegExp, Promise,
  };
  vm.runInNewContext(workerSrc, sandbox);
  await sandbox.self.onmessage({
    data: {
      id: 1,
      catalog,
      snapshot,
      enemyId: 999,
      options: { goals: ['damage'], manualPartyIds: [1001], benchIds: [], partySize: 1, maxResults: 1, maxEvaluations: 80, perLoadoutBudget: 10, wallClockBudgetMs: 5000 },
    },
  });
  assert.ok(evaluatedWithVision.some(eq => eq.accessoryIds.includes(magAcc.id)), `expected Magic Vision to be tested with Mage Earring (${magAcc.id}), got ${JSON.stringify(evaluatedWithVision)}`);
});

test('worker preserves timeline replay, saved current baseline, and lead explainAbilities under tight hardDeadline', () => {
  const workerSrc = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');
  const messages = [];
  let fakeNow = 1000;
  const wrappedSearch = {
    ...Search,
    rankParties(catalog, snapshot, callbacks) {
      const out = Search.rankParties(catalog, snapshot, { ...callbacks, now: () => fakeNow });
      // Simulate Step 3 finishing right past hardDeadline (1000 + 2000ms) so searchExpired() is true before current/describeParties run.
      fakeNow += 2005;
      return out;
    },
  };
  const sandbox = {
    self: { postMessage(msg) { messages.push(msg); }, onmessage: null },
    importScripts() {},
    performance: { now: () => fakeNow },
    Companion: Core,
    CompanionPassives: Passives,
    CompanionDamage: Damage,
    CompanionMpCosts: MpCosts,
    CompanionStats: Stats,
    CompanionBossThreat: BossThreat,
    CompanionBattle: Battle,
    CompanionSearch: wrappedSearch,
    console,
    Date, Math, Map, Set, WeakMap, JSON, Number, Array, Object, String, Boolean, Error, RegExp, Promise,
  };
  vm.runInNewContext(workerSrc, sandbox);
  const party = [1001, 1002];
  const attacks = [401010, 402010];
  const weapons = [10115, 10296];
  const catalog = {
    ...stock,
    skillRules,
    visions: [],
    masterSkills: [],
    enemies: [{ id: 999, name: 'Deadline Dummy', level: 80, stats: { MaxHitPoint: 200000, MaxBreakPoint: 50000, Defence: 200, Mind: 200, Agility: 10 }, resistances: {}, passiveIds: [] }],
    equipment: [...stock.equipment.filter(e => weapons.includes(e.id)), ...stock.equipment.filter(e => e.type === 'Accessory').slice(0, 6)],
    characters: stock.characters.filter(c => party.includes(c.id)),
    skills: stock.skills.filter(s => attacks.includes(s.id)),
  };
  const snapshot = {
    party,
    resonances: [],
    inventory: catalog.equipment.map(e => ({ id: e.id, quantity: 1 })),
    characters: party.map((id, i) => ({
      id, joinStatus: 'Join', usable: true, experience: 500000000, baseParameters: [],
      activeSkillIds: [attacks[i]], equippedSkillIds: Array(8).fill(-1),
      equipment: { weaponId: weapons[i], armorId: -1, accessoryIds: [-1, -1], visionId: -1 },
    })),
    player: { difficulty: 'Normal' },
  };
  sandbox.self.onmessage({
    data: {
      id: 1,
      catalog,
      snapshot,
      enemyId: 999,
      options: { goals: ['damage'], manualPartyIds: party, benchIds: [], partySize: 2, maxResults: 2, maxEvaluations: 500, perLoadoutBudget: 10, wallClockBudgetMs: 2000 },
    },
  });
  const finalMsg = messages.find(m => m.type === 'result');
  assert.ok(finalMsg, 'worker should return result even when hardDeadline trips at end of rankParties');
  assert.ok(finalMsg.result.results.length >= 1);
  assert.ok(finalMsg.result.results.every(r => Array.isArray(r.evaluation?.timeline) && r.evaluation.timeline.length > 0), '1-sample timeline replay must not be skipped when hardDeadline expires');
  assert.ok(finalMsg.result.current && Number.isFinite(finalMsg.result.current.damage), 'saved current baseline should fall back to 4-sample scoring instead of null');
});

test('describeParties preserves untimed unbuffed base damage before late buffer acts and carries forceActionPlan', () => {
  const workerSrc = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');
  const atk1 = stock.skills.find(s => s.id === 401010);
  const atk2 = stock.skills.find(s => s.id === 402010);
  const untimedEffect = {
    id: 99981,
    row: 'UntimedAtkUp',
    type: 'DamageMultiplier',
    params: [100, 0, -1, 0, -1, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1],
    status: 'None',
    prob: 100,
    activationProbability: 100,
    duration: 0,
    applyTiming: 'DamageCalculation',
    proceedTiming: 'None',
    condition: { Condition: 'None', param1: -1, param2: -1, param3: -1 },
  };
  const untimedBuff = {
    id: 999820,
    name: 'Battle Cheer',
    desc: 'Boosts ally damage this round.',
    attr: 'WhiteMagic',
    effectType: 'Support',
    dmgType: 'None',
    calcType: 'None',
    element: 'None',
    target: 'Group',
    relation: 'Friendlies',
    cost: 0,
    mag: 0,
    breakDmg: 0,
    accuracy: 100,
    hits: 0,
    ratios: [],
    effects: [],
    effectBundles: [{ effectId: untimedEffect.id, TargetType: 'SkillTarget', targetRelation: 'Friendlies', activeSkillAddTiming: 'AfterDamageCalculation', passiveSkillAddTiming: 'None', conditionData: { Condition: 'None', param1: -1, param2: -1, param3: -1 } }],
    equipCost: 0,
    isRemovable: false,
    commandIds: [],
  };
  const hero1 = { ...stock.characters.find(c => c.id === 1001), stats: { HitPoint: 5000, MagicPoint: 200, Attack: 300, Intelligence: 50, Defence: 50, Mind: 50, Agility: 200 } };
  const hero2 = { ...stock.characters.find(c => c.id === 1002), stats: { HitPoint: 5000, MagicPoint: 200, Attack: 50, Intelligence: 50, Defence: 50, Mind: 50, Agility: 10 } };
  const sg = {
    ...stock.statGrowth,
    [hero1.levelParamId]: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] },
    [hero2.levelParamId]: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [untimedBuff.id] }] },
  };
  const catalog = {
    ...stock,
    skillRules,
    statGrowth: sg,
    visions: [],
    masterSkills: [],
    equipment: stock.equipment.filter(e => [10115, 10296].includes(e.id)),
    characters: [hero1, hero2],
    skills: [atk1, atk2, untimedBuff],
    effects: [...stock.effects, untimedEffect],
  };
  const snapshot = {
    party: [1001, 1002],
    resonances: [],
    inventory: catalog.equipment.map(e => ({ id: e.id, quantity: 1 })),
    characters: [
      { id: 1001, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [], activeSkillIds: [atk1.id], equippedSkillIds: Array(8).fill(-1), equipment: { weaponId: 10115, armorId: -1, accessoryIds: [-1, -1], visionId: -1 } },
      { id: 1002, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [], activeSkillIds: [atk2.id, untimedBuff.id], equippedSkillIds: Array(8).fill(-1), equipment: { weaponId: 10296, armorId: -1, accessoryIds: [-1, -1], visionId: -1 } },
    ],
  };
  const enemy = { id: 999, name: 'Order Dummy', level: 80, stats: { MaxHitPoint: 500000, MaxBreakPoint: 50000, Defence: 200, Mind: 200, Agility: 5 }, resistances: {}, passiveIds: [] };
  const model = Battle.createModel(catalog, snapshot, enemy, { rounds: 2, goals: ['damage'], incomingMode: 'fixed', incomingDamage: 0 });
  const m1 = { characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, evaluation: model.evaluate({ characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, equippedSkillIds: [], fixedActionId: atk1.id }) };
  const m2 = { characterId: 1002, visionId: -1, equipment: snapshot.characters[1].equipment, evaluation: model.evaluate({ characterId: 1002, visionId: -1, equipment: snapshot.characters[1].equipment, equippedSkillIds: [], fixedActionId: atk2.id }) };
  const fakeSupported = {
    ...m1.evaluation,
    damage: m1.evaluation.damage * 3,
    supportedTurn: { damage: m1.evaluation.damage * 3, damageMin: m1.evaluation.damageMin * 3, damageMax: m1.evaluation.damageMax * 3, brokenDamage: m1.evaluation.brokenDamage * 3, breakDamage: m1.evaluation.breakDamage, hits: m1.evaluation.hits },
  };
  const scored = {
    score: 1,
    damage: m1.evaluation.damage * 2,
    actionOverrides: { 1001: fakeSupported },
    replayPolicyFlags: { orderRequested: false, multiSupport: true, earlyRefresh: true, forceActionPlan: false },
    supportSearchTruncated: false,
    representativeSample: 0,
  };
  const sandbox = {
    self: { onmessage: null, postMessage() {} },
    importScripts() {},
    performance,
    Companion: Core, CompanionPassives: Passives, CompanionDamage: Damage, CompanionMpCosts: MpCosts, CompanionStats: Stats, CompanionBossThreat: BossThreat,
    CompanionBattle: Battle, CompanionSearch: Search,
    describeParties: null,
  };
  vm.runInNewContext(`${workerSrc}; describeParties = describeParties;`, sandbox);
  const described = sandbox.describeParties({ results: [{ members: [m1, m2], evaluation: scored }] }, model, false, null, true);
  // Now call describeParties with explain=true and no timeline so replay runs without overwriting unbuffed m1.evaluation.damage
  const replayed = sandbox.describeParties({ results: [{ members: [m1, m2], evaluation: scored }] }, model, true, null, true);
  const round1Attacker = replayed.results[0].evaluation.timeline.find(e => e.round === 1 && e.actorId === 1001);
  assert.ok(round1Attacker, 'attacker action must appear in round 1 timeline');
  assert.ok(round1Attacker.damage < m1.evaluation.damage * 2, `fast attacker acting in round 1 before buffer must keep unbuffed base damage (${round1Attacker.damage}), not overwritten fakeSupported (${fakeSupported.damage})`);
  assert.equal(described.results.length, 1);
});

test('averageThreat keeps Single boss attacks unsplit for healer KO-urgency while splitting 5-round passive uptime', () => {
  const cure = stock.skills.find(s => s.id === 210010); // Cure (Single ally heal)
  const bossAtk = stock.skills.find(s => s.id === 500020); // Crush (Single Physic)
  const atk = stock.skills.find(s => s.id === 401010);
  const party = [1001, 1002, 1003, 1004];
  const hero = stock.characters.find(c => c.id === 1001);
  // Make Ally 1002 fragile enough to sit below 1x single-target boss hit after Round 1, yet ABOVE incoming/4!
  const chars = [
    { ...hero, id: 1001, stats: { HitPoint: 5000, MagicPoint: 200, Attack: 100, Intelligence: 100, Defence: 500, Mind: 500, Agility: 80, Divine: 200 } },
    { ...hero, id: 1002, stats: { HitPoint: 2200, MagicPoint: 100, Attack: 100, Intelligence: 50, Defence: 20, Mind: 20, Agility: 50 } },
    { ...hero, id: 1003, stats: { HitPoint: 8000, MagicPoint: 100, Attack: 50, Intelligence: 50, Defence: 500, Mind: 500, Agility: 40 } },
    { ...hero, id: 1004, stats: { HitPoint: 8000, MagicPoint: 100, Attack: 50, Intelligence: 50, Defence: 500, Mind: 500, Agility: 30 } },
  ];
  const sg = {
    ...stock.statGrowth,
    [hero.levelParamId]: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] },
  };
  const enemy = {
    id: 999, name: 'Single Nuker', level: 80, isBoss: true,
    stats: { MaxHitPoint: 500000, MaxBreakPoint: 50000, Attack: 400, Defence: 200, Mind: 200, Agility: 200 },
    resistances: {}, skillIds: [bossAtk.id], passiveIds: [],
  };
  const catalog = { ...stock, skillRules, statGrowth: sg, visions: [], masterSkills: [], equipment: [], characters: chars, skills: [atk, cure, bossAtk], enemies: [enemy] };
  const snapshot = {
    party,
    resonances: [],
    inventory: [],
    characters: party.map(id => ({
      id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
      activeSkillIds: id === 1001 ? [atk.id, cure.id] : [atk.id],
      equippedSkillIds: Array(8).fill(-1),
      equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1 },
    })),
  };
  const model = Battle.createModel(catalog, snapshot, enemy, { rounds: 3, goals: ['damage', 'durability'], incomingMode: 'boss', partySize: 4 });
  const members = party.map(id => ({
    characterId: id, visionId: -1, equipment: snapshot.characters[0].equipment,
    evaluation: model.evaluate({ characterId: id, visionId: -1, equipment: snapshot.characters[0].equipment, equippedSkillIds: [], fixedActionId: atk.id }),
  }));
  // Smoke-check party simulation with healer urgency & unsplit averageThreat runs cleanly without crashing or ignoring fragile allies
  const sim = model.evaluateParty(members, { samples: 1, compareSupportPolicies: true, recordTimeline: true });
  assert.ok(Number.isFinite(sim.score) && Array.isArray(sim.timeline));
  // Verify Boss.expected threat calculation matches Cure KO-aversion directly:
  const hit1002 = BossThreat.hit(bossAtk, enemy, { stats: members[1].evaluation.stats, level: 1, resistances: {}, analysis: members[1].evaluation.passiveAnalysis }, catalog.battleRules, 1, { modifiers: {} });
  assert.ok(BossThreat.expected(hit1002) > 400, `expected non-trivial single-target boss hit on 1002, got ${BossThreat.expected(hit1002)}`);
});

test('candidatesFor restores active phaseDeadline on exit and refinePartyGear checks swapped slots for unmodeled passives', () => {
  const unmodeledEffect = { id: 99971, type: 'UnsupportedCustomKind', params: [], status: 'None', condition: { Condition: 'None', param1: -1, param2: -1, param3: -1 } };
  const unmodeledPassive = { id: 99971, name: 'Unmodeled', equipCost: 0, effectBundles: [{ effectId: unmodeledEffect.id, TargetType: 'Self', targetRelation: 'Friendlies', activeSkillAddTiming: 'None', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None', param1: -1, param2: -1, param3: -1 } }] };
  const swordWeak = { id: 10, name: 'Weak Sword', type: 'Weapon', detailType: 'Sword', sexLimit: 'None', stats: { PhysicalAttack: 5 }, passiveIds: [] };
  const swordUnmodeled = { id: 11, name: 'Unmodeled Sword', type: 'Weapon', detailType: 'Sword', sexLimit: 'None', stats: { PhysicalAttack: 500 }, passiveIds: [unmodeledPassive.id] };
  const catalog = {
    characters: [{ id: 1, name: 'Hero', sex: 'Male', weaponType: 'Sword', armorTypes: [] }],
    visions: [],
    equipment: [swordWeak, swordUnmodeled],
  };
  const equipWeak = { weaponId: 10, armorId: -1, accessoryIds: [-1], visionId: -1 };
  const snapshot = {
    party: [1], resonances: [],
    inventory: [{ id: 10, quantity: 1 }, { id: 11, quantity: 1 }],
    characters: [{ id: 1, joinStatus: 'Join', usable: true, equipment: equipWeak }],
  };
  const makeEval = eq => ({
    valid: true,
    score: eq.weaponId === 11 ? 999 : 20,
    equippedSkillIds: [1],
    skillId: 1,
    damage: eq.weaponId === 11 ? 999 : 20,
    breakDamage: 10,
    turn: { leaves: [], steps: [] },
    passiveAnalysis: eq.weaponId === 11 ? { unsupported: [{ passiveId: unmodeledPassive.id }], deferred: [] } : { unsupported: [], deferred: [] },
  });
  let clock = 0;
  let inFinish = false;
  let latestExpiredFn = null;
  let expiredDuringFinishStep = false;
  let probedSwappedWeapon = false;
  const res = Search.rankParties(catalog, snapshot, {
    options: { partySize: 1, manualPartyIds: [1], maxResults: 1, maxEvaluations: 100, perLoadoutBudget: 0, jointOptimization: false },
    now: () => clock,
    phaseDeadlines: { phase1End: 50, phase2End: 500, phase3End: 800 },
    progress: (_msg, stage) => { if (stage?.key === 'finish') inFinish = true; },
    setPhaseExpired: fn => { latestExpiredFn = fn; },
    supportCandidates: () => {
      clock = 25;
      return [{ characterId: 1, visionId: -1, equipment: equipWeak, evaluation: makeEval(equipWeak), score: 20, roles: [] }];
    },
    evaluate: args => makeEval(args.equipment),
    evaluateGear: args => {
      if (inFinish) {
        clock = 100; // Past phase1End (50), well inside phase3End (800)
        if (latestExpiredFn?.()) expiredDuringFinishStep = true;
        if (args.equipment.weaponId === 11) probedSwappedWeapon = true;
      }
      return makeEval(args.equipment);
    },
    evaluateParty: members => ({ score: members[0].evaluation.score, valid: true }),
  });
  assert.equal(expiredDuringFinishStep, false, 'candidatesFor must restore phase3End instead of clobbering activeDeadline back to phase1End');
  assert.equal(probedSwappedWeapon, true, 'refinePartyGear should probe swapped weaponId 11');
  assert.equal(res.results[0].members[0].equipment.weaponId, 10, 'refinePartyGear must reject swapped positive weapon with unsupported/deferred passives');
});

test('finder in docs/app.js uses optimizerController.stockPlans() and preserves Workbench return via top-nav or find-for', () => {
  const appSrc = fs.readFileSync(require.resolve('../docs/app.js'), 'utf8');
  const finderBlock = appSrc.slice(appSrc.indexOf('function finder()'), appSrc.indexOf('const RENDER = { party'));
  assert.match(finderBlock, /ui\.finderFrom === 'party'/);
  assert.match(finderBlock, /optimizerController\.stockPlans\(\)/);
  assert.match(finderBlock, /plans:\s*activePlans/);
  const viewBlock = appSrc.slice(appSrc.indexOf('if (t.dataset.view)'), appSrc.indexOf('if (t.dataset.enemy)'));
  assert.match(viewBlock, /ui\.finderFrom\s*=\s*t\.dataset\.view\s*===\s*'finder'\s*&&\s*view\s*===\s*'party'\s*\?\s*'party'\s*:\s*null/);
  const equipBlock = appSrc.slice(appSrc.indexOf('if (t.dataset.finderEquip)'), appSrc.indexOf("if (t.id === 'saved-gear')"));
  assert.match(equipBlock, /ui\.finderFrom = null/);
  assert.match(equipBlock, /manualPartyIds.*benchIds/);
});

test('describeParties uses leadShouldStop grace for partySupportDelta on Option 1 when shouldStop is expired', () => {
  const workerSrc = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');
  const atk1 = stock.skills.find(s => s.id === 401010);
  const atk2 = stock.skills.find(s => s.id === 402010);
  const faith = stock.skills.find(s => s.id === 230110);
  const hero1 = stock.characters.find(c => c.id === 1001);
  const hero2 = stock.characters.find(c => c.id === 1002);
  const sg = {
    ...stock.statGrowth,
    [hero1.levelParamId]: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] },
    [hero2.levelParamId]: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [faith.id] }] },
  };
  const catalog = {
    ...stock,
    skillRules,
    statGrowth: sg,
    visions: [],
    masterSkills: [],
    equipment: stock.equipment.filter(e => [10115, 10296].includes(e.id)),
    characters: [hero1, hero2],
    skills: [atk1, atk2, faith],
  };
  const snapshot = {
    party: [1001, 1002],
    resonances: [],
    inventory: catalog.equipment.map(e => ({ id: e.id, quantity: 1 })),
    characters: [
      { id: 1001, joinStatus: 'Join', usable: true, experience: 500000000, baseParameters: [], activeSkillIds: [atk1.id], equippedSkillIds: Array(8).fill(-1), equipment: { weaponId: 10115, armorId: -1, accessoryIds: [-1, -1], visionId: -1 } },
      { id: 1002, joinStatus: 'Join', usable: true, experience: 500000000, baseParameters: [], activeSkillIds: [atk2.id, faith.id], equippedSkillIds: Array(8).fill(-1), equipment: { weaponId: 10296, armorId: -1, accessoryIds: [-1, -1], visionId: -1 } },
    ],
  };
  const enemy = { id: 999, name: 'Grace Dummy', level: 80, stats: { MaxHitPoint: 500000, MaxBreakPoint: 50000, Defence: 300, Mind: 300, Agility: 5 }, resistances: {}, passiveIds: [] };
  const model = Battle.createModel(catalog, snapshot, enemy, { rounds: 3, goals: ['damage'], incomingMode: 'fixed', incomingDamage: 0, effectRequests: { 1001: ['IntelligenceUp'] } });
  const m1 = { characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, evaluation: model.evaluate({ characterId: 1001, visionId: -1, equipment: snapshot.characters[0].equipment, equippedSkillIds: [], fixedActionId: atk1.id }) };
  const m2 = { characterId: 1002, visionId: -1, equipment: snapshot.characters[1].equipment, evaluation: model.evaluate({ characterId: 1002, visionId: -1, equipment: snapshot.characters[1].equipment, equippedSkillIds: [faith.id], fixedActionId: atk2.id }) };
  const ev = model.evaluateParty([m1, m2], { samples: 1, compareSupportPolicies: true, recordTimeline: true });
  let partySupportChecked = 0;
  const trackedModel = {
    ...model,
    evaluateParty(...args) {
      if (args[1]?.samples === 4) partySupportChecked++;
      return model.evaluateParty(...args);
    },
  };
  const sandbox = {
    self: { onmessage: null, postMessage() {} },
    importScripts() {},
    performance,
    Companion: Core, CompanionPassives: Passives, CompanionDamage: Damage, CompanionMpCosts: MpCosts, CompanionStats: Stats, CompanionBossThreat: BossThreat,
    CompanionBattle: Battle, CompanionSearch: Search,
    describeParties: null,
  };
  vm.runInNewContext(`${workerSrc}; describeParties = describeParties;`, sandbox);
  const out = sandbox.describeParties({ results: [{ members: [m1, m2], evaluation: ev }] }, trackedModel, true, null, true, () => true, () => false);
  assert.ok(partySupportChecked > 0, 'Option 1 partySupportDelta should run within leadShouldStop grace window even when shouldStop() is already true');
  assert.ok(out.results[0].members[1].abilityReasons.length > 0);
});
