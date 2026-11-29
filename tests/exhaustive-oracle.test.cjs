const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Battle = require('../docs/battle.js');
const native = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');

const arms = 400650, breaker = 910002, spell = 910001, spare = 910003, costly = 910004;
const sword = 10100, reservedSword = 80102, wrongSword = 80103, unownedSword = 80104;
const armor = 11000, ring = 80201, apRing = 80202;
const physicalVision = 82001, magicVision = 82002, takenVision = 82003, unownedVision = 82004;
const docs = path.join(__dirname, '../docs');
const byId = (rows, id) => rows.find(row => row.id === id);
const sorted = ids => [...ids].sort((a, b) => a - b);

function fixture() {
  const template = byId(native.skills, 220010);
  const strong = {...template, id: spell, name: 'Strong spell', cost: 30, equipCost: 15,
    mag: 120, breakDmg: 0, criticalHitRate: 0, element: 'None'};
  const physical = {...strong, id: breaker, name: 'Cheap breaker', cost: 1, equipCost: 20,
    mag: 1, breakDmg: 100, attr: 'Ability', dmgType: 'Physic', calcType: 'Physic'};
  const skills = [strong, physical, byId(native.skills, arms),
    {...physical, id: spare, name: 'Free-slot attack', equipCost: 0, breakDmg: 0},
    {...strong, id: costly, name: 'Expensive ability', equipCost: 78, mag: 2}];
  const swordBase = byId(native.equipment, sword), accessory = native.equipment.find(row => row.type === 'Accessory');
  const equipment = [
    {...swordBase, stats: {MagicalAttack: 25}},
    {...swordBase, id: reservedSword, stats: {MagicalAttack: 400}},
    {...swordBase, id: wrongSword, detailType: 'Dagger', stats: {MagicalAttack: 500}},
    {...swordBase, id: unownedSword, stats: {MagicalAttack: 600}},
    byId(native.equipment, armor),
    {...accessory, id: ring, name: 'Spell ring', stats: {MagicalAttack: 15}, passiveIds: []},
    {...accessory, id: apRing, name: 'AP ring', stats: {EquipCost: 5}, passiveIds: []},
  ];
  const vision = (id, passiveId) => ({
    id, name: 'Vision ' + id, commandId: id, finishBlow: -1, stats: {}, synchro: [],
    awakening: [{requiredPoints: 0, grants: [{type: 'PassiveSkill', id: passiveId, value: -1}]}],
  });
  const rain = {...byId(native.characters, 1001), baseSkillEquipCost: 95, nativeSkillEquipCost: 0,
    stats: {HitPoint: 500, MagicPoint: 71, Attack: 100, Intelligence: 100, Mind: 20, Defence: 20, Agility: 50}};
  const enemy = {id: 999, name: 'Oracle opponent', level: 1,
    stats: {MaxHitPoint: 1e9, MaxBreakPoint: 100, Defence: 80, Mind: 80, Agility: 0},
    passiveIds: [], resistances: {}, skillIds: []};
  const catalog = {...native, skillRules, characters: [rain], equipment, enemies: [enemy], skills,
    visions: [vision(physicalVision, 1308), vision(magicVision, 1311), vision(takenVision, 1311), vision(unownedVision, 1311)],
    passives: [byId(native.passives, 1308), byId(native.passives, 1311)], masterSkills: [], artifacts: [],
    statGrowth: {1: {rows: [{level: 1, requiredExperience: 0, adds: {}, skillIds: skills.map(s => s.id)}]}}};
  const saved = {id: rain.id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
    activeSkillIds: [], equippedSkillIds: [breaker, -1, -1],
    equipment: {weaponId: -1, armorId: armor, accessoryIds: [ring, -1], visionId: physicalVision}};
  const other = {...saved, id: 1002, equipment: {weaponId: reservedSword, armorId: -1, accessoryIds: [ring], visionId: takenVision}};
  const inventory = [[sword, 1], [reservedSword, 1], [wrongSword, 1], [armor, 1], [ring, 3], [apRing, 1]]
    .map(([id, quantity]) => ({id, quantity}));
  const snapshot = {characters: [saved, other], inventory, party: [1001],
    resonances: [physicalVision, magicVision, takenVision].map(id => ({id, awakeningPoints: 0, sync: []})),
    player: {difficulty: 'Normal'}};
  const options = {goals: ['damage'], rounds: 1, difficulty: 'Normal', incomingMode: 'fixed',
    locks: {armorId: armor, accessoryIds: [ring], skillIds: [breaker]}, exhaustive: true,
    maxEvaluations: 1, perLoadoutBudget: 1, jointAbilityBudget: 1, candidatesPerVision: 1, characterSearchMs: 1};
  return {catalog, snapshot, enemy, saved, options};
}

