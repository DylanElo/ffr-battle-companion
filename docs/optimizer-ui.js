// The party builder on the Party page: a short result, and what each piece does one tap away.
import {gearExplanation, abilityList, alwaysOnList, moveDetails,partySupportPolicies,supportMoves} from './build-details.js?v=15';
import {incomingControls, encounterSummary, attackMatch} from './encounter-ui.js?v=3';
import {partyBattleSetup, effectCoverageDetails} from './battle-setup-ui.js?v=2';
const h = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const list = value => Array.isArray(value) ? value : [];
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const num = value => finite(value) ? Math.round(Number(value)).toLocaleString() : '—';
const clean = value => String(value ?? '').split('::').pop();
const joined = character => clean(character.joinStatus) === 'Join' && character.usable === true;
const option = (value, label, selected) => `<option value="${h(value)}" ${selected ? 'selected' : ''}>${h(label)}</option>`;
const face = (file, size = '') => file ? `<img class="face ${size}" src="img/${file}.webp" alt="" width="128" height="128" decoding="async">` : '';
const tabName = index => index === 0 ? 'Top result' : `Option ${index + 1}`;

const expected = damage => typeof damage === 'object' && damage !== null ? damage.expected ?? damage.mean : damage;

// `support` is the party's chosen support action: its caster gives up an attack, its targets hit harder.
function memberCard(member, indexes, policies, enemy) {
  const evaluation = member.evaluation || {}, equipment = member.equipment || {};
  const character = indexes.characters.get(Number(member.characterId));
  const vision = indexes.visions.get(Number(member.visionId ?? equipment.visionId));
  const moves=supportMoves(member,policies,indexes), casting=moves.length>0, conditional=casting && moves.every(m=>m.conditional);
  const boosted=policies.filter(p=>p.characterId!==member.characterId && list(p.targetIds).map(Number).includes(Number(member.characterId)));
  const tags = [...(evaluation.canHeal ? ['Heals'] : []), ...(evaluation.canProtect ? ['Protects'] : []),
    ...boosted.map(p=>`${p.kind==='combined'?'Support':indexes.skills.get(Number(p.skillId))?.name || 'Support'} from ${indexes.characters.get(Number(p.characterId))?.name || 'an ally'}`)];
  const outOfMp = list(evaluation.mpExhaustedRounds);
  const low = evaluation.damageMin ?? evaluation.damage?.min, high = evaluation.damageMax ?? evaluation.damage?.max;
  const limits = list(evaluation.limitUses);
  const ev = member.explanationEvaluation || evaluation, alwaysOn = alwaysOnList(member, indexes);
  const passiveSearch=evaluation.jointPassiveCoverage;
  return `<article class="member" data-party-member="${h(member.characterId)}">
    <div class="member-who">${character ? face(`unit${character.id}`, 'md') : ''}<div>
      <h4>${h(character?.name || `#${member.characterId}`)}</h4>
      <span class="member-vision${vision ? '' : ' none'}">${vision && vision.portraitAvailable !== false ? face(`summon${vision.id}`, 'sm') : ''}${h(vision?.name || 'No Resonance')}</span>
    </div></div>
    <div class="member-hit">${casting ? moves.map(move=>`<span><b>${h(move.name)}</b>${move.mpCosts.length?' <small>'+h(move.mpCosts.join(' / '))+' MP per cast</small>':''}</span>`).join(' · ') : moveDetails(evaluation, indexes)}
      ${casting ? `<b class="support">${h([...new Set(moves.map(move=>move.role))].join(' / '))}</b>` : `<b title="${finite(low) && finite(high) ? `${num(low)}–${num(high)}` : ''}">${num(expected(evaluation.damage))} damage per use</b>`}</div>
    ${conditional ? `<p class="small">On other turns</p>${moveDetails(member.explanationEvaluation || evaluation,indexes)}` : ''}
    ${casting?'':attackMatch(evaluation,enemy)}
    ${limits.length ? `<p class="small member-lb">Limit Burst in round ${limits.map(u => num(u.round)).join(', ')}</p>` : ''}
    ${tags.length || outOfMp.length ? `<div class="tags">${tags.map(t => `<span>${h(t)}</span>`).join('')}${outOfMp.length ? `<span class="warn">Out of MP from round ${num(Math.min(...outOfMp))}</span>` : ''}</div>` : ''}
    ${gearExplanation(member, indexes)}
    <h5>Abilities <span class="dim">${num(ev.skillCost)} / ${num(ev.skillBudget)} AP</span></h5>
    ${abilityList(member, indexes, moves)}
    ${passiveSearch?`<details class="small"><summary>Passive search: ${list(passiveSearch.triedIds).length} / ${list(passiveSearch.eligibleIds).length} sources</summary><p>Sources appearing in completed trials for this recipe.${passiveSearch.complete?'':' Search budget limited coverage.'} This does not guarantee optimal combinations or support for every native effect. <a href="model-notes.md#damage-passive-search-coverage">Model limits</a></p></details>`:''}
    ${alwaysOn ? `<h5>Always on</h5>${alwaysOn}` : ''}
  </article>`;
}

// Before/after: the recommended setup against the saved one, both scored by the same model. Shown only when the
// saved setup could be scored; otherwise there is nothing honest to compare against.
export function comparison(now, next) {
  const parts = [], change = now.damage > 0 ? Math.round((next.damage - now.damage) / now.damage * 100) : null;
  if (change !== null) parts.push(change ? `${change > 0 ? '+' : ''}${change}% damage` : 'Same damage');
  if (next.firstStagger && now.firstStagger && next.firstStagger !== now.firstStagger) {
    const n = Math.abs(now.firstStagger - next.firstStagger);
    parts.push(`staggers ${n} round${n > 1 ? 's' : ''} ${next.firstStagger < now.firstStagger ? 'sooner' : 'later'}`);
  } else if (next.firstStagger && !now.firstStagger) parts.push('now staggers');
  else if (!next.firstStagger && now.firstStagger) parts.push('no longer staggers');
  const better = change === null ? !!(next.firstStagger && (!now.firstStagger || next.firstStagger < now.firstStagger)) : change > 0;
  return `<p class="compare"><b class="${better ? 'good' : change === 0 ? '' : 'bad'}">${h(parts.join(', ') || 'Same as now')}</b>
    <span class="dim small">vs your current setup (${num(now.damage)} per round)</span></p>`;
}

const PICTURE_SHAPES = [['wide', 'Wide'], ['square', 'Square']];
const shapeToggle = picture => `<span class="shape" role="group" aria-label="Picture shape">${PICTURE_SHAPES.map(([shape, label]) =>
  `<button type="button" class="chip" data-picture="${shape}" aria-pressed="${picture === shape}">${label}</button>`).join('')}</span>`;

function partyView(party, index, indexes, { canEquip, current, picture, busy, enemy, choices, debuffOutcome }) {
  const members = list(party.members ?? party.party), evaluated = party.evaluation || party;
  const total = evaluated.damage;
  const facts = [evaluated.firstStagger ? `Staggers in round ${evaluated.firstStagger}` : '',
    Number(evaluated.breakDamage) > 0 ? `${num(evaluated.breakDamage)} stagger per round` : ''].filter(Boolean);
  const roles = Object.values(evaluated.roleOptions || {}).filter(Boolean).map(action => {
    const caster = indexes.characters.get(action.characterId)?.name || `#${action.characterId}`;
    const skill = indexes.skills.get(action.skillId)?.name || `#${action.skillId}`;
    const targets = list(action.targetIds).map(id => indexes.characters.get(id)?.name || `#${id}`);
    const value = action.role === 'healer' ? `up to ${num(action.value)} HP across the listed allies`
      : action.percent ? `${num(action.percent)}% mitigation against matching hits` : 'cover';
    return `<li>${h(caster)} can use <b>${h(skill)}</b> for ${h(targets.join(', '))} (${h(value)}, ${num(action.mpCost)} MP).</li>`;
  });
  return `<div class="party-head">
      <div class="party">${members.map(m => face(`unit${m.characterId}`, 'md')).join('')}</div>
      <div class="party-total"><strong>${num(total)}</strong><span>damage per round</span></div>
    </div>
    ${current && finite(total) ? comparison({ damage: current.damage, firstStagger: current.firstStagger }, { damage: total, firstStagger: evaluated.firstStagger }) : ''}
    ${facts.length ? `<p class="dim small">${h(facts.join(' · '))}</p>` : ''}
    ${evaluated.supportSearchTruncated ? '<p class="dim small">Initial party on saved gear. This score uses one selected action per member. Other support plans have yet to be compared.</p>' : ''}
    ${evaluated.supportDescription ? `<p>${h(evaluated.supportDescription)}</p>` : ''}
    ${effectCoverageDetails(evaluated.effectCoverage,indexes,choices,debuffOutcome)}
    ${roles.length ? `<details data-keep="party-roles"><summary>Available party roles</summary><ul>${roles.join('')}</ul><p class="dim small">Each use takes the caster’s action. Healing capacity assumes the allies need the HP.</p></details>` : ''}
    ${busy ? '' : `<div class="toolbar">${canEquip ? `<button type="button" class="primary" data-equip-party-index="${index}">Equip in my save</button>
      <button type="button" data-apply-party-index="${index}">Edit gear</button>` : `<button type="button" class="primary" data-apply-party-index="${index}">Use this party</button>`}
      <button type="button" class="ghost" data-share-party-index="${index}" title="A picture of this party to paste into Discord">Copy image</button>${shapeToggle(picture)}</div>`}
    <div class="members">${members.map(m => memberCard(m, indexes, partySupportPolicies(evaluated), enemy)).join('')}</div>`;
}

