// Reading a save into a snapshot, and writing plans back into a copy of it. No DOM: runs in the browser and Node.
import * as S from './save.js?v=23';
import { validatePlannedAbilities, learnedForBuild } from './abilities.js?v=13';

export const SAVE_CHANGED = 'Your save changed after you loaded it (the game probably saved again). '
  + 'Load it again so your newer progress isn’t overwritten.';

/** Uppercase hex SHA-256, the same form the desktop importer records as snapshot.source.sha256. */
export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

// ---------- reading a save (same snapshot shape the desktop importer produced) ----------

export async function readSave(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const save = await S.openSave(bytes), fields = S.parse(save.data), by = new Map(fields.map(f => [f.path, f.value]));
  if (!by.has('Player.currentMoney')) throw new Error('That’s a settings file, not a game save. Pick a GameSaveData file.');
  const rx = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const records = (root, key) => {
    const re = new RegExp(`^${rx(root)}\\[(\\d+)\\]\\.${key}$`);
    return [...new Set(fields.map(f => f.path.match(re)?.[1]).filter(Boolean).map(Number))].sort((a, b) => a - b);
  };
  const list = root => {
    const re = new RegExp(`^${rx(root)}\\[(\\d+)\\]$`);
    return fields.map(f => [f.path.match(re)?.[1], f.value]).filter(([i]) => i).sort((a, b) => a[0] - b[0]).map(([, v]) => Number(v));
  };
  const num = p => by.has(p) ? Number(by.get(p)) : null;
  const stamp = new Date(Number(file?.lastModified));
  return {
    schemaVersion: 1,
    source: { fileName: file.name, lastWriteUtc: Number.isNaN(stamp.getTime()) ? '' : stamp.toISOString(), sha256: await sha256Hex(bytes) },
    party: list('Party.partyList'),
    inventory: records('inventory', 'ItemId').map(i => ({ id: num(`inventory[${i}].ItemId`), quantity: num(`inventory[${i}].Num`) })),
    characters: records('unitParameterList', 'UnitId').map(i => {
      const p = `unitParameterList[${i}].`;
      return {
        id: num(p + 'UnitId'), joinStatus: by.get(p + 'JoinStatus') ?? null, usable: by.get(p + 'IsUsable') ?? null,
        experience: num(p + 'Experience'), hp: num(p + 'HitPoint'), mp: num(p + 'MagicPoint'),
        equipment: { weaponId: num(p + 'EquipWeaponId'), armorId: num(p + 'EquipArmorId'), accessoryIds: list(p + 'EquipAccessoryIdList'), visionId: num(p + 'equipVisionId') },
        baseParameters: list(p + 'baseParameterList'), equippedSkillIds: list(p + 'equipSkillList'), activeSkillIds: list(p + 'activeSkillIdList'),
        rawFields: Object.fromEntries(fields.filter(f => f.path.startsWith(p)).map(f => [f.path.slice(p.length), f.value])),
      };
    }),
    resonances: records('visionList', 'ID').map(i => {
      const p = `visionList[${i}].`;
      return { id: num(p + 'ID'), awakeningPoints: num(p + 'awakeningPoint'),
        sync: records(p + 'synchroPoints', 'Key').map(j => ({ characterId: num(`${p}synchroPoints[${j}].Key`), points: num(`${p}synchroPoints[${j}].Value`) })),
        rawFields: Object.fromEntries(fields.filter(f => f.path.startsWith(p)).map(f => [f.path.slice(p.length), f.value])) };
    }),
    player: Object.fromEntries(fields.filter(f => f.path.startsWith('Player.')).map(f => [f.path.slice(7), f.value])),
    artifactOverrides: records('artifactList', 'Key').map(i => ({ id: num(`artifactList[${i}].Key`), active: by.get(`artifactList[${i}].Value.IsActive`) ?? null })),
  };
}

// ---------- writing plans into a copy of the save ----------

/**
 * Writes every plan's gear, Resonance and abilities into a copy of the save the snapshot was read from.
 * Equipped-only items gain a native inventory row when a copy leaves its wearer's slots.
 * `core` is Companion (core.js) and `stats` is CompanionStats (stats.js).
 */
