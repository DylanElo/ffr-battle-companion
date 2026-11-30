const test = require('node:test');
const assert = require('node:assert/strict');
const Battle = require('../docs/battle.js');
const stock = require('../docs/data/catalog.json');
const skillRules = require('../docs/skill-rules.json');

const strike = 401010, faith = 230110, assail = 405060, charge = 405070, sageEye = 407080, deshell = 230090;
const equipment = { weaponId: -1, armorId: -1, accessoryIds: [], visionId: -1 };

function forecast(units, requests, { rounds = 1, resistances = {}, initiativeJitter = true, opponent, ...options } = {}) {
  const characters = units.map((unit, i) => ({
    id: i + 1, name: 'Party member ' + (i + 1), levelParamId: i + 1, baseSkillEquipCost: 500,
    passiveIds: unit.innate || [],
    stats: { HitPoint: 1000, MagicPoint: unit.mp ?? 100, Attack: 100, Intelligence: 100, Defence: 10, Mind: 10, Agility: unit.speed },
  }));
  const people = characters.map(({ id }, i) => ({
    id, experience: 0, joinStatus: 'Join', usable: true, baseParameters: [], activeSkillIds: [units[i].attack || strike, ...(units[i].commands || [])],
    equippedSkillIds: units[i].equipped || [], equipment,
  }));
  const catalog = {
    ...stock, skillRules, characters, visions: [], equipment: [], artifacts: [], masterSkills: [],
    battleRules: initiativeJitter ? stock.battleRules : {
      ...stock.battleRules, actionTimeCalcValueWithAgilityRatio: 0, actionTimeCalcValueWithFixValue: 0,
    },
    statGrowth: Object.fromEntries(people.map((person, i) => [
      person.id, { rows: [{ level: 1, requiredExperience: 0, adds: {}, skillIds: units[i].learned || [] }] },
    ])),
  };
  const snapshot = { characters: people, party: people.map(person => person.id), inventory: [], resonances: [], player: { difficulty: 'Normal' } };
  const enemy = {
    id: 90, level: 1, passiveIds: [], resistances: {}, statusResistances: resistances,
    stats: { MaxHitPoint: 1000000, MaxBreakPoint: 1000000, Mind: 10, Defence: 10, Agility: 0 },
  };
  const model = Battle.createModel(catalog, snapshot, opponent || enemy, {
    rounds, incomingDamage: 0, goals: ['damage'], partySize: units.length, effectRequests: requests, ...options,
  });
  const members = people.map((person, i) => {
    const input = { characterId: person.id, visionId: -1, equipment, equippedSkillIds: person.equippedSkillIds, fixedActionId: units[i].attack || strike };
    const evaluation = model.evaluate(input);
    assert.ok(evaluation.valid, evaluation.reason);
    return { ...input, evaluation };
  });
  return model.evaluateParty(members);
}

test('Purging Blade delivers both native breaks on hit regardless of the requested statuses', () => {
  const purge = 446310, fire = 220010;
  const units = [{ speed: 2000, attack: purge }, { speed: 1, attack: fire, innate: [1468] }];
  const fixedBuilds = { 1: { actionId: purge }, 2: { actionId: fire } };
  function spell(requests, resistances) {
    const fight = forecast(units, requests, { fixedBuilds, resistances });
    const cast = fight.resourceEvents[1].find(event => event.skillId === purge);
    assert.ok(cast?.mpCost > 0);
    return fight.resourceEvents[2].find(event => event.skillId === fire).common;
  }
  const both = spell({ 2: ['DeffenceDown', 'MindDown'] });
  const one = spell({ 2: ['DeffenceDown'] });
  const neither = spell({});
  const immune = spell({}, { MindDown: 100 });
  assert.ok(Math.abs(both.outgoingFactor - 1.3) < 1e-6);
  assert.equal(one.outgoingFactor, both.outgoingFactor);
  assert.equal(neither.outgoingFactor, both.outgoingFactor);
  assert.equal(one.defense, both.defense);
  assert.equal(neither.defense, both.defense);
  assert.ok(immune.defense > both.defense);
  assert.ok(Math.abs(immune.outgoingFactor - 1.15) < 1e-6);
});

