import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {retainedLocks, sameDraft} from '../docs/abilities.js';

const source = fs.readFileSync(new URL('../docs/app.js', import.meta.url), 'utf8');
const section = (from, until) => source.slice(source.indexOf(from), source.indexOf(until));

test('only the most recently selected file can replace the workspace or report a read failure', async () => {
  const reads = {}, imported = [], errors = [];
  const ctx = vm.createContext({
    ui:{}, ready: Promise.resolve(), $: () => ({}), error: message => { if (message) errors.push(message); },
    loadError: error => [error.message], loadSnapshot: (_, file) => imported.push(file),
    readSave: file => new Promise((resolve, reject) => { reads[file] = {resolve, reject}; })
  });
  vm.runInContext(section('async function loadSave(', '// Shared with the read-only'), ctx);
  for (const failFirst of [false, true]) {
    const first = ctx.loadSave('first'), last = ctx.loadSave('last');
    await new Promise(resolve => setImmediate(resolve));
    reads.last.resolve({}); await last;
    if (failFirst) reads.first.reject(new Error('stale failure')); else reads.first.resolve({});
    await first;
  }
  assert.deepEqual(imported, ['last', 'last']); assert.deepEqual(errors, []);
});

test('a failed plan write remains available for retry and reports session-only storage', () => {
  const messages = [], written = [];
  const ctx = vm.createContext({
    ui:{unavailablePlans:{}}, plans:{3:{weaponId:7}}, snapshot:{source:{sha256:'save'}},
    toast: s => messages.push(s), localStorage:{setItem() { throw new Error('quota'); }}
  });
  vm.runInContext(section('function storePlans()', 'function browserStorage()'), ctx);
  assert.equal(ctx.storePlans(), false); assert.equal(ctx.ui.plansSessionOnly, true);
  assert.match(messages.at(-1), /this session/i);
  ctx.localStorage.setItem = (key, value) => written.push([key, JSON.parse(value)]);
  assert.equal(ctx.storePlans(), true); assert.equal(ctx.ui.plansSessionOnly, false);
  assert.deepEqual(written, [['ffr-companion-plans:save', {3:{weaponId:7}}]]);
});

test('party staging protects bench plans and retains matching pins when the player accepts', () => {
  const gear = id => ({accessoryIds: [id, -1], weaponId:-1, armorId:-1, visionId:-1, equippedSkillIds:[]});
  const original = {1:{...gear(12), locks:{accessories:[true,false]}}, 3:gear(14), 5:gear(15)};
  let accepted = false, committed = 0, selected, review;
  const ctx = vm.createContext({
    ui:{}, plans: structuredClone(original), snapshot:{characters:[1,3,5].map(id=>({id}))},
    C:{validPlan: (_, __, id) => id==='3' ? 'The party uses its only copy.' : ''},
    name: (_, id) => 'Member '+id, catalog:{}, sameDraft, retainedLocks, effectPlans(){},
    partyPlans: () => ({1:gear(12), 2:gear(14)}), window:{confirm: msg => {review=msg;return accepted;}},
    cancelDeep(){}, setDraft: build => {selected=build;}, scrollTo(){}, toast(){},
    storePlans: () => {committed++;return true;}, shareParty(){}, view:'party',
    createOptimizerController: options => options
  });
  vm.runInContext(section('const optimizerController = createOptimizerController(', '// Copies a picture')+'\nthis.stage = optimizerController.stageParty;', ctx);
  const members = [{characterId:1}, {characterId:2}];
  ctx.stage(members);
  assert.match(review, /Member 3.*only copy/); assert.deepEqual(ctx.plans, original); assert.equal(committed,0);
  accepted=true; ctx.stage(members);
  assert.equal(committed,1); assert.equal(ctx.plans[1].locks.accessories[0],true);
  assert.deepEqual(ctx.plans[5],original[5]); assert.equal(ctx.plans[3],undefined);
  assert.equal(selected,ctx.plans[1]);
});

test('committing Minimum HP while typing survives the browser blur event without replacing the clicked button', () => {
  const handlers = {}, goal = {requirements:{minHp:0}}, input = {id:'deep-min-hp',value:'30',dataset:{}};
  const replacement = {value:'',dataset:{}};
  let renders = 0;
  const ctx = vm.createContext({
    ui:{charId:1}, document:{addEventListener:(event,listener)=>{handlers[event]=listener;},getElementById:()=>replacement},
    setGoal: (_, updated) => Object.assign(goal,updated), goalFor:()=>goal, cancelDeep(){},
    render() {
      renders++;
      assert.equal(renders,1,'a blur during DOM replacement must not re-enter rendering');
      handlers.change({target:input});
    }
  });
  vm.runInContext(section("document.addEventListener('input', e =>", 'const ready ='),ctx);
  handlers.input({target:input});
  handlers.change({target:{id:input.id,...replacement}});
  assert.equal(renders,1); assert.equal(Number(goal.requirements.minHp),30);
});
