import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import * as S from '../docs/save.js';
import { readSave, savedWithPlans } from '../docs/save-io.js';
import { learnedForBuild, withAbilities } from '../docs/abilities.js';
import { characterBattleSetup } from '../docs/battle-setup-ui.js';
import { readInstalledCatalog, writeInstalledCatalog } from '../docs/catalog-storage.js';
import { createOptimizerController } from '../docs/optimizer-controller.js';

const require = createRequire(import.meta.url);
const core = require('../docs/core.js');
const stats = require('../docs/stats.js');
const Passives = require('../docs/passives.js');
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
const enumProp = (name, v) => prop(name, type('EnumProperty', type('Enum')), fstr(v));
const intList = (name, values) => prop(name, type('ArrayProperty', type('IntProperty')), cat(int(values.length), ...values.map(int)));
const structType = name => type('StructProperty', type(name, type('/Script/mucha')));
const struct = (name, kind, ...fields) => prop(name, structType(kind), cat(...fields, fstr('None')));
const structList = (name, kind, records) =>
  prop(name, type('ArrayProperty', structType(kind)), cat(int(records.length), ...records.map(r => cat(...r, fstr('None')))));
const intMap = (name, pairs) => prop(name, type('MapProperty', type('IntProperty'), type('IntProperty')),
  cat(int(0), int(pairs.length), ...pairs.flatMap(([k, v]) => [int(k), int(v)])));

test('C3.1: View gear and abilities focuses loadout without triggering popstate kick to party', () => {
  const html = characterBattleSetup({
    character: { id: 1001, name: 'Rain' },
    choices: [],
    opening: [],
    selected: [],
    busy: false,
    loadout: { vision: 'Empty', weapon: 'Sword', abilityCount: 0, action: 'Attack' },
    heldLabel: '',
    problem: '',
    scenarioNote: '',
  });
  assert.ok(!html.includes('href="#character-loadout"'), 'must not use fragment href="#character-loadout" that triggers popstate kick');
  assert.ok(html.includes('data-focus-loadout'), 'should render explicit focus button for #character-loadout');

  const listeners = new Map();
  const focusTarget = { focused: false, scrolled: false, focus() { this.focused = true; }, scrollIntoView() { this.scrolled = true; } };
  const context = vm.createContext({
    VIEWS: [['party', 'Builder'], ['bosses', 'Bosses'], ['resonances', 'Resonances'], ['finder', 'Finder']],
    view: 'characters',
    catalog: { characters: [], enemies: [], visions: [] },
    index: { enemies: new Map(), visions: new Map(), characters: new Map([[1001, { name: 'Rain' }]]) },
    ui: { charId: 1001, bossId: 0, kitId: 0, openSlot: null },
    hasSave: () => true,
    fightName: () => '',
    name: () => 'Rain',
    inspectBoss() {},
    showResonance() {},
    go: fn => fn(),
    location: { hash: '#character-loadout' },
    document: { title: '', getElementById: id => (id === 'character-loadout' ? focusTarget : null) },
    history: { pushState() {}, replaceState() {} },
    addEventListener: (ev, fn) => listeners.set(ev, fn),
  });
  const start = appSource.indexOf('const PAGE_NAMES =');
  const end = appSource.indexOf('// Leaving the page drops the loaded save');
  vm.runInContext(appSource.slice(start, end), context);
  listeners.get('popstate')();
  assert.equal(context.view, 'characters', 'popstate on #character-loadout must keep user on characters view');
});

