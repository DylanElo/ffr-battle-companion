const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Battle = require('../docs/battle.js');
const Search = require('../docs/search.js');
const catalog = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');
const worker = fs.readFileSync(path.join(__dirname, '../docs/optimizer-worker.js'), 'utf8');

async function build({lockedAccessories = [], lockArmorAndWeapon = false, reserve = []} = {}) {
  const rain = 1001, cecil = 13103, earrings = 12000;
  const equipment = {weaponId: 10199, armorId: 11097, accessoryIds: [earrings, earrings], visionId: cecil};
  const enemy = {id: 999999, level: 1, stats: {MaxHitPoint: 1e9, MaxBreakPoint: 1e9, Defence: 50, Mind: 50}, resistances: {}, passiveIds: [], skillIds: []};
  const data = {...catalog, enemies: [enemy]};
  const snapshot = {
    characters: [{id: rain, usable: true, joinStatus: 'Join', experience: 0, baseParameters: [],
      equippedSkillIds: [], activeSkillIds: [401010], equipment}],
    inventory: catalog.equipment.filter(item => item.type === 'Accessory' && item.id !== earrings).map(item => ({id: item.id, quantity: 1})),
    resonances: [{id: cecil, sync: [], awakeningPoints: 0}], party: [rain], player: {GameDifficulty: 'Normal'}
  };
  const locks = {visionId: cecil, accessoryIds: lockedAccessories};
  if (lockArmorAndWeapon) Object.assign(locks, {weaponId: equipment.weaponId, armorId: equipment.armorId});
  const options = {goals: ['damage'], rounds: 1, actionId: 401010, locks,
    maxEvaluations: 180, perLoadoutBudget: 180, candidatesPerVision: 4};
  const stock = Search.inventory(snapshot);
  for (const id of reserve) stock.set(id, 0);
  const messages = [];
  const context = {performance, importScripts() {}, CompanionBattle: Battle, CompanionSearch: Search,
    fetch: async () => ({ok: true, json: async () => rules}), self: {postMessage: message => messages.push(message)}};
  vm.runInNewContext(worker, context);
  await context.self.onmessage({data: {id: 1, mode: 'single', catalog: data, enemyId: enemy.id, snapshot,
    characterId: rain, available: [...stock], options}});
  assert.ok(!messages.some(message => message.type === 'error'), JSON.stringify(messages.at(-1)));
  return messages.find(message => message.type === 'result').result;
}

test('bounded single worker replaces both saved HP earrings for the scored damage pair and reports partial coverage', async () => {
  const result = await build();
  const member = result.results[0];
  assert.deepEqual([...member.equipment.accessoryIds].sort(), [12095, 12096]);
  assert.equal(member.evaluation.skillId, 401010);
  assert.equal(member.evaluation.searchTruncated, true);
  assert.equal(result.approximate, true);
  assert.ok(result.reasons.includes('loadout budget') || result.reasons.includes('evaluation budget'));
  assert.ok(result.gearEvaluations > 0 && result.gearEvaluations <= 180);
});

test('single accessory replacements preserve a pinned earring and exclude the reserved Genji Gloves', async () => {
  const result = await build({lockedAccessories: [12000], reserve: [12096]});
  assert.deepEqual([...result.results[0].equipment.accessoryIds].sort(), [12000, 12095]);
});

test('a fully checked pinned setup retains a complete status', async () => {
  const result = await build({lockedAccessories: [12000, 12000], lockArmorAndWeapon: true});
  assert.equal(result.approximate, false);
  assert.equal(result.reasons.length, 0);
  assert.equal(Boolean(result.results[0].evaluation.searchTruncated), false);
});

test('each eligible Vision receives some gear comparisons when the whole search is bounded', () => {
  const visions = catalog.visions.slice(0, 5);
  const equipment = {weaponId: -1, armorId: -1, accessoryIds: [12000, 12000], visionId: visions[0].id};
  const snapshot = {characters: [{id: 1001, usable: true, joinStatus: 'Join', equipment}],
    inventory: [12001,12002,12003,12010,12021].map(id => ({id, quantity: 1})), resonances: visions};
  const calls = new Map();
  Search.buildCandidates(catalog, snapshot, 1001, {evaluate({visionId, equipment}) {
    calls.set(visionId, (calls.get(visionId) || 0) + 1);
    return {valid: true, score: equipment.accessoryIds.includes(12021) ? 2 : 1};
  }}, {jointOptimization: true, partySize: 1, visionIds: visions.map(x => x.id), maxEvaluations: 50, perLoadoutBudget: 100});
  assert.ok(visions.every(v => calls.get(v.id) >= 2));
  assert.ok([...calls.values()].reduce((total, n) => total + n, 0) <= 50);
});
