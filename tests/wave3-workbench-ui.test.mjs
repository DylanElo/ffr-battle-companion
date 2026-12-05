import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as wbUi from '../docs/workbench-ui.js';
import { createOptimizerController } from '../docs/optimizer-controller.js';
import { dropUnavailable, learnedForBuild } from '../docs/abilities.js';

const require = createRequire(import.meta.url);
const Companion = require('../docs/core.js');
const CompanionStats = require('../docs/stats.js');
const native = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');

globalThis.Companion = Companion;
globalThis.CompanionStats = CompanionStats;

function makeFixture() {
  const baseChar = native.characters.find(c => c.id === 1001);
  const wA = { ...native.equipment.find(e => Companion.eligible(e, baseChar, 'weapon')), id: 95101, name: 'Iron Sword', stats: { Attack: 25 }, passiveIds: [] };
  const wB = { ...wA, id: 95102, name: 'Excalibur', stats: { Attack: 140, MaxHitPoint: 200 } };
  const arm = { ...native.equipment.find(e => Companion.eligible(e, baseChar, 'armor')), id: 95103, name: 'Chainmail', stats: { Defence: 20 }, passiveIds: [] };
  const atk = { ...native.skills.find(s => s.id === 414700), id: 95001, name: 'Slash', cost: 10, equipCost: 0 };
  const catalog = {
    ...native, skillRules: rules,
    characters: [
      { ...baseChar, id: 1, name: 'Rain', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 180, MaxHitPoint: 3000, MagicPoint: 100, Agility: 60 } },
      { ...baseChar, id: 2, name: 'Fina', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 120, Intelligence: 200, MaxHitPoint: 2600, MagicPoint: 120, Agility: 55 } },
    ],
    skills: [atk],
    equipment: [wA, wB, arm],
    enemies: [{ id: 99000, name: 'OmegaBot', level: 50, isBoss: true, stats: { MaxHitPoint: 50000, MaxBreakPoint: 100, Defence: 50, Mind: 50, Agility: 30 }, resistances: { Fire: 'Weakness' }, skillIds: [], passiveIds: [] }],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snapshot = {
    source: { sha256: 'wb-test-save' },
    characters: [
      { id: 1, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [], activeSkillIds: [atk.id], equippedSkillIds: Array(8).fill(-1), equipment: { visionId: -1, weaponId: wA.id, armorId: -1, accessoryIds: [-1, -1] } },
      { id: 2, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [], activeSkillIds: [atk.id], equippedSkillIds: Array(8).fill(-1), equipment: { visionId: -1, weaponId: -1, armorId: arm.id, accessoryIds: [-1, -1] } },
    ],
    inventory: [{ id: wA.id, quantity: 1 }, { id: wB.id, quantity: 1 }, { id: arm.id, quantity: 1 }],
    resonances: [],
    party: [1, 2],
    player: { difficulty: 'Normal' },
  };
  const indexes = {
    characters: new Map(catalog.characters.map(c => [c.id, c])),
    visions: new Map(catalog.visions.map(v => [v.id, v])),
    equipment: new Map(catalog.equipment.map(e => [e.id, e])),
    skills: new Map(catalog.skills.map(s => [s.id, s])),
    passives: new Map(catalog.passives.map(p => [p.id, p])),
    masterSkills: new Map(catalog.masterSkills.map(m => [m.id, m])),
    effects: new Map(catalog.effects.map(e => [e.id, e])),
    enemies: new Map(catalog.enemies.map(e => [e.id, e])),
  };
  return { catalog, snapshot, indexes, wA, wB, arm };
}

