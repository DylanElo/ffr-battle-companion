// 3-pane Workbench UI: Left Rail (Roster & Scenario), Center Stage (Loadout + Inline Docked Picker), Right Inspector (Summary / Ledger / Diff).
import { h, abilityList, alwaysOnList, gearExplanation, moveDetails, partySupportPolicies, supportMoves } from './build-details.js?v=20';
import { renderSlot, renderAbilityList, filterAvailableAbilities } from './slot-ui.js?v=17';
import { renderCombatLedger, renderDiffInspector } from './ledger-ui.js?v=3';
import { renderCompactExplanation } from './result-explanations.js?v=14';
import { renderUnlockRecommendations } from './unlock-ui.js?v=15';
import { incomingControls } from './encounter-ui.js?v=9';
import { partyBattleSetup } from './battle-setup-ui.js?v=9';
import { describeItem } from './piece-details.js?v=8';
import { abilityLoad, equippableAbilities, canEquip, sameDraft, learnedForBuild } from './abilities.js?v=13';
import { encounterVariantLabels } from './encounter-labels.js?v=1';
// Same labels as the Bosses page, so forms sharing a name and level stay distinguishable.
const variantLabelCache = new WeakMap();
const variantLabels = enemies => {
  if (!enemies) return new Map();
  if (!variantLabelCache.has(enemies)) variantLabelCache.set(enemies, encounterVariantLabels(enemies));
  return variantLabelCache.get(enemies);
};
import { partyTimeText, partyStepText, partyStepPercent } from './optimizer-ui.js?v=59';

const list = v => (Array.isArray(v) ? v : []);
const num = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const whole = v => Math.round(num(v)).toLocaleString();
const signed = (v, digits = 0) => {
  const f = Math.round(num(v) * 10 ** digits) / 10 ** digits;
  if (Math.abs(f) < 1e-6) return '0';
  return `${f > 0 ? '+' : '−'}${Math.abs(f).toLocaleString(undefined, { maximumFractionDigits: digits })}`;
};

const GOALS = [
  ['damage', 'Damage'],
  ['stagger', 'Stagger'],
  ['limit', 'Limit Burst'],
  ['durability', 'Durability'],
  ['healing', 'Ally healing'],
  ['protection', 'Ally protection'],
];

const CARD_STATS = [
  ['PhysicalAttack', 'ATK'],
  ['MagicalAttack', 'MAG'],
  ['PhysicalDefense', 'DEF'],
  ['MagicalDefense', 'MDEF'],
  ['HitPoint', 'HP'],
  ['MagicPoint', 'MP'],
  ['Agility', 'SPD'],
  ['Divine', 'Divine'],
];

const option = (value, text, selected) => `<option value="${h(value)}"${selected ? ' selected' : ''}>${h(text)}</option>`;

export function deltaBadgesHtml(info, pending = false) {
  if (!info) {
    return pending
      ? '<span class="wb-combat-delta is-pending">Scoring…</span>'
      : '';
  }
  if (info.valid === false) {
    return `<span class="wb-combat-delta is-warn" title="${h(info.reason || '')}">Incompatible</span>`;
  }
  const pills = [];
  if (Number.isFinite(info.damageDelta) && Math.abs(info.damageDelta) >= 0.5) {
    const pos = info.damageDelta > 0;
    pills.push(`<span class="wb-combat-delta ${pos ? 'is-pos' : 'is-neg'}">${h(signed(info.damageDelta))} dmg/rd</span>`);
  }
  if (Number.isFinite(info.firstStaggerDelta) && info.firstStaggerDelta !== 0) {
    const faster = info.firstStaggerDelta < 0;
    const label = info.firstStagger > 0 ? `Break R${info.firstStagger}` : 'Loses Break';
    pills.push(`<span class="wb-combat-delta ${faster ? 'is-stagger' : 'is-neg'}">${h(label)}</span>`);
  } else if (Number.isFinite(info.breakDelta) && Math.abs(info.breakDelta) >= 0.5) {
    const pos = info.breakDelta > 0;
    pills.push(`<span class="wb-combat-delta ${pos ? 'is-pos' : 'is-neg'}">${h(signed(info.breakDelta))} brk</span>`);
  }
  if (Number.isFinite(info.hpDelta) && Math.abs(info.hpDelta) >= 1) {
    const pos = info.hpDelta > 0;
    pills.push(`<span class="wb-combat-delta ${pos ? 'is-pos' : 'is-neg'}">${h(signed(info.hpDelta))} HP</span>`);
  }
  if (Number.isFinite(info.gaugeDelta) && Math.abs(info.gaugeDelta) >= 0.5) {
    const pos = info.gaugeDelta > 0;
    pills.push(`<span class="wb-combat-delta ${pos ? 'is-pos' : 'is-neg'}">${h(signed(info.gaugeDelta, 1))} LB/t</span>`);
  }
  if (info.outOfMpRound) {
    pills.push(`<span class="wb-combat-delta is-warn">OOM R${h(info.outOfMpRound)}</span>`);
  }
  if (!pills.length) pills.push('<span class="wb-combat-delta">Same fight output</span>');
  return pills.join('');
}

export function sortChoicesByCombat(choices, deltas = {}, sortMode = 'default') {
  if (!sortMode || sortMode === 'default') return choices;
  const score = row => {
    const id = Number(row.id);
    const d = deltas[id];
    if (!d || d.valid === false) return -Infinity;
    if (sortMode === 'damage') return num(d.damageDelta, -Infinity);
    if (sortMode === 'break') return -num(d.firstStaggerDelta, 0) * 1e6 + num(d.breakDelta, -Infinity);
    if (sortMode === 'survival') return num(d.hpDelta, -Infinity);
    return 0;
  };
  return choices.slice().sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    const sa = score(a), sb = score(b);
    if (sb !== sa) return sb - sa;
    return 0;
  });
}

function statsTextOf(item, labels) {
  return Object.entries(item?.stats || {})
    .filter(([, v]) => Number(v) !== 0)
    .map(([k, v]) => `${labels?.[k] || k} ${Number(v) > 0 ? '+' : ''}${v}`)
    .join(', ');
}

function safeBuildStats(statsApi, catalog, snapshot, charId, eq, indexes) {
  try {
    return statsApi.buildStats(catalog, snapshot, charId, eq);
  } catch {
    const C = globalThis.Companion;
    return {
      stats: C ? C.stats(C.equipmentIds(eq).map(id => indexes.equipment.get(id))) : {},
      level: null,
    };
  }
}

