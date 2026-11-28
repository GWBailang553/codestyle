import { describe, expect, it } from "vitest";
import { parseDatasets, parseManifest } from "../src/data/fetch";

describe("datasets registry", () => {
  it("uses the contest directory name as id and label", () => {
    const datasets = parseDatasets([
      { id: "CSP-S2026", label: "CSP-S2026", extractor: "style_match_v3", provinces: [] },
    ]);
    expect(datasets[0].id).toBe("CSP-S2026");
    expect(datasets[0].label).toBe("CSP-S2026");
  });

  it("rejects malformed registries", () => {
    expect(() => parseDatasets({})).toThrow(/数组/);
    expect(() => parseDatasets([{ id: "CSP-S2026" }])).toThrow(/id 或 label/);
    expect(() => parseDatasets([{ id: "CSP-S2026", label: "CSP-S2026" }])).toThrow(/省份列表/);
  });

  it("keeps multiple contests in order", () => {
    const datasets = parseDatasets([
      { id: "CSP-J2027", label: "CSP-J2027", provinces: [] },
      { id: "CSP-S2026", label: "CSP-S2026", provinces: [] },
    ]);
    expect(datasets.map((item) => item.id)).toEqual(["CSP-J2027", "CSP-S2026"]);
  });
});

describe("dataset manifest", () => {
  const legacyManifest = {
    dataset: "CSP-S2026",
    label: "CSP-S2026",
    version: "v3.2",
    extractor: "style_match_v3",
    sourceCapBytes: 20000,
    authors: 32338,
    sources: 112499,
    matchedAuthors: 21237,
    provinces: [],
    roster: { matched: 21237, unmatched: 11101, files: [] },
  };

  it("derives national metadata from an older cached manifest", () => {
    const manifest = parseManifest(legacyManifest);
    expect(manifest.national).toEqual({
      code: "NATIONAL",
      name: "全国",
      authorCount: 32338,
      sources: 112499,
    });
  });

  it("preserves national metadata from a current manifest", () => {
    const manifest = parseManifest({
      ...legacyManifest,
      national: {
        code: "NATIONAL",
        name: "全国",
        authorCount: 32000,
        sources: 110000,
      },
    });
    expect(manifest.national.authorCount).toBe(32000);
    expect(manifest.national.sources).toBe(110000);
  });
});
