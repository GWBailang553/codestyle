import csv
import gzip
import io
import json
import math
import tempfile
import unittest
import zipfile
from pathlib import Path

import tools.build_data as build_data


CODE_A = b"#include <bits/stdc++.h>\nusing namespace std;\nint main(){\n    int x = 0;\n    return x;\n}\n"
CODE_B = b"#include <cstdio>\nint main() {\n\tint y=1;\n\treturn y;\n}\n"
HUGE = b"/*" + b"x" * 50000 + b"*/int main(){return 0;}\n"


def make_zip(path: Path, members: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, payload in members.items():
            archive.writestr(name, payload)


def make_names(path: Path, rows: list[dict[str, str]]) -> None:
    buffer = io.StringIO()
    fields = ["组别", "准考证号", "姓名", "CCS学校", "总分", "CCF学校", "OIerDb编号", "OIerDb学校", "OIerDb链接", "JS"]
    writer = csv.DictWriter(buffer, fieldnames=fields)
    writer.writeheader()
    for row in rows:
        writer.writerow(row)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("北京.csv", "\ufeff" + buffer.getvalue())


class BuildDataTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.root = Path(self._temp.name)
        self.zip = self.root / "corpus.zip"
        self.names = self.root / "names.zip"
        make_zip(
            self.zip,
            {
                "BJ/BJ-S00001/subway/subway.cpp": CODE_A,
                "BJ/BJ-S00001/hub/hub.cpp": CODE_B,
                "BJ/BJ-S00002/subway/subway.cpp": b"",
                "BJ/BJ-S00003/crystal/crystal.cpp": HUGE,
                "BJ/S/BJ-S00004/migrate/migrate.cpp": CODE_A,
                "XX/BJ-S00001/subway/subway.cpp": CODE_A,
                "BJ/BJ-S00001/subway/notes.txt": b"ignore",
            },
        )
        make_names(
            self.names,
            [
                {
                    "组别": "提高",
                    "准考证号": "BJ-S00001",
                    "姓名": "测试甲",
                    "CCS学校": "",
                    "总分": "300",
                    "CCF学校": "示例中学",
                    "OIerDb编号": "123",
                    "OIerDb学校": "示例中学",
                    "OIerDb链接": "https://example.invalid/oier/123",
                    "JS": "S",
                }
            ],
        )

    def tearDown(self):
        self._temp.cleanup()

    def build(self, limit: int = 20000, workers: int = 1):
        return build_data.build(
            self.zip,
            self.names,
            "CSP-S2026",
            self.root / "out",
            workers,
            limit,
        )

    def test_skips_empty_and_foreign_members(self):
        entries = build_data.scan_archive(self.zip, 20000)
        names = {entry.name for entry in entries}
        self.assertNotIn("BJ/BJ-S00002/subway/subway.cpp", names)
        self.assertNotIn("XX/BJ-S00001/subway/subway.cpp", names)
        self.assertNotIn("BJ/BJ-S00001/subway/notes.txt", names)
        self.assertEqual(len(entries), 4)

    def test_accepts_optional_s_level(self):
        parsed = build_data.parse_archive(self.zip, 20000, 1)
        author = next(item for item in parsed if item.author == "BJ-S00004")
        self.assertEqual(author.province, "BJ")
        self.assertEqual(author.task, "migrate")

    def test_caps_oversized_member(self):
        parsed = build_data.parse_archive(self.zip, 20000, 1)
        huge = next(item for item in parsed if item.author == "BJ-S00003")
        self.assertEqual(huge.size, 20000)
        self.assertEqual(len(huge.features["grams"]), len(build_data.v3.extract(HUGE[:20000])["grams"]))

    def test_writes_manifest_fingerprints_and_sources(self):
        manifest = self.build(workers=2)
        self.assertEqual(manifest["dataset"], "CSP-S2026")
        self.assertEqual(manifest["label"], "CSP-S2026")
        self.assertEqual(manifest["authors"], 3)
        self.assertEqual(manifest["sources"], 4)
        self.assertEqual(manifest["roster"]["matched"], 1)
        self.assertEqual(manifest["roster"]["unmatched"], 2)
        self.assertEqual(manifest["provinces"][0]["name"], "北京")
        self.assertEqual(manifest["provinces"][0]["authorCount"], 3)

        dataset = self.root / "out/CSP-S2026"
        self.assertTrue((dataset / "manifest.json").exists())
        self.assertTrue((dataset / "BJ.fp.json.gz").exists())
        self.assertTrue((dataset / "NATIONAL.fp.json.gz").exists())
        self.assertTrue((dataset / "src/BJ/BJ-S00001.json.gz").exists())
        self.assertTrue((dataset / "src/BJ/BJ-S00003.json.gz").exists())
        self.assertFalse((dataset / "src/BJ/BJ-S00002.json.gz").exists())

        with gzip.open(dataset / "BJ.fp.json.gz", "rt", encoding="utf-8") as handle:
            payload = json.load(handle)
        self.assertEqual(payload["sourceCapBytes"], 20000)
        self.assertEqual(set(payload["authors"]), {"BJ-S00001", "BJ-S00003", "BJ-S00004"})
        self.assertEqual(payload["meta"]["BJ-S00001"]["name"], "测试甲")
        self.assertIsNone(payload["meta"]["BJ-S00003"]["name"])
        self.assertEqual(payload["meta"]["BJ-S00001"]["tasks"], ["hub", "subway"])
        self.assertEqual(payload["meta"]["BJ-S00001"]["province"], "BJ")

        with gzip.open(dataset / "NATIONAL.fp.json.gz", "rt", encoding="utf-8") as handle:
            records = [json.loads(line) for line in handle if line.strip()]
        national_header = records[0]
        national_authors = {
            record["author"]: record["value"]
            for record in records[1:]
            if record["kind"] == "author"
        }
        national_meta = {
            record["author"]: record["meta"]
            for record in records[1:]
            if record["kind"] == "author"
        }
        self.assertEqual(national_header["province"], "NATIONAL")
        self.assertEqual(national_header["sourceCapBytes"], 20000)
        self.assertEqual(national_header["format"], "national-records-v2")
        self.assertEqual(national_header["authorCount"], len(national_authors))
        for channel in ("g", "l", "n"):
            frequencies = {}
            for fingerprint in national_authors.values():
                for key in fingerprint[channel]:
                    frequencies[key] = frequencies.get(key, 0) + 1
            self.assertEqual(national_header["idf"][channel], {
                key: 1 + math.log((len(national_authors) + 1) / (count + 1))
                for key, count in frequencies.items()
            })
        self.assertEqual(set(national_authors), {"BJ-S00001", "BJ-S00003", "BJ-S00004"})
        self.assertEqual(national_meta["BJ-S00003"]["province"], "BJ")
        self.assertFalse((dataset / "src/NATIONAL").exists())

        with gzip.open(dataset / "src/BJ/BJ-S00001.json.gz", "rt", encoding="utf-8") as handle:
            sources = json.load(handle)
        self.assertEqual([item["task"] for item in sources["files"]], ["hub", "subway"])

    def test_national_idf_uses_all_provinces_and_counts_authors(self):
        directory = self.root / "national"
        for province, authors in {
            "BJ": {
                "BJ-S00001": {"g": {"common": 100, "bj": 3}, "l": {}, "n": {}, "p": {}, "size": 1},
                "BJ-S00002": {"g": {"common": 1}, "l": {}, "n": {}, "p": {}, "size": 1},
            },
            "SH": {
                "SH-S00001": {"g": {"common": 5, "sh": 9}, "l": {}, "n": {}, "p": {}, "size": 1},
            },
        }.items():
            build_data.write_gzip_json(directory / f"{province}.fp.json.gz", {
                "authors": authors, "meta": {author: {"id": author} for author in authors},
            })
        path = directory / "NATIONAL.fp.json.gz"
        build_data.write_national_bundle(path, "test", ["BJ", "SH"], 20000)
        with gzip.open(path, "rt", encoding="utf-8") as handle:
            records = [json.loads(line) for line in handle]
        self.assertEqual(records[0]["authorCount"], 3)
        self.assertEqual(records[0]["idf"], {
            "g": {"common": 1.0, "bj": 1 + math.log(2), "sh": 1 + math.log(2)},
            "l": {}, "n": {},
        })
        self.assertEqual([record["meta"]["province"] for record in records[1:]], ["BJ", "BJ", "SH"])

    def test_parallel_and_serial_extraction_match(self):
        serial = build_data.parse_archive(self.zip, 20000, 1)
        parallel = build_data.parse_archive(self.zip, 20000, 2)
        self.assertEqual(
            [(item.name, item.features) for item in serial],
            [(item.name, item.features) for item in parallel],
        )

    def test_registry_accumulates_datasets(self):
        self.build()
        build_data.build(self.zip, self.names, "CSP-S2027", self.root / "out", 1, 20000)
        registry = json.loads((self.root / "out/datasets.json").read_text())
        self.assertEqual([item["id"] for item in registry], ["CSP-S2026", "CSP-S2027"])

    def test_manifest_national_summary_matches_provinces(self):
        manifest = self.build()
        self.assertEqual(manifest["national"]["code"], "NATIONAL")
        self.assertEqual(manifest["national"]["name"], "全国")
        self.assertEqual(
            manifest["national"]["authorCount"],
            sum(item["authorCount"] for item in manifest["provinces"]),
        )
        self.assertEqual(
            manifest["national"]["sources"],
            sum(item["sources"] for item in manifest["provinces"]),
        )


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.raw = Path(self._temp.name) / "raw"
        self.raw.mkdir(parents=True)
        self._make_contest("CSP-S2026")
        self._make_contest("CSP-J2027")

    def tearDown(self):
        self._temp.cleanup()

    def _make_contest(self, name: str) -> None:
        directory = self.raw / name
        directory.mkdir()
        make_zip(directory / "codes.zip", {"BJ/BJ-S00001/subway/subway.cpp": CODE_A})
        make_names(
            directory / "names.zip",
            [
                {
                    "组别": "提高",
                    "准考证号": "BJ-S00001",
                    "姓名": "测试甲",
                    "CCS学校": "",
                    "总分": "300",
                    "CCF学校": "示例中学",
                    "OIerDb编号": "123",
                    "OIerDb学校": "示例中学",
                    "OIerDb链接": "https://example.invalid/oier/123",
                    "JS": "S",
                }
            ],
        )

    def test_directory_name_is_the_dataset_id_and_label(self):
        contests = build_data.discover_contests(self.raw)
        self.assertEqual([contest.id for contest in contests], ["CSP-J2027", "CSP-S2026"])
        self.assertEqual([contest.label for contest in contests], ["CSP-J2027", "CSP-S2026"])
        self.assertEqual(contests[1].codes, self.raw / "CSP-S2026/codes.zip")
        self.assertEqual(contests[1].names, self.raw / "CSP-S2026/names.zip")

    def test_single_contest_filter(self):
        contests = build_data.discover_contests(self.raw, "CSP-S2026")
        self.assertEqual(len(contests), 1)
        self.assertEqual(contests[0].id, "CSP-S2026")

    def test_missing_zip_is_an_error(self):
        (self.raw / "CSP-S2026/names.zip").unlink()
        with self.assertRaises(SystemExit) as caught:
            build_data.discover_contests(self.raw)
        self.assertIn("missing", str(caught.exception))
        self.assertIn("names.zip", str(caught.exception))

    def test_empty_raw_dir_is_an_error(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(SystemExit) as caught:
                build_data.discover_contests(Path(directory))
        self.assertIn("no contests found", str(caught.exception))

    def test_non_ascii_directory_name_is_rejected(self):
        contest = self.raw / "比赛一"
        contest.mkdir()
        (contest / "codes.zip").write_bytes((self.raw / "CSP-S2026/codes.zip").read_bytes())
        (contest / "names.zip").write_bytes((self.raw / "CSP-S2026/names.zip").read_bytes())
        with self.assertRaises(SystemExit) as caught:
            build_data.discover_contests(self.raw)
        self.assertIn("ASCII", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