export function renderOptimizer({ catalog, snapshot, state = {}, effectPlans = {}, result = null, busy = false, error = '', canEquip = false, fixedAgainst = false, picture = 'wide' }) {
  const indexes = Object.fromEntries(['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills', 'effects'].map(kind => [kind, new Map(list(catalog[kind]).map(item => [Number(item.id), item]))]));
  const people = list(snapshot?.characters).filter(joined).filter(c => indexes.characters.has(Number(c.id)));
  const fixed = list(state.fixedCharacterIds).map(Number);
  const choices = globalThis.CompanionPassives?.battleEffectOptions(catalog) || [];
  const results = list(result?.results), pick = Math.min(state.partyIndex || 0, Math.max(0, results.length - 1));
  const off = busy ? 'disabled' : '';
  const toggle = (id, on, label) => `<label class="chip-check"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} ${off}><span>${label}</span></label>`;
  const keptBuilds = people.filter(member=>fixed.includes(Number(member.id)) && state.fixedBuilds?.[member.id]).map(member => {
    const id=Number(member.id), build=state.fixedBuilds[id], character=indexes.characters.get(id).name;
    const gear=[build.weaponId,build.armorId,...build.accessoryIds].map(itemId=>itemId>0 ? indexes.equipment.get(itemId)?.name || '#'+itemId : 'Empty');
    const abilities=build.equippedSkillIds.filter(skillId=>skillId>0).map(skillId=>
      (indexes.skills.get(skillId) || indexes.passives.get(skillId) || indexes.masterSkills.get(skillId))?.name || '#'+skillId);
    const vision=build.visionId>0 ? indexes.visions.get(build.visionId)?.name || '#'+build.visionId : 'No Resonance';
    const action=build.actionRoute?.turn?.recipeLabel || indexes.skills.get(build.actionId)?.name;
    return `<details data-keep="party-kept-${id}"><summary>Keeping ${h(character)}’s build · ${h(vision)}</summary>
      <p class="small">${h(gear.join(' · '))}</p>
      <p class="small">${abilities.length ? h(abilities.join(' · ')) : 'No equipped abilities'}</p>
      ${action ? `<p class="small">Selected action · ${h(action)}</p>` : ''}
      <button type="button" class="ghost" data-release-party-build="${id}" ${off}>Let search change ${h(character)}’s build</button></details>`;
  }).join('');
  const settings = `<div class="party-controls">
      <div class="party-row">
        ${fixedAgainst ? '' : `<label class="against"><span class="dim small">Against</span><select id="optimizer-against" ${off}>${[['enemy', 'This enemy'], ['general', 'Any fight']].map(([id, label]) => option(id, label, (state.against || 'enemy') === id)).join('')}</select></label>`}
        <div class="party-group"><span class="dim small party-label">Build for</span><div class="chips" role="group" aria-label="Build for">${[['damage', 'Damage'], ['stagger', 'Stagger'], ['limit', 'Limit Burst'], ['durability', 'Durability'], ['healing', 'Ally healing'], ['protection', 'Ally protection'], ['support', 'Offensive support']].map(([id, label]) => `<label class="chip-check"><input type="checkbox" data-party-goal="${id}" ${list(state.goals).includes(id) ? 'checked' : ''} ${off}><span>${label}</span></label>`).join('')}</div></div>
        <div class="party-group"><span class="dim small party-label">Must have</span><div class="chips">${toggle('optimizer-healer', state.minHealers, 'Healer')}${toggle('optimizer-protector', state.minProtectors, 'Protection')}</div></div>
        <div class="party-cta">
          ${busy ? `<button type="button" data-cancel-party data-key="party-build-action">${results.length?'Stop and keep best':'Stop'}</button>` : `<button type="button" class="primary" data-solve-party data-key="party-build-action" ${people.length < 4 ? 'disabled' : ''}>${result ? 'Search again' : 'Find the best party'}</button>`}
        </div>
      </div>
      ${people.length ? `<div class="party-row party-locks-row">
        <span class="dim small party-label">Lock into party${fixed.length ? ` (${fixed.length}/4)` : ''}</span>
        <div class="locks">${people.map(c => `<label class="chip-check"><input type="checkbox" data-optimizer-lock="${c.id}" ${fixed.includes(Number(c.id)) ? 'checked' : ''} ${busy || fixed.length >= 4 && !fixed.includes(Number(c.id)) ? 'disabled' : ''}><span>${face(`unit${c.id}`, 'sm')}${h(indexes.characters.get(Number(c.id)).name)}</span></label>`).join('')}</div>
      </div>` : ''}
      ${keptBuilds}
      <div class="party-advanced-row">
        ${partyBattleSetup({people,characters:indexes.characters,choices,plans:effectPlans,fixed,busy})}
        <details class="party-expert-panel" data-keep="party-expert"><summary>Expert scenario</summary><div class="expert">
          <label>Difficulty <select id="optimizer-difficulty" ${off}>${[['save', 'From save'], ['Easy', 'Easy'], ['Normal', 'Normal'], ['Expert', 'Expert']].map(([id, label]) => option(id, label, (state.difficulty || 'save') === id)).join('')}</select></label>
          <label>MP available <input type="number" id="optimizer-mp" min="0" max="100" step="1" value="${h(state.mpPercent ?? 100)}" ${off}>%</label>
          ${incomingControls('optimizer', state, state.against !== 'general' && Number(state.enemyId) > 0, busy)}
          <label class="check"><input type="checkbox" id="optimizer-broken" ${state.broken ? 'checked' : ''} ${off}> Enemy already broken</label>
          <label class="check"><input type="checkbox" id="optimizer-critical" ${state.critical ? 'checked' : ''} ${off}> Assume critical hits</label>
        </div></details>
      </div>
    </div>`;
  let body;
  if (results.length) body = `${busy ? `<p id="party-progress" role="status">Best party so far. ${h(state.progress)}</p>` : result.stopMessage ? `<p class="dim small">${h(result.stopMessage)} Showing the best completed party.</p>` : result.approximate ? '<p class="dim small">Best party found within the search budget.</p>' : ''}
    ${!busy && results.length > 1 ? `<div class="tabs" role="tablist">${results.map((_, i) => `<button type="button" role="tab" aria-selected="${i === pick}" data-party-tab="${i}">${tabName(i)}</button>`).join('')}</div>` : ''}
    ${encounterSummary(result.scenario)}
    ${partyView(results[pick], pick, indexes, { canEquip, current: result.current, picture, busy, choices, debuffOutcome:result.scenario?.debuffOutcome,
      enemy:state.against!=='general' && catalog.enemies?.find(e=>e.id===state.enemyId) })}`;
  else if (busy) body = `<p id="party-progress" class="dim" role="status">${h(state.progress || 'Searching your characters, Resonances, gear and abilities…')}</p>`;
  else if (result) body = '<p>No legal party meeting those requirements was found within the search budget. Try changing a role requirement or unlocking a character.</p>';
  else body = `<p class="dim">${people.length < 4 ? 'You need four recruited characters to build a party.' : 'Finds the strongest party of four you can field, with their gear and Resonances.'}</p>`;
  return `<div class="party-panel" aria-busy="${busy}">${settings}${error ? `<p class="bad small" role="alert">${h(error)}</p>` : ''}${body}</div>`;
}
