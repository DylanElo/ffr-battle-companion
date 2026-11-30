import {h} from './build-details.js?v=16';

export function scenarioDifference(character,team,enemyName,saveDifficulty) {
  if (!character || !team) return '';
  const describe=s=>[(s.enemyId==='general'?'Any fight':enemyName(s.enemyId)),
    s.difficulty && s.difficulty!=='save'?s.difficulty:saveDifficulty,
    (s.mpPercent ?? 100)+'% MP',s.broken?'starts staggered':'starts unbroken',
    s.critical?'forced critical hits':'normal critical hits',
    s.debuffOutcome==='landed'?'resistible debuffs land':'guaranteed debuffs',
    s.incomingMode==='fixed'?`fixed ${s.incomingType==='Magic'?'magic':'physical'} hit of ${Number(s.incomingDamage || 0).toLocaleString()}`:'enemy move forecast'].join(' · ');
  const before=describe(character),after=describe(team);
  return before===after?'':`Character forecast uses ${before}. Team Builder uses ${after}.`;
}

export function characterBattleSetup({character, choices, opening, selected, busy, loadout, heldLabel, problem, scenarioNote}) {
  const checked = new Set(selected);
  const selectedNames = choices.filter(item => checked.has(item.status)).map(item => item.name);
  const openingBuffs = opening.filter(effect => effect.side !== 'enemy');
  const enemyOpeners = opening.filter(effect => effect.side === 'enemy');
  const groups = [['ally', 'Buffs on ' + character.name], ['enemy', 'Debuffs on the enemy']];
  return `<section class="character-team-build" aria-label="${h(character.name)}’s selected build">
    <div class="character-team-heading"><div><h3>Selected build</h3>${heldLabel?`<p class="small">${h(heldLabel)}</p>`:''}
      ${loadout ? `<p class="selected-loadout">${h(loadout.vision)} · ${h(loadout.weapon)} · ${h(loadout.abilityCount)} equipped ${loadout.abilityCount === 1 ? 'ability' : 'abilities'}${loadout.action ? ' · ' + h(loadout.action) : ''}</p><a class="small" href="#character-loadout">View gear and abilities</a>` : ''}
    </div><button type="button" class="primary" data-plan-effects="${h(character.id)}" data-key="handoff-${h(character.id)}" title="Keep this loadout and choose teammates for the selected effects" ${problem?'aria-describedby="handoff-problem"':''} ${busy || problem ? 'disabled' : ''}>Use in Team Builder</button></div>
    ${problem?`<p id="handoff-problem" class="note">${h(problem)}</p>`:''}
    ${scenarioNote?`<p class="small">${h(scenarioNote)}</p>`:''}
    <details class="battle-setup" data-keep="battle-setup-${h(character.id)}">
    <summary><strong>Buffs and debuffs</strong><span class="assumption-summary">${selectedNames.length ? h(selectedNames.join(', ')) : 'No assumed effects'}</span></summary>
    ${openingBuffs.length ? `<p><strong>Active at the start</strong> · ${openingBuffs.map(effect => h(effect.name) + (effect.duration > 0 ? ' (' + h(effect.duration) + ' turns)' : ' (continuous)')).join(', ')}</p>` : ''}
    ${enemyOpeners.length ? `<p class="small">Opening effects against the enemy · ${enemyOpeners.map(effect => h(effect.name)).join(', ')}. Targeting and resistance apply.</p>` : ''}
    <p class="dim small">The solo forecast assumes these effects last for every attack. Enemy immunity still applies.</p>
    <div class="assumption-groups">${groups.map(([side,label]) => `<fieldset><legend>${h(label)}</legend><div class="chips">${choices.filter(effect => effect.side === side).map(effect =>
      `<label class="chip-check"><input type="checkbox" data-assume-effect="${h(effect.status)}" data-key="assume-${h(effect.status)}" ${checked.has(effect.status) ? 'checked' : ''} ${busy ? 'disabled' : ''}><span>${h(effect.name)}</span></label>`).join('')}</div></fieldset>`).join('')}</div>
  </details></section>`;
}

export function characterEffectResult(requested, active, choices, applied = []) {
  const supported = Array.isArray(active) ? choices.filter(item => requested?.includes(item.status)) : [];
  const landed = supported.filter(item => active.includes(item.status));
  const blocked = supported.filter(item => !active.includes(item.status));
  const other = landed.filter(item => item.side === 'enemy' && item.badStatusCount === 0);
  const bonuses = applied.filter(row => row.kind === 'damagePerBuff' || Number.isInteger(row.badStatusInstances))
    .map(row => h(row.passiveName) + ' +' + Number(row.value).toLocaleString(undefined,{maximumFractionDigits:1}));
  return [
    landed.length && `<p class="small"><strong>Assumed active</strong> · ${h(landed.map(item => item.name).join(', '))}</p>`,
    blocked.length && `<p class="small">Blocked by immunity · ${h(blocked.map(item => item.name).join(', '))}</p>`,
    other.length && `<p class="dim small">Enemy effects that contribute zero Aggravation stacks · ${h(other.map(item => item.name).join(', '))}</p>`,
    bonuses.length && `<p class="small">Initial additive damage bonus (percentage points) · ${bonuses.join(' / ')}</p>`
  ].filter(Boolean).join('');
}