test('C3.2: equipParty preserves valid outside kept plans instead of leaving unplanned holders unarmed', async () => {
  const rain = nativeCatalog.characters.find(c => c.id === 1001);
  const fina = nativeCatalog.characters.find(c => c.id === 1003);
  const rings = nativeCatalog.equipment.filter(e => core.eligible(e, rain, 'accessory') && core.eligible(e, fina, 'accessory')).slice(0, 2);
  const [itemA, itemB] = rings;
  const equipSaved = acc0 => ({ weaponId: -1, armorId: -1, accessoryIds: [acc0, -1], visionId: -1 });
  const unit = (id, acc0) => [
    intProp('UnitId', id), enumProp('JoinStatus', 'eUnitJoinStatus::Join'), boolProp('IsUsable', true),
    intProp('Experience', 200000), intProp('HitPoint', 100), intProp('MagicPoint', 50),
    intProp('EquipWeaponId', -1), intProp('EquipArmorId', -1), intList('EquipAccessoryIdList', [acc0, -1]),
    intProp('equipVisionId', -1), intList('baseParameterList', Array(20).fill(0)),
    intList('equipSkillList', Array(8).fill(-1)), intList('activeSkillIdList', []),
  ];
  const body = cat(
    struct('Player', 'SaveData_Player', intProp('currentMoney', 100), enumProp('GameDifficulty', 'EGameDifficulty::Normal')),
    struct('Party', 'SaveData_Party', intList('partyList', [1001, -1, -1, -1])),
    structList('unitParameterList', 'SaveData_Unit', [unit(1001, itemB.id), unit(fina.id, itemA.id)]),
    structList('inventory', 'SaveData_Inventory', [[itemA.id, 1], [itemB.id, 1]].map(([id, n]) => [intProp('ItemId', id), intProp('Num', n)])),
    structList('visionList', 'SaveData_Vision', []),
    fstr('None'),
  );
  const gvas = cat(new TextEncoder().encode('GVAS'), int(3), new Uint8Array(18), fstr('++UE5+Release-5.4'), int(3), int(0),
    fstr('/Script/mucha.SaveGameData'), Uint8Array.of(0), body);
  const data = new Uint8Array((Math.floor((gvas.length + 4) / 16) + 1) * 16);
  data.set(gvas);
  const saveBytes = await S.encodeSave({ original: cat(new TextEncoder().encode('SVHD'), int(0x10001), new Uint8Array(24)), data }, data);
  const snap = await readSave(new File([saveBytes], 'GameSaveData_0.sav', { lastModified: 0 }));

  const plans = { [fina.id]: { ...equipSaved(itemB.id), equippedSkillIds: Array(8).fill(-1) } };
  let appliedPlans = null;
  let capturedOpts = null;
  const context = vm.createContext({
    structuredClone,
    catalog: nativeCatalog,
    snapshot: snap,
    plans,
    ui: {},
    C: core,
    name: (kind, id) => nativeCatalog[kind]?.find(r => r.id === Number(id))?.name ?? String(id),
    effectPlans: () => ({}),
    faces: () => ({}),
    render() {},
    view: 'party',
    saveFile: { name: 'GameSaveData_0.sav' },
    window: { confirm: () => false },
    createOptimizerController: opts => { capturedOpts = opts; return {}; },
    applyPlans: async (toWrite, activeIds) => { appliedPlans = toWrite; return { toWrite, activeIds }; },
    shareParty() {},
    candidateActionRoute() { return undefined; },
  });
  const start = appSource.indexOf('function partyPlans(members)');
  const end = appSource.indexOf('// Copies a picture of the party');
  vm.runInContext(appSource.slice(start, end), context);

  const member1 = {
    characterId: 1001,
    visionId: -1,
    equipment: { weaponId: -1, armorId: -1, accessoryIds: [itemA.id, -1] },
    evaluation: { equippedSkillIds: [], skillId: 401010 },
  };
  await capturedOpts.equipParty([member1], [1001]);
  assert.ok(appliedPlans[1001] && appliedPlans[fina.id], 'equipParty must preserve outside kept plans alongside partyPlans');
  assert.deepEqual(appliedPlans[1001].accessoryIds, [itemA.id, -1]);
  assert.deepEqual(appliedPlans[fina.id].accessoryIds, [itemB.id, -1]);

  const written = await savedWithPlans(saveBytes, snap, appliedPlans, { catalog: nativeCatalog, core, stats });
  const reloaded = await readSave(new File([written.bytes], 'GameSaveData_0.sav', { lastModified: 0 }));
  assert.deepEqual(reloaded.characters.find(c => c.id === 1001).equipment.accessoryIds, [itemA.id, -1]);
  assert.deepEqual(reloaded.characters.find(c => c.id === fina.id).equipment.accessoryIds, [itemB.id, -1]);
});

