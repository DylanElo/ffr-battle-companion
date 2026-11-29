// Run with node tests/benchmarks/check-boss-builds.cjs [path-to-checkout]. No save or installation needed.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {performance} = require('node:perf_hooks');

const docs = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'), 'docs');
const catalog = require(path.join(docs, 'data', 'catalog.json'));
const rules = require(path.join(docs, 'skill-rules.json'));
const battle = require(path.join(docs, 'battle.js'));
const core = require(path.join(docs, 'core.js'));
catalog.skillRules = rules;
const normalAttacks = new Map([
  [1001, 401010], [1002, 402010], [1003, 403010], [1004, 404010],
  [1005, 405010], [1006, 408010], [1007, 406010], [1008, 407010],
]);
const fireHydra = catalog.enemies.find(enemy => enemy.id === 206);
const failures = [];
function check(passed, message) {
  if (!passed) failures.push(message);
}

function makeSave(hostIds, visionIds, level, itemIds = []) {
  return {
    characters: hostIds.map(id => {
      const native = catalog.characters.find(host => host.id === id);
      const experience = catalog.statGrowth[native.levelParamId].rows
        .filter(row => row.level <= level).reduce((total, row) => total + row.requiredExperience, 0);
      return {
        id, usable: true, joinStatus: 'Join', experience,
        baseParameters: Array(20).fill(0), activeSkillIds: [normalAttacks.get(id)],
        equippedSkillIds: Array(8).fill(-1),
        equipment: {weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1},
      };
    }),
    resonances: visionIds.map(id => ({id, awakeningPoints: 0, sync: []})),
    inventory: itemIds.map(id => ({id, quantity: 1})),
    party: hostIds.slice(0, 4),
  };
}

// Only the browser message and local-file transports are replaced. The worker loads its own modules.
async function runWorker(data) {
  let result, firstCheckpointMs = null, started;
  const context = vm.createContext({
    performance, structuredClone,
    fetch: async file => ({ok: true, json: async () => JSON.parse(read(file))}),
    self: {postMessage(message) {
      if (message.type === 'error') throw new Error(message.message);
      if (message.type === 'checkpoint' && message.result.results.length && firstCheckpointMs === null)
        firstCheckpointMs = Math.round(performance.now() - started);
      if (message.type === 'result') result = message.result;
    }},
  });
  function read(file) {
    return fs.readFileSync(path.join(docs, file.split('?')[0]), 'utf8');
  }
  function load(file) {
    vm.runInContext(read(file), context, {filename: file});
  }
  context.importScripts = (...files) => files.forEach(load);
  const cpuStart = process.cpuUsage();
  started = performance.now();
  load('optimizer-worker.js');
  await context.self.onmessage({data: {id: 1, catalog, ...data}});
  if (!result) throw new Error('Worker finished without posting a result');
  const cpu = process.cpuUsage(cpuStart);
  return {result, firstCheckpointMs, elapsedMs: Math.round(performance.now() - started), cpuMs: Math.round((cpu.user + cpu.system) / 1000)};
}

