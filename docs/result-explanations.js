import {h} from './build-details.js?v=19';
import {encounterSummary} from './encounter-ui.js?v=8';

const list = value => Array.isArray(value) ? value : [];
const numeric = value => typeof value === 'number' && Number.isFinite(value);
const texts = value => [...new Set(list(value).filter(text => typeof text === 'string' && text.trim()))];
const bullets = rows => `<ul>${rows.map(text => `<li>${h(text)}</li>`).join('')}</ul>`;
const effectText = row => {
  const name = row.passiveName || row.name || (row.passiveId ? `Passive #${row.passiveId}` : row.type || 'Effect');
  return `${name}${row.reason ? ': ' + row.reason : ''}`;
};

export function renderResultExplanations({evaluation = {}, scenario = {}, enemyName = '', goals = [], pinned = false, evidence = {}, exhaustive = null} = {}) {
  evaluation ||= {}; scenario ||= {}; evidence ||= {};
  const assumptions = [], enemy = enemyName || scenario.enemyName;
  if (enemy) assumptions.push(`Target: ${enemy}.`);
  const labels = {damage: 'damage', stagger: 'stagger', limit: 'Limit Burst', durability: 'durability', healing: 'ally healing', protection: 'ally protection'};
  if (list(goals).length) assumptions.push(`Priorities: ${list(goals).map(goal => labels[goal] || goal).join(', ')}. Goal score combines these priorities; higher is better under the same fight conditions.`);
  if (pinned) assumptions.push('Your locked pieces restrict the search.');
  if (numeric(scenario.rounds)) assumptions.push(`${scenario.rounds} rounds, starting at full HP. Enemy HP depletion and early kills are not simulated.`);
  if (scenario.difficulty) assumptions.push(`Difficulty: ${scenario.difficulty}.`);
  if (numeric(scenario.mpPercent)) assumptions.push(`Starting MP: ${scenario.mpPercent}%. Actions use verified MP cost modifiers and normal ActionBegin Auto MP Restore. Other MP recovery and replacement actions after exhaustion are not modeled.`);
  if (typeof scenario.critical === 'boolean') assumptions.push(scenario.critical ? 'Guaranteed critical hits are enabled.' : 'Critical hits use modeled chances; guaranteed critical hits are off.');
  if (typeof scenario.broken === 'boolean') assumptions.push(scenario.broken ? 'The enemy is assumed already staggered.' : 'The enemy starts unstaggered; modeled stagger can occur during the sequence.');
  if (numeric(scenario.enemyCount)) assumptions.push(`Enemy count: ${scenario.enemyCount}.`);
  if (scenario.incomingMode !== 'boss' && numeric(scenario.incomingDamage)) assumptions.push(scenario.incomingDamage > 0
    ? `Incoming hits: one fixed ${scenario.incomingType === 'Magic' ? 'magical' : 'physical'} hit of ${scenario.incomingDamage.toLocaleString()} damage per character after acting each round, after defense and before modeled reductions. This does not predict enemy targeting or actions.`
    : 'No enemy hits are configured. Enemy actions, counters requiring hits and received-damage Limit Burst gains are not assumed.');
  if (typeof scenario.horizon === 'string' && scenario.horizon.trim()) assumptions.push(scenario.horizon);

  const analysis = evaluation.passiveAnalysis || {}, coverage = evaluation.coverage || analysis.coverage || {};
  const applied = texts(list(analysis.applied).filter(Boolean).map(effectText));
  const deferred = texts(list(analysis.deferred).filter(Boolean).map(effectText));
  const unsupported = texts(list(analysis.unsupported).filter(Boolean).map(effectText));
  const coverageLine = ['applied', 'deferred', 'unsupported'].filter(key => numeric(coverage[key]))
    .map(key => `${coverage[key]} ${key}`).join(' · ');
  const warnings = texts(evaluation.warnings);
  const passiveSearch=evaluation.jointPassiveCoverage;
  const passiveTrials=passiveSearch?`${list(passiveSearch.triedIds).length} / ${list(passiveSearch.eligibleIds).length} learned passive and Spirit sources appeared in completed trials for the selected action recipe.${passiveSearch.complete?'':' The budget ended before every source received a trial.'} Source coverage does not prove every combination was searched or every native effect is modeled.`:'';
  const sources = ['formula', 'stats', 'passives', 'search', 'calibration'].map(key => evidence[key]).filter(text => typeof text === 'string' && text.trim());
  return `<section class="result-explanations" aria-label="Estimate assumptions and limitations">
    ${encounterSummary(scenario)}
    ${evaluation.remainingHp===0 && evaluation.fightDamage===0 && scenario.incomingMode==='boss' ? '<p class="note"><strong>Defeated in every simulated fight.</strong> This build dealt zero damage against the selected boss.</p>' : ''}
    <p class="note"><strong>Modeled battle estimate.</strong> ${exhaustive ? (exhaustive.completed?'The exhaustive comparison covers the loaded catalog, your build constraints and the combat policies represented in this model.':'Exhaustive comparison is incomplete. A stronger build may still be found.'):'This bounded search shows the strongest builds found under these conditions, not a proven global optimum.'} Battle sequencing has not been calibrated against a live fight.</p>
    <details data-keep="result-assumptions"><summary>Assumptions and model limits</summary>
      ${assumptions.length ? bullets(assumptions) : '<p>Scenario settings were not supplied with this result; its assumptions cannot be shown.</p>'}
      ${passiveTrials?`<h5>Passive search coverage</h5><p>${h(passiveTrials)}</p>`:''}
      <h5>Effects in the initial damage calculation</h5>
      ${coverageLine ? `<p>${h(coverageLine)}. These counts describe this calculation, not a confidence rating.</p>` : '<p>Passive coverage was not supplied with this result.</p>'}
      ${applied.length ? `<p>Applied effects:</p>${bullets(applied)}` : ''}
      ${deferred.length ? `<p>Not applied in the initial damage calculation:</p>${bullets(deferred)}<p>Some event-based effects can be handled later in the modeled sequence. These entries alone do not mean the whole battle model excludes them.</p>` : ''}
      ${unsupported.length ? `<p>Unsupported in this passive calculation:</p>${bullets(unsupported)}` : ''}
      ${warnings.length ? `<h5>Notes for this result</h5>${bullets(warnings)}` : ''}
      ${sources.length ? `<h5>Evidence behind the model</h5>${bullets(sources)}` : ''}
      <p><a href="https://github.com/DylanElo/ffr-battle-companion/blob/main/docs/model-notes.md" target="_blank" rel="noopener">Battle model and limits</a> · <a href="https://github.com/DylanElo/ffr-battle-companion/blob/main/docs/combat-verification.md" target="_blank" rel="noopener">Arithmetic verification</a> · <a href="https://github.com/DylanElo/ffr-battle-companion/blob/main/docs/timing-verification.md" target="_blank" rel="noopener">Timing evidence</a></p>
    </details>
  </section>`;
}

