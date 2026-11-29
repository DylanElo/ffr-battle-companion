import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildFinderIndex, defaultFinderState, FINDER_PRESETS, queryFinder, renderFinder } from '../docs/catalog-finder.js';

const require = createRequire(import.meta.url);
const catalog = require('../docs/data/catalog.json');
const core = require('../docs/core.js');
const stats = require('../docs/stats.js');

const AWF_ID = 1006; // Archwitch Fina

test('Archwitch Fina debuff-synergy gear query surfaces her whips and excludes ineligible gear', () => {
  const { matches, counts } = queryFinder(catalog, { category: 'Weapon', characterId: AWF_ID, tags: ['debuff-synergy'] }, { core, stats });
  const names = matches.map(m => m.entry.name);
  assert.ok(names.includes('Fire Birch+'), 'Fire Birch+ (Aggravation + Skilled Disruptor)');
  assert.ok(names.includes('Fire Birch'), 'Fire Birch');
  assert.ok(names.includes('Whip of Affliction'), 'Whip of Affliction (Skilled Disruptor)');
  assert.ok(names.includes('Cursed Whip'), 'Cursed Whip');
  assert.ok(!names.includes('Briar Edge'), 'Briar Edge is a Greatsword and cannot be equipped by Archwitch Fina');
  assert.ok(counts.passive >= 4, 'Live category counts report matching passives even while Weapons tab is active');
});

test('Enemy debuff filter distinguishes enemy inflictors from self-debuff drawbacks', () => {
  const awfDebuffGear = queryFinder(catalog, { category: 'equipment', characterId: AWF_ID, tags: ['any-debuff'] }, { core, stats });
  const awfNames = awfDebuffGear.matches.map(m => m.entry.name);
  assert.ok(awfNames.includes('Xibalba Coat'), 'Xibalba Coat (Slow Opener on random enemy)');
  assert.ok(!awfNames.includes('Iron Sandals'), 'Iron Sandals (Auto-Slow on self) must not match enemy debuffs');
  assert.ok(!awfNames.includes('Berserker Ring'), 'Berserker Ring (Auto-Berserk on self) must not match enemy debuffs');

  const teamDebuffGear = queryFinder(catalog, { category: 'equipment', tags: ['any-debuff'] }, { core, stats });
  const teamNames = teamDebuffGear.matches.map(m => m.entry.name);
  for (const expected of ['Jackpot Gun', 'Barrier Bane', 'Anatomy of Magic', 'Hastur Long Barrel', 'Ultra Magnum', 'Xibalba Coat']) {
    assert.ok(teamNames.includes(expected), `Expected ${expected} in team-wide debuff gear`);
  }
});

test('Debuffs & ailments preset surfaces both inflictors and payoffs across all categories', () => {
  const preset = FINDER_PRESETS.find(p => p.id === 'debuffs');
  const { matches } = queryFinder(catalog, { category: 'all', tags: preset.tags, matchMode: preset.matchMode }, { core, stats });
  const byKey = new Map(matches.map(m => [m.entry.key, m.entry]));
  assert.ok(byKey.has('equipment:10696'), 'Fire Birch+');
  assert.ok(byKey.has('equipment:11029'), 'Xibalba Coat');
  assert.ok(byKey.has('ability:408120'), 'Distress');
  assert.ok(byKey.has('passive:1468'), 'Aggravation');
  assert.ok(byKey.has('passive:1430'), 'Tenebrous Rites');
  assert.ok(byKey.has('passive:1425'), 'Insult to Injury');
  assert.ok(byKey.has('passive:1326'), 'Skilled Disruptor');
  assert.ok(byKey.has('passive:1235'), 'Deprotect on Stagger');
});

test('Passives list all equipment, Resonance, and Spirit sources and interpolate description placeholders', () => {
  const built = buildFinderIndex(catalog, core);
  const agg = built.byKey.get('passive:1468');
  assert.ok(agg);
  const labels = agg.sources.map(s => s.label);
  assert.ok(labels.includes('Fire Birch+'));
  assert.ok(labels.some(l => l.startsWith('Zidane · Sync')));
  assert.ok(labels.some(l => l.includes('Spirit of Zidane')));

  const tenebrous = built.byKey.get('passive:1430');
  assert.ok(tenebrous);
  assert.match(tenebrous.desc, /30%/);
  assert.doesNotMatch(tenebrous.desc, /\{Effect/);
});

test('Card explorer renders inline effects, active pills, quick presets, and Equip button without clicking individual rows', () => {
  const snapshot = {
    characters: [{ id: AWF_ID, joinStatus: 'Join', usable: true, experience: 0, equipment: { weaponId: -1, armorId: -1, accessoryIds: [-1, -1], visionId: -1 }, activeSkillIds: [], equippedSkillIds: [] }],
    inventory: [{ id: 10696, quantity: 1 }, { id: 11029, quantity: 1 }, { id: 10720, quantity: 1 }],
    resonances: [],
    party: [AWF_ID],
  };
  const available = core.ownedStock(snapshot);
  const preset = FINDER_PRESETS.find(p => p.id === 'debuffs');
  const state = { ...defaultFinderState(), category: 'all', characterId: AWF_ID, ownedOnly: true, preset: preset.id, tags: preset.tags, matchMode: preset.matchMode };
  const html = renderFinder({ catalog, snapshot, state, available, charId: AWF_ID, core, stats });

  assert.match(html, /class="finder-grid"/, 'Uses full-width card grid instead of cramped master-detail sidebar');
  assert.match(html, /Fire Birch\+/);
  assert.match(html, /Xibalba Coat/);
  assert.match(html, /Aggravation/);
  assert.match(html, /Slow Opener/);
  assert.match(html, /Start of battle/, 'Shows trigger timing inline on the card');
  assert.match(html, /Equip on Archwitch Fina/);
  assert.match(html, /Usable by: Archwitch Fina ×/, 'Shows removable active filter pill');
  assert.doesNotMatch(html, /Jackpot Gun/, 'Hides ineligible Gun when Archwitch Fina is selected');
  assert.doesNotMatch(html, /\{Effect\d+/, 'No raw description placeholders leak to UI');
});
