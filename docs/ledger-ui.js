// Combat timeline ledger and side-by-side build diff inspector for the 3-pane workbench.
// Strictly CSP-clean: zero inline style attributes; progress bars use native <progress>.
import { h } from './build-details.js?v=20';

const list = value => (Array.isArray(value) ? value : []);
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const fmt = (value, digits = 0) =>
  Math.round(num(value) * 10 ** digits) / 10 ** digits;
const n = (value, digits = 0) =>
  num(value).toLocaleString(undefined, { maximumFractionDigits: digits });
const signed = (value, digits = 0) => {
  const v = fmt(value, digits);
  if (Math.abs(v) < 1e-6) return '0';
  return `${v > 0 ? '+' : '−'}${Math.abs(v).toLocaleString(undefined, { maximumFractionDigits: digits })}`;
};

function nameOf(kind, id, indexes) {
  const map = indexes?.[kind];
  return map?.get?.(Number(id))?.name || null;
}

function actorName(row, indexes, enemyName) {
  if (row.actorKind === 'boss') return enemyName || 'Enemy';
  return nameOf('characters', row.actorId, indexes) || `Unit #${row.actorId}`;
}

function skillLabel(row, indexes) {
  if (row.skipReason && !row.skillId) return row.actorKind === 'boss' ? 'Staggered (skips turn)' : 'Action skipped';
  const main = nameOf('skills', row.skillId, indexes) || (row.actorKind === 'boss' ? 'Enemy Strike' : `Skill #${row.skillId}`);
  const wrappers = list(row.wrapperIds).map(id => nameOf('skills', id, indexes) || `#${id}`);
  return wrappers.length ? `${wrappers.join(' → ')} → ${main}` : main;
}

function targetSummary(row, indexes, enemyName) {
  const ids = list(row.targetIds);
  if (!ids.length) return row.actorKind === 'boss' ? '' : (row.skipReason ? '' : '—');
  if (row.actorKind === 'ally' && ids.length === 1 && !nameOf('characters', ids[0], indexes)) {
    return enemyName || 'Boss';
  }
  const names = ids.map(id => nameOf('characters', id, indexes) || (Number(id) === Number(row.actorId) ? 'Self' : enemyName || `#${id}`));
  if (names.length > 2 && row.actorKind === 'boss') return `All allies (${names.length})`;
  return names.join(', ');
}

function phaseLabel(row) {
  if (row.isLimitBurst) return 'LB';
  if (row.phase === 'additional') return 'Additional';
  if (row.phase === 'finish') return 'Finish';
  return 'Normal';
}