export async function savedWithPlans(bytes, snap, plans, { catalog, core: C, stats }) {
  // Plans and stock checks come from the snapshot; writing them into a newer save would roll back its progress.
  if (await sha256Hex(bytes) !== snap.source?.sha256) throw new Error(SAVE_CHANGED);
  const index = Object.fromEntries(['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills']
    .map(kind => [kind, new Map((catalog[kind] || []).map(row => [row.id, row]))]));
  const name = (kind, id) => index[kind].get(Number(id))?.name ?? (Number(id) > 0 ? `New entry #${id}` : 'Empty');
  const people = snap.characters.filter(C.joined);
  const save = await S.openSave(bytes);
  let data = save.data;
  const fields = S.parse(data), at = new Map(fields.map(f => [f.path, f]));
  const set = (path, value) => { const f = at.get(path); if (!f) throw new Error(`The save has no ${path}.`); if(f.value!==value)data = S.writeField(data, f, value); };
  const have = C.stock(snap,0,{},false), total=C.ownedStock(snap),used = new Map(), taken = new Map(), removed = [];
  const use = item => {
    const n = (used.get(item) || 0) + 1;
    if(n>(have.get(item)||0) && n<=(total.get(item)||0))
      throw new Error(`${name('equipment',item)} is reserved on an unavailable character.`);
    if (n > (have.get(item) || 0)) throw new Error(`Your plans use ${name('equipment', item)} ${n} times, but you own ${total.get(item) || 0}.`);
    used.set(item, n);
  };
  for (const [id, plan] of Object.entries(plans)) {
    if (String(Number(id))!==id || !people.some(c => c.id === Number(id))) throw new Error('Character is not available.');
    if (!plan || !Array.isArray(plan.accessoryIds) || ![plan.weaponId, plan.armorId, plan.visionId, ...plan.accessoryIds].every(C.equipId)
      || ('equippedSkillIds' in plan && (!Array.isArray(plan.equippedSkillIds) || !plan.equippedSkillIds.every(C.equipId))))
      throw new Error(`${name('characters', id)} has an invalid plan.`);
    for (const item of C.equipmentIds(plan)) use(Number(item));
    const v = Number(plan.visionId);
    if (v > 0 && taken.has(v)) throw new Error(`${name('characters', taken.get(v))} and ${name('characters', id)} are both planned with ${name('visions', v)}.`);
    if (v > 0) taken.set(v, Number(id));
  }
  // Validate at the write boundary too: restored browser plans have not passed the current UI checks.
  for (const [id, plan] of Object.entries(plans)) {
    const why = C.validPlan(catalog, snap, Number(id), plan, {}, false);
    if (why) throw new Error(`${name('characters', id)}: ${why}`);
    if (plan.visionId > 0 && !index.visions.has(plan.visionId)) throw new Error('Unknown Resonance.');
    if (Array.isArray(plan.equippedSkillIds)) {
      const why = validatePlannedAbilities(stats, catalog, snap, Number(id), plan, index);
      if (why) throw new Error(`${name('characters', id)}'s planned abilities don't fit: ${why}`);
    }
  }
  // Characters without a plan give up anything a plan needs, as the game's own equip screen would.
  const changes = { ...plans };
  const claimedItems=new Set(used.keys());
  for (const c of people) {
    if (plans[c.id]) continue;
    const e = c.equipment, keep = item => {
      if (!claimedItems.has(Number(item))) return item;
      if ((used.get(Number(item)) || 0) < (have.get(Number(item)) || 0)) { use(Number(item)); return item; }
      removed.push(`${name('characters', c.id)}: ${name('equipment', item)}`); return -1;
    };
    const next = { weaponId: keep(e.weaponId), armorId: keep(e.armorId), accessoryIds: e.accessoryIds.map(keep), visionId: e.visionId };
    if (taken.has(Number(e.visionId))) { removed.push(`${name('characters', c.id)}: ${name('visions', e.visionId)}`); next.visionId = -1; }
    if(next.weaponId!==e.weaponId || next.armorId!==e.armorId || next.visionId!==e.visionId ||
      next.accessoryIds.some((a,i)=>a!==e.accessoryIds[i]))changes[c.id]=next;
  }
  const unitPrefixes = new Map();
  for (const f of fields) {
    if (!/^unitParameterList\[\d+\]\.UnitId$/.test(f.path)) continue;
    const uid = Number(f.value), prefix = f.path.slice(0, -'UnitId'.length);
    if (!unitPrefixes.has(uid)) unitPrefixes.set(uid, []);
    unitPrefixes.get(uid).push(prefix);
  }
  const recorded = new Set(snap.inventory.map(item => item.id)), wornDelta = new Map();
  function countEquippedOnly(gear, delta) {
    for (const id of C.equipmentIds(gear)) if (!recorded.has(id)) wornDelta.set(id, (wornDelta.get(id) || 0) + delta);
  }
  for (const [id, plan] of Object.entries(changes)) {
    const uid = Number(id), saved = people.find(c => c.id === uid);
    const matching = unitPrefixes.get(uid) || [];
    const active = matching.filter(p => at.get(p + 'JoinStatus')?.value === 'eUnitJoinStatus::Join' && at.get(p + 'IsUsable')?.value === true);
    const prefixes = active.length ? active : matching;
    if (!prefixes.length || !saved) throw new Error(`Character ${id} is missing from the save.`);
    countEquippedOnly(saved.equipment, -1);
    countEquippedOnly(plan, 1);
    for (const p of prefixes) {
      set(p + 'EquipWeaponId', plan.weaponId); set(p + 'EquipArmorId', plan.armorId); set(p + 'equipVisionId', plan.visionId);
      if (plan.accessoryIds.length !== saved.equipment.accessoryIds.length) throw new Error(`${name('characters', id)}'s plan has the wrong number of accessories.`);
      plan.accessoryIds.forEach((a, i) => set(`${p}EquipAccessoryIdList[${i}]`, a));
      const savedSkills=saved.equippedSkillIds,slots=savedSkills.length;
      if(Array.isArray(plan.equippedSkillIds)){
        const wanted=plan.equippedSkillIds;
        if(wanted.slice(slots).some(skill=>skill>0))throw new Error(`${name('characters', id)}'s planned abilities exceed its slots.`);
        for(let i=0;i<slots;i++)set(`${p}equipSkillList[${i}]`,wanted[i] ?? -1);
        continue;
      }
      if(!savedSkills.some(skill=>skill>0) || (saved.equipment.weaponId===plan.weaponId && saved.equipment.armorId===plan.armorId &&
        saved.equipment.visionId===plan.visionId && saved.equipment.accessoryIds.every((item,i)=>item===plan.accessoryIds[i])))continue;
      // A gear-only plan has no instruction to change abilities. Keep their exact saved slots,
      // including unknown mod IDs, unless this change demonstrably takes away AP or a learned skill.
      if(savedSkills.some(skill=>skill>0 && !index.skills.has(skill) && !index.passives.has(skill) && !index.masterSkills.has(skill))){
        const why=validatePlannedAbilities(stats,catalog,snap,saved.id,plan,index);
        if(why)throw new Error(`${name('characters',id)}: ${why}`);
        continue;
      }
      // Ignore circular self-grants from saved.equippedSkillIds so lost Resonance/Sync unlocks are detected.
      const cleanSnap={...snap,characters:snap.characters.map(c=>c.id===saved.id?{...c,equippedSkillIds:[]}:c)};
      const old=learnedForBuild(stats,catalog,cleanSnap,saved.id,saved.equipment);
      const next=learnedForBuild(stats,catalog,cleanSnap,saved.id,plan);
      const learned=l=>new Set([...(l.learnedActiveIds || []),...(l.learnedPassiveIds || []),...(l.masterSkillIds || [])]);
      const before=learned(old),after=learned(next),lessAp=next.skillBudget<old.skillBudget;
      if(!lessAp && !savedSkills.some(skill=>before.has(skill) && !after.has(skill)))continue;
      let spent=0;
      for(let i=0;i<slots;i++){
        const skill=savedSkills[i];
        if(!(skill>0))continue;
        const ability=index.skills.get(skill) || index.passives.get(skill) || index.masterSkills.get(skill);
        const cost=Number(ability?.equipCost)||0;
        if(before.has(skill) && !after.has(skill) || lessAp && spent+cost>next.skillBudget){
          set(`${p}equipSkillList[${i}]`,-1);
          removed.push(`${name('characters',id)}: ${ability?.name || 'Ability #'+skill}`);
        }else spent+=cost;
      }
    }
  }
  // Inventory quantities are total copies, including those still worn. Transfer-only changes cancel out.
  for (const [id, delta] of wornDelta) if (delta < 0) data = S.appendInventoryItem(data, id, total.get(id));
  return { bytes: await S.encodeSave(save, data), removed };
}
