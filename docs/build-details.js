// What a build is made of, in player terms: the move, the gear, the abilities and what is always on.
// Each line opens to what it does (the game's own description) and what it adds in this build.
export const h = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const list = value => Array.isArray(value) ? value : [];
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const n = value => number(value).toLocaleString(undefined, { maximumFractionDigits: 1 });
const whole = value => Math.round(number(value)).toLocaleString();
const labels = { PhysicalAttack: 'ATK', MagicalAttack: 'MAG', PhysicalDefense: 'DEF', MagicalDefense: 'MDEF',
  HitPoint: 'HP', MaxHitPoint: 'HP', MagicPoint: 'MP', MaxMagicPoint: 'MP', Attack: 'ATK', Defence: 'DEF',
  Intelligence: 'MAG', Mind: 'MDEF', Agility: 'SPD', Divine: 'Divine' };
const lookup = (indexes, kind, id) => indexes[kind]?.get(Number(id));
const ability = (indexes, id) => lookup(indexes, 'skills', id) || lookup(indexes, 'passives', id) || lookup(indexes, 'masterSkills', id);
export function partySupportPolicies(evaluated) {
  return Array.isArray(evaluated.supportPolicies) ? evaluated.supportPolicies : evaluated.supportUsed ? [evaluated.supportUsed] : [];
}
export function supportMoves(member,policies,indexes,supportTurns=[]) {
  const ev=member.evaluation || {}, recorded=list(ev.resourceEvents), moves=new Map();
  const turnActions=supportTurns.filter(turn=>Number(turn.characterId)===Number(member.characterId))
    .flatMap(turn=>turn.actions.filter(action=>action.support!==false));
  const options=[...list(ev.rolePolicy),...list(ev.roleActions),...list(ev.supportActions)];
  function add(cast,role,conditional) {
    const id=Number(cast.skillId),skill=lookup(indexes,'skills',id);
    const mp=cast.mpCost ?? options.find(a=>a.skillId===id)?.mpCost ?? skill?.cost;
    const key=String(id)+'/'+role;
    const move=moves.get(key) || {id,name:skill?.name || `Skill #${id}`,role,conditional,mpCosts:[]};
    if(mp!=null && Number.isFinite(Number(mp)) && !move.mpCosts.includes(Number(mp)))move.mpCosts.push(Number(mp));
    moves.set(key,move);
  }
  for(const cast of turnActions)add(cast,'Support',true);
  for(const policy of policies.filter(p=>Number(p.characterId)===Number(member.characterId))){
    if(policy.kind==='opener')continue;
    const kinds={healer:['ally-heal'],protector:['ally-protection'],combined:['ally-heal','ally-protection'],buff:['ally-buff']}[policy.kind];
    const requested=policy.kind==='requested';
    const casts=requested?recorded.filter(e=>e.requested && e.skillId===policy.skillId):
      kinds?recorded.filter(e=>kinds.includes(e.kind) && (e.kind!=='ally-buff' || e.skillId===policy.skillId)):[];
    if(requested && !casts.length && turnActions.some(cast=>cast.skillId===policy.skillId))continue;
    for(const cast of casts.length?casts:[policy]){
      const role=requested?'Support':{'ally-heal':'Healing','ally-protection':'Protection','ally-buff':'Buff'}[cast.kind] ||
        {healer:'Healing',protector:'Protection',combined:'Healing / protection',buff:'Buff'}[policy.kind] || 'Support';
      add(cast,role,requested || !!kinds);
    }
  }
  return [...moves.values()];
}
// Unfinished game text such as "[TEMP] Stab desc." tells a player nothing, so it reads as no description.
const PLACEHOLDER = /^\s*\[TEMP\]/i;
export function description(item, indexes) {
  if (PLACEHOLDER.test(item?.desc || '')) return '';
  const effectOf = effect => lookup(indexes, 'effects', item.effectBundles?.[Number(effect) - 1]?.effectId);
  // "{Effect1Turn} {Effect1Turn}|plural(one=turn, other=turns)" is the effect's duration with its unit.
  return String(item?.desc || '').replace(/\{Effect(\d+)Turn\} \{Effect\d+Turn\}\|plural\(one=([^,]+), other=([^)]+)\)/g, (_, effect, one, other) => {
    const turns = effectOf(effect)?.duration;
    return Number.isFinite(turns) ? `${n(turns)} ${turns === 1 ? one : other}` : 'unknown';
  }).replace(/\{Effect(\d+)Param(\d+)(Rate)?\}/g, (_, effect, param, rate) => {
    const value = effectOf(effect)?.params?.[Number(param) - 1];
    // "Rate" params are multipliers (120 = +20%).
    return Number.isFinite(value) ? n(rate ? value - 100 : value) : 'unknown';
  });
}

