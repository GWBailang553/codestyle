import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extract } from "../src/scorer/extract";

interface Fixture {
  name: string;
  code: string;
  expected: {
    grams: Record<string, number>;
    lexical: Record<string, number>;
    names: Record<string, number>;
    profiles: Record<string, Record<string, number>>;
    headers: Record<string, number>;
    size: number;
  };
}

const fixtures = JSON.parse(
  readFileSync(new URL("./fixtures/extract.json", import.meta.url), "utf8"),
) as Fixture[];

describe("extract parity with style_match_v3", () => {
  for (const fixture of fixtures) {
    it(fixture.name, () => {
      expect(extract(fixture.code)).toEqual(fixture.expected);
    });
  }
});
