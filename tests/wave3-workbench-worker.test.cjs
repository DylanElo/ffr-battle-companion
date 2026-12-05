const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const native = require('../docs/data/catalog.json');
const rules = require('../docs/skill-rules.json');

const docsDir = path.join(__dirname, '..', 'docs');

function loadWorkerSandbox() {
  const messages = [];
  const sandbox = {
    console,
    performance,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    importScripts: (...paths) => {
      for (const rel of paths) {
        const cleanRel = String(rel).split('?')[0];
        const code = fs.readFileSync(path.join(docsDir, cleanRel), 'utf8');
        vm.runInContext(code, sandbox, { filename: cleanRel });
      }
    },
    postMessage: msg => messages.push(msg),
    fetch: async url => {
      const cleanRel = String(url).split('?')[0];
      return {
        ok: true,
        json: async () => JSON.parse(fs.readFileSync(path.join(docsDir, cleanRel), 'utf8')),
      };
    },
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  const workerSource = fs.readFileSync(path.join(docsDir, 'optimizer-worker.js'), 'utf8');
  vm.runInContext(workerSource, sandbox, { filename: 'optimizer-worker.js' });
  return { sandbox, messages };
}

const baseChar = native.characters.find(c => c.id === 1001);
const makePerson = (id, active, equipped = [], equipment = { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [] }) => ({
  id, joinStatus: 'Join', usable: true, experience: 0, baseParameters: [],
  activeSkillIds: active,
  equippedSkillIds: [...equipped, ...Array(Math.max(0, 8 - equipped.length)).fill(-1)],
  equipment,
});

function fixture() {
  const atk = { ...native.skills.find(s => s.id === 414700), id: 96001, name: 'Test Slash', cost: 10, equipCost: 0, mag: 200, breakDmg: 100, criticalHitRate: 0 };
  const firePassiveEff = { ...native.effects.find(e => e.id === 16101), id: 96010, type: 'AttackUp', status: 'None', params: [0, 0, -1, 0, -1, 1, -1, -1, -1, 0, -1, -1, -1, -1, -1], duration: -1 };
  const weaponWeak = { ...native.equipment.find(e => e.slot === 'Weapon'), id: 96101, name: 'Rusty Blade', slot: 'Weapon', stats: { Attack: 20 }, passiveIds: [], equipCharacters: [1] };
  const weaponStrong = { ...weaponWeak, id: 96102, name: 'Mythril Blade', stats: { Attack: 120, MaxHitPoint: 200, MaxMagicPoint: 20 } };
  const armorA = { ...native.equipment.find(e => e.slot === 'Armor'), id: 96103, name: 'Leather Vest', slot: 'Armor', stats: { Defence: 20, MaxHitPoint: 300 }, passiveIds: [], equipCharacters: [1] };
  const accA = { ...native.equipment.find(e => e.slot === 'Accessory'), id: 96104, name: 'Power Ring', slot: 'Accessory', stats: { Attack: 60 }, passiveIds: [], equipCharacters: [1] };
  const atkPassiveEff = { ...native.effects.find(e => e.id === 16101), id: 96011, type: 'ParameterContinuousVariation', status: 'AttackUp', params: [100, 0, -1, 0, -1, 1, -1, -1, -1, 0, -1, -1, -1, -1, -1], duration: -1 };
  const atkPassive = native.passives.find(p => (p.effects || []).some(id => {
    const e = native.effects.find(x => x.id === id);
    return e && e.type === 'Attack' && e.params?.[0] > 0;
  })) || { id: 96020, name: 'Test Attack +80', equipCost: 0, effects: [1000], effectBundles: native.passives[0].effectBundles };
  const atkBoostPassives = native.passives.filter(p => (p.effectBundles || []).some(b => {
    const e = native.effects.find(x => x.id === b.effectId);
    return e && (e.type === 'DamageMultiplier' || e.type === 'AddParameter') && b.TargetType === 'Self';
  }));
  const realAtkPassive = native.passives.find(p => /Attack \+\d+/.test(p.name) || /Atk/i.test(p.name));
  const realMagPassive = native.passives.find(p => /Intelligence \+\d+/.test(p.name));
  const visionA = {
    id: 96201, name: 'Warrior Resonance', description: '', roles: ['Attacker'], attackType: 'Physic', commandId: 0, finishBlow: 0,
    awakening: [{ level: 0, masteryPoint: 0, requiredPoints: 0, grants: realAtkPassive ? [{ type: 'PassiveSkill', id: realAtkPassive.id, value: -1 }] : [] }],
    synchro: [], skillIds: [], baseSkillIds: [], passiveIds: [], innatePassiveIds: [],
    stats: { MaxHitPoint: 200, Attack: 80, Agility: 10 }, resistances: {},
  };
  const visionB = {
    ...visionA, id: 96202, name: 'Mage Resonance', roles: ['Attacker'], attackType: 'Magic',
    awakening: [{ level: 0, masteryPoint: 0, requiredPoints: 0, grants: realMagPassive ? [{ type: 'PassiveSkill', id: realMagPassive.id, value: -1 }] : [] }],
    stats: { MaxHitPoint: 200, Attack: 0, Intelligence: 80 },
  };
  const charBAtk = { ...atk, id: 96002, name: 'Support Strike', cost: 5, mag: 150, breakDmg: 80 };

  const catalog = {
    ...native,
    skillRules: rules,
    characters: [
      { ...baseChar, id: 1, name: 'Hero', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 180, MaxHitPoint: 3000, MagicPoint: 100, Agility: 60 } },
      { ...baseChar, id: 2, name: 'Partner', levelParamId: 1, baseSkillEquipCost: 200, passiveIds: [], stats: { ...baseChar.stats, Attack: 160, MaxHitPoint: 3000, MagicPoint: 100, Agility: 50 } },
    ],
    skills: [atk, charBAtk],
    passives: native.passives,
    effects: native.effects,
    equipment: [weaponWeak, weaponStrong, armorA, accA],
    visions: [visionA, visionB],
    masterSkills: [],
    artifacts: [],
    statGrowth: { 1: { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: [] }] } },
  };
  const snapshot = {
    characters: [
      makePerson(1, [atk.id], [], { visionId: -1, weaponId: weaponWeak.id, armorId: -1, accessoryIds: [] }),
      makePerson(2, [charBAtk.id], [], { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [] }),
    ],
    inventory: [
      { id: weaponWeak.id, quantity: 1 },
      { id: weaponStrong.id, quantity: 1 },
      { id: armorA.id, quantity: 1 },
      { id: accA.id, quantity: 1 },
    ],
    resonances: [{ id: visionA.id, experience: 0 }, { id: visionB.id, experience: 0 }],
    party: [1, 2],
    player: { difficulty: 'Normal' },
  };
  const enemy = {
    id: 99000, name: 'Training Bot', level: 50, isBoss: true,
    stats: { MaxHitPoint: 1e9, MaxBreakPoint: 50, Defence: 50, Mind: 50, Agility: 20 },
    resistances: {}, statusResistances: {}, passiveIds: [], skillIds: [], effectBundles: [],
  };
  catalog.enemies = [enemy];
  return { catalog, snapshot, enemy, weaponWeak, weaponStrong, armorA, accA, visionA, visionB };
}

