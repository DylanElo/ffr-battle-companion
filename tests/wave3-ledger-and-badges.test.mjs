import test from 'node:test';
import assert from 'node:assert/strict';
import { gearExplanation, abilityList, gainBadge } from '../docs/build-details.js';
import { renderCompactExplanation } from '../docs/result-explanations.js';
import { renderCombatLedger, renderDiffInspector } from '../docs/ledger-ui.js';

function makeIndexes() {
  return {
    characters: new Map([[1, { id: 1, name: 'Rain' }], [2, { id: 2, name: 'Fina' }]]),
    skills: new Map([
      [10, { id: 10, name: 'Firaga', desc: 'Fire damage', cost: 20, equipCost: 15 }],
      [11, { id: 11, name: 'Dualcast', desc: 'Cast twice', cost: 0, equipCost: 20 }],
      [12, { id: 12, name: 'Deshell', desc: 'Lowers Mind', cost: 12, equipCost: 10 }],
      [99, { id: 99, name: 'Boss Flare', desc: 'Enemy fire', cost: 0 }],
    ]),
    passives: new Map([
      [201, { id: 201, name: 'Auto LB+20', desc: 'LB boost', equipCost: 12 }],
    ]),
    equipment: new Map([
      [1001, { id: 1001, name: 'Iron Sword', stats: { Attack: 20, MaxHitPoint: 100 } }],
      [1002, { id: 1002, name: 'Mythril Sword', stats: { Attack: 120, MaxHitPoint: 400 } }],
    ]),
    visions: new Map([
      [2001, { id: 2001, name: 'Ifrit', stats: { Attack: 50 } }],
      [2002, { id: 2002, name: 'Shiva', stats: { Intelligence: 60 } }],
    ]),
    effects: new Map(),
    masterSkills: new Map(),
  };
}

test('Phase 4: gainBadge, gaugeDelta, and partySupportDelta format cleanly without breaking build-details contract', () => {
  const idx = makeIndexes();
  assert.match(gainBadge({ damageDelta: 4200, gaugeDelta: 12.5 }), /gain-positive/);
  assert.match(gainBadge({ damageDelta: 4200, gaugeDelta: 12.5 }), /\+4,200 dmg/);
  assert.match(gainBadge({ damageDelta: 0, gaugeDelta: 12.5 }), /\+12\.5 LB\/t/);
  assert.match(gainBadge({ without: { valid: false } }), /Required/);

  const gearHtml = gearExplanation({
    equipment: { weaponId: 1002, armorId: -1, accessoryIds: [-1, -1] },
    gearReasons: [{ slot: 'weapon', itemId: 1002, damageDelta: 3500, hpDelta: 300 }],
  }, idx);
  assert.equal((gearHtml.match(/class="gear-choice"/g) || []).length, 4);
  assert.match(gearHtml, /\+3,500 dmg/);
  assert.doesNotMatch(gearHtml, /\bstyle=/i);

  const abHtml = abilityList({
    evaluation: { equippedSkillIds: [12, 201], supportSkillIds: [12], supportTags: ['buff'], turn: { leaves: [] } },
    abilityReasons: [
      { id: 12, cost: 10, damageDelta: 9400, partySupportDelta: true },
      { id: 201, cost: 12, damageDelta: 0, gaugeDelta: 15 },
    ],
  }, idx, []);
  assert.match(abHtml, /\+9,400 dmg/);
  assert.match(abHtml, /party damage per round/);
  assert.match(abHtml, /\+15 LB\/t/);
  assert.match(abHtml, /\+15 LB gauge\/turn/);
  assert.doesNotMatch(abHtml, /\bstyle=/i);
});

test('Phase 3B/4: renderCompactExplanation wraps assumptions cleanly with CSP compliance', () => {
  const html = renderCompactExplanation({
    evaluation: { coverage: { applied: 3, deferred: 1, unsupported: 0 }, remainingHp: 1000 },
    scenario: { rounds: 3, difficulty: 'Expert', enemyName: 'Omega' },
    enemyName: 'Omega',
  });
  assert.match(html, /compact-assumptions/);
  assert.match(html, /3R/);
  assert.match(html, /Omega/);
  assert.doesNotMatch(html, /\bstyle=/i);
});

