import {h} from './build-details.js?v=14';

export function incomingControls(prefix, state, namedEnemy, busy) {
  const fixed = state.incomingMode === 'fixed' || (!state.incomingMode && state.incomingDamage > 0);
  const disabled = busy ? ' disabled' : '';
  return `<label>Incoming attacks <select id="${prefix}-incoming-mode"${disabled}>
    <option value="boss"${fixed ? '' : ' selected'}>${namedEnemy ? 'Use this enemy’s moves' : 'No specific enemy moves'}</option>
    <option value="fixed"${fixed ? ' selected' : ''}>Set a fixed hit</option>
  </select></label>
  ${fixed ? `<label>Hit damage <input type="number" id="${prefix}-incoming-damage" value="${h(state.incomingDamage ?? 0)}" min="0" max="99999999" step="1"${disabled}></label>
    <label>Hit type <select id="${prefix}-incoming-type"${disabled}><option value="Physic"${state.incomingType === 'Magic' ? '' : ' selected'}>Physical</option><option value="Magic"${state.incomingType === 'Magic' ? ' selected' : ''}>Magic</option></select></label>
    <p class="dim small">One hit per character each round, after defense and before damage reductions. Set damage to 0 to turn hits off.</p>`
    : `<p class="dim small">${namedEnemy ? 'Estimates incoming damage from known moves and the build’s defenses.' : 'Select a specific enemy to include its moves in the estimate.'}</p>`}`;
}

export function encounterSummary(scenario) {
  if (scenario?.incomingMode !== 'boss' || !scenario.bossThreat) return '';
  const {summary, skills = [], statusThreats = []} = scenario.bossThreat;
  const names = [...new Set(skills.map(skill => skill.name).filter(Boolean))];
  const ailments = [...new Set(statusThreats.map(t => `${t.skillName} (${t.status})`))];
  return `<section class="encounter-summary"><h5>${h(scenario.enemyName || 'Enemy')} attacks</h5>
    ${names.length ? `<p>${h(names.join(', '))}</p>` : ''}
    ${ailments.length ? `<p class="small">Listed status moves include ${h(ailments.join(', '))}. Their effects on later turns are outside the forecast.</p>` : ''}
    ${summary ? `<p class="dim small">${h(summary)}</p>` : ''}</section>`;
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