test('Phase 2A: warm catalogToken cache handles evaluate-draft without re-sending catalog', async () => {
  const { sandbox, messages } = loadWorkerSandbox();
  const { catalog, snapshot, enemy, weaponStrong } = fixture();
  const options = { goals: ['damage'], rounds: 2, partySize: 2, enemyCount: 1 };

  // First call primes catalog + warm model cache with catalogToken.
  await sandbox.onmessage({
    data: {
      id: 1, mode: 'evaluate-draft', catalog, catalogToken: 'cat-v1', snapshot, enemyId: enemy.id, options,
      partyMembers: [
        { characterId: 1, visionId: -1, equipment: { visionId: -1, weaponId: weaponStrong.id, armorId: -1, accessoryIds: [] }, equippedSkillIds: [] },
        { characterId: 2, visionId: -1, equipment: { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [] }, equippedSkillIds: [] },
      ],
    },
  });
  // Second call omits catalog completely and proves warm workerCatalog reuse + valid timeline.
  await sandbox.onmessage({
    data: {
      id: 2, mode: 'evaluate-draft', catalogToken: 'cat-v1', snapshot, enemyId: enemy.id, options,
      partyMembers: [
        { characterId: 1, visionId: -1, equipment: { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [] }, equippedSkillIds: [] },
        { characterId: 2, visionId: -1, equipment: { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [] }, equippedSkillIds: [] },
      ],
    },
  });

  const m1 = messages.find(m => m.id === 1);
  const m2 = messages.find(m => m.id === 2);
  assert.equal(m1.type, 'draft-evaluated');
  assert.equal(m1.result.valid, true);
  assert.ok(Array.isArray(m1.result.evaluation.timeline) && m1.result.evaluation.timeline.length >= 2, 'evaluate-draft must include chronological timeline');
  assert.equal(m1.result.members.length, 2);

  assert.equal(m2.type, 'draft-evaluated');
  assert.equal(m2.result.valid, true);
  assert.ok(m1.result.evaluation.damage > m2.result.evaluation.damage, 'stronger weapon in draft #1 should yield higher party damage than empty #2');
});