test('Phase 3B: renderCombatLedger renders rounds, wrappers, progress stagger bars, effect coverage, and party footer', () => {
  const idx = makeIndexes();
  const html = renderCombatLedger({
    indexes: idx,
    enemyName: 'Omega',
    enemyBreak: 100,
    members: [
      { characterId: 1, evaluation: { stats: { MaxHitPoint: 4000 }, remainingHp: 3500, remainingMp: 70, gaugePerRound: 15, limitUses: [], finishUses: [], mpExhaustedRounds: [] } },
      { characterId: 2, evaluation: { stats: { MaxHitPoint: 3200 }, remainingHp: 0, remainingMp: 0, gaugePerRound: 5, limitUses: [{ skillId: 50 }], finishUses: [], mpExhaustedRounds: [2] } },
    ],
    evaluation: {
      rounds: 2,
      damage: 18500,
      breakDamage: 60,
      firstStagger: 1,
      remainingHp: { 1: 3500, 2: 0 },
      remainingMp: { 1: 70, 2: 0 },
      gauge: { 1: 15, 2: 5 },
      limitUses: { 1: [], 2: [{ skillId: 50 }] },
      finishUses: { 1: [], 2: [] },
      mpExhaustedRounds: { 1: [], 2: [2] },
      effectCoverage: [
        { characterId: 1, status: 'Deshell', state: 'covered', roundCoverage: [1, 1], reason: 'Active' },
        { characterId: 2, status: 'Haste', state: 'late', roundCoverage: [0, 0], lateActions: 1, reason: 'Late' },
      ],
      timeline: [
        {
          round: 1, phase: 'normal', actorId: 2, actorKind: 'ally', skillId: 10, wrapperIds: [11],
          targetIds: [99000], damage: 24000, breakDamage: 120, staggerGaugeAfter: 0, triggeredStagger: true,
          hpBefore: 3200, hpAfter: 3200, mpBefore: 50, mpAfter: 10, appliedStatuses: ['Deshell'], missed: false, reflected: false, skipReason: null,
        },
        {
          round: 1, phase: 'normal', actorId: 99000, actorKind: 'boss', skillId: 0, wrapperIds: [],
          targetIds: [], damage: 0, breakDamage: 0, staggerGaugeAfter: 0, triggeredStagger: false,
          hpBefore: 0, hpAfter: 0, mpBefore: 0, mpAfter: 0, appliedStatuses: [], missed: false, reflected: false, skipReason: 'Staggered',
        },
        {
          round: 2, phase: 'normal', actorId: 2, actorKind: 'ally', skillId: 10, wrapperIds: [],
          targetIds: [], damage: 0, breakDamage: 0, staggerGaugeAfter: 0, triggeredStagger: false,
          hpBefore: 3200, hpAfter: 3200, mpBefore: 10, mpAfter: 10, appliedStatuses: [], missed: false, reflected: false, skipReason: 'Insufficient MP for the fresh command.',
        },
      ],
    },
  });

  assert.match(html, /Dualcast → Firaga/);
  assert.match(html, /STAGGER!/);
  assert.match(html, /<progress class="ledger-stagger-bar"/);
  assert.match(html, /Staggered \(skips turn\)/);
  assert.match(html, /Insufficient MP/);
  assert.match(html, /OOM R2/);
  assert.match(html, /Requested Effect Coverage/);
  assert.doesNotMatch(html, /\bstyle=/i);
});

