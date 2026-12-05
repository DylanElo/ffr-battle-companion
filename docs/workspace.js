// Carry an explicitly selected workspace into the loaded save, keeping only plans that still fit.
import { withAbilities, validatePlannedAbilities } from './abilities.js?v=12';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const itemId = value => Number.isSafeInteger(value) && (value===-1 || value>0);
const abilityIds = value => Array.isArray(value) && value.every(id => Number.isSafeInteger(id) && id > 0);
const META_KEY = 'ffr-companion-workspaces';
const PLANS_KEY = 'ffr-companion-plans:';
const GOALS_KEY = 'ffr-companion-goals:';

function storedObject(storage, key) {
  try { const value = JSON.parse(storage.getItem(key)); return record(value) ? value : {}; }
  catch { return {}; }
}

export function readWorkspace(storage, hash) {
  return { plans: storedObject(storage, PLANS_KEY + hash), goals: storedObject(storage, GOALS_KEY + hash) };
}

/** Discover legacy plans too: metadata is optional, never the source of workspace contents. */
export function workspaceChoices(storage, currentHash) {
  const hashes = new Set(), meta = storedObject(storage, META_KEY);
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      for (const prefix of [PLANS_KEY, GOALS_KEY]) if (typeof key === 'string' && key.startsWith(prefix) && key.length > prefix.length) hashes.add(key.slice(prefix.length));
    }
  } catch { return []; }
  return [...hashes].filter(hash => hash !== currentHash).flatMap(hash => {
    const workspace = readWorkspace(storage, hash);
    if (!Object.keys(workspace.plans).length && !Object.keys(workspace.goals).length) return [];
    const detail = record(meta[hash]) ? meta[hash] : {};
    return [{ hash, fileName: typeof detail.fileName === 'string' && detail.fileName ? detail.fileName : `Save ${hash.slice(0, 8)}`,
      updatedAt: typeof detail.updatedAt === 'string' && Number.isFinite(Date.parse(detail.updatedAt)) ? detail.updatedAt : '' }];
  }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.hash.localeCompare(b.hash));
}

export function rememberWorkspace(storage, source) {
  if (!record(source) || typeof source.sha256 !== 'string' || !source.sha256) return false;
  try {
    const meta = storedObject(storage, META_KEY);
    Object.defineProperty(meta, source.sha256, { value: { fileName: typeof source.fileName === 'string' ? source.fileName : '', updatedAt: new Date().toISOString() }, enumerable: true, configurable: true, writable: true });
    storage.setItem(META_KEY, JSON.stringify(meta));
    return true;
  } catch { return false; }
}

const PLAN_KEYS = new Set(['weaponId', 'armorId', 'visionId', 'accessoryIds', 'equippedSkillIds', 'locks', 'actionId', 'actionRoute']);
function planShape(plan, saved) {
  if (!record(plan) || Object.keys(plan).some(k => !PLAN_KEYS.has(k)) ||
      !['weaponId', 'armorId', 'visionId'].every(key => itemId(plan[key])) ||
      !Array.isArray(plan.accessoryIds) || !plan.accessoryIds.every(itemId) ||
      (plan.equippedSkillIds !== undefined && (!Array.isArray(plan.equippedSkillIds) || !plan.equippedSkillIds.every(id => itemId(id) && id !== 0))) ||
      (plan.actionId !== undefined && !itemId(plan.actionId)) ||
      (plan.actionRoute !== undefined && !record(plan.actionRoute))) return 'Plan has invalid equipment or abilities.';
  const locks = plan.locks;
  if (locks !== undefined && (!record(locks) || !['weapon', 'armor', 'vision'].every(key => typeof locks[key] === 'boolean') ||
      !Array.isArray(locks.accessories) || locks.accessories.length !== plan.accessoryIds.length ||
      !locks.accessories.every(on => typeof on === 'boolean') || !abilityIds(locks.skillIds))) return 'Plan has invalid locks.';
  if (locks?.skillIds.some(id => !(plan.equippedSkillIds ?? saved.equippedSkillIds ?? []).includes(id))) return 'A locked ability is not equipped.';
  return '';
}

