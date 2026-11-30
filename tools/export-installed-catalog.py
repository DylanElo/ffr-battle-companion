"""Export a private Companion overlay from the tables physically installed by FFR Vision Studio v2."""
import argparse
from functools import partial
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
FORMAT = "ffr-companion-installed/1"
PATHS = {
    "visions": "Item/Vision/DT_VisionItemData",
    "awake": "Item/Vision/DT_VisionAwakeningMasteryData",
    "sync": "Item/Vision/DT_VisionSynchroMasteryData",
    "units": "Unit/DT_UnitParameter",
    "levelList": "Unit/LevelParameter/DT_UnitLevelParameterList",
    "skills": "Skill/DT_SkillData",
    "assets": "Asset/Skill/CDT_SkillAsset_Prod",
    "passives": "Skill/DT_PassiveSkillData",
    "effects": "Skill/DT_SkillEffectData",
    "masterSkills": "Skill/DT_MasterSkillData",
    "equipment": "Item/DT_EquipmentItemData",
    "general": "Skill/Other/DT_SkillGeneralData",
}
STATS = ("MaxHitPoint", "MaxMagicPoint", "Attack", "Defence", "Intelligence", "Mind", "Divine", "Agility", "MaxBreakPoint")
GROWTH = ("MaxHitPoint", "MaxMagicPoint", "Attack", "Defence", "Intelligence", "Mind", "Agility", "SkillEquipCost")
ARRAYS = ("visions", "skills", "passives", "effects", "masterSkills", "equipment")
JAPANESE = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff66-\uff9f]")


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(args):
    result = subprocess.run([str(x) for x in args], capture_output=True, encoding="utf-8", errors="replace")
    if result.returncode:
        raise ValueError(f"{Path(args[0]).name} failed: {(result.stderr or result.stdout)[-1000:]}")


