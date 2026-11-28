import { describe, expect, it } from "vitest";
import { NATIONAL_CODE } from "../src/data/types";
import {
  canLoadProvince,
  canSubmitMatch,
  initialProvince,
  provinceOptions,
  sourceProvince,
} from "../src/ui/selection";

const manifest = {
  dataset: "CSP-S2026",
  label: "CSP-S2026",
  version: "v3.2",
  extractor: "style_match_v3",
  sourceCapBytes: 20000,
  authors: 3,
  sources: 4,
  matchedAuthors: 1,
  provinces: [
    { code: "BJ", name: "北京", authorCount: 2, sources: 3 },
    { code: "HB", name: "湖北", authorCount: 1, sources: 1 },
  ],
  national: {
    code: NATIONAL_CODE,
    name: "全国",
    authorCount: 3,
    sources: 4,
  },
  roster: { matched: 1, unmatched: 2, files: [] },
};

describe("province selection", () => {
  it("starts on the placeholder and cannot load or submit", () => {
    const selected = initialProvince();
    expect(selected).toBe("");
    expect(canLoadProvince(selected)).toBe(false);
    expect(canSubmitMatch(selected)).toBe(false);
  });

  it("places placeholder, national, then provinces in order", () => {
    const options = provinceOptions(manifest);
    expect(options[0]).toMatchObject({
      value: "",
      label: "请选择省份",
      disabled: false,
    });
    expect(options[1]).toMatchObject({
      value: NATIONAL_CODE,
      label: "全国 · 3 位作者",
      disabled: false,
    });
    expect(options.slice(2).map((option) => option.value)).toEqual(["BJ", "HB"]);
  });

  it("resolves national source files through the author province", () => {
    const meta = {
      "BJ-S00001": {
        id: "BJ-S00001",
        province: "BJ",
        name: "测试甲",
        school: "示例中学",
        oierdbId: null,
        oierdbLink: null,
        score: null,
        tasks: ["subway"],
        sourceCount: 1,
      },
      "HB-S00001": {
        id: "HB-S00001",
        province: "HB",
        name: "测试乙",
        school: "示例中学",
        oierdbId: null,
        oierdbLink: null,
        score: null,
        tasks: ["subway"],
        sourceCount: 1,
      },
    };

    expect(sourceProvince(NATIONAL_CODE, meta, "HB-S00001")).toBe("HB");
    expect(sourceProvince("BJ", meta, "BJ-S00001")).toBe("BJ");
    expect(sourceProvince(NATIONAL_CODE, {}, "missing")).toBeNull();
  });
});
