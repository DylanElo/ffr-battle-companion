// Unified catalog finder for equipment, abilities, passives, and Spirits, with scannable effect cards.
import { description, h } from './build-details.js?v=20';

const ELEMENTS = ['Fire', 'Ice', 'Wind', 'Earth', 'Thunder', 'Water', 'Light', 'Dark'];
const ELEMENT_BY_INDEX = ['None', ...ELEMENTS];
const RESISTANCE_BY_INDEX = ['None', 'Weakness', 'Halved', 'Nullify', 'Absorb', 'Reflect'];
const calculationLabels = {
  Physic: 'Physical', Magic: 'Magic', Fixed: 'Fixed', ThrowMoney: 'Gil spent', GoodLuck: 'Good Luck',
  TargetMaxHPRatio: 'Percentage of target’s max HP', TargetCurHPRatio: 'Percentage of target’s current HP',
  MPAbsorb: 'MP drain', EscapeNum: 'Successful escapes', SameLevel: 'Matching levels',
  InvokerCurrentHP: 'User’s current HP', Level3Flare: 'Level 3 Flare', DefeatUnitNum: 'Enemies defeated',
  ForceHP: 'Set HP', LowerHP: 'Missing HP',
};
const STATUS_BY_INDEX = [
  'None', 'Poison', 'Blind', 'Sleep', 'Silence', 'Paralysis', 'Confusion', 'Petrify',
  'Charm', 'Stop', 'Berserk', 'Doom', 'Slow', 'Instant Death', 'Gravity',
  'ATK down', 'DEF down', 'MAG down', 'SPR down',
];

const ENEMY_DEBUFF_STATUS = {
  AttackDown: 'down:ATK',
  IntelligenceDown: 'down:MAG',
  DeffenceDown: 'down:DEF',
  MindDown: 'down:SPR',
  Slow: 'down:SPD',
};
const ENEMY_AILMENT_STATUS = {
  Poison: 'status:Poison',
  Blind: 'status:Blind',
  Sleep: 'status:Sleep',
  Silence: 'status:Silence',
  Paralyzation: 'status:Paralysis',
  Confusion: 'status:Confusion',
  Charme: 'status:Charm',
  Stoned: 'status:Petrify',
  Berserk: 'status:Berserk',
  Doom: 'status:Doom',
  Stop: 'status:Stop',
};
const BUFF_STATUS = {
  AttackUp: 'up:ATK',
  IntelligenceUp: 'up:MAG',
  DeffenceUp: 'up:DEF',
  MindUp: 'up:SPR',
  Haste: 'up:SPD',
  Regene: 'regen',
  Reraise: 'reraise',
  Reflect: 'reflect',
  Cover: 'cover',
  CoverAll: 'cover',
  RoyalGuard: 'cover',
  Taunt: 'taunt',
  BadstatusGuard: 'status-resist',
};

const STAT_GROUPS = [
  ['PhysicalAttack', 'ATK', ['PhysicalAttack', 'Attack']],
  ['MagicalAttack', 'MAG', ['MagicalAttack', 'Intelligence']],
  ['PhysicalDefense', 'DEF', ['PhysicalDefense', 'Defence']],
  ['MagicalDefense', 'MDEF', ['MagicalDefense', 'Mind']],
  ['HitPoint', 'HP', ['HitPoint', 'MaxHitPoint']],
  ['MagicPoint', 'MP', ['MagicPoint', 'MaxMagicPoint']],
  ['Agility', 'SPD', ['Agility']],
  ['Divine', 'Divine', ['Divine', 'Mind']],
];

export const FINDER_TAG_LABELS = {
  'any-debuff': 'Inflicts debuff / ailment',
  'debuff-synergy': 'Debuff dmg / duration payoff',
  'extend-debuff': 'Extend debuffs',
  'down:ATK': 'ATK down',
  'down:MAG': 'MAG down',
  'down:DEF': 'DEF down',
  'down:SPR': 'SPR down',
  'down:SPD': 'Slow',
  'status:Poison': 'Poison',
  'status:Blind': 'Blind',
  'status:Sleep': 'Sleep',
  'status:Silence': 'Silence',
  'status:Paralysis': 'Paralysis',
  'status:Confusion': 'Confusion',
  'status:Charm': 'Charm',
  'status:Petrify': 'Petrify',
  'status:Berserk': 'Berserk',
  'status:Doom': 'Doom',
  'status:Stop': 'Stop',
  'instant-death': 'Instant Death',
  'up:ATK': 'ATK up',
  'up:MAG': 'MAG up',
  'up:DEF': 'DEF up / Protect',
  'up:SPR': 'SPR up / Shell',
  'up:SPD': 'Haste',
  'all-stats-up': 'All stats up',
  'extend-buff': 'Extend buffs',
  heal: 'Heal',
  regen: 'Regen',
  revive: 'Revive',
  cure: 'Cure status',
  dispel: 'Dispel',
  cover: 'Cover',
  taunt: 'Provoke',
  reflect: 'Reflect',
  reraise: 'Reraise',
  reprieve: 'Grit (survive KO)',
  'dmg-up': 'Damage boost',
  'stagger-up': 'Stagger up',
  'crit-up': 'Crit up',
  'cap-break': 'Break dmg cap',
  imbue: 'Element imbue',
  'mp-economy': 'MP cost / restore',
  'lb-gauge': 'LB gauge',
  counter: 'Counter',
  evasion: 'Evasion',
  steal: 'Steal',
  'elem-resist': 'Element resist / absorb',
  'status-resist': 'Status immunity',
  'self-debuff': 'Self-debuff drawback',
};

export const FINDER_PRESETS = [
  { id: 'debuffs', label: 'Debuffs & ailments', desc: 'Inflict debuffs/ailments + debuff-scaling payoffs', tags: ['any-debuff', 'debuff-synergy'], matchMode: 'any' },
  { id: 'debuff-payoff', label: 'Debuff payoffs', desc: 'Bonus damage, stagger, or +duration on debuffed targets', tags: ['debuff-synergy'], matchMode: 'all' },
  { id: 'stagger', label: 'Break & stagger', desc: 'Boost stagger damage or inflict breaks on stagger', tags: ['stagger-up'], matchMode: 'all' },
  { id: 'resist', label: 'Elemental resist', desc: 'Halve, nullify, or absorb elemental damage', tags: ['elem-resist'], matchMode: 'all' },
  { id: 'immunity', label: 'Status immunity', desc: 'Nullify Poison, Sleep, Paralysis, Instant Death, etc.', tags: ['status-resist'], matchMode: 'all' },
  { id: 'support', label: 'Healing & defense', desc: 'Heals, Protect/Shell, Revive, Cure, Grit', tags: ['heal', 'regen', 'revive', 'cure', 'up:DEF', 'up:SPR', 'reprieve'], matchMode: 'any' },
  { id: 'economy', label: 'MP & LB economy', desc: 'MP cost reduction, MP restore, LB gauge gain', tags: ['mp-economy', 'lb-gauge'], matchMode: 'any' },
  { id: 'offense', label: 'Damage & crit', desc: 'Damage boosts, crit rate/damage, 99,999 cap break', tags: ['dmg-up', 'crit-up', 'cap-break'], matchMode: 'any' },
];

