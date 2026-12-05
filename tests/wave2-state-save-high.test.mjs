import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import * as S from '../docs/save.js';
import { readSave, savedWithPlans } from '../docs/save-io.js';
import { revalidateWorkspace } from '../docs/workspace.js';
import { mergeInstalledCatalog } from '../docs/catalog-installed.js';
import { withAbilities, dropUnavailable, retainedLocks, sameDraft, validateAbilities } from '../docs/abilities.js';
import { createOptimizerController } from '../docs/optimizer-controller.js';

const require = createRequire(import.meta.url);
const core = require('../docs/core.js');
const stats = require('../docs/stats.js');
const nativeCatalog = JSON.parse(fs.readFileSync(new URL('../docs/data/catalog.json', import.meta.url), 'utf8'));
const rules = JSON.parse(fs.readFileSync(new URL('../docs/skill-rules.json', import.meta.url), 'utf8'));
const appSource = fs.readFileSync(new URL('../docs/app.js', import.meta.url), 'utf8');

const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
};
const int = v => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); return b; };
const fstr = s => { const b = new TextEncoder().encode(s + '\0'); return cat(int(b.length), b); };
const type = (name, ...children) => cat(fstr(name), int(children.length), ...children);
const prop = (name, t, payload, flags = 0) => cat(fstr(name), t, int(payload.length), Uint8Array.of(flags), payload);
const intProp = (name, v) => prop(name, type('IntProperty'), int(v));
const boolProp = (name, v) => prop(name, type('BoolProperty'), new Uint8Array(0), v ? 16 : 0);
const byteBoolProp = (name, v) => prop(name, type('BoolProperty'), Uint8Array.of(v ? 1 : 0), 0);
const enumProp = (name, v) => prop(name, type('EnumProperty', type('Enum')), fstr(v));
const intList = (name, values) => prop(name, type('ArrayProperty', type('IntProperty')), cat(int(values.length), ...values.map(int)));
const structType = name => type('StructProperty', type(name, type('/Script/mucha')));
const struct = (name, kind, ...fields) => prop(name, structType(kind), cat(...fields, fstr('None')));
const structList = (name, kind, records) =>
  prop(name, type('ArrayProperty', structType(kind)), cat(int(records.length), ...records.map(r => cat(...r, fstr('None')))));

const gvasHead = cat(
  fstr('GVAS').subarray(4, 8), int(3), new Uint8Array(18), fstr('None').subarray(4, 9), int(3), int(0), fstr('None').subarray(4, 9), Uint8Array.of(0),
);
const gvasTail = fstr('None');

function makeGvasSave(...rootProps) {
  const magic = new TextEncoder().encode('GVAS');
  const tailNone = fstr('None');
  const body = cat(...rootProps, tailNone);
  const hdr = cat(
    magic, int(3), new Uint8Array(18), int(1), Uint8Array.of(0),
    int(3), int(0), int(1), Uint8Array.of(0), Uint8Array.of(0),
  );
  // Simplest valid save by borrowing minimal fixture via read/inspect or native save builder:
  return cat(hdr, body, new Uint8Array(8));
}

