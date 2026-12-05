import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { abilityList, alwaysOnList } from '../docs/build-details.js';
import { renderAbilityPicker, renderAbilityChoices } from '../docs/slot-ui.js';
import { renderResultExplanations } from '../docs/result-explanations.js';
import { renderOptimizer } from '../docs/optimizer-ui.js';
import { incomingControls } from '../docs/encounter-ui.js';

const require = createRequire(import.meta.url);
const core = require('../docs/core.js');
const indexHtml = fs.readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const styleCss = fs.readFileSync(new URL('../docs/style.css', import.meta.url), 'utf8');
const charWorkflowCss = fs.readFileSync(new URL('../docs/character-workflow.css', import.meta.url), 'utf8');
const partySetupCss = fs.readFileSync(new URL('../docs/party-setup.css', import.meta.url), 'utf8');
const partyResultsCss = fs.readFileSync(new URL('../docs/party-results.css', import.meta.url), 'utf8');
const appSource = fs.readFileSync(new URL('../docs/app.js', import.meta.url), 'utf8');

test('Phase 0 HTML & CSS fixes: #picker-host, top-layer toast, primary:not(:disabled), is-ability, and tablet breakpoint', () => {
  assert.match(indexHtml, /<\/main>\s*<div id="picker-host"><\/div>/);
  assert.match(indexHtml, /<div id="toast"[^>]*popover="manual"/);
  assert.match(styleCss, /button\.primary:not\(:disabled\)/);
  assert.doesNotMatch(styleCss, /^button\.primary,\s*\.load span/m);
  assert.match(styleCss, /\.gear-choice\.is-ability summary/);
  assert.match(charWorkflowCss, /@media \(max-width: 900px\)[\s\S]*\.character-workspace \.card:has\(\.character-stats\[open\]\)/);
  assert.match(partySetupCss, /\.party-setup\s*\{\s*display:\s*grid;/);
  assert.match(partyResultsCss, /@media \(max-width: 520px\)[\s\S]*\.result-bench \.result-lineup \.face/);
});

test('Phase 0 semantic class & link fixes: is-ability, full GitHub doc links, and data-key on incomingControls', () => {
  const indexes = Object.fromEntries(['skills', 'passives', 'masterSkills', 'effects', 'equipment'].map(k => [k, new Map()]));
  indexes.skills.set(2, { id: 2, name: 'Strike', equipCost: 5, desc: 'Hit.' });
  indexes.passives.set(8, { id: 8, name: 'HP+10%', desc: 'More HP.' });
  const abHtml = abilityList({ evaluation: { equippedSkillIds: [2] } }, indexes);
  const aoHtml = alwaysOnList({ equipment: { accessoryIds: [] }, evaluation: { alwaysPassiveIds: [8] } }, indexes);
  assert.match(abHtml, /class="gear-choice is-ability" data-keep="ab-2"/);
  assert.match(aoHtml, /class="gear-choice is-ability" data-keep="always-8"/);

  const expl = renderResultExplanations();
  assert.doesNotMatch(expl, /href="model-notes\.md"/);
  assert.match(expl, /href="https:\/\/github\.com\/DylanElo\/ffr-battle-companion\/blob\/main\/docs\/model-notes\.md"[^>]*target="_blank"/);

  const opt = renderOptimizer({
    catalog: { characters: [], visions: [], equipment: [], skills: [], passives: [], masterSkills: [], effects: [], enemies: [] },
    snapshot: { characters: [], resonances: [], party: [], inventory: [] },
    result: { results: [{ members: [{ characterId: 1001, equipment: {}, evaluation: { jointPassiveCoverage: { eligibleIds: [1], triedIds: [1], complete: true } } }] }] },
  });
  assert.doesNotMatch(opt, /href="model-notes\.md#damage-passive-search-coverage"/);
  assert.match(opt, /href="https:\/\/github\.com\/DylanElo\/ffr-battle-companion\/blob\/main\/docs\/model-notes\.md#damage-passive-search-coverage"/);

  const inc = incomingControls('deep', { incomingMode: 'fixed', incomingDamage: 100 }, true, false);
  assert.match(inc, /data-key="deep-incoming-mode"/);
  assert.match(inc, /data-key="deep-debuff-landed"/);
  assert.match(inc, /data-key="deep-incoming-damage"/);
  assert.match(inc, /data-key="deep-incoming-type"/);
});

test('Phase 0 picker scoping & constraintsStrip: filtering patches choices in-place and no-op clicks preserve ui.deep', () => {
  const abilities = [
    { id: 10, name: 'Fira', kind: 'active', cost: 10, text: 'Fire attack.' },
    { id: 11, name: 'Blizzara', kind: 'active', cost: 12, text: 'Ice attack.' },
    { id: 12, name: 'Thundara', kind: 'active', cost: 12, text: 'Thunder attack.' },
  ];
  const load = { used: 10, budget: 30, slots: 1, maxSlots: 3 };
  const pickerHtml = renderAbilityPicker({ abilities, equippedIds: [10], load, slotIndex: 0, filters: { q: '', kind: 'all', affordable: false } });
  assert.match(pickerHtml, /id="ability-picker-status"/);
  const filtered = renderAbilityChoices({ abilities, equippedIds: [10], load, slotIndex: 0, filters: { q: 'bliz', kind: 'all', affordable: false } });
  assert.equal(filtered.status, '1 of 2 available abilities');
  assert.doesNotMatch(filtered.choicesHtml, /Thundara/);
  assert.match(filtered.choicesHtml, /Blizzara/);

  const statusEl = { textContent: '' }, choicesEl = { innerHTML: '' }, emptyEl = { textContent: '', hidden: false };
  const listeners = new Map();
  let renders = 0, closed = 0;
  const elements = new Map([
    ['#slot-picker', { open: true }],
    ['#ability-picker-status', statusEl],
    ['#slot-picker .choices', choicesEl],
    ['#ability-picker-empty', emptyEl],
  ]);
  const ctx = vm.createContext({
    document: { addEventListener: (ev, fn) => listeners.set(ev, fn), getElementById: () => null },
    $: sel => elements.get(sel) || null,
    view: 'characters',
    hasSave: () => true,
    ui: { charId: 1001, openSlot: 'skill:0', abilityFilters: { q: '', kind: 'all', affordable: false }, reserve: true, deep: { busy: false, results: [{ score: 1 }] }, finder: {} },
    draft: { weaponId: 50, armorId: -1, visionId: -1, accessoryIds: [-1, -1], equippedSkillIds: [10, -1], locks: core.emptyLocks(2) },
    catalog: { characters: [], visions: [], equipment: [], skills: abilities, passives: [], masterSkills: [], effects: [], enemies: [] },
    snapshot: { characters: [{ id: 1001 }], inventory: [], resonances: [] },
    plans: {},
    goals: {},
    goalFor: () => ({ goals: ['damage'], assumedEffects: ['IntelligenceUp'], requirements: { minHp: 500, element: 'Fire', survive: true }, actionId: 10 }),
    setGoal: (id, patch) => { ctx.goals[id] = { ...ctx.goalFor(id), ...patch }; },
    index: { skills: new Map(abilities.map(a => [a.id, a])), passives: new Map(), masterSkills: new Map(), characters: new Map(), visions: new Map(), equipment: new Map() },
    renderAbilityChoices,
    learnedFor: () => ({ freeActiveIds: [], learnedActiveIds: [10, 11], maxSkillSlots: 2, skillBudget: 50 }),
    equippableAbilities: () => abilities,
    abilityLoad: () => load,
    canEquip: () => '',
    render() { renders++; },
    closePicker() { closed++; },
    cancelDeep() { ctx.ui.deep = null; },
    clearDraftCommand() { ctx.clearedCmd = true; },
    blockedByBuild: () => false,
    blockedByPartySearch: () => false,
    optimizerController: { state: { minHealers: 1, minProtectors: 0, fixedBuilds: {}, difficulty: 'Expert', mpPercent: 80 }, roster: () => ({ manualPartyIds: [1001], benchIds: [] }), clearConstraint() {}, invalidate() {}, isBusy: () => false },
    effectPlans: () => ({ 1001: ['IntelligenceUp'] }),
    name: (_, id) => `#${id}`,
    h: v => String(v ?? ''),
    C: core,
    scrollTo() {},
    toast() {},
    navigator: {},
  });
  vm.runInContext(appSource.slice(appSource.indexOf('function abilityOptions('), appSource.indexOf('function abilityPanel(')) + '\n' +
    appSource.slice(appSource.indexOf('function patchAbilityPicker('), appSource.indexOf('// ---------- resonances ----------')) + '\n' +
    appSource.slice(appSource.indexOf('function constraintsStrip('), appSource.indexOf('function party()')), ctx);
  const stripHtml = ctx.constraintsStrip('characters');
  assert.match(stripHtml, /Gear reserved by others/);
  assert.match(stripHtml, /1 assumed effect/);
  assert.match(stripHtml, /Min HP 500/);
  assert.match(stripHtml, /Element: Fire/);
  assert.match(stripHtml, /Must survive/);

  vm.runInContext(appSource.slice(appSource.indexOf("document.addEventListener('click', e => {"), appSource.indexOf('document.addEventListener(\'keydown\',')), ctx);
  vm.runInContext(appSource.slice(appSource.indexOf("document.addEventListener('input', e => {"), appSource.indexOf('const ready =')), ctx);

  // Typing in #ability-q patches choices in place WITHOUT calling full render()
  listeners.get('input')({ target: { id: 'ability-q', value: 'bliz' } });
  assert.equal(renders, 0, 'typing in #ability-q must patch choices in place without full render');
  assert.equal(statusEl.textContent, '1 of 2 available abilities');
  assert.match(choicesEl.innerHTML, /Blizzara/);

  // Clicking the already-equipped weapon/ability must NOT wipe ui.deep
  const clickBtn = dataset => {
    const t = { dataset, matches: () => false, hasAttribute: () => false, closest: sel => (sel === 'button, [data-enemy], [data-char], [data-kit]' ? t : null) };
    listeners.get('click')({ target: t });
  };
  clickBtn({ pickAbility: '10' });
  assert.equal(closed, 1);
  assert.ok(ctx.ui.deep, 'clicking already-equipped ability must not wipe ui.deep');
  ctx.ui.openSlot = 'weapon';
  clickBtn({ pickSlot: 'weapon', id: '50' });
  assert.equal(closed, 2);
  assert.ok(ctx.ui.deep, 'clicking already-equipped weapon must not wipe ui.deep');
});