test('Alpherg reflects Debrave unless the caster has Piercing Magic', () => {
  const debrave = 230190, alpherg = stock.enemies.find(enemy => enemy.id === 651);
  const simulate = innate => forecast([{ speed: 2000, commands: [debrave], innate }, { speed: 1 }], { 2: ['AttackDown'] },
    { rounds: 3, opponent: alpherg, incomingMode: 'fixed' });
  const blocked = simulate([]);
  assert.deepEqual(blocked.effectCoverage[0].roundCoverage, [0, 0, 0]);
  assert.match(blocked.effectCoverage[0].providers[0].blockedReason, /reflect/i);
  assert.equal(blocked.resourceEvents[1].some(event => event.skillId === debrave), false);
  const pierced = simulate([1065]);
  assert.deepEqual(pierced.effectCoverage[0].roundCoverage, [1, 1, 1]);
  assert.equal(pierced.resourceEvents[1].find(event => event.skillId === debrave).mpCost, 6);
});

test('Reflect on one ally blocks Bravery for that ally while other recipients remain valid', () => {
  const bravery = 230100;
  const simulate = innate => forecast([{ speed: 2000, commands: [bravery], innate }, { speed: 1, innate: [1071] }, { speed: 1 }],
    { 2: ['AttackUp'], 3: ['AttackUp'] }, { rounds: 2 });
  const blocked = simulate([]);
  assert.deepEqual(blocked.effectCoverage.map(row => row.roundCoverage), [[0, 0], [1, 1]]);
  assert.match(blocked.effectCoverage[0].providers[0].blockedReason, /reflect/i);
  assert.deepEqual(blocked.resourceEvents[1].filter(event => event.skillId === bravery).flatMap(event => event.targets.map(t => t.characterId)), [3]);
  const pierced = simulate([1065]);
  assert.ok(pierced.effectCoverage.every(row => row.coveredActions > 0));
});

test('group healing spends a single payment and skips only the reflecting ally', () => {
  const cure = 215000;
  const units = [{ speed: 2000, commands: [cure] }, { speed: 1, innate: [1071] }, { speed: 1 }];
  const fight = forecast(units, {}, { goals: ['durability'], rounds: 3, incomingDamage: 340 });
  const heals = fight.resourceEvents[1].filter(event => event.kind === 'ally-heal' && event.skillId === cure);
  assert.ok(heals.length > 0);
  for (const heal of heals) {
    assert.equal(heal.mpCost, 6);
    assert.deepEqual(heal.targets.map(target => target.characterId), [1, 3]);
    assert.ok(heal.targets.some(target => target.healed > 0));
  }
  assert.deepEqual(fight.roleOptions.healer.targetIds, [3]);
});

test('an ally’s Deshell Opener affects Fire for its native three turns without an effect request', () => {
  const fire = 220010, opener = 1297;
  const units = [{ speed: 2000, innate: [opener] }, { speed: 1, attack: fire, innate: [1468] }];
  const fight = forecast(units, {}, { rounds: 4, fixedBuilds: { 1: { actionId: strike }, 2: { actionId: fire } } });
  const spells = fight.resourceEvents[2].filter(event => event.skillId === fire);
  assert.deepEqual(spells.map(event => Math.round(100 * event.common.outgoingFactor)), [115, 115, 115, 100]);
  assert.ok(spells[0].common.defense < spells[3].common.defense);
});

test('Spiral Cut earns its self-only Bravery after the first hit and never passes it to a teammate', () => {
  const spiralCut = 447000;
  const units = [{ speed: 2000, attack: spiralCut }, { speed: 1 }];
  const fight = forecast(units, {}, { rounds: 2, fixedBuilds: { 1: { actionId: spiralCut }, 2: { actionId: strike } } });
  const events = (id, skill) => fight.resourceEvents[id].filter(event => event.skillId === skill);
  const statuses = event => event.context.battleEffects.map(source => source.status);
  assert.deepEqual(events(1, spiralCut).map(statuses), [[], ['AttackUp']]);
  assert.deepEqual(events(2, strike).map(statuses), [[], []]);
});

test('a kept Dualcast pays for Faith on its caster, buffs its sibling and covers subsequent turns', () => {
  const dualcast = 400730, thundaga = 220110;
  const fight = forecast([{ speed: 2000 }, { speed: 1, attack: thundaga, mp: 150, commands: [faith, dualcast] }],
    { 1: ['IntelligenceUp'], 2: ['IntelligenceUp'] }, { rounds: 3, fixedBuilds: { 1: { actionId: strike }, 2: { actionId: thundaga } } });
  const casts = fight.resourceEvents[2].filter(event => event.skillId === faith || event.skillId === thundaga);
  assert.deepEqual(casts.map(event => event.skillId), [faith, thundaga, faith, thundaga, faith, thundaga]);
  assert.ok(casts.filter(event => event.skillId === faith).every(event => event.mpCost === 6));
  assert.ok(casts.filter(event => event.skillId === thundaga).every(event => event.common.outgoingFactor === 1.5));
  assert.deepEqual(fight.effectCoverage.find(row => row.characterId === 1).roundCoverage, [0, 0, 0]);
  assert.deepEqual(fight.effectCoverage.find(row => row.characterId === 2).roundCoverage, [0, 1, 1]);
});

