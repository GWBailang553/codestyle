import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthorMeta } from "../src/data/types";
import { streamNational } from "../src/scorer/national";
import { isCancelledError, type DatasetSource } from "../src/scorer/protocol";
import { rank, statistics, type FingerprintMap, type QueryFeatures } from "../src/scorer/score";

const source: DatasetSource = {
  dataset: "synthetic", version: "v3.2", sourceCapBytes: 20000, base: "https://example.test",
};
const authors: FingerprintMap = {};
for (let i = 39; i >= 0; i--) {
  authors[`${i % 2 ? "BJ" : "SH"}-S${String(i).padStart(5, "0")}`] = {
    g: { shared: i + 1, [`g${i % 7}`]: 2 },
    l: { shared: 1, [`l${i % 3}`]: 3 }, n: { [`n${i % 4}`]: 2 },
    p: { before: { [i % 2 ? "NONE" : "SP"]: 4 } }, size: 10,
  };
}
const query: QueryFeatures = {
  g: { shared: 3, g2: 2, unseen: 1 }, l: { shared: 1 }, n: { n1: 2 },
  p: { before: { NONE: 3 } },
};
const meta = (author: string): AuthorMeta => ({
  id: author, province: author.slice(0, 2), name: author, school: null,
  oierdbId: null, oierdbLink: null, score: null, tasks: [], sourceCount: 1,
});
function response(overrides = {}, count = Object.keys(authors).length): Response {
  const lines = [
    { ...source, province: "NATIONAL", format: "national-records-v2", ...statistics(authors), ...overrides },
    ...Object.entries(authors).slice(0, count).map(([author, value]) => ({
      kind: "author", author, value, meta: meta(author),
    })),
  ];
  const body = gzipSync(lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
  return new Response(body, { headers: { "content-length": String(body.length) } });
}
afterEach(() => vi.unstubAllGlobals());

describe("bounded national scoring", () => {
  it("matches full nationwide ranking, retaining metadata only for the top ten", async () => {
    const fetchMock = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("caches", undefined);
    const result = await streamNational(source, new AbortController(), () => {}, undefined, query);
    expect(result.top).toEqual(rank(authors, query).slice(0, 10));
    expect(result.candidateCount).toBe(40);
    expect(Object.keys(result.meta).sort()).toEqual(result.top.map((row) => row.author).sort());
    expect(result).not.toHaveProperty("authors");
    expect(result).not.toHaveProperty("idf");
    // A second query must reread the compressed stream, not retain fingerprints.
    await streamNational(source, new AbortController(), () => {}, undefined, query);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("preloads without retaining authors or metadata", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const result = await streamNational(source, new AbortController(), () => {});
    expect(result).toEqual({ top: [], meta: {}, candidateCount: 40 });
  });

  it("uses the same author tie break when keeping only ten", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const empty = { g: {}, l: {}, n: {}, p: {} };
    const result = await streamNational(source, new AbortController(), () => {}, undefined, empty);
    expect(result.top.map((row) => row.author)).toEqual(Object.keys(authors).sort().slice(0, 10));
  });

  it("rejects old and incomplete bundles instead of producing partial rankings", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ format: "national-records-v1" })));
    await expect(streamNational(source, new AbortController(), () => {})).rejects.toThrow(/需要更新/);
    vi.stubGlobal("fetch", vi.fn(async () => response({}, 3)));
    await expect(streamNational(source, new AbortController(), () => {})).rejects.toThrow(/不完整/);
  });

  it("propagates cancellation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const controller = new AbortController();
    await expect(streamNational(source, controller, () => controller.abort(), undefined, query))
      .rejects.toSatisfy(isCancelledError);
  });
});
