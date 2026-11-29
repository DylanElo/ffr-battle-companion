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

## Defense and timing

Each selection picks one living target for Single/Random moves or includes all living members for Group/All moves. Damage resolves after the selected character's ordinary action in the forecast. Enemy interruption/initiative, retargeting of individual Random hits and encounter-specific enemy turn schedules remain approximate. The forecast models one enemy actor; changing outgoing target count does not add independent attacker AIs.

Physical and magical damage use their respective attack and defense, native coefficient, level formula, per-hit ratios, elemental resistance, supported incoming reductions, difficulty taken, hit/critical probabilities and center damage variance. Element absorption heals up to the ordinary HP ceiling and preserves any existing overheal. The threat profile lists known detrimental effects attached to target bundles. Their raw chances do not quantify lost player turns. For example, Dark immunity changes matching incoming elemental damage; a predicted Sleep application does not silently remove an action.

A durability build against a named boss is scored on expected surviving HP. When all modeled paths end in defeat, the ranking uses how far the defender got through the scheduled horizon. Each completed round and each completed boss selection contributes. The fatal selection contributes the fraction of its lethal hit the defender could withstand. Explicit survival requirements still use the minimum final HP over the sampled paths. Manual fixed hits retain their post-defense amount and selected damage type.

Run `node --test tests/boss-threat.test.cjs` for an owned-equipment comparison, Fire Hydra's pool checks, physical-only and empty-move controls, fixed-hit compatibility and the lethal-hit ranking regression. These tests exercise the model. The installed rows and instructions supply source evidence; the procedure does not replay a captured enemy battle.