function safeLearnedFor(statsApi, catalog, snapshot, charId, draftBuild) {
  // The AP budget follows the draft's gear, EquipCost passives included, exactly as setDraftSlot checks it.
  try { return learnedForBuild(statsApi, catalog, snapshot, charId, draftBuild); } catch { return null; }
}

export function buildWorkbenchPickerChoices({
  catalog,
  snapshot,
  indexes,
  charId,
  draftBuild,
  plans = {},
  reserve = true,
  slotKey,
  slotQuery = '',
  slotSort = 'default',
  abilityFilters = { q: '', kind: 'all', affordable: false },
  slotDeltas = null,
  statsApi = globalThis.CompanionStats,
}) {
  const C = globalThis.Companion;
  const native = indexes.characters.get(Number(charId));
  if (!native || !draftBuild || !slotKey) return { title: 'Slot', subtitle: '', choices: [], abilityLoadInfo: null };

  const deltas = slotDeltas?.deltas || {};
  const deltaLoading = !!slotDeltas?.loading;
  const qLower = String(slotQuery || '').trim().toLowerCase();

  if (slotKey.startsWith('skill:')) {
    const slotIndex = Number(slotKey.slice(6));
    const learned = safeLearnedFor(statsApi, catalog, snapshot, charId, draftBuild, C);
    if (!learned) return { title: `Ability ${slotIndex + 1}`, subtitle: '', choices: [], abilityLoadInfo: null };
    const equippedIds = draftBuild.equippedSkillIds || [];
    const abilities = equippableAbilities(learned, indexes);
    const load = abilityLoad(equippedIds, learned, indexes);
    const currentId = Number(equippedIds[slotIndex]) > 0 ? Number(equippedIds[slotIndex]) : null;
    const remaining = equippedIds.filter((_, idx) => idx !== slotIndex);
    const reasons = Object.fromEntries(
      abilities.map(a => [a.id, canEquip(a.id, remaining, learned, indexes)]).filter(([, why]) => why)
    );
    const currentObj = currentId ? (abilities.find(a => a.id === currentId) || { id: currentId, name: `Ability #${currentId}`, cost: null, text: '' }) : null;
    const available = filterAvailableAbilities(abilities, equippedIds, reasons, abilityFilters);
    const rawChoices = [
      { id: -1, name: 'Empty', meta: '', statDelta: 'Remove ability from this slot', text: '', effects: [], isCurrent: !currentObj, blockedReason: '' },
      ...(currentObj ? [{
        id: currentObj.id,
        name: currentObj.name,
        meta: Number.isFinite(currentObj.cost) ? `${currentObj.cost} AP` : '',
        statDelta: '',
        text: currentObj.text || '',
        effects: [],
        isCurrent: true,
        blockedReason: '',
      }] : []),
      ...available.map(a => ({
        id: a.id,
        name: a.name,
        meta: Number.isFinite(a.cost) ? `${a.cost} AP` : '',
        statDelta: '',
        text: a.text || '',
        effects: [],
        isCurrent: false,
        blockedReason: reasons[a.id] || '',
      })),
    ];
    const filtered = rawChoices.filter(c => !qLower || `${c.name} ${c.text}`.toLowerCase().includes(qLower));
    const sorted = sortChoicesByCombat(filtered, deltas, slotSort);
    return {
      title: `Ability ${slotIndex + 1}`,
      subtitle: `${load.used} / ${load.budget} AP · ${load.slots} / ${load.maxSlots} slots`,
      choices: sorted,
      deltas,
      deltaLoading,
      isAbility: true,
      abilityLoadInfo: load,
      totalCount: abilities.filter(a => !equippedIds.includes(a.id)).length,
    };
  }

  if (slotKey === 'vision') {
    const curId = Number(draftBuild.visionId ?? -1);
    const ownedIds = new Set((snapshot.resonances || []).map(r => Number(r.id)));
    const visions = (catalog.visions || []).filter(v => ownedIds.has(v.id));
    if (curId > 0 && !visions.some(v => v.id === curId) && indexes.visions.has(curId)) {
      visions.unshift(indexes.visions.get(curId));
    }
    const raw = [
      { id: -1, name: 'None', meta: '', statDelta: 'No Resonance equipped', text: '', effects: [], isCurrent: curId <= 0 },
      ...visions.map(v => ({
        id: v.id,
        name: v.name,
        meta: (v.roles || []).join(', '),
        statDelta: statsTextOf(v, C?.statLabels),
        text: v.description || '',
        effects: [],
        isCurrent: v.id === curId,
      })),
    ];
    const filtered = raw.filter(c => !qLower || `${c.name} ${c.meta} ${c.statDelta} ${c.text}`.toLowerCase().includes(qLower));
    return {
      title: 'Resonance',
      subtitle: 'Select to equip. Combat deltas update live against your encounter.',
      choices: sortChoicesByCombat(filtered, deltas, slotSort),
      deltas,
      deltaLoading,
      isAbility: false,
    };
  }

  const [slot, idxStr] = slotKey.split(':');
  const i = Number(idxStr || 0);
  const label = slot === 'weapon' ? 'Weapon' : slot === 'armor' ? 'Armor' : `Accessory ${i + 1}`;
  const curId = Number(slot === 'accessory' ? draftBuild.accessoryIds?.[i] : draftBuild[slot + 'Id']) || -1;
  const available = C.stock(snapshot, Number(charId), plans, reserve);
  const stockSlot = C.stockForSlot(available, draftBuild, slot, i);
  const items = C.candidates(catalog, native, stockSlot, slot, C.priorityGoal(catalog, []));
  const ids = [-1, ...(curId > 0 && !items.some(x => x.id === curId) ? [curId] : []), ...items.map(x => x.id)];

  const baseStats = safeBuildStats(statsApi, catalog, snapshot, charId, draftBuild, indexes).stats;
  const raw = ids.map(id => {
    if (!(id > 0)) {
      return { id: -1, name: 'Empty', meta: '', statDelta: 'Leave slot empty', text: '', effects: [], isCurrent: curId <= 0 };
    }
    const item = indexes.equipment.get(Number(id));
    const desc = item ? describeItem(item, indexes) : { name: `#${id}`, text: '', effects: [] };
    const nextEq = structuredClone(draftBuild);
    if (slot === 'accessory') nextEq.accessoryIds[i] = id;
    else nextEq[slot + 'Id'] = id;
    const nextStats = safeBuildStats(statsApi, catalog, snapshot, charId, nextEq, indexes).stats;
    const statDelta = CARD_STATS.map(([k, lbl]) => {
      const diff = (Number(nextStats[k]) || 0) - (Number(baseStats[k]) || 0);
      return diff ? `${diff > 0 ? '+' : '−'}${Math.abs(diff)} ${lbl}` : '';
    }).filter(Boolean).join(', ');
    return {
      id,
      name: desc.name,
      meta: statsTextOf(item, C?.statLabels) || 'No passive stats',
      statDelta,
      text: desc.text || '',
      effects: desc.effects || [],
      isCurrent: id === curId,
    };
  });

  const filtered = raw.filter(c => {
    if (!qLower) return true;
    const fx = (c.effects || []).map(e => `${e.name} ${e.text}`).join(' ');
    return `${c.name} ${c.meta} ${c.statDelta} ${c.text} ${fx}`.toLowerCase().includes(qLower);
  });
  return {
    title: label,
    subtitle: 'Select to equip in draft. Combat deltas simulate this build live.',
    choices: sortChoicesByCombat(filtered, deltas, slotSort),
    deltas,
    deltaLoading,
    isAbility: false,
  };
}

