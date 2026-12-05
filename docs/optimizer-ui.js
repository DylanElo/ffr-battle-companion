// The Builder uses the player's active formation and keeps reserve equipment separate from its forecast.
import {gearExplanation, abilityList, alwaysOnList, moveDetails,partySupportPolicies,supportMoves} from './build-details.js?v=20';
import {incomingControls, encounterSummary, attackMatch} from './encounter-ui.js?v=9';
import {partyBattleSetup, effectCoverageDetails, supportTurnDetails} from './battle-setup-ui.js?v=9';
const h = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const list = value => Array.isArray(value) ? value : [];
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const num = value => finite(value) ? Math.round(Number(value)).toLocaleString() : '—';
const clean = value => String(value ?? '').split('::').pop();
const joined = character => clean(character.joinStatus) === 'Join' && character.usable === true;
const option = (value, label, selected) => `<option value="${h(value)}" ${selected ? 'selected' : ''}>${h(label)}</option>`;
const face = (file, size = '') => file ? `<img class="face ${size}" src="img/${file}.webp" alt="" width="128" height="128" decoding="async">` : '';
// A party search can take many minutes, so it shows its step, how far through that step it is, and the time.
const STEP_LABELS = {options: 'Building each character’s options', parties: 'Comparing active loadouts', finish: 'Refining active builds', bench: 'Equipping the bench'};
const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
// Party search depth: a wall-clock budget for the whole search. Full has none and can take many minutes.
export const SEARCH_DEPTHS = {
  fast: {ms: 5000, label: 'Fast (about 5 s)'},
  deep: {ms: 20000, label: 'Deep (about 20 s)'},
  full: {ms: 0, label: 'Full (no time limit, can take many minutes)'},
};
/** "4:12 elapsed · about 21 min left in this step": the estimate appears once the step has finished part of its work. */
export function partyTimeText(state = {}, now = Date.now()) {
  if (!Number.isFinite(state.startedAt)) return '';
  const elapsed = now - state.startedAt;
  // A timed search knows its end: count down to it, then say it is wrapping up.
  if (state.budgetMs > 0) {
    const left = Math.ceil((state.budgetMs - elapsed) / 1000);
    return `${clock(elapsed)} elapsed · ${left > 0 ? `about ${left} s left` : 'finishing the best party found'}`;
  }
  const parts = [`${clock(elapsed)} elapsed`], stage = state.stage, done = Number(stage?.done), total = Number(stage?.total);
  if (stage?.startedAt && done > 0 && total > done) {
    // Finished items set the pace. Time already spent on the current one comes off, but the estimate never drops
    // below what the untouched items still need, so it counts down between items instead of creeping up.
    const doneAt = Number.isFinite(stage.doneAt) ? stage.doneAt : now, perItem = (doneAt - stage.startedAt) / done;
    const left = Math.max(perItem * (total - done) - (now - doneAt), perItem * (total - done - 1));
    parts.push(left < 60000 ? 'under a minute left in this step' : `about ${Math.round(left / 60000)} min left in this step`);
  }
  return parts.join(' · ');
}
export function partyStepText(stage) {
  if (!stage?.key) return 'Preparing the search';
  const count = Number(stage.total) > 0 ? ` · ${Math.min(Number(stage.done) || 0, stage.total)} of ${stage.total} done` : '';
  return `Step ${stage.step} of ${stage.steps} · ${STEP_LABELS[stage.key] || stage.key}${count}`;
}
// A timed search fills the bar by elapsed time; otherwise it shows the current step's count, or is indeterminate without one.
export const partyStepPercent = (stage, state = {}, now = Date.now()) => state.budgetMs > 0 && Number.isFinite(state.startedAt) ?
  Math.min(99, Math.round(100 * (now - state.startedAt) / state.budgetMs)) :
  Number(stage?.total) > 0 ? Math.round(100 * Math.min(Number(stage.done) || 0, stage.total) / stage.total) : null;
