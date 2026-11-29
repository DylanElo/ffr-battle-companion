import {h} from './build-details.js?v=15';

export function characterBattleSetup({character, choices, opening, selected, busy}) {
  const checked = new Set(selected);
  const selectedNames = choices.filter(item => checked.has(item.status)).map(item => item.name);
  const openingBuffs = opening.filter(effect => effect.side !== 'enemy');
  const enemyOpeners = opening.filter(effect => effect.side === 'enemy');
  const groups = [['ally', 'Buffs on ' + character.name], ['enemy', 'Debuffs on the enemy']];
  return `<details class="battle-setup" data-keep="battle-setup-${h(character.id)}">
    <summary>Battle setup${selectedNames.length ? ' · ' + h(selectedNames.join(', ')) : ''}</summary>
    ${openingBuffs.length ? `<p><strong>Active at the start</strong> · ${openingBuffs.map(effect => h(effect.name) + (effect.duration > 0 ? ' (' + h(effect.duration) + ' turns)' : ' (continuous)')).join(', ')}</p>` : ''}
    ${enemyOpeners.length ? `<p class="small">Opening effects against the enemy · ${enemyOpeners.map(effect => h(effect.name)).join(', ')}. Targeting and resistance apply.</p>` : ''}
    <p class="dim small">Assume the selected effects stay active for every attack. Automatic effects follow their own durations. Full enemy immunity still applies.</p>
    ${groups.map(([side,label]) => `<fieldset><legend>${h(label)}</legend><div class="chips">${choices.filter(effect => effect.side === side).map(effect =>
      `<label class="chip-check"><input type="checkbox" data-assume-effect="${h(effect.status)}" data-key="assume-${h(effect.status)}" ${checked.has(effect.status) ? 'checked' : ''} ${busy ? 'disabled' : ''}><span>${h(effect.name)}</span></label>`).join('')}</div></fieldset>`).join('')}
    ${selectedNames.length ? `<button type="button" class="ghost" data-plan-effects="${h(character.id)}" ${busy ? 'disabled' : ''}>Find a party for ${h(character.name)}</button>` : ''}
  </details>`;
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

export function effectCoverageDetails(rows, indexes, choices, debuffOutcome) {
  if (!rows?.length) return '';
  const names = new Map(choices.map(effect => [effect.status, effect.name]));
  const labels = {covered:'Active in time', partial:'Sometimes active in time', late:'Applied too late', unavailable:'Unavailable', unmet:'Unmet'};
  const percent = value => (100 * value).toLocaleString(undefined,{maximumFractionDigits:1}) + '%';
  const conditional = debuffOutcome === 'landed' && rows.some(row => choices.some(item => item.status === row.status && item.side === 'enemy'));
  return `<section class="effect-coverage"><h5>Effects before acting</h5>${conditional ? '<p class="dim small">Timing assumes resistible debuffs land when cast.</p>' : ''}<ul>${rows.map(row => {
    const name = indexes.characters.get(Number(row.characterId))?.name || '#' + row.characterId;
    const providers = row.providers || [];
    const used = providers.filter(provider => provider.supplied);
    const sources = (used.length ? used : providers).map(provider => {
      const actor = indexes.characters.get(Number(provider.characterId))?.name;
      const source = provider.skillId ? indexes.skills.get(Number(provider.skillId)) : indexes.passives.get(Number(provider.passiveId));
      return [actor, source?.name].filter(Boolean).join(' · ');
    }).filter(Boolean);
    const count = row.totalActions > 0 ? ` (${percent(row.coveredActions / row.totalActions)} of forecast rounds)` : '';
    const sourceLabel = used.length ? 'Supplied by ' : 'Equipped source · ';
    const rounds = row.state === 'partial' && row.roundCoverage?.length ? row.roundCoverage.map((share,i) => 'Round ' + (i+1) + ' · ' + percent(share)).join(' / ') : '';
    return `<li><strong>${h(name)} · ${h(names.get(row.status) || row.status)}</strong> — ${h(labels[row.state] || 'Unmet')}${count}${sources.length ? `<p class="small">${sourceLabel}${h([...new Set(sources)].join(', '))}</p>` : ''}${rounds ? `<p class="dim small">${h(rounds)}</p>` : ''}${row.reason && !['covered','partial'].includes(row.state) ? `<p class="dim small">${h(row.reason)}</p>` : ''}</li>`;
  }).join('')}</ul></section>`;
}