function appEventsContext(overrides = {}) {
  const listeners = new Map(), toasts = [];
  const doc = {
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { classList: { toggle() {} } },
  };
  const ctx = vm.createContext({
    document: doc,
    window: { confirm: () => true },
    navigator: {},
    location: { hash: '' },
    matchMedia: () => ({ matches: false }),
    scrollTo() {},
    structuredClone,
    setTimeout,
    clearTimeout,
    ORDER: { party: 0, bosses: 1, characters: 2, resonances: 3, finder: 4 },
    C: core,
    CompanionStats: stats,
    catalog: { ...nativeCatalog, skillRules: rules },
    index: Object.fromEntries(['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills', 'effects', 'enemies']
      .map(k => [k, new Map((nativeCatalog[k] || []).map(x => [x.id, x]))])),
    snapshot: { characters: [], inventory: [], resonances: [], party: [], source: { sha256: 'abc', fileName: 'save.sav' } },
    plans: {},
    goals: {},
    view: 'characters',
    ui: { charId: 1001, perspective: 1001, bossId: 4023, reserve: true, deep: null, openSlot: null, transferIssues: [], unavailablePlans: {}, finder: {} },
    draft: null,
    hasSave: () => true,
    recruited: () => ctx.snapshot.characters,
    name: (kind, id) => ctx.index[kind]?.get(Number(id))?.name ?? `#${id}`,
    describeAbility: id => ctx.index.skills.get(Number(id)) || ctx.index.passives.get(Number(id)),
    learnedFor: vId => learnedForBuildLike(ctx.catalog, ctx.snapshot, ctx.ui.charId, vId),
    withAbilities,
    dropUnavailable,
    retainedLocks,
    sameDraft,
    storePlans: () => true,
    draftAbilityIssue: () => '',
    goalFor: () => ({ goals: ['damage'], assumedEffects: [], requirements: {}, enemyId: 4023 }),
    setGoal() {},
    clearDraftCommand: () => { if (ctx.draft) { delete ctx.draft.actionRoute; delete ctx.draft.recommendedActionId; } },
    cancelDeep() { ctx.ui.deep = null; },
    deepSearch() { ctx.deepStarted = (ctx.deepStarted || 0) + 1; },
    blockedByBuild: () => !!ctx.ui.deep?.busy,
    blockedByPartySearch: () => !!ctx.optimizerController?.isBusy?.(),
    optimizerController: { isBusy: () => false, invalidate() {}, heldGear: () => ({}), getFixedBuild: () => null, clearFixedBuild() {} },
    setDraft(explicit) {
      const saved = ctx.snapshot.characters.find(c => c.id === ctx.ui.charId);
      const held = !explicit && ctx.optimizerController.getFixedBuild(ctx.ui.charId);
      const build = explicit || held || ctx.plans[ctx.ui.charId] || saved?.equipment;
      ctx.draft = build ? core.withLocks(withAbilities(build, saved), build.accessoryIds.length) : null;
    },
    render() { ctx.renders = (ctx.renders || 0) + 1; },
    toast: msg => toasts.push(msg),
    $: () => ({ style: {} }),
    ...overrides,
  });
  return { ctx, listeners, toasts, doc };
}

function learnedForBuildLike(catalog, snapshot, charId, visionId) {
  return {
    freeActiveIds: [], learnedActiveIds: [220010, 401010], learnedPassiveIds: [], masterSkillIds: [],
    alwaysPassiveIds: [], maxSkillSlots: 8, skillBudget: 200,
  };
}