/** No save writes, storage changes or mutation of the source workspace. */
export function revalidateWorkspace(workspace, { catalog, snapshot, indexes, stats, core, reserve = true, protectedPlanIds = [] }) {
  const plans = {}, goals = {}, issues = [];
  if (!record(workspace) || (workspace.plans !== undefined && !record(workspace.plans)) ||
      (workspace.goals !== undefined && !record(workspace.goals))) {
    return { plans, goals, issues: [{ characterId: 0, reason: 'Workspace has invalid plans or goals.' }] };
  }
  const available = new Map(snapshot.characters.filter(core.joined).map(c => [Number(c.id),c]));
  for (const [key, raw] of Object.entries(workspace.plans || {})) {
    const id = Number(key);
    const saved=available.get(id);
    let reason = !Number.isSafeInteger(id) || String(id) !== key || !saved ? 'Character is not available.' : planShape(raw,saved);
    if (!reason) {
      try {
        const plan = core.withLocks(withAbilities(raw, saved), raw.accessoryIds.length);
        plan.equippedSkillIds = [...(raw.equippedSkillIds ?? saved.equippedSkillIds ?? [])];
        reason = validatePlannedAbilities(stats, catalog, snapshot, id, plan, indexes);
        if(!reason)reason=core.validPlan(catalog,snapshot,id,plan,{},false);
        if (!reason) plans[id] = plan;
      } catch { reason = 'Abilities could not be validated for this build.'; }
    }
    if (reason) issues.push({ characterId: Number.isSafeInteger(id) ? id : 0, reason });
  }
  // A swap must be validated together. On the eight-character roster, check subsets only
  // after a conflict, keeping existing workspace plans first and then the most incoming plans.
  const protectedIds=new Set([...protectedPlanIds].map(Number));
  const ordered=Object.keys(plans).map(Number).sort((a,b)=>Number(protectedIds.has(b))-Number(protectedIds.has(a)) || a-b);
  // A current workspace plan can intentionally borrow another unit's equipped gear.
  // Honour that decision while still checking every plan against all staged assignments.
  const reasonFor=(id,set)=>core.validPlan(catalog,snapshot,id,plans[id],set,protectedIds.has(id)?false:reserve);
  if(ordered.some(id=>reasonFor(id,plans))){
    let best={},bestKept=-1,bestTotal=-1;
    const current={};
    function choose(index,kept,total,remainingKept){
      if(kept+remainingKept<bestKept || (kept+remainingKept===bestKept && total+ordered.length-index<=bestTotal))return;
      if(index===ordered.length){
        if(Object.keys(current).every(id=>!reasonFor(Number(id),current))){
          best={...current};bestKept=kept;bestTotal=total;
        }
        return;
      }
      const id=ordered[index],protectedCount=Number(protectedIds.has(id));
      current[id]=plans[id];
      choose(index+1,kept+protectedCount,total+1,remainingKept-protectedCount);
      delete current[id];
      choose(index+1,kept,total,remainingKept-protectedCount);
    }
    choose(0,0,0,ordered.filter(id=>protectedIds.has(id)).length);
    for(const id of ordered)if(!Object.hasOwn(best,id)){
      const reason=reasonFor(id,{...best,[id]:plans[id]}) || 'Conflicts with equipment reserved by a kept plan.';
      issues.push({characterId:id,reason});
      delete plans[id];
    }
  }
  const encounterIds = (catalog.enemies || []).map(e => e.id);
  for (const [id, goal] of Object.entries(workspace.goals || {})) {
    if (String(Number(id)) === id && available.has(Number(id)) && record(goal)) goals[id] = core.normalizeGoal(goal, encounterIds);
  }
  return { plans, goals, issues };
}