export const FINDER_FILTER_GROUPS = [
  ['Enemy debuffs & ailments', 'tags', [
    ['any-debuff', 'Any debuff / ailment'],
    ['debuff-synergy', 'Debuff payoff'],
    ['extend-debuff', 'Extend debuffs'],
    ['down:ATK', 'ATK down'],
    ['down:MAG', 'MAG down'],
    ['down:DEF', 'DEF down'],
    ['down:SPR', 'SPR down'],
    ['down:SPD', 'Slow'],
    ['status:Poison', 'Poison'],
    ['status:Blind', 'Blind'],
    ['status:Sleep', 'Sleep'],
    ['status:Silence', 'Silence'],
    ['status:Paralysis', 'Paralysis'],
    ['status:Confusion', 'Confusion'],
    ['status:Charm', 'Charm'],
    ['status:Petrify', 'Petrify'],
    ['status:Berserk', 'Berserk'],
    ['instant-death', 'Instant Death'],
  ]],
  ['Buffs & support', 'tags', [
    ['up:ATK', 'ATK up'],
    ['up:MAG', 'MAG up'],
    ['up:DEF', 'DEF up'],
    ['up:SPR', 'SPR up'],
    ['up:SPD', 'Haste'],
    ['all-stats-up', 'All stats up'],
    ['extend-buff', 'Extend buffs'],
    ['heal', 'Heal'],
    ['regen', 'Regen'],
    ['revive', 'Revive'],
    ['cure', 'Cure status'],
    ['dispel', 'Dispel'],
    ['cover', 'Cover'],
    ['taunt', 'Provoke'],
    ['reflect', 'Reflect'],
    ['reraise', 'Reraise'],
    ['reprieve', 'Grit'],
  ]],
  ['Offense & combat', 'tags', [
    ['dmg-up', 'Damage boost'],
    ['stagger-up', 'Stagger up'],
    ['crit-up', 'Crit up'],
    ['cap-break', 'Break dmg cap'],
    ['imbue', 'Element imbue'],
    ['mp-economy', 'MP cost / restore'],
    ['lb-gauge', 'LB gauge'],
    ['counter', 'Counter'],
    ['evasion', 'Evasion'],
    ['steal', 'Steal'],
  ]],
  ['Resistances, element & stat', 'mixed', [
    ['tags', 'elem-resist', 'Element resist'],
    ['tags', 'status-resist', 'Status immunity'],
    ...ELEMENTS.map(e => ['elements', e, e]),
    ...STAT_GROUPS.map(([key, label]) => ['stats', key, `Stat: ${label}`]),
  ]],
];

export function defaultFinderState() {
  return {
    q: '',
    category: 'all', // all | Weapon | Armor | Accessory | ability | passive | equipment
    characterId: 0, // 0 = anyone (whole team)
    ownedOnly: false,
    matchMode: 'all', // all | any
    sort: 'relevance', // relevance | name | stat
    preset: '',
    tags: [],
    elements: [],
    stats: [],
    limit: 0, // results shown; 0 = one page
  };
}

const clean = x => String(x ?? '').split('::').pop();
const pretty = s => clean(s).replace('Sowrd', 'Sword').replace(/([a-z])([A-Z])/g, '$1 $2');
const statLabels = {
  PhysicalAttack: 'ATK', MagicalAttack: 'MAG', PhysicalDefense: 'DEF', MagicalDefense: 'MDEF',
  HitPoint: 'HP', MagicPoint: 'MP', MaxHitPoint: 'HP', MaxMagicPoint: 'MP',
  Attack: 'ATK', Defence: 'DEF', Intelligence: 'MAG', Mind: 'MDEF', Agility: 'SPD', Divine: 'Divine',
};

function timingLabel(bundle, passive) {
  if (!passive) return '';
  const t = clean(bundle?.passiveSkillAddTiming || '');
  return {
    SpawnUnit: 'Always on',
    BeginBattle: 'Start of battle',
    DealNormalAtk: 'On attack / skill',
    ReceivePhysicDmg: 'When hit (physical)',
    ReceiveMagicDmg: 'When hit (magic)',
    BreakEnemy: 'On stagger',
    DefeatEnemy: 'On KO',
    ActionBegin: 'Turn start',
  }[t] || (t && t !== 'None' ? pretty(t) : '');
}

function isSelfPassiveDebuff(bundle, passive) {
  if (!passive) return false;
  const timing = clean(bundle?.passiveSkillAddTiming || '');
  const target = clean(bundle?.TargetType || '');
  const rel = clean(bundle?.targetRelation || '');
  return timing === 'SpawnUnit' && target === 'Self' && rel === 'Friendlies';
}

