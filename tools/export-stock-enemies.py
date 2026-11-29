"""Refresh the Companion's hostile units from Vision Studio's extracted stock game tables."""

import argparse
import json
import os
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[1]
STATS = ("MaxHitPoint", "MaxMagicPoint", "Attack", "Defence", "Intelligence", "Mind", "Divine", "Agility", "MaxBreakPoint")
HOSTILE = {"Enemy", "Boss"}


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def enum(value):
    return value.rsplit("::", 1)[-1]


def localized(strings, reference):
    table = reference["table"].rsplit(".", 1)[-1]
    return strings[table][reference["key"]]


def project(unit, row_name, ai, strings, known_skills):
    pools = [
        [[entry["SkillId"], entry["Probability"]] for entry in ai[key]]
        for key in ("skillRandData1", "skillRandData2")
    ]
    skills = {skill_id for pool in pools for skill_id, _ in pool}
    skills.update((ai["fightSkillId"], ai["chaseSkillId"], ai["silenceFightId"]))
    skills.update(ai["highRiskSkillIdList"])
    skills.update(ai["counterSkillIdList"])
    skills = {skill_id for skill_id in skills if skill_id > 0}
    traits = [localized(strings, ref) for ref in unit["Traits"]]
    return {
        "id": unit["ID"], "name": localized(strings, unit["Name"]), "row": row_name,
        "level": unit["Level"], "isBoss": unit["IsBoss"],
        "stats": {key: unit[key] for key in STATS},
        "resistances": {enum(key): enum(value) for key, value in unit["ElementResistanceList"].items()},
        "statusResistances": {enum(key): value for key, value in unit["StatusConditionResistanceList"].items()},
        "skillIds": sorted(skills), "passiveIds": [value for value in unit["passiveSkillList"] if value > 0],
        "missingSkillIds": sorted(skills - known_skills),
        "category": unit["Category"], "aiId": ai["aiId"], "race": unit["Race"],
        "traits": unit["Traits"], "levelParamId": unit["LevelParamId"],
        "traitDescriptions": [text for text in traits if text.strip() and not re.search(r"<[^>]+>|\{[^}]+\}", text)],
        "ai": {"id": ai["aiId"], "fightSkillId": ai["fightSkillId"], "pools": pools},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    local = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
    parser.add_argument("--extracted", type=Path, default=local / "FFR Vision Studio v2 Beta/engine/extracted",
                        help="Directory containing locres_en.json and rows/Unit")
    parser.add_argument("--docs", type=Path, default=ROOT / "docs", help="Companion docs directory")
    parser.add_argument("--check", action="store_true", help="Check generated enemies and available portraits without writing")
    args = parser.parse_args()
    catalog_path = args.docs / "data/catalog.json"
    faces_path = args.docs / "data/faces.json"
    catalog = load(catalog_path)
    existing = {enemy["id"]: enemy for enemy in catalog["enemies"]}
    known_skills = {skill["id"] for skill in catalog["skills"]}
    units = load(args.extracted / "rows/Unit/DT_UnitParameter.json")["rows"]
    ai_rows = load(args.extracted / "rows/Unit/AI/DT_BtlUnitAIParameter.json")["rows"]
    ai_by_id = {row["ID"]: row for row in ai_rows.values()}
    strings = load(args.extracted / "locres_en.json")
    enemies, faces = [], {}
    for row_name, unit in sorted(units.items(), key=lambda entry: entry[1]["ID"]):
        if unit["Category"] not in HOSTILE:
            continue
        unit_id = unit["ID"]
        generated = project(unit, row_name, ai_by_id[unit_id], strings, known_skills)
        enemies.append({**existing.get(unit_id, {}), **generated})
        portrait = f"mons{unit['FaceIconId']:04d}"
        if (args.docs / "img" / (portrait + ".webp")).is_file():
            faces[str(unit_id)] = portrait
    if len({row["id"] for row in enemies}) != len(enemies):
        raise ValueError("Duplicate native hostile unit ID")
    catalog["enemies"] = enemies
    for path, expected in ((catalog_path, catalog), (faces_path, faces)):
        data = encoded(expected)
        if path.read_bytes() != data:
            if args.check:
                parser.exit(1, f"{path.name} differs from the native projection.\n")
            path.write_bytes(data)
    print(f"{len(enemies)} hostile unit rows, {sum(enemy['isBoss'] for enemy in enemies)} flagged bosses, {len(faces)} bundled portraits")


if __name__ == "__main__":
    main()