test('Phase 1/2B: workbench-ui renders 3 panes, inline docked picker, and streams delta formatting CSP-cleanly', () => {
  const { catalog, snapshot, indexes, wA, wB } = makeFixture();
  const badges = wbUi.deltaBadgesHtml({ damageDelta: 4200, firstStaggerDelta: -1, firstStagger: 1, hpDelta: 200, gaugeDelta: 5.5, outOfMpRound: 4 });
  assert.match(badges, /\+4,200 dmg\/rd/);
  assert.match(badges, /Break R1/);
  assert.match(badges, /\+200 HP/);
  assert.match(badges, /\+5\.5 LB\/t/);
  assert.match(badges, /OOM R4/);

  const sorted = wbUi.sortChoicesByCombat(
    [{ id: wA.id, isCurrent: true }, { id: wB.id, isCurrent: false }, { id: -1, isCurrent: false }],
    { [wA.id]: { valid: true, damageDelta: 0 }, [wB.id]: { valid: true, damageDelta: 3000 }, [-1]: { valid: true, damageDelta: -1500 } },
    'damage',
  );
  assert.deepEqual(sorted.map(x => x.id), [wA.id, wB.id, -1]);

  const html = wbUi.renderWorkbench({
    catalog, snapshot, indexes,
    state: {
      manualPartyIds: [1, 2, 0, 0], benchIds: [], enemyId: 99000, against: 'enemy',
      goals: ['damage'], difficulty: 'Normal', mpPercent: 100, incomingMode: 'boss',
      workbenchCharId: 1, workbenchTab: 'summary', workbenchOpenSlot: 'weapon',
    },
    plans: {}, reserve: true, desktopPicker: true,
    draftBuilds: { 1: { visionId: -1, weaponId: wA.id, armorId: -1, accessoryIds: [-1, -1], equippedSkillIds: [], locks: Companion.emptyLocks(2) } },
    slotDeltas: { loading: false, done: true, scored: 2, total: 2, deltas: { [wB.id]: { valid: true, damageDelta: 3000 } } },
  });

  assert.match(html, /id="workbench-rail"/);
  assert.match(html, /id="workbench-stage"/);
  assert.match(html, /id="workbench-inspector"/);
  assert.match(html, /id="wb-slot-picker"/);
  assert.match(html, /Excalibur/);
  assert.match(html, /\+3,000 dmg\/rd/);
  assert.match(html, /id="optimizer-difficulty"/);
  assert.match(html, /data-wb-optimize-char="1"/);
  assert.doesNotMatch(html, /\bstyle=/i);

  const css = fs.readFileSync(path.join(process.cwd(), 'docs', 'workbench.css'), 'utf8');
  assert.match(css, /\.workbench-grid/);
  assert.match(css, /min-width:\s*300px|minmax\(300px/);
});

test('Phase 1/2B: optimizer-controller drives workbench seat selection, inline picker deltas, live draft eval, and revert without confirm', async () => {
  const { catalog, snapshot, wA, wB } = makeFixture();
  const handlers = {};
  const workers = [];
  const effectPlans = { 1: [] };
  const toasts = [];
  let savedBatch = null;

  class MockWorker {
    constructor() { workers.push(this); }
    postMessage(msg) { this.lastMsg = msg; }
    terminate() { this.terminated = true; }
  }
  const origWorker = globalThis.Worker;
  const origDoc = globalThis.document;
  globalThis.Worker = MockWorker;
  globalThis.document = {
    addEventListener: (k, fn) => { handlers[k] = fn; },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  try {
    let renders = 0;
    const ctrl = createOptimizerController({
      getCatalog: () => catalog,
      getSnapshot: () => snapshot,
      getEffectPlans: () => effectPlans,
      rerender: () => { renders++; },
      isVisible: () => true,
      stageParty: () => {},
      equipParty: () => {},
      shareParty: () => {},
      workbenchUi: { ...wbUi, dropUnavailable, learnedForBuild },
      toggleRequestedEffect: (cid, status, on) => {
        effectPlans[cid] = on ? [status] : [];
      },
      saveWorkbenchPlans: batch => { savedBatch = batch; return true; },
      onToast: m => toasts.push(m),
    });

    const clickBtn = (attrs = {}, ds = {}) => handlers.click({
      target: {
        closest: () => ({
          hasAttribute: name => Boolean(attrs[name]),
          dataset: ds,
          closest: () => null,
        }),
      },
    });

    // Initial render schedules evaluate-draft on idle warm worker
    ctrl.render({ workbench: true });
    await Promise.resolve();
    assert.ok(workers.length >= 1, 'warm worker created for workbench draft evaluation');
    const w = workers[0];
    assert.equal(w.lastMsg.mode, 'evaluate-draft');
    assert.equal(w.lastMsg.partyMembers.length, 2);

    // Select seat #2 cleanly in-page
    await clickBtn({}, { wbSelectChar: '2' });
    assert.equal(ctrl.selectedWorkbenchChar(), 2);
    await clickBtn({}, { wbSelectChar: '1' });

    // Open weapon slot -> triggers score-slot-choices
    await clickBtn({}, { openSlot: 'weapon' });
    assert.equal(ctrl.state.workbenchOpenSlot, 'weapon');
    assert.equal(w.lastMsg.mode, 'score-slot-choices');
    assert.equal(w.lastMsg.slotKey, 'weaponId');
    assert.ok(w.lastMsg.candidateIds.includes(wB.id));

    // Stream delta chunk back -> merges into controller state
    w.onmessage({ data: { id: w.lastMsg.id, type: 'slot-deltas', slotKey: 'weaponId', deltas: { [wB.id]: { valid: true, damageDelta: 4500 } }, done: true } });

    // Pick stronger weapon -> updates draft & launches evaluate-draft
    await clickBtn({}, { wbPickChoice: String(wB.id) });
    assert.equal(ctrl.draftFor(1).weaponId, wB.id);
    assert.equal(ctrl.state.workbenchOpenSlot, null);
    assert.equal(w.lastMsg.mode, 'evaluate-draft');

    // Toggle Keep Seat -> sets fixedBuilds[1] cleanly
    await clickBtn({}, { wbKeepSeat: '1' });
    assert.equal(ctrl.getFixedBuild(1).weaponId, wB.id);

    // Save plans -> commits cleanly without window.confirm
    await clickBtn({ 'data-wb-save-plans': true }, {});
    assert.ok(savedBatch && savedBatch[1].weaponId === wB.id);

    // Diff slot revert -> restores weapon to saved wA.id
    await clickBtn({}, { diffRevertSlot: '1:weaponId' });
    assert.equal(ctrl.draftFor(1).weaponId, wA.id);

    // Requested effect checkbox -> updates effectPlans and re-evaluates draft
    handlers.change({ target: { id: '', dataset: { wbReqEffect: '1:Deshell' }, checked: true } });
    assert.deepEqual(effectPlans[1], ['Deshell']);
    assert.equal(w.lastMsg.mode, 'evaluate-draft');
  } finally {
    globalThis.Worker = origWorker;
    globalThis.document = origDoc;
  }
});

test('Workbench stock counts teammates\' unsaved drafts, worker ids never collide, and a party search skips a busy warm worker', async () => {
  const { catalog, snapshot, wB } = makeFixture();
  const handlers = {};
  const workers = [];
  class MockWorker {
    constructor() { workers.push(this); this.sent = []; }
    postMessage(msg) { this.lastMsg = msg; this.sent.push(msg); }
    terminate() { this.terminated = true; }
  }
  const origWorker = globalThis.Worker, origDoc = globalThis.document;
  globalThis.Worker = MockWorker;
  globalThis.document = { addEventListener: (k, fn) => { handlers[k] = fn; }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  try {
    const ctrl = createOptimizerController({
      getCatalog: () => catalog, getSnapshot: () => snapshot, getEffectPlans: () => ({}), rerender: () => {}, isVisible: () => true,
      stageParty: () => {}, equipParty: () => {}, shareParty: () => {}, workbenchUi: { ...wbUi, dropUnavailable, learnedForBuild },
    });
    const clickBtn = (attrs = {}, ds = {}) => handlers.click({ target: { closest: () => ({ hasAttribute: n => Boolean(attrs[n]), dataset: ds, closest: () => null }) } });
    ctrl.render({ workbench: true });
    await Promise.resolve();
    const w = workers[0];

    // Fina's unsaved draft takes the only Excalibur: Rain's weapon picker must not offer it.
    ctrl.draftFor(2).weaponId = wB.id;
    assert.equal(ctrl.stockPlans()[2].weaponId, wB.id);
    await clickBtn({}, { wbSelectChar: '1' });
    await clickBtn({}, { openSlot: 'weapon' });
    assert.equal(w.lastMsg.mode, 'score-slot-choices');
    assert.ok(!w.lastMsg.candidateIds.includes(wB.id), 'a teammate\'s draft holds the only copy');

    const ids = w.sent.map(m => m.id);
    assert.equal(new Set(ids).size, ids.length, 'every warm-worker request has its own id');

    // The slot sweep is still in flight: the party search starts on a fresh worker instead of queueing.
    await clickBtn({ 'data-solve-party': true });
    assert.ok(w.terminated, 'busy warm worker retired');
    const searchWorker = workers.at(-1);
    assert.notEqual(searchWorker, w);
    assert.ok(!ids.includes(searchWorker.lastMsg.id), 'party search id differs from earlier draft/slot ids');
    ctrl.cancel();
  } finally {
    globalThis.Worker = origWorker;
    globalThis.document = origDoc;
  }
});

test('Stop solo is wired, a new encounter re-scores the draft, and an edit drops the stale command pin', async () => {
  const { catalog, snapshot, wB } = makeFixture();
  catalog.enemies = [...catalog.enemies, { ...catalog.enemies[0], id: 99001, name: 'OmegaBot Mk II' }];
  const handlers = {};
  const workers = [];
  class MockWorker {
    constructor() { workers.push(this); this.sent = []; }
    postMessage(msg) { this.lastMsg = msg; this.sent.push(msg); }
    terminate() { this.terminated = true; }
  }
  const origWorker = globalThis.Worker, origDoc = globalThis.document;
  globalThis.Worker = MockWorker;
  globalThis.document = { addEventListener: (k, fn) => { handlers[k] = fn; }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  try {
    let stops = 0;
    const ctrl = createOptimizerController({
      getCatalog: () => catalog, getSnapshot: () => snapshot, getEffectPlans: () => ({}), rerender: () => {}, isVisible: () => true,
      stageParty: () => {}, equipParty: () => {}, shareParty: () => {}, workbenchUi: { ...wbUi, dropUnavailable, learnedForBuild },
      cancelSolo: () => { stops++; },
    });
    const clickBtn = (attrs = {}, ds = {}) => handlers.click({ target: { closest: () => ({ hasAttribute: n => Boolean(attrs[n]), dataset: ds, closest: () => null }) } });

    await clickBtn({ 'data-wb-cancel-solo': true });
    assert.equal(stops, 1, 'Stop solo reaches the solo search');

    ctrl.setEnemy(99000);
    ctrl.render({ workbench: true });
    await Promise.resolve();
    const w = workers[0];
    const drafts = () => w.sent.filter(m => m.mode === 'evaluate-draft');
    assert.equal(drafts().length, 1);
    // The worker answers; then the encounter changes and the next render must score again.
    w.onmessage({ data: { id: drafts()[0].id, type: 'draft-evaluated', result: { valid: true, score: 1, members: [], evaluation: { damage: 1 } } } });
    ctrl.render({ workbench: true });
    await Promise.resolve();
    assert.equal(drafts().length, 1, 'an unchanged draft is not re-scored');
    ctrl.setEnemy(99001);
    ctrl.render({ workbench: true });
    await Promise.resolve();
    assert.equal(drafts().length, 2, 'a new encounter re-scores the draft');
    assert.equal(drafts()[1].enemyId, 99001);

    const d = ctrl.draftFor(1);
    d.recommendedActionId = 12345;
    ctrl.setDraftSlot(1, 'weapon', wB.id);
    assert.equal(ctrl.draftFor(1).recommendedActionId, undefined, 'the optimizer suggestion goes with the edit');
  } finally {
    globalThis.Worker = origWorker;
    globalThis.document = origDoc;
  }
});

test('worker options carry no Workbench view state; option tabs leave the live draft; a partial Apply moves the only copy', async () => {
  const { catalog, snapshot, wA, wB } = makeFixture();
  const handlers = {};
  const workers = [];
  const toasts = [];
  class MockWorker {
    constructor() { workers.push(this); this.sent = []; }
    postMessage(msg) { this.lastMsg = msg; this.sent.push(msg); }
    terminate() { this.terminated = true; }
  }
  const origWorker = globalThis.Worker, origDoc = globalThis.document;
  globalThis.Worker = MockWorker;
  globalThis.document = { addEventListener: (k, fn) => { handlers[k] = fn; }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  try {
    const ctrl = createOptimizerController({
      getCatalog: () => catalog, getSnapshot: () => snapshot, getEffectPlans: () => ({}), rerender: () => {}, isVisible: () => true,
      stageParty: () => {}, equipParty: () => {}, shareParty: () => {}, onToast: t => toasts.push(t),
      workbenchUi: { ...wbUi, dropUnavailable, learnedForBuild, canEquipAbility: () => '' },
    });
    const clickBtn = (attrs = {}, ds = {}) => handlers.click({ target: { closest: () => ({ hasAttribute: n => Boolean(attrs[n]), dataset: ds, closest: () => null }) } });

    ctrl.setEnemy(99000);
    ctrl.state.workbenchOpenSlot = 'weapon';
    ctrl.state.workbenchTab = 'ledger';
    ctrl.draftFor(1);
    ctrl.render({ workbench: true });
    await Promise.resolve();
    const draftMsg = workers[0].sent.find(m => m.mode === 'evaluate-draft');
    for (const key of ['draftBuilds', 'workbenchOpenSlot', 'workbenchTab', 'workbenchCharId', 'partyIndex', 'slotQuery', 'abilityFilters'])
      assert.equal(Object.hasOwn(draftMsg.options, key), false, `${key} must not reach the worker's model cache key`);
    assert.deepEqual(draftMsg.options.manualPartyIds, [1, 2]);

    // Rain wears the only Excalibur in the draft; the optimizer gave it to Fina instead.
    ctrl.setDraftSlot(1, 'weapon', wB.id);
    assert.equal(ctrl.draftFor(1).weaponId, wB.id);
    clickBtn({ 'data-solve-party': true });
    const party = workers.at(-1);
    const search = party.sent.at(-1);
    const member = (characterId, weaponId) => ({ characterId, visionId: -1, equipment: { visionId: -1, weaponId, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { damage: 1, equippedSkillIds: [] } });
    const optimized = { valid: true, members: [member(1, wA.id), member(2, wB.id)], evaluation: { damage: 2 } };
    party.onmessage({ data: { id: search.id, type: 'result', result: { results: [optimized, optimized] } } });

    ctrl.state.preferDraftInspector = true;
    clickBtn({ 'data-party-tab': true }, { partyTab: '1' });
    assert.equal(ctrl.state.partyIndex, 1);
    assert.equal(ctrl.state.preferDraftInspector, false, 'picking an option shows that option');

    clickBtn({}, { diffApplySlot: '2:weaponId' });
    assert.equal(ctrl.draftFor(2).weaponId, wB.id, 'Fina gets the optimized weapon');
    assert.equal(ctrl.draftFor(1).weaponId, -1, 'Rain gives up the only copy');
    assert.ok(toasts.some(t => /Moved Excalibur from Rain to Fina/.test(t)), toasts.join(' | '));
    assert.equal(Companion.validPlan(catalog, snapshot, 1, ctrl.draftFor(1), ctrl.stockPlans(), true), '');
    assert.equal(Companion.validPlan(catalog, snapshot, 2, ctrl.draftFor(2), ctrl.stockPlans(), true), '');

    // A pinned holder keeps it: the apply is undone.
    ctrl.setDraftSlot(2, 'weapon', -1);
    ctrl.setDraftSlot(1, 'weapon', wB.id);
    ctrl.draftFor(1).locks.weapon = true;
    clickBtn({}, { diffApplySlot: '2:weaponId' });
    assert.equal(ctrl.draftFor(2).weaponId, -1);
    assert.equal(ctrl.draftFor(1).weaponId, wB.id);
  } finally {
    globalThis.Worker = origWorker;
    globalThis.document = origDoc;
  }
});

test('a partial Apply scores the party once after the release, keeps the release message, counts undrafted teammates and spares Kept seats', async () => {
  const { catalog, snapshot, wA, wB } = makeFixture();
  // Rain's saved build wears the only Excalibur, and Rain has no Workbench draft yet.
  snapshot.characters[0].equipment = { ...snapshot.characters[0].equipment, weaponId: wB.id };
  const handlers = {};
  const workers = [];
  const toasts = [];
  let renders = 0;
  class MockWorker {
    constructor() { workers.push(this); this.sent = []; }
    postMessage(msg) { this.sent.push(msg); }
    terminate() { this.terminated = true; }
  }
  const origWorker = globalThis.Worker, origDoc = globalThis.document;
  globalThis.Worker = MockWorker;
  globalThis.document = { addEventListener: (k, fn) => { handlers[k] = fn; }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  try {
    const ctrl = createOptimizerController({
      getCatalog: () => catalog, getSnapshot: () => snapshot, getEffectPlans: () => ({}), rerender: () => { renders++; }, isVisible: () => true,
      stageParty: () => {}, equipParty: () => {}, shareParty: () => {}, onToast: t => toasts.push(t), getReserveOthers: () => false,
      workbenchUi: { ...wbUi, dropUnavailable, learnedForBuild, canEquipAbility: () => '' },
    });
    const clickBtn = (attrs = {}, ds = {}) => handlers.click({ target: { closest: () => ({ hasAttribute: n => Boolean(attrs[n]), dataset: ds, closest: () => null }) } });
    ctrl.setEnemy(99000);
    clickBtn({ 'data-solve-party': true });
    const party = workers.at(-1), search = party.sent.at(-1);
    const member = (characterId, weaponId) => ({ characterId, visionId: -1, equipment: { visionId: -1, weaponId, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { damage: 1, equippedSkillIds: [] } });
    const optimized = { valid: true, members: [member(1, wA.id), member(2, wB.id)], evaluation: { damage: 2 } };
    party.onmessage({ data: { id: search.id, type: 'result', result: { results: [optimized] } } });
    // Draft scoring runs on a warm worker: settle any job from the search's own render first.
    const drafts = () => workers.flatMap(w => w.sent).filter(m => m.mode === 'evaluate-draft');

    const before = drafts().length, rendersBefore = renders;
    clickBtn({}, { diffApplySlot: '2:weaponId' });
    assert.equal(ctrl.draftFor(1).weaponId, -1, 'an undrafted teammate wearing the copy still gives it up');
    assert.equal(ctrl.draftFor(2).weaponId, wB.id);
    const scored = drafts().slice(before);
    assert.ok(scored.length >= 1);
    const last = scored.at(-1).partyMembers;
    assert.equal(last.find(m => m.characterId === 1).equipment.weaponId, -1, 'the worker scores the party after the release');
    assert.equal(last.find(m => m.characterId === 2).equipment.weaponId, wB.id);
    assert.equal(scored.length, 1, 'the apply is scored once');
    assert.equal(renders - rendersBefore, 1, 'and rendered once');
    assert.ok(toasts.some(t => /Moved Excalibur from Rain to Fina/.test(t)));

    // Apply character: one message that keeps the move.
    ctrl.setDraftSlot(2, 'weapon', -1);
    ctrl.setDraftSlot(1, 'weapon', wB.id);
    toasts.length = 0;
    clickBtn({}, { diffApplyChar: '2' });
    assert.equal(toasts.length, 1);
    assert.match(toasts[0], /Applied the optimized Fina to the draft\. Moved Excalibur from Rain to Fina\./);

    // A Kept teammate keeps its copy: the apply is undone.
    ctrl.setDraftSlot(2, 'weapon', -1);
    ctrl.setDraftSlot(1, 'weapon', wB.id);
    ctrl.state.fixedBuilds[1] = structuredClone(ctrl.draftFor(1));
    clickBtn({}, { diffApplySlot: '2:weaponId' });
    assert.equal(ctrl.draftFor(1).weaponId, wB.id);
    assert.equal(ctrl.draftFor(2).weaponId, -1);
    const opts = drafts().at(-1).options;
    assert.deepEqual(Object.keys(opts.fixedBuilds[1]).sort(), ['actionId', 'actionRoute'], 'only a Kept build\'s command reaches the worker');
  } finally {
    globalThis.Worker = origWorker;
    globalThis.document = origDoc;
  }
});
