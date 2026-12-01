import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import core from '../docs/core.js';
import {withAbilities,sameDraft} from '../docs/abilities.js';
import {readWorkspace, workspaceChoices, rememberWorkspace, revalidateWorkspace} from '../docs/workspace.js';

const source = fs.readFileSync(new URL('../docs/app.js', import.meta.url), 'utf8');
function fixture() {
  const plan = weaponId => ({weaponId, armorId: -1, visionId: -1, accessoryIds: [], equippedSkillIds: []});
  const data = new Map([['ffr-companion-plans:previous', JSON.stringify({2: plan(20)})]]);
  const localStorage = {get length() {return data.size;}, key: i => [...data.keys()][i], getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value)};
  const snapshot = {schemaVersion: 1, source: {sha256: 'current', fileName: 'Current.sav'}, party: [1, 2], characters: [1, 2].map(id => ({id, joinStatus: 'Join', usable: true, equipment: plan(id * 10)})), inventory: [{id: 10, quantity: 1}, {id: 20, quantity: 1}], resonances: []};
  const plans = {1: plan(10)};
  const catalog = {characters: [1, 2].map(id => ({id, weaponType: 'Sword'})), equipment: [10, 20].map(id => ({id, name: `Sword ${id}`, type: 'Weapon', detailType: 'Sword'})), enemies: []};
  const context = vm.createContext({structuredClone, localStorage, readWorkspace, workspaceChoices, rememberWorkspace, revalidateWorkspace, view: 'party',
    C: core, withAbilities, sameDraft, error(){}, catalog, snapshot, plans, goals: {}, index: {skills: new Map(), passives: new Map(), masterSkills: new Map()},
    CompanionStats: {learned: () => ({learnedActiveIds: [], maxSkillSlots: 3}), characterStats: () => ({skillBudget: 10})},
    ui: {charId: 1, transferHash: 'previous', reserve: true, deep: {marker: 'old'}},
    draft: core.withLocks(withAbilities(plan(10)), 0),
    toast: message => context.message = message, render() {}, cancelDeep() {}, optimizerController: {cancel() {}},
    recruited: () => context.snapshot.characters.filter(core.joined), suggestedBoss: () => null,
    goalsKey: () => 'ffr-companion-goals:current',
    storePlans: () => {localStorage.setItem('ffr-companion-plans:current', JSON.stringify(context.plans)); return true;},
    setDraft: () => context.draft = core.withLocks(withAbilities(context.plans[1] || context.snapshot.characters[0].equipment), 0),
  });
  vm.runInContext(source.slice(source.indexOf('function browserStorage()'), source.indexOf('function workspacePanel()')), context);
  vm.runInContext(source.slice(source.indexOf('export function loadSnapshot('), source.indexOf('function storePlans()')).replace('export ', ''), context);
  return {context, data};
}

test('workspace copy preserves existing plans, goals and an unsaved active draft', () => {
  const {context, data} = fixture();
  context.goals[1] = {goals: ['stagger']};
  context.draft.weaponId = 20; context.draft.locks.weapon = true;
  const edited = JSON.stringify(context.draft), oldSource = data.get('ffr-companion-plans:previous');
  vm.runInContext('transferWorkspace()', context);
  assert.equal(context.plans[1].weaponId, 10); assert.equal(context.plans[2].weaponId, 20);
  assert.deepEqual(context.goals[1].goals, ['stagger']);
  assert.equal(JSON.stringify(context.draft), edited);
  assert.equal(data.get('ffr-companion-plans:previous'), oldSource);
  assert.equal(context.ui.deep, null);
});

for (const bad of [{}, {weaponId: 10, armorId: -1, visionId: -1, accessoryIds: [], equippedSkillIds: 'bad'}]) {
  test('same-save restore rejects malformed plans without crashing or overwriting source storage', () => {
    const {context, data} = fixture(), stored = JSON.stringify({1: bad});
    data.set('ffr-companion-plans:current', stored);
    vm.runInContext('loadSnapshot(snapshot)', context);
    assert.equal(Object.keys(context.plans).length, 0);
    assert.equal(context.ui.transferIssues.length, 1);
    assert.match(context.ui.transferIssues[0].reason, /invalid equipment or abilities/);
    assert.equal(context.draft.weaponId, 10);
    assert.equal(data.get('ffr-companion-plans:current'), stored);
  });
}

test('same-save restore keeps a legal borrowed-gear plan and leaves reservation conflicts to the editor', () => {
  const {context, data} = fixture();
  const plan = {...context.plans[1], weaponId: 20};
  data.set('ffr-companion-plans:current', JSON.stringify({1: plan}));
  assert.equal(context.ui.reserve, true);
  vm.runInContext('loadSnapshot(snapshot)', context);
  assert.equal(context.plans[1].weaponId, 20);
  assert.equal(context.draft.weaponId, 20);
  assert.equal(context.ui.transferIssues.length, 0);
  assert.match(core.validPlan(context.catalog, context.snapshot, 1, context.plans[1], context.plans, true), /No unreserved copy/);
  assert.equal(core.validPlan(context.catalog, context.snapshot, 1, context.plans[1], context.plans, false), '');
});

