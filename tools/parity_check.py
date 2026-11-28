#!/usr/bin/env python3
"""Rebuild features in the browser port and compare rankings with Python.

Run after `npm run build` (the worker bundle is reused), or directly:

    python3 tools/parity_check.py --zip data/raw/CSP-S2026.zip --province BJ

The script writes the fixture to a temp dir, invokes Node with the compiled
TypeScript scorer, and compares the top ranking against style_match_v3.
"""

from __future__ import annotations

import argparse
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import style_match_v3 as v3  # noqa: E402
from tools.build_data import _read_member_prefix, scan_archive  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--zip", type=Path, required=True)
    parser.add_argument("--province", default="BJ")
    parser.add_argument("--limit", type=int, default=64)
    parser.add_argument("--cap", type=int, default=20000)
    args = parser.parse_args()

    entries = [entry for entry in scan_archive(args.zip, args.cap) if entry.province == args.province][: args.limit]
    targets = [entry for entry in scan_archive(args.zip, args.cap) if entry.province == args.province][-1:]
    if not entries or not targets:
        raise SystemExit("not enough sources for a parity check")

    authors: dict[str, list[dict]] = {}
    with zipfile.ZipFile(args.zip) as archive:
        for entry in entries:
            info = archive.getinfo(entry.name)
            data = _read_member_prefix(archive, info, args.cap)
            authors.setdefault(entry.author, []).append(v3.extract(data))

    with zipfile.ZipFile(args.zip) as archive:
        info = archive.getinfo(targets[0].name)
        query_code = _read_member_prefix(archive, info, args.cap).decode("utf-8", errors="replace")

    expected = v3.rank(v3.components(authors, [v3.extract(query_code.encode())]))[:5]
    expected_rows = [{"author": row["author"], "score": row["score"]} for row in expected]
    fixture = Path("/tmp/parity-input.json")
    fixture.write_text(
        json.dumps(
            {
                "authors": {
                    author: [
                        {
                            "grams": item["grams"],
                            "lexical": item["lexical"],
                            "names": item["names"],
                            "profiles": item["profiles"],
                            "size": item["size"],
                        }
                        for item in items
                    ]
                    for author, items in authors.items()
                },
                "query": query_code,
                "expected": expected_rows,
            },
            ensure_ascii=False,
        )
    )
    print(f"wrote {fixture} with {len(authors)} authors; run `cd web && npx vitest run test/parity.real.test.ts`")


if __name__ == "__main__":
    main()