export function renderCompactExplanation(input = {}) {
  const { evaluation = {}, scenario = {}, enemyName = '', exhaustive = null, open = false } = input;
  const evalSafe = evaluation || {}, scen = scenario || {};
  const rounds = numeric(scen.rounds) ? `${scen.rounds}R` : '';
  const diff = scen.difficulty || 'Normal';
  const mode = exhaustive ? (exhaustive.completed ? 'Exhaustive' : 'Bounded') : 'Simulated';
  const defeated = evalSafe.remainingHp === 0 && evalSafe.fightDamage === 0 && scen.incomingMode === 'boss';
  const coverage = evalSafe.coverage || evalSafe.passiveAnalysis?.coverage || {};
  const badgeText = [mode, rounds, diff, enemyName || scen.enemyName, numeric(coverage.unsupported) && coverage.unsupported > 0 ? `${coverage.unsupported} unsupported` : ''].filter(Boolean).join(' · ');
  const inner = renderResultExplanations(input);
  return `<div class="result-assumptions-compact">${defeated ? '<p class="note warning-note"><strong>Defeated in every simulated fight.</strong> Zero damage against this boss.</p>' : ''}<details class="compact-assumptions" data-keep="compact-assumptions"${open ? ' open' : ''}><summary><span class="assumption-pill">${h(badgeText || 'Model Assumptions')}</span><span class="dim small">Assumptions &amp; limits</span></summary>${inner}</details></div>`;
}
