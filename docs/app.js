import { readSave, savedWithPlans, SAVE_CHANGED } from './save-io.js?v=13';
import {mergeInstalledCatalog} from './catalog-installed.js?v=4';
import {catalogCoverage, readInstalledCatalog, writeInstalledCatalog} from './catalog-storage.js?v=1';
import {createOptimizerController} from './optimizer-controller.js?v=96';
import {abilityList, alwaysOnList, moveDetails, gearExplanation, description} from './build-details.js?v=20';
import {shareCard, partyImage} from './share-image.js?v=12';
import {renderSlot, renderPicker, renderAbilityList, renderAbilityPicker, renderAbilityChoices} from './slot-ui.js?v=17';
import {equippableAbilities, abilityLoad, canEquip, validateAbilities, validatePlannedAbilities, dropUnavailable, withAbilities, learnedForBuild, applyBuildResult, retainedLocks, sameDraft, candidateActionRoute} from './abilities.js?v=13';
import {describeItem, describeAbility} from './piece-details.js?v=8';
import {readWorkspace, workspaceChoices, rememberWorkspace, revalidateWorkspace} from './workspace.js?v=10';
import {renderResultExplanations} from './result-explanations.js?v=14';
import {renderUnlockRecommendations, parameterReward} from './unlock-ui.js?v=15';
import {buildMetric,buildActionChoices,renderBuildRequest,renderRequirementChecks} from './build-goal-ui.js?v=8';
import {incomingControls, attackMatch, statusName} from './encounter-ui.js?v=9';
import {characterBattleSetup,characterEffectResult,scenarioDifference} from './battle-setup-ui.js?v=9';
import {encounterVariantLabels} from './encounter-labels.js?v=1';
import {commandCosts, defaultFinderState, FINDER_PRESETS, renderFinder} from './catalog-finder.js?v=10';
import * as wbUi from './workbench-ui.js?v=6';

const C = globalThis.Companion;
const $ = s => document.querySelector(s);
const h = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ELEMENTS = ['Fire', 'Ice', 'Wind', 'Earth', 'Thunder', 'Water', 'Light', 'Dark'];
const EMPTY = { inventory: [], characters: [], resonances: [], party: [] };
const VIEWS = [['party', 'Builder'], ['bosses', 'Bosses'], ['resonances', 'Resonances'], ['finder', 'Finder']];
const REPORT_URL = 'https://github.com/DylanElo/ffr-battle-companion/issues/new';

let goals = {};
const encounterIds = () => catalog.enemies.map(e => e.id);
const goalsKey = () => 'ffr-companion-goals:' + snapshot.source.sha256;
// Goals stay in this browser only; they are never written to the save.
// Until a fight is chosen for a character, it builds for the current fight: the selected party encounter.
const currentFight = () => optimizerController.against() === 'general' || !(Number(ui.enemyId) > 0) ? 'general' : Number(ui.enemyId);
const goalFor = charId => C.normalizeGoal(goals[charId] ?? {enemyId: currentFight()}, encounterIds());
function effectPlans() {
  const supported = new Set(globalThis.CompanionPassives.battleEffectOptions(catalog).map(effect => effect.status));
  const entries = recruited().map(member => [member.id, goalFor(member.id).assumedEffects.filter(status => supported.has(status))]);
  return Object.fromEntries(entries.filter(([, statuses]) => statuses.length));
}
function setGoal(charId, patch) {
  goals[charId] = { ...goalFor(charId), ...patch };
  try { localStorage.setItem(goalsKey(), JSON.stringify(goals)); } catch {}
}
let saveFile = null, catalog, index = {}, snapshot = EMPTY, plans = {}, draft = null, view = 'party', pending = null;
let builtInCatalog, installedRecord = null, catalogMessage = '', catalogBusy = false;
// enemyId is the Party page's boss, bossId the one browsed on Bosses; the Characters build target lives in goalFor(charId).
const ui = { kitId: 0, enemyQ: '', bossOnly: true, enemyId: 0, bossId: 0, perspective: 0, charId: 0,
  reserve: true, kitQ: '', ownedOnly: true, deep: null, openSlot: null, slotQ: '',
  abilityFilters: {q: '', kind: 'all', affordable: false}, transferOpen: false, transferHash: '', transferIssues: [], unlocks: null,
  finder: defaultFinderState() };

const NOUNS = { characters: 'character', visions: 'Resonance', equipment: 'item', skills: 'ability', passives: 'ability', masterSkills: 'ability', enemies: 'enemy' };
const name = (kind, id) => index[kind]?.get(Number(id))?.name ?? (Number(id) > 0 ? `Unknown ${NOUNS[kind] || 'entry'} #${id}` : 'Empty');
const owned = id => snapshot.resonances.find(r => r.id === Number(id));
const recruited = () => snapshot.characters.filter(C.joined).filter(c => index.characters.has(c.id));
const hasSave = () => snapshot !== EMPTY;
const el = (e, extra = '') => `<span class="el ${h(C.clean(e))}">${h(C.clean(e))}${extra}</span>`;
const statsText = item => Object.entries(item?.stats || {}).map(([k, v]) => `${C.statLabels[k] || k} ${v > 0 ? '+' : ''}${v}`).join(', ') || 'no stats';
const pretty = s => C.clean(s).replace('Sowrd', 'Sword').replace(/([a-z])([A-Z])/g, '$1 $2');
const opt = (value, text, selected) => `<option value="${h(value)}" ${selected ? 'selected' : ''}>${h(text)}</option>`;
// Portraits are the game's own face icons (img/), named unit<id>, summon<id> and mons<FaceIconId>.
let faces = {};

// The party picture's shape: the player's last choice, else square on a phone and wide elsewhere.
const PICTURE_KEY = 'ffr-companion-picture';
let picture = (() => {
  try { const saved = localStorage.getItem(PICTURE_KEY); if (['wide', 'square'].includes(saved)) return saved; } catch {}
  return matchMedia('(max-width: 560px)').matches ? 'square' : 'wide';
})();
function setPicture(shape) {
  picture = shape;
  try { localStorage.setItem(PICTURE_KEY, shape); } catch {}
}
const img = (file, size = '') => file ? `<img class="face ${size}" src="img/${file}.webp" alt="" width="128" height="128" decoding="async">` : '';
const enemyFace = (id, size) => img(faces[id], size);
const charFace = (id, size) => index.characters?.has(Number(id)) ? img(`unit${id}`, size) : '';
const visionFace = (id, size) => {
  const vision = index.visions?.get(Number(id));
  return vision && vision.portraitAvailable !== false ? img(`summon${id}`, size) : '';
};

function toast(text) {
  const t = $('#toast'); t.textContent = text; t.hidden = false;
  try { if (typeof t.showPopover === 'function' && !t.matches(':popover-open')) t.showPopover(); } catch {}
  clearTimeout(toast.timer); toast.timer = setTimeout(() => {
    try { if (typeof t.hidePopover === 'function' && t.matches(':popover-open')) t.hidePopover(); } catch {}
    t.hidden = true;
  }, 3000);
}
function error(text = '', report = '') {
  const box = $('#error');
  box.innerHTML = text ? `${h(text)}${report ? ` <a href="${h(`${REPORT_URL}?title=${encodeURIComponent(report)}`)}" target="_blank" rel="noopener">Report it</a>` : ''}` : '';
  box.hidden = !text;
}
// Messages written for players pass through; anything else is a save layout this version can't read yet.
const PLAYER_ERRORS = /not a FINAL FANTASY RESONANCE game save|integrity check|settings file/;
const WRONG_FILE = /not a FINAL FANTASY RESONANCE game save|settings file/;
const loadError = e => PLAYER_ERRORS.test(e.message)
  ? [e.message + (/not a FINAL FANTASY RESONANCE game save/.test(e.message) ? ` Pick a GameSaveData file from the numbered folder inside ${SAVE_DIR}.` : '')]
  : ['This save couldn’t be read. It may be from a newer version of the game.', `Save couldn't be read: ${e.message}`];

async function loadSave(file) {
  const request = ui.saveRead = Symbol();
  error();
  await ready;
  let parsed;
  try { parsed = await readSave(file); }
  catch (e) {
    if (ui.saveRead !== request) return;
    error(...loadError(e));
    // The folder help sits beside every load button; open it when the player picked the wrong file.
    if (WRONG_FILE.test(e.message)) for (const help of document.querySelectorAll('details.where')) help.open = true;
    return;
  }
  if (ui.saveRead !== request) return;
  $('#session-menu').open = false;
  loadSnapshot(parsed, file);
}

// Shared with the read-only desktop importer; the public site still reads uploaded files in the browser.
export function loadSnapshot(parsed, file = null) {
  if(parsed.schemaVersion!==1 || !parsed.source?.sha256 || !Array.isArray(parsed.characters) || !Array.isArray(parsed.inventory) || !Array.isArray(parsed.resonances) ||
      (parsed.party !== undefined && !Array.isArray(parsed.party)))throw new Error('Unsupported inventory snapshot.');
  const normalized = Array.isArray(parsed.party) ? parsed : { ...parsed, party: [] };
  optimizerController.cancel();cancelDeep();ui.deep=null;warmCandidate=null;pending=null;snapshot=normalized;saveFile=file;error();
  ui.saveRead = null; ui.saveDownloaded = false;
  ui.plansSessionOnly = false;
  ui.reserve = true; ui.handoff = null; ui.unlocks = null; ui.openSlot = null; ui.slotQ = '';
  ui.abilityFilters = { q: '', kind: 'all', affordable: false };
  ui.characterSearchMethod = 'standard'; ui.characterSearchMs = 0;
  if (typeof defaultFinderState === 'function') ui.finder = defaultFinderState();
  const stored = readWorkspace(browserStorage(), snapshot.source.sha256);
  // Restoring a plan must not discard gear sharing chosen before reload; the editor shows reservation conflicts.
  restorePlans(stored);
  const choices = workspaceChoices(browserStorage(), snapshot.source.sha256);
  ui.transferHash = choices[0]?.hash || '';
  // The game saves to a new file often. A save never opened here starts from the save used most recently.
  ui.carried = null;
  const fresh = !Object.keys(stored.plans).length && !Object.keys(stored.goals).length;
  if (fresh && choices.length) carryWorkspace(choices[0]);
  ui.transferOpen = !Object.keys(plans).length && !Object.keys(goals).length && choices.length > 0;
  rememberWorkspace(browserStorage(), snapshot.source);
  const people = recruited(), first = snapshot.party.find(id => people.some(c => c.id === id)) ?? people[0]?.id ?? 0;
  ui.charId = ui.perspective = first; ui.ownedOnly = true;
  ui.enemyId = ui.bossId = suggestedBoss()?.id ?? ui.enemyId; ui.fightChosen = false; ui.bossOnly = true;
  if (view !== 'characters') view = 'party';
  setDraft();
  render();
  if (!ui.plansSessionOnly) toast(`Loaded ${snapshot.source.fileName}.${ui.carried ? ` Carried plans from ${ui.carried.fileName}.` : ''}`);
}

function restorePlans(stored) {
  const restored = revalidateWorkspace(stored,
    {catalog, snapshot, indexes: index, stats: globalThis.CompanionStats, core: C, reserve: false});
  plans = restored.plans; goals = restored.goals; ui.transferIssues = restored.issues;
  const missingFromCatalog = raw => !!raw && typeof raw === 'object' && (
    (Number(raw.visionId) > 0 && index?.visions && !index.visions.has(Number(raw.visionId))) ||
    (index?.equipment && [raw.weaponId, raw.armorId, ...(Array.isArray(raw.accessoryIds) ? raw.accessoryIds : [])].some(id => Number(id) > 0 && !index.equipment.has(Number(id)))) ||
    (index?.skills && Array.isArray(raw.equippedSkillIds) && raw.equippedSkillIds.some(id => Number(id) > 0 && !index.skills.has(Number(id)) && !index.passives?.has(Number(id)) && !index.masterSkills?.has(Number(id))))
  );
  // Installing the matching game data can make a formerly unavailable plan usable again, while permanently sold/broken items should not linger.
  ui.unavailablePlans = Object.fromEntries(Object.entries(stored.plans).filter(([id, raw]) => !Object.hasOwn(plans, id) && missingFromCatalog(raw)));
}

function storePlans() {
  for (const id of Object.keys(plans)) delete ui.unavailablePlans[id];
  ui.saveDownloaded = false;
  // Once the player changes plans, undoing the carry would undo their work too.
  ui.carried = null;
  const stripRoute = plan => {
    if (!plan || typeof plan !== 'object' || !Object.hasOwn(plan, 'actionRoute')) return plan;
    const { actionRoute, ...rest } = plan;
    return rest;
  };
  const payload = Object.fromEntries(Object.entries({ ...ui.unavailablePlans, ...plans }).map(([id, p]) => [id, stripRoute(p)]));
  try {
    localStorage.setItem('ffr-companion-plans:' + snapshot.source.sha256, JSON.stringify(payload));
    ui.plansSessionOnly = false;
    return true;
  } catch {
    ui.plansSessionOnly = true;
    toast('Plan changes are held for this session. Export them (Gear sharing & export) before closing, or retry saving.');
    return false;
  }
}
function browserStorage() { try { return localStorage; } catch { return null; } }

function transferWorkspace() {
  const source = workspaceChoices(browserStorage(), snapshot.source.sha256).find(w => w.hash === ui.transferHash);
  if (!source) { toast('Choose an earlier save workspace.'); return; }
  mergeWorkspace(readWorkspace(browserStorage(), source.hash), `Carried plans from ${source.fileName}.`);
}

// Exported plans name each character; newer exports also record its id. Plans are checked against this save
// exactly like a carried workspace, and plans already kept here win.
async function importPlans(file) {
  let content;
  try { content = JSON.parse(await file.text()); }
  catch { toast('Choose a plans file exported from this site.'); return; }
  const entries = Array.isArray(content?.plans) ? content.plans : [], people = recruited(), incoming = {};
  let skipped = 0;
  for (const entry of entries) {
    const byId = Number(entry?.characterId);
    const person = people.find(c => byId ? c.id === byId : name('characters', c.id) === entry?.character);
    if (person && entry.ids && typeof entry.ids === 'object' && !Array.isArray(entry.ids)) incoming[person.id] = entry.ids;
    else skipped++;
  }
  if (!Object.keys(incoming).length) {
    toast(entries.length ? 'None of the plans in that file are for characters in this save.' : 'That file has no exported plans.');
    return;
  }
  const note = skipped ? ` ${skipped} ${skipped === 1 ? 'plan was' : 'plans were'} for characters not in this save.` : '';
  mergeWorkspace({plans: incoming, goals: {}}, `Imported plans from ${file.name}.${note}`);
}

// Plans and goals from an earlier save, checked against this one. Plans that no longer fit are listed for review;
// the earlier save keeps everything. Returns whether anything was carried.
function carryWorkspace(source) {
  const merged = revalidateWorkspace(readWorkspace(browserStorage(), source.hash),
    {catalog, snapshot, indexes: index, stats: globalThis.CompanionStats, core: C, reserve: ui.reserve});
  ui.transferIssues = merged.issues;
  if (!Object.keys(merged.plans).length && !Object.keys(merged.goals).length) return false;
  plans = merged.plans; goals = merged.goals;
  storePlans();
  try { localStorage.setItem(goalsKey(), JSON.stringify(goals)); } catch {}
  ui.carried = {fileName: source.fileName, updatedAt: source.updatedAt, plans: Object.keys(plans).length, goals: Object.keys(goals).length};
  return true;
}
function undoCarry() {
  cancelDeep(); ui.deep = null;
  plans = {}; goals = {}; ui.transferIssues = [];
  storePlans();
  try { localStorage.setItem(goalsKey(), JSON.stringify(goals)); } catch {}
  ui.transferOpen = true;
  setDraft();
}

function mergeWorkspace(incoming, done) {
  const saved = snapshot.characters.find(c => c.id === ui.charId);
  const kept = plans[ui.charId] || saved?.equipment;
  const dirtyDraft = draft && kept && !sameDraft(draft, kept, saved);
  const edited = dirtyDraft ? structuredClone(draft) : null;
  const priorIssues = ui.transferIssues || [];
  // Existing character plans win; copying never discards work already kept in this workspace.
  const merged = revalidateWorkspace({plans: {...incoming.plans, ...plans}, goals: {...incoming.goals, ...goals}},
    {catalog, snapshot, indexes: index, stats: globalThis.CompanionStats, core: C, reserve: ui.reserve, protectedPlanIds:Object.keys(plans)});
  const mergedIssueChars = new Set(merged.issues.map(i => i.characterId));
  const preservedIssues = priorIssues.filter(issue => !Object.hasOwn(merged.plans, issue.characterId) && !mergedIssueChars.has(issue.characterId));
  ui.transferIssues = [...preservedIssues, ...merged.issues];
  const hasNew=Object.keys(merged.plans).some(id=>!Object.hasOwn(plans,id)) || Object.keys(merged.goals).some(id=>!Object.hasOwn(goals,id));
  if (Object.keys(plans).some(id=>!Object.hasOwn(merged.plans,id)) || (merged.issues.length && !hasNew)) {
    render(); toast('These plans would conflict with a current plan. Your workspace is unchanged.'); return;
  }
  cancelDeep(); ui.deep = null;
  plans = {...merged.plans,...plans}; goals = {...merged.goals,...goals};
  ui.transferOpen = false;
  const storedPlans = storePlans(); let storedGoals = true;
  try { localStorage.setItem(goalsKey(), JSON.stringify(goals)); } catch { storedGoals = false; }
  setDraft(); if (edited) draft = edited; render();
  toast(storedPlans && storedGoals ? `${done} ${ui.transferIssues.length ? 'Review the conflicts below.' : 'All plans fit this save.'}`
    : 'Plans copied for this session. Browser storage failed; export plans to keep them.');
}

function workspacePanel() {
  const choices = workspaceChoices(browserStorage(), snapshot.source.sha256), carried = ui.carried;
  const what = carried && [carried.plans && `${carried.plans} ${carried.plans === 1 ? 'plan' : 'plans'}`, carried.goals && 'build settings'].filter(Boolean).join(' and ');
  const when = carried?.updatedAt ? ` (${new Date(carried.updatedAt).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'})})` : '';
  return `${carried ? `<section class="carried-plans" role="status"><p>Carried ${h(what)} from <b>${h(carried.fileName)}</b>${h(when)}, checked against this save.</p>
    <div class="toolbar"><button type="button" class="ghost small" data-undo-carry${ui.deep?.busy ? ' disabled' : ''}>Undo</button><span class="dim small">or copy from another save below</span></div></section>` : ''}${choices.length ? `<details class="workspace-transfer" id="workspace-transfer-panel" ${ui.transferOpen ? 'open' : ''}>
    <summary>Continue plans from another save</summary>
    <p class="dim small">Choose a workspace from the same playthrough. Valid plans and goals are copied into this save’s workspace; the original stays available.</p>
    <label>Earlier workspace<select id="workspace-source">${choices.map(w => opt(w.hash, `${w.fileName}${w.updatedAt ? ' · ' + new Date(w.updatedAt).toLocaleString() : ''}`, w.hash === ui.transferHash)).join('')}</select></label>
    <p class="dim small">Current character plans and goals are kept. Gear, Resonances and abilities are checked against this save before use.</p>
    <button type="button" id="workspace-transfer"${ui.deep?.busy ? ' disabled' : ''}>Copy valid plans and goals</button>
  </details>` : ''}${ui.transferIssues.length ? `<section class="transfer-issues" role="status"><h3>Plans needing review</h3><ul>${ui.transferIssues.map(issue => `<li>${h(name('characters', issue.characterId))}: ${h(issue.reason)}</li>`).join('')}</ul><p class="dim small">Rejected plans remain in their original workspace.</p></section>` : ''}`;
}
function setDraft(explicitBuild) {
  const saved = snapshot.characters.find(c => c.id === ui.charId);
  const held = !explicitBuild && optimizerController.getFixedBuild(ui.charId);
  const build = explicitBuild || held || plans[ui.charId] || saved?.equipment;
  draft = build ? C.withLocks(withAbilities(build, saved), build.accessoryIds.length) : null;
  if (draft) {
    if (held && !held.locks && plans[ui.charId]) draft.locks=retainedLocks(plans[ui.charId],draft);
    if (draft.actionId) { draft.recommendedActionId=draft.actionId; delete draft.actionId; }
    draft.equippedSkillIds = [...(build.equippedSkillIds ?? saved?.equippedSkillIds ?? [])];
    for (const slot of ['vision', 'weapon', 'armor']) if (!(Number(draft[slot + 'Id']) > 0)) draft.locks[slot] = false;
    draft.locks.accessories = draft.accessoryIds.map((id, i) => Number(id) > 0 && !!draft.locks.accessories[i]);
  }
  ui.openSlot = null;
  ui.slotQ = '';
  ui.abilityFilters = {q: '', kind: 'all', affordable: false};
}

// ---------- shared bits ----------

// The game's own field values ("Physic", "Single", "Group") read as one enemy, all allies and so on.
const SKILL_TARGETS = {Self: 'self', Single: ['one enemy', 'one ally'], Group: ['all enemies', 'all allies'], All: ['all enemies', 'all allies'],
  Random: ['random enemies', 'random allies'], SingleAndGroup: ['one or all enemies', 'one or all allies']};