export function renderCombatLedger({ evaluation, members = [], indexes, enemyName = 'Boss', enemyBreak = 100 } = {}) {
  const timeline = list(evaluation?.timeline);
  if (!evaluation || !timeline.length) {
    return `<div class="ledger-empty">
      <p><strong>No combat timeline yet.</strong></p>
      <p class="dim small">Evaluate a draft or run an optimizer search to trace turn-by-turn initiative, HP/MP, stagger buildup, and status windows.</p>
    </div>`;
  }

  const breakMax = Math.max(1, num(enemyBreak, 100));
  const rounds = Math.max(1, num(evaluation.rounds, Math.max(1, ...timeline.map(r => num(r.round, 1)))));
  const dmgTotal = timeline.reduce((sum, r) => sum + (r.actorKind === 'ally' ? num(r.damage) : 0), 0);
  const breakTotal = timeline.reduce((sum, r) => sum + (r.actorKind === 'ally' ? num(r.breakDamage) : 0), 0);
  const kos = members.filter(m => {
    const endHp = num(evaluation.remainingHp?.[m.characterId] ?? m.evaluation?.remainingHp, 1);
    return endHp <= 0;
  }).length;

  const summary = `<div class="ledger-kpi-row" aria-label="Fight summary">
    <div class="ledger-kpi"><span class="dim small">Rounds</span><b>${n(rounds)}</b></div>
    <div class="ledger-kpi"><span class="dim small">Avg Damage/rd</span><b>${n(evaluation.damage ?? dmgTotal / rounds)}</b></div>
    <div class="ledger-kpi"><span class="dim small">Avg Break/rd</span><b>${n(evaluation.breakDamage ?? breakTotal / rounds)}</b></div>
    <div class="ledger-kpi"><span class="dim small">First Stagger</span><b>${num(evaluation.firstStagger) > 0 ? `Round ${num(evaluation.firstStagger)}` : 'None'}</b></div>
    <div class="ledger-kpi"><span class="dim small">KOs</span><b class="${kos ? 'tone-danger' : 'tone-ok'}">${n(kos)} / ${n(Math.max(1, members.length))}</b></div>
  </div>`;

  const byRound = new Map();
  for (const row of timeline) {
    const r = num(row.round, 1);
    if (!byRound.has(r)) byRound.set(r, []);
    byRound.get(r).push(row);
  }

  const roundsHtml = [...byRound.entries()].map(([round, events]) => {
    const roundDmg = events.reduce((sum, e) => sum + (e.actorKind === 'ally' ? num(e.damage) : 0), 0);
    const roundStaggers = events.filter(e => e.triggeredStagger).length;
    const rowsHtml = events.map(row => {
      const actor = actorName(row, indexes, enemyName);
      const action = skillLabel(row, indexes);
      const targets = targetSummary(row, indexes, enemyName);
      const isBoss = row.actorKind === 'boss';
      const staggerVal = row.triggeredStagger ? breakMax : Math.min(breakMax, Math.max(0, Math.round(num(row.staggerGaugeAfter))));
      const tags = [];
      if (num(row.damage) > 0) tags.push(`<span class="ledger-pill ${isBoss ? 'pill-danger' : 'pill-dmg'}">${n(row.damage)} dmg</span>`);
      if (num(row.breakDamage) > 0) tags.push(`<span class="ledger-pill pill-brk">+${n(row.breakDamage)} brk</span>`);
      if (num(row.healed) > 0) tags.push(`<span class="ledger-pill pill-heal">+${n(row.healed)} HP</span>`);
      if (row.triggeredStagger) tags.push('<span class="ledger-pill pill-stagger">STAGGER!</span>');
      if (row.missed) tags.push('<span class="ledger-pill pill-warn">Missed</span>');
      if (row.reflected) tags.push('<span class="ledger-pill pill-warn">Reflected</span>');
      for (const st of list(row.appliedStatuses)) tags.push(`<span class="ledger-pill pill-status">${h(st)}</span>`);

      const resourceText = isBoss
        ? (row.targetIds?.length ? `Party HP ${n(row.hpBefore)} → ${n(row.hpAfter)}` : '')
        : `HP ${n(row.hpBefore)} → ${n(row.hpAfter)} · MP ${n(row.mpBefore)} → ${n(row.mpAfter)}`;

      return `<li class="ledger-event ${isBoss ? 'is-boss' : 'is-ally'}${row.skipReason ? ' is-skipped' : ''}">
        <div class="ledger-event-head">
          <span class="phase-badge phase-${h(row.phase || 'normal')}">${h(phaseLabel(row))}</span>
          <strong class="ledger-actor">${h(actor)}</strong>
          <span class="ledger-skill">${h(action)}</span>
          ${targets ? `<span class="dim small">→ ${h(targets)}</span>` : ''}
        </div>
        ${row.skipReason ? `<p class="ledger-skip-reason">${h(row.skipReason)}</p>` : ''}
        <div class="ledger-event-meta">
          <div class="ledger-pills">${tags.join('') || '<span class="dim small">No direct hit</span>'}</div>
          <div class="ledger-resources dim small">${h(resourceText)}</div>
          <div class="ledger-stagger" title="Enemy stagger gauge">
            <progress class="ledger-stagger-bar" max="${breakMax}" value="${staggerVal}"></progress>
            <span class="dim small">${row.triggeredStagger ? 'Staggered' : `${n(staggerVal)}/${n(breakMax)}`}</span>
          </div>
        </div>
      </li>`;
    }).join('');

    return `<details class="ledger-round" data-keep="ledger-round-${round}" open>
      <summary>
        <b>Round ${round}</b>
        <span class="dim">${n(roundDmg)} ally dmg${roundStaggers ? ` · ${roundStaggers} stagger` : ''}</span>
      </summary>
      <ol class="ledger-events">${rowsHtml}</ol>
    </details>`;
  }).join('');

  const cov = list(evaluation.effectCoverage);
  const coverageHtml = cov.length ? `<section class="ledger-coverage" aria-label="Effect coverage across rounds">
    <h4>Requested Effect Coverage</h4>
    <div class="ledger-table-wrap">
      <table class="ledger-table">
        <thead><tr><th>Recipient · Effect</th>${Array.from({ length: rounds }, (_, i) => `<th>R${i + 1}</th>`).join('')}<th>Status</th></tr></thead>
        <tbody>
          ${cov.map(req => {
            const cname = nameOf('characters', req.characterId, indexes) || `#${req.characterId}`;
            const cells = Array.from({ length: rounds }, (_, i) => {
              const rate = num(req.roundCoverage?.[i]);
              const cls = rate >= 0.99 ? 'cov-ok' : rate > 0 ? 'cov-part' : 'cov-miss';
              const txt = rate >= 0.99 ? 'OK' : rate > 0 ? `${Math.round(rate * 100)}%` : req.lateActions > 0 ? 'Late' : '—';
              return `<td class="${cls}">${txt}</td>`;
            }).join('');
            return `<tr><td><b>${h(cname)}</b> · ${h(req.status)}</td>${cells}<td class="dim small">${h(req.state)}</td></tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
  </section>` : '';

  const dmgByActor = new Map();
  for (const row of timeline) {
    if (row.actorKind !== 'ally') continue;
    dmgByActor.set(Number(row.actorId), (dmgByActor.get(Number(row.actorId)) || 0) + num(row.damage));
  }
  const footerHtml = members.length ? `<section class="ledger-footer" aria-label="Party reconciliation">
    <h4>Party End State &amp; Contribution</h4>
    <div class="ledger-table-wrap">
      <table class="ledger-table">
        <thead><tr><th>Unit</th><th>End HP</th><th>End MP</th><th>LB / rd</th><th>LBs</th><th>Finish</th><th>Sample Dmg</th></tr></thead>
        <tbody>
          ${members.map(m => {
            const id = Number(m.characterId);
            const ev = m.evaluation || {};
            const maxHp = num(ev.stats?.MaxHitPoint);
            const endHp = num(evaluation.remainingHp?.[id] ?? ev.remainingHp);
            const endMp = num(evaluation.remainingMp?.[id] ?? ev.remainingMp);
            const lbRate = num(evaluation.gauge?.[id] ?? ev.gaugePerRound);
            const lbCount = list(evaluation.limitUses?.[id] ?? ev.limitUses).length;
            const finCount = list(evaluation.finishUses?.[id] ?? ev.finishUses).length;
            const oom = list(evaluation.mpExhaustedRounds?.[id] ?? ev.mpExhaustedRounds);
            const actorDmg = dmgByActor.get(id) || 0;
            return `<tr>
              <td><b>${h(nameOf('characters', id, indexes) || `#${id}`)}</b></td>
              <td class="${endHp <= 0 ? 'tone-danger' : ''}">${n(endHp)}${maxHp ? ` / ${n(maxHp)}` : ''}</td>
              <td>${n(endMp)}${oom.length ? ` <span class="ledger-pill pill-warn">OOM R${oom[0]}</span>` : ''}</td>
              <td>+${n(lbRate, 1)}</td>
              <td>${n(lbCount)}</td>
              <td>${n(finCount)}</td>
              <td>${n(actorDmg)}${dmgTotal > 0 ? ` <span class="dim small">(${Math.round((actorDmg / dmgTotal) * 100)}%)</span>` : ''}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
  </section>` : '';

  return `<section class="combat-ledger" data-keep="combat-ledger">
    ${summary}
    <div class="ledger-rounds">${roundsHtml}</div>
    ${coverageHtml}
    ${footerHtml}
  </section>`;
}

function slotItemName(kind, id, indexes) {
  const numId = Number(id);
  if (!(numId > 0)) return 'Empty';
  return nameOf(kind, numId, indexes) || `#${numId}`;
}