export function partyBattleSetup({people, characters, choices, plans, fixed, busy}) {
  if (!people.length) return '';
  const names = new Map(choices.map(item => [item.status, item.name]));
  const saved = people.filter(member => plans[member.id]?.length);
  const active = saved.filter(member => fixed.includes(member.id));
  return `<details class="battle-setup" data-keep="party-effects"><summary>Effects to supply${active.length ? ' · ' + active.map(member => h(characters.get(member.id).name)).join(', ') : ''}</summary>
    <p class="dim small">Include a character to prioritize their requested effects. The party must supply each effect before that character acts.</p>
    ${saved.map(member => `<label class="check"><input type="checkbox" data-optimizer-lock="${h(member.id)}" data-key="request-${h(member.id)}" ${fixed.includes(member.id) ? 'checked' : ''} ${busy || fixed.length >= 4 && !fixed.includes(member.id) ? 'disabled' : ''}> <strong>${h(characters.get(member.id).name)}</strong> · ${plans[member.id].map(key => h(names.get(key) || key)).join(', ')}</label>`).join('')}
    <label>Edit battle setup for <select id="edit-character-effects" ${busy ? 'disabled' : ''}><option value="">Choose a character</option>${people.map(member => `<option value="${h(member.id)}">${h(characters.get(member.id).name)}</option>`).join('')}</select></label>
  </details>`;
}