// ---------- the move ----------

const phaseSkills = turn => list(turn?.steps?.length ? turn.steps : turn?.leaves).map(step => Number(step.skillId));
const phaseName = (turn, indexes) => turn?.recipeLabel || phaseSkills(turn).map(id => ability(indexes, id)?.name || `Skill #${id}`).join(' → ');
export function commandPlan(ev, indexes) {
  const turn = ev.turn || {};
  const luck = turn.luckPolicy;
  const repeat = luck ? `generate Good Luck to ${n(Math.max(number(luck.requiredLuck),number(luck.requiredTurnLuck)))} with ${phaseName(luck.generatorTurn,indexes)}; then spend with ${phaseName(luck.spenderTurn,indexes)}` : list(turn.rotationTurns).length ? turn.rotationTurns.map(phase => phaseName(phase, indexes)).join(' → ') : ev.recipeLabel || phaseName(turn, indexes);
  // Opening recipes from the battle model already name their opening action.
  const opening = turn.openingTurn && !repeat.startsWith('Open with ') ? `Open with ${phaseName(turn.openingTurn, indexes)}; then ` : '';
  const plan = `${opening}${turn.rotationTurns?.length && !luck ? 'repeat ' : ''}${repeat}`;
  const leaves = list(turn.leaves), copies = leaves.filter(leaf => leaf.nativeRepeat);
  if (!copies.length) return plan;
  const chance = copies.some(leaf => Array.isArray(leaf.repeatChances) && !leaf.repeatChances.some(n => n >= 100));
  const skillId = leaves[0]?.skillId;
  const action = leaves.every(leaf => leaf.skillId === skillId) && ability(indexes, skillId)?.name;
  return `${plan} · ${chance ? 'up to ' : ''}${leaves.length}${action ? ' × ' + action : ' actions'} with ${copies.length} automatic repeat${copies.length === 1 ? '' : 's'} if funded`;
}
// Every distinct skill the move uses, once, in the order it is used.
function moveSkillIds(ev) {
  const turn = ev.turn || {}, luck = turn.luckPolicy;
  const phases = [turn.openingTurn, ...list(turn.rotationTurns), luck?.generatorTurn, luck?.spenderTurn, turn];
  return [...new Set([...phases.flatMap(phaseSkills), ...list(ev.skillIds), Number(ev.skillId)].filter(id => id > 0))];
}
/** The move a character uses each turn; it opens to what each of its skills does. */
export function moveDetails(ev, indexes) {
  const skill = lookup(indexes, 'skills', ev.skillId);
  const standby=!!ev.turn?.roleStandby;
  const roleCommand=standby && [...list(ev.roleActions),...list(ev.supportActions)].find(a=>a.skillId===ev.skillId);
  const costLabel=standby?`${whole(roleCommand?.mpCost ?? skill?.cost)} MP when cast`:`${whole(ev.turnMp ?? skill?.cost)} MP`;
  const label = h(commandPlan(ev, indexes) || skill?.name || 'No attack') + (skill ? ` <small>${costLabel}</small>` : '');
  const skills = moveSkillIds(ev).map(id => lookup(indexes, 'skills', id)).filter(s => s && description(s, indexes));
  if (!skills.length) return `<span class="move">${label}</span>`;
  // A one-skill move is already named in the summary; a sequence names each of its skills.
  const lines = skills.length === 1 ? [h(description(skills[0], indexes))] : skills.map(s => `<b>${h(s.name)}</b> — ${h(description(s, indexes))}`);
  return `<details class="move" data-keep="move-${h(ev.skillId || 'none')}"><summary>${label}</summary>${lines.map(line => `<p>${line}</p>`).join('')}</details>`;
}

// ---------- what each piece adds ----------

