#!/usr/bin/env python3
"""Build static browser data for the code-style matcher website.

Input layout (strict): {province}/{author-id}/{task}/{anything}.cpp
An optional level after the province name is tolerated so that the older
``{province}/S/{author-id}/...`` export also builds.

The extractor is imported from ``style_match_v3`` so that the fingerprints
shipped to the browser are byte-for-byte what the Python reference produces.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import json
import math
import re
import sqlite3
import sys
import zipfile
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import style_match_v3 as v3  # noqa: E402

AUTHOR_RE = re.compile(r"^([A-Z]{2})-S\d+$")
PROVINCE_RE = re.compile(r"^[A-Z]{2}$")
DEFAULT_MAX_SOURCE_BYTES = 20000
DEFAULT_WORKERS = 1
CODES_NAME = "codes.zip"
NAMES_NAME = "names.zip"
NATIONAL_CODE = "NATIONAL"
NATIONAL_NAME = "全国"


@dataclass(frozen=True)
class SourceEntry:
    name: str
    province: str
    author: str
    task: str
    source_name: str
    size: int
    crc: int


@dataclass(frozen=True)
class ParsedFile:
    name: str
    province: str
    author: str
    task: str
    source: str
    size: int
    code: str
    features: dict


@dataclass(frozen=True)
class Contest:
    id: str
    label: str
    codes: Path
    names: Path


def discover_contests(raw_dir: Path, only: str | None = None) -> list[Contest]:
    """Find ``data/raw/<contest>/{codes,names}.zip`` directories.

    The directory name is both the dataset id and the display label, so adding
    a contest is just dropping a folder with the two zips into ``raw_dir``.
    """
    if not raw_dir.is_dir():
        raise SystemExit(f"contest input directory not found: {raw_dir}")
    contests: list[Contest] = []
    problems: list[str] = []
    for directory in sorted(raw_dir.iterdir(), key=lambda item: item.name):
        if not directory.is_dir():
            continue
        if only is not None and directory.name != only:
            continue
        codes = directory / CODES_NAME
        names = directory / NAMES_NAME
        missing = [str(path) for path in (codes, names) if not path.is_file()]
        if missing:
            problems.append(f"{directory}: missing {', '.join(missing)}")
            continue
        if not re.fullmatch(r"[A-Za-z0-9._-]+", directory.name):
            problems.append(f"{directory}: name must be ASCII letters, digits, '.', '_' or '-'")
            continue
        contests.append(Contest(directory.name, directory.name, codes, names))
    if problems:
        raise SystemExit("invalid contest directories:\n  " + "\n  ".join(problems))
    if not contests:
        target = only or "<contest>"
        raise SystemExit(
            f"no contests found under {raw_dir}; expected {raw_dir}/{target}/{CODES_NAME} "
            f"and {raw_dir}/{target}/{NAMES_NAME}"
        )
    return contests


def _zip_member_parts(name: str) -> list[str] | None:
    parts = [part for part in name.split("/") if part]
    if not parts or not parts[-1].lower().endswith(".cpp"):
        return None
    if len(parts) == 5 and parts[1] == "S":
        del parts[1]
    if len(parts) != 4:
        return None
    province, author, task, source_name = parts
    if not PROVINCE_RE.fullmatch(province):
        return None
    match = AUTHOR_RE.fullmatch(author)
    if not match or match.group(1) != province:
        return None
    return parts


def _read_member_prefix(archive: zipfile.ZipFile, info: zipfile.ZipInfo, limit: int) -> bytes:
    with archive.open(info) as handle:
        return handle.read(limit)


def _extract_one(info: zipfile.ZipInfo, data: bytes) -> ParsedFile:
    name = info.filename
    parts = _zip_member_parts(name)
    if parts is None:
        raise ValueError(f"unexpected archive member: {name}")
    province, author, task, source_name = parts
    features = v3.extract(data)
    return ParsedFile(
        name=name,
        province=province,
        author=author,
        task=task,
        source=source_name,
        size=len(data),
        code=data.decode("utf-8", errors="replace"),
        features=features,
    )


def scan_archive(zip_path: Path, limit: int) -> list[SourceEntry]:
    entries: list[SourceEntry] = []
    with zipfile.ZipFile(zip_path) as archive:
        for info in archive.infolist():
            if info.is_dir():
                continue
            parts = _zip_member_parts(info.filename)
            if parts is None:
                continue
            size = min(info.file_size, limit)
            if size <= 0:
                continue
            province, author, task, source_name = parts
            entries.append(
                SourceEntry(info.filename, province, author, task, source_name, size, info.CRC)
            )
    entries.sort(key=lambda entry: entry.name)
    return entries


def parse_archive(zip_path: Path, limit: int, workers: int) -> list[ParsedFile]:
    entries = scan_archive(zip_path, limit)
    payloads: list[tuple[zipfile.ZipInfo, bytes]] = []
    with zipfile.ZipFile(zip_path) as archive:
        for entry in entries:
            info = archive.getinfo(entry.name)
            payloads.append((info, _read_member_prefix(archive, info, limit)))

    if workers <= 1:
        return [_extract_one(info, data) for info, data in payloads]

    # Bytes are read once in the parent; workers only run the (CPU-bound)
    # extractor, avoiding a full central-directory parse per file.
    work = _ParallelExtractor()
    with ProcessPoolExecutor(max_workers=workers) as pool:
        jobs = [(entry, info, data, None) for entry, (info, data) in zip(entries, payloads)]
        return list(pool.map(work, jobs))


class _ParallelExtractor:
    """Picklable extractor wrapper used by ``ProcessPoolExecutor``."""

    def __call__(
        self, payload: tuple[SourceEntry, zipfile.ZipInfo, bytes, dict | None]
    ) -> ParsedFile:
        entry, info, data, cached = payload
        if cached is not None:
            parts = _zip_member_parts(info.filename)
            assert parts is not None
            province, author, task, source_name = parts
            return ParsedFile(
                name=info.filename,
                province=province,
                author=author,
                task=task,
                source=source_name,
                size=len(data),
                code=data.decode("utf-8", errors="replace"),
                features=cached,
            )
        return _extract_one(info, data)


def aggregate_files(files: list[ParsedFile]) -> dict:
    channels = {key: Counter() for key in ("grams", "lexical", "names")}
    profiles: defaultdict[str, Counter] = defaultdict(Counter)
    for item in files:
        for key, counter in channels.items():
            counter.update(item.features[key])
        for key, counter in item.features["profiles"].items():
            profiles[key].update(counter)
    return {
        "g": dict(channels["grams"]),
        "l": dict(channels["lexical"]),
        "n": dict(channels["names"]),
        "p": {key: dict(counter) for key, counter in sorted(profiles.items())},
        "size": sum(item.features["size"] for item in files),
    }


def build_authors(files: list[ParsedFile]) -> dict[str, dict]:
    grouped: defaultdict[str, list[ParsedFile]] = defaultdict(list)
    for item in files:
        grouped[item.author].append(item)
    authors = {}
    for author, items in sorted(grouped.items()):
        items.sort(key=lambda item: item.name)
        payload = aggregate_files(items)
        payload["files"] = [
            {"task": item.task, "source": item.source, "path": item.name, "size": item.size}
            for item in items
        ]
        authors[author] = payload
    return authors


def read_roster(names_zip: Path) -> tuple[dict[str, dict], dict[str, str], list[str]]:
    roster: dict[str, dict] = {}
    province_names: dict[str, str] = {}
    csv_names = []
    with zipfile.ZipFile(names_zip) as archive:
        for info in sorted(archive.infolist(), key=lambda item: item.filename):
            if info.is_dir() or not info.filename.lower().endswith(".csv"):
                continue
            csv_names.append(info.filename)
            stem = Path(info.filename).stem
            with archive.open(info) as handle:
                text = handle.read().decode("utf-8-sig")
            reader = csv.DictReader(text.splitlines())
            for row in reader:
                exam_id = (row.get("准考证号") or "").strip()
                if not exam_id:
                    continue
                roster[exam_id] = {
                    "name": (row.get("姓名") or "").strip() or None,
                    "school": (row.get("CCF学校") or "").strip() or None,
                    "schoolDb": (row.get("OIerDb学校") or "").strip() or None,
                    "oierdbId": (row.get("OIerDb编号") or "").strip() or None,
                    "oierdbLink": (row.get("OIerDb链接") or "").strip() or None,
                    "score": _parse_score(row.get("总分")),
                    "group": (row.get("组别") or "").strip() or None,
                    "roster": stem,
                }
                if "-" in exam_id:
                    province_names[exam_id.split("-", 1)[0]] = stem
    return roster, province_names, csv_names


def _parse_score(value: str | None) -> int | None:
    if value is None:
        return None
    value = value.strip()
    return int(value) if value.isdigit() else None


def write_gzip_json(path: Path, payload: object) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    with path.open("wb") as sink:
        # ``mtime=0`` keeps repeated builds byte-identical.
        with gzip.GzipFile(filename="", mode="wb", fileobj=sink, compresslevel=9, mtime=0) as handle:
            handle.write(raw)
    return path.stat().st_size


def write_national_bundle(
    path: Path,
    dataset_id: str,
    provinces: list[str],
    limit: int,
) -> int:
    """Write a compact national bundle without retaining all authors at once.

    The header contains nationwide IDF; each subsequent line is one author
    with metadata, so browsers can score and discard records incrementally.
    """
    # Count document frequencies by author across the entire country. Retain
    # only one province at a time, never a second nationwide fingerprint copy.
    frequencies = {channel: Counter() for channel in ("g", "l", "n")}
    author_count = 0
    for province in provinces:
        with gzip.open(path.parent / f"{province}.fp.json.gz", "rt", encoding="utf-8") as source:
            payload = json.load(source)
        author_count += len(payload["authors"])
        for fingerprint in payload["authors"].values():
            for channel in frequencies:
                frequencies[channel].update(fingerprint[channel].keys())
        del payload
    idf = {
        channel: {key: 1 + math.log((author_count + 1) / (count + 1))
                  for key, count in counts.items()}
        for channel, counts in frequencies.items()
    }
    del frequencies
    path.parent.mkdir(parents=True, exist_ok=True)
    dataset_dir = path.parent
    with path.open("wb") as sink:
        with gzip.GzipFile(
            filename="",
            mode="wb",
            fileobj=sink,
            compresslevel=9,
            mtime=0,
        ) as handle:
            header = {
                "dataset": dataset_id,
                "province": NATIONAL_CODE,
                "version": v3.VERSION,
                "sourceCapBytes": limit,
                "format": "national-records-v2",
                "authorCount": author_count,
                "idf": idf,
            }
            handle.write((json.dumps(header, ensure_ascii=False, separators=(",", ":")) + "\n").encode())
            for province in provinces:
                with gzip.open(
                    dataset_dir / f"{province}.fp.json.gz",
                    "rt",
                    encoding="utf-8",
                ) as source:
                    payload = json.load(source)
                for author, fingerprint in payload["authors"].items():
                    record = {"kind": "author", "author": author, "value": fingerprint,
                              "meta": {**payload["meta"][author], "province": province}}
                    handle.write(
                        (json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
                    )
    return path.stat().st_size


def build(
    zip_path: Path,
    names_path: Path,
    dataset_id: str,
    out_dir: Path,
    workers: int,
    limit: int,
    cache_dir: Path | None = None,
) -> dict:
    label = dataset_id
    print(f"scanning {zip_path}")
    entries = scan_archive(zip_path, limit)
    if not entries:
        raise SystemExit(f"no usable .cpp members found in {zip_path}")
    by_province: defaultdict[str, list[SourceEntry]] = defaultdict(list)
    for entry in entries:
        by_province[entry.province].append(entry)
    provinces = sorted(by_province)
    print(f"{len(entries)} sources across {len(provinces)} provinces; workers={workers}")

    roster, province_names, csv_names = read_roster(names_path)

    dataset_dir = out_dir / dataset_id
    source_dir = dataset_dir / "src"
    if dataset_dir.exists():
        for old in dataset_dir.rglob("*"):
            if old.is_file():
                old.unlink()
    dataset_dir.mkdir(parents=True, exist_ok=True)

    province_index = []
    total_bytes = 0
    matched = 0
    author_total = 0
    pool = ProcessPoolExecutor(max_workers=workers) if workers > 1 else None
    extractor = _ParallelExtractor()
    cache = FeatureCache(cache_dir) if cache_dir else None
    try:
        for province in provinces:
            province_authors, province_matched, province_bytes = _build_province(
                zip_path,
                province,
                by_province[province],
                dataset_id,
                dataset_dir,
                source_dir,
                roster,
                limit,
                pool,
                extractor,
                cache,
            )
            if not province_authors:
                raise SystemExit(f"province {province} has no authors")
            matched += province_matched
            total_bytes += province_bytes
            author_total += len(province_authors)
            province_index.append(
                {
                    "code": province,
                    "name": province_names.get(province, province),
                    "authorCount": len(province_authors),
                    "sources": len(by_province[province]),
                }
            )
            print(
                f"  {province} {province_names.get(province, '')}: "
                f"{len(province_authors)} authors, {len(by_province[province])} sources"
            )
    finally:
        if pool is not None:
            pool.shutdown()
        if cache is not None:
            cache.close()

    national_bytes = write_national_bundle(
        dataset_dir / f"{NATIONAL_CODE}.fp.json.gz",
        dataset_id,
        provinces,
        limit,
    )
    total_bytes += national_bytes

    manifest = {
        "dataset": dataset_id,
        "label": label,
        "version": v3.VERSION,
        "extractor": "style_match_v3",
        "sourceCapBytes": limit,
        "authors": author_total,
        "sources": len(entries),
        "matchedAuthors": matched,
        "provinces": province_index,
        "national": {
            "code": NATIONAL_CODE,
            "name": NATIONAL_NAME,
            "authorCount": author_total,
            "sources": len(entries),
        },
        "roster": {
            "matched": matched,
            "unmatched": author_total - matched,
            "files": csv_names,
        },
    }
    (dataset_dir / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))

    datasets_path = out_dir / "datasets.json"
    existing = []
    if datasets_path.exists():
        try:
            existing = json.loads(datasets_path.read_text())
        except json.JSONDecodeError:
            existing = []
    entry = {
        "id": dataset_id,
        "label": label,
        "extractor": "style_match_v3",
        "provinces": province_index,
    }
    existing = [item for item in existing if item.get("id") != dataset_id] + [entry]
    existing.sort(key=lambda item: item["id"])
    datasets_path.write_text(json.dumps(existing, ensure_ascii=False, indent=2))

    print(
        f"authors={manifest['authors']} sources={manifest['sources']} "
        f"matched={matched} unmatched={manifest['roster']['unmatched']} "
        f"bytes={total_bytes} national={national_bytes}"
    )
    return manifest


CHUNK_SIZE = 512


class FeatureCache:
    """Content-addressed feature cache keyed by the zip member CRC + cap."""

    def __init__(self, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(directory / "features.sqlite3")
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS features(key TEXT PRIMARY KEY, value TEXT)"
        )
        self.hits = 0
        self.misses = 0

    @staticmethod
    def key(entry: SourceEntry, limit: int) -> str:
        return f"{v3.VERSION}:{entry.crc:08x}:{limit}"

    def get(self, entry: SourceEntry, limit: int) -> dict | None:
        row = self.db.execute(
            "SELECT value FROM features WHERE key=?", (self.key(entry, limit),)
        ).fetchone()
        if row is None:
            self.misses += 1
            return None
        self.hits += 1
        return json.loads(row[0])

    def put(self, entry: SourceEntry, limit: int, features: dict) -> None:
        self.db.execute(
            "INSERT OR REPLACE INTO features VALUES (?,?)",
            (self.key(entry, limit), json.dumps(features)),
        )

    def commit(self) -> None:
        self.db.commit()

    def close(self) -> None:
        self.db.commit()
        self.db.close()


def _build_province(
    zip_path: Path,
    province: str,
    entries: list[SourceEntry],
    dataset_id: str,
    dataset_dir: Path,
    source_dir: Path,
    roster: dict[str, dict],
    limit: int,
    pool: ProcessPoolExecutor | None,
    extractor: "_ParallelExtractor",
    cache: FeatureCache | None = None,
) -> tuple[dict[str, dict], int, int]:
    grouped: defaultdict[str, list[ParsedFile]] = defaultdict(list)
    with zipfile.ZipFile(zip_path) as archive:
        for start in range(0, len(entries), CHUNK_SIZE):
            chunk = entries[start : start + CHUNK_SIZE]
            payloads = []
            for entry in chunk:
                info = archive.getinfo(entry.name)
                data = _read_member_prefix(archive, info, limit)
                payloads.append((entry, info, data, cache.get(entry, limit) if cache else None))
            parsed = list(pool.map(extractor, payloads)) if pool else [extractor(item) for item in payloads]
            if cache:
                for item, (entry, _, _, cached) in zip(parsed, payloads):
                    if cached is None:
                        cache.put(entry, limit, item.features)
                cache.commit()
            for item in parsed:
                grouped[item.author].append(item)

    authors = {}
    matched = 0
    total_bytes = 0
    index_rows = {}
    for author, items in sorted(grouped.items()):
        items.sort(key=lambda item: item.name)
        payload = aggregate_files(items)
        payload["files"] = [
            {"task": item.task, "source": item.source, "path": item.name, "size": item.size}
            for item in items
        ]
        authors[author] = payload
        meta = roster.get(author)
        if meta:
            matched += 1
        index_rows[author] = {
            "id": author,
            "province": province,
            "name": meta["name"] if meta else None,
            "school": meta["school"] if meta else None,
            "oierdbId": meta["oierdbId"] if meta else None,
            "oierdbLink": meta["oierdbLink"] if meta else None,
            "score": meta["score"] if meta else None,
            "tasks": sorted({item.task for item in items}),
            "sourceCount": len(items),
        }
        total_bytes += write_gzip_json(
            source_dir / province / f"{author}.json.gz",
            {
                "dataset": dataset_id,
                "province": province,
                "author": author,
                "files": [
                    {
                        "task": item.task,
                        "source": item.source,
                        "path": item.name,
                        "code": item.code,
                    }
                    for item in items
                ],
            },
        )

    total_bytes += write_gzip_json(
        dataset_dir / f"{province}.fp.json.gz",
        {
            "dataset": dataset_id,
            "province": province,
            "version": v3.VERSION,
            "sourceCapBytes": limit,
            "authors": authors,
            "meta": index_rows,
        },
    )
    return authors, matched, total_bytes


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-dir", type=Path, default=ROOT / "data/raw")
    parser.add_argument("--out", type=Path, default=ROOT / "web/public/data")
    parser.add_argument("--workers", type=int, default=DEFAULT_WORKERS)
    parser.add_argument("--max-source-bytes", type=int, default=DEFAULT_MAX_SOURCE_BYTES)
    parser.add_argument("--cache-dir", type=Path)
    parser.add_argument("--contest", help="build only this contest directory")
    args = parser.parse_args()
    if args.max_source_bytes <= 0:
        parser.error("--max-source-bytes must be positive")
    if args.workers <= 0:
        parser.error("--workers must be positive")
    contests = discover_contests(args.raw_dir, args.contest)
    for contest in contests:
        print(f"building {contest.id} from {contest.codes.parent}")
        cache_dir = args.cache_dir / contest.id if args.cache_dir else None
        build(
            contest.codes,
            contest.names,
            contest.id,
            args.out,
            args.workers,
            args.max_source_bytes,
            cache_dir,
        )


if __name__ == "__main__":
    main()