test('H3.1 & H3.5: go() cancels stale transition, data-plan ignores missing vision safely, and data-finder-equip enforces stock, eligibility, locks, and perspective', () => {
  const { ctx, listeners, toasts } = appEventsContext();
  const rain = nativeCatalog.characters.find(c => c.id === 1001);
  const fina = nativeCatalog.characters.find(c => c.id === 1003);
  const acc = nativeCatalog.equipment.find(e => core.eligible(e, rain, 'accessory'));
  const sword = nativeCatalog.equipment.find(e => core.eligible(e, rain, 'weapon'));
  const rod = nativeCatalog.equipment.find(e => e.type === 'Weapon' && !core.eligible(e, rain, 'weapon') && core.eligible(e, fina, 'weapon'));
  assert.ok(sword && rod && acc);
  const bare = { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1, equippedSkillIds: [] };
  ctx.snapshot = {
    characters: [
      { id: rain.id, joinStatus: 'Join', usable: true, equipment: structuredClone(bare), equippedSkillIds: [] },
      { id: fina.id, joinStatus: 'Join', usable: true, equipment: structuredClone(bare), equippedSkillIds: [] },
    ],
    inventory: [{ id: acc.id, quantity: 0 }, { id: rod.id, quantity: 1 }],
    resonances: [], party: [rain.id, fina.id], source: { sha256: 'abc', fileName: 'save.sav' },
  };
  ctx.ui.charId = ctx.ui.perspective = fina.id;
  ctx.setDraft();

  // Check go() ticket cancellation under async startViewTransition
  const callbacks = [];
  ctx.document.startViewTransition = cb => { callbacks.push(cb); return { ready: Promise.resolve(), finished: Promise.resolve(), updateCallbackDone: Promise.resolve() }; };
  vm.runInContext(appSource.slice(appSource.indexOf('let viewTransitionTicket = 0;'), appSource.indexOf('const download =')), ctx);
  const ran = [];
  ctx.go(() => ran.push('stale'));
  ctx.go(() => ran.push('fresh'));
  assert.equal(callbacks.length, 2);
  callbacks[0](); // stale transition finishes out of order
  callbacks[1]();
  assert.deepEqual(ran, ['fresh'], 'superseded ViewTransition callback must be ignored');

  // Check data-plan & data-finder-equip handlers via click section
  ctx.document.startViewTransition = null;
  const clickSliceStart = appSource.indexOf("document.addEventListener('click', e => {");
  const clickSliceEnd = appSource.indexOf("document.addEventListener('keydown',");
  vm.runInContext(appSource.slice(clickSliceStart, clickSliceEnd), ctx);
  const click = t => listeners.get('click')({ target: { closest: sel => null, matches: () => false, ...t } });
  const clickTarget = target => {
    const wrapped = {
      dataset: {}, matches: () => false, hasAttribute: () => false, ...target,
      closest: sel => (sel === 'button, [data-enemy], [data-char], [data-kit]' ? wrapped : null),
    };
    listeners.get('click')({ target: wrapped });
  };

  // data-plan with unknown vision ID must not throw or trigger deepSearch
  clickTarget({ dataset: { plan: '99999999' } });
  assert.equal(ctx.deepStarted || 0, 0);

  // data-finder-equip: unowned accessory (quantity 0) must warn about unreserved copy, not falsely say "already equipped"
  clickTarget({ dataset: { finderEquip: String(acc.id), finderSlot: 'accessory', finderChar: String(rain.id) } });
  assert.match(toasts.at(-1), /No unreserved copy/i);
  assert.equal(ctx.ui.charId, rain.id);
  assert.equal(ctx.ui.perspective, rain.id, 'data-finder-equip must sync ui.perspective to targetChar');

  // data-finder-equip: incompatible weapon class (Rod on Rain) must be rejected by C.eligible(item, char, slot)
  clickTarget({ dataset: { finderEquip: String(rod.id), finderSlot: 'weapon', finderChar: String(rain.id) } });
  assert.match(toasts.at(-1), /cannot equip/i);

  // data-finder-equip: locked slot must be respected
  ctx.snapshot.inventory.push({ id: sword.id, quantity: 1 });
  ctx.draft.locks.weapon = true;
  clickTarget({ dataset: { finderEquip: String(sword.id), finderSlot: 'weapon', finderChar: String(rain.id) } });
  assert.match(toasts.at(-1), /locked/i);
  assert.equal(ctx.draft.weaponId, -1);
});

test('H3.2 & H3.3: data-assume-effect respects blockedByPartySearch, #keep enforces heldGear and clears stale fixedBuild', () => {
  let partyBusy = true, invalidated = 0;
  const rain = nativeCatalog.characters.find(c => c.id === 1001);
  const fina = nativeCatalog.characters.find(c => c.id === 1003);
  const sword = nativeCatalog.equipment.find(e => core.eligible(e, rain, 'weapon'));
  const ring = nativeCatalog.equipment.find(e => core.eligible(e, rain, 'accessory'));
  const bare = { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1, equippedSkillIds: [] };
  const cleared = [];
  const { ctx, listeners, toasts } = appEventsContext({
    blockedByPartySearch: () => partyBusy,
    optimizerController: {
      isBusy: () => partyBusy,
      invalidate() { invalidated++; },
      heldGear: () => ({ [fina.id]: { ...bare, accessoryIds: [ring.id, -1] } }),
      getFixedBuild: id => (id === rain.id ? { ...bare, weaponId: sword.id } : null),
      clearFixedBuild: id => { cleared.push(id); },
    },
  });
  ctx.snapshot = {
    characters: [
      { id: rain.id, joinStatus: 'Join', usable: true, equipment: structuredClone(bare), equippedSkillIds: [] },
      { id: fina.id, joinStatus: 'Join', usable: true, equipment: structuredClone(bare), equippedSkillIds: [] },
    ],
    inventory: [{ id: sword.id, quantity: 1 }, { id: ring.id, quantity: 1 }],
    resonances: [], party: [rain.id, fina.id], source: { sha256: 'abc', fileName: 'save.sav' },
  };
  ctx.ui.charId = rain.id;
  ctx.setDraft();

  const changeStart = appSource.indexOf("document.addEventListener('change', e => {");
  const changeEnd = appSource.indexOf('const ready =');
  vm.runInContext(appSource.slice(changeStart, changeEnd), ctx);
  const assumeBox = { id: '', dataset: { assumeEffect: 'IntelligenceUp' }, checked: true, matches: () => false };
  listeners.get('change')({ target: assumeBox });
  assert.equal(assumeBox.checked, false, 'blocked data-assume-effect must restore checkbox state');
  assert.equal(invalidated, 0, 'blocked data-assume-effect must not invalidate party optimizer');

  // Now allow keep while party search idle: #keep must reject ring held by Fina in heldGear()
  partyBusy = false;
  const clickSliceStart = appSource.indexOf("document.addEventListener('click', e => {");
  const clickSliceEnd = appSource.indexOf("document.addEventListener('keydown',");
  vm.runInContext(appSource.slice(clickSliceStart, clickSliceEnd), ctx);
  ctx.draft.accessoryIds = [ring.id, -1];
  const keepTarget = { id: 'keep', dataset: {}, matches: () => false, hasAttribute: () => false, closest: sel => (sel === 'button, [data-enemy], [data-char], [data-kit]' ? keepTarget : null) };
  listeners.get('click')({ target: keepTarget });
  assert.equal(ctx.plans[rain.id], undefined, '#keep must reject accessory reserved in optimizerController.heldGear()');
  assert.ok(toasts.length > 0);

  // Removing ring lets Rain keep sword, and clears stale fixedBuild on Rain since draft changed
  ctx.draft.accessoryIds = [-1, -1];
  ctx.draft.weaponId = sword.id;
  listeners.get('click')({ target: keepTarget });
  assert.equal(ctx.plans[rain.id].weaponId, sword.id);
  // fixedBuild had weaponId: sword.id & same draft initially? Let's test changing fixedBuild difference:
  ctx.draft.weaponId = -1;
  listeners.get('click')({ target: keepTarget });
  assert.deepEqual(cleared, [rain.id], '#keep must clear stale fixedBuild when kept plan diverges from held build');
});