test('Phase 2A: score-slot-choices streams delta metrics for weapons, accessories, and Resonances', async () => {
  const { sandbox, messages } = loadWorkerSandbox();
  const { catalog, snapshot, enemy, weaponWeak, weaponStrong, accA, visionA, visionB } = fixture();
  const options = { goals: ['damage'], rounds: 2, partySize: 1, enemyCount: 1 };
  const baseBuild = { visionId: -1, weaponId: weaponWeak.id, armorId: -1, accessoryIds: [], equippedSkillIds: [] };

  // Test weapon streaming with chunkSize = 1 to verify multiple streamed batches.
  await sandbox.onmessage({
    data: {
      id: 10, mode: 'score-slot-choices', catalog, catalogToken: 'cat-v2', snapshot, enemyId: enemy.id, options,
      characterId: 1, baseBuild, slotKey: 'weaponId', candidateIds: [-1, weaponWeak.id, weaponStrong.id], chunkSize: 1,
    },
  });
  const weaponMsgs = messages.filter(m => m.id === 10 && m.type === 'slot-deltas');
  assert.ok(weaponMsgs.length >= 2, 'chunkSize=1 should stream multiple slot-deltas chunks');
  assert.equal(weaponMsgs.at(-1).done, true);
  const combinedWeapons = Object.assign({}, ...weaponMsgs.map(m => m.deltas));
  assert.equal(combinedWeapons[weaponWeak.id].damageDelta, 0, 'baseline weapon has zero delta');
  assert.ok(combinedWeapons[weaponStrong.id].damageDelta > 0, 'stronger weapon shows positive damageDelta');
  assert.ok(combinedWeapons[weaponStrong.id].hpDelta >= 200, 'stronger weapon shows positive hpDelta');
  assert.ok(combinedWeapons[weaponStrong.id].mpDelta >= 20, 'stronger weapon shows positive mpDelta');
  assert.ok(combinedWeapons[-1].damageDelta < 0, 'unequip shows negative damageDelta');
  for (const key of ['damageDelta', 'breakDelta', 'hpDelta', 'mpDelta', 'firstStaggerDelta', 'gaugeDelta', 'outOfMpRound']) {
    assert.ok(key in combinedWeapons[weaponStrong.id], `missing slot delta field ${key}`);
  }

  // Test Resonance scoring (including warm catalog reuse).
  await sandbox.onmessage({
    data: {
      id: 11, mode: 'score-slot-choices', catalogToken: 'cat-v2', snapshot, enemyId: enemy.id, options,
      characterId: 1, baseBuild, slotKey: 'visionId', candidateIds: [visionA.id, visionB.id], chunkSize: 10,
    },
  });
  const visionMsg = messages.find(m => m.id === 11 && m.type === 'slot-deltas');
  assert.equal(visionMsg.done, true);
  assert.ok(visionMsg.deltas[visionA.id].damageDelta > visionMsg.deltas[visionB.id].damageDelta,
    'Attack Resonance should give larger physical damageDelta than Mage Resonance');

  // Test accessory0 scoring.
  await sandbox.onmessage({
    data: {
      id: 12, mode: 'score-slot-choices', catalogToken: 'cat-v2', snapshot, enemyId: enemy.id, options,
      characterId: 1, baseBuild, slotKey: 'accessory0', candidateIds: [accA.id], chunkSize: 10,
    },
  });
  const accMsg = messages.find(m => m.id === 12 && m.type === 'slot-deltas');
  assert.equal(accMsg.done, true);
  assert.ok(accMsg.deltas[accA.id].damageDelta > 0, 'Power Ring on accessory0 increases damage');

  // Test skill:0 ability delta using an attack-boosting passive from the catalog.
  const bonusPassive = native.passives.find(p => /Attack \+\d+/.test(p.name) && p.equipCost <= 20);
  if (bonusPassive) {
    snapshot.characters[0].activeSkillIds = [...snapshot.characters[0].activeSkillIds, bonusPassive.id];
    await sandbox.onmessage({
      data: {
        id: 13, mode: 'score-slot-choices', catalogToken: 'cat-v2', snapshot, enemyId: enemy.id, options,
        characterId: 1, baseBuild, slotKey: 'skill:0', candidateIds: [-1, bonusPassive.id], chunkSize: 10,
      },
    });
    const skillMsg = messages.find(m => m.id === 13 && m.type === 'slot-deltas');
    assert.equal(skillMsg.done, true);
    assert.ok(skillMsg.deltas[bonusPassive.id].damageDelta > 0, 'equipping Attack passive on skill:0 increases damage');
  }
});