test('Phase 4: renderDiffInspector shows KPI shifts and slot-by-slot revert actions', () => {
  const idx = makeIndexes();
  const baseline = {
    members: [{ characterId: 1, visionId: 2001, equipment: { weaponId: 1001, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { equippedSkillIds: [10] } }],
    evaluation: { damage: 10000, breakDamage: 20, firstStagger: 2, remainingHp: { 1: 3000 }, remainingMp: { 1: 50 } },
  };
  const candidate = {
    members: [{ characterId: 1, visionId: 2002, equipment: { weaponId: 1002, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { equippedSkillIds: [10, 201] } }],
    evaluation: { damage: 14500, breakDamage: 30, firstStagger: 1, remainingHp: { 1: 3300 }, remainingMp: { 1: 50 } },
  };
  const html = renderDiffInspector({ baseline, candidate, baselineLabel: 'Saved', candidateLabel: 'Draft', indexes: idx, focusCharacterId: 1 });
  assert.match(html, /\+4,500/);
  assert.match(html, /\+45%/);
  assert.match(html, /R2 → R1/);
  assert.match(html, /Iron Sword/);
  assert.match(html, /Mythril Sword/);
  assert.match(html, /Ifrit/);
  assert.match(html, /Shiva/);
  assert.match(html, /data-diff-revert-slot="1:weaponId"/);
  assert.match(html, /data-diff-revert-char="1"/);
  assert.doesNotMatch(html, /\bstyle=/i);
});

test('Diff Inspector stat shift reads the catalog stat names for equipment and Resonances', () => {
  const idx = makeIndexes();
  idx.equipment.set(1003, { id: 1003, name: 'Bronze Blade', stats: { PhysicalAttack: 30, HitPoint: 50 } });
  idx.equipment.set(1004, { id: 1004, name: 'Silver Blade', stats: { PhysicalAttack: 75, Divine: 10 } });
  idx.visions.set(2003, { id: 2003, name: 'Ramuh', stats: { Divine: 20, MaxHitPoint: 300 } });
  const member = (weaponId, visionId) => ({ characterId: 1, visionId, equipment: { weaponId, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { equippedSkillIds: [10] } });
  const html = renderDiffInspector({ baseline: { members: [member(1003, 2001)], evaluation: {} }, candidate: { members: [member(1004, 2003)], evaluation: {} }, indexes: idx });
  assert.match(html, /−50 HP · \+45 ATK · \+10 DIV/);
  assert.match(html, /\+300 HP · −50 ATK · \+20 DIV/);
});

test('Diff Inspector offers Revert only when the draft is the candidate', () => {
  const idx = makeIndexes();
  const member = weaponId => ({ characterId: 1, visionId: 2001, equipment: { weaponId, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { equippedSkillIds: [10] } });
  const pair = { baseline: { members: [member(1001)], evaluation: {} }, candidate: { members: [member(1002)], evaluation: {} }, indexes: idx };
  assert.match(renderDiffInspector({ ...pair, mode: 'saved-vs-draft' }), /data-diff-revert-slot/);
  for (const mode of ['draft-vs-optimized', 'saved-vs-optimized']) {
    const html = renderDiffInspector({ ...pair, mode, candidateLabel: 'Optimized' });
    assert.doesNotMatch(html, /data-diff-revert/);
    assert.match(html, /Mythril Sword/);
  }
});

test('Diff Inspector offers Apply buttons only for Draft → Optimized', () => {
  const idx = makeIndexes();
  const member = weaponId => ({ characterId: 1, visionId: 2001, equipment: { weaponId, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { equippedSkillIds: [10] } });
  const pair = { baseline: { members: [member(1001)], evaluation: {} }, candidate: { members: [member(1002)], evaluation: {} }, indexes: idx };
  const html = renderDiffInspector({ ...pair, mode: 'draft-vs-optimized', baselineLabel: 'Draft', candidateLabel: 'Optimized' });
  assert.match(html, /data-diff-apply-slot="1:weaponId"/);
  assert.match(html, /data-diff-apply-char="1"/);
  assert.doesNotMatch(renderDiffInspector({ ...pair, mode: 'saved-vs-optimized' }), /data-diff-apply/);
  assert.doesNotMatch(renderDiffInspector({ ...pair, mode: 'saved-vs-draft' }), /data-diff-apply/);
});

test('Diff KPIs show no change against an unscored baseline instead of a gain from zero', () => {
  const idx = makeIndexes();
  const member = { characterId: 1, visionId: 2001, equipment: { weaponId: 1001, armorId: -1, accessoryIds: [-1, -1] }, evaluation: { equippedSkillIds: [10] } };
  const html = renderDiffInspector({ baseline: { members: [member], evaluation: {} },
    candidate: { members: [member], evaluation: { damage: 12000, breakDamage: 10, remainingHp: { 1: 900 }, remainingMp: { 1: 20 } } }, indexes: idx });
  assert.doesNotMatch(html, /\+12,000/);
  assert.match(html, /Saved has not been scored yet/);
  assert.match(html, /12,000/);
});