def hashed(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def by_id(rows):
    result = {r["ID"]: (name, r) for name, r in rows.items()}
    require(len(result) == len(rows), "Duplicate IDs in installed table")
    return result


def positive(values):
    return sorted({value for value in values if type(value) is int and value > 0})


def enum(value):
    return value.rsplit("::", 1)[-1]


def localized_text(strings, warnings, value, fallback=""):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        if "ns" in value:
            return strings.get(value["ns"], {}).get(value["key"], value["text"])
        result = strings.get(value["table"].rsplit(".", 1)[-1], {}).get(value["key"])
        if result is not None:
            return result
        warnings.add(f"Missing English localization for {value['key']}.")
    return fallback


def ability_fields(name, row, native, bundled, resolve):
    def display(field, catalog_field, fallback=""):
        value = resolve(row[field], fallback)
        # Compare the native FText reference or literal before substituting its stock translation.
        if row[field] != native.get(field):
            return value
        translated = bundled.get(catalog_field)
        if JAPANESE.search(value):
            if translated and not JAPANESE.search(translated):
                return translated
            if translated == "" and bundled.get("nativeText", {}).get(catalog_field) == value:
                return ""  # The release explicitly removed this stock placeholder.
        if field == "Description" and translated == "" and value == f"SkillDescription{row['ID']}":
            return ""  # Some native inline descriptions are bare localization tokens.
        return value

    return {"id": row["ID"], "row": name, "name": display("Name", "name", name),
            "desc": display("Description", "desc"), "equipCost": row["equipCost"]}


def extract_tables(engine, directory, state):
    receipt = state["visionPack"]["tables"]
    require(receipt["format"] == "v2" and receipt["marker"], "Studio has no installed v2 tables receipt")
    stem = receipt["name"]
    require(Path(stem).name == stem and stem.startswith("zzz_FFRVisionStudio"), "Invalid installed tables filename")
    paks = Path(state["gameRoot"]) / "FFRS/Content/Paks"
    inputs = directory / "inputs"
    inputs.mkdir()
    for ext in ("utoc", "ucas", "pak"):
        source = paks / "~mods" / (stem + "." + ext)
        expected = receipt["files"][ext]
        require(source.stat().st_size == expected["size"] and hashed(source) == expected["sha256"],
                f"The installed .{ext} differs from Studio's recorded installation")
        if ext != "pak":
            shutil.copyfile(source, inputs / source.name)
            require(hashed(inputs / source.name) == expected["sha256"], "Installed tables changed during read")
    # Native package imports resolve localization and level-table references. Links avoid copying the game.
    for source in [*paks.glob("*.utoc"), *paks.glob("*.ucas")]:
        if source.stem == "global" or source.stem.startswith("FFRS-"):
            os.link(source, inputs / source.name)
    destination = directory / "legacy"
    filters = [*PATHS.values(), "Unit/LevelParameter/Vision/"]
    args = [engine / "tools/retoc/retoc.exe", "to-legacy", "--no-shaders", "--no-script-objects"]
    for rel in filters:
        args.extend(["--filter", "Datatable/" + rel])
    run([*args, inputs, destination])
    extracted = destination / "FFRS/Content/Datatable"
    native = engine / "extracted/rows"
    mappings = directory / "Mappings.usmap"
    shutil.copyfile(engine / "extracted/Mappings.usmap", mappings)
    require(hashed(mappings) == receipt["inputs"]["usmap"], "The installed mappings differ from the tables receipt")

    def table(rel):
        asset = (extracted / rel).with_suffix(".uasset")
        if not asset.exists():  # Studio includes only overridden packages in the tables container.
            return load((native / rel).with_suffix(".json"))["rows"]
        out = directory / (rel.replace("/", "_") + ".json")
        run([engine / "bin/ffr-dt.exe", "rows", asset, out, "--usmap", mappings])
        return load(out)["rows"]

    for required in ("visions", "units"):
        require((extracted / (PATHS[required] + ".uasset")).is_file(), f"Installed {required} package is missing")
    return table


def make_overlay(engine, base, default_rules, work):
    state = load(engine / "game_state.json")
    receipt = state["visionPack"]["tables"]
    table = extract_tables(engine, work, state)
    raw = {key: table(rel) for key, rel in PATHS.items()}
    indexed = {k: by_id(v) for k, v in raw.items() if k not in ("awake", "sync", "general")}
    stock = {k: {r["id"]: r for r in base[k]} for k in ARRAYS}
    provenance = {r["table"]:r["sha256"] for r in base["provenance"]}
    baseline_tables = {}
    for key in ("skills","passives","effects","equipment"):
        name = PATHS[key]
        expected = provenance[name]
        require(hashed((engine/"extracted/rows"/name).with_suffix(".json")) == expected,
                f"The stock {name} extract differs from this Companion catalog. Use the matching base catalog.")
        baseline_tables[name] = expected
    loc = load(engine / "extracted/locres_en.json")
    warnings = set()
    text = partial(localized_text, loc, warnings)

    # Standard recipe rows embed their catalog key. Resolve it from the installed package even when
    # Studio has staged a different roster. Custom rows carry their display name instead.
    keys = set(receipt["placedKeys"])
    require(len(keys) == len(receipt["placedKeys"]), "Duplicate key in the installed roster")
    native_items = by_id(load((engine/"extracted/rows"/PATHS["visions"]).with_suffix(".json"))["rows"])
    slots = {}
    custom_slots = set()
    for name, row in raw["visions"].items():
        slot = row["ID"]
        if name.startswith("FFRV") and name[4:].isdigit() and int(name[4:]) in keys:
            slots[name[4:]] = slot
        elif slot not in native_items or name != native_items[slot][0]:
            custom_slots.add(slot)
    custom_keys = keys - {int(key) for key in slots}
    if len(custom_keys) == len(custom_slots) == 1:
        slots[str(next(iter(custom_keys)))] = next(iter(custom_slots))
    elif custom_keys or custom_slots:
        # With multiple named custom records, defer to the installed revision's ledger/expectation
        # and refuse to guess which record belongs to which catalog key after a pending rebuild.
        ledger = load(engine / "mods/EstherTsukiko/v2/local-ledger.json")
        manifest = load(engine / "build/v2-tables/out" / (receipt["name"] + ".expect.json"))
        require(manifest["packRevision"] == receipt["packRevision"],
                "The staged revision differs from the installed revision; multiple custom keys cannot be identified.")
        expected = manifest["tables"]["/Game/Datatable/" + PATHS["visions"]]
        for key in custom_keys:
            slot = ledger["slots"][str(key)]
            name = indexed["visions"][slot][0]
            require(expected.get(name, {}).get("ID") == slot, f"Custom slot {slot} differs from the installed expectation")
            slots[str(key)] = slot
        require(custom_slots == {slots[str(k)] for k in custom_keys}, "Unexpected installed custom Vision rows")
    require(len(slots) == len(keys) == len(set(slots.values())), "Duplicate or missing installed game slot")
    for key, slot in slots.items():
        require(indexed["units"][slot][1]["SaveId"] == slot, f"Installed unit for catalog key {key} has an unexpected SaveId")

    tables = {k: [] for k in ARRAYS}
    tables.update(statGrowth={}, masterSkillGrants={})
    local_ids = set(slots.values())
    installed_ids = set(indexed["visions"])
    require(installed_ids == set(stock["visions"]) | local_ids,
            "Installed Vision rows differ from both the bundled game catalog and Studio's slot mapping")

    native_dir = engine / "extracted/rows"
    def changes(k):
        # Keep the richer public annotations and historical translations on untouched native rows.
        native = by_id(load((native_dir / PATHS[k]).with_suffix(".json"))["rows"])
        for name, row in raw[k].items():
            native_name, native_row = native.get(row["ID"], (None, {}))
            if row["ID"] not in stock[k] or name != native_name or row != native_row:
                yield name, row, native_row

    def bundles(r):
        items = r["effectBundleList"]
        return {"effects": [s["effectId"] for s in items if s["effectId"] > 0], "effectBundles": items}

    for name, r, native in changes("skills"):
        rename = {"attr":"skillAttrType","effectType":"skillEffectType","dmgType":"DamageType","calcType":"damageCalcType",
                  "target":"TargetType","relation":"defaultTargetRelation","cost":"Cost","mag":"magnification",
                  "breakDmg":"breakDamageValue","hits":"hitCount","ratios":"hitDamageRatioList",
                  "unusableInCannotEscapeBattle":"isUnusableInCannotEscapeBattle"}
        same = ("element","accuracy","hasUnit","mimicableUnitId","isMimicEnabled","availableLocation","isApplyAllMag",
                "criticalHitRate","parameterVariationType","parameterType","statusCondition","defaultTargetState",
                "isReverseDamageToUndead","isReflectPenetration","isAliveOnly","isRemovable")
        _, seq = indexed["assets"].get(r["playSequencerId"], ("", {}))
        fields = ability_fields(name, r, native, stock["skills"].get(r["ID"], {}), text)
        tables["skills"].append({**fields, **bundles(r), **{a:r[b] for a,b in rename.items()},
            **{k:r[k] for k in same}, "icon":r["SkillIcon"]["TagName"], "commandIds":positive(r["belongCommandList"]),
            "seqPath":seq.get("LevelSequence"), "seq":[], "hit":None})
    for name, r, native in changes("passives"):
        fields = ability_fields(name, r, native, stock["passives"].get(r["ID"], {}), text)
        tables["passives"].append({**fields, **bundles(r)})
    for name, r, _ in changes("effects"):
        tables["effects"].append({"id":r["ID"],"row":name,"type":enum(r["EffectType"]),"params":r["ParamList"],
             "status":r["statusCondition"],"prob":r["addProbability"],"activationProbability":r["activationProbability"],
             "duration":r["effectEndActionNum"],"applyTiming":r["applyTiming"],"proceedTiming":r["proceedTiming"],
             "condition":r["activationCondition"]})
    for name, r, _ in changes("equipment"):
        tables["equipment"].append({"id":r["ID"],"name":text(r["Name"], name),"description":text(r["Description"]),
            "type":enum(r["EquipmentType"]),"detailType":enum(r["equipmentDetailType"]),"sexLimit":enum(r["equipmentLimitSex"]),
            "stats":{enum(k):v for k,v in r["params"].items()},"passiveIds":positive(r["passiveList"]),
            "buyPrice":r["buyingPrice"],"sellPrice":r["sellingPrice"]})

    def progression(key, slot):
        stages = []
        for row in sorted((r for r in raw[key].values() if r["ID"] == slot), key=lambda r:r["Level"]):
            grants = []
            for g in row["detailData"]:
                kind = enum(g["parameterType"])
                if kind == "None":
                    continue
                ident, amount = g["params"][:2]
                if kind not in ("BaseParameter","ActiveSkill","MasterSkill","PassiveSkill"):
                    warnings.add(f"Unmodeled mastery grant {kind} on Vision {slot}.")
                grants.append({"type":kind,"id":ident,"value":amount})
            stages.append({"level":row["Level"],"masteryPoint":row["masteryPoint"],"requiredPoints":row["masteryPoint"],"grants":grants})
        return stages

    def grant_ids(stages, kind):
        return positive(g["id"] for stage in stages for g in stage["grants"] if g["type"] == kind)

    for name, r in raw["visions"].items():
        slot = r["ID"]
        _, unit = indexed["units"][slot]
        level_id = unit["LevelParamId"]
        level_name = indexed["levelList"][level_id][1]["DataTable"]
        require(level_name.isidentifier(), f"Unexpected level table name for {slot}")
        growth = list(table("Unit/LevelParameter/Vision/" + level_name).values())
        growth.sort(key=lambda v:v["Level"])
        require([v["Level"] for v in growth] == list(range(1,len(growth)+1)), f"Incomplete level progression for {slot}")
        levels = {"id":level_id,"table":level_name,"experienceMode":"per-level-cost",
                  "rows":[{"level":v["Level"],"requiredExperience":v["RequiredExperience"],
                           "adds":{k:v["Add"+k] for k in GROWTH},"skillIds":[i for i in v["AddSkills"] if i>0]} for v in growth]}
        if base["statGrowth"].get(str(level_id)) != levels:
            tables["statGrowth"][str(level_id)] = levels
        awake, sync = progression("awake", slot), progression("sync", slot)
        require(awake and sync, f"Missing mastery progression for {slot}")
        base_skills = positive(s["ID"] for s in raw["skills"].values()
                               if s["mimicableUnitId"] == slot or r["CommandId"] in s["belongCommandList"] and r["CommandId"] > 0)
        vision = {"id":slot,"name":text(r["Name"],name),"description":text(r["Description"]),"roles":[enum(v) for v in r["roles"]],
                  "attackType":enum(r["attackType"]),"commandId":r["CommandId"],"finishBlow":r["finishBlowSkill"],
                  "awakening":awake,"synchro":sync,"baseSkillIds":base_skills,
                  "skillIds":positive([r["finishBlowSkill"],*base_skills,*grant_ids(awake+sync,"ActiveSkill")]),
                  "innatePassiveIds":positive(unit["passiveSkillList"]),
                  "passiveIds":positive([*unit["passiveSkillList"],*grant_ids(awake+sync,"PassiveSkill")]),
                  "nativeLevel":unit["Level"],"levelParamId":level_id,"levelTable":level_name,"stats":{s:unit[s] for s in STATS},
                  "resistances":{enum(k):enum(v) for k,v in unit["ElementResistanceList"].items()}}
        if slot in local_ids:
            vision["portraitAvailable"] = False
        if stock["visions"].get(slot) != vision:
            tables["visions"].append(vision)

    for name, r in raw["masterSkills"].items():
        slot = r["VisionId"]
        if slot not in installed_ids and r["ID"] in stock["masterSkills"]:
            continue
        sync = progression("sync",slot)
        grants = {"activeIds":grant_ids(sync,"ActiveSkill"),"passiveIds":grant_ids(sync,"PassiveSkill"),
                  "source":"Native synchro mastery grants, excluding permanent BaseParameter gains and Awakening grants",
                  "warnings":[] if sync else ["No installed playable Vision row exists for this Spirit; bundle unavailable."]}
        master = {"id":r["ID"],"visionId":slot,"name":text(r["Name"],name),"desc":text(r["Description"]),
                  "equipCost":r["equipCost"],"isRemovable":r["isRemovable"],"grants":grants}
        if master != stock["masterSkills"].get(r["ID"]):
            tables["masterSkills"].append(master)
            tables["masterSkillGrants"][str(r["ID"])] = grants

    general = next(iter(raw["general"].values()))
    rules = {k: v for k,v in general.items() if k in default_rules["general"] and default_rules["general"][k] != v}
    warnings.add("Installed skill rows include game hit counts and ratios. Cinematic hit-event timings and live battle behavior were not verified.")
    warnings.add("Studio equipment and ability definitions are available for lookup. The battle model supports only effect types and conditions it implements.")
    return {"format":FORMAT,"installedSlots":slots,"installedVisionIds":sorted(installed_ids),"packRevision":receipt["packRevision"],
            "installedTablesSha256":receipt["files"]["ucas"]["sha256"],"baselineTables":baseline_tables,"tables":tables,"skillGeneral":rules,"warnings":sorted(warnings)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=Path(os.environ.get("LOCALAPPDATA","."))/"FFR Vision Studio v2 Beta/engine")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(ROOT):
        parser.error("Choose a private output location outside the Companion repository.")
    base = load(ROOT/"docs/data/catalog.json")
    rules = load(ROOT/"docs/skill-rules.json")
    state = load(args.engine/"game_state.json")
    # Studio staging is on the game volume for normal installs, outside the installed game and save folders.
    staging = Path(state["visionPack"]["staging"])
    if staging.stat().st_dev != Path(state["gameRoot"]).stat().st_dev:
        staging = Path(state["gameRoot"]).resolve().parent
    with tempfile.TemporaryDirectory(prefix="ffr-companion-tables-", dir=staging) as tmp:
        overlay = make_overlay(args.engine,base,rules,Path(tmp))
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=output.parent, delete=False) as stream:
        json.dump(overlay,stream,ensure_ascii=False,separators=(",",":"),allow_nan=False)
        tmp_path = Path(stream.name)
    try:
        tmp_path.replace(output)
    finally:
        tmp_path.unlink(missing_ok=True)
    print(f"Exported {len(overlay['installedVisionIds'])} Visions including {len(overlay['installedSlots'])} Studio slots to {output}")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, OSError, ValueError) as exc:
        sys.exit(f"Installed catalog export failed: {exc}")
