import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {description, h} from '../docs/build-details.js';

const app = fs.readFileSync(new URL('../docs/app.js', import.meta.url), 'utf8');
const slice = (from, until) => app.slice(app.indexOf(from), app.indexOf(until));

test('unfinished game text reads as no description', () => {
  assert.equal(description({desc: '[TEMP] Stab desc.'}), '');
  assert.equal(description({desc: '  [temp] strike (hammer) desc.'}), '');
  assert.equal(description({desc: 'Deal Fire damage.'}), 'Deal Fire damage.');
});

test('a wrong file says which file to pick; an unreadable save keeps its own message', () => {
  const ctx = vm.createContext({SAVE_DIR: '%LOCALAPPDATA%\\FFRS\\Steam'});
  vm.runInContext(slice('const PLAYER_ERRORS', 'async function loadSave(') + 'this.loadError = loadError; this.WRONG_FILE = WRONG_FILE;', ctx);
  const [message] = ctx.loadError(new Error('This is not a FINAL FANTASY RESONANCE game save.'));
  assert.match(message, /Pick a GameSaveData file from the numbered folder inside %LOCALAPPDATA%\\FFRS\\Steam\./);
  assert.ok(ctx.WRONG_FILE.test('That’s a settings file, not a game save. Pick a GameSaveData file.'));
  assert.equal(ctx.loadError(new Error('The save failed its integrity check.'))[0], 'The save failed its integrity check.');
  assert.equal(ctx.loadError(new Error('boom')).length, 2);
});

test('pages get their own address and title; Back and links reopen the page and its selection', () => {
  const calls = [], listeners = {};
  const ctx = vm.createContext({
    VIEWS: [['party', 'Builder'], ['bosses', 'Bosses'], ['resonances', 'Resonances'], ['finder', 'Finder']],
    view: 'party', ui: {bossId: 0, kitId: 0, charId: 1001}, hasSave: () => true,
    index: {enemies: new Map([[631, {}]]), visions: new Map([[13027, {}]]), characters: new Map([[1001, {}]])},
    name: (kind, id) => ({1001: 'Rain', 13027: 'Victoria'})[id], fightName: () => 'Sadalsuud · Form 1 · variant 1',
    document: {title: ''}, location: {hash: ''},
    history: {pushState: (_, __, url) => { calls.push(['push', url]); ctx.location.hash = url; }, replaceState: (_, __, url) => { calls.push(['replace', url]); ctx.location.hash = url; }},
    addEventListener: (type, fn) => { listeners[type] = fn; },
    inspectBoss: id => { ctx.ui.bossId = id; ctx.view = 'bosses'; }, showResonance: id => { ctx.ui.kitId = id; ctx.view = 'resonances'; },
  });
  vm.runInContext(slice('const PAGE_NAMES', 'function render()') + 'Object.assign(this, {syncAddress, openAddress, get view() { return view; }});', ctx);
  ctx.syncAddress();
  assert.deepEqual(calls.at(-1), ['replace', '#builder']);
  assert.equal(ctx.document.title, 'Builder · Resonance Battle Companion');
  for (const hash of ['#party', '#builder']) {
    assert.ok(ctx.openAddress(hash)); assert.equal(vm.runInContext('view', ctx), 'party');
  }
  assert.ok(ctx.openAddress('#characters')); ctx.syncAddress();
  assert.deepEqual(calls.at(-1), ['push', '#characters']);
  assert.equal(ctx.document.title, 'Rain · Character loadout · Resonance Battle Companion');
  vm.runInContext("view = 'bosses'; ui.bossId = 631", ctx); ctx.syncAddress();
  assert.deepEqual(calls.at(-1), ['push', '#bosses/631']); assert.match(ctx.document.title, /^Sadalsuud · Form 1 · variant 1 · Bosses/);
  vm.runInContext("ui.bossId = 632", ctx); ctx.syncAddress();
  assert.deepEqual(calls.at(-1), ['replace', '#bosses/632'], 'a new selection on the same page is not a history entry');
  assert.equal(ctx.openAddress('#resonances/13027'), true); assert.equal(ctx.ui.kitId, 13027);
  assert.equal(ctx.openAddress('#finder'), true); assert.equal(vm.runInContext('view', ctx), 'finder');
  assert.equal(ctx.openAddress('#nowhere'), false);
  assert.ok(listeners.popstate && listeners.beforeunload);
});

test('a search in progress or session-only plans warn before the page is left', () => {
  const listeners = {};
  const ctx = vm.createContext({VIEWS: [], ui: {}, optimizerController: {isBusy: () => false}, addEventListener: (type, fn) => { listeners[type] = fn; }});
  vm.runInContext(slice('const PAGE_NAMES', 'function render()'), ctx);
  const leave = () => { const e = {prevented: false, preventDefault() { this.prevented = true; }}; listeners.beforeunload(e); return e.prevented; };
  assert.equal(leave(), false);
  ctx.ui.deep = {busy: true}; assert.equal(leave(), true); ctx.ui.deep = null;
  ctx.ui.plansSessionOnly = true; assert.equal(leave(), true); ctx.ui.plansSessionOnly = false;
  ctx.optimizerController.isBusy = () => true; assert.equal(leave(), true);
});