function checkRoster() {
  const hostIds = catalog.characters.map(host => host.id);
  const visionIds = catalog.visions.map(vision => vision.id);
  const save = makeSave(hostIds, visionIds, fireHydra.level);
  const inert = {...fireHydra, aiId: -1, skillIds: []};
  const started = performance.now();
  const options = {rounds: 2, goals: ['durability'], incomingMode: 'boss', difficulty: 'save'};
  const liveModel = battle.createModel(catalog, save, fireHydra, options);
  const inertModel = battle.createModel(catalog, save, inert, options);
  const unchanged = [], invalid = [], inertHpLoss = [];
  let changed = 0;
  for (const host of save.characters) {
    for (const vision of catalog.visions) {
      const build = {characterId: host.id, visionId: vision.id,
        equipment: {...host.equipment, visionId: vision.id}, equippedSkillIds: []};
      const real = liveModel.evaluate(build);
      const quiet = inertModel.evaluate(build);
      if (!real.valid || !quiet.valid) invalid.push(`${host.id}/${vision.id}`);
      else if (real.remainingHp < quiet.remainingHp) changed++;
      else unchanged.push(`${host.id}/${vision.id}`);
      if (quiet.valid && quiet.remainingHp !== quiet.stats.MaxHitPoint)
        inertHpLoss.push(`${host.id}/${vision.id}`);
    }
  }
  const pairs = hostIds.length * visionIds.length;
  check(hostIds.length >= 8 && visionIds.length >= 26, 'Expected the full public stock roster');
  check(!invalid.length, 'Every stock host and Resonance must produce a legal fixed-loadout forecast');
  check(!inertHpLoss.length, 'The no-attacks control must leave these loadouts at full HP');
  check(changed === pairs, 'Fire Hydra must threaten every fixed stock loadout more than the identical enemy with no attacks');
  return {hosts: hostIds.length, resonances: visionIds.length, pairs, changed, invalid, inertHpLoss,
    unchangedCount: unchanged.length, unchangedExamples: unchanged.slice(0, 4),
    elapsedMs: Math.round(performance.now() - started)};
}

async function checkHealer(visionName, sync) {
  const vision = catalog.visions.find(row => row.name === visionName);
  const save = makeSave([1001, 1002], [vision.id], 1);
  save.characters[0].equipment.visionId = vision.id;
  save.resonances[0].sync.push({characterId: 1001, points: sync});
  const {result, ...timings} = await runWorker({
    mode: 'party', snapshot: save, enemyId: fireHydra.id, options: {
      fixedCharacterIds: [1001, 1002], partySize: 2, minHealers: 1, rounds: 1,
      incomingMode: 'boss', goals: ['damage'], maxEvaluations: 100, perLoadoutBudget: 10,
    },
  });
  const top = result.results[0];
  const healers = (top?.members || []).filter(member => member.evaluation.canHeal);
  const healingSkills = healers.flatMap(member => (member.evaluation.supportSkillIds || [])
    .map(id => catalog.skills.find(row => row.id === id))
    .filter(skill => skill?.relation === 'Friendlies' && ['Single', 'Group', 'All'].includes(skill.target) &&
      skill.parameterType === 'HitPoint' && skill.parameterVariationType === 'Increase' && skill.mag > 0));
  if (visionName === 'Wilhelm') {
    check(!result.results.length && timings.firstCheckpointMs === null,
      `Wilhelm at ${sync} Sync must not satisfy the ally-healer minimum, even in a checkpoint`);
  } else {
    check(healingSkills.length > 0 && timings.firstCheckpointMs !== null,
      'Ayaka with an ally heal must produce a legal party and a checkpoint');
  }
  return {vision: visionName, sync, rankedParties: result.results.length,
    healerIds: healers.map(member => member.characterId), allyHealingSkills: healingSkills.map(skill => skill.name),
    ...timings};
}