test('C3.3: savedWithPlans detects lost EquipCost passive AP when item is taken and strips unaffordable skills', async () => {
  const prevPassives = globalThis.CompanionPassives;
  globalThis.CompanionPassives = Passives;
  try {
    const rain = nativeCatalog.characters.find(c => c.id === 1001);
    const lasswell = nativeCatalog.characters.find(c => c.id === 1002);
    const apEffect = { id: 97099, type: 'ParameterContinuousVariation', params: [40, 11, 0, 0, 0, 0, -1, -1, -1, -1, -1, -1, -1, -1, -1], condition: { Condition: 'None' }, prob: 100, activationProbability: 100, duration: -1 };
    const apPassive = { id: 97020, name: 'AP Boost', equipCost: 0, effects: [apEffect.id], effectBundles: [{ effectId: apEffect.id, TargetType: 'Self', targetRelation: 'Friendlies', passiveSkillAddTiming: 'SpawnUnit', conditionData: { Condition: 'None' } }] };
    const ringBase = nativeCatalog.equipment.find(e => core.eligible(e, rain, 'accessory') && core.eligible(e, lasswell, 'accessory'));
    const apRing = { ...ringBase, id: 97030, name: 'AP Ring', passiveIds: [apPassive.id] };
    const [amelia] = nativeCatalog.visions;
    const baseBudget = stats.characterStats(nativeCatalog, {
      characters: [{ id: 1002, joinStatus: 'Join', usable: true, experience: 200000, baseParameters: Array(20).fill(0), equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1 }, equippedSkillIds: Array(8).fill(-1), activeSkillIds: [] }],
      resonances: [], inventory: [], party: [1002], player: { difficulty: 'Normal' },
    }, 1002, { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1 }).skillBudget;
    const expensiveSkill = { ...nativeCatalog.skills.find(s => s.id === 220010), id: 97050, name: 'Heavy Skill', equipCost: baseBudget + 20 };
    const catalog = {
      ...nativeCatalog,
      skillRules: rules,
      skills: [...nativeCatalog.skills, expensiveSkill],
      passives: [...nativeCatalog.passives, apPassive],
      effects: [...nativeCatalog.effects, apEffect],
      equipment: [...nativeCatalog.equipment, apRing],
    };

    const unit = (id, accessories, skills) => [
      intProp('UnitId', id), enumProp('JoinStatus', 'eUnitJoinStatus::Join'), boolProp('IsUsable', true),
      intProp('Experience', 200000), intProp('HitPoint', 100), intProp('MagicPoint', 50),
      intProp('EquipWeaponId', -1), intProp('EquipArmorId', -1), intList('EquipAccessoryIdList', accessories),
      intProp('equipVisionId', -1), intList('baseParameterList', Array(20).fill(0)),
      intList('equipSkillList', skills), intList('activeSkillIdList', []),
    ];
    const body = cat(
      struct('Player', 'SaveData_Player', intProp('currentMoney', 100), enumProp('GameDifficulty', 'EGameDifficulty::Normal')),
      struct('Party', 'SaveData_Party', intList('partyList', [1001, 1002, -1, -1])),
      structList('unitParameterList', 'SaveData_Unit', [
        unit(1001, [-1, -1], Array(8).fill(-1)),
        unit(1002, [apRing.id, -1], [expensiveSkill.id, ...Array(7).fill(-1)]),
      ]),
      structList('inventory', 'SaveData_Inventory', [[apRing.id, 1]].map(([id, n]) => [intProp('ItemId', id), intProp('Num', n)])),
      structList('visionList', 'SaveData_Vision', [[intProp('ID', amelia.id), intProp('awakeningPoint', 0), intMap('synchroPoints', [[1001, 0], [1002, 0]])]]),
      fstr('None'),
    );
    const gvas = cat(new TextEncoder().encode('GVAS'), int(3), new Uint8Array(18), fstr('++UE5+Release-5.4'), int(3), int(0),
      fstr('/Script/mucha.SaveGameData'), Uint8Array.of(0), body);
    const data = new Uint8Array((Math.floor((gvas.length + 4) / 16) + 1) * 16);
    data.set(gvas);
    const saveBytes = await S.encodeSave({ original: cat(new TextEncoder().encode('SVHD'), int(0x10001), new Uint8Array(24)), data }, data);
    const snap = await readSave(new File([saveBytes], 'GameSaveData_0.sav', { lastModified: 0 }));

    // Part A: learnedForBuild honors gear EquipCost passive bonuses
    const boostedBudget = learnedForBuild(stats, catalog, snap, 1001, { weaponId: -1, armorId: -1, accessoryIds: [apRing.id, -1], visionId: -1 }).skillBudget;
    assert.equal(boostedBudget, baseBudget + 40, 'learnedForBuild must include +40 EquipCost from apRing passive');

    // Part B: Plan on 1001 takes apRing from unplanned 1002 -> 1002 loses 40 AP -> Heavy Skill is now unaffordable and must be stripped!
    const stealPlan = { weaponId: -1, armorId: -1, accessoryIds: [apRing.id, -1], visionId: -1 };
    const { bytes, removed } = await savedWithPlans(saveBytes, snap, { 1001: stealPlan }, { catalog, core, stats });
    const after = await readSave(new File([bytes], 'GameSaveData_0.sav', { lastModified: 0 }));
    assert.equal(after.characters.find(c => c.id === 1002).equippedSkillIds[0], -1, 'unaffordable skill after losing EquipCost gear must be cleared');
    assert.ok(removed.some(line => line.includes(expensiveSkill.name)), 'removed list must report stripped unaffordable ability');
  } finally {
    if (prevPassives === undefined) delete globalThis.CompanionPassives;
    else globalThis.CompanionPassives = prevPassives;
  }
});