test('equipping reserve gear only asks the player to field the selected active lineup', async () => {
  const writes = [], body = {}, dialog = {open:true};
  const ctx = vm.createContext({
    equipRun:0, saveFile:{name:'GameSaveData0.sav', arrayBuffer:async () => new ArrayBuffer(8)},
    snapshot:{party:[1,2,-1,-1]}, catalog:{}, C:{}, h, SAVE_DIR:'Steam', error(){},
    name:(_,id)=>({1:'Sakura',2:'Nichol',3:'Fina'})[id],
    $:selector=>selector === '#about-body' ? body : dialog,
    savedWithPlans:async (bytes, data, plans)=>{writes.push(Object.keys(plans)); return {bytes,removed:[]};},
  });
  vm.runInContext(slice('async function applyPlans(', 'function exportPlans()'), ctx);
  const gear = {1:{},2:{},3:{}};
  await ctx.applyPlans(gear, [2,1]);
  assert.deepEqual(writes[0], ['1','2','3']);
  assert.match(body.innerHTML, /set your active party in this order: <b>Nichol → Sakura<\/b>/);
  assert.doesNotMatch(body.innerHTML, /Fina/);
  await ctx.applyPlans(gear, [1,2]);
  assert.doesNotMatch(body.innerHTML, /set your active party/);
  await ctx.applyPlans(gear);
  assert.doesNotMatch(body.innerHTML, /set your active party/);
});

test('the step guide ticks off each step and offers Equip as the main action only when it is next', () => {
  const ctx = vm.createContext({h, ui: {}, saveFile: {name: 'GameSaveData_0.sav'}});
  vm.runInContext(slice('function journeyGuide(', '// The one build tool') + 'this.journeyGuide = journeyGuide;', ctx);
  const fresh = ctx.journeyGuide({step: 'build', planCount: 0, built: false});
  assert.match(fresh, /<li class="done"><span class="journey-mark" aria-hidden="true">✓<\/span>Load your save/);
  assert.match(fresh, /<li class="current" aria-current="step"><span class="journey-mark" aria-hidden="true">2<\/span>Build or edit a loadout/);
  assert.doesNotMatch(fresh, /data-apply-plans/);
  const keeping = ctx.journeyGuide({step: 'keep', planCount: 1, built: true});
  assert.match(keeping, /Keep as plan · 1 kept/); assert.match(keeping, /<button type="button" data-apply-plans>/, 'Equip is offered but is not the main action');
  const equipping = ctx.journeyGuide({step: 'equip', planCount: 2, built: true});
  assert.match(equipping, /<button type="button" class="primary" data-apply-plans>Equip plans in my save/);
  ctx.ui.saveDownloaded = true;
  assert.match(ctx.journeyGuide({step: 'equip', planCount: 2, built: true}), /Replace the old file in your save folder/);
  ctx.saveFile = null;
  assert.doesNotMatch(ctx.journeyGuide({step: 'equip', planCount: 2, built: true}), /data-apply-plans/);
});

test('the Finder offers only recruited characters, folds its filters on phones and pages by the screen size', async () => {
  const {renderFinder, defaultFinderState} = await import('../docs/catalog-finder.js');
  const {createRequire} = await import('node:module');
  const require = createRequire(import.meta.url);
  const catalog = require('../docs/data/catalog.json'), core = require('../docs/core.js'), stats = require('../docs/stats.js');
  const person = id => ({id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: Array(20).fill(0), equippedSkillIds: Array(8).fill(-1), activeSkillIds: [],
    equipment: {weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1}});
  const snapshot = {characters: [person(1001), person(1003), {...person(1005), joinStatus: 'Leave'}], inventory: [], resonances: [], party: [1001]};
  const html = options => renderFinder({catalog, snapshot, state: defaultFinderState(), available: new Map(), plans: {}, reserve: true, core, stats, ...options});
  const desktop = html({});
  const chips = [...desktop.matchAll(/data-finder-char-pick="(\d+)"/g)].map(m => Number(m[1]));
  assert.deepEqual(chips, [0, 1001, 1003], 'Anyone plus the two recruited characters');
  assert.doesNotMatch(desktop, /finder-fold/);
  assert.equal([...desktop.matchAll(/<article class="finder-card/g)].length, 60);
  const phone = html({pageSize: 20, foldFilters: true});
  assert.match(phone, /<details class="finder-fold" data-keep="finder-fold"><summary>Filters <span class="dim small">· anyone<\/span><\/summary>/);
  assert.equal([...phone.matchAll(/<article class="finder-card/g)].length, 20);
  assert.match(phone, /data-finder-more>Show more/);
  const noSave = renderFinder({catalog, snapshot: null, state: defaultFinderState(), available: new Map(), core, stats});
  assert.equal([...noSave.matchAll(/data-finder-char-pick="\d+"/g)].length, catalog.characters.length + 1, 'without a save every character is offered');
});