test('Nichol’s group formations occupy different normal turns and a paid formation persists for three rounds', () => {
  const party = forecast([{ speed: 2000, equipped: [assail, charge] }, { speed: 1 }], {
    2: ['OffensiveFormation', 'ChargeFormation'],
  }, { rounds: 4 });
  const casts = party.resourceEvents[1].filter(event => event.kind === 'ally-buff');
  assert.deepEqual(casts.map(event => event.round), [1, 2, 4]);
  assert.deepEqual(new Set(casts.map(event => event.skillId)), new Set([assail, charge]));
  assert.deepEqual(casts.map(event => event.mpCost), [6, 6, 6]);
  assert.equal(casts[0].skillId, casts[2].skillId);
  assert.deepEqual(party.effectCoverage.map(row => row.coveredActions).sort(), [3, 4]);
  assert.deepEqual(party.effectCoverage.find(row => row.coveredActions === 3).roundCoverage, [0, 1, 1, 1]);
  assert.equal(party.effectCoverageFraction, 7 / 8);
  assert.equal(party.remainingMp[1], 82);
  assert.equal(party.supportPolicies.filter(policy => policy.kind === 'requested').length, 2);
});

test('a complete setup counts only samples where both providers beat the same recipient', () => {
  const units = [{ speed: 100, equipped: [assail] }, { speed: 100, equipped: [charge] }, { speed: 100 }];
  const fight = forecast(units, { 3: ['OffensiveFormation', 'ChargeFormation'] }, { rounds: 2 });
  const [first, second] = fight.completeSetupCoverage[3];
  const individual = fight.effectCoverage.map(row => row.roundCoverage[0]);
  assert.ok(first > 0 && first < Math.min(...individual), JSON.stringify({ first, individual }));
  assert.equal(second, 1);
  assert.deepEqual(Object.keys(fight.completeSetupCoverage), ['3']);
});

test('a restored normal selection competes with the ally who just received Haste', () => {
  const requested = { 2: ['Haste', 'BreathRecoveryFormation', 'IronWallFormation'] };
  const run = speed => forecast([
    { speed, mp: 700, innate: [1509], equipped: [400650, 405080, 405110, 230130] }, { speed: 100 },
  ], requested, { rounds: 1, initiativeJitter: false });
  for (const [speed, expected] of [[115, 0], [500, 1]]) {
    const fight = run(speed), [initial, refund] = fight.supportOpeners;
    assert.deepEqual(initial.beforeCharacterIds, [2]);
    assert.ok(initial.actions.some(action => action.skillId === 230130));
    assert.equal(refund.grantSkillId, 405080);
    assert.equal(refund.beforeCharacterIds.includes(2), Boolean(expected));
    assert.deepEqual(fight.completeSetupCoverage[2], [expected]);
  }
});

test('a slower provider misses the opening window and covers the following rounds', () => {
  const party = forecast([{ speed: 1, equipped: [faith] }, { speed: 2000 }], { 2: ['IntelligenceUp'] }, { rounds: 3 });
  const [row] = party.effectCoverage;
  assert.deepEqual(row.roundCoverage, [0, 1, 1]);
  assert.equal(row.coveredActions, 2);
  assert.equal(row.lateActions, 1);
  assert.equal(party.effectCoverageFraction, 2 / 3);
});

test('different providers can satisfy two requests in the same round and a duplicate provider keeps its attack', () => {
  const party = forecast([
    { speed: 5000, equipped: [assail] }, { speed: 1000, equipped: [assail, charge] }, { speed: 1 },
  ], { 3: ['OffensiveFormation', 'ChargeFormation'] }, { rounds: 2 });
  assert.equal(party.effectCoverageFraction, 1);
  assert.deepEqual([1, 2].map(id => party.resourceEvents[id].filter(event => event.kind === 'ally-buff').map(e => [e.round, e.skillId])),
    [[[1, assail]], [[1, charge]]]);
  const formation = party.effectCoverage.find(row => row.status === 'OffensiveFormation');
  assert.deepEqual(formation.providers.map(source => [source.characterId, source.supplied]), [[1, true], [2, false]]);
});