// Only the scoring of one concrete route is shared with the optimizer. Spell selection,
// menu order, ownership, accessory multiplicity and AP/slot decisions are computed here.
function* concreteRoutes(skills, ids, free = []) {
  const available = [...new Set([...ids, ...free])];
  const attacks = available.filter(id => id !== arms);
  function route(left, right) {
    const pair = right !== undefined;
    const attackIds = pair ? [left, right] : [left];
    const leaves = attackIds.map((skillId, actionIndex) => ({skillId, actionIndex, context: {}, boost: false, reckless: false}));
    const steps = leaves.map(leaf => ({...leaf, kind: 'attack', depth: pair ? 1 : 0}));
    if (pair) steps.unshift({skillId: arms, kind: 'wrapper', depth: 0});
    return {skillId: left, turn: {
      leaves, steps, reservedIds: [], wrapperIds: pair ? [arms] : [], context: {},
      recipeLabel: steps.map(step => step.skillId).join(' '), actions: leaves.length, multi: pair ? arms : null,
      mixed: pair && left !== right, mp: steps.reduce((sum, step) => sum + byId(skills, step.skillId).cost, 0),
    }};
  }
  for (const left of attacks) {
    yield route(left);
    if (available.includes(arms)) for (const right of attacks) yield route(left, right);
  }
}

const turnKey = turn => (turn.rotationTurns || [turn]).map(phase => phase.steps.map(step => step.skillId).join(',')).join(' / ');

// One round permits a normal action and, if that action staggers this enemy, one Additional action.
// Enumerate the full two-command product independently of the optimizer's reachable-prefix logic.
function* oneRoundPolicies(commands, mp) {
  const available = commands.filter(command => command.turn.mp <= mp);
  for (const first of available) {
    yield {skillId: first.skillId, turn: {...first.turn, explicitPolicy: true}};
    for (const second of available) {
      if (first === second || first.turn.mp + second.turn.mp > mp) continue;
      yield {skillId: first.skillId, turn: {...first.turn, explicitPolicy: true, stateful: true,
        rotationTurns: [first.turn, second.turn], recipeLabel: first.turn.recipeLabel + ' then ' + second.turn.recipeLabel}};
    }
  }
}

function stockAfterReservation(f) {
  const available = new Map(f.snapshot.inventory.map(row => [row.id, row.quantity]));
  const reserved = f.snapshot.characters[1].equipment;
  for (const id of [reserved.weaponId, reserved.armorId, ...reserved.accessoryIds]) {
    if (id > 0) available.set(id, available.get(id) - 1);
  }
  return available;
}

const gearKey = g => [g.visionId, g.weaponId, g.armorId, ...g.accessoryIds].join(',');
const assignmentKey = (g, ids) => gearKey(g) + ' / ' + sorted(ids).join(',');

function enumerate(f) {
  const available = stockAfterReservation(f), {catalog, saved, snapshot, options} = f;
  const unit = catalog.characters[0], locks = options.locks;
  const visionIds = [-1, ...snapshot.resonances.map(row => row.id)
    .filter(id => byId(catalog.visions, id) && id !== snapshot.characters[1].equipment.visionId)];
  const owned = catalog.equipment.filter(item => available.get(item.id) > 0);
  const weapons = [-1, ...owned.filter(i => i.type === 'Weapon' && i.detailType === unit.weaponType).map(i => i.id)];
  const rings = [-1, ...owned.filter(i => i.type === 'Accessory').map(i => i.id)];
  const model = Battle.createModel(catalog, snapshot, f.enemy, {goals: options.goals, rounds: 1,
    difficulty: 'Normal', incomingMode: 'fixed', jointOptimization: true, includeSupportOptions: true, fillAbilitySlots: true});
  const gear = new Set(), assignments = new Set(), winners = new Set();
  let best = -Infinity;
  for (const visionId of visionIds) for (const weaponId of weapons) {
    // A copy lock accepts either slot. The built result retains both physical positions.
    for (let i = 0; i < rings.length; i++) for (let j = 0; j < rings.length; j++) {
      const accessoryIds = [rings[i], rings[j]];
      if (!accessoryIds.includes(locks.accessoryIds[0])) continue;
      if (i === j && rings[i] > 0 && available.get(rings[i]) < 2) continue;
      const equipment = {visionId, weaponId, armorId: locks.armorId, accessoryIds};
      gear.add(gearKey(equipment));
      const budget = unit.baseSkillEquipCost + accessoryIds.reduce((sum, id) => sum + (byId(catalog.equipment, id)?.stats.EquipCost || 0), 0);
      for (let mask = 0; mask < 2 ** catalog.skills.length; mask++) {
        const chosen = catalog.skills.filter((_, index) => mask & (1 << index));
        const ids = chosen.map(skill => skill.id);
        if (!ids.includes(breaker) || ids.length > saved.equippedSkillIds.length || chosen.reduce((sum, s) => sum + s.equipCost, 0) > budget) continue;
        const key = assignmentKey(equipment, ids);
        assignments.add(key);
        for (const route of oneRoundPolicies([...concreteRoutes(catalog.skills, ids)], unit.stats.MagicPoint)) {
          const evaluation = model.evaluate({characterId: saved.id, visionId, equipment, equippedSkillIds: ids, fixedRoute: route});
          assert.equal(evaluation.valid, true, 'independently legal route ' + key + ' ' + route.turn.recipeLabel);
          assert.equal(evaluation.score, evaluation.fightDamage / f.enemy.stats.MaxHitPoint);
          if (evaluation.score > best) { best = evaluation.score; winners.clear(); }
          if (evaluation.score === best) winners.add(key + ' / ' + turnKey(route.turn));
        }
      }
    }
  }
  return {gear, assignments, winners, best};
}