const skillTarget = s => { const t = SKILL_TARGETS[C.clean(s.target)]; return Array.isArray(t) ? t[C.clean(s.relation) === 'Enemies' ? 0 : 1] : t || C.clean(s.target); };
const damageKind = type => ({Physic: 'physical', Magic: 'magic'})[C.clean(type)] || '';
const skillMeta = s => [damageKind(s.dmgType), C.clean(s.element) !== 'None' && C.clean(s.element), skillTarget(s),
  ...commandCosts(s, catalog.skillRules), s.mag && `power ${s.mag}`].filter(Boolean).join(', ');
function skillItem(s, got = false) {
  if (!s) return '';
  const meta = skillMeta(s);
  return `<li class="${got ? 'got' : ''}"><b>${h(s.name)}</b> ${meta ? `<span class="meta">${h(meta)}</span>` : ''}${s.desc ? `<p>${h(description(s,index))}</p>` : ''}</li>`;
}
// Awakening and Sync rewards: abilities, Spirits and permanent stat gains, named as the player sees them.
const GRANT_TABLES = {ActiveSkill: 'skills', PassiveSkill: 'passives', MasterSkill: 'masterSkills'};
const grantName = r => r.type === 'BaseParameter' ? parameterReward(r, globalThis.CompanionStats.parameterNames)
  : GRANT_TABLES[r.type] ? name(GRANT_TABLES[r.type], r.id) : `${r.type} #${r.id}`;
const grantDesc = r => GRANT_TABLES[r.type] ? description(index[GRANT_TABLES[r.type]].get(r.id), index) : '';
const perspectivePicker = id => `<label class="check">Mastery for <select id="${id}">${recruited().map(c => opt(c.id, name('characters', c.id), c.id === ui.perspective)).join('')}</select></label>`;
// Browsers can't open a folder by path, so show it with a Copy button. Keep the plain file input:
// Chrome's showOpenFilePicker refuses AppData ("contains system files"), which is where saves live.
const SAVE_DIR = '%LOCALAPPDATA%\\FFRS\\Steam';
const whereHelp = `<details class="where"><summary>Where is my save?</summary><div>
  <p>Click <b>Copy</b>, then in the file window paste into the address bar at the top and press Enter:</p>
  <div class="path"><code>${SAVE_DIR}</code><button type="button" data-copy-path>Copy</button></div>
  <p class="dim small">Open the numbered folder inside and pick a <b>GameSaveData</b> file. The most recently modified one is your latest save. Next time, the file window usually reopens in this folder.</p>
</div></details>`;


// ---------- next fight: the home page once a save is loaded ----------

// The first boss at or above the party's average level, so the page opens on the fight ahead, not the first one.
function partyLevel(memberIds = snapshot.party) {
  const levels = memberIds.filter(id => id > 0).map(id => { try { return globalThis.CompanionStats.characterStats(catalog, snapshot, id, snapshot.characters.find(c => c.id === id)?.equipment).level; } catch { return NaN; } }).filter(Number.isFinite);
  return levels.length ? Math.round(levels.reduce((a, b) => a + b, 0) / levels.length) : 1;
}
function suggestedBoss(memberIds) {
  const level = partyLevel(memberIds), bosses = catalog.enemies.filter(e => e.isBoss).sort((a, b) => a.level - b.level);
  return bosses.find(e => e.level >= level) ?? bosses.at(-1);
}

// Separate native units can have the same English name and level, even in the same fight.
let variantDetails = new Map();
function indexEncounterVariants(enemies) { variantDetails = encounterVariantLabels(enemies); }
const fightName = id => [name('enemies', id), variantDetails.get(Number(id))].filter(Boolean).join(' · ');
function encounterLevel(enemy) {
  return ['Lv ' + enemy.level, variantDetails.get(enemy.id)].filter(Boolean).join(' · ');
}
// Level, then name, then variant (Form 1 before Form 2), so a boss's forms read in order.
const byEncounter = (a, b) => a.level - b.level || a.name.localeCompare(b.name)
  || (variantDetails.get(a.id) || '').localeCompare(variantDetails.get(b.id) || '', 'en', {numeric: true}) || a.id - b.id;

function welcome() {
  return `<section class="builder-welcome">
    <div class="welcome-portraits" aria-hidden="true">${catalog.characters.slice(0, 4).map(c => charFace(c.id, 'md')).join('')}</div>
    <h1>Build your party</h1>
    <p>Choose who fights and who sits on the bench. Build their loadouts with the gear, abilities and Resonances in your save.</p>
    <div class="toolbar"><label class="load"><input type="file" accept=".sav" data-pick><span>Load your save</span></label>${whereHelp}</div>
    <p class="welcome-local">Your save stays in this browser.</p>
    <div class="welcome-browse"><button type="button" class="ghost" data-view="bosses">Browse bosses</button><button type="button" class="ghost" data-view="finder">Find gear &amp; abilities</button></div>
  </section>`;
}

function constraintsStrip(mode = 'party') {
  if (!hasSave()) return '';
  const chips = [];
  const pill = (key, label, active = true, clearLabel = '') =>
    `<span class="constraint-pill${active ? ' is-active' : ''}"><span>${h(label)}</span>${clearLabel ? `<button type="button" data-clear-constraint="${h(key)}" aria-label="${h(clearLabel)}">✕</button>` : ''}</span>`;
  if (ui.reserve) chips.push(pill('reserve', 'Gear reserved by others', true, 'Disable gear reservation'));
  else chips.push(pill('reserve', 'Can borrow others’ gear', false, 'Enable gear reservation'));
  if (mode === 'party') {
    const s = optimizerController.state || {};
    const keptCount = Object.keys(s.fixedBuilds || {}).length;
    if (keptCount) chips.push(pill('party-kept', `${keptCount} kept build${keptCount === 1 ? '' : 's'}`, true, 'Clear kept builds'));
    const roster = optimizerController.roster();
    const inParty = new Set([...(roster.manualPartyIds || []), ...(roster.benchIds || [])]);
    const outsideCount = Object.keys(plans).filter(id => !inParty.has(Number(id))).length;
    if (outsideCount) chips.push(pill('outside-plans', `${outsideCount} outside plan${outsideCount === 1 ? '' : 's'} locking gear`, true, 'View Characters to release outside plans'));
    const reqFx = Object.values(effectPlans()).reduce((n, list) => n + list.length, 0);
    if (reqFx) chips.push(pill('party-effects', `${reqFx} requested effect${reqFx === 1 ? '' : 's'}`, true, ''));
    const roles = [s.minHealers ? 'Healer' : '', s.minProtectors ? 'Protector' : ''].filter(Boolean);
    if (roles.length) chips.push(pill('party-roles', `Require ${roles.join(' + ')}`, true, 'Clear required roles'));
    const diffs = [];
    if (s.difficulty && s.difficulty !== 'save') diffs.push(s.difficulty);
    if (Number.isFinite(Number(s.mpPercent)) && Number(s.mpPercent) < 100) diffs.push(`${s.mpPercent}% MP`);
    if (s.broken) diffs.push('Broken');
    if (s.critical) diffs.push('Crits');
    if (s.incomingMode === 'fixed' && Number(s.incomingDamage) > 0) diffs.push(`Fixed ${Number(s.incomingDamage).toLocaleString()} hit`);
    if (s.debuffOutcome === 'landed') diffs.push('Debuffs land');
    if (diffs.length) chips.push(pill('party-scenario', diffs.join(' · '), true, 'Reset party battle assumptions'));
    // "Optimize [selected]" enforces that character's own goals: show them here, clearable.
    const wbId = optimizerController.selectedWorkbenchChar?.();
    if (wbId) {
      const g = goalFor(wbId), who = name('characters', wbId);
      if (g.assumedEffects?.length) chips.push(pill('wb-char-assumed', `${who}: ${g.assumedEffects.length} assumed effect${g.assumedEffects.length === 1 ? '' : 's'}`, true, `Clear ${who}'s assumed effects`));
      if (g.actionId > 0) chips.push(pill('wb-char-action', `${who}: pinned ${name('skills', g.actionId)}`, true, `Clear ${who}'s pinned action`));
      if (Number(g.requirements?.minHp) > 0) chips.push(pill('wb-char-minHp', `${who}: min HP ${Number(g.requirements.minHp).toLocaleString()}`, true, `Clear ${who}'s Min HP`));
      if (g.requirements?.element) chips.push(pill('wb-char-element', `${who}: ${g.requirements.element}`, true, `Clear ${who}'s element filter`));
      if (g.requirements?.survive) chips.push(pill('wb-char-survive', `${who}: must survive`, true, `Clear ${who}'s survival requirement`));
    }
  } else if (ui.charId) {
    const g = goalFor(ui.charId);
    const lockCount = draft ? [draft.locks?.vision, draft.locks?.weapon, draft.locks?.armor, ...(draft.locks?.accessories || []), ...(draft.locks?.skillIds || []).map(() => true)].filter(Boolean).length : 0;
    if (lockCount) chips.push(pill('char-locks', `${lockCount} locked piece${lockCount === 1 ? '' : 's'}`, true, 'Clear locks on this draft'));
    if (g.assumedEffects?.length) chips.push(pill('char-assumed', `${g.assumedEffects.length} assumed effect${g.assumedEffects.length === 1 ? '' : 's'}`, true, 'Clear assumed effects'));
    if (g.actionId > 0) chips.push(pill('char-action', `Pinned: ${name('skills', g.actionId)}`, true, 'Clear pinned action'));
    if (Number(g.requirements?.minHp) > 0) chips.push(pill('char-minHp', `Min HP ${Number(g.requirements.minHp).toLocaleString()}`, true, 'Clear Min HP'));
    if (g.requirements?.element) chips.push(pill('char-element', `Element: ${g.requirements.element}`, true, 'Clear element filter'));
    if (g.requirements?.survive) chips.push(pill('char-survive', 'Must survive', true, 'Clear survival requirement'));
  }
  return `<div class="constraints-strip" role="region" aria-label="Active search constraints"><span class="constraints-strip-label">Constraints:</span>${chips.join('')}</div>`;
}

function party() {
  if (!hasSave()) return welcome();
  const {manualPartyIds} = optimizerController.roster();
  optimizerController.setEnemy(ui.enemyId);
  const notice=ui.handoff?.saveHash===snapshot.source.sha256 && optimizerController.getFixedBuild(ui.handoff.characterId) ? teamForecastNote(ui.handoff.goal) : '';
  return `${optimizerController.render({ fixedAgainst: true, picture, workbench: true })}
    ${notice?`<p class="note">${h(name('characters',ui.handoff.characterId))}’s kept build. ${h(notice)}</p>`:''}
    ${ui.carried || ui.transferIssues.length ? workspacePanel() : ''}`;
}

// ---------- bosses: weaknesses and what you own that hits them ----------

function bosses() {
  const q = ui.enemyQ.trim().toLowerCase();
  const list = catalog.enemies.filter(e => (!ui.bossOnly || e.isBoss) && `${e.name} ${e.id}`.toLowerCase().includes(q))
    .sort(byEncounter);
  if (!list.some(e => e.id === ui.bossId)) ui.bossId = list[0]?.id ?? 0;
  const enemy = index.enemies.get(ui.bossId);
  const weakOf = e => enemyRes(e).filter(([, r]) => r === 'Weakness').map(([x]) => x);
  const enemyWeak = enemy ? weakOf(enemy) : [];
  return `<h1 class="visually-hidden">Bosses</h1><div class="split">
    <section class="window" aria-label="Choose an enemy">
      <input type="search" id="enemy-q" data-key="enemy-q" placeholder="Search enemies" value="${h(ui.enemyQ)}" aria-label="Search enemies">
      <label class="check"><input type="checkbox" id="boss-only" ${ui.bossOnly ? 'checked' : ''}> Bosses only</label>
      <ul class="pick" role="listbox" aria-label="Enemies">${list.map(e => {
        const weak = weakOf(e), tags = weak.length ? `<span class="boss-weak"><span class="visually-hidden">, weak to </span>${weak.map(x => `<span class="el mini ${h(x)}">${h(x)}</span>`).join('<span class="visually-hidden"> and </span>')}<span class="visually-hidden">,</span></span>` : '';
        return `<li role="option" tabindex="${e.id === ui.bossId ? 0 : -1}" data-enemy="${e.id}" data-key="e${e.id}" aria-selected="${e.id === ui.bossId}">${enemyFace(e.id, 'sm')}<span>${h(e.name)}${variantDetails.has(e.id) ? `<small>${h(variantDetails.get(e.id))}</small>` : ''}${tags}</span><small>Lv ${e.level}</small></li>`;
      }).join('') || '<li class="dim">No enemies match.</li>'}</ul>
    </section>
    ${enemy ? `<div class="stack" id="selection-detail">
      <section class="window">${bossCard(enemy)}
        <div class="toolbar">${hasSave() ? `<button type="button" class="primary" data-party-for="${enemy.id}">Build for ${h(enemy.name)}</button>
          <button type="button" data-character-for="${enemy.id}">Build ${h(name('characters', ui.perspective))} for this fight</button>` : ''}
          ${enemyWeak.length ? `<button type="button" class="ghost" data-find-elements="${h(enemyWeak.join(','))}">Find ${h(enemyWeak.join(' / '))} gear & skills</button>` : ''}</div></section>
      <section class="window">${fightDetails(enemy)}</section>
    </div>` : '<section class="window" id="selection-detail"><p class="dim">No enemy selected.</p></section>'}
  </div>`;
}

function inspectBoss(id) {
  const enemy = index.enemies.get(id);
  if (!enemy) return;
  if (!enemy.isBoss) ui.bossOnly = false;
  if (!`${enemy.name} ${enemy.id}`.toLowerCase().includes(ui.enemyQ.trim().toLowerCase())) ui.enemyQ = '';
  ui.bossId = id;
  view = 'bosses';
  scrollTo({top: 0});
}

const enemyRes = enemy => Object.entries(enemy.resistances || {}).map(([e, r]) => [C.clean(e), C.clean(r)]);

function bossCard(enemy) {
  const res = enemyRes(enemy), weak = res.filter(([, r]) => r === 'Weakness').map(([e]) => e);
  const resist = res.filter(([, r]) => r !== 'None' && r !== 'Weakness');
  const threats = [...new Set(enemy.skillIds.map(id => index.skills.get(id)).filter(Boolean).map(s => C.clean(s.element)).filter(e => ELEMENTS.includes(e)))];
  const stats = Object.entries(enemy.stats || {}).filter(([k]) => ['MaxHitPoint', 'Attack', 'Intelligence', 'Defence', 'Mind', 'MaxBreakPoint'].includes(k))
    .map(([k, v]) => `<span>${h(k === 'MaxBreakPoint' ? 'Break' : C.statLabels[k] || k)}<b>${v.toLocaleString()}</b></span>`).join('');
  return `<div class="hero">${enemyFace(enemy.id, 'lg')}<div>
    <h2>${h(enemy.name)}</h2>
    <p class="sub">Level ${enemy.level}${enemy.isBoss ? ', boss' : ''}${variantDetails.has(enemy.id) ? ' · ' + h(variantDetails.get(enemy.id)) : ''}</p>
    <div class="weak-line">
      <span>Weak to</span><div class="els">${weak.map(e => el(e)).join('') || '<span class="dim">Nothing</span>'}</div>
      ${resist.length ? `<span>Resists</span><div class="els">${resist.map(([e, r]) => el(e, ` <span class="dim">${h(r)}</span>`)).join('')}</div>` : ''}
      ${threats.length ? `<span>Attacks with</span><div class="els">${threats.map(e => el(e)).join('')}</div>` : ''}
    </div>
    <div class="statline">${stats}</div>
    ${enemy.traitDescriptions?.length ? `<details data-keep="boss-libra-${enemy.id}"><summary>Libra notes</summary><ul>${enemy.traitDescriptions.map(text => `<li>${h(text)}</li>`).join('')}</ul></details>` : ''}
  </div></div>`;
}

// What helps against this enemy, what it resists and what it uses, in one panel.
function fightDetails(enemy) {
  const weak = enemyRes(enemy).filter(([, r]) => r === 'Weakness').map(([e]) => e);
  const actions = enemy.skillIds.map(id => index.skills.get(id)).filter(Boolean);
  const statuses = Object.entries(enemy.statusResistances || {});
  let matches;
  if (hasSave()) {
    const rows = C.encounterOptions(catalog, snapshot, enemy, ui.perspective).filter(r => r.matches.length);
    matches = `<div class="row-head"><p class="dim small">Your Resonances with unlocked skills it’s weak to.</p>${perspectivePicker('perspective')}</div>
      <ul class="rows">${rows.map(r => `<li class="match">${visionFace(r.vision.id, 'md')}
        <div class="row-head"><h4>${h(r.vision.name)}</h4><span class="dim small">${h(r.vision.roles.join(', '))}</span></div>
        <p class="good small">${h(r.matches.map(s => s.name).join(', '))}</p>
        <div><button type="button" class="ghost" data-plan="${r.vision.id}">Build ${h(name('characters', ui.perspective))} around ${h(r.vision.name)}</button></div>
      </li>`).join('') || `<li class="dim">${weak.length ? 'None of your unlocked skills hit its weakness yet.' : 'It has no elemental weakness.'}</li>`}</ul>`;
  } else {
    const hitters = catalog.visions.filter(v => v.skillIds.some(id => {
      const s = index.skills.get(id); return s && weak.includes(C.clean(s.element)) && Number(s.mag) > 0 && s.relation === 'Enemies';
    }));
    matches = hitters.length ? `<ul class="gallery inline">${hitters.map(v => `<li data-kit="${v.id}" tabindex="0">${visionFace(v.id)}${h(v.name)}</li>`).join('')}</ul>`
      : `<p class="dim">${weak.length ? 'No Resonance has skills of that element.' : 'It has no elemental weakness.'}</p>`;
  }
  return `<h3 class="fight-section">Resonances for this fight</h3>${matches}
    <h3 class="fight-section">Status resistances</h3>${statuses.length
      ? `<p class="dim small">Out of 100. At 0 an ailment or debuff isn’t resisted; at 100 it never lands. Forecasts count partly resisted ones only when “Assume resistible debuffs land” is on.</p>
        <div class="statline">${statuses.map(([k, v]) => `<span>${h(statusName(k))}<b>${Number(v) >= 100 ? 'Immune' : h(v)}</b></span>`).join('')}</div>` : '<p class="dim">No status data.</p>'}
    <details class="fight-skills" data-keep="boss-skills" open><summary>Its skills (${actions.length})</summary>
      <ul class="skills">${actions.map(s => skillItem(s)).join('') || '<li class="dim">No known skills.</li>'}</ul></details>`;
}

// ---------- gear ----------

// Everything the character can use with the planned Resonance: their own abilities, level and sync
// unlocks, and the Resonance's grants (same source the party optimizer uses).
// The ability pool and AP budget for the draft's gear with the given Resonance.
function learnedFor(visionId) {
  try { return learnedForBuild(globalThis.CompanionStats, catalog, snapshot, ui.charId, { ...draft, visionId }); } catch { return null; }
}
function draftAbilityIssue() {
  try { return validatePlannedAbilities(globalThis.CompanionStats, catalog, snapshot, ui.charId, draft, index); }
  catch { return 'Abilities could not be validated for this build.'; }
}
function usableSkills(visionId) {
  try {
    const l = globalThis.CompanionStats.learned(catalog, snapshot, ui.charId, visionId);
    return [...new Set([...l.freeActiveIds, ...l.learnedActiveIds])].map(id => index.skills.get(id)).filter(Boolean);
  } catch { return []; }
}

// Same rule as validPlan: one Resonance per character, counting others' plans and (if reserving) their saved gear.
function takenVisions() {
  return C.takenVisions(snapshot,ui.charId,plans,ui.reserve);
}

