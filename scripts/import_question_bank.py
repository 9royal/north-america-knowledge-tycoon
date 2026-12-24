#!/usr/bin/env python3
"""Import the approved XLSX into both game question banks (standard library only).

The workbook owns educational text and answer keys. Existing image records,
question IDs, tile associations and runtime fields remain in the game data.
No phonetic readings are generated: the approved per-character annotation is
converted to the token arrays consumed by the existing renderer.
"""

import argparse
import copy
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path
from zipfile import ZipFile
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[1]
NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
SHEETS = {"低年級81題": "L", "中高年級81題": "M", "國中81題": "H"}
EXPECTED_OPTIONS = {"L": 2, "M": 3, "H": 4}
TEXT_FIELDS = {
    "tile_name": "棋格名稱", "zone": "展區", "grade_band": "適用年級",
    "passage": "閱讀資訊", "question": "題目", "explanation": "解析",
    "source": "來源", "image_brief": "圖像素材提示",
}
ANNOTATED_FIELDS = {
    "tile_name": "棋格名稱", "passage": "閱讀資訊", "question": "題目",
    "explanation": "解析", "correct_answer": "正確答案",
}
ANNOTATION = re.compile(r"([\s\S])(?:\(([\u3100-\u312f˙ˊˇˋ ]+)\))?")
ID_PATTERN = re.compile(r"^NA-(\d{2})-([LMH])[123]$")
PRESERVED_FIELDS = (
    "id", "tile_id", "level", "asset_status", "image_assets", "photo_status",
    "missing_image_ids", "image_display", "image_note",
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def decode_cell(cell, shared_strings, context):
    require(cell.find("m:f", NS) is None, f"{context}: question cells must contain literal values, not formulas")
    kind = cell.get("t")
    value = cell.find("m:v", NS)
    raw = value.text or "" if value is not None else ""
    require(kind != "e", f"{context}: Excel error {raw}")
    if kind == "s":
        return shared_strings[int(raw)]
    if kind == "inlineStr":
        return "".join(node.text or "" for node in cell.findall("m:is//m:t", NS))
    return raw


def read_question_rows(workbook_path):
    rows = []
    with ZipFile(workbook_path) as archive:
        shared = []
        if "xl/sharedStrings.xml" in archive.namelist():
            shared = [
                "".join(node.text or "" for node in item.findall(".//m:t", NS))
                for item in ET.fromstring(archive.read("xl/sharedStrings.xml")).findall("m:si", NS)
            ]
        relationships = {
            node.get("Id"): node.get("Target")
            for node in ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        }
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        sheets = {node.get("name"): node for node in workbook.findall("m:sheets/m:sheet", NS)}
        require(set(SHEETS) <= set(sheets), "The workbook is missing one or more of the three graded question sheets")
        for sheet_name, level in SHEETS.items():
            relation_id = sheets[sheet_name].get("{" + NS["r"] + "}id")
            target = relationships[relation_id]
            part = target.lstrip("/") if target.startswith("/") else "xl/" + target
            sheet = ET.fromstring(archive.read(part))
            header = None
            for row in sheet.findall("m:sheetData/m:row", NS):
                cells = {
                    re.sub(r"\d", "", cell.get("r")): decode_cell(cell, shared, f"{sheet_name}!{cell.get('r')}")
                    for cell in row.findall("m:c", NS)
                }
                if row.get("r") == "1":
                    header = cells
                    require("題號" in header.values(), f"{sheet_name}: missing 題號 header")
                    continue
                if not cells.get("A", "").strip():
                    continue
                require(header is not None, f"{sheet_name}: missing header row")
                record = {name: cells.get(column, "") for column, name in header.items() if name}
                match = ID_PATTERN.fullmatch(record["題號"])
                require(match is not None and match.group(2) == level, f"{sheet_name}: invalid question ID {record['題號']!r}")
                rows.append(record)
    ids = [row["題號"] for row in rows]
    require(len(ids) == len(set(ids)) == 243, "Expected exactly 243 unique question IDs")
    require(Counter(ID_PATTERN.fullmatch(qid).group(2) for qid in ids) == {"L": 81, "M": 81, "H": 81}, "Expected 81 questions in each grade band")
    return rows


def split_bank(source):
    matches = list(re.finditer(r"(?m)^const BANK\s*=\s*", source))
    require(len(matches) == 1, "Expected one top-level const BANK JSON declaration")
    start = matches[0].end()
    bank, end = json.JSONDecoder().raw_decode(source, start)
    require(isinstance(bank, list), "BANK must be a JSON array")
    require(source[end:].lstrip().startswith(";"), "BANK JSON must end with a semicolon")
    return source[:start], bank, source[end:]


def annotation_tokens(annotated, plain, context):
    require(isinstance(annotated, str) and annotated, f"{context}: missing approved 注音")
    tokens = [{"text": match.group(1), "zhuyin": match.group(2) or ""} for match in ANNOTATION.finditer(annotated)]
    require("".join(token["text"] for token in tokens) == plain, f"{context}: 注音 text differs from the displayed Chinese")
    return tokens


def merge_questions(existing, approved_rows):
    approved = {row["題號"]: row for row in approved_rows}
    old_ids = [question["id"] for question in existing]
    require(len(old_ids) == len(set(old_ids)) == 243, "Existing BANK must have 243 unique IDs")
    require(set(old_ids) == set(approved), "Workbook IDs differ from existing BANK; import stopped")
    result = []
    changes = Counter()
    changed_ids = []
    for previous in existing:
        qid = previous["id"]
        row = approved[qid]
        question = copy.deepcopy(previous)
        match = ID_PATTERN.fullmatch(qid)
        require(match is not None, f"{qid}: invalid question ID")
        require(match.group(1) == str(row["棋格編號"]).zfill(2) == previous["tile_id"], f"{qid}: tile association changed")
        require(match.group(2) == previous["level"], f"{qid}: grade level changed")
        for game_key, excel_key in TEXT_FIELDS.items():
            require(excel_key in row, f"{qid}: missing {excel_key}")
            question[game_key] = row[excel_key]
        count = EXPECTED_OPTIONS[question["level"]]
        options = [row.get(letter, "") for letter in "ABCD"]
        require(all(options[:count]) and not any(options[count:]), f"{qid}: expected {count} consecutive nonempty options")
        question["options"] = options[:count]
        answer_letter = row["答案代號"]
        require(answer_letter in "ABCD"[:count] and len(answer_letter) == 1, f"{qid}: missing or invalid answer letter")
        question["correct_index"] = "ABCD".index(answer_letter)
        question["correct_option"] = answer_letter
        question["correct_answer"] = row["正確答案"]
        require(question["correct_answer"] == question["options"][question["correct_index"]], f"{qid}: answer text does not match its option")
        require(question["passage"].strip() and question["question"].strip() and question["explanation"].strip(), f"{qid}: empty passage, question or explanation")
        require("待確認" not in question["correct_answer"] + question["explanation"], f"{qid}: unresolved review text")
        question["points"] = int(row["點數"])
        require(question["points"] == previous["points"], f"{qid}: scoring changed outside this content import")
        if question["level"] == "L":
            question["zhuyin"] = {
                field: annotation_tokens(row[excel_field + "注音"], question[field], f"{qid} {excel_field}")
                for field, excel_field in ANNOTATED_FIELDS.items()
            }
            question["zhuyin"]["options"] = [
                annotation_tokens(row[letter + "注音"], text, f"{qid} {letter}")
                for letter, text in zip("AB", question["options"])
            ]
        require(set(question) == set(previous), f"{qid}: existing game schema changed")
        for field in PRESERVED_FIELDS:
            require(question.get(field) == previous.get(field), f"{qid}: preserved field {field} changed")
        modified_fields = [field for field in question if question[field] != previous[field]]
        if modified_fields:
            changed_ids.append(qid)
            changes.update(modified_fields)
        result.append(question)
    return result, changed_ids, dict(changes)


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xlsx", type=Path, help="Approved 243-question XLSX")
    parser.add_argument("--data", type=Path, default=ROOT / "public/game/data.js")
    parser.add_argument("--server", type=Path, default=ROOT / "server/question-bank.json")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--write", action="store_true", help="Write both client and server banks after all checks pass")
    modes.add_argument("--check", action="store_true", help="Check without writing (the default)")
    parser.add_argument("--report", type=Path, help="Optional JSON report path")
    args = parser.parse_args()
    source = args.data.read_bytes().decode("utf-8")
    prefix, existing, suffix = split_bank(source)
    approved = read_question_rows(args.xlsx)
    bank, changed_ids, changed_fields = merge_questions(existing, approved)
    server = json.loads(args.server.read_text(encoding="utf-8"))
    client_equal = bank == existing
    server_equal = server == bank
    encoded = compact_json(bank)
    result_source = prefix + encoded + suffix
    # Only the BANK JSON span can change; ASSETS, PHOTO and all other JS bytes stay put.
    after_prefix, after_bank, after_suffix = split_bank(result_source)
    require(prefix == after_prefix and suffix == after_suffix and bank == after_bank, "Unexpected change outside BANK")
    if args.write:
        args.data.write_bytes(result_source.encode("utf-8"))
        args.server.write_bytes((encoded + "\n").encode("utf-8"))
        _, saved_bank, _ = split_bank(args.data.read_bytes().decode("utf-8"))
        require(saved_bank == json.loads(args.server.read_text(encoding="utf-8")) == bank, "Saved client/server question banks differ")
    report = {
        "source_workbook": args.xlsx.name,
        "source_sha256": hashlib.sha256(args.xlsx.read_bytes()).hexdigest(),
        "question_count": len(bank), "levels": dict(Counter(question["level"] for question in bank)),
        "client_questions_changed": len(changed_ids), "client_changed_fields": changed_fields,
        "client_matches_workbook": True if args.write else client_equal,
        "server_matches_workbook": True if args.write else server_equal,
        "content_sha256": hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
        "outside_bank_sha256": hashlib.sha256((prefix + suffix).encode("utf-8")).hexdigest(),
        "preserved_image_links": len(bank), "low_grade_annotation_groups": 81 * 7,
        "mode": "write" if args.write else "check",
    }
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if args.write or (client_equal and server_equal) else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, ET.ParseError) as exc:
        print(f"Question-bank import stopped: {exc}", file=sys.stderr)
        sys.exit(2)
