import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import core from '../docs/core.js';
import {encounterVariantLabels, nativeVariantTokens} from '../docs/encounter-labels.js';

const catalog = JSON.parse(fs.readFileSync(new URL('../docs/data/catalog.json', import.meta.url), 'utf8'));

test('native unit names give forms, element modes, event versions and numbered variants', () => {
  assert.deepEqual(nativeVariantTokens('サダルスウド第一形態２（風）'), ['form 1', 'Wind mode', 'variant 2']);
  assert.deepEqual(nativeVariantTokens('セフィロス（第二）火HEAT'), ['form 2', 'Fire mode', 'heat']);
  assert.deepEqual(nativeVariantTokens('劫火のヴェリアス（イベント用１'), ['event 1']);
  assert.deepEqual(nativeVariantTokens('混沌の闇第２本体モード2'), ['form 2', 'mode 2']);
  // Element characters inside a name are not element modes.
  assert.deepEqual(nativeVariantTokens('劫火のヴェリアス'), []);
});

test('every boss sharing a name and level gets its own readable label without a unit id', () => {
  const labels = encounterVariantLabels(catalog.enemies), groups = new Map();
  for (const enemy of catalog.enemies.filter(e => labels.has(e.id))) {
    const key = enemy.name + '|' + enemy.level;
    groups.set(key, [...(groups.get(key) || []), enemy]);
  }
  for (const group of groups.values()) {
    const texts = group.map(enemy => labels.get(enemy.id));
    assert.equal(new Set(texts).size, texts.length, `${group[0].name} Lv ${group[0].level}: ${texts.join(' | ')}`);
    for (const enemy of group.filter(e => e.isBoss)) assert.doesNotMatch(labels.get(enemy.id), /#\d/, enemy.name);
  }
  assert.equal(labels.get(632), 'Form 1 · variant 2');
  assert.equal(labels.get(461), 'Form 1');
  assert.equal(labels.get(592), 'Weak to Wind/Water');
  assert.equal(labels.has(1), false, 'unique entries need no label');
});

test('a character without a chosen fight follows the Team Builder encounter', () => {
  const app = fs.readFileSync(new URL('../docs/app.js', import.meta.url), 'utf8');
  const ctx = vm.createContext({C: core, catalog: {enemies: [{id: 5}, {id: 6}]}, snapshot: {source: {sha256: 'x'}},
    ui: {enemyId: 5}, localStorage: {setItem() {}}, optimizerController: {against: () => ctx.against}, against: 'enemy'});
  vm.runInContext(app.slice(app.indexOf('let goals = {};'), app.indexOf('function effectPlans()')) +
    'Object.assign(this, {goalFor, setGoal: (id, patch) => { goals[id] = {...goalFor(id), ...patch}; }, goals});', ctx);
  assert.equal(ctx.goalFor(1).enemyId, 5);
  ctx.ui.enemyId = 6; assert.equal(ctx.goalFor(1).enemyId, 6);
  ctx.against = 'general'; assert.equal(ctx.goalFor(1).enemyId, 'general');
  ctx.against = 'enemy'; ctx.goals[2] = {enemyId: 5}; assert.equal(ctx.goalFor(2).enemyId, 5);
});