test('a faster versatile provider leaves a shared spell to a slower specialist', () => {
  const party = forecast([
    { speed: 5000, equipped: [assail, charge] }, { speed: 1000, equipped: [assail] }, { speed: 1 },
  ], { 3: ['OffensiveFormation', 'ChargeFormation'] });
  assert.equal(party.effectCoverageFraction, 1);
  assert.deepEqual([1, 2].map(id => party.resourceEvents[id].filter(event => event.requested).map(event => event.skillId)),
    [[charge], [assail]]);
});

test('Haste moves a formation caster ahead next round after the opening turn order was set', () => {
  const haste = 230130;
  const units = [{ speed: 900, equipped: [haste] }, { speed: 100, equipped: [assail, charge] }, { speed: 125 }];
  const formations = ['OffensiveFormation', 'ChargeFormation'];
  const options = { rounds: 2, initiativeJitter: false };
  const withHaste = forecast(units, { 2: ['Haste'], 3: formations }, options);
  const without = forecast([{ speed: 900 }, ...units.slice(1)], { 3: formations }, options);
  const covered = result => result.effectCoverage.filter(row => row.characterId === 3).map(row => row.roundCoverage);
  assert.deepEqual(covered(withHaste), [[0, 1], [0, 1]]);
  assert.deepEqual(covered(without), [[0, 1], [0, 0]]);
});

test('a single landed Purging Blade keeps its attack damage and supplies two real debuffs for one payment', () => {
  const purgingBlade = 446310;
  const party = forecast([{ speed: 2000, equipped: [purgingBlade, deshell] }, { speed: 1 }],
    { 2: ['DeffenceDown', 'MindDown'] });
  const casts = party.resourceEvents[1].filter(event => event.requested);
  assert.equal(casts.length, 1);
  assert.equal(casts[0].skillId, purgingBlade);
  assert.equal(casts[0].mpCost, 40);
  assert.ok(casts[0].damage > 0);
  assert.equal(party.effectCoverageFraction, 1);
  assert.ok(party.effectCoverage.every(row => row.providers.some(source => source.skillId === purgingBlade && source.supplied)));
});

test('self-only, unequipped, unaffordable and immune sources have different coverage explanations', () => {
  const party = forecast([
    { speed: 1000, equipped: [sageEye, deshell, faith], mp: 0, learned: [assail] }, { speed: 1 },
  ], { 2: ['SageEye', 'OffensiveFormation', 'IntelligenceUp', 'MindDown'] },
  { resistances: { MindDown: 100 }, debuffOutcome: 'landed', assumedEffects: ['IntelligenceUp'] });
  const rows = Object.fromEntries(party.effectCoverage.map(row => [row.status, row]));
  assert.deepEqual([rows.SageEye, rows.OffensiveFormation].map(row => [row.state, row.providers.length]),
    [['unavailable', 0], ['unavailable', 0]]);
  assert.equal(rows.IntelligenceUp.state, 'unmet');
  assert.equal(rows.IntelligenceUp.providers[0].skillId, faith);
  assert.equal(rows.MindDown.state, 'unavailable');
  assert.match(rows.MindDown.providers[0].blockedReason, /resist/i);
  assert.equal(party.effectCoverageFraction, 0);
});

test('coverage explains when teammates cannot supply a self-only effect to a kept build', () => {
  const party = forecast([{ speed: 1000, equipped: [sageEye] }, { speed: 10 }],
    { 2: ['SageEye', 'IntelligenceUp'] }, { fixedBuilds: { 2: { ...equipment, equippedSkillIds: [] } } });
  const [selfOnly, allyBuff] = party.effectCoverage;
  assert.match(selfOnly.reason, /only affects its user/i);
  assert.match(allyBuff.reason, /no equipped source/i);
});

test('a native opening passive is usable immediately without borrowing another character’s turn or MP', () => {
  const party = forecast([{ speed: 1, equipped: [faith] }, { speed: 1000, innate: [1304] }], {
    2: ['IntelligenceUp'],
  }, { rounds: 3 });
  const [row] = party.effectCoverage;
  assert.equal(row.state, 'covered');
  assert.ok(row.providers.some(source => source.passiveId === 1304 && source.supplied));
  assert.ok(row.providers.some(source => source.skillId === faith && !source.supplied));
  assert.equal(party.resourceEvents[1].filter(event => event.skillId === faith).length, 0);
});