// A removal check: the same build without one piece. Positive deltas are what the piece adds.
function hasMeasurableDelta(reason) {
  if (!reason) return false;
  if (reason.without?.valid === false || ['required-for-action', 'required-for-evaluation'].includes(reason.reason)) return true;
  return ['damageDelta', 'staggerDelta', 'hpDelta', 'gaugeDelta', 'healingDelta', 'protectionDelta']
    .some(key => Number.isFinite(reason[key]) && Math.abs(reason[key]) >= .5);
}
export function gainBadge(reason) {
  if (!reason) return '';
  if (reason.reason === 'budget-exhausted') return '<span class="gain-badge gain-muted">Unchecked</span>';
  if (reason.without?.valid === false || ['required-for-action', 'required-for-evaluation'].includes(reason.reason)) {
    return '<span class="gain-badge gain-required">Required</span>';
  }
  const picks = [
    ['damageDelta', 'dmg', 0],
    ['staggerDelta', 'brk', 0],
    ['healingDelta', 'heal', 0],
    ['protectionDelta', 'mit', 0],
    ['gaugeDelta', 'LB/t', 1],
    ['hpDelta', 'HP', 0],
  ];
  const badges = [];
  for (const [key, unit, digits] of picks) {
    const val = reason[key];
    if (!Number.isFinite(val) || Math.abs(val) < .5) continue;
    const fmt = digits ? Math.abs(val).toLocaleString(undefined, { maximumFractionDigits: digits }) : whole(Math.abs(val));
    badges.push(`<span class="gain-badge ${val > 0 ? 'gain-positive' : 'gain-negative'}">${val > 0 ? '+' : '−'}${h(fmt)} ${unit}</span>`);
    if (badges.length >= 2) break;
  }
  if (badges.length) return badges.join('');
  if (Number.isFinite(reason.scoreDelta) && reason.scoreDelta > 1e-8) return '<span class="gain-badge gain-positive">+Goal</span>';
  return '<span class="gain-badge gain-neutral">0 delta</span>';
}
function gainText(reason) {
  if (!reason) return '';
  if (reason.reason==='budget-exhausted') return 'Comparison not run within the search time.';
  if (reason.without?.valid === false || ['required-for-action', 'required-for-evaluation'].includes(reason.reason)) return 'Needed for the attack.';
  const parts = [['damageDelta', reason.partySupportDelta ? 'party damage' : 'damage'], ['staggerDelta', 'stagger']].filter(([key]) => Number.isFinite(reason[key]) && Math.abs(reason[key]) >= .5)
    .map(([key, label]) => `${reason[key] > 0 ? '+' : '−'}${whole(Math.abs(reason[key]))} ${label} per round`);
  for (const [key,label] of [['hpDelta','HP remaining'],['gaugeDelta','LB gauge/turn'],['healingDelta','ally HP per heal'],['protectionDelta','combined ally mitigation points']]) {
    const value = reason[key];
    if (Number.isFinite(value) && Math.abs(value) >= .5) parts.push(`${value > 0 ? '+' : '−'}${key==='gaugeDelta'?n(Math.abs(value)):whole(Math.abs(value))} ${label}`);
  }
  if (parts.length) return `${parts.join(', ')}.`;
  if (Number.isFinite(reason.scoreDelta) && reason.scoreDelta > 1e-8) return 'Improves the score for your selected goals.';
  return 'No measurable gain in this fight.';
}
function roleOf(id, ev, moves) {
  if (moves.some(m=>m.id===id)) return 'Chosen for party support.';
  if (ev.turn?.roleStandby && Number(ev.skillId) === id) return 'Available when an ally needs support.';
  if (moveSkillIds(ev).includes(id) || list(ev.turn?.wrapperIds).includes(id) || id === Number(ev.multiActionId)) {
    if (!moves.length) return 'Part of the recommended attack.';
    return moves.every(m=>m.conditional) ? 'Used on turns without a support action.' : 'Available in the offensive loadout. This party uses the support action instead.';
  }
  const at = list(ev.supportSkillIds).indexOf(id);
  if (at < 0) return '';
  return { healer: 'Lets this character heal.', protector: 'Lets this character protect the party.' }[ev.supportTags?.[at]] || 'A support option.';
}

const emptyReasons = {
  'budget-exhausted': 'The search reached its limit before checking this slot.',
  'no-owned-compatible': 'You own nothing for this slot.',
  'reserved-or-used': 'Your copies are used by other characters.',
  'lowers-model': 'The tested replacements did not improve the forecast.',
  unsupported: 'Your options have effects this tool can’t estimate yet.',
  'preserves-role': 'Your options would cost this character a healing or protection role.',
  'no-safe-fill': 'The search found no replacement that preserved this build’s score and roles.'
};

