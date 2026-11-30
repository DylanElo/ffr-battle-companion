// Separate native units can share an English name and level, even in the same fight: forms, element modes,
// event versions. The game's own unit names say which is which, so each variant is labelled from the parts of
// its native name that differ within its group, falling back to weaknesses, HP and finally the unit id.
const NUMERALS = {一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9};
const ELEMENTS = {火: 'Fire', 氷: 'Ice', 風: 'Wind', 土: 'Earth', 雷: 'Thunder', 水: 'Water', 光: 'Light', 闇: 'Dark'};
const TOKENS = [
  [/コロシアム/, () => 'Colosseum'],
  [/イベント(?:用|戦|エネミー)?\s*(\d+)?/, m => m[1] ? `event ${m[1]}` : 'event'],
  [/第([一二三四五六七八九\d])(?:形態|本体)?/, m => `form ${NUMERALS[m[1]] ?? Number(m[1])}`],
  [/モード\s*(\d+)/, m => `mode ${m[1]}`],
  [/[()]([火氷風土雷水光闇])/, m => `${ELEMENTS[m[1]]} mode`],
  [/平時/, () => 'normal'],
  [/HEAT/i, () => 'heat'],
  [/(\d+)/, m => `variant ${m[1]}`],
];

/** English tokens for the variant markers in a native unit name, e.g. "…第一形態２（風）" → form 1, Wind mode, variant 2. */
export function nativeVariantTokens(row) {
  let rest = String(row || '').normalize('NFKC');
  const tokens = [];
  for (const [pattern, label] of TOKENS) {
    const match = rest.match(pattern);
    if (!match) continue;
    tokens.push(label(match));
    rest = rest.replace(pattern, ' ');
  }
  return tokens;
}

const weakTo = enemy => Object.entries(enemy.resistances || {}).filter(([, value]) => String(value).split('::').pop() === 'Weakness')
  .map(([element]) => element.split('::').pop());
const FALLBACKS = [
  enemy => { const weak = weakTo(enemy); return weak.length ? `weak to ${weak.join('/')}` : 'no weakness'; },
  enemy => Number.isFinite(enemy.stats?.MaxHitPoint) ? `${enemy.stats.MaxHitPoint.toLocaleString('en')} HP` : '',
  enemy => `#${enemy.id}`,
];

/** Map of enemy id → short label for every enemy that shares its English name and level with another. */
export function encounterVariantLabels(enemies) {
  const groups = new Map(), labels = new Map();
  for (const enemy of enemies || []) {
    const key = JSON.stringify([enemy.name, enemy.level]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(enemy);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const tokens = new Map(group.map(enemy => [enemy.id, nativeVariantTokens(enemy.row)]));
    // A token every variant shares (a numbered companion, a remastered fight) tells nothing apart.
    const shared = [...new Set(tokens.get(group[0].id))].filter(token => group.every(enemy => tokens.get(enemy.id).includes(token)));
    const parts = new Map(group.map(enemy => [enemy.id, tokens.get(enemy.id).filter(token => !shared.includes(token))]));
    const text = enemy => parts.get(enemy.id).join(' · ');
    for (const detail of FALLBACKS) {
      const counts = new Map();
      for (const enemy of group) counts.set(text(enemy), (counts.get(text(enemy)) || 0) + 1);
      // A variant with no marker of its own is unclear even when no other variant shares that empty label.
      const unclear = group.filter(enemy => counts.get(text(enemy)) > 1 || !text(enemy));
      if (!unclear.length) break;
      const values = unclear.map(detail);
      const last = detail === FALLBACKS.at(-1);
      if (last || new Set(values).size > 1 || unclear.length === 1)
        unclear.forEach((enemy, i) => { if (values[i]) parts.get(enemy.id).push(values[i]); });
    }
    for (const enemy of group) labels.set(enemy.id, text(enemy).replace(/^./, c => c.toUpperCase()));
  }
  return labels;
}