// Full search: the party engine for one character against one enemy (Resonance, gear, attack,
// abilities and passives), scored on predicted damage or stagger. Runs in the search worker.
let deepWorker = null, deepRun = 0, deepStop = null;
let warmSingleWorker = null, warmSingleToken = null, warmUnlockWorker = null, warmUnlockToken = null, nextCatalogToken = 1;
const catalogTokens = new WeakMap();
function workerCatalogToken(cat) {
  if (!cat || typeof cat !== 'object') return null;
  if (!catalogTokens.has(cat)) catalogTokens.set(cat, nextCatalogToken++);
  return catalogTokens.get(cat);
}
let warmCandidate = null;
let deepDeadline = null, deepClock = null;
const characterGearBudget = 5000, gearTrialsPerVision = 250;
const characterSearchLimits = new Map([[0,'No time limit'],[30000,'30 seconds'],[120000,'2 minutes']]);
const characterSearchMs = () => characterSearchLimits.has(ui.characterSearchMs) ? ui.characterSearchMs : 0;
function buildTimeText(search) {
  const elapsed = Math.floor((Date.now()-search.startedAt)/1000);
  return search.limitMs ? `${elapsed}s of ${search.limitMs/1000}s` : `${elapsed}s elapsed`;
}
function exhaustiveCount(value) {
  const raw = String(value ?? 0).trim();
  if (/^-?\d+$/.test(raw)) return BigInt(raw).toLocaleString();
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n).toLocaleString() : '0';
}
function exhaustiveMissing(coverage) {
  return [['eligible Resonances',coverage.missingVisionIds],['other Resonances with unknown Sync bonuses',coverage.missingSyncVisionIds?.filter(id=>!coverage.missingVisionIds?.includes(id))],['equipment items',coverage.missingEquipmentIds],['abilities',coverage.missingAbilityIds]]
    .filter(([,ids])=>ids?.length).map(([label,ids])=>`${ids.length} ${label} (${ids.map(id=>'#'+id).join(', ')})`).join(' · ');
}
function exhaustiveCoverageHtml(scope) {
  if(!scope)return '';
  const layouts=exhaustiveCount(scope.gearEvaluations)+(scope.totalGearLayouts==null?'':' of '+exhaustiveCount(scope.totalGearLayouts));
  const counts=[layouts+' gear and Resonance layouts '+(scope.completed?'checked':'started'),
    exhaustiveCount(scope.loadoutEvaluations)+' ability loadouts finished'];
  if(scope.actionEvaluations!=null)counts.push(exhaustiveCount(scope.actionEvaluations)+' command sequences checked in finished loadouts');
  const current=!scope.completed && scope.detail?.checked!=null
    ? ' The current loadout reached '+exhaustiveCount(scope.detail.checked)+(String(scope.detail.checked)==='1'?' command sequence.':' command sequences.') : '';
  const missing=exhaustiveMissing(scope);
  const coverageNote=scope.completed && scope.coverageComplete===false ? ' Coverage gaps are listed below.' : '';
  return `<p class="dim small">${scope.completed?'Exhaustive search completed for the loaded catalog.':'Exhaustive search incomplete.'}${coverageNote} ${counts.join(' · ')}.${current}</p>
    ${scope.actionScope?`<details data-keep="ex-scope"><summary>Which command choices were compared?</summary><p>${h(scope.actionScope)}</p></details>`:''}
    ${missing?`<p class="note">Missing catalog entries · ${h(missing)}. These fall outside this result.</p>`:''}
    ${scope.excludedPolicies?.length?`<details data-keep="ex-excluded" open><summary>Command interactions outside the model</summary><ul>${scope.excludedPolicies.map(reason=>`<li>${h(reason)}</li>`).join('')}</ul></details>`:''}
    ${scope.unclassifiedInventoryIds?.length?`<details data-keep="ex-unclassified"><summary>Unknown inventory entries (${scope.unclassifiedInventoryIds.length})</summary><p>The loaded catalog could not identify the item type for ${h(scope.unclassifiedInventoryIds.map(id=>'#'+id).join(', '))}. Any equipment among these entries falls outside the comparison.</p></details>`:''}`;
}
function draftCommandRoute(member,build) {
  if(!member?.evaluation?.turn)return null;
  const gear=member.equipment, evaluation=member.evaluation;
  const sameIds=(a,b)=>Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((id,i)=>id===b[i]);
  if(member.visionId!==build.visionId || gear.weaponId!==build.weaponId || gear.armorId!==build.armorId ||
    !sameIds(gear.accessoryIds,build.accessoryIds) ||
    !sameIds(evaluation.equippedSkillIds?.filter(id=>id>0),build.equippedSkillIds?.filter(id=>id>0)))return null;
  return {skillId:evaluation.skillId,equippedSkillIds:evaluation.equippedSkillIds,turn:evaluation.turn,actionSearch:evaluation.actionSearch};
}
function selectedPartyBuild(id,goal) {
  const {visionId,weaponId,armorId,accessoryIds,equippedSkillIds} = draft;
  const build = {visionId,weaponId,armorId,accessoryIds:[...accessoryIds],equippedSkillIds:[...equippedSkillIds]};
  const source = warmCandidate;
  const attached=draft.actionRoute && draftCommandRoute({visionId:build.visionId,equipment:build,evaluation:draft.actionRoute},build);
  let route = attached || (source?.catalog===catalog && source.snapshot===snapshot && source.charId===id
    ? draftCommandRoute(source.member,build) : null);
  if (!route) {
    const kept = optimizerController.getFixedBuild(id);
    if (kept?.actionRoute) route = draftCommandRoute({visionId:kept.visionId,equipment:kept,evaluation:kept.actionRoute},build);
  }
  const preferred=goal.actionId || draft.recommendedActionId;
  if (route && (!preferred || preferred===route.skillId)) {
    build.actionId=route.skillId;
    build.actionRoute={skillId:route.skillId,equippedSkillIds:route.equippedSkillIds,turn:route.turn};
  } else if (preferred>0) build.actionId=preferred;
  if (draft.locks && (draft.locks.vision || draft.locks.weapon || draft.locks.armor || draft.locks.accessories.some(Boolean) || draft.locks.skillIds.length)) build.locks=structuredClone(draft.locks);
  return build;
}

function clearDraftCommand() {
  delete draft.recommendedActionId;
  delete draft.actionRoute;
}

function teamForecastNote(goal) {
  const player=snapshot.player || {};
  const difficulty=C.clean(player.gameDifficulty ?? player.GameDifficulty ?? player.difficulty ??
    Object.entries(player).find(([key])=>/difficulty/i.test(key))?.[1] ?? 'Normal');
  return scenarioDifference(goal,optimizerController.teamScenario(),id=>name('enemies',id),difficulty);
}

function handoffProblem(id,build) {
  const learned=learnedFor(build.visionId);
  const problem=C.validPlan(catalog,snapshot,id,build,{...plans,...optimizerController.heldGear()},ui.reserve) || validateAbilities(build.equippedSkillIds,learned,index);
  if (problem || !build.actionId) return problem;
  const paid=build.equippedSkillIds.filter(skillId=>skillId>0);
  const available=new Set([...(learned.freeActiveIds || []),...paid,
    ...paid.flatMap(skillId=>index.masterSkills.get(skillId)?.grants?.activeIds || [])]);
  const skill=index.skills.get(build.actionId);
  if (!skill || !available.has(build.actionId)) return `Equip the ability or Resonance that grants ${name('skills',build.actionId)}, or run Build first.`;
  if (build.actionRoute) {
    const turn=build.actionRoute.turn;
    const phases=[turn,...(turn.rotationTurns || []),turn.openingTurn,turn.bonusTurn].filter(Boolean);
    const commands=phases.flatMap(phase=>[...(phase.steps || []),...(phase.leaves || [])].map(step=>step.skillId)
      .concat(phase.wrapperIds || [],phase.reactionSkills || []));
    return commands.some(skillId=>!available.has(skillId)) ? 'A command in the kept sequence is unavailable with this loadout. Run Build again.' : '';
  }
  const allowed=globalThis.CompanionPassives.buildSkillEligibility(skill,catalog.skillRules,index.effects);
  return C.isOrdinaryAttack(skill) && allowed.eligible ? '' : `${skill.name} cannot be the selected attack. ${allowed.reasons.join(' ')}`.trim();
}
function switchBuildCharacter(id,from) {
  if (id===ui.charId) return;
  if (blockedByBuild()) { render(); return; }
  go(() => { cancelDeep(); ui.deep=null; ui.charId=ui.perspective=id; setDraft(); },from);
}
let unlockWorker = null, unlockRun = 0;
function cancelUnlockSearch() { unlockRun++; if (unlockWorker) { unlockWorker.terminate(); if (unlockWorker === warmUnlockWorker) { warmUnlockWorker = null; warmUnlockToken = null; } } unlockWorker = null; ui.unlocks = null; }
function cancelDeep() {
  deepRun++; deepStop = null; clearTimeout(deepDeadline); clearTimeout(deepClock);
  deepDeadline = null; deepClock = null; if (deepWorker) { deepWorker.terminate(); if (deepWorker === warmSingleWorker) { warmSingleWorker = null; warmSingleToken = null; } } deepWorker = null; cancelUnlockSearch();
}
// A running search holds the best result found so far. Edits that would restart it wait until the player stops it.
function blockedByBuild() {
  if (!ui.deep?.busy) return false;
  toast(`${name('characters', ui.charId)}’s Build is still running. Stop the search first to change the loadout or character.`);
  return true;
}
function blockedByPartySearch() {
  if (!optimizerController.isBusy()) return false;
  toast('The party search is still running. Stop the build before changing the encounter or party.');
  return true;
}

function findUnlocks(wbOptions = null) {
  const activeDraft = wbOptions?.build ? C.withLocks(structuredClone(wbOptions.build), (wbOptions.build.accessoryIds || []).length) : draft;
  const activeChar = wbOptions?.characterId ?? ui.charId;
  if (!activeDraft || ui.deep?.busy) return;
  cancelUnlockSearch();
  // Workbench previews check the Workbench's own character against teammates' unsaved drafts too.
  const stockPlans = wbOptions ? optimizerController.stockPlans() : plans;
  let learned = wbOptions?.learned;
  if (learned === undefined) {
    if (!wbOptions) learned = learnedFor(activeDraft.visionId);
    else try { learned = learnedForBuild(globalThis.CompanionStats, catalog, snapshot, activeChar, activeDraft); } catch { learned = null; }
  }
  const refusal = C.validPlan(catalog, snapshot, activeChar, activeDraft, stockPlans, ui.reserve)
    || validateAbilities(activeDraft.equippedSkillIds || [], learned, index);
  if (refusal) { ui.unlocks = {error: refusal}; render(); return; }
  const id = unlockRun, charId = activeChar, g = { ...goalFor(charId), ...(wbOptions?.scenario || {}) };
  ui.unlocks = {busy: true, progress: 'Checking your owned Resonances…'};
  const failed=message=>{
    if(id!==unlockRun)return;
    cancelUnlockSearch();ui.unlocks={error:message};if(view==='characters' || view==='party')render();
  };
  let worker;
  try{
    if (warmUnlockWorker && warmUnlockWorker instanceof Worker) { worker = warmUnlockWorker; }
    else { worker = new Worker(new URL('./optimizer-worker.js?v=89', import.meta.url)); warmUnlockWorker = worker; warmUnlockToken = null; }
    unlockWorker = worker;
  }
  catch(e){failed(e.message || 'The unlock search couldn’t start.');return;}
  worker.onmessage = e => {
    if (id !== unlockRun || e.data.id !== id || (!wbOptions && ui.charId !== charId)) return;
    if (e.data.type === 'progress') {
      ui.unlocks.progress=e.data.message;
      const line=document.getElementById('unlock-progress');
      if(line)line.textContent=ui.unlocks.progress;
      return;
    }
    unlockWorker = null;
    if (e.data.type === 'error') { cancelUnlockSearch(); ui.unlocks = {error: e.data.message}; }
    else { cancelUnlockSearch(); ui.unlocks = {...e.data.result, goals: [...g.goals]}; }
    if(view==='characters' || view==='party')render();
  };
  worker.onerror = e => { if (worker === warmUnlockWorker) { warmUnlockWorker = null; warmUnlockToken = null; } failed(e.message || 'The unlock search couldn’t start.'); };
  try{
    const token = workerCatalogToken(catalog);
    const sendCatalog = warmUnlockToken !== token;
    worker.postMessage({id, mode: 'unlocks', catalogToken: token, ...(sendCatalog ? {catalog} : {}), snapshot, characterId: charId, build: structuredClone(activeDraft), enemyId: g.enemyId,
    options: {goals: [...g.goals], assumedEffects:g.assumedEffects, actionId:g.actionId, requirements:g.requirements, debuffOutcome:g.debuffOutcome, difficulty: g.difficulty || 'save', mpPercent: Number.isFinite(Number(g.mpPercent)) ? Number(g.mpPercent) : 100, incomingMode: g.incomingMode, incomingDamage: g.incomingDamage, incomingType: g.incomingType,
      critical: !!g.critical, broken: !!g.broken, minHealers: 0, minProtectors: 0, maxEvaluations: 53}});
    warmUnlockToken = token;
  }
  catch(e){if (worker === warmUnlockWorker) { warmUnlockWorker = null; warmUnlockToken = null; } failed(e.message || 'The unlock search could not be sent to the worker.');return;}
  render();
}
function deepSearch(wbOptions = null) {
  cancelDeep();
  const wbCharId = wbOptions?.characterId ? Number(wbOptions.characterId) : 0;
  if (wbCharId) {
    ui.charId = ui.perspective = wbCharId;
    if (wbOptions.build) draft = C.withLocks(withAbilities(wbOptions.build, snapshot?.characters?.find(c => c.id === wbCharId)), (wbOptions.build.accessoryIds || []).length);
  }
  const id = deepRun, charId = ui.charId, baseG = goalFor(charId);
  const shared = wbOptions?.scenario || (typeof optimizerController !== 'undefined' && optimizerController.teamScenario?.()) || null;
  const g = shared ? { ...baseG, ...shared, assumedEffects: baseG.assumedEffects, requirements: baseG.requirements, actionId: baseG.actionId, goals: shared.goals || baseG.goals } : baseG;
  const enemyId = g.enemyId, goals = [...g.goals];
  const held = (typeof optimizerController !== 'undefined' && optimizerController.heldGear?.()) || {};
  // From the Workbench, teammates' unsaved drafts hold their gear as well.
  const reservedPlans = { ...held, ...plans, ...(wbCharId ? optimizerController.stockPlans() : {}) };
  const pins = C.searchOptionsFor(draft);
  const refusal = C.checkLocks(catalog, snapshot, charId, draft, reservedPlans, ui.reserve);
  if (refusal) { ui.deep = { error: refusal, workbenchCharId: wbCharId }; render(); return; }
  const before = structuredClone(draft);
  const beforeReason = C.validPlan(catalog, snapshot, charId, before, reservedPlans, ui.reserve)
    || validateAbilities(before.equippedSkillIds || [], learnedFor(before.visionId), index);
  const pinned = !!(pins.locks.visionId || pins.locks.weaponId || pins.locks.armorId || pins.locks.accessoryIds.length || pins.locks.skillIds.length);
  const exhaustive=ui.characterSearchMethod==='exhaustive';
  const source = warmCandidate;
  const recentRoute=source?.catalog===catalog && source.snapshot===snapshot && source.charId===charId && source.request===JSON.stringify(g)
    ? draftCommandRoute(source.member,before) : null;
  const baselineRoute=!beforeReason && (recentRoute || (!exhaustive && before.actionRoute &&
    draftCommandRoute({visionId:before.visionId,equipment:before,evaluation:before.actionRoute},before)));
  const limitMs=exhaustive?0:characterSearchMs(), startedAt=Date.now();
  ui.deep = { busy: true, workbenchCharId: wbCharId, progress: 'Starting…', exhaustive:exhaustive?{completed:false}:null, startedAt, limitMs, before, beforeReason, enemyId, goals, pinned, request: g, pick: 0 };
  const refresh=()=>{if(view==='characters' || (wbCharId && view==='party'))render();};
  let worker;
  let checkpoint = null, previewAt = 0, previewPending = false;
  const finish = (result,status='ready',note='') => {
    // A stop may reuse an older checkpoint. Progress counters can have advanced since that build.
    const finalCounts=result===checkpoint?null:result.exhaustive;
    const coverage=exhaustive?{...ui.deep.exhaustive,...finalCounts,completed:status==='exhaustive'}:null;
    ui.deep = { workbenchCharId: wbCharId, results: result.results, current: result.current, before, beforeReason, beforeEvaluation: result.before, beforeStatus:result.beforeStatus,
      scenario: result.scenario, evidence: result.modelEvidence, pick: 0, enemyId, goals, pinned, request: g, status, exhaustive:coverage,
      lastProgress:ui.deep.progress, gearEvaluations:result.gearEvaluations, totalVisions:result.totalVisions,
      visionsSeeded:result.visionsSeeded, visionsCompared:result.visionsCompared, searchReasons:result.reasons || [],
      note:note || (result.results.length || exhaustive?'':'No completed build matched this request within the search budget. Try relaxing a requirement or locking fewer pieces.') };
    cancelDeep();
    if (ui.deep.results.length) {
      applyDeep(0);
      if (wbCharId && typeof optimizerController !== 'undefined') optimizerController.acceptSingleBuild?.(wbCharId, draft);
    }
    refresh();
  };
  const fail = message => {
    if (checkpoint) {
      const member=checkpoint.results[0];
      member.evaluation={...member.evaluation,searchTruncated:true,warnings:[...(member.evaluation.warnings || []),`Search interrupted: ${message} Using the best completed legal build.`]};
      finish(checkpoint,'limited');
      ui.deep.error=message; refresh();
    } else if(exhaustive){ finish({results:[]},'limited'); ui.deep.error=message; refresh(); }
    else { ui.deep={error:message, workbenchCharId: wbCharId}; cancelDeep(); refresh(); }
  };
  const stop = timed => {
    if (id !== deepRun) return;
    const message = timed ? `Search limit of ${limitMs/1000} seconds reached.` : 'Search stopped early.';
    if (checkpoint) {
      const member=checkpoint.results[0];
      member.evaluation={...member.evaluation,searchTruncated:true,warnings:[...(member.evaluation.warnings || []),message]};
      finish(checkpoint,timed?'limited':'stopped',timed?`${message} Kept the best completed build.`:'');
    }
    else if(exhaustive){ finish({results:[]},'stopped','Stopped before a build completed. Your draft is unchanged.'); }
    else { ui.deep = {workbenchCharId: wbCharId, note: timed ? `${message} No legal build finished. Your draft is unchanged.` : 'Stopped before a build completed. Your draft is unchanged.'}; cancelDeep(); refresh(); }
  };
  try{
    if (warmSingleWorker && warmSingleWorker instanceof Worker) { worker = warmSingleWorker; }
    else { worker = new Worker(new URL('./optimizer-worker.js?v=89', import.meta.url)); warmSingleWorker = worker; warmSingleToken = null; }
    deepWorker = worker;
  }
  catch(e){fail(e.message || 'The search worker could not start.');return;}
  deepStop = () => stop(false);
  if (limitMs) deepDeadline = setTimeout(() => stop(true),limitMs);
  const tick = () => {
    if (id !== deepRun) return;
    if (previewPending) { previewPending=false; previewAt=Date.now(); refresh(); }
    const clock=document.getElementById('deep-search-time');
    if(clock)clock.textContent=buildTimeText(ui.deep);
    deepClock=setTimeout(tick,1000);
  };
  deepClock=setTimeout(tick,1000);
  worker.onmessage = e => {
    if (id !== deepRun || e.data.id !== id || ui.charId !== charId) return;
    if (e.data.type === 'checkpoint') {
      checkpoint = e.data.result;
      Object.assign(ui.deep,{results:checkpoint.results,scenario:checkpoint.scenario,evidence:checkpoint.modelEvidence,beforeEvaluation:checkpoint.before,beforeStatus:checkpoint.beforeStatus});
      if(exhaustive && checkpoint.exhaustive)ui.deep.exhaustive={...ui.deep.exhaustive,...checkpoint.exhaustive,completed:false};
      if (!previewAt || Date.now()-previewAt>=1000) { previewAt=Date.now(); previewPending=false; refresh(); }
      else previewPending=true;
      return;
    }
    if (e.data.type === 'progress') {
      ui.deep.progress = e.data.message;
      if(exhaustive && e.data.exhaustive)ui.deep.exhaustive={...ui.deep.exhaustive,...e.data.exhaustive,completed:false};
      const progress=document.getElementById('deep-progress');
      if(progress)progress.textContent=e.data.message;
      return;
    }
    else if (e.data.type === 'error') { fail(e.data.message); return; }
    else {
      deepWorker = null;
      let result=e.data.result;
      if (checkpoint && (!result.results?.length || checkpoint.results[0].score>result.results[0].score)) {
        result={...result,results:checkpoint.results,approximate:true,exhaustive:exhaustive?{...result.exhaustive,completed:false}:undefined};
      }
      if(exhaustive){
        const completed=result.exhaustive?.completed===true;
        finish(result,completed?'exhaustive':'limited',completed?'':'The exhaustive search ended before every modeled combination was checked.');
        return;
      }
      const ev=result.results?.[0]?.evaluation,limited=result.timeLimited || result.approximate || ev?.searchTruncated || ev?.jointSearchTruncated;
      const note=result.timeLimited?`Time-limited search finished. ${result.results.length?'Kept the best completed build.':'No legal build finished.'}`:'';
      finish(result,limited?'limited':'ready',note); return;
    }
  };
  worker.onerror = e => { if (worker === warmSingleWorker) { warmSingleWorker = null; warmSingleToken = null; } if (id === deepRun && ui.charId === charId) fail(e.message || 'The search couldn’t start.'); };
  try{
    const token = workerCatalogToken(catalog);
    const sendCatalog = warmSingleToken !== token;
    const heldVisions = ui.reserve ? Object.entries(held).filter(([id]) => Number(id) !== charId && !plans[id]).map(([, b]) => Number(b?.visionId)).filter(v => v > 0) : [];
    const taken = new Set([...takenVisions(), ...heldVisions]);
    worker.postMessage({ id, mode: 'single', catalogToken: token, ...(sendCatalog ? {catalog} : {}), snapshot, characterId: charId, enemyId, baseline: beforeReason ? null : before, ...(baselineRoute?{baselineRoute}:{}), taken: [...taken],
    available: [...C.stock(snapshot, charId, reservedPlans, ui.reserve)],
    options: { goals, assumedEffects:g.assumedEffects, actionId:g.actionId,requirements:g.requirements,debuffOutcome:g.debuffOutcome,difficulty: g.difficulty || 'save', mpPercent: Number.isFinite(Number(g.mpPercent)) ? Number(g.mpPercent) : 100, incomingMode: g.incomingMode, incomingDamage: g.incomingDamage, incomingType: g.incomingType, broken: !!g.broken, critical: !!g.critical, minHealers: 0, minProtectors: 0,
      ...(exhaustive?{exhaustive:true}:{perLoadoutBudget:gearTrialsPerVision,candidatesPerVision:4,maxEvaluations:characterGearBudget}),
      characterSearchMs:limitMs, visionIds:pins.visionIds, locks:{...pins.locks,
        accessorySlots:before.accessoryIds.map((value,i)=>before.locks.accessories[i] && value>0?value:null)} } });
    warmSingleToken = token;
  }
  catch(e){if (worker === warmSingleWorker) { warmSingleWorker = null; warmSingleToken = null; } fail(e.message || 'The build could not be sent to the worker.');return;}
  render();
}
function applyDeep(i) {
  cancelUnlockSearch();
  const r = ui.deep.results[i]; ui.deep.pick = i;
  warmCandidate={catalog,snapshot,charId:ui.charId,request:JSON.stringify(ui.deep.request),member:r};
  const learnedFor = d => { try { return learnedForBuild(globalThis.CompanionStats, catalog, snapshot, ui.charId, d); } catch { return null; } };
  const { draft: next, dropped } = applyBuildResult(ui.deep.before || draft, r, learnedFor, index);
  draft = next;
  ui.deep.applied = structuredClone(next);
  ui.deep.restored = false;
  if (dropped.length) toast(`No room for locked ${dropped.map(id => describeAbility(id, index)?.name ?? name('skills', id)).join(', ')}, so ${dropped.length > 1 ? 'they are' : 'it is'} no longer locked.`);
}