function statDeltaText(beforeId, afterId, kind, indexes) {
  if (kind !== 'equipment' && kind !== 'visions') return '';
  const a = indexes[kind]?.get?.(Number(beforeId))?.stats || {};
  const b = indexes[kind]?.get?.(Number(afterId))?.stats || {};
  // Resonances use the native stat names; equipment uses PhysicalAttack/MagicalAttack and friends.
  const labels = kind === 'visions'
    ? { MaxHitPoint: 'HP', Attack: 'ATK', Defence: 'DEF', Intelligence: 'MAG', Mind: 'MDEF', Divine: 'DIV', Agility: 'SPD', MaxMagicPoint: 'MP' }
    : { HitPoint: 'HP', PhysicalAttack: 'ATK', PhysicalDefense: 'DEF', MagicalAttack: 'MAG', MagicalDefense: 'MDEF', Divine: 'DIV', Agility: 'SPD', MagicPoint: 'MP' };
  const parts = [];
  for (const [key, label] of Object.entries(labels)) {
    const delta = num(b[key]) - num(a[key]);
    if (Math.abs(delta) >= 1) parts.push(`${signed(delta)} ${label}`);
  }
  return parts.join(' · ');
}

function buildDiffRows(baseMembers, candMembers, indexes, focusCharacterId) {
  const baseById = new Map(list(baseMembers).map(m => [Number(m.characterId), m]));
  const rows = [];
  const ordered = list(candMembers).slice().sort((a, b) =>
    (Number(b.characterId) === Number(focusCharacterId) ? 1 : 0) - (Number(a.characterId) === Number(focusCharacterId) ? 1 : 0));

  for (const cand of ordered) {
    const cid = Number(cand.characterId);
    const base = baseById.get(cid);
    const cname = nameOf('characters', cid, indexes) || `#${cid}`;
    const bEq = base?.equipment || {};
    const cEq = cand?.equipment || {};
    const bVision = Number(base?.visionId ?? bEq.visionId ?? -1);
    const cVision = Number(cand?.visionId ?? cEq.visionId ?? -1);
    if (bVision !== cVision) {
      rows.push({
        cid, cname, slotKey: 'visionId', label: 'Resonance',
        before: slotItemName('visions', bVision, indexes),
        after: slotItemName('visions', cVision, indexes),
        note: statDeltaText(bVision, cVision, 'visions', indexes),
      });
    }
    for (const [slotKey, label, field] of [['weaponId', 'Weapon', 'weaponId'], ['armorId', 'Armor', 'armorId']]) {
      const bId = Number(bEq[field] ?? -1), cId = Number(cEq[field] ?? -1);
      if (bId !== cId) {
        rows.push({
          cid, cname, slotKey, label,
          before: slotItemName('equipment', bId, indexes),
          after: slotItemName('equipment', cId, indexes),
          note: statDeltaText(bId, cId, 'equipment', indexes),
        });
      }
    }
    const maxAcc = Math.max(list(bEq.accessoryIds).length, list(cEq.accessoryIds).length);
    for (let i = 0; i < maxAcc; i++) {
      const bId = Number(bEq.accessoryIds?.[i] ?? -1), cId = Number(cEq.accessoryIds?.[i] ?? -1);
      if (bId !== cId) {
        rows.push({
          cid, cname, slotKey: `accessory${i}`, label: `Accessory ${i + 1}`,
          before: slotItemName('equipment', bId, indexes),
          after: slotItemName('equipment', cId, indexes),
          note: statDeltaText(bId, cId, 'equipment', indexes),
        });
      }
    }
    const bSkills = new Set(list(base?.evaluation?.equippedSkillIds ?? base?.equippedSkillIds).filter(n => Number(n) > 0).map(Number));
    const cSkills = new Set(list(cand?.evaluation?.equippedSkillIds ?? cand?.equippedSkillIds).filter(n => Number(n) > 0).map(Number));
    const removed = [...bSkills].filter(id => !cSkills.has(id));
    const added = [...cSkills].filter(id => !bSkills.has(id));
    if (removed.length || added.length) {
      const skillName = id => nameOf('skills', id, indexes) || nameOf('passives', id, indexes) || nameOf('masterSkills', id, indexes) || `#${id}`;
      rows.push({
        cid, cname, slotKey: 'equippedSkillIds', label: 'Abilities',
        before: removed.length ? `− ${removed.map(skillName).join(', ')}` : 'Same kept',
        after: added.length ? `+ ${added.map(skillName).join(', ')}` : 'Removed only',
        note: `${bSkills.size} → ${cSkills.size} equipped`,
      });
    }
  }
  return rows;
}