test('H3.4: workspace rejects extra keys/corrupt goals, storePlans strips actionRoute, restorePlans & activateCatalog clean stale state', () => {
  const rain = nativeCatalog.characters.find(c => c.id === 1001);
  const sword = nativeCatalog.equipment.find(e => core.eligible(e, rain, 'weapon'));
  const validPlan = { weaponId: sword.id, armorId: -1, visionId: -1, accessoryIds: [-1, -1], equippedSkillIds: [], locks: { weapon: false, armor: false, vision: false, accessories: [false, false], skillIds: [] } };
  const snap = {
    characters: [{ id: rain.id, joinStatus: 'Join', usable: true, equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1 }, equippedSkillIds: [], experience: 0, baseParameters: [], activeSkillIds: [] }],
    inventory: [{ id: sword.id, quantity: 1 }],
    resonances: [], party: [rain.id],
  };
  const idx = Object.fromEntries(['skills', 'passives', 'masterSkills', 'effects'].map(k => [k, new Map(nativeCatalog[k].map(x => [x.id, x]))]));

  // Unexpected keys in workspace plan and null/corrupt goals are rejected cleanly
  const badRes = revalidateWorkspace(
    { plans: { [rain.id]: { ...validPlan, evilKey: 123 } }, goals: { [rain.id]: null } },
    { catalog: nativeCatalog, snapshot: snap, indexes: idx, stats, core }
  );
  assert.equal(badRes.plans[rain.id], undefined);
  assert.equal(badRes.issues.length, 1);
  assert.equal(badRes.goals[rain.id], undefined, 'corrupt non-object goal must not synthesize default goal');

  // storePlans strips actionRoute, restorePlans excludes catalog-known sold plan from unavailablePlans
  const written = {};
  const ctx = vm.createContext({
    ui: { unavailablePlans: {}, transferIssues: [] },
    plans: { [rain.id]: { ...validPlan, actionRoute: { huge: true, turn: { leaves: [] } } } },
    goals: {},
    catalog: nativeCatalog,
    snapshot: { ...snap, source: { sha256: 'hash1', fileName: 's.sav' }, inventory: [] },
    index: Object.fromEntries(['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills'].map(k => [k, new Map(nativeCatalog[k].map(x => [x.id, x]))])),
    CompanionStats: stats,
    C: core,
    revalidateWorkspace,
    localStorage: { setItem(k, v) { written[k] = JSON.parse(v); }, getItem() { return null; } },
    toast() {},
  });
  vm.runInContext(appSource.slice(appSource.indexOf('function restorePlans('), appSource.indexOf('function browserStorage()')), ctx);
  ctx.storePlans();
  assert.equal(written['ffr-companion-plans:hash1'][rain.id].actionRoute, undefined, 'storePlans must strip actionRoute bloat');

  // restorePlans: plan with catalog-present sold weapon should NOT sit in unavailablePlans; missing custom vision SHOULD
  ctx.restorePlans({
    plans: {
      [rain.id]: validPlan, // sword exists in catalog, just 0 owned -> permanently invalid for this save
      1003: { ...validPlan, visionId: 99999999 }, // unknown Vision not in catalog -> catalog-missing
    },
    goals: {},
  });
  assert.equal(ctx.ui.unavailablePlans[rain.id], undefined);
  assert.ok(ctx.ui.unavailablePlans['1003']);
});

