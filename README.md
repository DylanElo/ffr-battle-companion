# Resonance Battle Companion

**Build your FINAL FANTASY RESONANCE characters one at a time, with every piece explained, and equip them in one click.**
**https://dylanelo.github.io/ffr-battle-companion/**

![A party built for Gogmagog](docs/img/readme-party.webp)

1. **Load your save.** It's in `%LOCALAPPDATA%\FFRS\Steam`, inside the numbered folder.
2. **Pick your encounter.** Open **Bosses**, select the enemy, then choose a character build or **Find a party**. You can also change **Against** in the character builder; a character you haven't chosen a fight for follows Team Builder's encounter. **Lock** any pieces or abilities you want to keep.
3. **Keep as plan**, then move on to the next character: gear you have kept is reserved.
4. **Equip in my save**, then swap the downloaded file into your save folder.

The Characters page shows these steps and ticks them off as you go. Each page has its own address, so Back and Forward move between pages and you can link to a boss or Resonance.

The **Bosses** page includes every unit flagged as a boss in the game’s Enemy and Boss categories. Alternate forms and rematches keep their own stats. Entries that share an English name and level show their base HP and unit ID. Clear **Bosses only** to find unflagged targets such as limbs and adds.

In a character’s **Battle setup**, check which effects your gear supplies at the start, then choose the buffs and enemy debuffs to assume in the individual forecast. After choosing your build, select **Use in Team Builder**. **Team Builder** keeps the displayed Resonance, gear, abilities and selected attack sequence, and reserves those items while it searches for teammates. You can also bring a build across with no requested effects. When you request effects, the result names the providers and shows how often each effect was active before the character acted and how often the whole requested setup was ready together. Teammates can combine support casts through equipped commands such as Arms Akimbo or Dualcast. Expand the support sequence to see the cast order, recipients and MP spent in a sample fight. Enemy resistance follows your encounter settings.

**Team Builder** compares damage and durability by default. It can spend a character’s turn healing a wounded ally or protecting the party if that improves the forecast. Select **Ally healing**, **Ally protection**, or **Offensive support** to prioritise a role. **Must have** requires an affordable command that can help a teammate. Expand a result to see the caster, skill, targets and costs.

**Game data** shows how many of your owned Resonances the builder recognises. The built-in catalog covers the stock game. To use a Studio installation, run `python tools/export-installed-catalog.py --output ../installed-catalog.json` from this checkout, then choose **Game data → Import installed catalog**. You can specify a Studio engine directory with `--engine`. The catalog and save stay in the browser. Unknown owned IDs are listed so you can see which kits and permanent bonuses the estimate misses.

Search abilities by name or description, filter by type, or show only those you can equip now. Equipped abilities and the AP/slot meter stay visible.

Character **Build** offers two search methods. **Standard** uses up to 5,000 main gear evaluations across eligible Resonances and tries up to 250 gear changes per Resonance. Its result shows which choices it shortlisted. Standard defaults to no time limit and also offers 30-second and two-minute searches.

Select **Exhaustive** to search every legal gear and ability loadout for the eligible Resonances in your loaded catalog. The search uses your chosen boss, goals, locks, reservations and fight settings. It compares the command sequences supported by the combat model for each loadout. Progress shows the current Resonance, gear layouts, ability loadouts and command sequences. A large inventory can produce millions of gear layouts before abilities are counted. Keep the tab open while the search runs. If you already have a Standard result you like, leave its gear and ability loadout selected when starting Exhaustive. The search tries that loadout first and scores the command choices supported in Exhaustive mode.

While a Build runs, the loadout, locks and character list are paused so a stray click can't discard the search; stop it first to edit. **Stop and keep best** uses the strongest scored build available at that moment and marks the search incomplete. Only a finished Exhaustive search reports the highest modeled score. Its coverage identifies missing data. Import your installed catalog under **Game data** to include recognized modded Resonances. Open a result’s details to compare it with your pre-Build draft. **Restore pre-Build draft** brings back its gear, abilities and locks. **Try selected result** reapplies the recommendation.

A newer save starts with the plans and goals of the save you used last, after checking current ownership, learned abilities and shared gear; plans that no longer fit are listed for review. Press **Undo** to start empty, or use **Continue plans from another save** to copy from a different one. Existing plans and unsaved edits are preserved; rejected plans remain in the original workspace with their conflicts listed. **Gear sharing & export → Export plans** saves your kept plans as a file; **Import plans** brings them back into any save the same way, so you can keep plans across browsers or after clearing site data.

Build details include **Assumptions and model limits**: the actual fight settings, relevant unsupported or deferred effects, resource warnings and evidence links. Arithmetic checks do not establish live-fight accuracy or prove a globally best build.