function gearPriorities() {
  const kitVision = index.visions.get(Number(draft?.visionId));
  const profile = C.kitProfile(usableSkills(kitVision?.id ?? -1), index.characters.get(ui.charId));
  return { kitVision, profile, keys: profile.keys };
}

// The stats shown on the character card, in the game's order.
const CARD_STATS = [['PhysicalAttack', 'ATK'], ['MagicalAttack', 'MAG'], ['PhysicalDefense', 'DEF'], ['MagicalDefense', 'MDEF'], ['HitPoint', 'HP'], ['MagicPoint', 'MP'], ['Agility', 'SPD'], ['Divine', 'Divine']];
// Real totals (base, level, sync and gear) when the stat model can run; equipment bonuses otherwise.
function totals(equipment) {
  try { return globalThis.CompanionStats.buildStats(catalog, snapshot, ui.charId, equipment); }
  catch { return { stats: C.stats(C.equipmentIds(equipment).map(id => index.equipment.get(id))), level: null }; }
}

function characters() {
  if (!hasSave()) return welcome();
  const people = recruited(), saved = snapshot.characters.find(c => c.id === ui.charId), native = index.characters.get(ui.charId);
  const busy = !!ui.deep?.busy;
  const selected = optimizerController.roster();
  const back = '<div class="loadout-back"><button type="button" class="ghost" data-view="party">‹ Back to party</button></div>';
  const roster = `<section class="window roster" aria-label="Characters">
    <label class="compact-roster">Character<select id="build-character" data-key="build-character"${busy ? ' disabled' : ''}>${people.map(c=>opt(c.id,name('characters',c.id),c.id===ui.charId)).join('')}</select></label>
    <ul class="pick" role="listbox" aria-label="Characters">${people.map(c => `<li role="option" tabindex="${c.id === ui.charId ? 0 : -1}" data-char="${c.id}" data-key="c${c.id}" aria-selected="${c.id === ui.charId}"${busy && c.id !== ui.charId ? ' aria-disabled="true" title="Stop the search to switch characters"' : ''}>${charFace(c.id, 'sm')}<span>${h(name('characters', c.id))}${selected.manualPartyIds.includes(c.id) ? '<small>Party</small>' : selected.benchIds.includes(c.id) ? '<small>Bench</small>' : ''}</span>
      ${plans[c.id] ? '<i class="plan-dot" title="Has a gear plan"></i>' : ''}</li>`).join('')}</ul>
    ${workspacePanel()}
    <details class="roster-options" data-keep="roster-options"><summary>Gear sharing & export</summary>
    ${Object.keys(plans).length ? '<p class="dim small"><i class="plan-dot"></i> has a gear plan</p>' : ''}
    <label class="check"><input type="checkbox" id="reserve" ${ui.reserve ? 'checked' : ''}${busy ? ' disabled' : ''}> Don’t take others’ gear</label>
    <div class="toolbar">${Object.keys(plans).length ? '<button type="button" class="ghost" id="export">Export plans</button>' : ''}
      <label class="load quiet-load"><input type="file" id="import-plans" accept=".json,application/json"${busy ? ' disabled' : ''}><span>Import plans</span></label></div></details>
    ${ui.plansSessionOnly ? '<p class="note" role="status">This browser could not save the latest plan changes. <button type="button" id="retry-plans">Retry saving</button></p>' : ''}
  </section>`;
  if (!saved || !native || !draft) return `${back}<h1 class="visually-hidden">Character loadout</h1><div class="chars">${roster}<section class="window"><p class="dim">Nobody in this save can equip gear yet.</p></section></div>`;

  // What to gear for: suggested from the character's usable skills and role, until the player picks.
  const { keys } = gearPriorities(), goal = C.priorityGoal(catalog, keys);

  const before = totals(saved.equipment), after = totals(draft);
  const statRows = CARD_STATS.map(([k, label]) => {
    const a = Number(after.stats[k]) || 0, d = a - (Number(before.stats[k]) || 0);
    return `<div class="${keys.includes(k) ? 'focus' : ''}"><dt>${label}</dt><dd>${a.toLocaleString()}${d ? `<em class="${d > 0 ? 'good' : 'bad'}">${d > 0 ? '+' : ''}${d}</em>` : ''}</dd></div>`;
  }).join('');

  const card = `<section class="card character-identity">
    <div class="card-head">${charFace(native.id, 'lg')}<div>
      <h2>${h(native.name)}</h2>
      <p class="sub">${after.level ? `Level ${after.level} · ` : ''}${h(pretty(native.weaponType))}</p>
    </div></div>
    <details class="character-stats" data-keep="character-stats-${ui.charId}"><summary>Character stats</summary><dl class="card-stats">${statRows}</dl>${after.deferredStatEffects?.length ? '<p class="dim small">Conditional combat effects aren’t included in these totals.</p>' : ''}</details>
  </section>`;

  const available = C.stock(snapshot, ui.charId, plans, ui.reserve);
  const savedIds = [saved.equipment.weaponId, saved.equipment.armorId, ...saved.equipment.accessoryIds];
  const gearKey = (slot, i) => slot === 'accessory' ? `accessory:${i}` : slot;
  const itemView = (id, delta = '') => { const item = index.equipment.get(Number(id)); return item ? { ...describeItem(item, index), statsText: statsText(item), delta }
    : { id: -1, name: 'Empty', statsText: '', delta, text: '', effects: [] }; };
  const lk = draft.locks, slotLocked = key => key === 'vision' ? lk.vision : key === 'weapon' || key === 'armor' ? lk[key] : !!lk.accessories[+key.slice(10)];
  const slotRows = [['weapon', 'Weapon', draft.weaponId], ['armor', 'Armor', draft.armorId], ...draft.accessoryIds.map((id, i) => ['accessory', `Accessory ${i + 1}`, id, i])]
    .map(([slot, label, id, i = 0], n) => {
      const key = gearKey(slot, i), cur = Number(id), open = ui.openSlot === key;
      return renderSlot({ key, label, current: itemView(cur), locked: slotLocked(key), open, choices: [], changed: cur !== Number(savedIds[n]), busy });
    }).join('');
  const v = index.visions.get(Number(draft.visionId));
  const visionView = (r, delta = '') => r ? { id: r.id, name: r.name, statsText: '', delta, text: r.description || '', effects: [] } : { id: -1, name: 'None', statsText: '', delta, text: '', effects: [] };
  const currentVision = !v && draft.visionId > 0
    ? {id: draft.visionId, name: name('visions', draft.visionId), text: 'Import matching game data to model this kit.'}
    : {...visionView(v), skills: v ? C.accessibleSkills(v, owned(v.id), ui.charId, catalog)
      .map(s => ({name: s.name, text: [skillMeta(s), s.desc && description(s, index)].filter(Boolean).join('. ')})) : []};
  const visionSlot = renderSlot({ key: 'vision', label: 'Resonance', current: currentVision, locked: lk.vision, open: ui.openSlot === 'vision',
    choices: [], changed: Number(draft.visionId) !== Number(saved.equipment.visionId), busy });
  const warning = C.validPlan(catalog, snapshot, ui.charId, draft, plans, ui.reserve)
    || draftAbilityIssue();
  const isPlan = plans[ui.charId] && sameDraft(draft,plans[ui.charId],saved);
  const changed = !sameDraft(draft,plans[ui.charId] || saved.equipment,saved);
  // One main action at a time: Build until the draft holds changes worth keeping, then Keep as plan.
  const keepReady = !isPlan && !warning && changed;
  const planCount = Object.keys(plans).length;
  const step = keepReady ? 'keep' : isPlan ? 'equip' : 'build';
  const guide = journeyGuide({step, planCount, built: planCount > 0 || keepReady || !!ui.deep?.results?.length});

  const equip = `<section class="window equip" id="character-loadout" tabindex="-1">
    <div class="loadout-head"><div><h3>Loadout</h3><p class="dim small">Edit a piece, or lock it to keep it when building.</p></div>
    <div class="toolbar">
      <button type="button" class="ghost" data-find-for="${ui.charId}">Find gear & effects</button>
      ${isPlan ? `<span class="planned">${ui.plansSessionOnly ? 'Held for this session' : 'Plan saved'}</span><button type="button" class="ghost" data-release="${ui.charId}"${busy ? ' disabled' : ''}>Remove plan</button>`
        : `<button type="button"${keepReady && !busy ? ' class="primary"' : ' disabled'} id="keep"${busy ? ' disabled' : ''}>Keep as plan</button>`}
    </div></div>
    <div class="vision-slot">${v ? visionFace(v.id, 'md') : '<span class="face md empty"></span>'}${visionSlot}</div>
    <div class="slots">${slotRows}</div>
    ${warning ? `<p class="note">${h(warning)}</p>` : ''}
  </section>`;
  const result = deepResult(), evaluation = ui.deep?.results?.[ui.deep.pick]?.evaluation;
  const completedLabel=ui.deep?.exhaustive?.coverageComplete===false?'Best modeled build · coverage gaps':'Highest modeled score in loaded catalog';
  const resultSummary = evaluation ? `${ui.deep.busy?'Best so far':ui.deep.status==='exhaustive'?completedLabel:ui.deep.status==='stopped'?'Stopped · best found':ui.deep.status==='limited'?'Best found among builds checked':'Build ready'} · ${buildMetric(evaluation,ui.deep.goals)}` : 'Build results';
  const unlockOpen = Boolean(ui.unlocks?.busy || ui.unlocks?.results || ui.unlocks?.error);
  const buildGoal = goalFor(ui.charId), selectedBuild = selectedPartyBuild(ui.charId,buildGoal);
  const problem=handoffProblem(ui.charId,selectedBuild);
  const held=optimizerController.getFixedBuild(ui.charId);
  const heldLabel=held && (sameDraft(selectedBuild,held,saved)?'Kept for your party':'Edited since you kept this build');
  let passiveIds = [];
  try {
    const learned = globalThis.CompanionStats.learned(catalog,snapshot,ui.charId,draft.visionId);
    passiveIds = globalThis.CompanionStats.passiveIdOccurrences(catalog,learned.alwaysPassiveIds,draft,draft.equippedSkillIds);
  } catch {}
  const setup = characterBattleSetup({character:native,heldLabel,problem,scenarioNote:teamForecastNote(buildGoal),choices:globalThis.CompanionPassives.battleEffectOptions(catalog),
    opening:globalThis.CompanionPassives.openingBattleEffects(catalog,passiveIds),selected:buildGoal.assumedEffects,busy:!!ui.deep?.busy,
    loadout:{vision:draft.visionId>0?name('visions',draft.visionId):'No Resonance',weapon:draft.weaponId>0?name('equipment',draft.weaponId):'No weapon',
      abilityCount:draft.equippedSkillIds.filter(id=>id>0).length,action:!problem && selectedBuild.actionId>0?
        selectedBuild.actionRoute?.turn?.recipeLabel || name('skills',selectedBuild.actionId):''}});
  return `${back}<h1 class="visually-hidden">Character loadout</h1><div class="chars">${roster}<div class="character-workspace">${constraintsStrip('characters')}${guide}<section class="window character-overview">${card}${setup}</section><section class="window build-controls">${deepPanel(native, step === 'build')}</section>
    ${result ? `<details class="window build-analysis" data-keep="build-analysis" open><summary data-key="build-analysis">${h(resultSummary)}</summary>${result}</details>` : ''}
    <div class="loadout-grid">${equip}<section class="window ability-panel" aria-labelledby="ability-panel-title">${abilityPanel()}</section></div>
    <details class="window unlock-wrap" data-keep="unlock-wrap"${unlockOpen ? ' open' : ''}><summary>Next useful Sync unlocks <span class="dim small">— preview upcoming Resonance milestones</span></summary>${renderUnlockRecommendations({state: ui.unlocks, indexes: index, parameterNames: globalThis.CompanionStats.parameterNames, buildBusy: !!ui.deep?.busy})}</details></div></div>`;
}

// The way through the site, ticked off as the player goes. The next step's action is the page's main button.
function journeyGuide({step, planCount, built}) {
  const steps = [['load', 'Load your save', true], ['build', 'Build or edit a loadout', built],
    ['keep', planCount ? `Keep as plan · ${planCount} kept` : 'Keep as plan', planCount > 0], ['equip', 'Equip in your save', !!ui.saveDownloaded]];
  const hint = {
    build: 'Choose goals and a fight, then press Build, or change pieces in the loadout yourself.',
    keep: 'Press Keep as plan to keep this loadout, then move on to the next character.',
    equip: !saveFile ? 'Load the save file itself to write your plans into it.'
      : ui.saveDownloaded ? 'New save downloaded. Replace the old file in your save folder with it, then start the game.'
      : 'Equip plans in my save writes every kept plan into a copy of your save. Replace the old save file with the download.',
  }[step];
  return `<nav class="journey" aria-label="Steps">
    <ol>${steps.map(([id, label, done], i) => `<li class="${[done && 'done', id === step && 'current'].filter(Boolean).join(' ')}"${id === step ? ' aria-current="step"' : ''}><span class="journey-mark" aria-hidden="true">${done ? '✓' : i + 1}</span>${h(label)}${done ? '<span class="visually-hidden"> (done)</span>' : ''}</li>`).join('')}</ol>
    <div class="journey-next"><p>${h(hint)}</p>${planCount && saveFile ? `<button type="button"${step === 'equip' ? ' class="primary"' : ''} data-apply-plans>Equip plans in my save</button>` : ''}</div>
  </nav>`;
}

// The one build tool: Resonance (or the one you locked), gear, attack, abilities and passives, searched together.
const buildActionCache = new WeakMap();
function knownBuildActions(visionIds,exhaustive) {
  let cache=buildActionCache.get(snapshot);
  if(!cache){cache=new Map();buildActionCache.set(snapshot,cache);}
  const key=JSON.stringify([exhaustive,visionIds]),previous=cache.get(ui.charId);
  if(previous?.key===key)return previous.actions;
  const actions=buildActionChoices({visionIds,exhaustive,rules:catalog.skillRules,indexes:index,passives:globalThis.CompanionPassives,
    isAttack:C.isOrdinaryAttack,learnedFor:id=>globalThis.CompanionStats.learned(catalog,snapshot,ui.charId,id)});
  cache.set(ui.charId,{key,actions});return actions;
}
function deepPanel(native, buildIsNext = true) {
  const g = goalFor(ui.charId), d = ui.deep || {}, busy = !!d.busy, locked = draft.locks.vision && Number(draft.visionId) > 0;
  const exhaustive=ui.characterSearchMethod==='exhaustive';
  const excluded=takenVisions();
  const visionIds=(locked?[Number(draft.visionId)]:[-1,...snapshot.resonances.map(row=>row.id)])
    .filter(id=>!excluded.has(id) && (id===-1 || index.visions.has(id)));
  const actions=knownBuildActions(visionIds,exhaustive);
  const unavailableAction=g.actionId>0 && !actions.some(action=>action.id===g.actionId && !action.blockedReason);
  const eligibleMissing=exhaustive?catalogCoverage(snapshot.resonances.filter(row=>(!locked || row.id===draft.visionId) && !excluded.has(row.id)),index.visions).missing:[];
  const enemies = catalog.enemies.filter(e => e.isBoss || e.id === g.enemyId).sort(byEncounter);
  const targetBoss = g.enemyId !== 'general' ? index.enemies.get(Number(g.enemyId)) : null;
  const targetWeak = targetBoss ? enemyRes(targetBoss).filter(([, r]) => r === 'Weakness').map(([x]) => x) : [];
  return `<div class="deep">
    <div class="build-intro"><h3>Optimize ${h(native.name)}’s build</h3></div>
    <div class="chips" role="group" aria-label="Build for">${[['damage', 'Damage'], ['stagger', 'Stagger'], ['limit', 'Limit Burst'], ['durability', 'Durability'], ['healing', 'Ally healing'], ['protection', 'Ally protection']].map(([id, label]) =>
      `<label class="chip-check"><input type="checkbox" name="deep-goal" value="${id}" ${g.goals.includes(id) ? 'checked' : ''} ${busy ? 'disabled' : ''}><span>${label}</span></label>`).join('')}</div>
    <label class="against"><span class="dim small"${goals[ui.charId] ? '' : ' title="Until you choose a fight for this character, it uses your party’s encounter."'}>Against${goals[ui.charId] ? '' : ' · uses party encounter'}</span>
      <select id="deep-enemy" ${busy ? 'disabled' : ''}>${opt('general', 'Any fight (a typical boss at your level)', g.enemyId === 'general')}${enemies.map(e => opt(e.id, `${e.name} (${encounterLevel(e)})`, e.id === g.enemyId)).join('')}</select>
    </label>
    ${targetBoss ? `<div class="character-fight-links">${targetWeak.length ? `<span class="deep-weak">Weak to ${targetWeak.map(x => el(x)).join('')}</span>` : ''}
      <button type="button" class="ghost small" data-inspect-boss="${h(targetBoss.id)}">Boss info</button>
      ${targetWeak.length ? `<button type="button" class="ghost small" data-find-elements="${h(targetWeak.join(','))}">Find ${h(targetWeak.join('/'))} gear</button>` : ''}</div>` : ''}
    <div class="toolbar">
      ${busy ? `<button type="button" id="deep-cancel" data-key="deep-cancel">${d.results?.length?'Stop and keep best':'Stop'}</button>`
      : `<button type="button"${buildIsNext ? ' class="primary"' : ''} id="deep" data-key="deep-cancel" ${unavailableAction?'disabled':''}>Build</button><button type="button" id="saved-gear">Reset</button>${d.before && d.results?.length ? `<button type="button" id="restore-build" ${d.restored ? 'disabled' : ''}>Restore pre-Build draft</button>${d.restored ? '<button type="button" id="retry-build">Try selected result</button>' : ''}` : ''}`}</div>
    ${busy ? `<p class="dim small deep-status"><span id="deep-progress" role="status">${h(d.progress)}</span> · <span id="deep-search-time">${h(buildTimeText(d))}</span></p>` : ''}
    ${locked ? `<p class="dim small deep-pin-note">Builds around <b>${h(name('visions', draft.visionId))}</b> (locked below).</p>` : ''}
    <div class="deep-options">
      ${renderBuildRequest({goal:g,actions,busy,selectedName:index.skills.get(g.actionId)?.name})}
      <details data-keep="deep-advanced"><summary>Search & expert options${exhaustive ? ' · Exhaustive' : ''}</summary>
        <div class="deep-advanced-body">
          <div class="deep-search-row">
            <label class="small">Search method <select id="deep-search-method" ${busy?'disabled':''}>${opt('standard','Standard (fast)',!exhaustive)}${opt('exhaustive','Exhaustive (every combo)',exhaustive)}</select></label>
            ${exhaustive?'':`<label class="small">Search time <select id="deep-search-limit" ${busy?'disabled':''}>${[...characterSearchLimits].map(([value,label])=>opt(value,label,characterSearchMs()===value)).join('')}</select></label>`}
          </div>
          ${exhaustive?`<p class="dim small">Checks every legal gear and ability loadout for eligible Resonances in your catalog. Stop anytime to keep the best build found.</p>
            ${eligibleMissing.length?`<p class="note">${eligibleMissing.length} eligible owned Resonance${eligibleMissing.length===1?' is':'s are'} missing from the loaded catalog. Open Game data to import your installed catalog.</p>`:''}`
            :`<p class="dim small">Tests up to ${gearTrialsPerVision} gear changes per Resonance within a ${characterGearBudget.toLocaleString()}-evaluation budget.</p>`}
          ${incomingControls('deep', g, g.enemyId !== 'general', busy)}
        </div>
      </details>
    </div>
    ${d.error ? `<p class="bad small" role="alert">${h(d.error)}</p>` : ''}
    ${d.note ? `<p class="dim small" role="status">${h(d.note)}</p>` : ''}
  </div>`;
}