async function runWorker(f) {
  const messages = [], visits = [];
  let checkedPolicies = 0n, legalPolicies = 0n;
  const context = vm.createContext({performance, structuredClone});
  context.self = context;
  context.postMessage = message => messages.push(message);
  const evaluateScript = filename => vm.runInContext(fs.readFileSync(path.join(docs, filename), 'utf8'), context, {filename});
  context.importScripts = (...urls) => {
    for (const url of urls) {
      const filename = url.split('?')[0];
      evaluateScript(filename);
      if (filename === 'battle.js') {
        const nativeCreate = context.CompanionBattle.createModel;
        context.CompanionBattle = {...context.CompanionBattle, createModel(...args) {
          const model = nativeCreate(...args);
          return {...model, evaluate(input) {
            const scored = model.evaluate(input);
            if (input.exhaustiveActions && !input.current) {
              visits.push(assignmentKey(input.equipment, input.equippedSkillIds));
              checkedPolicies += BigInt(scored.actionSearch.checked);
              legalPolicies += BigInt(scored.actionSearch.legal);
            }
            return scored;
          }};
        }};
      }
    }
  };
  evaluateScript('optimizer-worker.js');
  await context.onmessage({data: {
    id: 42, mode: 'single', characterId: f.saved.id, enemyId: f.enemy.id, catalog: f.catalog, snapshot: f.snapshot,
    taken: [takenVision], available: [...stockAfterReservation(f)], options: f.options,
  }});
  const error = messages.find(message => message.type === 'error');
  assert.equal(error, undefined, error?.message);
  const result = messages.find(message => message.type === 'result')?.result;
  assert.ok(result, 'the real worker should return a result');
  return {result, visits, checkedPolicies, legalPolicies};
}

test('exhaustive single builder visits every legal known assignment and matches a fixed-route brute-force oracle', async () => {
  const f = fixture(), expected = enumerate(f), {result, visits, checkedPolicies, legalPolicies} = await runWorker(f);
  assert.equal(expected.gear.size, 30);
  assert.equal(expected.assignments.size, 234);
  assert.ok(expected.best > 0);
  const proof = result.exhaustive;
  assert.ok(proof, 'no exhaustive proof was supplied');
  assert.equal(proof.completed, true);
  assert.equal(proof.scope, 'known-catalog');
  assert.equal(proof.coverageComplete, true);
  assert.equal(result.approximate, false);
  assert.equal(proof.totalVisions, 3);
  assert.equal(proof.visionsCompleted, 3);
  assert.equal(proof.gearEvaluations, String(expected.gear.size));
  assert.equal(proof.totalGearLayouts, String(expected.gear.size));
  assert.equal(proof.loadoutEvaluations, String(expected.assignments.size));
  assert.equal(proof.validEvaluations, String(expected.assignments.size));
  assert.equal(proof.actionEvaluations, String(checkedPolicies));
  assert.equal(proof.legalActionEvaluations, String(legalPolicies));
  assert.deepEqual([...new Set(visits)].sort(), [...expected.assignments].sort(), 'coverage must correspond to actual exact evaluations');
  assert.equal(visits.length, expected.assignments.size, 'each counted assignment must have one completed model evaluation');
  const winner = result.results[0], e = winner.evaluation;
  assert.equal(winner.score, expected.best);
  assert.ok(expected.winners.has(assignmentKey(winner.equipment, e.equippedSkillIds) + ' / ' + turnKey(e.turn)));
  assert.deepEqual(Array.from(e.turn.rotationTurns, phase => Array.from(phase.leaves, leaf => leaf.skillId)), [[breaker], [spell]]);
  assert.equal(winner.visionId, magicVision);
  assert.deepEqual(sorted(winner.equipment.accessoryIds), [ring, ring]);
  assert.equal(e.skillCost, 35, 'separate normal and Additional commands spare the 60 AP wrapper on an equal score');
});

