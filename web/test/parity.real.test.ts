import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extract } from "../src/scorer/extract";
import { rank, type FingerprintMap } from "../src/scorer/score";

const INPUT = "/tmp/parity-input.json";

interface Input {
  authors: Record<
    string,
    Array<{
      grams: Record<string, number>;
      lexical: Record<string, number>;
      names: Record<string, number>;
      profiles: Record<string, Record<string, number>>;
      size: number;
    }>
  >;
  query: string;
  expected: Array<{ author: string; score: number }>;
}

describe("real-data parity with Python", () => {
  it.skipIf(!existsSync(INPUT))("ranks identically", () => {
    const input = JSON.parse(readFileSync(INPUT, "utf8")) as Input;
    const authors: FingerprintMap = {};
    for (const [author, items] of Object.entries(input.authors)) {
      const merged = { g: {}, l: {}, n: {}, p: {}, size: 0 } as FingerprintMap[string];
      for (const item of items) {
        for (const [key, value] of Object.entries(item.grams)) {
          merged.g[key] = (merged.g[key] ?? 0) + value;
        }
        for (const [key, value] of Object.entries(item.lexical)) {
          merged.l[key] = (merged.l[key] ?? 0) + value;
        }
        for (const [key, value] of Object.entries(item.names)) {
          merged.n[key] = (merged.n[key] ?? 0) + value;
        }
        for (const [key, counter] of Object.entries(item.profiles)) {
          merged.p[key] ??= {};
          for (const [state, value] of Object.entries(counter)) {
            merged.p[key][state] = (merged.p[key][state] ?? 0) + value;
          }
        }
        merged.size += item.size;
      }
      authors[author] = merged;
    }
    const query = extract(input.query);
    const rows = rank(authors, {
      g: query.grams,
      l: query.lexical,
      n: query.names,
      p: query.profiles,
    }).slice(0, 5);
    expect(rows.map((row) => row.author)).toEqual(input.expected.map((row) => row.author));
    for (let i = 0; i < rows.length; i += 1) {
      expect(rows[i].score).toBeCloseTo(input.expected[i].score, 12);
    }
  });
});