// Result of Build, shown above the slots it filled in: the number, the move, the abilities; each opens to what it does.
function deepResult() {
  const d = ui.deep;
  if (!d?.results) return '';
  const against = d.enemyId === 'general' ? 'any fight' : fightName(d.enemyId);
  const scope=d.exhaustive,coverage=d.busy?'':exhaustiveCoverageHtml(scope);
  if (!d.results.length) return `<div class="deep-result">${coverage}<p>${scope?(scope.completed?'No legal build in the searched catalog met your requirements.':'No matching build finished before the search ended.'):(d.status==='limited' || d.request?.actionId || Object.values(d.request?.requirements || {}).some(Boolean)?'No matching build finished within the search budget. Try a longer search or adjust the requirements.':d.pinned ? 'Nothing fits with your locked pieces.' : `No usable attack was found against ${h(against)}.`)}</p></div>`;
  const r = d.results[d.pick], ev = r.evaluation, limits = ev.limitUses || [], outOfMp = ev.mpExhaustedRounds || [];
  const n = v => Math.round(Number(v) || 0).toLocaleString();
  const facts = [ev.firstStagger ? `Staggers in round ${ev.firstStagger}` : '', limits.length ? `Limit Burst in round ${limits.map(u => u.round).join(', ')}` : '',
    outOfMp.length ? `Out of MP from round ${Math.min(...outOfMp)}` : ''].filter(Boolean);
  const alwaysOn = alwaysOnList(r, index);
  return `<div class="deep-result" aria-busy="${!!d.busy}">
    ${d.results.length > 1 ? `<div class="tabs" role="tablist">${d.results.map((x, i) => `<button type="button" role="tab" aria-selected="${i === d.pick}" data-deep-pick="${i}">${i ? `Option ${i + 1}` : 'Top result'}</button>`).join('')}</div>` : ''}
    <div class="deep-head">${enemyFace(d.enemyId, 'sm')}<span>Against ${h(against)}</span></div>
    <div class="member-hit">${moveDetails(ev, index)}</div>
    ${attackMatch(ev, index.enemies.get(d.enemyId))}
    ${facts.length ? `<p class="dim small">${h(facts.join(' · '))}</p>` : ''}
    ${renderRequirementChecks(ev,d.request)}
    ${characterEffectResult(d.request?.assumedEffects,d.scenario?.assumedEffects,globalThis.CompanionPassives.battleEffectOptions(catalog),ev.passiveAnalysis?.applied)}
    ${d.busy ? '<p class="dim small">Stop the search to use this result, or let it finish.</p>' : d.restored ? '<p class="dim small">The pre-Build loadout is selected. Use “Try selected result” to switch back.</p>' : ''}
    <details class="character-result-section" data-keep="result-abilities-${ui.charId}"><summary>Abilities and passive effects <span>${n(ev.skillCost)} / ${n(ev.skillBudget)} AP</span></summary>
      ${abilityList(r, index)}${alwaysOn ? `<h5>Always on</h5>${alwaysOn}` : ''}</details>
    ${d.before ? `<details class="character-result-section" data-keep="result-comparison-${ui.charId}"><summary>Compare with previous build</summary>${buildComparison(d,r)}</details>` : ''}
    <details class="character-result-section" data-keep="result-forecast-${ui.charId}"><summary>Forecast and search details</summary>
    ${coverage}
    ${!scope && !d.busy && Number.isFinite(d.gearEvaluations) && Number.isFinite(d.totalVisions) ? `<p class="dim small">${n(d.gearEvaluations)} of ${n(characterGearBudget)} main gear evaluations used · starting builds checked for ${n(d.visionsSeeded)} of ${n(d.totalVisions)} Resonance choices · alternate gear checked for ${n(d.visionsCompared)} of ${n(d.totalVisions)}.</p>` : ''}
    ${d.searchReasons?.includes('fixed route during gear comparisons') ? '<p class="dim small">Gear swaps were scored using a fixed command sequence. Other gear and command combinations may score higher.</p>' : ''}
    ${d.searchReasons?.includes('ability search bound') ? '<p class="dim small">The ability search compared a shortlist of legal combinations.</p>' : ''}
    ${!scope && !d.busy && !Number.isFinite(d.gearEvaluations) && d.lastProgress && ['limited','stopped'].includes(d.status) ? `<p class="dim small">Last update · ${h(d.lastProgress)}</p>` : ''}
    ${d.status==='stopped'?'<p class="note">Stopped early. This is the best completed build found before you stopped.</p>':''}
    ${renderResultExplanations({evaluation: ev, scenario: d.scenario, enemyName: against, goals: d.goals, pinned: d.pinned, evidence: d.evidence, exhaustive:scope})}
    ${r.gearReasons?.length ? `<details data-keep="gear-changes-${ui.charId}"><summary>What the gear changes against ${h(against)}</summary>${gearExplanation(r,index)}</details>` : ''}
    </details>
    <div class="toolbar"><button type="button" class="ghost" id="share-build" title="A picture of this build to paste into Discord"${d.busy?' disabled':''}>Copy image</button></div>
  </div>`;
}

function buildComparison(d, result) {
  if (!d.before) return '';
  const before = d.before, after = d.applied || {...result.equipment, visionId: result.visionId, equippedSkillIds: result.evaluation.equippedSkillIds || []};
  const ev = result.evaluation, base = d.beforeEvaluation;
  const n = v => Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString() : '—';
  const score = v => Number.isFinite(Number(v)) ? Number(v).toLocaleString(undefined, {maximumSignificantDigits: 4}) : '—';
  const row = (label, a, b) => `<tr${String(a) !== String(b) ? ' class="changed"' : ''}><th scope="row">${h(label)}</th><td>${h(a)}</td><td>${h(b)}</td></tr>`;
  const slots = [['Resonance', 'visions', before.visionId, after.visionId], ['Weapon', 'equipment', before.weaponId, after.weaponId], ['Armor', 'equipment', before.armorId, after.armorId],
    ...before.accessoryIds.map((id, i) => [`Accessory ${i + 1}`, 'equipment', id, after.accessoryIds?.[i]])];
  const abilityNames = ids => (ids || []).filter(id => Number(id)>0).map(id => describeAbility(id, index)?.name || `#${id}`).join(', ') || 'None';
  let comparisonNote='';
  if(d.beforeReason)comparisonNote=d.beforeReason;
  else if(d.beforeStatus==='policy-scored')comparisonNote='The starting estimate uses one completed command sequence on your original loadout.';
  else if(!base?.valid){
    if(d.beforeStatus==='outside-search')comparisonNote='The starting loadout falls outside the selected search constraints.';
    else if(d.beforeStatus==='unavailable' || base?.valid===false)comparisonNote=base?.reason || 'No estimate is available for the starting loadout.';
    else comparisonNote=d.busy?'The starting loadout comparison is pending.':'This search ended before it scored the starting loadout.';
  }
  return `<section class="build-comparison" aria-label="Compare with pre-Build draft">
    <h4>Before Build / selected result</h4><p class="dim small">Same goals and fight conditions. Your original abilities are kept fixed in the before estimate.</p>
    <div class="comparison-scroll"><table><thead><tr><th scope="col">Choice</th><th scope="col">Before Build</th><th scope="col">Selected result</th></tr></thead><tbody>
    ${base?.valid ? row('Damage per round', n(base.fightDamage ?? base.damage), n(ev.fightDamage ?? ev.damage)) + row('Stagger per round', n(base.fightBreakDamage ?? base.breakDamage), n(ev.fightBreakDamage ?? ev.breakDamage)) + row('Goal score', score(base.score), score(ev.score)) : ''}
    ${slots.map(([label, kind, a, b]) => row(label, name(kind, a), name(kind, b))).join('')}
    ${row('Abilities', abilityNames(before.equippedSkillIds), abilityNames(after.equippedSkillIds))}</tbody></table></div>
    ${comparisonNote ? `<p class="dim small">${h(comparisonNote)}${base?.valid?'':' Gear and abilities can still be compared.'}</p>` : ''}
  </section>`;
}

// One character's Build result in the shape the party picture takes: one member, its fight damage as the total.
function shareBuild() {
  const d = ui.deep, r = d?.results?.[d.pick];
  if (!r) return;
  const damage = r.evaluation.fightDamage ?? r.evaluation.damage;
  shareParty({ members: [{ ...r, evaluation: { ...r.evaluation, damage } }], evaluation: { damage } },
    { enemyId: d.enemyId, against: d.enemyId === 'general' ? 'general' : 'enemy', heading: 'Best build',
      current: d.current && { damage: d.current.fightDamage ?? d.current.damage } });
}

// Equipped abilities and their picker. Gear effects show on each gear slot, the Resonance's skills in its slot's
// details, and owned gear in each slot's picker and the Finder.
function abilityOptions() {
  const learned = learnedFor(draft.visionId), ids = draft.equippedSkillIds || [];
  const abilities = learned ? equippableAbilities(learned, index) : [];
  return learned && { learned, abilities, equippedIds: ids, load: abilityLoad(ids, learned, index), lockedIds: draft.locks.skillIds };
}

function abilityPanel() {
  const options = abilityOptions();
  const body = options ? renderAbilityList({...options, openSlot: ui.openSlot, busy: !!ui.deep?.busy}) : '<p class="dim">Abilities unavailable.</p>';
  return `<div class="loadout-head"><div><h3 id="ability-panel-title">Abilities</h3><p class="dim small">Equip within the AP and slot limits, or lock one to keep it when building.</p></div></div>${body}`;
}

function buildSlotPickerMarkup() {
  if (view !== 'characters' || !hasSave() || !draft || !ui.openSlot) return '';
  const native = index.characters.get(ui.charId);
  if (!native) return '';
  if (ui.openSlot.startsWith('skill:')) {
    const options = abilityOptions();
    if (!options) return '';
    const slotIndex = +ui.openSlot.slice(6), remaining = options.equippedIds.filter((_, n) => n !== slotIndex);
    return renderAbilityPicker({...options, slotIndex, filters: ui.abilityFilters,
      reasons: Object.fromEntries(options.abilities.map(a => [a.id, canEquip(a.id, remaining, options.learned, index)]).filter(([, why]) => why))});
  }
  const available = C.stock(snapshot, ui.charId, plans, ui.reserve);
  const visionView = (r, delta = '') => r ? { id: r.id, name: r.name, statsText: '', delta, text: r.description || '', effects: [] } : { id: -1, name: 'None', statsText: '', delta, text: '', effects: [] };
  if (ui.openSlot === 'vision') {
    const v = index.visions.get(Number(draft.visionId));
    return renderPicker({ key: 'vision', label: 'Resonance', current: visionView(v),
      choices: [visionView(null), ...snapshot.resonances.map(r => index.visions.get(r.id)).filter(Boolean).map(r => visionView(r))] });
  }
  const [slot, idxStr] = ui.openSlot.split(':'), i = Number(idxStr || 0);
  const label = slot === 'weapon' ? 'Weapon' : slot === 'armor' ? 'Armor' : `Accessory ${i + 1}`;
  const cur = Number(slot === 'accessory' ? draft.accessoryIds[i] : draft[slot + 'Id']);
  const { keys } = gearPriorities(), goal = C.priorityGoal(catalog, keys);
  const baseTotals = totals(draft).stats;
  const draftWith = id => { const d = structuredClone(draft); if (slot === 'accessory') d.accessoryIds[i] = id; else d[slot + 'Id'] = id; return d; };
  const deltaText = d => { const next = totals(d).stats;
    return CARD_STATS.map(([k, lbl]) => { const c = (Number(next[k]) || 0) - (Number(baseTotals[k]) || 0); return c ? `${c > 0 ? '+' : ''}${c} ${lbl}` : ''; }).filter(Boolean).join(', '); };
  const itemView = (id, delta = '') => { const item = index.equipment.get(Number(id)); return item ? { ...describeItem(item, index), statsText: statsText(item), delta }
    : { id: -1, name: 'Empty', statsText: '', delta, text: '', effects: [] }; };
  const list = C.candidates(catalog, native, C.stockForSlot(available, draft, slot, i), slot, goal);
  const ids = [-1, ...(cur > 0 && !list.some(x => x.id === cur) ? [cur] : []), ...list.map(x => x.id)];
  return renderPicker({ key: ui.openSlot, label, current: itemView(cur), choices: ids.map(x => itemView(x, x === cur ? '' : deltaText(draftWith(x)))) });
}

function patchAbilityPicker() {
  const picker = $('#slot-picker');
  if (!picker || !ui.openSlot?.startsWith('skill:')) return false;
  const options = abilityOptions();
  if (!options) return false;
  const slotIndex = +ui.openSlot.slice(6), remaining = options.equippedIds.filter((_, n) => n !== slotIndex);
  const { status, choicesHtml, emptyHtml } = renderAbilityChoices({...options, slotIndex, filters: ui.abilityFilters,
    reasons: Object.fromEntries(options.abilities.map(a => [a.id, canEquip(a.id, remaining, options.learned, index)]).filter(([, why]) => why))});
  const statusEl = $('#ability-picker-status'), choicesEl = $('#slot-picker .choices'), emptyEl = $('#ability-picker-empty');
  if (!statusEl || !choicesEl) return false;
  statusEl.textContent = status;
  choicesEl.innerHTML = choicesHtml;
  if (emptyEl) { emptyEl.textContent = emptyHtml; emptyEl.hidden = !emptyHtml; }
  return true;
}

// ---------- resonances ----------

// Everything a Resonance can grant: its finisher, base kit and every Awakening and Sync unlock.
function resonanceSources(v) {
  const sources = new Set([v.finishBlow, ...v.skillIds, ...v.passiveIds]);
  for (const row of C.mastery(v, owned(v.id), ui.perspective).rows)
    if (['ActiveSkill', 'PassiveSkill', 'MasterSkill'].includes(row.type)) sources.add(row.id);
  return sources;
}
function resonanceTextMatches(v, q) {
  if (!q || [v.name, ...v.roles].some(text => text.toLowerCase().includes(q))) return true;
  for (const id of resonanceSources(v)) {
    const item = index.skills.get(id) || index.passives.get(id) || index.masterSkills.get(id);
    if (item && [item.name, description(item, index), item.element].some(text => text?.toLowerCase().includes(q))) return true;
  }
  return false;
}
function showResonance(id) {
  const vision = index.visions.get(id);
  if (!vision) return;
  if (!owned(id)) ui.ownedOnly = false;
  if (!resonanceTextMatches(vision, ui.kitQ.trim().toLowerCase())) ui.kitQ = '';
  ui.kitId = id;
  view = 'resonances';
  scrollTo({top: 0});
}

function resonances() {
  const q = ui.kitQ.trim().toLowerCase(), mine = hasSave() && ui.ownedOnly;
  const list = catalog.visions.filter(v => (!mine || owned(v.id)) && resonanceTextMatches(v, q))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!list.some(v => v.id === ui.kitId)) ui.kitId = list[0]?.id ?? 0;
  const tierOf = id => catalog.legacyTiers.find(t => t.id === id)?.impact;
  return `<h1 class="visually-hidden">Resonances</h1><div class="stack">
    <section class="window res-controls" aria-label="Search Resonances">
      <div class="finder-top-row">
        <div class="finder-search-wrap"><input type="search" id="kit-q" data-key="kit-q" placeholder="Search Resonance names, roles, skills, or effects…" value="${h(ui.kitQ)}" aria-label="Search Resonances"></div>
        ${hasSave() ? `<label class="check"><input type="checkbox" id="owned-only" ${ui.ownedOnly ? 'checked' : ''}> Only mine</label>` : ''}
        <span class="dim small">${list.length} ${list.length === 1 ? 'Resonance' : 'Resonances'}</span>
      </div>
      <p class="dim small res-finder-link">Looking for an effect, like a heal or a debuff? The <button type="button" class="ghost small" data-find-effects>Finder</button> lists every ability and passive with the Resonance unlock that grants it.</p>
    </section>
    <div class="split">
      <section class="window" aria-label="Choose a Resonance">
        <ul class="gallery" role="listbox" aria-label="Resonances">${list.map(v => `<li role="option" tabindex="${v.id === ui.kitId ? 0 : -1}" data-kit="${v.id}" data-key="k${v.id}" aria-selected="${v.id === ui.kitId}" class="${hasSave() && !owned(v.id) ? 'notmine' : ''}">
          ${tierOf(v.id) ? `<span class="tier ${h(tierOf(v.id))}" title="Impact tier ${h(tierOf(v.id))}"><span class="visually-hidden">Impact tier </span>${h(tierOf(v.id))}</span>` : ''}${visionFace(v.id)}${h(v.name)}</li>`).join('')
          || `<li class="dim">Nothing matches.${mine ? ' Turn off “Only mine” to include other Resonances.' : ''}</li>`}</ul>
      </section>
      <section class="window" id="selection-detail">${index.visions.get(ui.kitId) ? kit(index.visions.get(ui.kitId)) : '<p class="dim">Pick a Resonance.</p>'}</section>
    </div>
  </div>`;
}

function kit(v) {
  const o = owned(v.id), m = C.mastery(v, o, ui.perspective), tier = catalog.legacyTiers.find(t => t.id === v.id);
  const next = o && m.rows.filter(r => !r.reached && r.kind === 'Sync').sort((a, b) => a.required - b.required)[0];
  const stages = kind => `<details data-keep="kit-${kind}-${v.id}" ${kind === 'Sync' && o ? 'open' : ''}><summary>${kind} unlocks</summary><ul class="skills">${m.rows.filter(r => r.kind === kind).map(r => `<li class="${r.reached ? 'got' : ''}">
    <b>${h(grantName(r))}</b> <span class="meta">at ${r.required} points${o ? (r.reached ? ', unlocked' : '') : ''}</span>${grantDesc(r) ? `<p>${h(grantDesc(r))}</p>` : ''}</li>`).join('')}</ul></details>`;
  return `<div class="hero">${visionFace(v.id, 'lg')}<div>
      <h2>${h(v.name)} ${tier ? `<span class="tier ${h(tier.impact)}" title="Impact tier ${h(tier.impact)}"><span class="visually-hidden">Impact tier </span>${h(tier.impact)}</span>` : ''}</h2>
      <p class="sub">${h(v.roles.join(', '))}, ${C.clean(v.attackType) === 'Magic' ? 'magic' : 'physical'} damage</p>
      ${o ? `<p class="small"><span class="owned">Yours.</span> Awakening ${m.awake}, ${h(name('characters', ui.perspective))}’s sync ${m.sync}.${next ? ` Next unlock at ${next.required} sync: ${h(grantName(next))}.` : ''}</p>` : hasSave() ? '<p class="dim small">Not in your save yet.</p>' : ''}
      ${o ? perspectivePicker('kit-perspective') : ''}
      ${tier ? `<p class="dim small tier-note">Impact tier ${h(tier.impact)} is a general ranking of this Resonance’s damage and kit from 28 September 2026. It doesn’t account for your gear, Sync or a specific fight. <button type="button" class="ghost small" data-about-tiers>How tiers were set</button></p>` : ''}
    </div></div>
    <h3>Finisher</h3><ul class="skills">${skillItem(index.skills.get(v.finishBlow))}</ul>
    ${stages('Awakening')}${stages('Sync')}`;
}

// ---------- about ----------

function about(openDetails = false) {
  const tiers = ['S', 'A', 'B', 'C'].map(t => [t, catalog.legacyTiers.filter(v => v.impact === t)]);
  const doc = file => `https://github.com/DylanElo/ffr-battle-companion/blob/main/docs/${file}`;
  return `<section>
    <h2 id="about-title">How it works</h2>
    <ul class="plain">
      <li>Your save is read in this browser tab and never uploaded. It only changes when you press Equip, as a new file you download.</li>
      <li>Choose the active party and optional reserves. The builder estimates damage over five rounds for the active party. Reserves use the remaining gear.</li>
      <li>Numbers come from the game’s own damage formulas and data: ${catalog.visions.length} Resonances, ${catalog.equipment.length} items, ${catalog.enemies.filter(e => e.isBoss).length} boss entries, including separate forms. They are estimates; a real fight can differ.</li>
      <li>You can stop the search and keep its best completed party while it compares more gear and abilities.</li>
      <li>Boss entries are base data. Some fights change stats or actions, and boss data can spoil later content.</li>
    </ul>
    <details${openDetails ? ' open' : ''}><summary>For the curious</summary>
      <p class="small"><a href="${doc('model-notes.md')}" target="_blank" rel="noopener">Model notes</a> · <a href="${doc('combat-verification.md')}" target="_blank" rel="noopener">What was verified against the game</a></p>
      <h3 id="about-tiers">Impact tiers</h3>
      <p class="dim small">${h(catalog.meta.legacyTierMethod)} Calculated on 28 September 2026.</p>
      <table><tbody>${tiers.map(([t, l]) => `<tr><td><span class="tier ${t}">${t}</span></td><td>${l.map(v => h(v.name)).join(', ') || '<span class="dim">None</span>'}</td></tr>`).join('')}</tbody></table>
      <h3>Source tables</h3>
      <table><thead><tr><th>Table</th><th>Rows</th><th>SHA-256</th></tr></thead><tbody>
      ${catalog.provenance.map(p => `<tr><td>${h(p.table)}</td><td>${p.rows}</td><td><code>${h(p.sha256)}</code></td></tr>`).join('')}</tbody></table>
    </details>
  </section>`;
}

