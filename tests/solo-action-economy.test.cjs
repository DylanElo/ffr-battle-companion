const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Battle = require('../docs/battle.js');
const Search = require('../docs/search.js');
const stock = require('../docs/data/catalog.json');
const catalog = {...stock, skillRules: require('../docs/skill-rules.json')};
const worker = fs.readFileSync(require.resolve('../docs/optimizer-worker.js'), 'utf8');

function fixture({data = catalog, id = 1008, level, vision, normalAttack = 407010, weapon = 10801, accessories = [], enemy}) {
  const character = data.characters.find(row => row.id === id);
  const equipment = {visionId: vision, weaponId: weapon, armorId: -1, accessoryIds: [-1, -1]};
  const snapshot = {
    characters: [{id, joinStatus: 'Join', usable: true, equipment, baseParameters: [],
      experience: data.statGrowth[character.levelParamId].rows.find(row => row.level === level).requiredExperience,
      activeSkillIds: [normalAttack], equippedSkillIds: Array(8).fill(-1)}],
    inventory: accessories.map(id => ({id, quantity: 1})), party: [id], player: {difficulty: 'Normal'},
    resonances: vision > 0 ? [{id: vision, awakeningPoints: 3, sync: []}] : []
  };
  return async (options = {}) => {
    let answer;
    const self = {postMessage(message) { if (message.type === 'result' || message.type === 'error') answer = message; }};
    vm.runInNewContext(worker, {performance, self, importScripts() {}, CompanionBattle: Battle, CompanionSearch: Search});
    await self.onmessage({data: {id: 1, mode: 'single', catalog: data, characterId: id, enemyId: enemy,
      snapshot, available: [...Search.inventory(snapshot)], options: {goals: ['damage'], difficulty: 'Normal',
        rounds: 5, incomingMode: 'fixed', incomingDamage: 0, mpPercent: 100, jointOptimization: true,
        characterSearchMs: 0, maxEvaluations: 250, perLoadoutBudget: 250, candidatesPerVision: 4,
        visionIds: [vision], locks: {visionId: vision}, ...options}}});
    assert.equal(answer?.type, 'result', answer?.message);
    return answer.result.results[0];
  };
}

const powerWristbands = 12021, earrings = 12023, ultimaReactor = 12095, omegaBadge = 12103;
const accessories = [powerWristbands, earrings, ultimaReactor, omegaBadge];

test('a different spell can make Omega Badge beat raw MAG for Sakura against Siren', async () => {
  const victoria = 13027;
  const build = fixture({level: 8, vision: victoria, accessories, enemy: 451});
  const auto = await build();
  const pin = pair => build({locks: {visionId: victoria, accessoryIds: pair, accessorySlots: pair}});
  const rawMagic = await pin([earrings, ultimaReactor]);
  const discount = await pin([omegaBadge, ultimaReactor]);

  assert.equal(rawMagic.evaluation.skillId, 220060); // Blizzara
  assert.equal(discount.evaluation.skillId, 220350); // Meteor
  assert.ok(discount.evaluation.fightDamage > 2 * rawMagic.evaluation.fightDamage);
  assert.equal(auto.evaluation.fightDamage, discount.evaluation.fightDamage);
  assert.deepEqual(Array.from(auto.equipment.accessoryIds).sort(), [ultimaReactor, omegaBadge]);
});

test('equipment can make a different paid ability worthwhile on the native Nichol growth path', async () => {
  const camille = 13033;
  const build = fixture({id: 1005, level: 56, vision: camille, weapon: 10501, normalAttack: 405010, accessories, enemy: 405});
  const auto = await build();
  const pin = pair => build({locks: {visionId: camille, accessoryIds: pair, accessorySlots: pair}});
  const rawAttack = await pin([powerWristbands, ultimaReactor]);
  const discount = await pin([omegaBadge, ultimaReactor]);
  assert.ok(!rawAttack.evaluation.equippedSkillIds.includes(220150));
  assert.deepEqual(Array.from(discount.evaluation.equippedSkillIds), [220150]); // Waterga
  assert.ok(discount.evaluation.fightDamage > rawAttack.evaluation.fightDamage);
  assert.equal(auto.evaluation.fightDamage, discount.evaluation.fightDamage);
  assert.deepEqual(Array.from(auto.evaluation.equippedSkillIds), [220150]);
});

test('the first eight command candidates include an affordable paid attack on a long fight', async () => {
  // A controlled pool of native spells with different MP costs isolates the early command cutoff.
  const paidSpells = [220010, 220020, 220030, 220070, 220110, 220150, 220190, 220230, 220330, 220340, 220350];
  const data = {...catalog, statGrowth: {...catalog.statGrowth, 8: {rows: [
    {level: 1, requiredExperience: 0, adds: {}, skillIds: [...paidSpells, 1275, 1311]}
  ]}}};
  const build = fixture({data, level: 1, vision: -1, enemy: 401});
  const auto = await build();
  const fira = await build({actionId: 220020});
  const firaga = await build({actionId: 220030});
  assert.equal(auto.evaluation.skillId, 220020);
  assert.ok(auto.evaluation.equippedSkillIds.includes(1275)); // Magic Attack +30%
  assert.equal(auto.evaluation.fightDamage, fira.evaluation.fightDamage);
  assert.ok(auto.evaluation.fightDamage > 3 * firaga.evaluation.fightDamage);
  const burst = await build({rounds: 1});
  assert.ok(burst.evaluation.damage > auto.evaluation.damage);
});