function classifyEffect(effect, bundle, owner, passive, indexes, out, seen, depth = 0) {
  if (!effect || depth > 2) return;
  const type = clean(effect.type);
  const status = clean(effect.status);
  const p = effect.params || [];
  const prob = Number(effect.prob);
  const dur = Number(effect.duration);
  const timing = timingLabel(bundle, passive);
  const targetType = clean(bundle?.TargetType || '');
  const ownerRel = clean(owner?.relation || '');
  const bundleRel = clean(bundle?.targetRelation || '');
  const addTag = (tag, detail = '') => {
    const key = `${tag}|${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.tags.add(tag);
    out.notes.push({
      tag,
      label: FINDER_TAG_LABELS[tag] || tag,
      detail,
      timing,
      chance: Number.isFinite(prob) && prob > 0 && prob < 100 ? prob : null,
      duration: Number.isFinite(dur) && dur > 0 ? dur : null,
    });
  };

  if (type === 'AddEffect' && Number(p[1]) > 0) {
    const child = indexes.effects.get(Number(p[1]));
    if (child) {
      const subTiming = p[0] === 0 ? { ...bundle, passiveSkillAddTiming: 'BreakEnemy', targetRelation: 'Enemies', TargetType: 'SkillTarget' } : bundle;
      classifyEffect(child, subTiming, owner, passive, indexes, out, seen, depth + 1);
    }
    return;
  }
  if (type === 'Pinch' && Number(p[0]) > 0) {
    const child = indexes.effects.get(Number(p[0]));
    if (child) classifyEffect(child, { ...bundle, passiveSkillAddTiming: 'At <50% HP' }, owner, passive, indexes, out, seen, depth + 1);
    return;
  }
  if (type === 'AddRandEffect' || type === 'AddRandStatusCondition') {
    const start = type === 'AddRandEffect' ? 1 : 0;
    const childIds = p.slice(start).filter(n => Number(n) > 0);
    let addedEnemyDebuff = false;
    for (const cid of childIds) {
      const child = indexes.effects.get(Number(cid));
      if (!child) continue;
      const before = out.tags.size;
      const subBundle = { ...bundle, passiveSkillAddTiming: passive ? (p[0] === 6 ? 'When hit (physical)' : 'Random proc') : '', targetRelation: 'Enemies', TargetType: 'Random' };
      classifyEffect(child, subBundle, owner, passive, indexes, out, seen, depth + 1);
      if (out.tags.size > before) addedEnemyDebuff = true;
    }
    if (addedEnemyDebuff) out.tags.add('any-debuff');
    return;
  }

  if (ENEMY_DEBUFF_STATUS[status] || ENEMY_AILMENT_STATUS[status]) {
    const tag = ENEMY_DEBUFF_STATUS[status] || ENEMY_AILMENT_STATUS[status];
    if (isSelfPassiveDebuff(bundle, passive)) {
      addTag('self-debuff', `${FINDER_TAG_LABELS[tag]} on self`);
    } else {
      addTag(tag, timing === 'Start of battle' ? 'Enemy opener' : timing === 'On attack / skill' ? 'On hit' : '');
      out.tags.add('any-debuff');
    }
  } else if (BUFF_STATUS[status]) {
    addTag(BUFF_STATUS[status]);
  }

  if (type === 'InstantDeath' || type === 'AddInstatnceDeath') {
    addTag('instant-death');
    out.tags.add('any-debuff');
  } else if (type === 'DmgMulStatusConditionNum') {
    const step = Number(p[0]), cap = Number(p[1]);
    addTag('debuff-synergy', Number.isFinite(step) && Number.isFinite(cap) ? `+${step}% dmg per enemy debuff/ailment (up to +${cap}%)` : 'Scales with enemy debuffs');
    out.tags.add('dmg-up');
  } else if (type === 'ExtendEffectTurn') {
    const turns = Number(p[0]) || 1;
    if (Number(p[1]) === 1) {
      addTag('extend-debuff', `+${turns} turn${turns === 1 ? '' : 's'} to inflicted debuffs & ailments`);
      out.tags.add('debuff-synergy');
    } else if ([2, 3].includes(Number(p[1]))) {
      addTag('extend-buff', `+${turns} turn${turns === 1 ? '' : 's'} to buffs`);
    }
  } else if (type === 'DamageMultiplier') {
    const val = Number(p[0]);
    if (Number(p[6]) > 0) {
      addTag('debuff-synergy', val > 0 ? `+${val}% dmg vs debuffed / afflicted enemies` : 'Bonus dmg vs debuffed enemies');
      out.tags.add('dmg-up');
    } else if (val > 0) {
      addTag('dmg-up', `+${val}% damage`);
    }
  } else if (type === 'BreakDamageVariation') {
    const val = Number(p[0]);
    if (Number(p[2]) > 0) {
      addTag('debuff-synergy', val > 0 ? `+${val}% stagger vs debuffed / afflicted enemies` : 'Bonus stagger vs debuffed enemies');
      out.tags.add('stagger-up');
    } else if (val > 0) {
      addTag('stagger-up', `+${val}% stagger`);
    }
  } else if (type === 'DmgMulElement') {
    const val = Number(p[0]), elem = ELEMENT_BY_INDEX[Number(p[1])];
    if (elem && val > 0) {
      if (elem !== 'None') out.elements.add(elem);
      const stagger = clean(effect.applyTiming) === 'BreakDmgCalculation';
      addTag(stagger ? 'stagger-up' : 'dmg-up', `${elem === 'None' ? 'Non-elemental' : elem} ${stagger ? 'stagger' : 'damage'} +${val}%`);
    }
  } else if (type === 'DmgMulBuffNum' || type === 'DmgMulTargetlNum') {
    if (Number(p[0]) > 0) addTag('dmg-up', `+${p[0]}% damage per ${type === 'DmgMulBuffNum' ? 'active buff' : 'target of a group attack'}`);
  } else if (type.startsWith('DmgMul') || ['BreakDmgMulStealNum','HoningSense'].includes(type)) {
    const timing = clean(effect.applyTiming);
    if (Number(p[0]) > 0 && ['DamageCalculation','DamageCalculationOnBreak','BreakDmgCalculation'].includes(timing))
      addTag(timing === 'BreakDmgCalculation' ? 'stagger-up' : 'dmg-up');
    if (type === 'DmgMulSkillNumUp' && Number(p[0]) > 100) addTag('dmg-up');
  } else if (['AddSkillBaseMag','AddSkillBaseMagGoodLuck','MulBaseSkillByLevel','MulBaseSkillByNlAtk'].includes(type) && Number(p[0]) > 0 ||
    type === 'MulBaseSkillBySkill' && Number(p[0]) > 100 || type === 'ResistMagVariation' && Number(p[1]) > 100) {
    addTag('dmg-up');
  } else if (['AddBaseBreakDmg','BreakDmgByProtect','Crusher'].includes(type) && Number(p[0]) > 0) {
    addTag('stagger-up');
  } else if (type === 'AddElementWhenNoneElement' || type === 'AddElement') {
    const elem = ELEMENT_BY_INDEX[Number(p[0])];
    if (elem && elem !== 'None') {
      out.elements.add(elem);
      addTag('imbue', `Imbue ${elem}`);
    }
  } else if (type === 'AddElementResistance') {
    const elem = ELEMENT_BY_INDEX[Number(p[0])], res = RESISTANCE_BY_INDEX[Number(p[1])];
    if (elem && elem !== 'None') {
      out.elements.add(elem);
      addTag('elem-resist', `${res || 'Resist'} ${elem}`);
    }
  } else if (type === 'AddStatusConditionRegist') {
    const stName = STATUS_BY_INDEX[Number(p[0])];
    const amt = Number(p[1]);
    addTag('status-resist', stName ? `${amt >= 100 ? 'Nullify' : `+${amt}% resist`} ${stName}` : 'Status resistance');
  } else if (type === 'DebuffResistance') {
    addTag('status-resist', 'Nullifies status ailments');
  } else if (type === 'CriticalRateVariation' || type === 'CritMul') {
    const val = Number(p[0]);
    if (val > 0) addTag('crit-up', type === 'CritMul' ? `Crit damage +${val}%` : `Crit rate +${val}%`);
    if (type === 'CritMul' && val > 0) out.tags.add('dmg-up');
  } else if (type === 'DamageLimitBreak') {
    addTag('cap-break', 'Damage cap 99,999');
  } else if (type === 'CostVariation') {
    const val = Number(p[1]);
    addTag('mp-economy', val > 0 ? `MP cost ${val}%` : 'MP cost modifier');
  } else if (type === 'ParameterVariation' && Number(p[1]) === 2 && [0, 2].includes(Number(p[2]))) {
    addTag('mp-economy', Number(p[2]) === 2 ? `Restore ${p[0]}% MP` : `Restore ${p[0]} MP`);
  } else if (type === 'AllParamUp') {
    const pct = Number(p[0]) - 100;
    addTag('all-stats-up', pct > 0 ? `All stats +${pct}%` : 'All stats up');
  } else if (type === 'Reprieve') {
    addTag('reprieve', 'Survive lethal hit');
  } else if (type === 'Avoidance') {
    const kind = Number(p[1]) === 2 ? 'Magic' : 'Physical';
    addTag('evasion', `${kind} evasion +${p[0]}%`);
  } else if (type === 'Counter') {
    addTag('counter');
  } else if (type === 'Steal' || type === 'StealStatus') {
    addTag('steal');
  } else if (type === 'Revival') {
    addTag('revive');
  } else if (type === 'HateTarget') {
    addTag('taunt');
  } else if (type === 'CureStatusCondition') {
    const targetsEnemy = !passive && ((targetType === 'SkillTarget' && ownerRel === 'Enemies') || bundleRel === 'Enemies');
    addTag(targetsEnemy ? 'dispel' : 'cure');
  } else if (type === 'Deffence' && !BUFF_STATUS[status]) {
    const dmgKind = Number(p[0]) === 2 ? 'up:SPR' : 'up:DEF';
    addTag(dmgKind, Number(p[1]) > 0 ? `-${p[1]}% damage taken` : '');
  } else if (['IncreaseLB', 'LBChargeVariation', 'AddLB'].includes(type) || (type === 'ParameterVariation' && Number(p[1]) === 4)) {
    addTag('lb-gauge');
  }
}

export function extractItemEffects(owner, kind, indexes) {
  const out = { tags: new Set(), elements: new Set(), notes: [] };
  const seen = new Set();
  const passive = kind !== 'ability';
  if (kind === 'ability') {
    const elem = clean(owner.element);
    if (ELEMENTS.includes(elem)) out.elements.add(elem);
    if (Number(owner.mag) > 0 && clean(owner.parameterType) === 'HitPoint' && owner.relation === 'Friendlies' &&
        ['Increase', 'RatioIncrease'].includes(clean(owner.parameterVariationType))) {
      out.tags.add('heal');
      out.notes.push({ tag: 'heal', label: 'Heal', detail: clean(owner.target) === 'Single' ? 'One ally' : 'Allies', timing: '', chance: null, duration: null });
    }
    if (Number(owner.breakDmg) > 0 && owner.relation === 'Enemies') out.tags.add('stagger-up');
  }
  const inspectOwner = (entry, isPassive) => {
    for (const bundle of entry?.effectBundles || []) {
      const effect = indexes.effects.get(Number(bundle.effectId));
      if (effect) classifyEffect(effect, bundle, entry, isPassive, indexes, out, seen, 0);
    }
  };
  if (kind === 'equipment') {
    for (const pid of owner.passiveIds || []) inspectOwner(indexes.passives.get(Number(pid)), true);
  } else if (kind === 'spirit') {
    for (const aid of owner.grants?.activeIds || []) inspectOwner(indexes.skills.get(Number(aid)), false);
    for (const pid of owner.grants?.passiveIds || []) inspectOwner(indexes.passives.get(Number(pid)), true);
  } else {
    inspectOwner(owner, passive);
  }
  return out;
}

const indexCache = new WeakMap();

export function commandCosts(skill, rules) {
  const attr = clean(skill.attr);
  const native = Object.values(rules?.attributeDetail || {}).find(row => clean(row.skillAttrType) === attr);
  const general = rules?.general;
  const primary = general?.costOverrideData?.find(row => Number(row.SkillId) === skill.id)
    || {costType:native?.costType || ({LimitBurst:'LB',ThrowMoney:'ThrowMoney',Item:'Item',Throw:'ThrowItem'})[attr] || 'MP', Cost:skill.cost};
  const payments = [primary,...(general?.additionalCostData || []).filter(row => Number(row.SkillId) === skill.id)];
  return payments.filter(row => Number(row.Cost) > 0).map(row => {
    const type = clean(row.costType), amount = Number(row.Cost);
    if (type === 'HPRatio') return amount + '% of max HP';
    const unit = {GoodLuck:'luck',ThrowMoney:'gil',Item:amount === 1 ? 'item' : 'items',ThrowItem:amount === 1 ? 'item' : 'items'}[type] || type;
    return amount + ' ' + unit;
  });
}

export function buildFinderIndex(catalog, core = globalThis.Companion) {
  if (indexCache.has(catalog)) return indexCache.get(catalog);
  const indexes = Object.fromEntries(
    ['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills', 'effects']
      .map(k => [k, new Map((catalog[k] || []).map(row => [Number(row.id), row]))]),
  );

  const skillSources = new Map();
  const passiveSources = new Map();
  const spiritSources = new Map();
  const pushSource = (map, id, src) => {
    const n = Number(id);
    if (!(n > 0)) return;
    if (!map.has(n)) map.set(n, []);
    map.get(n).push(src);
  };

  for (const ch of catalog.characters || []) {
    for (const pid of ch.passiveIds || []) pushSource(passiveSources, pid, { kind: 'character', id: ch.id, label: `${ch.name} (innate)` });
    const rows = catalog.statGrowth?.[String(ch.levelParamId)]?.rows || [];
    for (const row of rows) {
      for (const sid of row.skillIds || []) {
        if (indexes.skills.has(Number(sid))) pushSource(skillSources, sid, { kind: 'character', id: ch.id, level: row.level, label: `${ch.name} · Lv ${row.level}` });
        if (indexes.passives.has(Number(sid))) pushSource(passiveSources, sid, { kind: 'character', id: ch.id, level: row.level, label: `${ch.name} · Lv ${row.level}` });
      }
    }
  }
  for (const v of catalog.visions || []) {
    if (Number(v.finishBlow) > 0) pushSource(skillSources, v.finishBlow, { kind: 'vision', id: v.id, unlock: 'Finisher', label: `${v.name} · Finisher` });
    const granted = new Set();
    for (const [track, stages] of [['Awakening', v.awakening || []], ['Sync', v.synchro || []]]) {
      for (const st of stages) {
        const pts = Number(st.requiredPoints ?? st.masteryPoint);
        for (const g of st.grants || []) {
          granted.add(`${g.type}:${g.id}`);
          const src = { kind: 'vision', id: v.id, track, required: pts, label: `${v.name} · ${track} ${pts}` };
          if (g.type === 'ActiveSkill') pushSource(skillSources, g.id, src);
          else if (g.type === 'PassiveSkill') pushSource(passiveSources, g.id, src);
          else if (g.type === 'MasterSkill') pushSource(spiritSources, g.id, src);
        }
      }
    }
    for (const sid of v.skillIds || []) {
      if (!granted.has(`ActiveSkill:${sid}`) && Number(sid) !== Number(v.finishBlow)) {
        pushSource(skillSources, sid, { kind: 'vision', id: v.id, label: `${v.name} · Base kit` });
      }
    }
    for (const pid of v.passiveIds || []) {
      if (!granted.has(`PassiveSkill:${pid}`)) {
        pushSource(passiveSources, pid, { kind: 'vision', id: v.id, label: `${v.name} · Base kit` });
      }
    }
  }
  for (const ms of catalog.masterSkills || []) {
    const v = indexes.visions.get(Number(ms.visionId));
    if (v && !spiritSources.has(Number(ms.id))) pushSource(spiritSources, ms.id, { kind: 'vision', id: v.id, label: v.name });
    for (const aid of ms.grants?.activeIds || []) pushSource(skillSources, aid, { kind: 'spirit', id: ms.id, name: ms.name, label: `Spirit: ${ms.name}` });
    for (const pid of ms.grants?.passiveIds || []) pushSource(passiveSources, pid, { kind: 'spirit', id: ms.id, name: ms.name, label: `Spirit: ${ms.name}` });
  }
  for (const eq of catalog.equipment || []) {
    for (const pid of eq.passiveIds || []) pushSource(passiveSources, pid, { kind: 'equipment', id: eq.id, name: eq.name, label: eq.name });
  }

  const entries = [];
  const characters = catalog.characters || [];

  for (const item of catalog.equipment || []) {
    if (!item.name) continue;
    const extracted = extractItemEffects(item, 'equipment', indexes);
    const passives = (item.passiveIds || []).map(id => indexes.passives.get(Number(id))).filter(Boolean);
    const passiveExtractions = passives.map(p => extractItemEffects(p, 'passive', indexes));
    const passiveTexts = passives.map(p => `${p.name} ${description(p, indexes)}`);
    const statKeys = new Set();
    const statValues = {};
    for (const [groupKey, , rawKeys] of STAT_GROUPS) {
      const val = rawKeys.reduce((sum, rk) => sum + Number(item.stats?.[rk] || 0), 0);
      if (val > 0) statKeys.add(groupKey);
      statValues[groupKey] = val;
    }
    const slotKey = item.type === 'Weapon' ? 'weapon' : item.type === 'Armor' ? 'armor' : 'accessory';
    const eligibleCharacterIds = core
      ? characters.filter(ch => core.eligible(item, ch, slotKey)).map(ch => ch.id)
      : characters.map(ch => ch.id);
    const searchText = [
      item.name, item.type, pretty(item.detailType), item.description || '',
      ...passiveTexts,
      ...[...extracted.tags].map(t => FINDER_TAG_LABELS[t] || t),
      ...[...extracted.elements],
    ].join(' ').toLowerCase();

    entries.push({
      key: `equipment:${item.id}`,
      id: Number(item.id),
      kind: 'equipment',
      slot: item.type, // Weapon | Armor | Accessory
      slotKey,
      subLabel: item.type === 'Accessory' ? 'Accessory' : pretty(item.detailType),
      name: item.name,
      item,
      passives,
      passiveExtractions,
      stats: item.stats || {},
      statKeys,
      statValues,
      tags: extracted.tags,
      elements: extracted.elements,
      notes: extracted.notes,
      eligibleCharacterIds,
      sources: [],
      searchText,
    });
  }

  for (const [sid, sources] of skillSources.entries()) {
    const skill = indexes.skills.get(sid);
    if (!skill?.name) continue;
    const extracted = extractItemEffects(skill, 'ability', indexes);
    const desc = description(skill, indexes);
    const calc = clean(skill.calcType);
    const calcLabel = calc && calc !== 'None' ? calculationLabels[calc] || pretty(calc) : '';
    const elem = clean(skill.element);
    const searchText = [
      skill.name, desc, calcLabel, elem !== 'None' ? elem : '',
      ...sources.map(s => s.label),
      ...[...extracted.tags].map(t => FINDER_TAG_LABELS[t] || t),
    ].join(' ').toLowerCase();

    entries.push({
      key: `ability:${skill.id}`,
      id: Number(skill.id),
      kind: 'ability',
      slot: 'Ability',
      subLabel: calcLabel ? `Ability · ${calcLabel}` : 'Ability',
      name: skill.name,
      item: skill,
      desc,
      costs: commandCosts(skill, catalog.skillRules),
      equipCost: Number(skill.equipCost) || 0,
      tags: extracted.tags,
      elements: extracted.elements,
      notes: extracted.notes,
      eligibleCharacterIds: sources.every(s => s.kind === 'character') ? [...new Set(sources.map(s => s.id))] : characters.map(c => c.id),
      sources,
      searchText,
    });
  }

  for (const [pid, sources] of passiveSources.entries()) {
    const passive = indexes.passives.get(pid);
    if (!passive?.name) continue;
    const extracted = extractItemEffects(passive, 'passive', indexes);
    const desc = description(passive, indexes);
    const searchText = [
      passive.name, desc,
      ...sources.map(s => s.label),
      ...[...extracted.tags].map(t => FINDER_TAG_LABELS[t] || t),
      ...[...extracted.elements],
    ].join(' ').toLowerCase();

    entries.push({
      key: `passive:${passive.id}`,
      id: Number(passive.id),
      kind: 'passive',
      slot: 'Passive',
      subLabel: 'Passive',
      name: passive.name,
      item: passive,
      desc,
      equipCost: Number(passive.equipCost) || 0,
      tags: extracted.tags,
      elements: extracted.elements,
      notes: extracted.notes,
      eligibleCharacterIds: characters.map(c => c.id),
      sources,
      searchText,
    });
  }

  for (const ms of catalog.masterSkills || []) {
    if (!ms.name) continue;
    const extracted = extractItemEffects(ms, 'spirit', indexes);
    const desc = description(ms, indexes);
    const grantItems = [
      ...(ms.grants?.activeIds || []).map(id => indexes.skills.get(Number(id))).filter(Boolean),
      ...(ms.grants?.passiveIds || []).map(id => indexes.passives.get(Number(id))).filter(Boolean),
    ];
    const sources = spiritSources.get(Number(ms.id)) || [];
    const searchText = [
      ms.name, desc,
      ...grantItems.map(g => `${g.name} ${description(g, indexes)}`),
      ...sources.map(s => s.label),
      ...[...extracted.tags].map(t => FINDER_TAG_LABELS[t] || t),
      ...[...extracted.elements],
    ].join(' ').toLowerCase();

    entries.push({
      key: `spirit:${ms.id}`,
      id: Number(ms.id),
      kind: 'passive',
      isSpirit: true,
      slot: 'Spirit',
      subLabel: 'Spirit',
      name: ms.name,
      item: ms,
      desc,
      grantItems,
      equipCost: Number(ms.equipCost) || 0,
      tags: extracted.tags,
      elements: extracted.elements,
      notes: extracted.notes,
      eligibleCharacterIds: characters.map(c => c.id),
      sources,
      searchText,
    });
  }

  const built = { entries, byKey: new Map(entries.map(e => [e.key, e])), indexes };
  indexCache.set(catalog, built);
  return built;
}

function ownershipContext(catalog, indexes, characterId, core, stats, {snapshot, available, plans = {}, reserve = true}) {
  const hasSave = Boolean(snapshot && ((snapshot.characters || []).length || (snapshot.inventory || []).length || (snapshot.resonances || []).length));
  if (!hasSave) return { hasSave: false, ownedStock: new Map(), unlockedSkills: new Set(), unlockedPassives: new Set(), unlockedSpirits: new Set() };
  const ownedStock = core ? core.ownedStock(snapshot) : new Map();
  const unlockedSkills = new Set();
  const unlockedPassives = new Set();
  const unlockedSpirits = new Set();
  const freeCounts = new Map();
  const chars = (snapshot.characters || []).filter(c => (!core || core.joined(c)) && (!characterId || Number(c.id) === characterId));

  for (const ch of chars) {
    const native = indexes.characters.get(Number(ch.id));
    if (!native) continue;
    for (const id of ch.activeSkillIds || []) unlockedSkills.add(Number(id));
    for (const id of native.passiveIds || []) unlockedPassives.add(Number(id));
    const personalSkills = [...(ch.equippedSkillIds || [])];
    if (stats?.growth) {
      try { personalSkills.push(...stats.growth(catalog, native, ch.experience).skillIds); }
      catch { /* A partial save can still prove equipped skills and gear without experience. */ }
    }
    for (const id of personalSkills.map(Number)) {
      if (indexes.skills.has(id)) unlockedSkills.add(id);
      if (indexes.passives.has(id)) unlockedPassives.add(id);
      if (indexes.masterSkills.has(id)) unlockedSpirits.add(id);
    }
    const taken = core?.takenVisions(snapshot, ch.id, plans, reserve) || new Set();
    for (const own of snapshot.resonances || []) {
      const v = indexes.visions.get(Number(own.id));
      if (!v || !core) continue;
      const canWear = !taken.has(Number(v.id));
      if (canWear && Number(v.finishBlow) > 0) unlockedSkills.add(Number(v.finishBlow));
      for (const row of core.mastery(v, own, ch.id).rows) {
        if (!row.reached || row.kind === 'Awakening' && !canWear) continue;
        if (row.type === 'ActiveSkill') unlockedSkills.add(Number(row.id));
        else if (row.type === 'PassiveSkill') unlockedPassives.add(Number(row.id));
        else if (row.type === 'MasterSkill') unlockedSpirits.add(Number(row.id));
      }
    }
    const stock = characterId && available ? available : core?.stock(snapshot, ch.id, plans, reserve) || ownedStock;
    for (const [id,count] of stock) {
      const eq = indexes.equipment.get(id);
      if (!eq || count <= 0) continue;
      const slotKey = eq.type === 'Weapon' ? 'weapon' : eq.type === 'Armor' ? 'armor' : 'accessory';
      if (core && !core.eligible(eq, native, slotKey)) continue;
      freeCounts.set(id,Math.max(freeCounts.get(id) || 0,count));
      for (const pid of eq.passiveIds || []) unlockedPassives.add(Number(pid));
    }
  }
  for (const id of unlockedSpirits) {
    const grants = indexes.masterSkills.get(id)?.grants;
    for (const skill of grants?.activeIds || []) unlockedSkills.add(Number(skill));
    for (const passive of grants?.passiveIds || []) unlockedPassives.add(Number(passive));
  }
  return { hasSave: true, ownedStock, freeCounts, unlockedSkills, unlockedPassives, unlockedSpirits };
}

export function queryFinder(catalog, rawState = {}, options = {}) {
  const core = options.core ?? globalThis.Companion;
  const stats = options.stats ?? globalThis.CompanionStats;
  const state = { ...defaultFinderState(), ...rawState };
  // Back-compat with legacy kind/slot filter fields if passed by callers/tests.
  const category = rawState.category ?? (rawState.kind === 'equipment' && rawState.slot && rawState.slot !== 'all' ? rawState.slot : rawState.kind || 'all');
  const built = buildFinderIndex(catalog, core);
  const ctx = ownershipContext(catalog, built.indexes, Number(state.characterId) || 0, core, stats, options);
  const terms = String(state.q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const tags = state.tags || [];
  const elements = state.elements || [];
  const statFilters = state.stats || [];
  const charId = Number(state.characterId) || 0;
  const anyMode = state.matchMode === 'any';

  const matches = [];
  const counts = { all: 0, Weapon: 0, Armor: 0, Accessory: 0, ability: 0, passive: 0 };

  for (const entry of built.entries) {
    if (charId > 0 && !entry.eligibleCharacterIds.includes(charId)) continue;

    let ownedCount = 0;
    let unlocked = false;
    if (ctx.hasSave) {
      if (entry.kind === 'equipment') {
        ownedCount = ctx.ownedStock.get(entry.id) || 0;
        unlocked = ctx.freeCounts.has(entry.id);
      } else if (entry.kind === 'ability') {
        unlocked = ctx.unlockedSkills.has(entry.id);
      } else if (entry.isSpirit) {
        unlocked = ctx.unlockedSpirits.has(entry.id);
      } else {
        unlocked = ctx.unlockedPassives.has(entry.id);
      }
      if (state.ownedOnly && !unlocked) continue;
    }

    if (terms.length && !terms.every(t => entry.searchText.includes(t))) continue;

    const matchedTagCount = tags.filter(t => entry.tags.has(t)).length
      + elements.filter(e => entry.elements.has(e)).length
      + statFilters.filter(s => entry.statKeys?.has(s)).length;
    const filterCount = tags.length + elements.length + statFilters.length;
    if (filterCount && (anyMode ? matchedTagCount === 0 : matchedTagCount !== filterCount)) continue;

    // Count across categories before applying the active category tab so tabs show live hit counts!
    counts.all++;
    if (entry.kind === 'equipment') counts[entry.slot]++;
    else counts[entry.kind]++;

    const fitsCategory = category === 'all'
      || (category === 'equipment' && entry.kind === 'equipment')
      || (['Weapon', 'Armor', 'Accessory'].includes(category) && entry.kind === 'equipment' && entry.slot === category)
      || (category === entry.kind);
    if (!fitsCategory) continue;

    const statRank = entry.kind === 'equipment'
      ? (statFilters.length
        ? statFilters.reduce((sum, s) => sum + (entry.statValues[s] || 0), 0)
        : Object.values(entry.stats).reduce((sum, v) => sum + (Number(v) > 0 ? Number(v) : 0), 0))
      : 0;
    // Slightly prioritize entries that actually have effects/passives when browsing unfiltered.
    const richness = entry.kind === 'equipment' ? entry.passives.length : entry.notes.length;

    matches.push({ entry, ownedCount, freeCount:ctx.freeCounts?.get(entry.id) || 0, unlocked, matchedTagCount, statRank, richness });
  }

  matches.sort((a, b) => {
    if (state.sort === 'name') return a.entry.name.localeCompare(b.entry.name);
    if (state.sort === 'stat') return b.statRank - a.statRank || b.matchedTagCount - a.matchedTagCount || a.entry.name.localeCompare(b.entry.name);
    return b.matchedTagCount - a.matchedTagCount
      || Number(b.unlocked) - Number(a.unlocked)
      || Number(b.richness > 0) - Number(a.richness > 0)
      || b.statRank - a.statRank
      || a.entry.name.localeCompare(b.entry.name);
  });

  return { matches, counts, totalEntries: built.entries.length, hasSave: ctx.hasSave, indexes: built.indexes, byKey: built.byKey };
}

function noteMeta(note) {
  const parts = [];
  if (note.timing) parts.push(note.timing);
  if (note.chance != null) parts.push(`${note.chance}% chance`);
  if (note.duration != null) parts.push(`${note.duration} ${note.duration === 1 ? 'turn' : 'turns'}`);
  return parts.join(' · ');
}

function renderCard(row, { catalog, indexes, snapshot, available, state, charId, core }) {
  const { entry, ownedCount, freeCount, unlocked } = row;
  const activeTags = new Set(state.tags || []);
  const tagMatched = tag => activeTags.has(tag)
    || (activeTags.has('any-debuff') && (tag.startsWith('down:') || tag.startsWith('status:') || tag === 'instant-death'));
  const elChips = [...entry.elements].map(e => `<span class="el ${h(e)}">${h(e)}</span>`).join('');
  const statChips = entry.kind === 'equipment'
    ? Object.entries(entry.stats).filter(([, v]) => Number(v) !== 0)
      .map(([k, v]) => `<span class="finder-stat">${h(statLabels[k] || k)} <b>${Number(v) > 0 ? '+' : ''}${Number(v)}</b></span>`).join('')
    : '';
  const hasSave = Boolean(snapshot && (snapshot.characters || []).length);
  // `available` is the same pool the Equip button checks, so the pill and button agree.
  const freeNow = available?.has(entry.id) ? available.get(entry.id) || 0 : freeCount;
  const statusPill = !hasSave ? '' : entry.kind === 'equipment'
    ? `<span class="finder-own ${unlocked ? 'owned' : 'dim'}">${ownedCount > 0 ? `Owned ×${ownedCount} · ${freeNow} free` : 'Not owned'}</span>`
    : `<span class="finder-own ${unlocked ? 'owned' : 'dim'}">${unlocked ? 'Unlocked ✓' : 'Locked'}</span>`;

  let body = '';
  if (entry.kind === 'equipment') {
    if (statChips) body += `<div class="finder-stats">${statChips}</div>`;
    if (entry.passives.length) {
      body += `<div class="finder-effects">${entry.passives.map((p, idx) => {
        const ex = entry.passiveExtractions?.[idx] || extractItemEffects(p, 'passive', indexes);
        const isHit = [...ex.tags].some(tagMatched);
        const meta = [...new Set(ex.notes.map(noteMeta).filter(Boolean))].join(' · ');
        return `<div class="finder-effect${isHit ? ' hit' : ''}">
          <div class="finder-effect-head"><b>${h(p.name)}</b>${meta ? `<span class="meta">${h(meta)}</span>` : ''}</div>
          <p>${h(description(p, indexes) || 'No description.')}</p>
        </div>`;
      }).join('')}</div>`;
    } else if (entry.item.description) {
      body += `<p class="dim small">${h(entry.item.description)}</p>`;
    } else {
      body += '<p class="dim small">Stat piece — no passive effects.</p>';
    }
  } else {
    body += `<p class="finder-desc">${h(entry.desc || 'No description.')}</p>`;
    if (entry.notes.length) {
      const metaTags = entry.notes.slice(0, 6).map(n => {
        const meta = noteMeta(n);
        return `<span class="finder-tag${tagMatched(n.tag) ? ' matched' : ''}">${h(n.label)}${meta ? ` · ${h(meta)}` : ''}</span>`;
      }).join('');
      body += `<div class="finder-tags">${metaTags}</div>`;
    }
    if (entry.isSpirit && entry.grantItems?.length) {
      body += `<details class="finder-grants" data-keep="finder-grants-${h(entry.kind)}-${h(entry.id)}"><summary>Includes ${entry.grantItems.length} abilities & passives</summary><ul class="skills">${entry.grantItems.map(g =>
        `<li><b>${h(g.name)}</b><p>${h(description(g, indexes))}</p></li>`).join('')}</ul></details>`;
    }
  }

  let footer = '';
  if (entry.kind === 'equipment') {
    const targetCharId = Number(state.characterId) || Number(charId) || 0;
    const targetChar = targetCharId ? indexes.characters.get(targetCharId) : null;
    const canEquipOnTarget = Boolean(
      hasSave && targetChar && snapshot.characters.some(c => Number(c.id) === targetCharId && (!core || core.joined(c)))
      && entry.eligibleCharacterIds.includes(targetCharId) && (available?.get(entry.id) || 0) > 0,
    );
    const who = entry.eligibleCharacterIds.length === (catalog.characters || []).length
      ? 'Anyone'
      : entry.eligibleCharacterIds.map(id => indexes.characters.get(id)?.name || `#${id}`).join(', ') || 'None';
    footer = `<div class="finder-foot">
      <span class="dim small">Usable by: <b class="ink">${h(who)}</b></span>
      ${canEquipOnTarget ? `<button type="button" class="primary small" data-finder-equip="${entry.id}" data-finder-slot="${entry.slotKey}" data-finder-char="${targetCharId}">Equip on ${h(targetChar.name)}</button>` : ''}
    </div>`;
  } else if (entry.sources.length) {
    const shown = entry.sources.slice(0, 5);
    const extra = entry.sources.length - shown.length;
    footer = `<div class="finder-foot finder-sources"><span class="dim small">From:</span>${shown.map(src => {
      if (src.kind === 'vision') return `<button type="button" class="finder-src" data-kit="${src.id}">${h(src.label)}</button>`;
      if (src.kind === 'equipment' || src.kind === 'spirit') return `<button type="button" class="finder-src" data-finder-jump="${h(src.name)}">${h(src.label)}</button>`;
      return `<span class="finder-src static">${h(src.label)}</span>`;
    }).join('')}${extra > 0 ? `<span class="dim small">+${extra} more</span>` : ''}</div>`;
  }

  return `<article class="finder-card${hasSave && !unlocked ? ' unowned' : ''}">
    <div class="finder-card-head">
      <div class="finder-card-title">
        <span class="finder-badge kind-${entry.kind}">${h(entry.subLabel)}</span>
        <h3>${h(entry.name)}</h3>
        ${elChips}
      </div>
      <div class="finder-card-meta">
        ${(entry.costs || []).map(cost => `<span class="dim small">${h(cost)}</span>`).join('')}
        ${entry.equipCost ? `<span class="dim small">${entry.equipCost} AP</span>` : ''}
        ${statusPill}
      </div>
    </div>
    ${body}
    ${footer}
  </article>`;
}