// ---------- frame ----------

// A party result as plans: each member's gear, Resonance and abilities. Throws if any of them can't be equipped.
function partyPlans(members) {
  const next = Object.fromEntries(members.map(member => [member.characterId, { ...member.equipment, visionId: member.visionId,
    equippedSkillIds: member.selectedSkillSlots ?? member.evaluation.equippedSkillIds ?? [], recommendedActionId: member.evaluation.skillId,
    actionRoute: candidateActionRoute(member.evaluation) }]));
  for (const member of members) {
    const invalid = C.validPlan(catalog, snapshot, member.characterId, next[member.characterId], next, false);
    if (invalid) throw new Error(invalid);
  }
  return next;
}
const optimizerController = createOptimizerController({ getCatalog: () => catalog, getSnapshot: () => snapshot, getFaces: () => faces, rerender: () => render(), isVisible:()=>view==='party',
  getEffectPlans:effectPlans, getHeldPlans:()=>plans, getReserveOthers:()=>ui.reserve, getPlans: () => plans,
  workbenchUi: typeof wbUi === 'undefined' ? null : { ...wbUi, dropUnavailable, learnedForBuild, canEquipAbility: canEquip, candidateActionRoute },
  getSuggestedBossId: ids => typeof suggestedBoss === 'function' ? (suggestedBoss(ids)?.id ?? 0) : 0,
  getPartyLevel: ids => typeof partyLevel === 'function' ? partyLevel(ids) : 1,
  getConstraintsHtml: mode => typeof constraintsStrip === 'function' ? constraintsStrip(mode) : '',
  getSoloBusy: () => Boolean(ui.deep?.busy),
  getSoloProgress: () => ui.deep?.progress || '',
  // A Workbench solo search that refused (lock conflict) or found nothing explains why there.
  getSoloNote: () => ui.deep && !ui.deep.busy && ui.deep.workbenchCharId ? (ui.deep.error || ui.deep.note || '') : '',
  // Same as the Builder's Stop: keep the best completed build, or clear the busy state.
  cancelSolo: () => { if (deepStop) deepStop(); else { cancelDeep(); ui.deep = null; render(); } },
  getUnlocksState: () => ui.unlocks,
  onToast: msg => toast(msg),
  optimizeMember: (cid, build, scen) => {
    if (ui.deep?.busy) return;
    deepSearch({ characterId: cid, build, scenario: scen });
  },
  previewUnlocks: (cid, build, scen) => {
    findUnlocks({ characterId: cid, build, scenario: scen });
  },
  toggleRequestedEffect: (cid, status, checked) => {
    const selected = new Set(goalFor(cid).assumedEffects);
    if (checked) selected.add(status); else selected.delete(status);
    setGoal(cid, { assumedEffects: [...selected] });
  },
  saveWorkbenchPlans: batch => {
    // Stage the whole batch before validating, so a swap between two batch members is checked
    // against both new builds rather than against whichever member happens to be validated first.
    const merged = { ...plans };
    const staged = Object.entries(batch).map(([idStr, build]) => [Number(idStr),
      { ...structuredClone(build), equippedSkillIds: [...(build.equippedSkillIds || [])].filter(x => x > 0) }]);
    for (const [id, clean] of staged) merged[id] = clean;
    for (const [id, clean] of staged) {
      const prob = C.validPlan(catalog, snapshot, id, clean, merged, ui.reserve);
      if (prob) { toast(`${name('characters', id)}: ${prob}`); return false; }
    }
    for (const [id, clean] of staged) {
      const saved = snapshot.characters.find(c => c.id === id);
      if (saved && sameDraft(clean, saved.equipment, saved)) delete merged[id];
    }
    cancelDeep(); ui.deep = null;
    plans = merged;
    if (ui.charId && !draft) setDraft();
    else if (ui.charId && plans[ui.charId]) setDraft(plans[ui.charId]);
    const stored = storePlans();
    if (stored) toast('Saved workbench changes to plans.');
    return stored;
  },
  equipWorkbenchSave: (members, activeIds) => {
    const combined = partyPlans(members);
    for (const [id, plan] of Object.entries(plans || {})) {
      if (combined[id]) continue;
      if (!C.validPlan(catalog, snapshot, Number(id), plan, combined, false)) combined[id] = plan;
    }
    return applyPlans(combined, activeIds).catch(e => error(e.message));
  },
  stageParty: members => {
    const next = partyPlans(members);
    const changes = [];
    for (const id of Object.keys(ui.unavailablePlans || {})) {
      if (next[id] && !plans[id]) changes.push(`Replace ${name('characters', id)}’s saved plan that currently needs review.`);
    }
    for (const [id, plan] of Object.entries(plans)) {
      if (next[id]) {
        next[id].locks = retainedLocks(plan, next[id]);
        const saved = snapshot.characters.find(c => c.id === Number(id));
        if (!sameDraft(plan, next[id], saved)) {
          changes.push(`Replace ${name('characters', id)}’s kept build with the party build.`);
        }
      } else {
        const reason = C.validPlan(catalog, snapshot, id, plan, next, false);
        if (reason) changes.push(`Remove ${name('characters', id)}’s kept build. ${reason}`);
        else next[id] = plan;
      }
    }
    if (changes.length && !window.confirm(['Apply these changes to your saved plans?', ...changes].join('\n\n'))) return;
    cancelDeep(); ui.deep = null;
    plans = next; ui.charId = members[0].characterId;
    const stored = storePlans();
    setDraft(next[ui.charId]); view = 'characters'; scrollTo({ top: 0 });
    if (stored) toast('Party planned. You can adjust their gear here.');
  },
  canEquip: () => !!saveFile, equipParty: (members,activeIds) => {
    const combined = partyPlans(members);
    const omitted = [];
    for (const [id, plan] of Object.entries(plans || {})) {
      if (combined[id]) continue;
      const reason = C.validPlan(catalog, snapshot, Number(id), plan, combined, false);
      if (reason) omitted.push(`${name('characters', id)}: ${reason}`);
      else combined[id] = plan;
    }
    if (omitted.length && !window.confirm(['Some kept plans outside this party cannot be equipped alongside it and will be omitted:', ...omitted].join('\n\n'))) return Promise.resolve();
    return applyPlans(combined, activeIds);
  }, shareParty });