test('C3.4: ui.reserve resets per save, is preserved by stageParty, and drives reserveNonParty in party optimizer', () => {
  const plan = w => ({ weaponId: w, armorId: -1, accessoryIds: [], visionId: -1, equippedSkillIds: [] });
  const localData = new Map();
  const context = vm.createContext({
    structuredClone,
    localStorage: { get length() { return localData.size; }, key: i => [...localData.keys()][i], getItem: k => localData.get(k) ?? null, setItem: (k, v) => localData.set(k, v) },
    readWorkspace: () => ({ plans: {}, goals: {} }),
    workspaceChoices: () => [],
    rememberWorkspace() {},
    revalidateWorkspace: w => ({ plans: w.plans || {}, goals: w.goals || {}, issues: [] }),
    C: core,
    withAbilities,
    error() {},
    toast() {},
    render() {},
    cancelDeep() {},
    setDraft() {},
    view: 'party',
    catalog: { characters: [1, 2].map(id => ({ id, weaponType: 'Sword' })), equipment: [10, 20].map(id => ({ id, name: `Sword ${id}`, type: 'Weapon', detailType: 'Sword' })), enemies: [] },
    snapshot: { schemaVersion: 1, source: { sha256: 'hash-a', fileName: 'A.sav' }, party: [1, 2], characters: [1, 2].map(id => ({ id, joinStatus: 'Join', usable: true, equipment: plan(id * 10) })), inventory: [], resonances: [] },
    plans: {},
    goals: {},
    index: { skills: new Map(), passives: new Map(), masterSkills: new Map() },
    ui: { charId: 1, perspective: 1, reserve: false, handoff: { characterId: 1 }, unlocks: { busy: true }, finder: { q: 'debuff' }, transferOpen: false, transferHash: '', transferIssues: [], deep: null },
    optimizerController: { cancel() {} },
    recruited: () => context.snapshot.characters,
    suggestedBoss: () => ({ id: 99 }),
    sameDraft: () => false,
    retainedLocks: () => ({}),
    storePlans: () => true,
    window: { confirm: () => true },
    scrollTo() {},
  });
  vm.runInContext(appSource.slice(appSource.indexOf('function browserStorage()'), appSource.indexOf('function workspacePanel()')), context);
  vm.runInContext(appSource.slice(appSource.indexOf('export function loadSnapshot('), appSource.indexOf('function storePlans()')).replace('export ', ''), context);
  vm.runInContext('loadSnapshot(snapshot)', context);
  assert.equal(context.ui.reserve, true, 'loadSnapshot must reset ui.reserve back to true');
  assert.equal(context.ui.handoff, null);
  assert.equal(context.ui.unlocks, null);

  let controllerOpts;
  context.createOptimizerController = opts => { controllerOpts = opts; return {}; };
  context.effectPlans = () => ({});
  context.partyPlans = () => ({ 1: plan(10) });
  context.applyPlans = () => {};
  context.shareParty = () => {};
  vm.runInContext(appSource.slice(appSource.indexOf('const optimizerController = createOptimizerController('), appSource.indexOf('// Copies a picture')), context);

  controllerOpts.stageParty([{ characterId: 2 }]);
  assert.equal(context.ui.reserve, true, 'stageParty must not silently force ui.reserve to false');
  assert.equal(typeof controllerOpts.getReserveOthers, 'function', 'app must pass getReserveOthers into createOptimizerController');

  let reserveFlag = true;
  const workers = [];
  const docHandlers = {};
  const prevWorker = globalThis.Worker;
  const prevDoc = globalThis.document;
  const prevComp = globalThis.Companion;
  globalThis.Companion = core;
  globalThis.Worker = class {
    constructor() { workers.push(this); }
    postMessage(msg) { this.message = msg; }
    terminate() { this.terminated = true; }
  };
  globalThis.document = {
    addEventListener(type, fn) { docHandlers[type] = fn; },
    getElementById: () => null,
    querySelector: () => null,
  };
  const triggerSolve = () => docHandlers.click({ target: { closest: () => ({ hasAttribute: k => k === 'data-solve-party', dataset: {} }) } });
  let ctrl;
  try {
    const rain = nativeCatalog.characters.find(c => c.id === 1001);
    const boss = nativeCatalog.enemies.find(e => e.isBoss);
    const catObj = { ...nativeCatalog, characters: [rain], enemies: [boss] };
    const snap = { source: { sha256: 's1' }, party: [1001], characters: [{ id: 1001, joinStatus: 'Join', usable: true, equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1 }, equippedSkillIds: Array(8).fill(-1), activeSkillIds: [] }], resonances: [], inventory: [] };
    ctrl = createOptimizerController({
      getCatalog: () => catObj,
      getSnapshot: () => snap,
      getReserveOthers: () => reserveFlag,
      rerender() {},
      stageParty() {},
    });
    triggerSolve();
    assert.equal(workers[0].message.options.reserveNonParty, true);
    workers[0].onmessage({ data: { id: workers[0].message.id, type: 'result', result: {
      scenario: { enemyId: boss.id, difficulty: 'Normal', mpPercent: 100, broken: false, critical: false, debuffOutcome: 'guaranteed', incomingMode: 'boss', incomingDamage: 0, incomingType: 'Physic', goals: ['damage'], against: 'enemy' },
      results: [{ score: 100, members: [{ characterId: 1001, visionId: -1, equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { damage: 100, breakDamage: 10, hits: [], common: { skill: nativeCatalog.skills[0] }, equippedSkillIds: [], skillCost: 0, skillBudget: 100 } }], benchMembers: [], evaluation: { damage: 100, breakDamage: 10 } }],
    } } });
    assert.match(ctrl.render(), /data-apply-party-index/);
    reserveFlag = false;
    assert.doesNotMatch(ctrl.render(), /data-apply-party-index/, 'toggling reserveNonParty must invalidate cached party result');
    triggerSolve();
    assert.equal(workers.length, 1, 'idle completed worker should be reused instead of cloning catalog again');
    assert.equal(workers[0].message.options.reserveNonParty, false);
    assert.equal(workers[0].message.catalog, undefined, 'warm reused worker omits redundant 5.6 MB catalog');
  } finally {
    ctrl?.cancel();
    if (prevWorker === undefined) delete globalThis.Worker; else globalThis.Worker = prevWorker;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevComp === undefined) delete globalThis.Companion; else globalThis.Companion = prevComp;
  }
});