export function renderDiffInspector({ baseline, candidate, baselineLabel = 'Saved', candidateLabel = 'Draft', indexes, focusCharacterId = null, mode = 'saved-vs-draft' } = {}) {
  const baseEval = baseline?.evaluation || {};
  const candEval = candidate?.evaluation || {};
  const baseDmg = num(baseEval.damage), candDmg = num(candEval.damage);
  const dmgDelta = candDmg - baseDmg;
  const dmgPct = baseDmg > 0 ? `${signed((dmgDelta / baseDmg) * 100, 1)}%` : '';
  const brkDelta = num(candEval.breakDamage) - num(baseEval.breakDamage);
  const baseHp = Object.values(baseEval.remainingHp || {}).reduce((s, v) => s + num(v), 0);
  const candHp = Object.values(candEval.remainingHp || {}).reduce((s, v) => s + num(v), 0);
  const baseMp = Object.values(baseEval.remainingMp || {}).reduce((s, v) => s + num(v), 0);
  const candMp = Object.values(candEval.remainingMp || {}).reduce((s, v) => s + num(v), 0);
  const bStagger = num(baseEval.firstStagger), cStagger = num(candEval.firstStagger);
  const staggerText = bStagger === cStagger ? (cStagger ? `R${cStagger}` : 'None')
    : `${bStagger ? `R${bStagger}` : 'None'} → ${cStagger ? `R${cStagger}` : 'None'}`;

  // Without a scored baseline (no search yet, or the draft is still being scored) a delta would
  // be measured from zero: show the candidate's numbers and say the comparison is not ready.
  const scored = e => e && e.damage != null && Number.isFinite(Number(e.damage));
  const comparable = scored(baseEval) && scored(candEval);
  const delta = (d, extra = '') => comparable
    ? `<span class="small ${d > 0 ? 'tone-ok' : d < 0 ? 'tone-danger' : 'dim'}">${h(signed(d))}${extra}</span>`
    : '<span class="small dim">—</span>';
  const kpis = `${comparable ? '' : `<p class="dim small">${h(scored(candEval) ? `${baselineLabel} has not been scored yet, so no change is shown.` : `${candidateLabel} has not been scored yet.`)}</p>`}<div class="diff-kpi-grid">
    <div class="ledger-kpi"><span class="dim small">Damage / rd</span><b>${scored(candEval) ? n(candDmg) : '—'}</b>${delta(dmgDelta, dmgPct ? ` (${h(dmgPct)})` : '')}</div>
    <div class="ledger-kpi"><span class="dim small">Break / rd</span><b>${scored(candEval) ? n(candEval.breakDamage) : '—'}</b>${delta(brkDelta)}</div>
    <div class="ledger-kpi"><span class="dim small">First Stagger</span><b>${h(comparable ? staggerText : scored(candEval) ? (cStagger ? `R${cStagger}` : 'None') : '—')}</b></div>
    <div class="ledger-kpi"><span class="dim small">Party End HP</span><b>${scored(candEval) ? n(candHp) : '—'}</b>${delta(candHp - baseHp)}</div>
    <div class="ledger-kpi"><span class="dim small">Party End MP</span><b>${scored(candEval) ? n(candMp) : '—'}</b>${delta(candMp - baseMp)}</div>
  </div>`;

  const rows = buildDiffRows(baseline?.members, candidate?.members, indexes, focusCharacterId);
  const changedCharIds = [...new Set(rows.map(r => r.cid))];

  // Revert edits the Workbench draft back to the save, so it is offered only when the draft is
  // the candidate column; in the Optimized comparisons it would silently discard the draft.
  const canRevert = mode === 'saved-vs-draft';
  // Draft → Optimized: take single upgrades from the search into the draft and leave the rest.
  const canApply = mode === 'draft-vs-optimized';
  const charAction = canRevert
    ? (cid, cname) => `<button type="button" class="small-btn" data-diff-revert-char="${cid}">Revert ${h(cname)} to ${h(baselineLabel)}</button>`
    : canApply ? (cid, cname) => `<button type="button" class="small-btn" data-diff-apply-char="${cid}">Apply ${h(cname)} to Draft</button>` : null;
  const rowAction = r => canRevert ? `<button type="button" class="small-btn" data-diff-revert-slot="${r.cid}:${h(r.slotKey)}">Revert</button>`
    : `<button type="button" class="small-btn" data-diff-apply-slot="${r.cid}:${h(r.slotKey)}">Apply</button>`;
  const table = rows.length ? `${charAction ? `<div class="diff-actions-bar">
    ${changedCharIds.map(cid => charAction(cid, nameOf('characters', cid, indexes) || `#${cid}`)).join('')}
  </div>` : ''}
  <div class="ledger-table-wrap">
    <table class="ledger-table diff-table">
      <thead><tr><th>Character · Slot</th><th>${h(baselineLabel)}</th><th>${h(candidateLabel)}</th><th>Stat Shift</th>${charAction ? '<th>Action</th>' : ''}</tr></thead>
      <tbody>
        ${rows.map(r => `<tr>
          <td><b>${h(r.cname)}</b> · ${h(r.label)}</td>
          <td class="dim">${h(r.before)}</td>
          <td><b>${h(r.after)}</b></td>
          <td class="dim small">${h(r.note || '—')}</td>
          ${charAction ? `<td>${rowAction(r)}</td>` : ''}
        </tr>`).join('')}
      </tbody>
    </table>
  </div>` : `<p class="dim small">No equipment, Resonance, or ability differences between ${h(baselineLabel)} and ${h(candidateLabel)}.</p>`;

  return `<section class="diff-inspector" data-keep="diff-inspector" data-diff-mode="${h(mode)}">
    <div class="diff-header">
      <span class="dim small">Comparing <b>${h(baselineLabel)}</b> → <b>${h(candidateLabel)}</b></span>
    </div>
    ${kpis}
    ${table}
  </section>`;
}