function renderChoiceRows(model) {
  const { choices, deltas = {}, deltaLoading = false } = model;
  if (!choices.length) {
    return '<p class="dim small">No matching choices. Clear or broaden your search filter.</p>';
  }
  return choices.map(c => {
    const info = deltas[c.id];
    const badgeHtml = deltaBadgesHtml(info, deltaLoading);
    const fxHtml = (c.effects || []).map(e => `<span class="dim small"><b>${h(e.name)}</b>${e.text ? ` — ${h(e.text)}` : ''}</span>`).join(' · ');
    return `<button type="button" class="wb-choice" data-wb-pick-choice="${h(c.id)}" data-choice-id="${h(c.id)}" data-key="wb-choice-${h(c.id)}" aria-pressed="${c.isCurrent ? 'true' : 'false'}"${c.blockedReason ? ' disabled' : ''}>
      <span class="wb-choice-head">
        <span><strong>${h(c.name)}</strong>${c.isCurrent ? ' <span class="planned">Equipped</span>' : ''}</span>
        <span class="wb-choice-deltas" data-delta-host="${h(c.id)}">${badgeHtml}</span>
      </span>
      ${c.meta || c.statDelta ? `<span class="dim small">${h([c.meta, c.statDelta].filter(Boolean).join(' · '))}</span>` : ''}
      ${c.text ? `<span class="dim small">${h(c.text)}</span>` : ''}
      ${fxHtml ? `<span class="dim small">${fxHtml}</span>` : ''}
      ${c.blockedReason ? `<span class="note small">${h(c.blockedReason)}</span>` : ''}
    </button>`;
  }).join('');
}

export function renderDockedPicker(props) {
  const model = buildWorkbenchPickerChoices(props);
  const { slotKey, slotQuery = '', slotSort = 'default', abilityFilters = {}, slotDeltas } = props;
  const scored = slotDeltas?.scored || Object.keys(slotDeltas?.deltas || {}).length;
  const total = slotDeltas?.total || model.choices.length;
  const progressText = slotDeltas?.loading
    ? `Scoring combat impact… (${scored}/${total})`
    : slotDeltas?.done ? `Combat impact scored (${model.choices.length} shown)` : `${model.choices.length} choices`;

  return `<section class="wb-dock-picker" id="wb-slot-picker" data-slot-key="${h(slotKey)}" aria-label="Choose ${h(model.title)}">
    <div class="wb-picker-head">
      <div>
        <p class="dim small">${h(model.subtitle)}</p>
        <h3>${h(model.title)}</h3>
      </div>
      <button type="button" class="ghost" data-wb-close-picker data-key="wb-picker-close">Close</button>
    </div>
    <div class="wb-picker-toolbar">
      <input type="search" id="wb-slot-q" data-key="wb-slot-q" placeholder="Search ${h(model.title.toLowerCase())}, stats or effects…" value="${h(slotQuery)}" autocomplete="off">
      <label class="small">Sort
        <select id="wb-slot-sort" data-key="wb-slot-sort">
          ${option('default', 'Catalog / stats', slotSort === 'default')}
          ${option('damage', 'Damage Δ (best first)', slotSort === 'damage')}
          ${option('break', 'Stagger / Break Δ', slotSort === 'break')}
          ${option('survival', 'End HP Δ', slotSort === 'survival')}
        </select>
      </label>
    </div>
    ${model.isAbility ? `<div class="wb-picker-toolbar">
      <label class="small">Type <select id="wb-ability-kind" data-key="wb-ability-kind">
        ${[['all', 'All'], ['active', 'Commands'], ['passive', 'Passives'], ['master', 'Spirits']].map(([v, lbl]) => option(v, lbl, (abilityFilters.kind || 'all') === v)).join('')}
      </select></label>
      <label class="check small"><input type="checkbox" id="wb-ability-affordable" data-key="wb-ability-affordable"${abilityFilters.affordable ? ' checked' : ''}> Only affordable</label>
    </div>` : ''}
    <div class="wb-picker-status-row">
      <span id="wb-picker-count">${model.choices.length} ${model.choices.length === 1 ? 'choice' : 'choices'}</span>
      <span id="wb-delta-progress" role="status">${h(progressText)}</span>
    </div>
    <div class="wb-picker-choices" id="wb-picker-choices">${renderChoiceRows(model)}</div>
  </section>`;
}

export function patchSlotDeltasDOM(slotDeltas) {
  const picker = document.getElementById('wb-slot-picker') || document.getElementById('slot-picker');
  if (!picker || !slotDeltas) return false;
  const deltas = slotDeltas.deltas || {};
  for (const [cid, info] of Object.entries(deltas)) {
    const host = picker.querySelector(`[data-delta-host="${cid}"]`);
    if (host) host.innerHTML = deltaBadgesHtml(info, false);
  }
  const prog = document.getElementById('wb-delta-progress');
  if (prog) {
    const total = slotDeltas.total || Object.keys(deltas).length;
    prog.textContent = slotDeltas.loading
      ? `Scoring combat impact… (${slotDeltas.scored || Object.keys(deltas).length}/${total})`
      : 'Combat impact scored';
  }
  return true;
}

export function patchWorkbenchPickerInPlace(props) {
  const choicesEl = document.getElementById('wb-picker-choices');
  const countEl = document.getElementById('wb-picker-count');
  const progEl = document.getElementById('wb-delta-progress');
  if (!choicesEl) return false;
  const model = buildWorkbenchPickerChoices(props);
  choicesEl.innerHTML = renderChoiceRows(model);
  if (countEl) countEl.textContent = `${model.choices.length} ${model.choices.length === 1 ? 'choice' : 'choices'}`;
  if (progEl) {
    const scored = props.slotDeltas?.scored || Object.keys(props.slotDeltas?.deltas || {}).length;
    const total = props.slotDeltas?.total || model.choices.length;
    progEl.textContent = props.slotDeltas?.loading ? `Scoring combat impact… (${scored}/${total})` : `${model.choices.length} choices`;
  }
  return true;
}