test('Phase 2A: party-aware score-slot-choices reflects party damage and cancels superseded streams', async () => {
  const { sandbox, messages } = loadWorkerSandbox();
  const { catalog, snapshot, enemy, weaponWeak, weaponStrong, accA } = fixture();
  const options = { goals: ['damage'], rounds: 2, partySize: 2, enemyCount: 1 };
  const partyMembers = [
    { characterId: 1, visionId: -1, equipment: { visionId: -1, weaponId: weaponWeak.id, armorId: -1, accessoryIds: [] }, equippedSkillIds: [] },
    { characterId: 2, visionId: -1, equipment: { visionId: -1, weaponId: -1, armorId: -1, accessoryIds: [] }, equippedSkillIds: [] },
  ];

  // Fire job 20 with chunkSize=1 WITHOUT awaiting completion, then immediately supersede with job 21.
  const p20 = sandbox.onmessage({
    data: {
      id: 20, mode: 'score-slot-choices', catalog, catalogToken: 'cat-v3', snapshot, enemyId: enemy.id, options,
      characterId: 1, baseBuild: partyMembers[0], partyMembers, slotKey: 'weaponId', candidateIds: [-1, weaponWeak.id, weaponStrong.id], chunkSize: 1,
    },
  });
  const p21 = sandbox.onmessage({
    data: {
      id: 21, mode: 'score-slot-choices', catalogToken: 'cat-v3', snapshot, enemyId: enemy.id, options,
      characterId: 1, baseBuild: partyMembers[0], partyMembers, slotKey: 'accessory0', candidateIds: [accA.id], chunkSize: 1,
    },
  });
  await Promise.all([p20, p21]);

  const msgs20 = messages.filter(m => m.id === 20 && m.type === 'slot-deltas');
  const msgs21 = messages.filter(m => m.id === 21 && m.type === 'slot-deltas');
  assert.equal(msgs20.some(m => m.done === true), false, 'superseded stream 20 must cancel before done:true');
  assert.equal(msgs21.at(-1).done, true);
  assert.ok(msgs21.at(-1).deltas[accA.id].damageDelta > 0, 'party-aware accessory delta should reflect party damage increase');
});