test('a completed exact traversal reports unknown saved IDs separately from the supported optimum', async () => {
  const f = fixture();
  f.options.locks = {...f.options.locks, weaponId: sword, accessoryIds: [ring, ring], skillIds: [arms, spell, breaker]};
  const unknownVision = 89001, unknownEquipment = 89002, unknownAbility = 89003, unclassifiedItem = 89004;
  f.options.visionIds = [magicVision, unknownVision];
  f.snapshot.resonances.push({id: unknownVision, awakeningPoints: 0, sync: []});
  f.saved.equipment.armorId = unknownEquipment;
  f.snapshot.inventory.push({id: unknownEquipment, quantity: 1});
  f.snapshot.inventory.push({id: unclassifiedItem, quantity: 1});
  const knownArtifact = {...native.artifacts[0], initialActive: false};
  f.catalog.artifacts = [knownArtifact];
  f.snapshot.inventory.push({id: knownArtifact.id, quantity: 1}, {id: f.catalog.awakeningUpgradeItems[0].ItemId, quantity: 1});
  f.saved.activeSkillIds.push(unknownAbility);
  const {result} = await runWorker(f), proof = result.exhaustive;
  assert.equal(proof.completed, true);
  assert.equal(proof.coverageComplete, false);
  assert.equal(result.approximate, true);
  assert.deepEqual([...proof.missingVisionIds], [unknownVision]);
  assert.deepEqual([...proof.missingEquipmentIds], [unknownEquipment]);
  assert.deepEqual([...proof.missingAbilityIds], [unknownAbility]);
  assert.deepEqual([...proof.unclassifiedInventoryIds], [unclassifiedItem]);
  assert.equal(proof.loadoutEvaluations, '1');
  assert.equal(result.results[0].visionId, magicVision);
});

test('an unranked physical breaker is the only winning first choice among six attacks in Arms Akimbo', () => {
  const f = fixture(), skills = f.catalog.skills;
  const decoys = [
    {name: 'More stagger, too expensive to pair', cost: 40, mag: 1, breakDmg: 140},
    {name: 'Cheapest child without stagger', cost: 0, mag: 1, breakDmg: 0},
    {name: 'High standalone damage A', cost: 31, mag: 91, breakDmg: 0},
    {name: 'High standalone damage B', cost: 31, mag: 90, breakDmg: 0},
  ].map((row, i) => ({...byId(skills, breaker), ...row, id: 920001 + i}));
  skills.push(...decoys);
  f.saved.activeSkillIds = decoys.map(skill => skill.id);
  const equipment = {visionId: magicVision, weaponId: sword, armorId: armor, accessoryIds: [ring, ring]};
  const fixed = {characterId: f.saved.id, visionId: magicVision, equipment, equippedSkillIds: [breaker, arms, spell]};
  const model = Battle.createModel(f.catalog, f.snapshot, f.enemy, {rounds: 1, goals: ['damage'], jointOptimization: true});
  const commands = [...concreteRoutes(skills, fixed.equippedSkillIds, f.saved.activeSkillIds)];
  const affordable = commands.filter(command => command.turn.mp <= 71).length;
  let best = -Infinity, winners = [];
  for (const route of oneRoundPolicies(commands, 71)) {
    const scored = model.evaluate({...fixed, fixedRoute: route});
    assert.equal(scored.valid, true, route.turn.recipeLabel);
    if (scored.score > best) { best = scored.score; winners = []; }
    if (scored.score === best) winners.push(turnKey(route.turn));
  }
  assert.equal(commands.length, 6 + 6 * 6);
  assert.ok(winners.includes([arms, breaker, spell].join(',') + ' / ' + decoys[1].id),
    'a normal Arms pair can trigger an Additional zero-MP attack');
  const actual = model.evaluate({...fixed, exhaustiveActions: true});
  assert.equal(actual.score, best, 'the four-skill mixed-action shortlist omits the affordable breaker');
  assert.equal(actual.actionSearch?.complete, true);
  assert.ok(Number(actual.actionSearch.legal) >= affordable, 'every affordable fixed-route policy must reach scoring');
  assert.ok(winners.includes(turnKey(actual.turn)), 'the winning sequence must be a scored member of the independent command product');
});
