import {h} from './build-details.js?v=20';

const statusNames = {
  Paralyzation: 'Paralysis', Stoned: 'Petrify', Charme: 'Charm', Gravide: 'Gravity', InstantDeath: 'Instant Death',
  AttackDown: 'Debrave', DeffenceDown: 'Deprotect', IntelligenceDown: 'Defaith', MindDown: 'Deshell',
};
export const statusName = status => statusNames[status] || status;

export function incomingControls(prefix, state, namedEnemy, busy) {
  const fixed = state.incomingMode === 'fixed' || (!state.incomingMode && state.incomingDamage > 0);
  const disabled = busy ? ' disabled' : '';
  return `<label>Incoming attacks <select id="${prefix}-incoming-mode"${disabled} data-key="${prefix}-incoming-mode">
    <option value="boss"${fixed ? '' : ' selected'}>${namedEnemy ? 'Use this enemy’s moves' : 'No specific enemy moves'}</option>
    <option value="fixed"${fixed ? ' selected' : ''}>Set a fixed hit</option>
  </select></label>
  <label class="check"><input type="checkbox" id="${prefix}-debuff-landed"${state.debuffOutcome==='landed'?' checked':''}${disabled} data-key="${prefix}-debuff-landed"> Assume resistible debuffs from modeled actions land</label>
  ${fixed ? `<label>Hit damage <input type="number" id="${prefix}-incoming-damage" value="${h(state.incomingDamage ?? 0)}" min="0" max="99999999" step="1"${disabled} data-key="${prefix}-incoming-damage"></label>
    <label>Hit type <select id="${prefix}-incoming-type"${disabled} data-key="${prefix}-incoming-type"><option value="Physic"${state.incomingType === 'Magic' ? '' : ' selected'}>Physical</option><option value="Magic"${state.incomingType === 'Magic' ? ' selected' : ''}>Magic</option></select></label>
    <p class="dim small">One hit per character each round, after defense and before damage reductions. Set damage to 0 to turn hits off.</p>`
    : `<p class="dim small">${namedEnemy ? 'Estimates incoming damage from known moves and the build’s defenses.' : 'Select a specific enemy to include its moves in the estimate.'}</p>`}`;
}

export function encounterSummary(scenario) {
  if (!scenario) return '';
  const {summary, skills = [], scriptedSkills = [], statusThreats = [], statusGear = []} = scenario.bossThreat || {};
  const names = [...new Set(skills.map(skill => skill.name).filter(Boolean))];
  const scripted = scriptedSkills.map(skill => `${skill.name} (${skill.damageType === 'Magic' ? 'magic' : 'physical'})`);
  const ailments = [...new Set(statusThreats.map(t => `${t.skillName} (${statusName(t.status)})`))];
  const gear = statusGear.map(item => `${item.name} (${item.statuses.map(statusName).join(', ')})`);
  const resistances = Object.entries(scenario.resistedDebuffs || {}).map(([status, resistance]) =>
    `${statusName(status)} ${resistance}`);
  const assumptions = resistances.length ? `<p class="small">Status resistance · ${h(resistances.join(', '))}. ${scenario.debuffOutcome === 'landed' ? 'The forecast assumes partially resisted defense debuffs land. Immunity still applies.' : 'The forecast credits defense debuffs only against unresisted targets.'} The application rate for these effects is unverified.</p>` : '';
  if (scenario.incomingMode !== 'boss' || !scenario.bossThreat) return assumptions;
  return `<section class="encounter-summary"><h5>${h(scenario.enemyName || 'Enemy')} attacks</h5>
    ${names.length ? `<p>${h(names.join(', '))}</p>` : ''}
    ${scripted.length ? `<p class="small">Other listed attacks include ${h(scripted.join(', '))}. Their triggers and frequencies are unknown. The HP forecast uses the weighted moves above.</p>` : ''}
    ${ailments.length ? `<p class="small">Listed status moves include ${h(ailments.join(', '))}. Their effects on later turns are outside the forecast.</p>` : ''}
    ${gear.length ? `<p class="small">Owned gear with matching status resistance includes ${h(gear.join(', '))}.</p>` : ''}
    ${summary ? `<p class="dim small">${h(summary)}</p>` : ''}${assumptions}</section>`;
}

export function attackMatch(evaluation, enemy) {
  if (!enemy) return '';
  const elements = new Set((evaluation.damageElements || []).map(e => String(e).split('::').pop()));
  const match = Object.entries(enemy.resistances || {}).filter(([key, value]) =>
    elements.has(key.split('::').pop()) && String(value).split('::').pop() !== 'None');
  const messages = match.map(([key, value]) => {
    const element = key.split('::').pop();
    const effect = {Weakness: 'hits a weakness', Halved: 'deals reduced damage', Absorb: 'is absorbed', Invalid: 'is nullified'}[String(value).split('::').pop()];
    return effect ? `${element} ${effect} against ${enemy.name}.` : '';
  }).filter(Boolean);
  return messages.length ? `<p class="small">${h(messages.join(' '))}</p>` : '';
}