function partyProgress(state = {}, fallback) {
  const value = partyStepPercent(state.stage, state);
  return `<div class="party-progress">
    <p id="party-step" role="status">${h(partyStepText(state.stage))}</p>
    <progress id="party-bar" max="100"${value == null ? '' : ` value="${value}"`} aria-labelledby="party-step">${value == null ? '' : value + '%'}</progress>
    <p class="dim small" id="party-time">${h(partyTimeText(state))}</p>
    <p class="dim small party-detail" id="party-progress">${h(state.progress || fallback)}</p>
  </div>`;
}

const tabName = index => index === 0 ? 'Top result' : `Option ${index + 1}`;

const expected = damage => typeof damage === 'object' && damage !== null ? damage.expected ?? damage.mean : damage;

function activeMemberForecast(member, indexes, policies, enemy, supportTurns, moves) {
  const evaluation = member.evaluation || {}, casting = moves.length > 0;
  const conditional = casting && moves.every(move => move.conditional);
  const actualCasts=supportTurns.flatMap(turn=>turn.actions.map(action=>({...action,characterId:turn.characterId})));
  const otherPolicies=policies.filter(p=>p.kind!=='opener' && !(p.kind==='requested' &&
    (indexes.skills.get(Number(p.skillId))?.relation==='Enemies' || actualCasts.some(c=>c.characterId===p.characterId && c.skillId===p.skillId))));
  const boosted=[...actualCasts.filter(c=>c.side==='ally' && c.landed!==false),...otherPolicies].filter(p=>p.characterId!==member.characterId && list(p.targetIds).map(Number).includes(Number(member.characterId)));
  const tags = [...(evaluation.canHeal ? ['Heals'] : []), ...(evaluation.canProtect ? ['Protects'] : []),
    ...new Set(boosted.map(p=>`${p.kind==='combined'?'Support':indexes.skills.get(Number(p.skillId))?.name || 'Support'} from ${indexes.characters.get(Number(p.characterId))?.name || 'an ally'}`))];
  const outOfMp = list(evaluation.mpExhaustedRounds);
  const low = evaluation.damageMin ?? evaluation.damage?.min, high = evaluation.damageMax ?? evaluation.damage?.max;
  const limits = list(evaluation.limitUses);
  return `<div class="member-hit">${casting ? moves.map(move=>`<span><b>${h(move.name)}</b>${move.mpCosts.length?' <small>'+h(move.mpCosts.join(' / '))+' MP per cast</small>':''}</span>`).join(' · ') : moveDetails(evaluation, indexes)}
      ${casting ? `<b class="support">${h([...new Set(moves.map(move=>move.role))].join(' / '))}</b>` : `<b title="${finite(low) && finite(high) ? `${num(low)}–${num(high)}` : ''}">${num(expected(evaluation.damage))} damage per use</b>`}</div>
    ${conditional ? `<p class="small">On other turns</p>${moveDetails(member.explanationEvaluation || evaluation,indexes)}` : ''}
    ${casting?'':attackMatch(evaluation,enemy)}
    ${limits.length ? `<p class="small member-lb">Limit Burst in round ${limits.map(u => num(u.round)).join(', ')}</p>` : ''}
    ${tags.length || outOfMp.length ? `<div class="tags">${tags.map(t => `<span>${h(t)}</span>`).join('')}${outOfMp.length ? `<span class="warn">Out of MP from round ${num(Math.min(...outOfMp))}</span>` : ''}</div>` : ''}`;
}