test('C3.5: file picker change resets input value so re-picking the updated save fires again', () => {
  const listeners = {};
  const loaded = [];
  const context = vm.createContext({
    ui: { abilityFilters: {}, finder: {}, deep: null },
    catalog: nativeCatalog,
    document: { addEventListener: (type, fn) => { listeners[type] = fn; } },
    addEventListener() {},
    recruited: () => [],
    goalFor: () => ({ goals: [], requirements: {} }),
    loadSave: file => loaded.push(file),
    blockedByBuild: () => false,
    blockedByPartySearch: () => false,
    render() {},
  });
  const start = appSource.indexOf("document.addEventListener('change', e => {");
  const end = appSource.indexOf('const ready = (async () => {');
  vm.runInContext(appSource.slice(start, end), context);

  const file = { name: 'GameSaveData_0.sav' };
  const target = {
    id: '',
    value: 'C:\\fakepath\\GameSaveData_0.sav',
    files: [file],
    matches: sel => sel === '[data-pick], #pick',
  };
  listeners.change({ target });
  assert.equal(loaded.length, 1);
  assert.equal(target.value, '', 'file picker value must be cleared so re-selecting the same path fires change again');
});

test('C3.6: catalog-storage safely upgrades existing store, rejects onblocked/onerror, and app startup purges invalid stored catalog', { timeout: 1500 }, async () => {
  const prevIdb = globalThis.indexedDB;
  let closedCount = 0;
  try {
    globalThis.indexedDB = {
      open() {
        const req = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: { contains: name => name === 'catalog' },
            createObjectStore() { throw new Error('ConstraintError: store already exists'); },
            transaction() {
              const storeReq = {};
              const tx = {
                objectStore: () => ({
                  get: () => {
                    queueMicrotask(() => { storeReq.result = { name: 'custom', overlay: {} }; tx.oncomplete?.(); });
                    return storeReq;
                  },
                }),
              };
              return tx;
            },
            close() { closedCount++; },
          };
          req.result = db;
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    };
    const record = await readInstalledCatalog();
    assert.equal(record.name, 'custom');
    assert.equal(closedCount, 1);

    globalThis.indexedDB = {
      open() {
        const req = {};
        queueMicrotask(() => req.onblocked?.());
        return req;
      },
    };
    const withTimeout = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('TIMED_OUT_HANG')), 200))]);
    await assert.rejects(withTimeout(readInstalledCatalog()), /busy|blocked|another tab/i);

    globalThis.indexedDB = {
      open() {
        const req = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: { contains: () => true },
            transaction() {
              const storeReq = {};
              const tx = {
                error: new Error('Disk quota error'),
                objectStore: () => ({
                  put: () => {
                    queueMicrotask(() => tx.onerror?.());
                    return storeReq;
                  },
                }),
              };
              return tx;
            },
            close() {},
          };
          req.result = db;
          req.onsuccess?.();
        });
        return req;
      },
    };
    await assert.rejects(withTimeout(writeInstalledCatalog({ name: 'x', overlay: {} })), /quota|error|storage/i);
  } finally {
    globalThis.indexedDB = prevIdb;
  }

  // Startup incompatible stored catalog must clear IndexedDB via writeInstalledCatalog(null)
  assert.match(appSource, /mergeInstalledCatalog[\s\S]{0,220}writeInstalledCatalog\(null\)/,
    'startup recovery for incompatible stored catalog must delete stale IndexedDB entry via writeInstalledCatalog(null)');
});