test('copy conflicting with a current plan leaves the complete workspace unchanged', () => {
  const {context, data} = fixture();
  const incoming = JSON.parse(data.get('ffr-companion-plans:previous')); incoming[2].weaponId = 10;
  data.set('ffr-companion-plans:previous', JSON.stringify(incoming));
  const before = JSON.stringify({plans: context.plans, goals: context.goals, draft: context.draft});
  vm.runInContext('transferWorkspace()', context);
  assert.equal(JSON.stringify({plans: context.plans, goals: context.goals, draft: context.draft}), before);
  assert.equal(data.has('ffr-companion-plans:current'), false);
  assert.ok(context.ui.transferIssues.length);
  assert.match(context.message, /unchanged/);
  assert.equal(context.ui.deep.marker, 'old');
});

test('storage failure after copy is reported without claiming persistence or losing the original', () => {
  const {context, data} = fixture(), original = data.get('ffr-companion-plans:previous');
  context.storePlans = () => false;
  vm.runInContext('transferWorkspace()', context);
  assert.equal(context.plans[2].weaponId, 20);
  assert.match(context.message, /session.*storage failed/i);
  assert.equal(data.get('ffr-companion-plans:previous'), original);
});

test('copy retains protected plans and accepts a compatible incoming plan beside a conflicting one',()=>{
  const {context,data}=fixture();
  const original=context.plans[1], third={...original,weaponId:-1};
  context.snapshot.characters.push({...context.snapshot.characters[1],id:3,equipment:third});
  context.catalog.characters.push({id:3,weaponType:'Sword'});
  data.set('ffr-companion-plans:previous',JSON.stringify({2:{...original},3:third}));
  vm.runInContext('transferWorkspace()',context);
  assert.equal(context.plans[1],original);assert.equal(context.plans[2],undefined);
  assert.equal(context.plans[3].weaponId,-1);assert.equal(context.ui.transferIssues[0].characterId,2);
});

test('imported plans fill characters without a plan, keep existing plans and skip characters missing from this save', async () => {
  const {context, data} = fixture();
  const plan = weaponId => ({weaponId, armorId: -1, visionId: -1, accessoryIds: [], equippedSkillIds: []});
  context.name = (_, id) => ({1: 'Rain', 2: 'Lasswell'})[id] ?? 'Unknown';
  const exported = {plans: [{characterId: 1, character: 'Rain', ids: plan(20)}, {character: 'Lasswell', ids: plan(20)}, {characterId: 9, character: 'Nobody', ids: plan(10)}]};
  await context.importPlans({name: 'ffr-gear-plans.json', text: async () => JSON.stringify(exported)});
  assert.equal(context.plans[1].weaponId, 10);
  assert.equal(context.plans[2].weaponId, 20);
  assert.equal(JSON.parse(data.get('ffr-companion-plans:current'))[2].weaponId, 20);
  assert.match(context.message, /Imported plans from ffr-gear-plans\.json\. 1 plan was for characters not in this save\./);
});

test('a plans file with nothing usable leaves the workspace unchanged', async () => {
  const {context} = fixture();
  context.name = () => 'Unknown';
  const before = JSON.stringify(context.plans);
  await context.importPlans({name: 'notes.json', text: async () => '{"plans": "none"}'});
  assert.match(context.message, /no exported plans/);
  await context.importPlans({name: 'broken.json', text: async () => '{'});
  assert.match(context.message, /exported from this site/);
  assert.equal(JSON.stringify(context.plans), before);
});

test('a save never opened here starts from the plans of the save used last, with undo', () => {
  const {context, data} = fixture();
  const plan = weaponId => ({weaponId, armorId: -1, visionId: -1, accessoryIds: [], equippedSkillIds: []});
  data.set('ffr-companion-workspaces', JSON.stringify({previous: {fileName: 'GameSaveData_0.sav', updatedAt: '2026-11-29T20:00:00.000Z'}}));
  data.set('ffr-companion-goals:previous', JSON.stringify({1: {goals: ['stagger']}}));
  context.plans = {}; context.goals = {};
  Object.assign(context, {cancelDeep() {}, ui: {...context.ui, charId: 1}, setDraft() {}});
  vm.runInContext('loadSnapshot(snapshot)', context);
  assert.equal(context.plans[2].weaponId, 20);
  assert.deepEqual([...context.goals[1].goals], ['stagger']);
  assert.equal(context.ui.carried.fileName, 'GameSaveData_0.sav');
  assert.equal(context.ui.carried.plans, 1);
  assert.equal(context.ui.transferOpen, false);
  assert.match(context.message, /Carried plans from GameSaveData_0\.sav/);
  assert.equal(JSON.parse(data.get('ffr-companion-plans:current'))[2].weaponId, 20);
  vm.runInContext('undoCarry()', context);
  assert.equal(Object.keys(context.plans).length, 0); assert.equal(Object.keys(context.goals).length, 0);
  assert.equal(context.ui.transferOpen, true);
  assert.equal(JSON.parse(data.get('ffr-companion-plans:previous'))[2].weaponId, 20, 'the earlier save keeps its plans');
});

test('a save with its own stored plans is never overwritten by a carry', () => {
  const {context, data} = fixture();
  data.set('ffr-companion-plans:current', JSON.stringify({1: {weaponId: 10, armorId: -1, visionId: -1, accessoryIds: [], equippedSkillIds: []}}));
  vm.runInContext('loadSnapshot(snapshot)', context);
  assert.equal(context.ui.carried, null);
  assert.equal(context.plans[2], undefined);
});