export function renderWorkbench({
  catalog,
  snapshot,
  indexes,
  state = {},
  effectPlans = {},
  plans = {},
  reserve = true,
  result = null,
  busy = false,
  soloBusy = false,
  soloProgress = '',
  soloNote = '',
  error = '',
  faces = {},
  canEquip: canSaveFile = false,
  draftBuilds = {},
  draftEval = null,
  slotDeltas = null,
  statsApi = globalThis.CompanionStats,
  suggestedBossId = 0,
  partyLevelNum = 1,
  unlocksState = null,
  constraintsStripHtml = '',
  desktopPicker = true,
}) {
  const C = globalThis.Companion;
  const face = (file, size = 'sm') => (file ? `<img class="face ${size}" src="img/${file}.webp" alt="" width="128" height="128" decoding="async">` : '');
  const charFace = (id, size = 'sm') => (indexes.characters.has(Number(id)) ? face(`unit${id}`, size) : '');
  const enemyFace = (id, size = 'sm') => face(faces[id], size);
  const visionFace = (id, size = 'md') => {
    const v = indexes.visions.get(Number(id));
    return v && v.portraitAvailable !== false ? face(`summon${id}`, size) : '<span class="face md empty" aria-hidden="true"></span>';
  };

  const people = list(snapshot?.characters).filter(c => C?.joined?.(c)).filter(c => indexes.characters.has(Number(c.id)));
  const availableIds = new Set(people.map(c => Number(c.id)));
  const active = Array.from({ length: 4 }, (_, i) => (availableIds.has(Number(state.manualPartyIds?.[i])) ? Number(state.manualPartyIds[i]) : 0));
  const bench = list(state.benchIds).filter(id => availableIds.has(Number(id))).slice(0, 4).map(Number);
  const activeIds = active.filter(Boolean);
  const selectedId = (availableIds.has(Number(state.workbenchCharId)) && (activeIds.includes(Number(state.workbenchCharId)) || bench.includes(Number(state.workbenchCharId))))
    ? Number(state.workbenchCharId)
    : (activeIds[0] || bench[0] || people[0]?.id || 0);

  const nameOf = (kind, id) => indexes[kind]?.get(Number(id))?.name || (Number(id) > 0 ? `#${id}` : 'Empty');
  const general = (state.against || 'enemy') === 'general' || !(Number(state.enemyId) > 0);
  const enemy = general ? null : indexes.enemies?.get(Number(state.enemyId)) || catalog.enemies?.find(e => e.id === Number(state.enemyId));
  const bosses = list(catalog.enemies).filter(e => e.isBoss || e.id === Number(state.enemyId)).slice().sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  const weakEls = enemy ? Object.entries(enemy.resistances || {}).filter(([, val]) => String(val).split('::').pop() === 'Weakness').map(([el]) => el.split('::').pop()) : [];

  const anyLocked = busy || soloBusy;
  const off = anyLocked ? ' disabled' : '';

  const draftFor = cid => {
    const saved = snapshot.characters.find(c => c.id === Number(cid));
    const base = draftBuilds[cid] || state.fixedBuilds?.[cid] || plans[cid] || saved?.equipment;
    return base ? C.withLocks({ ...structuredClone(base), equippedSkillIds: [...(base.equippedSkillIds ?? saved?.equippedSkillIds ?? [])].filter(id => id > 0) }, (base.accessoryIds || []).length) : null;
  };
  const savedFor = cid => snapshot.characters.find(c => c.id === Number(cid));

  const partyDiffCount = [...activeIds, ...bench].filter(cid => {
    const d = draftFor(cid), s = savedFor(cid);
    const baseline = plans[cid] || s?.equipment;
    return d && baseline && !sameDraft(d, baseline, s);
  }).length;
  const savedVsDraftCount = [...activeIds, ...bench].filter(cid => {
    const d = draftFor(cid), s = savedFor(cid);
    return d && s?.equipment && !sameDraft(d, s.equipment, s);
  }).length;

  // ---------- Top Bar ----------
  const topbar = `<header class="wb-topbar">
    <div class="wb-topbar-left">
      <h1>Party Workbench</h1>
      <div class="wb-encounter-pick">
        ${enemy ? enemyFace(enemy.id, 'sm') : ''}
        <label class="visually-hidden" for="next-enemy">Encounter</label>
        <select id="next-enemy" data-key="next-enemy"${off}>
          ${option('general', `Any fight (party level ${partyLevelNum})`, general)}
          ${bosses.map(e => option(e.id, `${e.name}${variantLabels(catalog.enemies).has(e.id) ? ` · ${variantLabels(catalog.enemies).get(e.id)}` : ''} (Lv ${e.level})${e.id === suggestedBossId && e.id !== Number(state.enemyId) ? ' · Suggested' : ''}`, !general && e.id === Number(state.enemyId))).join('')}
        </select>
        ${enemy ? `<button type="button" class="ghost small" data-inspect-boss="${enemy.id}">Boss info</button>` : ''}
        ${weakEls.length ? `<button type="button" class="ghost small" data-find-elements="${h(weakEls.join(','))}">Weak: ${h(weakEls.join('/'))}</button>` : ''}
      </div>
    </div>
    <div class="wb-topbar-actions">
      <button type="button" class="ghost small" data-wb-save-plans data-key="wb-save-plans"${partyDiffCount && !anyLocked ? '' : ' disabled'}>${partyDiffCount ? `Save ${partyDiffCount} draft change${partyDiffCount === 1 ? '' : 's'} to plans` : 'Plans up to date'}</button>
      <button type="button" class="ghost small" data-wb-revert-all data-key="wb-revert-all"${savedVsDraftCount && !anyLocked ? '' : ' disabled'}>Revert to saved</button>
      ${canSaveFile ? `<button type="button" class="primary small" data-wb-equip-save data-key="wb-equip-save"${anyLocked ? ' disabled' : ''}>Equip party in save</button>` : ''}
    </div>
  </header>`;

  // ---------- Left Rail: Roster + Scenario + Actions ----------
  function renderSeatRow(id, index, isBench) {
    const groupKey = isBench ? 'party-bench' : 'party-seat';
    const selectData = isBench ? `data-party-bench-seat="${index}"` : `data-party-seat="${index}"`;
    const isKept = !!state.fixedBuilds?.[id];
    const isSelected = id > 0 && id === selectedId;
    const s = savedFor(id), d = id ? draftFor(id) : null;
    const isDirty = d && s?.equipment && !sameDraft(d, s.equipment, s);
    const fxCount = isBench ? 0 : list(effectPlans[id]).length;
    const selectOpts = people.map(p => {
      const pid = Number(p.id);
      const actAt = active.indexOf(pid), benAt = bench.indexOf(pid);
      const tag = actAt >= 0 ? ` · Active ${actAt + 1}` : benAt >= 0 ? ` · Bench ${benAt + 1}` : '';
      return option(pid, nameOf('characters', pid) + (pid === id ? '' : tag), pid === id);
    }).join('');

    return `<li class="wb-seat${isSelected ? ' is-selected' : ''}">
      <div class="wb-seat-top">
        ${id ? `<button type="button" class="wb-seat-pick" data-wb-select-char="${id}" data-key="wb-seat-pick-${id}" aria-pressed="${isSelected}">
          ${charFace(id, 'sm')}
          <span class="wb-seat-meta">
            <strong>${h(nameOf('characters', id))}</strong>
            <span class="dim small">${isBench ? `Bench ${index + 1}` : `Slot ${index + 1}`}</span>
          </span>
        </button>` : `<div class="wb-seat-meta"><span class="dim small">${isBench ? `Bench ${index + 1}` : `Slot ${index + 1} (empty)`}</span></div>`}
        ${id ? `<button type="button" class="ghost small-btn" data-wb-keep-seat="${id}" aria-pressed="${isKept ? 'true' : 'false'}" title="Lock this member's build during party optimization"${off}>${isKept ? 'Kept' : 'Auto'}</button>` : ''}
      </div>
      <div class="wb-seat-controls">
        <select id="${groupKey}-${index}" ${selectData} data-key="${groupKey}-${index}" aria-label="${isBench ? 'Bench' : 'Active'} slot ${index + 1}"${off}>
          ${option(0, id ? 'Clear slot' : isBench ? 'Add reserve' : 'Choose member', !id)}${selectOpts}
        </select>
        ${id ? `<button type="button" class="ghost small-btn" data-party-move="${isBench ? 'bench' : 'active'}" data-party-index="${index}" data-direction="-1" aria-label="Move earlier"${index === 0 || anyLocked ? ' disabled' : ''}>↑</button>
        <button type="button" class="ghost small-btn" data-party-move="${isBench ? 'bench' : 'active'}" data-party-index="${index}" data-direction="1" aria-label="Move later"${(isBench ? index >= bench.length - 1 : index === 3 || !active[index + 1]) || anyLocked ? ' disabled' : ''}>↓</button>` : ''}
      </div>
      ${id && (isKept || isDirty || fxCount) ? `<div class="wb-seat-badges">
        ${isKept ? '<span class="wb-mini-pill is-kept">Kept for optimizer</span>' : ''}
        ${isDirty ? '<span class="wb-mini-pill is-dirty">Edited</span>' : ''}
        ${fxCount ? `<span class="wb-mini-pill">${fxCount} req fx</span>` : ''}
      </div>` : ''}
    </li>`;
  }

  const results = list(result?.results);
  const pick = Math.min(state.partyIndex || 0, Math.max(0, results.length - 1));
  const bestSoFarDamage = busy && results[0] ? (results[0].evaluation?.damage ?? results[0].damage) : null;
  const optimizerProgressHtml = busy ? `<div class="party-progress" aria-live="polite">
    <p id="party-step">${h(partyStepText(state.stage))}</p>
    <progress id="party-bar" max="100"${partyStepPercent(state.stage) == null ? '' : ` value="${partyStepPercent(state.stage)}"`}></progress>
    ${bestSoFarDamage != null && Number.isFinite(Number(bestSoFarDamage)) ? `<p class="wb-best-so-far small" id="party-best">Best so far: <b>${whole(bestSoFarDamage)}</b> dmg/rd</p>` : ''}
    <p class="dim small"><span id="party-progress">${h(state.progress || '')}</span> · <span id="party-time">${h(partyTimeText(state))}</span></p>
  </div>` : soloBusy ? `<p class="dim small" role="status" id="wb-solo-status">${h(soloProgress || 'Optimizing selected member…')}</p>`
    : soloNote ? `<p class="small" role="status" id="wb-solo-status">${h(soloNote)}</p>` : '';

  const goalChip = ([gid, label]) => `<label class="setup-choice"><input type="checkbox" data-party-goal="${gid}" data-key="party-goal-${gid}"${list(state.goals).includes(gid) ? ' checked' : ''}${off}><span>${label}</span></label>`;
  const roleCheck = (rid, val, label) => `<label class="setup-role"><input type="checkbox" id="optimizer-${rid}" data-key="optimizer-${rid}"${val ? ' checked' : ''}${off}>${label}</label>`;
  const choices = globalThis.CompanionPassives?.battleEffectOptions(catalog) || [];

  const leftRail = `<aside id="workbench-rail" class="wb-pane workbench-rail" aria-label="Party roster and fight settings">
    <section class="wb-card">
      <div class="wb-card-head">
        <h2>Party &amp; Bench</h2>
        <span class="dim small">${activeIds.length}/4 active</span>
      </div>
      <ol class="wb-seat-list">${active.map((id, i) => renderSeatRow(id, i, false)).join('')}</ol>
      <details class="setup-bench" data-keep="party-bench">
        <summary data-key="party-bench">Bench (${bench.length}/4)</summary>
        <ol class="wb-seat-list">${(bench.length < 4 ? [...bench, 0] : bench).map((id, i) => renderSeatRow(id, i, true)).join('')}</ol>
      </details>
    </section>

    <section class="wb-run-bar" aria-label="Run optimization">
      <div class="wb-run-buttons">
        ${!busy ? `<button type="button" class="primary" data-solve-party data-key="party-build-action"${activeIds.length && !soloBusy ? '' : ' disabled'}>Optimize full party</button>`
          : '<button type="button" class="primary" data-cancel-party data-key="party-build-action">Stop &amp; keep best</button>'}
        ${!soloBusy ? `<button type="button" data-wb-optimize-char="${selectedId}" data-key="wb-optimize-char"${selectedId && !busy ? '' : ' disabled'}>Optimize ${h(selectedId ? nameOf('characters', selectedId) : 'selected')}</button>`
          : '<button type="button" data-wb-cancel-solo data-key="wb-optimize-char">Stop solo</button>'}
        <button type="button" class="ghost" data-wb-eval-draft data-key="wb-eval-draft"${activeIds.length && !anyLocked ? '' : ' disabled'}>Re-evaluate</button>
      </div>
      <label class="wb-budget-pick small">Search budget
        <select id="optimizer-budget" data-key="optimizer-budget"${off}>
          ${option('fast', 'Fast (~8s)', !['deep', 'full'].includes(state.searchBudget))}
          ${option('deep', 'Deep (~25s)', state.searchBudget === 'deep')}
          ${option('full', 'Full (no time cap)', state.searchBudget === 'full')}
        </select>
      </label>
      ${optimizerProgressHtml}
      ${error ? `<p class="bad small" role="alert">${h(error)}</p>` : ''}
    </section>

    <section class="wb-card wb-scenario-grid" aria-label="Shared fight scenario and goals">
      <div class="wb-card-head"><h3>Shared Fight Scenario</h3></div>
      <div class="wb-goal-chips">${GOALS.map(goalChip).join('')}</div>
      <div class="wb-goal-chips">${roleCheck('healer', state.minHealers, 'Need Healer')}${roleCheck('protector', state.minProtectors, 'Need Protector')}</div>
      <div class="wb-expert-fields">
        <label>Difficulty <select id="optimizer-difficulty" data-key="optimizer-difficulty"${off}>${[['save', 'From save'], ['Easy', 'Easy'], ['Normal', 'Normal'], ['Expert', 'Expert']].map(([id, lbl]) => option(id, lbl, (state.difficulty || 'save') === id)).join('')}</select></label>
        <label>MP available (%) <input type="number" id="optimizer-mp" data-key="optimizer-mp" min="0" max="100" step="1" value="${h(state.mpPercent ?? 100)}"${off}></label>
        ${incomingControls('optimizer', state, !general && Number(state.enemyId) > 0, anyLocked)}
        <label class="check"><input type="checkbox" id="optimizer-broken" data-key="optimizer-broken"${state.broken ? ' checked' : ''}${off}> Enemy already broken</label>
        <label class="check"><input type="checkbox" id="optimizer-critical" data-key="optimizer-critical"${state.critical ? ' checked' : ''}${off}> Assume critical hits</label>
      </div>
      <details data-keep="wb-party-effects">
        <summary>Requested party effects${selectedId && list(effectPlans[selectedId]).length ? ` (${list(effectPlans[selectedId]).length} on ${h(nameOf('characters', selectedId))})` : ''}</summary>
        ${selectedId && choices.length ? `<div class="wb-goal-chips" aria-label="Requested effects for ${h(nameOf('characters', selectedId))}">
          ${choices.map(fx => {
            const checked = list(effectPlans[selectedId]).includes(fx.status);
            return `<label class="setup-choice"><input type="checkbox" data-wb-req-effect="${selectedId}:${h(fx.status)}" data-key="wb-fx-${selectedId}-${h(fx.status)}"${checked ? ' checked' : ''}${off}><span>${h(fx.name)}</span></label>`;
          }).join('')}
        </div>` : ''}
        ${partyBattleSetup({ characters: indexes.characters, choices, plans: effectPlans, activeIds })}
      </details>
    </section>
  </aside>`;

  // ---------- Center Stage: Selected Member Loadout & Docked Picker ----------
  let centerStage = `<section id="workbench-stage" class="wb-pane workbench-stage" aria-label="Selected character loadout workbench">
    <div class="wb-card"><p class="dim">Choose a party member on the left to inspect and edit their loadout.</p></div>
  </section>`;

  const selNative = selectedId ? indexes.characters.get(selectedId) : null;
  const selSaved = selectedId ? savedFor(selectedId) : null;
  const selDraft = selectedId ? draftFor(selectedId) : null;
  if (selNative && selSaved && selDraft) {
    const beforeStats = safeBuildStats(statsApi, catalog, snapshot, selectedId, selSaved.equipment, indexes);
    const afterStats = safeBuildStats(statsApi, catalog, snapshot, selectedId, selDraft, indexes);
    const statCells = CARD_STATS.map(([k, lbl]) => {
      const a = Number(afterStats.stats?.[k]) || 0, b = Number(beforeStats.stats?.[k]) || 0, d = a - b;
      return `<div class="wb-stat-cell"><dt>${lbl}</dt><dd>${a.toLocaleString()}${d ? `<em class="${d > 0 ? 'good' : 'bad'}">${d > 0 ? '+' : '−'}${Math.abs(d)}</em>` : ''}</dd></div>`;
    }).join('');

    const itemView = id => {
      const item = indexes.equipment.get(Number(id));
      return item ? { ...describeItem(item, indexes), statsText: statsTextOf(item, C?.statLabels) || 'no stats' }
        : { id: -1, name: 'Empty', statsText: '', text: '', effects: [] };
    };
    const lk = selDraft.locks || C.emptyLocks(selDraft.accessoryIds.length);
    const visionObj = indexes.visions.get(Number(selDraft.visionId));
    const currentVision = visionObj ? {
      id: visionObj.id,
      name: visionObj.name,
      statsText: statsTextOf(visionObj, C?.statLabels),
      text: visionObj.description || '',
      effects: [],
      skills: C.accessibleSkills(visionObj, snapshot.resonances?.find(r => r.id === visionObj.id), selectedId, catalog)
        .map(s => ({ name: s.name, text: s.desc || '' })),
    } : { id: -1, name: selDraft.visionId > 0 ? `Resonance #${selDraft.visionId}` : 'None', statsText: '', text: '', effects: [], skills: [] };

    const visionSlot = renderSlot({
      key: 'vision', label: 'Resonance', current: currentVision, locked: lk.vision,
      open: state.workbenchOpenSlot === 'vision', changed: Number(selDraft.visionId) !== Number(selSaved.equipment.visionId), busy: anyLocked,
    });
    const gearSlots = [
      ['weapon', 'Weapon', selDraft.weaponId, selSaved.equipment.weaponId, lk.weapon],
      ['armor', 'Armor', selDraft.armorId, selSaved.equipment.armorId, lk.armor],
      ...selDraft.accessoryIds.map((id, i) => [`accessory:${i}`, `Accessory ${i + 1}`, id, selSaved.equipment.accessoryIds?.[i], !!lk.accessories?.[i]]),
    ].map(([key, label, curId, savId, isLocked]) => renderSlot({
      key, label, current: itemView(curId), locked: isLocked,
      open: state.workbenchOpenSlot === key, changed: Number(curId) !== Number(savId), busy: anyLocked,
    })).join('');

    const learned = safeLearnedFor(statsApi, catalog, snapshot, selectedId, selDraft, C);
    const abilitySection = learned ? renderAbilityList({
      abilities: equippableAbilities(learned, indexes),
      equippedIds: selDraft.equippedSkillIds || [],
      load: abilityLoad(selDraft.equippedSkillIds || [], learned, indexes),
      lockedIds: lk.skillIds || [],
      openSlot: state.workbenchOpenSlot,
      busy: anyLocked,
    }) : '<p class="dim small">Abilities unavailable for this build.</p>';

    // Teammates' unsaved drafts hold their gear too: the picker offers only what is still free.
    const stockPlans = { ...plans, ...draftBuilds };
    const planWarning = C.validPlan(catalog, snapshot, selectedId, selDraft, stockPlans, reserve);

    const dockedPicker = desktopPicker && state.workbenchOpenSlot
      ? renderDockedPicker({
        catalog, snapshot, indexes, charId: selectedId, draftBuild: selDraft, plans: stockPlans, reserve,
        slotKey: state.workbenchOpenSlot, slotQuery: state.slotQuery || '', slotSort: state.slotSort || 'default',
        abilityFilters: state.abilityFilters || {}, slotDeltas, statsApi,
      }) : '';

    // The move the live draft uses, under the stats, so gear swaps show their effect on it here.
    const draftMove = list(draftEval?.members).find(m => Number(m.characterId) === Number(selectedId))?.evaluation;
    const moveStrip = draftMove?.skillId
      ? `<div class="wb-active-move small"><span class="dim">Active move${draftEval?.pending ? ' (updating…)' : ''}:</span> ${moveDetails(draftMove, indexes)}</div>` : '';
    // An ability picker opens beside the abilities, so a lower slot does not open it off-screen.
    const pickerByAbilities = String(state.workbenchOpenSlot || '').startsWith('skill:');

    centerStage = `<section id="workbench-stage" class="wb-pane workbench-stage" aria-label="${h(selNative.name)} loadout workbench">
      <div class="wb-card">
        <div class="wb-stage-header">
          <div class="wb-char-title">
            ${charFace(selectedId, 'md')}
            <div>
              <h2>${h(selNative.name)}</h2>
              <p class="dim small">${afterStats.level ? `Lv ${afterStats.level} · ` : ''}${h(String(selNative.weaponType || '').replace('Sowrd', 'Sword').replace(/([a-z])([A-Z])/g, '$1 $2'))}</p>
            </div>
          </div>
          <div class="toolbar">
            <button type="button" class="ghost small" data-find-for="${selectedId}">Find gear &amp; effects</button>
            <button type="button" class="ghost small" data-wb-revert-char="${selectedId}"${sameDraft(selDraft, selSaved.equipment, selSaved) || anyLocked ? ' disabled' : ''}>Reset unit</button>
          </div>
        </div>
        <dl class="wb-stat-strip">${statCells}</dl>
        ${moveStrip}
        ${planWarning ? `<p class="note small">${h(planWarning)}</p>` : ''}
      </div>

      ${pickerByAbilities ? '' : dockedPicker}

      <div class="wb-card wb-slot-sections">
        <div class="wb-card-head">
          <h3>Equipment &amp; Resonance</h3>
          <span class="dim small">Click Change to preview combat Δ inline</span>
        </div>
        <div class="vision-slot">${visionFace(selDraft.visionId, 'md')}${visionSlot}</div>
        <div class="wb-gear-grid">${gearSlots}</div>
      </div>

      <div class="wb-card wb-slot-sections">
        <div class="wb-card-head"><h3>Equipped Abilities</h3></div>
        ${abilitySection}
      </div>
      ${pickerByAbilities ? dockedPicker : ''}
    </section>`;
  }

  // ---------- Right Inspector: Summary / Combat Ledger / Diff ----------
  const activeOptParty = results[pick] || null;
  const activeSource = (!state.preferDraftInspector && activeOptParty && !draftEval?.editedSinceSearch)
    ? activeOptParty
    : (draftEval?.valid ? draftEval : activeOptParty || draftEval);
  const activeEval = activeSource?.evaluation || {};
  const activeMembers = list(activeSource?.members);
  const isViewingOpt = activeSource === activeOptParty && !!activeOptParty;
  const tab = ['summary', 'ledger', 'diff'].includes(state.workbenchTab) ? state.workbenchTab : 'summary';

  const summaryKpis = activeSource?.valid !== false && activeEval.damage != null ? `<div class="wb-kpi-grid">
    <div class="ledger-kpi"><span class="dim small">Avg Damage/rd</span><b>${whole(activeEval.damage)}</b></div>
    <div class="ledger-kpi"><span class="dim small">Break/rd</span><b>${whole(activeEval.breakDamage)}</b></div>
    <div class="ledger-kpi"><span class="dim small">First Stagger</span><b>${num(activeEval.firstStagger) > 0 ? `Round ${num(activeEval.firstStagger)}` : 'None'}</b></div>
    <div class="ledger-kpi"><span class="dim small">Coverage</span><b>${activeEval.effectCoverageFraction != null ? `${Math.round(activeEval.effectCoverageFraction * 100)}%` : '—'}</b></div>
  </div>` : '';

  const policies = partySupportPolicies(activeEval);
  const memberCardsHtml = activeMembers.map(member => {
    const cid = Number(member.characterId);
    const ev = member.evaluation || {};
    const mName = nameOf('characters', cid);
    const moves = supportMoves(member, policies, indexes, activeEval.supportOpeners || []);
    const focused = cid === selectedId;
    return `<details class="wb-member-card${focused ? ' is-selected' : ''}" data-keep="wb-insp-${cid}"${focused ? ' open' : ''}>
      <summary>
        <span class="wb-member-head">${charFace(cid, 'sm')}<span><b>${h(mName)}</b> <span class="dim small">${h(ev.skillId ? nameOf('skills', ev.skillId) : 'Support')}</span></span></span>
        <span class="dim small">${whole(ev.fightDamage ?? ev.damage)} dmg</span>
      </summary>
      ${ev.skillId ? `<div class="small">${moveDetails(ev, indexes)}</div>` : ''}
      ${moves.length ? `<p class="dim small">Supports with: ${moves.map(mv => `${h(mv.name)} (${mv.role})`).join(', ')}</p>` : ''}
      ${gearExplanation(member, indexes)}
      ${abilityList(member, indexes, moves)}
      ${alwaysOnList(member, indexes)}
      ${focused ? '' : `<button type="button" class="ghost small-btn" data-wb-select-char="${cid}">Edit ${h(mName)} in center →</button>`}
    </details>`;
  }).join('');

  const altSwitcher = results.length > 1 ? `<div class="diff-mode-bar">${results.map((p, i) =>
    `<button type="button" class="small-btn" data-party-tab="${i}" aria-pressed="${i === pick}">${i === 0 ? 'Best' : `Option ${i + 1}`}: ${whole(p.evaluation?.damage)} dmg</button>`).join('')}</div>` : '';

  // Bench edits count toward the Diff tab badge, so they appear in its rows too.
  const diffIds = [...activeIds, ...bench.filter(id => !activeIds.includes(id))];
  const savedBaseline = {
    members: diffIds.map(id => {
      const s = savedFor(id);
      return { characterId: id, visionId: s?.equipment?.visionId ?? -1, equipment: s?.equipment || {}, evaluation: { equippedSkillIds: s?.equippedSkillIds || [] } };
    }),
    evaluation: result?.current || {},
  };
  const draftState = {
    members: diffIds.map(id => {
      const d = draftFor(id);
      const dm = draftEval?.members?.find(m => Number(m.characterId) === id);
      return { characterId: id, visionId: d?.visionId ?? -1, equipment: d || {}, evaluation: dm?.evaluation || { equippedSkillIds: d?.equippedSkillIds || [] } };
    }),
    evaluation: draftEval?.evaluation || {},
  };
  const diffMode = ['saved-vs-draft', 'draft-vs-optimized', 'saved-vs-optimized'].includes(state.diffMode) ? state.diffMode : 'saved-vs-draft';
  // The baselines cover the bench too, so the optimized side must list its bench members as well.
  const optimizedRoster = activeOptParty
    ? { ...activeOptParty, members: [...list(activeOptParty.members), ...list(activeOptParty.benchMembers)] }
    : null;
  const diffPair = diffMode === 'draft-vs-optimized' && activeOptParty
    ? { baseline: draftState, candidate: optimizedRoster, baselineLabel: 'Draft', candidateLabel: 'Optimized' }
    : diffMode === 'saved-vs-optimized' && activeOptParty
      ? { baseline: savedBaseline, candidate: optimizedRoster, baselineLabel: 'Saved', candidateLabel: 'Optimized' }
      : { baseline: savedBaseline, candidate: draftState, baselineLabel: 'Saved', candidateLabel: 'Draft' };

  const unlockHtml = unlocksState ? (unlocksState.busy
    ? '<p class="dim small" role="status">Checking upcoming Resonance unlocks…</p>'
    : `<div class="wb-unlocks">${renderUnlockRecommendations({ state: unlocksState, indexes, parameterNames: statsApi?.parameterNames || {}, buildBusy: anyLocked })}</div>`) : '';
  const tabBody = tab === 'ledger'
    ? renderCombatLedger({
      evaluation: activeEval,
      members: activeMembers,
      indexes,
      enemyName: enemy?.name || 'Any fight',
      enemyBreak: enemy?.stats?.MaxBreakPoint || 100,
    })
    : tab === 'diff'
      ? `<div class="diff-mode-bar" role="group" aria-label="Comparison pair">
          <button type="button" class="small-btn" data-wb-diff-mode="saved-vs-draft" aria-pressed="${diffMode === 'saved-vs-draft'}">Saved vs Draft</button>
          ${activeOptParty ? `<button type="button" class="small-btn" data-wb-diff-mode="draft-vs-optimized" aria-pressed="${diffMode === 'draft-vs-optimized'}">Draft vs Optimized</button>
          <button type="button" class="small-btn" data-wb-diff-mode="saved-vs-optimized" aria-pressed="${diffMode === 'saved-vs-optimized'}">Saved vs Optimized</button>` : ''}
        </div>
        ${renderDiffInspector({ ...diffPair, indexes, focusCharacterId: selectedId, mode: diffMode })}`
      : `${altSwitcher}
        ${summaryKpis}
        ${draftEval?.pending ? '<p class="dim small" role="status">Updating live combat evaluation…</p>' : ''}
        ${draftEval?.valid === false ? `<p class="bad small" role="alert">${h(draftEval.reason || 'Draft cannot be evaluated.')}</p>` : ''}
        ${memberCardsHtml || '<p class="dim small">Evaluate your party draft or run Optimize to inspect detailed breakdowns.</p>'}
        ${selectedId && !unlocksState?.busy ? `<div class="toolbar"><button type="button" class="ghost small" data-wb-find-unlocks="${selectedId}">Preview next Sync unlocks for ${h(nameOf('characters', selectedId))}</button></div>` : ''}${unlockHtml}
        ${activeEval.damage != null ? renderCompactExplanation({ evaluation: activeEval, scenario: activeSource?.scenario || result?.scenario || state, enemyName: enemy?.name || 'Any fight', evidence: activeSource?.modelEvidence || result?.modelEvidence }) : ''}`;

  const inspectorBanner = isViewingOpt
    ? `<div class="wb-inspector-banner"><span>Showing <b>Optimized party</b></span><div class="toolbar"><button type="button" class="primary small-btn" data-wb-apply-optimized="${pick}" data-key="wb-apply-opt"${off}>Apply optimized to draft</button><button type="button" class="ghost small-btn" data-share-party-index="${pick}">Copy image</button></div></div>`
    : `<div class="wb-inspector-banner"><span>Showing <b>${draftEval?.pending ? 'Draft (updating…)' : 'Live Draft'}</b></span>${activeOptParty ? `<button type="button" class="ghost small-btn" data-wb-view-optimized>View optimized</button>` : ''}</div>`;

  const rightInspector = `<aside id="workbench-inspector" class="wb-pane workbench-inspector wb-card" aria-label="Combat evaluation and inspector">
    <div class="wb-tabs" role="tablist" aria-label="Inspector views">
      <button type="button" role="tab" class="wb-tab-btn" data-wb-tab="summary" data-key="wb-tab-summary" aria-selected="${tab === 'summary'}">Summary</button>
      <button type="button" role="tab" class="wb-tab-btn" data-wb-tab="ledger" data-key="wb-tab-ledger" aria-selected="${tab === 'ledger'}">Combat Ledger</button>
      <button type="button" role="tab" class="wb-tab-btn" data-wb-tab="diff" data-key="wb-tab-diff" aria-selected="${tab === 'diff'}">Diff${savedVsDraftCount ? ` (${savedVsDraftCount})` : ''}</button>
    </div>
    ${inspectorBanner}
    <div class="wb-inspector-body" role="tabpanel">${tabBody}</div>
  </aside>`;

  return `<div class="team-workspace workbench-shell">
    ${topbar}
    ${constraintsStripHtml}
    <div class="workbench-grid">
      ${leftRail}
      ${centerStage}
      ${rightInspector}
    </div>
  </div>`;
}