// Copies a picture of the party for Discord in the chosen shape. A single build is already compact, so it stays wide.
// Browsers without image clipboard support get it as a download instead.
async function shareParty(party, { enemyId, against, current, heading = 'Your party' }) {
  const boss = against === 'general' ? null : index.enemies.get(Number(enemyId));
  const weak = boss ? enemyRes(boss).filter(([, r]) => r === 'Weakness').map(([e]) => e) : [];
  const single = party.members.length === 1, square = !single && picture === 'square';
  const image = partyImage(shareCard(party, index, { heading, title: boss ? `${boss.name} (Lv ${boss.level})` : 'Any fight', current, weak }), { faces, bossId: boss?.id, square });
  const prefix = single ? `build-${name('characters', party.members[0].characterId)}` : 'party';
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
    toast('Image copied. Paste it into Discord.');
  } catch {
    try { download(await image, `${prefix}-${boss?.name || 'any-fight'}`.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png'); toast('Image saved to your downloads.'); }
    catch (e) { error(e.message); }
  }
}
// Phones get shorter result pages and folded filters, so results start on the first screen.
const compactScreen = () => matchMedia('(max-width: 600px)').matches;
const finderPageSize = () => compactScreen() ? 20 : 60;
function finder() {
  const targetChar = Number(ui.finder.characterId) || Number(ui.charId) || 0;
  let activePlans = plans;
  if (hasSave() && ui.finderFrom === 'party' && optimizerController) {
    const { manualPartyIds, benchIds } = optimizerController.roster();
    for (const id of [...manualPartyIds, ...benchIds]) optimizerController.draftFor(id);
    activePlans = optimizerController.stockPlans();
  }
  const available = hasSave() && targetChar ? C.stock(snapshot, targetChar, activePlans, ui.reserve) : hasSave() ? C.ownedStock(snapshot) : new Map();
  return `<h1 class="visually-hidden">Finder</h1>${renderFinder({ catalog, snapshot, state: ui.finder, plans: activePlans, reserve: ui.reserve, available, charId: targetChar || ui.charId, charFace, core: C, stats: globalThis.CompanionStats,
    pageSize: finderPageSize(), foldFilters: compactScreen() })}`;
}
const RENDER = { party, bosses, characters, resonances, finder };

function activateCatalog(next, record) {
  optimizerController.cancel(); cancelDeep(); ui.deep = null; warmCandidate = null; pending=null;
  buildActionCache.delete(snapshot);
  const selected = snapshot.characters.find(c => c.id === ui.charId);
  const previousBuild = plans[ui.charId] || selected?.equipment;
  const wasEditing = draft && previousBuild && !sameDraft(draft,previousBuild,selected);
  catalog = next; installedRecord = record;
  indexEncounterVariants(catalog.enemies);
  index = Object.fromEntries(['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills', 'effects', 'enemies']
    .map(key => [key, new Map(catalog[key].map(row => [row.id, row]))]));
  if (hasSave()) {
    restorePlans({plans: {...ui.unavailablePlans, ...plans}, goals});
    if (!wasEditing) setDraft();
    else if (draft) {
      clearDraftCommand();
      if (draft.visionId > 0 && !index.visions.has(Number(draft.visionId))) { draft.visionId = -1; draft.locks.vision = false; }
      if (draft.weaponId > 0 && !index.equipment.has(Number(draft.weaponId))) { draft.weaponId = -1; draft.locks.weapon = false; }
      if (draft.armorId > 0 && !index.equipment.has(Number(draft.armorId))) { draft.armorId = -1; draft.locks.armor = false; }
      if (Array.isArray(draft.accessoryIds)) draft.accessoryIds = draft.accessoryIds.map((id, i) => {
        if (id > 0 && !index.equipment.has(Number(id))) { draft.locks.accessories[i] = false; return -1; }
        return id;
      });
      const learned = learnedFor(draft.visionId);
      if (learned && Array.isArray(draft.equippedSkillIds)) {
        const { kept } = dropUnavailable(draft.equippedSkillIds.filter(x => x > 0), learned);
        draft.equippedSkillIds = draft.equippedSkillIds.map(x => kept.includes(x) ? x : -1);
        draft.locks.skillIds = (draft.locks?.skillIds || []).filter(x => kept.includes(x));
      }
    }
  }
}

let displayedCatalog, displayedSnapshot;
function renderCatalogPanel() {
  if (catalog !== displayedCatalog || snapshot !== displayedSnapshot) {
    displayedCatalog = catalog; displayedSnapshot = snapshot;
    const {recognized, total, missing} = catalogCoverage(snapshot.resonances, index.visions);
    const manager = $('#manage-catalog');
    manager.disabled = false;
    manager.textContent = missing.length ? `Game data · ${missing.length} missing` : 'Game data';
    $('#catalog-source').textContent = installedRecord
      ? `${installedRecord.name} · ${catalog.visions.length} Resonances in the installed catalog.`
      : `Built-in catalog · ${catalog.visions.length} Resonances.`;
    $('#catalog-coverage').hidden = !hasSave();
    $('#catalog-coverage').textContent = `${recognized} of ${total} owned Resonances available to the builder.`;
    $('#catalog-missing').hidden = !missing.length;
    $('#catalog-missing-ids').textContent = missing.map(id => `#${id}`).join(', ');
    const warnings = installedRecord?.overlay.warnings || [];
    $('#catalog-warnings').hidden = !warnings.length;
    $('#catalog-warning-list').replaceChildren(...warnings.map(message => {
      const li = document.createElement('li'); li.textContent = message; return li;
    }));
  }
  $('#catalog-reset').hidden = !installedRecord;
  $('#catalog-file').disabled = $('#catalog-reset').disabled = catalogBusy;
  $('#catalog-message').textContent = catalogMessage;
  $('#catalog-message').hidden = !catalogMessage;
}

async function changeCatalog(file) {
  if (catalogBusy) return;
  catalogBusy = true; catalogMessage = file ? 'Reading Studio catalog…' : 'Restoring built-in game data…'; renderCatalogPanel();
  try {
    const record = file ? {name: file.name, overlay: JSON.parse(await file.text())} : null;
    const next = record ? mergeInstalledCatalog(builtInCatalog, record.overlay) : builtInCatalog;
    try {
      await writeInstalledCatalog(record);
      catalogMessage = record ? 'Installed catalog ready. This browser will use it next time.' : 'Built-in game data restored.';
    } catch {
      catalogMessage = 'Game data updated for this tab. Browser storage is unavailable and this choice may change after reload.';
    }
    activateCatalog(next, record);
    render();
  } catch (e) {
    catalogMessage = `Couldn’t import this catalog. ${e instanceof SyntaxError ? 'Choose the JSON file from the Studio exporter.' : e.message}`;
  } finally {
    catalogBusy = false; $('#catalog-file').value = ''; renderCatalogPanel();
  }
}

function contextBar() {
  if (!hasSave() || view === 'characters' || view === 'party') return '';
  const fight = currentFight(), boss = fight === 'general' ? null : index.enemies?.get(fight);
  const weak = boss ? enemyRes(boss).filter(([, r]) => r === 'Weakness').map(([x]) => x) : [];
  const plannedIds = Object.keys(plans).map(Number).filter(id => index.characters?.has(id));
  return `<div class="context-bar" role="region" aria-label="Current fight and saved plans">
    <div class="context-fight">
      ${boss ? `${enemyFace(boss.id, 'sm')}<div class="context-text"><span><span class="dim small">Current fight</span> <b>${h(boss.name)}</b> <span class="dim small">${h(encounterLevel(boss))}</span></span>${weak.length ? `<span class="context-weak"><span class="dim small">Weak to</span> ${weak.map(x => el(x)).join('')}</span>` : ''}</div>
        <button type="button" class="ghost small" data-inspect-boss="${boss.id}">Boss info</button>
        ${weak.length ? `<button type="button" class="ghost small" data-find-elements="${h(weak.join(','))}">Find ${h(weak.join('/'))} gear</button>` : ''}`
        : '<span class="dim small">Current fight: Any fight</span>'}
    </div>
    ${plannedIds.length ? `<div class="context-plans"><span class="party" title="Planned characters">${plannedIds.map(id => charFace(id, 'sm')).join('')}</span>
        <span class="planned">${plannedIds.length} planned</span>
        ${saveFile ? '<button type="button" class="primary small" data-apply-plans>Equip plans in save</button>' : ''}</div>` : ''}
  </div>`;
}

let renderedSave, renderedPlans, renderedFile;
function renderSession() {
  const planCount = Object.keys(plans).length;
  if (renderedSave === snapshot && renderedPlans === planCount && renderedFile === saveFile) return;
  renderedSave = snapshot; renderedPlans = planCount; renderedFile = saveFile;
  $('#save').innerHTML = hasSave()
    ? `<b>${h(snapshot.source.fileName)}</b><span class="dim small">${recruited().length} characters · ${snapshot.resonances.length} Resonances</span>
       <label class="load"><input type="file" accept=".sav" data-pick><span>Load another save</span></label>
       ${planCount && saveFile ? `<button type="button" data-apply-plans>Equip ${planCount} ${planCount === 1 ? 'plan' : 'plans'}</button>` : ''}`
    : `<label class="load"><input type="file" accept=".sav" data-pick><span>Load your save</span></label>${whereHelp}`;
}

function revealSelectedRow() {
  const row = $('.pick [aria-selected=true]');
  if (!row) return;
  const list = row.closest('.pick'), bounds = row.getBoundingClientRect(), frame = list.getBoundingClientRect();
  if (list.scrollWidth > list.clientWidth) {
    if (bounds.right > frame.right) list.scrollLeft += bounds.right - frame.right;
    else if (bounds.left < frame.left) list.scrollLeft += bounds.left - frame.left;
  }
  if (list.scrollHeight > list.clientHeight) {
    if (bounds.bottom > frame.bottom) list.scrollTop += bounds.bottom - frame.bottom;
    else if (bounds.top < frame.top) list.scrollTop += bounds.top - frame.top;
  }
}

// Chips, tabs and checkboxes drawn from data carry no id. After a redraw, find the same control by the attributes
// it was drawn with, so keyboard users keep their place instead of starting over at the top of the page.
const VOLATILE_ATTRIBUTES = new Set(['data-initial-open', 'data-committed-value']);
function focusSignature(el) {
  const app = $('#app');
  if (!el || el === app || !app.contains(el)) return null;
  const kept = [...el.attributes].filter(a => a.name.startsWith('data-') ? !VOLATILE_ATTRIBUTES.has(a.name)
    : a.name === 'name' || (a.name === 'value' && ['checkbox', 'radio'].includes(el.type)));
  return kept.length ? {selector: el.localName + kept.map(a => `[${a.name}="${CSS.escape(a.value)}"]`).join(''), className: el.className} : null;
}
function sameControl({selector, className}) {
  const matches = [...$('#app').querySelectorAll(selector)];
  return matches.find(e => e.className === className) || matches[0] || null;
}

// Each page has its own address, so Back and Forward move between pages and a boss or Resonance can be linked.
const PAGE_NAMES = { ...Object.fromEntries(VIEWS), characters: 'Character loadout' };
const pageAddress = () => '#' + (view === 'party' ? 'builder' : view) + (view === 'bosses' && ui.bossId ? '/' + ui.bossId : view === 'resonances' && ui.kitId ? '/' + ui.kitId : '');
let addressedView = null;
function syncAddress() {
  const subject = view === 'bosses' && index.enemies?.has(ui.bossId) ? fightName(ui.bossId)
    : view === 'resonances' && index.visions?.has(ui.kitId) ? name('visions', ui.kitId)
    : view === 'characters' && hasSave() && index.characters?.has(ui.charId) ? name('characters', ui.charId) : '';
  document.title = [subject, PAGE_NAMES[view], 'Resonance Battle Companion'].filter(Boolean).join(' · ');
  const address = pageAddress();
  // A new page is a history entry; a new selection on the same page only updates the address.
  if (location.hash !== address) try { history[addressedView && addressedView !== view ? 'pushState' : 'replaceState'](null, '', address); } catch {}
  addressedView = view;
}
function openAddress(hash) {
  const [route, id] = String(hash || '').replace(/^#/, '').split('/');
  const page = route === 'builder' ? 'party' : route;
  if (!Object.hasOwn(PAGE_NAMES, page)) return false;
  if (page === 'bosses' && index.enemies.has(Number(id))) inspectBoss(Number(id));
  else if (page === 'resonances' && index.visions.has(Number(id))) showResonance(Number(id));
  else view = page;
  return true;
}
addEventListener('popstate', () => {
  if (!catalog) return;
  if (location.hash === '#character-loadout' && view === 'characters') {
    const loadout = document.getElementById('character-loadout');
    loadout?.scrollIntoView?.({ block: 'start' });
    loadout?.focus?.({ preventScroll: true });
    return;
  }
  go(() => { ui.openSlot = null; if (!openAddress(location.hash)) view = 'party'; });
});
// Leaving the page drops the loaded save, so warn while work would be lost with it.
addEventListener('beforeunload', e => {
  if (ui.deep?.busy || ui.unlocks?.busy || optimizerController.isBusy() || ui.plansSessionOnly) { e.preventDefault(); e.returnValue = ''; }
});

function patchRegion(container, html, { restoreFocusSelector = null } = {}) {
  if (!container) return;
  const scrollables = [...container.querySelectorAll('.pick, .gallery, .comparison-scroll')]
    .map((el, i) => [i, el.scrollTop, el.scrollLeft]);
  const panels = 'details[data-keep], [data-party-member] details';
  const detailKey = d => d.dataset.keep || JSON.stringify([d.closest('[data-party-member]')?.dataset.partyMember, d.querySelector('summary')?.textContent]);
  const disclosureStates = new Map([...container.querySelectorAll(panels)].map(d => [detailKey(d), { open: d.open, initial: d.dataset.initialOpen === 'true' }]));
  container.classList?.add('no-details-anim');
  container.innerHTML = html;
  for (const d of container.querySelectorAll(panels)) {
    const previous = disclosureStates.get(detailKey(d)), initial = d.open;
    d.dataset.initialOpen = String(initial);
    if (previous && (previous.open || previous.initial === initial)) d.open = previous.open;
  }
  const nextScrollables = [...container.querySelectorAll('.pick, .gallery, .comparison-scroll')];
  for (const [i, top, left] of scrollables) {
    if (nextScrollables[i]) { nextScrollables[i].scrollTop = top; nextScrollables[i].scrollLeft = left; }
  }
  requestAnimationFrame?.(() => container.classList?.remove('no-details-anim'));
  return restoreFocusSelector ? container.querySelector(restoreFocusSelector) : null;
}

function render() {
  renderCatalogPanel();
  renderSession();
  const active = document.activeElement, key = active?.dataset?.key, activeId = active?.id, sel = active?.selectionStart;
  const signature = key || activeId ? null : focusSignature(active);
  const nav = $('#app-nav');
  if (!nav.firstElementChild) nav.innerHTML = `<ul>${VIEWS.map(([id, label]) =>
    `<li><button type="button" data-view="${id}">${label}</button></li>`).join('')}</ul>`;
  for (const item of nav.querySelectorAll('button')) {
    if (item.dataset.view === (view === 'characters' ? 'party' : view)) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  const appEl = $('#app');
  appEl.dataset.view = view;
  patchRegion(appEl, `${contextBar()}${RENDER[view]()}`);
  const wbMobileOpen = view === 'party' && hasSave() && !matchMedia('(min-width: 900px)').matches && optimizerController.state?.workbenchOpenSlot;
  const host = $('#picker-host'), wantKey = view === 'characters' && ui.openSlot ? `${ui.charId}:${ui.openSlot}` : wbMobileOpen ? `wb:${optimizerController.selectedWorkbenchChar()}:${optimizerController.state.workbenchOpenSlot}` : '';
  let picker = $('#slot-picker');
  if (host) {
    if (!wantKey) {
      if (picker?.open) try { picker.close(); } catch {}
      if (host.innerHTML) host.innerHTML = '';
      host.dataset.slot = '';
      picker = null;
    } else {
      // The docked Workbench picker has no in-place patcher on narrow screens: rebuild its body
      // whenever the query, sort, filters, stock or combat deltas change, keeping the dialog open.
      const wbChar = wbMobileOpen ? optimizerController.selectedWorkbenchChar() : 0;
      const wbDraft = wbChar ? optimizerController.draftFor(wbChar) : null;
      const wbBody = wbChar && wbDraft ? wbUi.renderDockedPicker({
        catalog, snapshot, indexes: index, charId: wbChar, draftBuild: wbDraft, plans: optimizerController.stockPlans(wbChar), reserve: ui.reserve,
        slotKey: optimizerController.state.workbenchOpenSlot, slotQuery: optimizerController.state.slotQuery,
        slotSort: optimizerController.state.slotSort, abilityFilters: optimizerController.state.abilityFilters,
        slotDeltas: optimizerController.slotDeltasFor(wbChar, optimizerController.state.workbenchOpenSlot),
      }).replace('data-wb-close-picker', 'data-close-picker') : '';
      if (picker?.open && host.dataset.slot === wantKey) {
        if (wbMobileOpen && wbBody && wbBody !== lastDockedPickerBody) {
          const scroll = picker.scrollTop; picker.innerHTML = wbBody; picker.scrollTop = scroll;
          lastDockedPickerBody = wbBody;
        }
      } else {
        const pickerScroll = picker?.scrollTop || 0;
        if (wbMobileOpen) {
          host.innerHTML = wbBody ? `<dialog class="window slot-picker" id="slot-picker" aria-label="Choose a piece">${wbBody}</dialog>` : '';
          lastDockedPickerBody = wbBody;
        } else {
          host.innerHTML = buildSlotPickerMarkup();
        }
        host.dataset.slot = wantKey;
        picker = $('#slot-picker');
        if (picker) {
          if (!picker.open) picker.showModal();
          if (!wbMobileOpen && $('#slot-q')) { $('#slot-q').value = ui.slotQ; filterPicker(); }
          picker.scrollTop = pickerScroll;
        }
      }
    }
  }
  let target = key ? [...document.querySelectorAll('[data-key]')].find(e => e.dataset.key === key)
    : activeId && document.getElementById(activeId);
  if (key === 'party-build-action' && target?.closest('details:not([open])')) target = $('#party-result-title');
  if (!target && signature && !active.isConnected) target = sameControl(signature);
  if (target) {
    target.focus({ preventScroll: true });
    if (sel != null && ['search', 'text', 'number'].includes(target.type)) {
      try { target.setSelectionRange(sel, sel); } catch {}
    }
  }
  if (!picker) revealSelectedRow();
  syncAddress();
  if (ui.revealDetail) {
    ui.revealDetail = false;
    if (matchMedia('(max-width: 880px)').matches) $('#selection-detail')?.scrollIntoView({block: 'start'});
  }
}

function filterPicker() {
  const choices = [...document.querySelectorAll('#slot-picker .choice')], term = ui.slotQ.trim().toLowerCase();
  for (const choice of choices) choice.hidden = !choice.textContent.toLowerCase().includes(term);
  const count = choices.filter(c => !c.hidden).length;
  $('#picker-count').textContent = `${count} ${count === 1 ? 'choice' : 'choices'}`;
  $('#picker-empty').hidden = count > 0;
}
function closePicker() {
  if (view === 'party' && optimizerController?.state) {
    const key = optimizerController.state.workbenchOpenSlot;
    optimizerController.closeSlotPicker();
    render();
    [...document.querySelectorAll('[data-open-slot]')].find(b => b.dataset.openSlot === key)?.focus({ preventScroll: true });
    return;
  }
  const key = ui.openSlot; ui.openSlot = null; ui.slotQ = ''; render();
  [...document.querySelectorAll('[data-open-slot]')].find(b => b.dataset.openSlot === key)?.focus({ preventScroll: true });
}
document.addEventListener('cancel', e => { if (e.target.id === 'slot-picker') { e.preventDefault(); closePicker(); } }, true);
document.addEventListener('toggle', e => { if (e.target.isConnected && e.target.id === 'workspace-transfer-panel') ui.transferOpen = e.target.open; }, true);

// Page-level changes animate with View Transitions (where supported). When a list item was
// clicked, its portrait is the one that flies into the hero slot; otherwise pages just crossfade.
let viewTransitionTicket = 0;
function go(update, from) {
  const previous = view, ticket = ++viewTransitionTicket;
  const run = () => {
    if (ticket !== viewTransitionTicket) return;
    update(); render();
    if (view !== previous) {
      const title = $('#app h1, #app h2');
      if (title) { title.tabIndex = -1; title.focus({preventScroll:true}); }
      scrollTo({top:0});
    }
  };
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return run();
  const hero = $('.hero .face, .card-head .face'), face = from?.querySelector('.face');
  if (hero) hero.style.viewTransitionName = 'none';
  if (face) face.style.viewTransitionName = 'hero-face';
  // Apply state update after ViewTransition capture, or guarded by ticket against superseding navigation.
  const t = document.startViewTransition(run);
  for (const p of [t.ready, t.finished, t.updateCallbackDone]) p.catch(() => {});
}

const download = (bytes, fileName) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  a.download = fileName; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

// Writes plans into a copy of the loaded save, then walks the player through swapping it in. Each download is its
// own click: browsers ask before letting a page start a second download, and players miss that prompt.
let equipRun=0;
async function applyPlans(toWrite = plans, activeIds) {
  const id=++equipRun, source=saveFile, data=snapshot, gameCatalog=catalog;
  const active=()=>id===equipRun && source===saveFile && data===snapshot && gameCatalog===catalog;
  error();pending=null;
  try {
    // Chrome refuses to read a picked file that changed on disk since it was picked.
    const original = new Uint8Array(await source.arrayBuffer().catch(() => { throw new Error(SAVE_CHANGED); }));
    if(!active())return;
    const { bytes, removed } = await savedWithPlans(original, data, toWrite, { catalog:gameCatalog, core: C, stats: globalThis.CompanionStats });
    if(!active())return;
    const file = source.name, base = file.replace(/\.sav$/i, '');
    pending = { backup: [original, `${base} (backup).sav`], save: [bytes, file] };
    const savedParty = (data.party || []).filter(id => id > 0);
    const lineupChanged = activeIds?.length && (activeIds.length !== savedParty.length || activeIds.some((id, i) => id !== savedParty[i]));
    const lineup = lineupChanged ? activeIds.map(id => h(name('characters', id))).join(' → ') : '';
    $('#about-body').innerHTML = `<h2 id="about-title">Equip in your save</h2>
      <ol class="checklist">
        <li>Close the game.</li>
        <li><button type="button" data-download="backup">Download a backup</button></li>
        <li><button type="button" class="primary" data-download="save">Download the new save</button></li>
        <li>Open <code>${h(SAVE_DIR)}</code> <button type="button" class="ghost" data-copy-path>Copy</button>, then the numbered folder.
          Replace <b>${h(file)}</b> with the new one. <span class="dim small">If your browser added a number to its name, remove it.</span></li>
        <li>Start the game${lineup ? ` and set your active party in this order: <b>${lineup}</b>` : ' and check your equipped loadouts'}.</li>
      </ol>
      ${removed.length ? `<details><summary>Taken off other characters (${removed.length})</summary><ul class="notes">${removed.map(r => `<li>${h(r)}</li>`).join('')}</ul></details>` : ''}
      <p class="dim small">Something wrong? Put the backup back under the name ${h(file)}.</p>`;
    if(!$('#about').open)$('#about').showModal();
  }catch(e){if(active())throw e;}
}
function exportPlans() {
  const content = { created: new Date().toISOString(), save: snapshot.source.fileName, note: 'Gear plans from Resonance Battle Companion. Not a game save.',
    plans: Object.entries(plans).map(([id, p]) => ({ characterId: Number(id), character: name('characters', id), weapon: name('equipment', p.weaponId), armor: name('equipment', p.armorId),
      accessories: p.accessoryIds.map(a => name('equipment', a)), resonance: name('visions', p.visionId), ids: p })) };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }));
  a.download = 'ffr-gear-plans.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

document.addEventListener('click', e => {
  const menu = document.getElementById('session-menu');
  if (menu?.open && !menu.contains(e.target) && !e.target.closest('dialog')) menu.open = false;
  if (e.target.closest('[data-copy-path]')) {
    navigator.clipboard.writeText(SAVE_DIR).then(() => toast('Copied. Paste it into the file window’s address bar.'), () => toast(SAVE_DIR));
    return;
  }
  if (e.target.closest?.('#skip-link')?.id === 'skip-link') {
    const target = $('#app h1, #app h2') || $('#app');
    target.tabIndex = -1; target.focus(); return;
  }
  const t = e.target.closest('button, [data-enemy], [data-char], [data-kit]'); if (!t || !catalog) return;
  if (t.id === 'manage-catalog') { if(!$('#catalog-dialog').open)$('#catalog-dialog').showModal(); return; }
  if (t.id === 'catalog-reset') { changeCatalog(null); return; }
  if (t.dataset.download) {
    const [bytes, fileName] = pending?.[t.dataset.download] || [];
    if (bytes) {
      download(bytes, fileName); t.textContent = t.dataset.download === 'backup' ? 'Backup downloaded ✓' : 'New save downloaded ✓';
      if (t.dataset.download === 'save') { ui.saveDownloaded = true; render(); }
    }
    return;
  }
  if (t.dataset.picture) { setPicture(t.dataset.picture); render(); return; }
  if ('focusLoadout' in t.dataset) {
    const loadout = document.getElementById('character-loadout');
    loadout?.scrollIntoView?.({ block: 'start' });
    loadout?.focus?.({ preventScroll: true });
    return;
  }
  if (t.dataset.planEffects) {
    const id = Number(t.dataset.planEffects), goal = goalFor(id);
    if (!draft || id!==ui.charId || ui.deep?.busy || blockedByPartySearch()) return;
    const build=selectedPartyBuild(id,goal),problem=handoffProblem(id,build);
    if (problem) { toast(problem); return; }
    if (!optimizerController.includeCharacter(id,build,goal)) { toast('Your active party is full. Choose this character in a party or bench slot first.'); return; }
    go(() => {
      const target=optimizerController.teamScenario().enemyId;
      if (target !== 'general') ui.enemyId = target;
      ui.fightChosen = true;
      ui.handoff={characterId:id,saveHash:snapshot.source.sha256,goal};
      view = 'party'; scrollTo({top:0});
    });
    return;
  }
  if (t.dataset.partyFor) {
    // A running party search keeps its encounter; show it instead of silently starting over.
    if (optimizerController.isBusy() && (+t.dataset.partyFor !== ui.enemyId || optimizerController.against() !== 'enemy')) {
      blockedByPartySearch(); go(() => { view = 'party'; scrollTo({top: 0}); }); return;
    }
    go(() => { ui.enemyId = +t.dataset.partyFor; ui.fightChosen = true; optimizerController.setAgainst('enemy'); view = 'party'; scrollTo({ top: 0 }); }); return; }
  if (t.dataset.editPartyCharacter) {
    const id = Number(t.dataset.editPartyCharacter);
    if (!recruited().some(c => c.id === id) || (id !== ui.charId && blockedByBuild())) return;
    go(() => {
      if (ui.charId !== id) {
        cancelDeep(); ui.deep = null; ui.charId = ui.perspective = id; setDraft();
      }
      view = 'characters'; scrollTo({top: 0});
    });
    return;
  }
  if (t.dataset.characterFor) {
    if (blockedByBuild()) return;
    go(() => {
      cancelDeep(); ui.deep = null;
      if (ui.charId !== ui.perspective) { ui.charId = ui.perspective; setDraft(); }
      setGoal(ui.charId, {enemyId: +t.dataset.characterFor});
      view = 'characters'; scrollTo({top: 0});
    });
    return;
  }
  if (t.dataset.view) {
    if (t.dataset.view !== view) {
      ui.finderFrom = t.dataset.view === 'finder' && view === 'party' ? 'party' : null;
      go(() => { view = t.dataset.view; });
    }
    return;
  }
  // A tap (not a key press) on a stacked phone layout shows the chosen entry's details below the list.
  if (t.dataset.enemy) { if (+t.dataset.enemy !== ui.bossId) go(() => { ui.bossId = +t.dataset.enemy; ui.revealDetail = e.detail > 0; }, t); return; }
  if (t.id === 'how') { $('#about-body').innerHTML = about(); if(!$('#about').open)$('#about').showModal(); return; }
  if ('aboutTiers' in t.dataset) {
    $('#about-body').innerHTML = about(true); if(!$('#about').open)$('#about').showModal();
    $('#about-tiers')?.scrollIntoView({block: 'start'}); return;
  }
  if (t.dataset.kit) {
    go(() => {
      if (view === 'resonances') { ui.kitId = +t.dataset.kit; ui.revealDetail = e.detail > 0; }
      else {
        if (view === 'finder' && recruited().some(member => member.id === ui.finder.characterId)) ui.perspective = ui.finder.characterId;
        showResonance(+t.dataset.kit);
      }
    }, t); return;
  }
  if (t.dataset.char) { switchBuildCharacter(Number(t.dataset.char),t); return; }
  if (t.dataset.inspectBoss) { go(() => inspectBoss(+t.dataset.inspectBoss)); return; }
  if (t.dataset.findElements) {
    const els = t.dataset.findElements.split(',').filter(Boolean);
    go(() => {
      ui.finder = { ...defaultFinderState(), elements: els, matchMode: els.length > 1 ? 'any' : 'all', characterId: view === 'characters' ? ui.charId : 0 };
      view = 'finder'; scrollTo({ top: 0 });
    }); return;
  }
  if (t.dataset.clearConstraint) {
    const key = t.dataset.clearConstraint;
    if (key === 'reserve') { if (blockedByBuild() || blockedByPartySearch()) return; cancelDeep(); ui.deep = null; ui.reserve = !ui.reserve; optimizerController.invalidate(); render(); return; }
    if (key === 'party-roles' || key === 'party-scenario' || key === 'party-kept') {
      if (blockedByPartySearch()) return;
      optimizerController.clearConstraint?.(key.slice(6)); render(); return;
    }
    if (key === 'outside-plans') {
      if (blockedByPartySearch()) return;
      // go() may defer the update into a View Transition: open the panel once that render ran.
      go(() => {
        view = 'characters'; scrollTo({ top: 0 });
        queueMicrotask(() => { const opts = document.querySelector('details.roster-options'); if (opts) opts.open = true; });
      });
      return;
    }
    if (key.startsWith('wb-char-')) {
      // The Workbench's selected character, not the Characters page's.
      const id = optimizerController.selectedWorkbenchChar?.(), part = key.slice(8);
      if (!id || blockedByBuild() || blockedByPartySearch()) return;
      const req = goalFor(id).requirements;
      if (part === 'assumed') { setGoal(id, { assumedEffects: [] }); optimizerController.invalidate(); }
      else if (part === 'action') setGoal(id, { actionId: 0 });
      else if (part === 'minHp') setGoal(id, { requirements: { ...req, minHp: '' } });
      else if (part === 'element') setGoal(id, { requirements: { ...req, element: '' } });
      else if (part === 'survive') setGoal(id, { requirements: { ...req, survive: false } });
      cancelDeep(); ui.deep = null; render(); return;
    }
    if (!ui.charId || blockedByBuild()) return;
    if (key === 'char-locks' && draft) {
      draft.locks = C.emptyLocks(draft.accessoryIds.length);
      cancelDeep(); ui.deep = null; render(); return;
    }
    if (key === 'char-assumed') { if (blockedByPartySearch()) return; setGoal(ui.charId, { assumedEffects: [] }); cancelDeep(); ui.deep = null; optimizerController.invalidate(); render(); return; }
    if (key === 'char-action') { setGoal(ui.charId, { actionId: 0 }); cancelDeep(); ui.deep = null; render(); return; }
    if (key === 'char-minHp') { setGoal(ui.charId, { requirements: { ...goalFor(ui.charId).requirements, minHp: '' } }); cancelDeep(); ui.deep = null; render(); return; }
    if (key === 'char-element') { setGoal(ui.charId, { requirements: { ...goalFor(ui.charId).requirements, element: '' } }); cancelDeep(); ui.deep = null; render(); return; }
    if (key === 'char-survive') { setGoal(ui.charId, { requirements: { ...goalFor(ui.charId).requirements, survive: false } }); cancelDeep(); ui.deep = null; render(); return; }
    return;
  }
  if (t.hasAttribute('data-close-picker')) { closePicker(); return; }
  if ((t.dataset.openSlot || t.dataset.pickAbility || t.dataset.pickSlot || t.dataset.lock) && (view === 'party' || blockedByBuild())) return;
  if (t.dataset.openSlot) { ui.openSlot = t.dataset.openSlot; ui.slotQ = ''; render(); return; }
  if (t.dataset.pickAbility) {
    const slotIndex = +ui.openSlot?.slice(6), ids = [...(draft.equippedSkillIds || [])], id = +t.dataset.pickAbility;
    const learned = learnedFor(draft.visionId);
    if (!ui.openSlot?.startsWith('skill:') || !learned || !Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= learned.maxSkillSlots) return;
    const previous = Number(ids[slotIndex] ?? -1), remaining = ids.filter((_, n) => n !== slotIndex);
    if (id === previous) { closePicker(); return; }
    if (id > 0 && (remaining.includes(id) || canEquip(id, remaining, learned, index))) return;
    clearDraftCommand();
    cancelDeep(); ui.deep = null;
    while (ids.length <= slotIndex) ids.push(-1);
    ids[slotIndex] = id; draft.equippedSkillIds = ids;
    draft.locks.skillIds = draft.locks.skillIds.map(x => x === previous ? id : x).filter(x => x > 0);
    closePicker(); return;
  }
  if (t.dataset.pickSlot) {
    const key = t.dataset.pickSlot, id = +t.dataset.id;
    const prevId = Number(key.startsWith('accessory:') ? draft.accessoryIds[+key.slice(10)] : draft[key + 'Id']);
    if (id === prevId) { closePicker(); return; }
    cancelDeep(); ui.deep = null; ui.openSlot = null;
    clearDraftCommand();
    if (key === 'vision') {
      draft.visionId = id;
      const learned = learnedFor(id);
      if (learned) {
        const ids = draft.equippedSkillIds || [], { kept, dropped } = dropUnavailable(ids.filter(x => x > 0), learned);
        draft.equippedSkillIds = ids.map(x => kept.includes(x) ? x : -1); draft.locks.skillIds = draft.locks.skillIds.filter(x => kept.includes(x));
        if (dropped.length) toast(`Removed ${dropped.map(d => describeAbility(d, index)?.name ?? d).join(', ')}: not available with this Resonance.`);
      }
    }
    else if (key.startsWith('accessory:')) draft.accessoryIds[+key.slice(10)] = id;
    else draft[key + 'Id'] = id;
    if (!(id > 0)) {
      if (key.startsWith('accessory:')) draft.locks.accessories[+key.slice(10)] = false;
      else draft.locks[key] = false;
    }
    render(); [...document.querySelectorAll('[data-open-slot]')].find(b => b.dataset.openSlot === key)?.focus({ preventScroll: true }); return;
  }
  if (t.dataset.lock) {
    const key = t.dataset.lock;
    if (!key.startsWith('skill:') && !(Number(key.startsWith('accessory:') ? draft.accessoryIds[+key.slice(10)] : draft[key + 'Id']) > 0)) return;
    cancelDeep(); ui.deep = null;
    const lk = draft.locks;
    if (key.startsWith('skill:')) { const id = +key.slice(6); lk.skillIds = lk.skillIds.includes(id) ? lk.skillIds.filter(x => x !== id) : [...lk.skillIds, id]; }
    else if (key.startsWith('accessory:')) lk.accessories[+key.slice(10)] = !lk.accessories[+key.slice(10)];
    else lk[key] = !lk[key];
    render(); return;
  }
  if (t.id === 'deep') { deepSearch(); return; }
  if (t.id === 'find-unlocks') { findUnlocks(); return; }
  if (t.id === 'unlock-cancel') { cancelUnlockSearch(); render(); return; }
  if (t.dataset.unlockVision) {
    go(() => { ui.perspective = ui.charId; ui.ownedOnly = true; showResonance(+t.dataset.unlockVision); }); return;
  }
  if (t.id === 'workspace-transfer') { if (!blockedByBuild()) transferWorkspace(); return; }
  if ('undoCarry' in t.dataset) {
    if (blockedByBuild()) return;
    undoCarry(); render(); toast('Carried plans removed from this save. The earlier save still has them.'); return;
  }
  if (t.id === 'restore-build' && ui.deep?.before) {
    cancelDeep(); draft = structuredClone(ui.deep.before); ui.deep.restored = true; ui.openSlot = null; render(); return;
  }
  if (t.id === 'retry-build' && ui.deep?.results?.length) { applyDeep(ui.deep.pick); render(); return; }
  if (t.id === 'share-build') { shareBuild(); return; }
  if (t.id === 'deep-cancel') { if(deepStop)deepStop(); else {cancelDeep();ui.deep=null;render();} return; }
  if (t.dataset.deepPick) { if (!blockedByBuild() && ui.deep?.results?.[+t.dataset.deepPick]) { applyDeep(+t.dataset.deepPick); render(); } return; }
  if (t.dataset.plan) {
    if (blockedByBuild() || !hasSave()) return;
    const v = index.visions.get(+t.dataset.plan);
    if (!v || !recruited().some(c => c.id === ui.perspective)) return;
    ui.charId = ui.perspective;
    setDraft();
    if (!draft) return;
    if (draft.visionId !== v.id) clearDraftCommand();
    draft.visionId = v.id;
    draft.locks.vision = true;
    const learned = learnedFor(v.id);
    if (learned) {
      const ids = draft.equippedSkillIds || [], { kept } = dropUnavailable(ids.filter(x => x > 0), learned);
      draft.equippedSkillIds = ids.map(x => kept.includes(x) ? x : -1);
      draft.locks.skillIds = draft.locks.skillIds.filter(x => kept.includes(x));
    }
    setGoal(ui.charId, { enemyId: ui.bossId });
    view = 'characters';
    go(() => { scrollTo({ top: 0 }); deepSearch(); });
    return;
  }
  if (t.dataset.release) {
    if (typeof blockedByPartySearch === 'function' && blockedByPartySearch()) return;
    cancelDeep(); ui.deep = null;
    const relId = Number(t.dataset.release);
    delete plans[t.dataset.release]; storePlans();
    if (typeof optimizerController !== 'undefined' && optimizerController.state?.draftBuilds) delete optimizerController.state.draftBuilds[relId];
    if (relId === ui.charId) {
      const saved = snapshot?.characters?.find(c => c.id === ui.charId);
      setDraft(saved?.equipment);
    }
    render(); return;
  }
  if ('findEffects' in t.dataset) {
    ui.finderFrom = null;
    go(() => { ui.finder = { ...defaultFinderState(), q: ui.kitQ.trim(), ownedOnly: ui.finder.ownedOnly }; view = 'finder'; scrollTo({ top: 0 }); });
    return;
  }
  if (t.dataset.findFor) {
    // Remember where the Finder was opened, so Equip can go back to the Workbench.
    ui.finderFrom = view;
    go(() => {
      ui.finder = { ...defaultFinderState(), characterId: +t.dataset.findFor, ownedOnly: ui.finder.ownedOnly };
      view = 'finder'; scrollTo({ top: 0 });
    }); return;
  }
  if (t.dataset.finderCharPick != null) { ui.finder.characterId = +t.dataset.finderCharPick; ui.finder.limit = 0; render(); return; }
  if (t.dataset.finderCat) { ui.finder.category = t.dataset.finderCat; ui.finder.limit = 0; render(); return; }
  if (t.dataset.finderPreset) {
    const preset = FINDER_PRESETS.find(p => p.id === t.dataset.finderPreset);
    if (preset) {
      ui.finder.elements = []; ui.finder.stats = [];
      if (ui.finder.preset === preset.id) {
        ui.finder.preset = ''; ui.finder.tags = []; ui.finder.matchMode = 'all';
      } else {
        ui.finder.preset = preset.id; ui.finder.tags = [...preset.tags]; ui.finder.matchMode = preset.matchMode;
      }
      ui.finder.limit = 0;
    }
    render(); return;
  }
  if (t.dataset.finderMode) { ui.finder.matchMode = t.dataset.finderMode === 'any' ? 'any' : 'all'; ui.finder.preset = ''; render(); return; }
  if (t.dataset.finderFilter) {
    const cut = t.dataset.finderFilter.indexOf(':'), key = t.dataset.finderFilter.slice(0, cut), value = t.dataset.finderFilter.slice(cut + 1);
    const cur = ui.finder[key] || [];
    ui.finder[key] = cur.includes(value) ? cur.filter(x => x !== value) : [...cur, value];
    ui.finder.preset = ''; ui.finder.limit = 0;
    render(); return;
  }
  if ('finderClear' in t.dataset) { ui.finder.tags = []; ui.finder.elements = []; ui.finder.stats = []; ui.finder.preset = ''; ui.finder.limit = 0; render(); return; }
  if ('finderUnown' in t.dataset) { ui.finder.ownedOnly = false; render(); return; }
  if ('finderReset' in t.dataset) { ui.finder = defaultFinderState(); render(); return; }
  if (t.dataset.finderJump) {
    ui.finder = { ...defaultFinderState(), q: t.dataset.finderJump };
    scrollTo({ top: 0 }); render(); return;
  }
  if ('finderMore' in t.dataset) { ui.finder.limit = Math.max(Number(ui.finder.limit) || 0, finderPageSize()) + finderPageSize(); render(); return; }
  if (t.dataset.finderEquip) {
    const itemId = +t.dataset.finderEquip, slot = t.dataset.finderSlot, targetChar = +t.dataset.finderChar;
    if (!hasSave() || !recruited().some(c => c.id === targetChar) || blockedByBuild()) return;
    const item = index.equipment.get(itemId), targetNative = index.characters.get(targetChar);
    if (!item || !targetNative) return;
    if (!C.eligible(item, targetNative, slot)) { toast(`${name('characters', targetChar)} cannot equip ${name('equipment', itemId)}.`); return; }
    const wbRoster = ui.finderFrom === 'party' ? optimizerController?.roster?.() : null;
    const inWbRoster = wbRoster && [...wbRoster.manualPartyIds, ...wbRoster.benchIds].includes(targetChar);
    const wbDraft = inWbRoster && optimizerController?.draftFor?.(targetChar);
    if (wbDraft) {
      // Opened from the Workbench: equip on its draft, counting teammates' Workbench drafts, and go back there.
      for (const id of [...wbRoster.manualPartyIds, ...wbRoster.benchIds]) optimizerController.draftFor(id);
      const have = C.stock(snapshot, targetChar, optimizerController.stockPlans(), ui.reserve).get(itemId) || 0;
      const back = () => { optimizerController.state.workbenchCharId = targetChar; view = 'party'; ui.finderFrom = null; scrollTo({ top: 0 }); render(); };
      let slotKey = slot;
      if (slot === 'accessory') {
        const worn = wbDraft.accessoryIds.filter(id => Number(id) === itemId).length;
        if (have <= worn) {
          back();
          toast(have <= 0 ? `No unreserved copy of ${name('equipment', itemId)} is available for ${name('characters', targetChar)}.`
            : `${name('equipment', itemId)} is already equipped on ${name('characters', targetChar)}.`);
          return;
        }
        const locks = wbDraft.locks?.accessories || [];
        const idx = wbDraft.accessoryIds.findIndex((id, i) => !(id > 0) && !locks[i]);
        const pickIdx = idx >= 0 ? idx : wbDraft.accessoryIds.findIndex((_, i) => !locks[i]);
        if (pickIdx < 0) { toast('All accessory slots are pinned. Unpin one in the Workbench first.'); return; }
        slotKey = `accessory:${pickIdx}`;
      } else {
        if (wbDraft.locks?.[slot]) { toast(`${slot[0].toUpperCase() + slot.slice(1)} is pinned on ${name('characters', targetChar)}.`); return; }
        if (Number(wbDraft[slot + 'Id']) !== itemId && have <= 0) {
          back(); toast(`No unreserved copy of ${name('equipment', itemId)} is available for ${name('characters', targetChar)}.`);
          return;
        }
      }
      optimizerController.state.workbenchCharId = targetChar;
      view = 'party';
      ui.finderFrom = null;
      optimizerController.setDraftSlot(targetChar, slotKey, itemId);
      scrollTo({ top: 0 });
      toast(`Equipped ${name('equipment', itemId)} on ${name('characters', targetChar)} in the Workbench draft`); return;
    }
    cancelDeep(); ui.deep = null;
    if (ui.charId !== targetChar) { ui.charId = ui.perspective = targetChar; setDraft(); }
    else ui.perspective = targetChar;
    if (!draft) return;
    const avail = C.stock(snapshot, targetChar, plans, ui.reserve);
    const have = avail.get(itemId) || 0;
    if (slot === 'accessory') {
      const wornCount = draft.accessoryIds.filter(id => Number(id) === itemId).length;
      if (have <= 0 || wornCount >= have) {
        view = 'characters'; scrollTo({ top: 0 }); render();
        toast(have <= 0 ? `No unreserved copy of ${name('equipment', itemId)} is available for ${name('characters', targetChar)}.`
          : `${name('equipment', itemId)} is already equipped on ${name('characters', targetChar)}.`);
        return;
      }
      const idx = draft.accessoryIds.findIndex((id, i) => !(id > 0) && !draft.locks.accessories[i]);
      const pickIdx = idx >= 0 ? idx : draft.accessoryIds.findIndex((_, i) => !draft.locks.accessories[i]);
      if (pickIdx < 0) { toast('All accessory slots are locked. Unlock one in the character loadout first.'); return; }
      if (Number(draft.accessoryIds[pickIdx]) !== itemId) clearDraftCommand();
      draft.accessoryIds[pickIdx] = itemId;
    } else {
      if (draft.locks[slot]) { toast(`${slot[0].toUpperCase() + slot.slice(1)} is locked on ${name('characters', targetChar)}.`); return; }
      if (Number(draft[slot + 'Id']) !== itemId) {
        if (have <= 0) {
          view = 'characters'; scrollTo({ top: 0 }); render();
          toast(`No unreserved copy of ${name('equipment', itemId)} is available for ${name('characters', targetChar)}.`);
          return;
        }
        clearDraftCommand();
        draft[slot + 'Id'] = itemId;
      }
    }
    if (typeof optimizerController !== 'undefined' && optimizerController.state?.draftBuilds) {
      optimizerController.state.draftBuilds[targetChar] = structuredClone(draft);
      optimizerController.evaluateDraft?.();
    }
    view = 'characters'; scrollTo({ top: 0 }); render();
    toast(`Equipped ${name('equipment', itemId)} on ${name('characters', targetChar)}`); return;
  }
  if (t.id === 'saved-gear') {
    if (blockedByBuild() || !draft) return;
    const saved=snapshot?.characters?.find(c=>c.id===ui.charId);
    if (!saved) return;
    const next=structuredClone(saved.equipment);
    next.equippedSkillIds=[...(next.equippedSkillIds ?? saved.equippedSkillIds ?? [])];
    next.locks=retainedLocks(draft,next);draft=next;
    ui.openSlot = null; cancelDeep();ui.deep=null;render();return;
  }
  if (t.id === 'keep') {
    if (blockedByBuild() || blockedByPartySearch()) return;
    const reservedPlans = { ...(optimizerController.heldGear?.() || {}), ...plans };
    const why = C.validPlan(catalog, snapshot, ui.charId, draft, reservedPlans, ui.reserve) || draftAbilityIssue();
    if (why) { toast(why); return; }
    plans[ui.charId] = structuredClone(draft);
    if (optimizerController?.state?.draftBuilds) optimizerController.state.draftBuilds[ui.charId] = structuredClone(draft);
    const held = optimizerController.getFixedBuild?.(ui.charId);
    const saved = snapshot.characters.find(c => c.id === ui.charId);
    if (held && !sameDraft(draft, held, saved)) optimizerController.clearFixedBuild?.(ui.charId);
    const stored = storePlans();
    render();
    if (stored) toast(`Kept plan for ${name('characters', ui.charId)}`);
    return;
  }
  if (t.id === 'retry-plans') { const stored = storePlans(); render(); if (stored) toast('Plan changes saved.'); return; }
  if (t.id === 'export') exportPlans();
  if (t.id === 'apply-plans' || 'applyPlans' in t.dataset) applyPlans().catch(e=>error(e.message));
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('#session-menu').open && !document.querySelector('dialog[open]')) {
    $('#session-menu').open = false;
    $('#session-menu > summary').focus();
    return;
  }
  const row = e.target.closest?.('[data-enemy], [data-char], [data-kit]');
  if (!row || e.target !== row) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); return; }
  // Each list is one tab stop. Arrow keys, Home and End move between entries; Enter or Space selects.
  const items = [...row.parentElement.children].filter(item => item.matches('[data-enemy], [data-char], [data-kit]'));
  const columns = Math.max(1, items.filter(item => item.offsetTop === items[0].offsetTop).length), at = items.indexOf(row);
  const across = columns === items.length ? 1 : columns, step = {ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across}[e.key];
  const next = e.key === 'Home' ? items[0] : e.key === 'End' ? items.at(-1) : step ? items[Math.max(0, Math.min(items.length - 1, at + step))] : null;
  if (!next) return;
  e.preventDefault();
  if (next === row) return;
  row.tabIndex = -1; next.tabIndex = 0; next.focus(); next.scrollIntoView({block: 'nearest', inline: 'nearest'});
});

