// Manually equipped abilities: what a character can equip, what it costs, and what no longer fits.
import { describeAbility } from './piece-details.js?v=8';

const costOf = (id, indexes) => describeAbility(id, indexes)?.cost || 0;
const learnedIds = l => [...(l.learnedActiveIds || []), ...(l.learnedPassiveIds || []), ...(l.masterSkillIds || [])];

/** Learned actives, passives and master skills; free actives cost nothing and are not equipped. */
export function equippableAbilities(learned, indexes) {
  return [...new Set(learnedIds(learned))].map(id => describeAbility(id, indexes)).filter(Boolean);
}

export function abilityLoad(ids, learned, indexes) {
  return { used: ids.reduce((sum, id) => sum + costOf(id, indexes), 0), budget: Number(learned.skillBudget) || 0, slots: ids.filter(id => id > 0).length, maxSlots: Number(learned.maxSkillSlots) || 0 };
}

/** '' when the ability fits, otherwise the reason it does not. */
export function canEquip(id, ids, learned, indexes) {
  if (!learnedIds(learned).includes(id) || !describeAbility(id, indexes)) return 'Not available with this Resonance.';
  const load = abilityLoad(ids, learned, indexes), cost = costOf(id, indexes);
  if (load.slots >= load.maxSlots) return 'No free ability slot.';
  if (load.used + cost > load.budget) return `Not enough AP (needs ${cost}, ${load.budget - load.used} left).`;
  return '';
}

export function validateAbilities(ids, learned, indexes) {
  if (!learned) return 'Abilities could not be validated for this build.';
  if (ids.slice(learned.maxSkillSlots).some(id => id > 0)) return 'No free ability slot at that position.';
  const equipped = [];
  for (const id of ids.filter(id => id > 0)) {
    const reason = equipped.includes(id) ? 'Ability is equipped more than once.' : canEquip(id, equipped, learned, indexes);
    if (reason) return `${describeAbility(id, indexes)?.name || id}: ${reason}`;
    equipped.push(id);
  }
  return '';
}

export function dropUnavailable(ids, learned) {
  const ok = new Set(learnedIds(learned));
  return { kept: ids.filter(id => ok.has(id)), dropped: ids.filter(id => !ok.has(id)) };
}

/** A build with its abilities filled in (from `saved` when it has none), empty (-1) slots dropped, so builds compare and stringify alike. */
export const withAbilities = (build, saved) => ({ ...structuredClone(build), equippedSkillIds: (build.equippedSkillIds ?? saved?.equippedSkillIds ?? []).filter(id => id > 0) });

export function candidateActionRoute(evaluation) {
  if (!(evaluation?.skillId > 0) || !evaluation.turn || !Array.isArray(evaluation.equippedSkillIds)) return undefined;
  return {skillId:evaluation.skillId, equippedSkillIds:[...evaluation.equippedSkillIds], turn:structuredClone(evaluation.turn)};
}

/** Pins follow the same gear in the same slot, or the same equipped ability. */
export function retainedLocks(previous, next) {
  const locks=previous.locks || {};
  const pinnedSlot=slot=>!!locks[slot] && next[slot+'Id']>0 && previous[slot+'Id']===next[slot+'Id'];
  return {vision:pinnedSlot('vision'),weapon:pinnedSlot('weapon'),armor:pinnedSlot('armor'),
    accessories:next.accessoryIds.map((id,i)=>!!locks.accessories?.[i] && id>0 && id===previous.accessoryIds[i]),
    skillIds:(locks.skillIds || []).filter(id=>id>0 && previous.equippedSkillIds?.includes(id) && next.equippedSkillIds?.includes(id))};
}

export function sameDraft(a,b,saved) {
  const signature=source=>{
    const ids=[...(source.equippedSkillIds ?? saved?.equippedSkillIds ?? [])];
    while(ids.length && !(ids.at(-1)>0))ids.pop();
    const build={...source,equippedSkillIds:ids};
    const locks=retainedLocks(build,build);
    return JSON.stringify([build.visionId,build.weaponId,build.armorId,build.accessoryIds,build.equippedSkillIds,
      locks.vision,locks.weapon,locks.armor,locks.accessories,[...locks.skillIds].sort((x,y)=>x-y),
      build.recommendedActionId || build.actionId || 0,build.actionRoute ?? null]);
  };
  return signature(a)===signature(b);
}

function equipCostTermsFor(stats, catalog, snapshot, charId, build, learned) {
  const Passives = globalThis.CompanionPassives;
  if (!Passives?.analyze || !stats?.passiveIdOccurrences) return undefined;
  const character = snapshot.characters?.find(c => c.id === charId);
  const equipped = (build.equippedSkillIds ?? character?.equippedSkillIds ?? []).filter(id => id > 0);
  // Same sources as stats.buildStats: one occurrence per gear slot (two copies of an accessory count
  // twice), equipped passives and Spirit grants only (active commands are not passive sources).
  const occurrences = stats.passiveIdOccurrences(catalog, learned?.alwaysPassiveIds || [], build, equipped);
  if (!occurrences.length) return undefined;
  const res = Passives.analyze(catalog, [...new Set(occurrences)], { passiveIdOccurrences: occurrences });
  const eqTerms = (res.terms || []).filter(t => ['statFlat', 'statPercent', 'statScale'].includes(t.kind) && (stats.normalize ? stats.normalize(t.parameter) : t.parameter) === 'EquipCost');
  return eqTerms.length ? eqTerms : undefined;
}

