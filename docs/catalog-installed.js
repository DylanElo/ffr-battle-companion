/** Merge a private Studio export into a freshly loaded public catalog. All Vision IDs are game/save slots. */
const format = 'ffr-companion-installed/1';
const rowTables = ['visions', 'skills', 'passives', 'effects', 'masterSkills', 'equipment'];
const mapTables = ['statGrowth', 'masterSkillGrants'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const text = value => typeof value === 'string';
const grantTables = new Map([['ActiveSkill','skills'], ['PassiveSkill','passives'], ['MasterSkill','masterSkills']]);
const ids = value => Array.isArray(value) && value.every(positive);

function check(ok, detail) {
  if (!ok) throw new Error('Invalid installed catalog. ' + detail);
}
function records(value, label) {
  check(Array.isArray(value), label + ' must be a list.');
  const index = new Map();
  for (const record of value) {
    check(isObject(record) && positive(record.id) && !index.has(record.id), label + ' has an invalid or duplicate ID.');
    index.set(record.id, record);
  }
  return index;
}
function safeData(value, depth = 0) {
  check(depth <= 32, 'Catalog data is nested too deeply.');
  if (Array.isArray(value)) return value.map(item => safeData(item, depth + 1));
  if (!isObject(value)) {
    check(value === null || typeof value === 'boolean' || text(value) || finite(value), 'Invalid value.');
    return value;
  }
  const clean = {};
  for (const [key, item] of Object.entries(value)) {
    check(!['__proto__', 'prototype', 'constructor'].includes(key), 'Invalid field name.');
    clean[key] = safeData(item, depth + 1);
  }
  return clean;
}
function numericMap(value, label) {
  check(isObject(value), label + ' must be an ID index.');
  for (const key of Object.keys(value)) {
    check(positive(Number(key)) && String(Number(key)) === key, label + ' has a nonnumeric ID.');
  }
}
function validateGrants(bundle, indexes) {
  check(isObject(bundle) && ids(bundle.activeIds) && ids(bundle.passiveIds) &&
    bundle.activeIds.every(id => indexes.skills.has(id)) && bundle.passiveIds.every(id => indexes.passives.has(id)) &&
    text(bundle.source) && Array.isArray(bundle.warnings) && bundle.warnings.every(text), 'Invalid Spirit grants.');
}
function validateVision(row, catalog, indexes) {
  check(text(row.name) && text(row.description) && Array.isArray(row.roles) && row.roles.every(text) &&
    finite(row.nativeLevel) && positive(row.levelParamId) && catalog.statGrowth[row.levelParamId] &&
    isObject(row.stats) && Object.values(row.stats).every(finite) && isObject(row.resistances) && Object.values(row.resistances).every(text) &&
    (row.finishBlow === undefined || row.finishBlow === -1 || (positive(row.finishBlow) && indexes.skills.has(row.finishBlow))) &&
    text(row.attackType) && ['skillIds','baseSkillIds','passiveIds','innatePassiveIds'].every(k => ids(row[k])),
    'Incomplete Vision ' + row.id + '.');
  for (const key of ['skillIds', 'baseSkillIds']) check(row[key].every(id => indexes.skills.has(id)), 'Missing Vision skill on ' + row.id + '.');
  for (const key of ['passiveIds', 'innatePassiveIds']) check(row[key].every(id => indexes.passives.has(id)), 'Missing Vision passive on ' + row.id + '.');
  for (const key of ['awakening','synchro']) {
    check(Array.isArray(row[key]) && row[key].length > 0, 'Missing ' + key + ' progression.');
    let previous = -1;
    for (const stage of row[key]) {
      check(isObject(stage) && Number.isSafeInteger(stage.level) && stage.level > previous &&
        Number.isSafeInteger(stage.requiredPoints) && stage.requiredPoints >= 0 && Array.isArray(stage.grants), 'Invalid mastery stage.');
      previous = stage.level;
      for (const grant of stage.grants) {
        check(isObject(grant) && text(grant.type) && Number.isSafeInteger(grant.id) && finite(grant.value), 'Invalid mastery grant.');
        const target = grantTables.get(grant.type);
        if (target) check(indexes[target].has(grant.id), 'Missing mastery definition ' + grant.id + '.');
      }
    }
  }
}
function validateRows(tables, catalog, indexes) {
  for (const [id, group] of Object.entries(tables.statGrowth)) {
    check(isObject(group) && group.id === +id && text(group.table) && group.experienceMode === 'per-level-cost' &&
      Array.isArray(group.rows) && group.rows.length && group.rows.every((r, i) => isObject(r) && r.level === i + 1 &&
        finite(r.requiredExperience) && r.requiredExperience >= 0 && isObject(r.adds) && Object.values(r.adds).every(finite) && ids(r.skillIds) &&
        r.skillIds.every(skillId => indexes.skills.has(skillId) || indexes.passives.has(skillId) || indexes.masterSkills.has(skillId))), 'Invalid level table ' + id + '.');
  }
  for (const row of tables.visions) validateVision(row, catalog, indexes);
  for (const row of [...tables.skills, ...tables.passives]) {
    check(text(row.name) && text(row.desc) && finite(row.equipCost) && row.equipCost >= 0 && ids(row.effects) &&
      Array.isArray(row.effectBundles) && row.effectBundles.every(b => isObject(b) &&
        (b.effectId === -1 || positive(b.effectId) && indexes.effects.has(b.effectId))) &&
      row.effects.every(id => indexes.effects.has(id)), 'Invalid skill/effect references on ' + row.id + '.');
  }
  for (const row of tables.skills) {
    check(['cost','hits','mag','breakDmg','accuracy'].every(k => finite(row[k])) && row.cost >= 0 && row.hits >= 0 &&
      Array.isArray(row.ratios) && row.ratios.every(finite) && ids(row.commandIds) &&
      ['attr','effectType','dmgType','calcType','element','target','relation','parameterType','parameterVariationType'].every(k => text(row[k])),
      'Incomplete skill ' + row.id + '.');
  }
  for (const row of tables.effects) check(text(row.type) && Array.isArray(row.params) && row.params.every(finite) &&
    isObject(row.condition) && finite(row.prob) && finite(row.activationProbability), 'Invalid effect ' + row.id + '.');
  for (const row of tables.masterSkills) {
    check(text(row.name) && finite(row.equipCost) && row.equipCost >= 0 && positive(row.visionId), 'Invalid Spirit.');
    validateGrants(row.grants, indexes);
    check(Object.hasOwn(tables.masterSkillGrants, row.id), 'Missing Spirit index entry.');
  }
  for (const [id, bundle] of Object.entries(tables.masterSkillGrants)) {
    check(indexes.masterSkills.has(+id), 'Unknown Spirit ID.');
    validateGrants(bundle, indexes);
    const row = indexes.masterSkills.get(+id).grants;
    check(['activeIds','passiveIds'].every(k => JSON.stringify(row[k]) === JSON.stringify(bundle[k])), 'Conflicting Spirit grants.');
  }
  for (const row of tables.equipment) check(text(row.name) && text(row.type) && text(row.detailType) &&
    isObject(row.stats) && Object.values(row.stats).every(finite) && ids(row.passiveIds) &&
    row.passiveIds.every(id => indexes.passives.has(id)), 'Invalid equipment ' + row.id + '.');
}

export function mergeInstalledCatalog(base, rawOverlay) {
  check(rawOverlay?.format === format, 'Expected a Companion installed catalog export.');
  const overlay = safeData(rawOverlay);
  check(text(overlay.packRevision) && overlay.packRevision.length && /^[a-f0-9]{64}$/.test(overlay.installedTablesSha256),
    'Missing Studio installation fingerprint.');
  const baseline = new Map((base.provenance || []).map(record => [record.table,record.sha256]));
  const needed = ['Skill/DT_SkillData','Skill/DT_PassiveSkillData','Skill/DT_SkillEffectData','Item/DT_EquipmentItemData'];
  check(isObject(overlay.baselineTables) && needed.every(name => text(overlay.baselineTables[name]) &&
    baseline.get(name) === overlay.baselineTables[name]), 'This export requires different stock game tables.');
  check(isObject(overlay.tables) && isObject(overlay.skillGeneral) && Array.isArray(overlay.warnings) && overlay.warnings.every(text),
    'Missing definitions or verification information.');
  const tables = overlay.tables;
  check(Object.keys(tables).every(k => rowTables.includes(k) || mapTables.includes(k)), 'Unrecognized table.');
  check(ids(overlay.installedVisionIds) && new Set(overlay.installedVisionIds).size === overlay.installedVisionIds.length,
    'Invalid installed Vision roster.');
  numericMap(overlay.installedSlots, 'Installed slots');
  const slots = new Set(Object.values(overlay.installedSlots));
  check(slots.size === Object.keys(overlay.installedSlots).length && [...slots].every(positive), 'Invalid game slot mapping.');
  const catalog = {...base}, indexes = {};
  for (const key of rowTables) {
    const index = records(base[key], 'Base ' + key);
    const replacements = records(tables[key], key);
    for (const [id, row] of replacements) {
      const stock = index.get(id);
      const merged = {...row};
      // An older export may carry the game's untranslated wording alongside edited stats.
      for (const [field, original] of Object.entries(stock?.nativeText || {})) {
        if (row[field] === original) merged[field] = stock[field];
      }
      if (key === 'visions' && slots.has(id)) merged.portraitAvailable = false;
      index.set(id, merged);
    }
    indexes[key] = index;
    catalog[key] = [...index.values()];
  }
  const roster = new Set(overlay.installedVisionIds);
  check(roster.size === indexes.visions.size && [...indexes.visions.keys()].every(id => roster.has(id)), 'Installed Vision roster does not match the definitions.');
  const supplied = new Set(tables.visions.map(v => v.id));
  check([...slots].every(id => supplied.has(id)), 'A local slot is missing its Vision definition.');
  for (const key of mapTables) {
    numericMap(tables[key], key);
    catalog[key] = {...base[key], ...tables[key]};
  }
  validateRows(tables, catalog, indexes);
  const general = base.skillRules?.general;
  if (Object.keys(overlay.skillGeneral).length) {
    check(isObject(general) && Object.keys(overlay.skillGeneral).every(key => Object.hasOwn(general, key) &&
      Array.isArray(general[key]) === Array.isArray(overlay.skillGeneral[key]) && typeof general[key] === typeof overlay.skillGeneral[key]),
      'Unrecognized battle rule or missing base skill rules.');
    catalog.skillRules = {...base.skillRules, general:{...general, ...overlay.skillGeneral}};
  }
  return catalog;
}