export function supportTurnDetails(turns, indexes, enemy) {
  if (!turns?.length) return '';
  const actorName = id => indexes.characters.get(Number(id))?.name || `Character #${id}`;
  const skillName = id => indexes.skills.get(Number(id))?.name || `Ability #${id}`;
  const nameList = new Intl.ListFormat('en', {style:'long', type:'conjunction'});
  function renderTurn(turn) {
    const wrappers = turn.wrappers?.length ? turn.wrappers.map(wrapper =>
      skillName(wrapper.skillId) + (wrapper.mpCost > 0 ? ` (${wrapper.mpCost} MP)` : '')) : turn.wrapperIds.map(skillName);
    const before = turn.beforeCharacterIds.map(actorName);
    const timing = before.length ? `Before ${nameList.format(before)} ${before.length === 1 ? 'acts' : 'act'}`
      : 'No other living ally had a normal turn left this round';
    return `<article class="support-turn"><header><h4>Round ${h(turn.round)} · ${h(actorName(turn.characterId))}${wrappers.length ? ' · '+h(wrappers.join(' → ')) : ''}</h4>
      ${Number.isFinite(turn.mpSpent) ? `<span>${h(turn.mpSpent)} MP total</span>` : ''}</header>
      ${turn.grantSkillId > 0 ? `<p>Extra action after ${h(skillName(turn.grantSkillId))}</p>` : ''}
      <p>${h(timing)}</p><ol>${turn.actions.map(action => {
        const targets = action.targetIds.map(id => action.side === 'enemy'
          ? (enemy?.name && String(enemy.id) === String(id) ? enemy.name : `Enemy #${id}`) : actorName(id));
        return `<li><b>${h(skillName(action.skillId))}</b> ${targets.length ? 'on '+h(nameList.format(targets)) : '· No recipient'}${action.landed === false ? ' · Missed' : ''}
          ${Number.isFinite(action.mpCost) ? `<span class="support-cost">${h(action.mpCost)} MP</span>` : ''}</li>`;
      }).join('')}</ol></article>`;
  }
  const openingRound = turns[0].round;
  const later = turns.filter(turn => turn.round !== openingRound);
  return `<section class="support-turns"><h3>Support action sequence</h3>
    <p class="coverage-note">Cast order, targets and MP spent in one simulated fight.</p>
    ${turns.filter(turn => turn.round === openingRound).map(renderTurn).join('')}
    ${later.length ? `<details class="result-disclosure" data-keep="later-support-turns"><summary data-key="later-support-turns">Later support turns (${h(later.length)})</summary>${later.map(renderTurn).join('')}</details>` : ''}</section>`;
}

export function effectCoverageDetails(rows, indexes, choices, debuffOutcome, policies = [], completeSetupCoverage = {}) {
  if (!rows?.length) return '';
  const effects = new Map(choices.map(effect => [effect.status, effect]));
  const nameOf = row => effects.get(row.status)?.name || row.status;
  const percent = value => Number.isFinite(value) ? (100 * value).toLocaleString(undefined,{maximumFractionDigits:1}) + '%' : '—';
  const conditional = debuffOutcome === 'landed' && rows.some(row => effects.get(row.status)?.side === 'enemy');
  const byRecipient = new Map();
  for (const row of rows) {
    const id = Number(row.characterId);
    if (!byRecipient.has(id)) byRecipient.set(id, []);
    byRecipient.get(id).push(row);
  }
  function sources(row) {
    const providers = row.providers || [], used = providers.filter(provider => provider.supplied);
    const names = [...(used.length ? used : providers)].sort((a,b) => Number(!!b.passiveId)-Number(!!a.passiveId)).map(provider => {
      const actor = indexes.characters.get(Number(provider.characterId))?.name || '#' + provider.characterId;
      const source = provider.skillId ? indexes.skills.get(Number(provider.skillId)) : indexes.passives.get(Number(provider.passiveId));
      return [actor, source?.name].filter(Boolean).join(' · ') + (provider.supplied && provider.passiveId ? ' (opening)' : '');
    });
    return names.length ? (used.length ? '' : 'Equipped source · ') + [...new Set(names)].join(' / ') : '';
  }
  function recipient(id, requests) {
    const name = indexes.characters.get(id)?.name || '#' + id;
    const active = requests.filter(row => row.state === 'covered' || row.state === 'partial');
    const joint = completeSetupCoverage?.[id];
    const showJoint = requests.length > 1 && Array.isArray(joint) && joint.length > 0 && joint.every(Number.isFinite);
    const cell = value => `<td class="${value === 1 ? 'coverage-full' : 'coverage-partial'}">${percent(value)}</td>`;
    const roundRates = rates => rates.map((share,i) => 'Round ' + (i+1) + ' · ' + percent(share)).join(' / ');
    const shortages = new Map();
    for (const row of requests.filter(row => !active.includes(row))) {
      const source = sources(row), key = JSON.stringify([row.state, row.reason, source]);
      if (!shortages.has(key)) shortages.set(key, {state:row.state, reason:row.reason, source, names:[]});
      shortages.get(key).names.push(nameOf(row));
    }
    const partials = active.filter(row => row.state === 'partial' && row.roundCoverage?.length);
    const casts = policies.filter(policy => policy.kind !== 'opener' && policy.rounds?.length && active.some(row => row.providers?.some(provider =>
      provider.supplied && provider.characterId === policy.characterId && provider.skillId === policy.skillId)));
    return `<section class="coverage-recipient"><header><h4>Before ${h(name)} acts</h4><span>${active.length} of ${requests.length} supplied</span></header>
      ${active.length || showJoint ? `<table class="coverage-table" aria-label="Effect timing before ${h(name)} acts"><thead><tr><th scope="col">Effect and source</th><th scope="col">First turn</th><th scope="col">All rounds</th></tr></thead><tbody>
        ${showJoint ? `<tr class="coverage-joint"><th scope="row">All requested effects together</th>${cell(joint[0])}${cell(joint.reduce((sum,rate)=>sum+rate,0)/joint.length)}</tr>` : ''}${active.map(row => {
        const first = row.roundCoverage?.[0], overall = row.totalActions > 0 ? row.coveredActions / row.totalActions : null;
        return `<tr><th scope="row">${h(nameOf(row))}<small>${h(sources(row))}</small></th>${cell(first)}${cell(overall)}</tr>`;
      }).join('')}</tbody></table>` : ''}
      ${[...shortages.values()].map(group => `<div class="coverage-shortage"><span>${h(({late:'Applied too late', unavailable:'Unavailable', unmet:'Unmet'})[group.state] || 'Unmet')}</span><div><strong>${h(group.names.join(', '))}</strong>${group.reason ? `<p>${h(group.reason)}</p>` : ''}${group.source ? `<small>${h(group.source)}</small>` : ''}</div></div>`).join('')}
      ${showJoint || partials.length || casts.length ? `<details class="coverage-rounds" data-keep="effect-rounds-${id}"><summary data-key="effect-rounds-${id}">Round-by-round timing</summary>
        ${showJoint ? `<p><b>All requested effects together</b> · ${h(roundRates(joint))}</p>` : ''}
        ${partials.map(row => `<p><b>${h(nameOf(row))}</b> · ${h(roundRates(row.roundCoverage))}</p>`).join('')}
        ${casts.length ? `<h5>Support casts in one sample</h5><ul>${casts.map(cast => {
          const actor = indexes.characters.get(Number(cast.characterId))?.name || '#' + cast.characterId;
          const move = indexes.skills.get(Number(cast.skillId))?.name || '#' + cast.skillId;
          return `<li>${h(actor)} · ${h(move)} · ${cast.rounds.length === 1 ? 'Round' : 'Rounds'} ${h(cast.rounds.join(', '))}${Number.isFinite(cast.mpSpent) ? ' · ' + h(cast.mpSpent) + ' MP' : ''}</li>`;
        }).join('')}</ul>` : ''}
      </details>` : ''}
    </section>`;
  }
  return `<section class="effect-coverage"><h3>Requested effects</h3>
    <p class="coverage-note">Rates show how often each effect was active before the character’s normal action.${conditional ? ' Timing assumes resistible debuffs land when cast.' : ''}</p>
    ${[...byRecipient].map(([id, requests]) => recipient(id, requests)).join('')}</section>`;
}
