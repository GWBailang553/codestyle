import { describe, expect, it } from "vitest";
import { parseDatasets } from "../src/data/fetch";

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