document.addEventListener('input', e => {
  const t = e.target, map = { 'enemy-q': 'enemyQ', 'kit-q': 'kitQ' };
  if (t.id === 'deep-min-hp' || t.id === 'deep-incoming-damage') {
    const value = t.value;
    t.dataset.committedValue = value;
    if (t.id === 'deep-min-hp') setGoal(ui.charId, {requirements: {...goalFor(ui.charId).requirements, minHp: value}});
    else setGoal(ui.charId, {incomingDamage: value});
    cancelDeep(); ui.deep = null;
    // Commit while typing. Replacing the Build button on blur would swallow the player's click.
    render();
    const field = document.getElementById(t.id);
    if (field) { field.value = value; field.dataset.committedValue = value; }
    return;
  }
  if (t.id === 'slot-q') { ui.slotQ = t.value; filterPicker(); return; }
  if (t.id === 'ability-q') { ui.abilityFilters.q = t.value; if (typeof patchAbilityPicker !== 'function' || !patchAbilityPicker()) render(); return; }
  if (t.id === 'finder-q') { ui.finder.q = t.value; ui.finder.limit = 0; render(); return; }
  if (map[t.id]) { ui[map[t.id]] = t.value; render(); }
});

document.addEventListener('change', e => {
  const t = e.target;
  if ((t.id === 'deep-min-hp' || t.id === 'deep-incoming-damage') && t.dataset?.committedValue === t.value) {
    const goal = goalFor(ui.charId);
    t.value = t.id === 'deep-min-hp' ? goal.requirements.minHp : goal.incomingDamage;
    return;
  }
  if (t.id === 'build-character') { switchBuildCharacter(Number(t.value)); return; }
  if (t.id === 'catalog-file') { if (t.files[0]) changeCatalog(t.files[0]); return; }
  if (t.id === 'import-plans') { const file = t.files[0]; t.value = ''; if (file && !blockedByBuild()) importPlans(file); return; }
  if (t.matches('[data-pick], #pick')) { const file = t.files[0]; t.value = ''; if (file) loadSave(file); return; }
  if (t.id === 'workspace-source') { ui.transferHash = t.value; return; }
  if (t.id === 'ability-kind' || t.id === 'ability-affordable') {
    ui.abilityFilters[t.id === 'ability-kind' ? 'kind' : 'affordable'] = t.id === 'ability-kind' ? t.value : t.checked;
    if (typeof patchAbilityPicker !== 'function' || !patchAbilityPicker()) render(); return;
  }
  if (t.id === 'finder-sort') { ui.finder.sort = t.value; render(); return; }
  if (t.id === 'finder-owned') { ui.finder.ownedOnly = t.checked; ui.finder.limit = 0; render(); return; }
  if (t.id === 'boss-only') ui.bossOnly = t.checked;
  else if (t.id === 'owned-only') ui.ownedOnly = t.checked;
  else if (t.id === 'perspective' || t.id === 'kit-perspective') ui.perspective = +t.value;
  else if (t.id === 'reserve') { cancelDeep(); ui.deep = null; ui.reserve = t.checked; }
  else if (t.name === 'deep-goal') { cancelDeep(); ui.deep = null; const cur = goalFor(ui.charId).goals; setGoal(ui.charId, { goals: t.checked ? [...cur, t.value] : cur.filter(x => x !== t.value) }); }
  else if (t.id === 'next-enemy') {
    if (!blockedByPartySearch()) { if (t.value !== 'general') ui.enemyId = +t.value; ui.fightChosen = true; optimizerController.setAgainst(t.value === 'general' ? 'general' : 'enemy'); }
  }
  else if (t.id === 'deep-search-limit') { if(!ui.deep?.busy && characterSearchLimits.has(Number(t.value))) ui.characterSearchMs=Number(t.value); }
  else if (t.id === 'deep-search-method') {
    if(!ui.deep?.busy && ['standard','exhaustive'].includes(t.value) && ui.characterSearchMethod!==t.value){
      ui.characterSearchMethod=t.value;ui.deep=null;
    }
  }
  else if (t.dataset?.assumeEffect) {
    if (blockedByPartySearch()) { t.checked = !t.checked; return; }
    const selected = new Set(goalFor(ui.charId).assumedEffects);
    if (t.checked) selected.add(t.dataset.assumeEffect); else selected.delete(t.dataset.assumeEffect);
    setGoal(ui.charId,{assumedEffects:[...selected]}); cancelDeep(); ui.deep=null;
    optimizerController.invalidate();
  }
  else if (t.id === 'edit-character-effects' && recruited().some(member => member.id === Number(t.value))) {
    if (blockedByBuild()) { t.value = ''; return; }
    cancelDeep(); ui.deep=null;
    const id=Number(t.value);
    if (ui.charId !== id || optimizerController.getFixedBuild(id)) {
      ui.charId=ui.perspective=id; setDraft(); warmCandidate=null;
    }
    view='characters'; render();
    const setup = document.querySelector(`[data-keep="battle-setup-${ui.charId}"]`);
    if (setup) { setup.open=true; setup.querySelector('summary').focus(); }
    return;
  }
  else if (t.id === 'deep-debuff-landed') { setGoal(ui.charId,{debuffOutcome:t.checked?'landed':'guaranteed'}); cancelDeep();ui.deep=null; }
  else if (t.id === 'deep-incoming-mode') { setGoal(ui.charId, { incomingMode: t.value }); cancelDeep(); ui.deep = null; }
  else if (t.id === 'deep-incoming-damage') { setGoal(ui.charId, { incomingDamage: t.value }); cancelDeep(); ui.deep = null; }
  else if (t.id === 'deep-incoming-type') { setGoal(ui.charId, { incomingType: t.value }); cancelDeep(); ui.deep = null; }
  else if (t.id === 'deep-action') { setGoal(ui.charId, {actionId:+t.value}); cancelDeep(); ui.deep=null; }
  else if (['deep-min-hp','deep-element','deep-survive'].includes(t.id)) {
    const key={'deep-min-hp':'minHp','deep-element':'element','deep-survive':'survive'}[t.id];
    setGoal(ui.charId,{requirements:{...goalFor(ui.charId).requirements,[key]:key==='survive'?t.checked:t.value}}); cancelDeep(); ui.deep=null;
  }
  else if (t.id === 'deep-enemy') { cancelDeep(); ui.deep = null; setGoal(ui.charId, { enemyId: t.value === 'general' ? 'general' : +t.value }); }
  else return;
  render();
});

const ready = (async () => {
  try {
    const data = response => {
      if (!response.ok) throw new Error(`Couldn’t load game data (${response.status}). Reload to try again.`);
      return response.json();
    };
    const [base, rules, portraits] = await Promise.all([
      fetch('data/catalog.json?v=4').then(data),
      fetch('skill-rules.json?v=1').then(data),
      fetch('data/faces.json?v=2').then(x => x.ok ? x.json() : {}, () => ({}))
    ]);
    builtInCatalog = {...base, skillRules: rules}; faces = portraits;
    let next = builtInCatalog, record = null;
    try {
      record = await readInstalledCatalog();
      if (record) {
        try { next = mergeInstalledCatalog(builtInCatalog, record.overlay); }
        catch {
          record = null;
          await writeInstalledCatalog(null).catch(() => {});
          catalogMessage = 'The previously installed catalog was incompatible with this update and has been cleared. The built-in catalog is active.';
        }
      }
    } catch {
      catalogMessage = 'The saved catalog could not be loaded. The built-in catalog is active. You can import the file again.';
      record = null;
    }
    activateCatalog(next, record);
    openAddress(location.hash);
    document.body.classList.add('entering');
    render();
    if (catalogMessage) toast(catalogMessage);
    setTimeout(() => document.body.classList.remove('entering'), 900);
  } catch (e) { error(e.message); $('#app').innerHTML = ''; throw e; }
})();
