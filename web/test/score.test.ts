import { describe, expect, it } from "vitest";
import { cosine, profileScore, rank, type FingerprintMap } from "../src/scorer/score";

describe("score primitives", () => {
  it("cosine ignores zero vectors and uses overlap only", () => {
    expect(cosine({ a: 0.5, b: 0.5 }, { a: 1 })).toBeCloseTo(0.5, 12);
    expect(cosine({}, { a: 1 })).toBe(0);
  });

  it("profile score shrinks short evidence toward 0.5", () => {
    const left = { before: { NONE: 1 } };
    const right = { before: { SP: 1 } };
    const tiny = profileScore(left, right);
    expect(tiny).toBeLessThan(0.5);
    expect(tiny).toBeGreaterThan(0.4);

    // A single profile position can contribute at most 1 unit of evidence, so
    // even large counts stay close to the neutral 0.5 point.
    const manyLeft = { before: { NONE: 100 } };
    const manyRight = { before: { SP: 100 } };
    expect(profileScore(manyLeft, manyRight)).toBeCloseTo(0.45914247184621165, 12);
  });

  it("returns zero when no profile positions are shared", () => {
    expect(profileScore({ a: { NONE: 3 } }, { b: { NONE: 3 } })).toBe(0);
  });
});

describe("rank", () => {
  const authors: FingerprintMap = {
    "AA-S00001": {
      g: { "int main (": 2 },
      l: { "int main": 2 },
      n: { main: 1 },
      p: { before: { NONE: 2 } },
      size: 6,
    },
    "AA-S00002": {
      g: { "vector < int": 2 },
      l: { "vector int": 2 },
      n: { x: 9 },
      p: { before: { SP: 2 } },
      size: 8,
    },
  };

  it("ranks the identical fingerprint first", () => {
    const rows = rank(authors, {
      g: { "int main (": 1 },
      l: { "int main": 1 },
      n: { main: 1 },
      p: { before: { NONE: 1 } },
    });
    expect(rows.map((row) => row.author)).toEqual(["AA-S00001", "AA-S00002"]);
    expect(rows[0].score).toBeGreaterThan(rows[1].score);
  });

  it("breaks exact score ties by author id", () => {
    const rows = rank(
      {
        "AA-S00002": { g: {}, l: {}, n: {}, p: {}, size: 0 },
        "AA-S00001": { g: {}, l: {}, n: {}, p: {}, size: 0 },
      },
      { g: {}, l: {}, n: {}, p: {} },
    );
    expect(rows.map((row) => row.author)).toEqual(["AA-S00001", "AA-S00002"]);
  });
});