function memberCard(member, indexes, policies, enemy, expandedMemberId, supportTurns, reserve = false) {
  const evaluation = member.evaluation || {}, equipment = member.equipment || {};
  const character = indexes.characters.get(Number(member.characterId));
  const vision = indexes.visions.get(Number(member.visionId ?? equipment.visionId));
  const moves = reserve ? [] : supportMoves(member, policies, indexes, supportTurns);
  const forecast = reserve ? `<div class="member-hit">${moveDetails(evaluation, indexes)}</div>`
    : activeMemberForecast(member, indexes, policies, enemy, supportTurns, moves);
  const ev = member.explanationEvaluation || evaluation, alwaysOn = alwaysOnList(member, indexes);
  const passiveSearch=evaluation.jointPassiveCoverage;
  return `<article class="member" id="party-build-${h(member.characterId)}" data-party-member="${h(member.characterId)}" aria-labelledby="party-member-${h(member.characterId)}"${Number(member.characterId) === expandedMemberId ? '' : ' hidden'}>
    <div class="member-who">
      <h4>${h(character?.name || `#${member.characterId}`)}</h4>
      <span class="member-vision${vision ? '' : ' none'}">${vision && vision.portraitAvailable !== false ? face(`summon${vision.id}`, 'sm') : ''}${h(vision?.name || 'No Resonance')}</span>
    </div><div class="member-loadout-body">
    ${forecast}
    ${gearExplanation(member, indexes)}
    <h5>Abilities <span class="dim">${num(ev.skillCost)} / ${num(ev.skillBudget)} AP</span></h5>
    ${abilityList(member, indexes, moves)}
    ${passiveSearch?`<details class="small" data-keep="passive-search-${h(member.characterId)}"><summary>Passive search: ${list(passiveSearch.triedIds).length} / ${list(passiveSearch.eligibleIds).length} sources</summary><p>Sources appearing in completed trials for this recipe.${passiveSearch.complete?'':' Search budget limited coverage.'} This does not guarantee optimal combinations or support for every native effect. <a href="https://github.com/DylanElo/ffr-battle-companion/blob/main/docs/model-notes.md#damage-passive-search-coverage" target="_blank" rel="noopener">Model limits</a></p></details>`:''}
    ${alwaysOn ? `<h5>Always on</h5>${alwaysOn}` : ''}
  </div></article>`;
}

// Before/after: the recommended setup against the saved one, both scored by the same model. Shown only when the
// saved setup could be scored; otherwise there is nothing honest to compare against.
export function comparison(now, next, baseline = 'your current setup') {
  const parts = [], change = now.damage > 0 ? Math.round((next.damage - now.damage) / now.damage * 100) : null;
  if (change !== null) parts.push(change ? `${change > 0 ? '+' : ''}${change}% damage` : 'Same damage');
  if (next.firstStagger && now.firstStagger && next.firstStagger !== now.firstStagger) {
    const n = Math.abs(now.firstStagger - next.firstStagger);
    parts.push(`staggers ${n} round${n > 1 ? 's' : ''} ${next.firstStagger < now.firstStagger ? 'sooner' : 'later'}`);
  } else if (next.firstStagger && !now.firstStagger) parts.push('now staggers');
  else if (!next.firstStagger && now.firstStagger) parts.push('no longer staggers');
  const better = change === null ? !!(next.firstStagger && (!now.firstStagger || next.firstStagger < now.firstStagger)) : change > 0;
  return `<p class="compare"><b class="${better ? 'good' : change === 0 ? '' : 'bad'}">${h(parts.join(', ') || 'Same as now')}</b>
    <span class="dim small">vs ${h(baseline)} (${num(now.damage)} per round)</span></p>`;
}

const PICTURE_SHAPES = [['wide', 'Wide'], ['square', 'Square']];
const shapeToggle = picture => `<span class="shape" role="group" aria-label="Picture shape">${PICTURE_SHAPES.map(([shape, label]) =>
  `<button type="button" class="chip" data-picture="${shape}" data-key="party-picture-${shape}" aria-pressed="${picture === shape}">${label}</button>`).join('')}</span>`;

function partyView(party, index, indexes, { canEquip, current, picture, busy, enemy, choices, scenario, state, note, expandedMemberId, stopped = false }) {
  const members = list(party.members ?? party.party), evaluated = party.evaluation || party;
  const total = evaluated.damage, policies = partySupportPolicies(evaluated);
  const matchup = [scenario?.difficulty, scenario?.enemyName || enemy?.name, scenario?.rounds && `${num(scenario.rounds)} rounds`].filter(Boolean);
  const encounter = encounterSummary(scenario);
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
  const bench = list(party.benchMembers);
  function lineup(group, label, reserve = false) {
    const buttons = group.map(member => {
      const id = Number(member.characterId), name = indexes.characters.get(id)?.name || '#' + id;
      const vision = indexes.visions.get(Number(member.visionId ?? member.equipment?.visionId)), kept = !!state.fixedBuilds?.[id];
      return `<li${kept ? ' class="lineup-kept"' : ''}><button type="button" id="party-member-${id}" data-key="party-member-${id}" data-party-loadout="${id}" aria-controls="party-build-${id}" aria-expanded="${id === expandedMemberId}" aria-label="${h(name)}’s build · ${h(vision?.name || 'No Resonance')}${kept ? ' · Kept build' : ''}">${face('unit'+id, 'md')}<span class="lineup-name"><strong>${h(name)}</strong><span>${h(vision?.name || 'No Resonance')}</span>${kept ? '<small>Kept build</small>' : ''}</span></button></li>`;
    }).join('');
    return `<section class="result-formation${reserve?' result-bench':''}"><h3>${label}</h3>
      ${reserve ? '<p class="dim small">Equipped from the remaining stock. Only the active party fights in the forecast.</p>' : ''}
      <ol class="result-lineup" aria-label="${label} builds">${buttons}</ol>
      ${group.map(member => memberCard(member, indexes, reserve ? [] : policies, enemy, expandedMemberId, reserve ? [] : list(evaluated.supportOpeners), reserve)).join('')}</section>`;
  }
  const title = busy ? 'Build in progress' : stopped ? 'Build stopped' : 'Party build';
  return `<section class="party-result" aria-labelledby="party-result-title">
    <header class="result-heading"><div><h2 id="party-result-title" tabindex="-1">${title}</h2>${matchup.length ? `<p>${h(matchup.join(' · '))}</p>` : ''}</div>
      ${busy ? `<button type="button" data-cancel-party data-key="party-build-action">Stop and keep best</button>` : `<div class="result-actions">${canEquip ? `<button type="button" class="primary" data-equip-party-index="${index}" data-key="equip-result">Equip in my save</button>
      <button type="button" data-apply-party-index="${index}" data-key="edit-result">Use loadouts</button>` : `<button type="button" class="primary" data-apply-party-index="${index}" data-key="apply-result">Use loadouts</button>`}</div>`}
    </header>
    ${busy ? partyProgress(state, 'Refining this party…') : ''}
    <div class="result-score"><div><strong>${num(total)}</strong><span>active party damage per round</span></div>${facts.length ? `<p>${h(facts.join(' · '))}</p>` : ''}</div>
    ${current && finite(total) ? comparison(current, evaluated, 'the selected party on saved gear') : ''}
    ${note ? `<p class="result-note">${h(note)}</p>` : ''}
    ${lineup(members,'Active party')}
    ${bench.length ? lineup(bench,'Bench',true) : ''}
    ${effectCoverageDetails(evaluated.effectCoverage,indexes,choices,scenario?.debuffOutcome,policies,evaluated.completeSetupCoverage)}
    ${supportTurnDetails(evaluated.supportOpeners,indexes,enemy || {id:scenario?.enemyId,name:scenario?.enemyName})}
    ${evaluated.supportDescription || evaluated.supportSearchTruncated || encounter || roles.length ? `<details class="result-disclosure" data-keep="party-forecast"><summary data-key="party-forecast">Forecast details</summary><div>
      ${evaluated.supportSearchTruncated ? '<p>The search has more support plans to compare.</p>' : ''}
      ${evaluated.supportDescription ? `<h4>Support actions</h4><p>${h(evaluated.supportDescription)}</p>` : ''}
      ${roles.length ? `<h4>Available party roles</h4><ul>${roles.join('')}</ul><p class="dim small">Each use takes the caster’s action. Healing capacity assumes the allies need the HP.</p>` : ''}
      ${encounter}
    </div></details>` : ''}
    ${busy ? '' : `<details class="result-disclosure" data-keep="party-share"><summary data-key="party-share">Share party image</summary><div class="toolbar"><button type="button" data-share-party-index="${index}" data-key="party-copy">Copy image</button>${shapeToggle(picture)}</div></details>`}
  </section>`;
}

const partyGoals = [
  ['damage','Damage'], ['stagger','Stagger'], ['limit','Limit Burst'], ['durability','Durability'],
  ['healing','Ally healing'], ['protection','Ally protection'], ['support','Offensive support']
];

function keptMemberBuild(id,build,indexes,busy) {
  const character=indexes.characters.get(id)?.name || '#' + id;
  const gear=[build.weaponId,build.armorId,...list(build.accessoryIds)].map(itemId=>
    itemId>0 ? indexes.equipment.get(itemId)?.name || '#'+itemId : 'Empty');
  const abilities=list(build.equippedSkillIds).filter(skillId=>skillId>0).map(skillId=>
    (indexes.skills.get(skillId) || indexes.passives.get(skillId) || indexes.masterSkills.get(skillId))?.name || '#'+skillId);
  const vision=build.visionId>0 ? indexes.visions.get(build.visionId)?.name || '#'+build.visionId : 'No Resonance';
  const action=build.actionRoute?.turn?.recipeLabel || indexes.skills.get(build.actionId)?.name;
  return `<details class="setup-kept" data-keep="party-kept-${id}">
    <summary data-key="party-kept-${id}">${build.visionId>0 && indexes.visions.get(build.visionId)?.portraitAvailable!==false ? face('summon'+build.visionId,'sm') : ''}<span>Keeping ${h(character)}’s build · ${h(vision)}</span></summary>
    <div class="setup-kept-body"><dl>
      <dt>Equipment</dt><dd>${h(gear.join(' · '))}</dd>
      <dt>Abilities</dt><dd>${abilities.length ? h(abilities.join(' · ')) : 'No equipped abilities'}</dd>
      ${action ? `<dt>Selected action</dt><dd>${h(action)}</dd>` : ''}
    </dl><button type="button" class="ghost" data-release-party-build="${id}" data-key="release-build-${id}" ${busy?'disabled':''}>Let the builder change ${h(character)}’s loadout</button></div>
  </details>`;
}

function partySetup({people,indexes,choices,effectPlans,state,busy,hasResults,fixedAgainst}) {
  const off = busy ? 'disabled' : '';
  const available = new Set(people.map(c => Number(c.id)));
  const active = Array.from({length:4}, (_,i) => available.has(Number(state.manualPartyIds?.[i])) ? Number(state.manualPartyIds[i]) : 0);
  const bench = list(state.benchIds).filter(id => available.has(Number(id))).slice(0,4).map(Number);
  const activeIds = active.filter(Boolean);
  const name = id => indexes.characters.get(id)?.name || '#' + id;
  function seat(id, i, reserve) {
    const group = reserve ? 'Bench' : 'Active', slot = group + ' slot ' + (i + 1);
    const key = (reserve ? 'party-bench-' : 'party-seat-') + i;
    const options = people.map(person => {
      const other = Number(person.id), activeAt = active.indexOf(other), benchAt = bench.indexOf(other);
      const location = activeAt >= 0 ? ' · Active ' + (activeAt + 1) : benchAt >= 0 ? ' · Bench ' + (benchAt + 1) : '';
      return option(other, name(other) + (other === id ? '' : location), other === id);
    });
    const effectCount = reserve ? 0 : list(effectPlans[id]).length;
    const notes = [state.fixedBuilds?.[id] ? 'Kept build' : '', effectCount ? effectCount + ' requested effect' + (effectCount === 1 ? '' : 's') : ''].filter(Boolean);
    return `<li class="setup-seat${id ? '' : ' empty-seat'}">
      <label for="${key}"><span>Slot ${i + 1}</span>${id ? face('unit'+id, reserve ? 'sm' : 'md') : '<span class="face empty" aria-hidden="true"></span>'}</label>
      <div class="seat-controls"><select id="${key}" data-${reserve ? 'party-bench-seat' : 'party-seat'}="${i}" data-key="${key}" aria-label="${slot}" ${off || (!people.length ? 'disabled' : '')}>
        ${option(0, id ? 'Clear slot' : reserve ? 'Add reserve' : 'Choose member', !id)}${options.join('')}
      </select>
      ${id ? `<button type="button" class="ghost" data-edit-party-character="${id}" data-key="edit-seat-${id}" aria-label="Edit ${h(name(id))}’s build" ${off}>Edit build</button>` : ''}
      ${notes.length ? `<small>${h(notes.join(' · '))}</small>` : ''}</div>
    </li>`;
  }
  const goalChip=([id,label])=>`<label class="setup-choice"><input type="checkbox" data-party-goal="${id}" data-key="party-goal-${id}" ${list(state.goals).includes(id)?'checked':''} ${off}><span>${label}</span></label>`;
  const roleCheck=(id,value,label)=>`<label class="setup-role"><input type="checkbox" id="optimizer-${id}" data-key="optimizer-${id}" ${value?'checked':''} ${off}>${label}</label>`;
  const kept = [...activeIds,...bench].filter(id => state.fixedBuilds?.[id]);
  const emptyHint = !people.length ? 'A recruited character is needed to build a party.' : 'Choose at least one active member to build.';
  return `<section class="party-controls party-setup" aria-labelledby="party-setup-title">
    <header class="setup-heading"><h2 id="party-setup-title">Active party</h2><div class="setup-run">
      ${!busy ? `<button type="button" class="primary" data-solve-party data-key="party-build-action" ${activeIds.length ? '' : 'disabled aria-describedby="party-roster-hint"'}>Build</button>`
        : !hasResults ? '<button type="button" data-cancel-party data-key="party-build-action">Stop build</button>' : ''}
    </div></header>
    <ol class="setup-seats" aria-label="Active party slots">${active.map((id,i)=>seat(id,i,false)).join('')}</ol>
    ${!activeIds.length ? `<p class="setup-hint" id="party-roster-hint">${emptyHint}</p>` : ''}
    <details class="setup-bench" data-keep="party-bench"><summary data-key="party-bench">Bench
      <span class="seat-summary">${h(bench.length ? bench.map(name).join(' · ') : 'Optional')}</span></summary>
      <p class="setup-hint">Equip up to four reserves with the stock left after building the active party.</p>
      <ol class="setup-seats bench-seats" aria-label="Bench slots">${(bench.length < 4 ? [...bench,0] : bench).map((id,i)=>seat(id,i,true)).join('')}</ol>
    </details>
    <details class="setup-settings" data-keep="party-expert"><summary data-key="party-expert">Fight &amp; build settings</summary>
      <div class="setup-advanced">
        ${fixedAgainst ? '' : `<label class="against"><span>Against</span><select id="optimizer-against" data-key="optimizer-against" ${off}>${[['enemy','This enemy'],['general','Any fight']].map(([id,label])=>option(id,label,(state.against || 'enemy')===id)).join('')}</select></label>`}
        <div class="setup-priorities"><h3 id="party-priorities-title">Build priorities</h3>
          <div class="setup-goals" role="group" aria-labelledby="party-priorities-title">${partyGoals.map(goalChip).join('')}</div>
          <fieldset class="setup-roles"><legend>Required roles</legend>${roleCheck('healer',state.minHealers,'Healer')}${roleCheck('protector',state.minProtectors,'Protector')}</fieldset>
        </div>
        ${partyBattleSetup({characters:indexes.characters,choices,plans:effectPlans,activeIds})}
        ${kept.length ? `<section class="kept-loadouts"><h3>Kept loadouts</h3>${kept.map(id=>keptMemberBuild(id,state.fixedBuilds[id],indexes,busy)).join('')}</section>` : ''}
        <section class="party-expert-panel"><h3>Battle assumptions</h3><div class="expert">
          <label>Difficulty <select id="optimizer-difficulty" data-key="optimizer-difficulty" ${off}>${[['save','From save'],['Easy','Easy'],['Normal','Normal'],['Expert','Expert']].map(([id,label])=>option(id,label,(state.difficulty || 'save')===id)).join('')}</select></label>
          <label>MP available (%) <input type="number" id="optimizer-mp" data-key="optimizer-mp" min="0" max="100" step="1" value="${h(state.mpPercent??100)}" ${off}></label>
          ${incomingControls('optimizer', state, state.against!=='general' && Number(state.enemyId)>0, busy)}
          <label class="check"><input type="checkbox" id="optimizer-broken" data-key="optimizer-broken" ${state.broken?'checked':''} ${off}> Enemy already broken</label>
          <label class="check"><input type="checkbox" id="optimizer-critical" data-key="optimizer-critical" ${state.critical?'checked':''} ${off}> Assume critical hits</label>
        </div></section>
      </div>
    </details>
  </section>`;
}

const catalogIndexesCache = new WeakMap();
export function renderOptimizer({ catalog, snapshot, state = {}, effectPlans = {}, result = null, busy = false, error = '', canEquip = false, fixedAgainst = false, picture = 'wide', expandedMemberId = null }) {
  let indexes = catalogIndexesCache.get(catalog);
  if (!indexes) {
    indexes = Object.fromEntries(['characters', 'visions', 'equipment', 'skills', 'passives', 'masterSkills', 'effects'].map(kind => [kind, new Map(list(catalog[kind]).map(item => [Number(item.id), item]))]));
    if (catalog && typeof catalog === 'object') catalogIndexesCache.set(catalog, indexes);
  }
  const people = list(snapshot?.characters).filter(joined).filter(c => indexes.characters.has(Number(c.id)));
  const choices = globalThis.CompanionPassives?.battleEffectOptions(catalog) || [];
  const results = list(result?.results), pick = Math.min(state.partyIndex || 0, Math.max(0, results.length - 1));
  const settings=partySetup({people,indexes,choices,effectPlans,state,busy,hasResults:results.length>0,fixedAgainst});
  const alert = error ? `<p class="bad small" role="alert">${h(error)}</p>` : '';
  if (results.length) {
    const note = busy ? '' : result.stopMessage ? result.stopMessage + ' Showing the best completed loadouts.'
      : result.approximate ? 'Best loadouts found within the search budget.' : '';
    const forecast = partyView(results[pick], pick, indexes, {canEquip, current:result.current, picture, busy, choices,
      scenario:result.scenario, state, note, expandedMemberId, stopped:!busy && !!result.stopMessage, enemy:state.against!=='general' && catalog.enemies?.find(e=>e.id===state.enemyId)});
    const alternatives = !busy && results.length > 1 ? `<details class="result-disclosure party-alternates" data-keep="party-alternates">
      <summary data-key="party-alternates">Compare ${results.length} loadouts</summary><div class="alternate-options">${results.map((party, i) => {
        return `<button type="button" aria-pressed="${i === pick}" data-party-tab="${i}" data-key="party-option-${i}"><b>${tabName(i)}</b><strong>${num((party.evaluation || party).damage)} damage per round</strong></button>`;
      }).join('')}</div></details>` : '';
    return `<div class="party-panel" aria-busy="${busy}">${alert}
      <details class="result-disclosure party-edit" data-keep="party-edit-setup"><summary data-key="party-edit-setup">Edit party</summary>${settings}</details>
      ${forecast}${alternatives}</div>`;
  }
  const status = busy ? partyProgress(state, 'Checking Resonances, gear and abilities…')
    : result ? '<p role="status">No loadouts met the requirements for this active party within the search budget. Check the kept builds and required roles.</p>' : '';
  return `<div class="party-panel" aria-busy="${busy}">${alert}${status}${settings}</div>`;
}