export function gearExplanation(member, indexes) {
  const e = member.equipment || {}, reasons = list(member.gearReasons);
  const slots = [['weapon', null, 'Weapon', e.weaponId], ['armor', null, 'Armor', e.armorId],
    ...list(e.accessoryIds).map((id, i) => ['accessory', i, `Accessory ${i + 1}`, id])];
  return `<div class="build-gear" aria-label="Equipment">${slots.map(([slot, index, label, id]) => {
    const item = lookup(indexes, 'equipment', id), reason = reasons.find(r => r.slot === slot && (slot !== 'accessory' || r.index === index));
    const title = item?.name || (Number(id) > 0 ? `New item #${id}` : 'Empty');
    const stats = Object.entries(item?.stats || {}).filter(([, v]) => Number(v) !== 0).map(([k, v]) => `${labels[k] || k} ${Number(v) > 0 ? '+' : ''}${n(v)}`).join(' · ');
    const effects = list(item?.passiveIds).map(pid => lookup(indexes, 'passives', pid)).filter(Boolean);
    const uncounted = new Set(list(reason?.unmodeledEffects).map(t => Number(t.passiveId)));
    return `<details class="gear-choice" data-keep="gear-${slot}-${index ?? 0}"><summary><span class="dim">${label}</span><b>${h(title)}</b>${item ? gainBadge(reason) : ''}</summary>
      ${item ? `${gainText(reason) ? `<p>${h(gainText(reason))}</p>` : ''}${stats ? `<p class="dim">${h(stats)}</p>` : ''}
      ${effects.map(p => `<p><b>${h(p.name)}</b>${uncounted.has(p.id) ? ' <span class="dim">(not counted)</span>' : ''}${description(p, indexes) ? ` — ${h(description(p, indexes))}` : ''}</p>`).join('')}`
      : `<p>${h(emptyReasons[reason?.reason] || 'This result has no item comparison for this slot.')}</p>`}
    </details>`;
  }).join('')}</div>`;
}

/** The equipped abilities with their AP; each opens to what it does and what it adds here. */
export function abilityList(member, indexes, moves = []) {
  const ev = member.explanationEvaluation || member.evaluation || {}, ids = list(ev.equippedSkillIds), reasons = list(member.abilityReasons);
  if (!ids.length) return '<p class="dim small">No paid abilities equipped.</p>';
  const scope = member.explanationEvaluation && reasons.length ? '<p class="dim small">Ability gains show what changes when removed alone; supported role abilities also measure party-wide impact.</p>' : '';
  return `${scope}<div class="build-gear" aria-label="Abilities">${ids.map(id => {
    const a = ability(indexes, id), reason = reasons.find(r => Number(r.id) === Number(id));
    const grants = a?.grants ? [...list(a.grants.activeIds), ...list(a.grants.passiveIds)].map(g => ability(indexes, g)?.name).filter(Boolean) : [];
    const role = roleOf(Number(id), ev, moves);
    const value = role ? (hasMeasurableDelta(reason) ? `${role} ${gainText(reason)}` : role) : gainText(reason);
    const badge = hasMeasurableDelta(reason) ? gainBadge(reason) : (role ? '<span class="gain-badge gain-neutral">Role</span>' : gainBadge(reason));
    return `<details class="gear-choice is-ability" data-keep="ab-${h(id)}"><summary><b>${h(a?.name || `New ability #${id}`)}</b><span class="dim">${n(reason?.cost ?? a?.equipCost)} AP</span>${badge}</summary>
      ${value ? `<p>${h(value)}</p>` : ''}${a && description(a, indexes) ? `<p class="dim">${h(description(a, indexes))}</p>` : ''}
      ${grants.length ? `<p class="dim">Includes ${h(grants.join(', '))}.</p>` : ''}
    </details>`;
  }).join('')}</div>`;
}

/** Effects that need no slot: the character's own and the Resonance's. Gear effects are listed under their item. */
export function alwaysOnList(member, indexes) {
  const ev = member.evaluation || {}, e = member.equipment || {};
  const fromGear = new Set([e.weaponId, e.armorId, ...list(e.accessoryIds)].flatMap(id => list(lookup(indexes, 'equipment', id)?.passiveIds)).map(Number));
  const effects = list(ev.alwaysPassiveIds).map(Number).filter(id => !fromGear.has(id)).map(id => lookup(indexes, 'passives', id)).filter(Boolean);
  if (!effects.length) return '';
  return `<div class="build-gear" aria-label="Always on">${effects.map(p => `<details class="gear-choice is-ability" data-keep="always-${h(p.id)}"><summary><b>${h(p.name)}</b></summary>
    ${description(p, indexes) ? `<p class="dim">${h(description(p, indexes))}</p>` : ''}</details>`).join('')}</div>`;
}