/** `learned` for a build. The AP budget follows the build's gear (EquipCost), not the saved gear stats.learned assumes. */
export function learnedForBuild(stats, catalog, snapshot, charId, build) {
  const learned = stats.learned(catalog, snapshot, charId, Number(build.visionId) > 0 ? Number(build.visionId) : -1);
  const terms = equipCostTermsFor(stats, catalog, snapshot, charId, build, learned);
  const computed = terms ? stats.characterStats(catalog, snapshot, charId, build, terms) : stats.characterStats(catalog, snapshot, charId, build);
  return { ...learned, skillBudget: computed.skillBudget };
}

/** Saving gear may retain an unknown ability already in its exact physical slot. Searches still require known abilities. */
export function validatePlannedAbilities(stats, catalog, snapshot, charId, build, indexes) {
  const saved = snapshot.characters.find(c => c.id === charId);
  if (!saved) return 'Character is not available.';
  const slots = saved.equippedSkillIds || [], ids = build.equippedSkillIds ?? slots;
  const next = learnedForBuild(stats, catalog, snapshot, charId, build);
  const issue = validateAbilities(ids, next, indexes);
  if (!issue) return '';
  // Trailing empty slots can be omitted by older plans. Every occupied position must match.
  const sameSlots = ids.every((id,i) => id === (slots[i] ?? -1)) && slots.every((id,i) => id === (ids[i] ?? -1));
  if (!sameSlots || ids.slice(next.maxSkillSlots).some(id => id > 0)) return issue;
  const unknown = ids.find(id => id > 0 && !describeAbility(id, indexes));
  if (!unknown) return issue;
  if (build.visionId !== saved.equipment.visionId)
    return `Cannot verify ability #${unknown} after changing Resonance. Load its installed catalog.`;
  const gearSlots = gear => [gear.weaponId, gear.armorId, ...gear.accessoryIds];
  const beforeGear = gearSlots(saved.equipment), afterGear = gearSlots(build);
  const unknownItem = id => id > 0 && !catalog.equipment.some(e => e.id === id);
  if (beforeGear.some((id, i) => id !== afterGear[i] && (unknownItem(id) || unknownItem(afterGear[i]))))
    return `Cannot verify the AP budget for ability #${unknown} after changing unknown gear. Load its installed catalog.`;
  const old = learnedForBuild(stats, catalog, snapshot, charId, saved.equipment);
  if (!Number.isFinite(next.skillBudget) || !Number.isFinite(old.skillBudget) || next.skillBudget < old.skillBudget)
    return `Cannot verify ability #${unknown} after reducing the AP budget. Load its installed catalog.`;
  const before = new Set(learnedIds(old)), after = new Set(learnedIds(next));
  const lost = ids.find(id => before.has(id) && !after.has(id));
  return lost ? `Ability #${lost} is no longer available with this equipment.` : '';
}

/**
 * A Build result laid over the draft without touching its pins. Pinned Resonance, weapon, armor and accessories (each in its own slot)
 * stay as they were; the rest comes from `result` ({equipment, visionId, evaluation}). A pinned ability the search left out is
 * re-added when it fits (`learnedFor(newDraft)` gives the learned data), else its pin is dropped.
 * Returns {draft, dropped: ability ids whose pin was dropped}. Does not mutate `draft`.
 */
export function applyBuildResult(draft, result, learnedFor, indexes) {
  const locks = draft.locks, eq = result.equipment, pin = (on, id) => on && Number(id) > 0;
  const fillers = [...eq.accessoryIds];
  draft.accessoryIds.forEach((id, n) => { const at = fillers.indexOf(id); if (pin(locks.accessories[n], id) && at >= 0) fillers.splice(at, 1); });
  const ordered=eq.accessoryIds.length===draft.accessoryIds.length && draft.accessoryIds.every((id,n)=>!pin(locks.accessories[n],id) || eq.accessoryIds[n]===id);
  const next = { ...eq, accessoryIds: ordered ? [...eq.accessoryIds] : draft.accessoryIds.map((id, n) => pin(locks.accessories[n], id) ? id : (fillers.shift() ?? -1)),
    visionId: pin(locks.vision, draft.visionId) ? draft.visionId : result.visionId,
    equippedSkillIds: (result.evaluation.equippedSkillIds || []).filter(id => id > 0), recommendedActionId: result.evaluation.skillId, locks: { ...locks, accessories: [...locks.accessories] } };
  if (pin(locks.weapon, draft.weaponId)) next.weaponId = draft.weaponId;
  if (pin(locks.armor, draft.armorId)) next.armorId = draft.armorId;
  const learned = learnedFor(next), dropped = [];
  const pinnedSkills=locks.skillIds.filter(id=>id>0 && draft.equippedSkillIds?.includes(id));
  for (const id of pinnedSkills) {
    if (next.equippedSkillIds.includes(id)) continue;
    if (learned && !canEquip(id, next.equippedSkillIds, learned, indexes)) next.equippedSkillIds.push(id); else dropped.push(id);
  }
  next.locks.skillIds = pinnedSkills.filter(id => !dropped.includes(id));
  const route=candidateActionRoute(result.evaluation);
  if (route && next.visionId===result.visionId && next.weaponId===eq.weaponId && next.armorId===eq.armorId &&
    next.accessoryIds.length===eq.accessoryIds.length && next.accessoryIds.every((id,i)=>id===eq.accessoryIds[i]) &&
    route.equippedSkillIds.length===next.equippedSkillIds.length &&
    route.equippedSkillIds.every((id,i)=>id===next.equippedSkillIds[i])) next.actionRoute=route;
  return { draft: next, dropped };
}
