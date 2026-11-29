const test = require('node:test');
const assert = require('node:assert/strict');
const Search = require('../docs/search.js');

function fixture(hostCount, visionCount) {
  const characters = Array.from({length: hostCount}, (_, i) => ({id: i + 1, sex: 'Male', weaponType: 'Sword', armorTypes: []}));
  const visions = Array.from({length: visionCount}, (_, i) => ({id: 100 + i}));
  const equipment = Array.from({length: 30}, (_, i) => ({
    id: 1000 + i, type: 'Accessory', stats: {PhysicalAttack: i}, passiveIds: []
  }));
  const snapshot = {
    characters: characters.map((c, i) => ({...c, usable: true, joinStatus: 'Join', equippedSkillIds: [],
      equipment: {weaponId: -1, armorId: -1, accessoryIds: [1000, 1000], visionId: visions[i].id}})),
    resonances: visions, inventory: equipment.map(e => ({id: e.id, quantity: 16})), party: characters.slice(0, 4).map(x => x.id)
  };
  return {catalog: {characters, visions, equipment}, snapshot};
}

test('four-member search shares work across the whole roster, replaces both saved accessories, and preserves every published best', () => {
  const {catalog, snapshot} = fixture(8, 26);
  const coverage = new Map(), checkpoints = [];
  const options = {partySize: 4, beamWidth: 3, maxResults: 1, candidatesPerVision: 4,
    maxEvaluations: 12000, perLoadoutBudget: 120, jointOptimization: true};
  const result = Search.rankParties(catalog, snapshot, {options,
    evaluate({characterId, visionId, equipment}) {
      const key = characterId + '/' + visionId;
      coverage.set(key, (coverage.get(key) || 0) + 1);
      return {valid: true, score: equipment.accessoryIds.filter(id => id === 1029).length};
    },
    evaluateParty(members, context) {
      const score = members.reduce((sum, m) => sum + m.score, 0);
      // Give misleading trial estimates to low-damage parties; published scores always use the full objective.
      return {score: context.samples ? 20 - score : score};
    },
    checkpoint(update) {checkpoints.push(update.results[0]);}
  });
  assert.equal(coverage.size, 8 * 27);
  assert.ok(Math.min(...coverage.values()) >= 40, 'Every host and eligible Vision must receive gear trials beyond its seed');
  assert.ok(result.evaluations <= 12000);
  assert.ok(checkpoints.some(p => p.members.some(m => m.equipment.accessoryIds.every(id => id === 1029))));
  assert.equal(result.results[0].score, 8);
  assert.ok(result.results[0].score >= Math.max(...checkpoints.map(p => p.score)));
  assert.equal(Search.validateParty(catalog, snapshot, result.results[0].members, options), '');
});

test('a qualified saved-team healer is checked before broad exploration, using the full fixed policy', () => {
  const {catalog, snapshot} = fixture(4, 4);
  const options = {partySize: 4, fixedCharacterIds: [1, 2, 3, 4], minHealers: 1, jointOptimization: true, maxEvaluations: 110,
    maxResults: 1, perLoadoutBudget: 4, beamWidth: 2};
  let calls = 0, first;
  Search.rankParties(catalog, snapshot, {options,
    savedMember(saved, role, evaluate) {
      if (role && saved.id !== 2) return null;
      return evaluate(role ? [90] : [], 42);
    },
    evaluate({equippedSkillIds, fixedActionId}) {
      calls++;
      return {valid: true, score: 1, canHeal: equippedSkillIds?.includes(90), equippedSkillIds, skillId: fixedActionId || 42};
    },
    evaluateParty(members, context) {return {score: 4, fixedPolicy: context.compareSupportPolicies === false, full: !context.samples};},
    checkpoint(update) {first ||= {calls, party: update.results[0], reasons: update.reasons};}
  });
  assert.equal(first.calls, 5);
  assert.equal(first.party.evaluation.full, true);
  assert.equal(first.party.evaluation.fixedPolicy, true);
  assert.ok(first.reasons.length);
  assert.deepEqual(first.party.members.find(m => m.characterId === 2).evaluation.equippedSkillIds, [90]);
  assert.equal(Search.validateParty(catalog, snapshot, first.party.members, options), '');
});