export function renderFinder({ catalog, snapshot, state, available, plans, reserve, charId = 0, charFace, core = globalThis.Companion, stats = globalThis.CompanionStats, pageSize = 60, foldFilters = false }) {
  const { matches, counts, hasSave, indexes } = queryFinder(catalog, state, { snapshot, available, plans, reserve, core, stats });
  // With a save, "Who for" offers only the characters recruited in it.
  const recruitedIds = new Set((snapshot?.characters || []).filter(c => !core || core.joined(c)).map(c => Number(c.id)));
  const characters = (catalog.characters || []).filter(c => !hasSave || recruitedIds.has(Number(c.id)));
  const selectedChar = Number(state.characterId) ? indexes.characters.get(Number(state.characterId)) : null;
  const activeFilterCount = (state.tags?.length || 0) + (state.elements?.length || 0) + (state.stats?.length || 0);
  const limit = Math.max(pageSize, Number(state.limit) || 0);
  const visible = matches.slice(0, limit);
  const opt = (v, text, sel) => `<option value="${h(v)}" ${sel ? 'selected' : ''}>${h(text)}</option>`;

  const categoryTabs = [
    ['all', 'All', counts.all],
    ['Weapon', 'Weapons', counts.Weapon],
    ['Armor', 'Armor', counts.Armor],
    ['Accessory', 'Accessories', counts.Accessory],
    ['ability', 'Abilities', counts.ability],
    ['passive', 'Passives & Spirits', counts.passive],
  ];

  // Active filter pills so the user always sees what's filtering the grid and can remove any piece in 1 click.
  const activePills = [];
  if (selectedChar) activePills.push({ label: `Usable by: ${selectedChar.name}`, action: 'data-finder-char-pick="0"' });
  if (hasSave && state.ownedOnly) activePills.push({ label: 'Only owned / unlocked', action: 'data-finder-unown' });
  for (const t of state.tags || []) activePills.push({ label: FINDER_TAG_LABELS[t] || t, action: `data-finder-filter="tags:${h(t)}"` });
  for (const e of state.elements || []) activePills.push({ label: `Element: ${e}`, action: `data-finder-filter="elements:${h(e)}"` });
  for (const s of state.stats || []) {
    const lbl = STAT_GROUPS.find(([k]) => k === s)?.[1] || s;
    activePills.push({ label: `Stat: ${lbl}`, action: `data-finder-filter="stats:${h(s)}"` });
  }

  const faceHtml = id => typeof charFace === 'function' ? charFace(id, 'sm') : '';

  return `<div class="stack finder-page">
    <section class="window finder-controls" aria-label="Search gear, abilities and passives">
      <div class="finder-top-row">
        <div class="finder-search-wrap">
          <input type="search" id="finder-q" data-key="finder-q" placeholder="Search by name, effect, passive, or source (e.g. debuff, aggravation, slow, whip)…" value="${h(state.q)}" aria-label="Search gear, abilities and passives">
        </div>
        <label class="small finder-sort-wrap">Sort
          <select id="finder-sort" aria-label="Sort results">
            ${opt('relevance', 'Best match', state.sort === 'relevance')}
            ${opt('stat', 'Highest stats', state.sort === 'stat')}
            ${opt('name', 'Name A–Z', state.sort === 'name')}
          </select>
        </label>
        ${hasSave ? `<label class="check finder-owned-check"><input type="checkbox" id="finder-owned" ${state.ownedOnly ? 'checked' : ''}> Only owned / unlocked</label>` : ''}
      </div>

      ${foldFilters ? `<details class="finder-fold" data-keep="finder-fold"><summary>Filters <span class="dim small">· ${h(selectedChar ? selectedChar.name : 'anyone')}${state.preset ? ' · ' + h(FINDER_PRESETS.find(p => p.id === state.preset)?.label || '') : ''}${activeFilterCount ? ` · ${activeFilterCount} effect ${activeFilterCount === 1 ? 'filter' : 'filters'}` : ''}</span></summary>` : ''}
      <div class="finder-who" role="group" aria-label="Filter by character">
        <span class="dim small finder-row-label">Who for</span>
        <div class="finder-chars">
          <button type="button" class="chip" data-finder-char-pick="0" aria-pressed="${!selectedChar}">Anyone (whole team)</button>
          ${characters.map(c => `<button type="button" class="chip finder-char-chip" data-finder-char-pick="${c.id}" aria-pressed="${Number(state.characterId) === Number(c.id)}">${faceHtml(c.id)}<span>${h(c.name)}</span></button>`).join('')}
        </div>
        ${selectedChar ? `<p class="dim small finder-char-note">${h(selectedChar.name)} equips <b>${h(pretty(selectedChar.weaponType))}</b>, <b>${h((selectedChar.armorTypes || []).map(pretty).join(' / '))}</b>, and Accessories. Switch to <b>Anyone</b> to find debuff/support gear for teammates.</p>` : ''}
      </div>

      <div class="finder-presets" role="group" aria-label="Quick synergy hunts">
        <span class="dim small finder-row-label">Quick finds</span>
        <div class="chips">${FINDER_PRESETS.map(p =>
          `<button type="button" class="chip" data-finder-preset="${h(p.id)}" aria-pressed="${state.preset === p.id}" title="${h(p.desc)}">${h(p.label)}</button>`).join('')}</div>
      </div>

      <details class="filters finder-drawer" data-keep="finder-filters">
        <summary>More effect filters${activeFilterCount ? ` <b>(${activeFilterCount} active)</b>` : ''}</summary>
        <div class="finder-match-mode">
          <span class="dim small">When multiple filters are picked:</span>
          <button type="button" class="chip" data-finder-mode="any" aria-pressed="${state.matchMode === 'any'}">Match ANY (broad)</button>
          <button type="button" class="chip" data-finder-mode="all" aria-pressed="${state.matchMode !== 'any'}">Match ALL (strict)</button>
          ${activeFilterCount ? '<button type="button" class="ghost small" data-finder-clear>Clear effect filters</button>' : ''}
        </div>
        <div class="finder-filter-grid">
          ${FINDER_FILTER_GROUPS.map(([label, groupKey, chips]) => `<div class="fgroup"><span class="dim small">${h(label)}</span><div class="chips">${chips.map(c => {
            const [k, val, text] = groupKey === 'mixed' ? c : [groupKey, c[0], c[1]];
            return `<button type="button" class="chip" data-finder-filter="${k}:${val}" aria-pressed="${(state[k] || []).includes(val)}">${h(text)}</button>`;
          }).join('')}</div></div>`).join('')}
        </div>
      </details>
      ${foldFilters ? '</details>' : ''}

      <div class="tabs finder-tabs" role="tablist" aria-label="Result categories">${categoryTabs.map(([catKey, label, n]) =>
        `<button type="button" role="tab" data-finder-cat="${catKey}" aria-selected="${state.category === catKey}">${h(label)} <span class="dim">(${n})</span></button>`).join('')}</div>

      ${activePills.length || state.q ? `<div class="finder-active">
        <span class="dim small">${matches.length} ${matches.length === 1 ? 'match' : 'matches'}</span>
        ${activePills.map(p => `<button type="button" class="finder-pill" ${p.action}>${h(p.label)} ×</button>`).join('')}
        <button type="button" class="ghost small" data-finder-reset>Reset all</button>
      </div>` : `<p class="dim small finder-summary">${matches.length} entries across equipment, abilities, passives and Spirits — pick a <b>Quick find</b> or type a keyword to narrow down.</p>`}
    </section>

    <section aria-label="Matching entries">
      ${visible.length ? `<div class="finder-grid">${visible.map(row => renderCard(row, { catalog, indexes, snapshot, available, state, charId, core })).join('')}</div>`
        : `<div class="window finder-empty"><p><b>Nothing matches those filters.</b></p><p class="dim small">${state.matchMode !== 'any' && activeFilterCount > 1 ? 'You have Match ALL selected — try switching to Match ANY, or remove a filter above.' : state.ownedOnly && hasSave ? 'Try turning off “Only owned / unlocked” to see items you haven’t collected yet.' : 'Try clearing a filter or switching “Who for” to Anyone (whole team).'}</p></div>`}
      ${matches.length > visible.length ? `<div class="finder-more"><button type="button" data-finder-more>Show more (${matches.length - visible.length} remaining)</button></div>` : ''}
    </section>
  </div>`;
}
