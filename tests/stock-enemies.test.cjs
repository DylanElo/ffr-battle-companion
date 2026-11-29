const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const stock = require('../docs/data/catalog.json');
const faces = require('../docs/data/faces.json');
const byId = new Map(stock.enemies.map(enemy => [enemy.id, enemy]));

test('stock includes the exact native hostile unit IDs, categories and boss flags', () => {
  // Build 24250053, DT_UnitParameter: 367 Enemy rows and 229 Boss rows, including alternate forms.
  const rows = stock.enemies.map(enemy => [enemy.id, enemy.category, Number(enemy.isBoss)].join('/'));
  assert.equal(byId.size, 596);
  assert.equal(rows.length, 596);
  assert.equal(stock.enemies.filter(enemy => enemy.isBoss).length, 234);
  assert.equal(createHash('sha256').update(rows.join('\n')).digest('hex'),
    'e619dba834acc276baf998c9145b3b39215233696c24e6d6199cfbac2838050e');
});

test('distinct phases, adds and high-level Colosseum opponents retain native data', () => {
  const leviathan = byId.get(459), arm = byId.get(463);
  assert.deepEqual([leviathan.name, leviathan.resistances.Thunder, leviathan.isBoss], ['Leviathan', 'Weakness', true]);
  assert.ok(leviathan.traitDescriptions.some(line => line.includes('Orbs of Light')));
  assert.deepEqual([arm.name, arm.category, arm.isBoss], ['Right Arm', 'Boss', false]);
  assert.ok(arm.traitDescriptions.some(line => line.includes('magic defense')));
  const elnath = stock.enemies.filter(enemy => enemy.name === 'Elnath');
  assert.deepEqual(elnath.map(enemy => [enemy.id, enemy.level]), [
    [461, 50], [462, 50], [465, 50], [801, 75], [802, 75], [805, 75],
  ]);
  assert.notDeepEqual(byId.get(2505).traitDescriptions, byId.get(2518).traitDescriptions);
  assert.deepEqual([4019, 4020, 4021, 4022, 4023].map(id => byId.get(id).name),
    ['Malboro Queen', 'Holy Dragon', 'Beast of Ruin', 'Shinryu', 'Omega']);
});

test('native AI references and shipped enemy portraits resolve without guessed moves or images', () => {
  const skills = new Set(stock.skills.map(skill => skill.id));
  for (const enemy of stock.enemies) {
    assert.equal(enemy.ai.id, enemy.aiId, enemy.name);
    assert.equal(enemy.ai.pools.length, 2, enemy.name);
    assert.deepEqual(enemy.missingSkillIds, enemy.skillIds.filter(id => !skills.has(id)), enemy.name);
    assert.ok(enemy.traitDescriptions.every(line => line.trim() && !/[{}<>]/.test(line)), enemy.name);
    for (const pool of enemy.ai.pools) {
      for (const [id, weight] of pool) {
        if (id > 0) assert.ok(enemy.skillIds.includes(id), `${enemy.id}/${id}`);
        assert.ok(Number.isFinite(weight), enemy.name);
      }
    }
  }
  assert.equal(faces[431], 'mons0431');
  for (const [id, portrait] of Object.entries(faces)) {
    assert.ok(byId.has(Number(id)));
    assert.ok(fs.existsSync(path.join(__dirname, '../docs/img', portrait + '.webp')), portrait);
  }
});
