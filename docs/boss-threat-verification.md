# Boss incoming damage

The named-boss forecast uses each enemy's listed moves, level, attacking stats and the defender's actual loadout. The stock catalog contains 35 bosses. Each has at least one supported damage move. Fourteen equip Double Action and 31 list at least one move with a named detrimental status.

## Source and selection

The AI rows in `boss-threat.js` come from the installed `DT_BtlUnitAIParameter`. The extracted source file has SHA-256 `c2512906dcd478d7963e7abd6bb5e2a9bad3aff416f4e62fe1ece0160080d6a5`. Rows are keyed by unit ID and checked against the unit's AI ID and current move list. This distinguishes Fire Hydra (unit 206, AI 17) from separately scripted bosses.

Fire Hydra's installed `BP_BtlUnitAI_017Turn2.ThinkInner` reads the owner's think count modulo two. Odd values select random list index 0, even values select index 1. `ExecuteInner` executes the scheduled skill and target. The native getter reads the owner's think count. A fresh AI think increments that field before dispatch. The forecast starts on the first think and advances the count for each scheduled selection.

| Fire Hydra selection | Odd think | Even think |
| --- | ---: | ---: |
| Crush | 60 | 30 |
| Trample | 25 | 0 |
| Flame | 15 | 30 |
| Fira | 0 | 40 |

The inspected executable has SHA-256 `b8c588e46ebadbe37feca7bdf2da0ae63a8538099d14a53ec0c2241b086e5ffa`. Its random-list handler selects the first or second parameter array and walks cumulative weights (`0x144F62CF6`, `0x144F52770`). Double Action (unlimited), passive 1003, grants effect 54001 on spawn. This permanent AddActionNum effect supplies one additional selection. Both selections can deal damage or trigger defense independently.

For other bosses the model gives each nonempty positive-weight pool an equal share of selections. The source weights establish relative frequency *within* a pool. The time spent in each pool, scripted zero-weight moves, special phases, summons, status durations, AI overrides and counters require separate evidence. A positive-weight action outside the supported damage formulas still occupies its draw. Entries without stock AI data use the moves currently listed with equal weight. A boss with an empty move list has no projected attacks.

## Listed attacks, live defenses and partial status resistance

Seven bosses have magical attacks on their move lists with no positive-weight magical selection. They are Beast of Ruin, Chaos Dragon, Hidon, Malboro Varietas, Pyroviper, Tartarosaurus and Yakhanati. The encounter summary names these additional attacks and shows their damage type. Shell can protect against those listed spells. Their unverified frequencies contribute zero to the expected HP forecast. “Any fight” keeps physical and magical protection available as party capabilities. Set a fixed hit to evaluate incoming HP loss in that scenario.

The native Light Magic selector uses Divine, which the unit parameter getter computes from Mind and the unit’s additional Divine field. All 35 stock boss rows have a zero additional Divine field, and none lists an intrinsically Light magical attack. A supplied Light spell still uses its caster’s computed Divine. The incoming formula supports ordinary stat, damage, accuracy and critical modifiers from the enemy’s decoded passives. The only passive IDs on the 35 stock bosses are Double Action (1003) and three counter passives (1034, 1082 and 1083). Their encounter-specific counter triggers remain outside the HP forecast. [Native parameter getter](damage-research.md) and [Light Magic selector](remaining-damage-passives-verification.md).

Each incoming selection uses the defender’s current HP, supported active effects and round. Protect Opener (1290, effect 1042) and Shell Opener (1291, effect 1163) last three BeginTurn rounds. Round four uses the unguarded value unless a later effect supplied protection. Named encounters use the actual incoming skill. A manual hit begins at the configured post-defense amount and applies matching live damage reductions.

The installed Deprotect and Deshell skill rows (230080 and 230090) have no primary status. Their SkillTarget effects 19054 and 19055 attach Defense Down or Mind Down after damage calculation, reduce the parent stat by 30 percent and last five BeginTurn rounds. The target tables give 17 bosses resistance 30 and 18 bosses resistance 50 for both statuses. The ordinary skill accuracy helper reads the primary skill's status. The application rate of these attached effects remains unverified. The default forecast credits an unresisted application. A separate option compares builds assuming a partially resisted application lands. A resistance of 100 or higher excludes that debuff in both cases. Enemy HP-phase transitions and lost turns from other status ailments remain unquantified. [Skill hit check](gamble-verification.md) and [mixed-command setup effects](mixed-command-verification.md).

Healing Magic +10% and +20% (1282 and 1283, effects 1387 and 1388) use the effect getter at `0x145112EA0`. Its recovery contribution matches root skill attributes in parameters 2 through 6. The recovery routine sums eligible instances at `0x14523460F` through `0x1452346C8` in single precision. Both passives can modify Cure. Ability-attribute heals and percentage-of-target-HP recovery do not receive these bonuses. Radiant Restoration defaults to KO targets and does not qualify as an ordinary heal for a living ally. [Recovery formula](finish-verification.md).

Run `node --test tests/boss-threat-audit.test.cjs` to check scripted move coverage, Any fight protection, partial resistance and immunity, Light Magic, expiration of Protect Opener, paid role assignments and additive healing potency.

## Defense and timing

Encounter notes match owned equipment with a decoded status-resistance effect to ailments on the boss’s move list. For example, Silver-Rimmed Glasses match a listed Blind move. These suggestions do not add damage, healing or saved turns to a build’s score. Ribbon’s broad ailment effect and special boss status scripts require separate handling.

The forecast schedules the boss alongside the party using the difficulty-adjusted Agility and the sampled initiative arithmetic. Its second selection uses the native NPC divisor of two. A stagger cancels remaining boss selections for the round. The shipped tutorial confirms this rule in `ST_Tutorial_Break`, row `Tutorial_Break_002`. Each Single selection picks a living target when it executes. Group and All include all living targets. Random selects a living target for each damage part, consistent with the native Triple Threat description (skill 505940). The model samples these target choices uniformly. Scripted targeting overrides and additional enemy actors require encounter-specific evidence. [Initiative verification](initiative-verification.md)

Physical and magical damage use their respective attack and defense, native coefficient, level formula, per-hit ratios, elemental resistance, supported incoming reductions, difficulty taken, hit/critical probabilities and center damage variance. Element absorption heals up to the ordinary HP ceiling and preserves any existing overheal. The threat profile lists known detrimental effects attached to target bundles. Their raw chances do not quantify lost player turns. For example, Dark immunity changes matching incoming elemental damage; a predicted Sleep application does not silently remove an action.

Each sampled path awards half the surviving HP or assesses a defeat penalty proportional to the horizon lost. The forecast averages those path scores, so surviving one sample still leaves penalties for the lost samples. A knockout records the completed rounds and selections. A lethal incoming hit also credits the fraction of that hit the defender could withstand. An HP-cost knockout records the selections completed before paying the cost. Explicit survival requirements use the lowest final HP across sampled paths. Manual fixed hits retain the configured post-defense amount and their existing place after the recipient's normal turn.

Run `node --test tests/boss-threat.test.cjs tests/boss-turns-and-survival.test.cjs` for an owned-equipment comparison, Fire Hydra's pool checks, physical-only and empty-move controls, fixed-hit compatibility and the lethal-hit ranking regression. These tests exercise the model. The installed rows and instructions supply source evidence; the procedure does not replay a captured enemy battle.