async function checkElement(enemyId, expectedElement) {
  const wilhelm = catalog.visions.find(row => row.name === 'Wilhelm');
  const save = makeSave([1001], [wilhelm.id], 8, [10101, 11000, 12000, 12021]);
  const request = {
    mode: 'single', characterId: 1001, snapshot: save, enemyId, available: [...core.ownedStock(save)],
    options: {goals: ['damage'], rounds: 1, incomingMode: 'fixed', incomingDamage: 0, visionIds: [wilhelm.id],
      perLoadoutBudget: 250, maxEvaluations: 5000, candidatesPerVision: 4},
  };
  // Isolate each boss's weakness. With incoming attacks enabled these faster bosses
  // defeat the level-eight fixture before any of its three ordinary attacks can act.
  const {result, ...timings} = await runWorker(request);
  const encounter = await runWorker({...request, options:{...request.options, incomingMode:'boss'}});
  const preempted = encounter.result.results[0]?.evaluation;
  const enemy = catalog.enemies.find(row => row.id === enemyId);
  const top = result.results[0];
  const skill = catalog.skills.find(row => row.id === top?.evaluation.skillId);
  check(skill?.element === expectedElement,
    `${enemy.name} should favour Wilhelm's ${expectedElement} Surge when both Surges are available`);
  check(preempted?.valid && preempted.fightDamage===0 && preempted.remainingHp===0,
    `${enemy.name} should defeat level-eight Rain before the first attack and leave a scored zero-damage result`);
  check(timings.firstCheckpointMs !== null, `${enemy.name} should return a legal single-build checkpoint`);
  return {enemy: enemy.name, skill: skill?.name, element: skill?.element, expectedElement, damageWithBossAttacks:preempted?.fightDamage,
    gearEvaluations: result.gearEvaluations ?? null, ...timings};
}

async function checkDefensiveGear(enemyId, matchingId, otherId) {
  // The ordinary five-round search may choose Rain's saved gear, any owned piece, Wilhelm or no Resonance.
  const save = makeSave([1001], [13062], 55, [10101, 11000, 12000, 12006, 12039]);
  const options = {goals: ['durability'], incomingMode: 'boss', difficulty: 'save', mpPercent: 100,
    perLoadoutBudget: 250, maxEvaluations: 5000, candidatesPerVision: 4, minHealers: 0, minProtectors: 0};
  const {result, ...timings} = await runWorker({
    mode: 'single', characterId: 1001, snapshot: save, enemyId, available: [...core.ownedStock(save)], options,
  });
  const enemy = catalog.enemies.find(row => row.id === enemyId);
  const top = result.results[0];
  const hasMatching = top?.equipment.accessoryIds.includes(matchingId) && !top.equipment.accessoryIds.includes(otherId);
  check(hasMatching, `${enemy.name} should choose the matching elemental resistance and leave the unrelated one in stock`);
  check(timings.firstCheckpointMs !== null, `${enemy.name} should yield an unpinned legal defensive build`);
  let comparedHp = null;
  if (hasMatching) {
    const model = battle.createModel(catalog, save, enemy, options);
    const build = {characterId: 1001, visionId: top.visionId, equippedSkillIds: top.evaluation.equippedSkillIds};
    const other = {...top.equipment, accessoryIds: top.equipment.accessoryIds.map(id => id === matchingId ? otherId : id)};
    comparedHp = [top.equipment, other].map(equipment => model.evaluate({...build, equipment}).remainingHp);
    check(comparedHp[0] > comparedHp[1], `${enemy.name}: replacing the recommended resistance must reduce forecast HP`);
  }
  return {enemy: enemy.name, rounds: result.scenario.rounds, visionId: top?.visionId,
    accessories: top?.equipment.accessoryIds.map(id => catalog.equipment.find(item => item.id === id)?.name),
    hpWithRecommendedAndSwapped: comparedHp, gearEvaluations: result.gearEvaluations ?? null, ...timings};
}

(async () => {
  const roster = checkRoster();
  const healers = [];
  for (const [vision, sync] of [['Wilhelm', 94], ['Wilhelm', 95], ['Ayaka', 0]])
    healers.push(await checkHealer(vision, sync));
  const elements = [];
  for (const [enemy, element] of [[206, 'Water'], [2028, 'Earth']])
    elements.push(await checkElement(enemy, element));
  const gear = [];
  for (const [enemy, matching, other] of [[206, 12006, 12039], [2012, 12039, 12006]])
    gear.push(await checkDefensiveGear(enemy, matching, other));
  console.log(JSON.stringify({roster, healers, elements, gear, failures}, null, 2));
  if (failures.length) process.exitCode = 1;
})().catch(error => {console.error(error); process.exitCode = 1;});