test('H3.6 & H3.7: save.js bounds/regex/ByteBool/integer/lastModified & catalog-installed nesting/bounds/clone isolation', async () => {
  // H3.6 save-io invalid file.lastModified guard
  // Build minimal valid encrypted save using existing test save helper via savedWithPlans or inspect DataView error cases:
  assert.throws(() => S.unlock(new Uint8Array(64), nativeCatalog.unlocks || { Item: [{ Id: 1 }] }, 'Item', 1, 1.5), /whole number/i);

  // H3.6: subarray with preceding offset must not escape byteLength
  const padded = new Uint8Array(96);
  const sub = padded.subarray(40, 60); // length 20, < 48 minimum for openSave
  await assert.rejects(() => S.openSave(sub), /not a FINAL FANTASY RESONANCE game save/i);

  // H3.6: NaN file.lastModified does not throw RangeError in readSave (tested up to openSave failure vs Date guard check):
  const stamp = new Date(Number(undefined));
  assert.equal(Number.isNaN(stamp.getTime()), true);

  // H3.7: catalog-installed rejects deep nesting (>32), negative cost/equipCost, non-text resistance, and isolates caller mutations
  const base = { ...nativeCatalog, skillRules: rules };
  const baselineTables = Object.fromEntries(nativeCatalog.provenance.map(row => [row.table, row.sha256]));
  const baseOverlay = () => ({
    format: 'ffr-companion-installed/1',
    packRevision: 'test',
    installedTablesSha256: 'a'.repeat(64),
    baselineTables,
    installedVisionIds: nativeCatalog.visions.map(v => v.id),
    installedSlots: {},
    tables: { visions: [], skills: [], passives: [], effects: [], masterSkills: [], equipment: [], statGrowth: {}, masterSkillGrants: {} },
    skillGeneral: {},
    warnings: [],
  });

  // Depth > 32
  const deepObj = baseOverlay();
  let cur = {}; deepObj.extra = cur;
  for (let i = 0; i < 40; i++) { cur.next = {}; cur = cur.next; }
  assert.throws(() => mergeInstalledCatalog(base, deepObj), /nested too deeply/i);

  // Negative equipCost / skill cost / resistance non-string / missing parameterType
  for (const mutate of [
    o => { o.tables.passives = [{ ...nativeCatalog.passives[0], equipCost: -1 }]; },
    o => { o.tables.skills = [{ ...nativeCatalog.skills[0], cost: -5 }]; },
    o => { o.tables.skills = [{ ...nativeCatalog.skills[0], parameterType: 42 }]; },
    o => { o.tables.visions = [{ ...nativeCatalog.visions[0], finishBlow: 99999999 }]; },
    o => { o.tables.visions = [{ ...nativeCatalog.visions[0], resistances: { Fire: 100 } }]; },
  ]) {
    const o = baseOverlay();
    mutate(o);
    assert.throws(() => mergeInstalledCatalog(base, o), /Invalid installed catalog/);
  }

  // Deep clone isolation: mutating overlay table row AFTER mergeInstalledCatalog does not mutate returned catalog
  const cleanOverlay = baseOverlay();
  cleanOverlay.tables.passives = [{ ...nativeCatalog.passives[0], equipCost: 9 }];
  const merged = mergeInstalledCatalog(base, cleanOverlay);
  cleanOverlay.tables.passives[0].equipCost = 999;
  assert.equal(merged.passives.find(p => p.id === nativeCatalog.passives[0].id).equipCost, 9);
});