**Find useful unlocks** checks upcoming Sync rewards on owned Resonances, closest milestones first. It compares abilities, Spirits and permanent stat or AP gains against the chosen boss and requirements. Each result shows how much the milestone itself adds and how much the character gains from the full path. Both comparisons use the same gear, Resonance and ability locks. Unlock previews do not modify your plan or save.

Your save is read in your browser and never uploaded. Without a save you can still look up every boss and Resonance.

Fan-made, not affiliated with Square Enix. Something wrong? [Open an issue](https://github.com/DylanElo/ffr-battle-companion/issues/new).

<details>
<summary>How the estimates work</summary>

The party search compares legal teams of four over five modeled rounds, using owned gear, unlocked actions, eligible repeats, and available AP and MP. Named encounters use supported enemy moves, targeting, elemental resistance and defenses. The result lists the moves used in the forecast. **Expert scenario** also lets you set a fixed hit. The search works within a finite budget and offers completed builds while it continues.

The damage arithmetic was checked against isolated instruction blocks of the installed game executable: 1,009 attack/defense pairs, 5,000 HP cases, 5,000 stagger cases and all 9,801 level pairs from 1 to 99. Turn order, stagger, Limit Bursts, Finish attacks, HP/MP costs, luck and form states follow verified native rules; random turn order and Gamble outcomes are averaged over reproducible samples. Enemy entries are base data, so a specific fight can differ.

Evidence and limits: [model notes](docs/model-notes.md), [combat](docs/combat-verification.md), [commands](docs/command-verification.md), [initiative](docs/initiative-verification.md), [mixed commands](docs/mixed-command-verification.md), [special actions](docs/special-action-verification.md), [HP costs](docs/hp-cost-verification.md), [resource states](docs/resource-state-verification.md), [forms, Focus and reactions](docs/state-action-verification.md), [Gamble](docs/gamble-verification.md), [Finish](docs/finish-verification.md).
</details>

## Development

Static files in [`docs/`](docs), no build step: `python -m http.server -d docs`. Tests: `node --test` (Node 22+); CI runs the same command. Tests that need the local desktop importer and a real save skip without it.

- [`docs/app.js`](docs/app.js): the interface. Characters (home), Team Builder, Bosses, Resonances and Finder.
- [`docs/optimizer-ui.js`](docs/optimizer-ui.js) and [`docs/build-details.js`](docs/build-details.js): results as the move, gear, abilities and always-on effects; each opens to the game's description and what it adds.
- [`docs/piece-details.js`](docs/piece-details.js), [`docs/slot-ui.js`](docs/slot-ui.js) and [`docs/abilities.js`](docs/abilities.js): the game's description of a piece, one gear or Resonance slot with its choices, and manually equipped abilities with their AP cost.
- [`docs/core.js`](docs/core.js): stock, reservations, recommendations and mastery rules.
- [`docs/workspace.js`](docs/workspace.js): discovery of previous browser plans and validation when carrying them into another save.
- [`docs/result-explanations.js`](docs/result-explanations.js): player-facing scenario assumptions, passive coverage and evidence limits.
- [`docs/unlock-recommendations.js`](docs/unlock-recommendations.js) and [`docs/unlock-ui.js`](docs/unlock-ui.js): isolated future Sync comparisons and their preview cards.
- [`docs/save.js`](docs/save.js): the encrypted save format. [`docs/save-io.js`](docs/save-io.js) reads a save into a snapshot and writes plans into a copy of it, refusing a save that changed after it was loaded.
- [`docs/damage.js`](docs/damage.js), [`docs/passives.js`](docs/passives.js) and [`docs/stats.js`](docs/stats.js): native-formula damage, supported effect rules and saved-progression stat derivation.
- [`docs/battle.js`](docs/battle.js) and [`docs/search.js`](docs/search.js): legal loadouts and the shared-inventory party search, in a Web Worker. Every character gets a share of the candidate time budget before teams are ranked. The beam ranks parties on a few reproducible samples (members' own scores after its deadline), and every party shown is re-scored on all of them.
- [`docs/data/catalog.json`](docs/data/catalog.json): game tables (Resonances, skills, passives, equipment, characters, enemies), generated locally from an installed copy of the game.
- Run `python tools/export-stock-enemies.py --check` to compare the bundled hostile units and portrait map against the extracted game tables and English localization. Omit `--check` to refresh them.
- Asset links carry `?v=` cache versions. Bump a file's version in every reference when it changes; `tests/asset-versions.test.cjs` fails on unversioned or mismatched references.
- The page allows only its own scripts, styles, fonts and data (Content-Security-Policy in `index.html`). The Chivo font is bundled under the [SIL Open Font License](docs/fonts/OFL.txt).
