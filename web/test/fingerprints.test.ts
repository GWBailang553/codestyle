import { describe, expect, it } from "vitest";
import {
  fingerprintCacheName,
  fingerprintCacheUrl,
  readCachedFingerprint,
  writeCachedFingerprint,
} from "../src/scorer/cache";
import type { DatasetSource } from "../src/scorer/protocol";

const source: DatasetSource = {
  dataset: "CSP-S2026",
  version: "v3.2",
  sourceCapBytes: 20000,
  base: "https://example.test/codestyle/",
};

describe("fingerprint cache", () => {
  it("versions cache namespaces by dataset, extractor and source cap", () => {
    const first = fingerprintCacheName(source);
    expect(first).toBe(
      "codefind-fingerprints-1-CSP-S2026%40v3.2%4020000",
    );
    expect(
      fingerprintCacheName({
        ...source,
        version: "v3.3",
      }),
    ).not.toBe(first);
    expect(
      fingerprintCacheName({
        ...source,
        sourceCapBytes: 24000,
      }),
    ).not.toBe(first);
  });

  it("uses an absolute URL with safe path segments", () => {
    expect(fingerprintCacheUrl(source, "BJ")).toBe(
      "https://example.test/codestyle/data/CSP-S2026/BJ.fp.json.gz",
    );
    expect(fingerprintCacheUrl(source, "NATIONAL")).toBe(
      "https://example.test/codestyle/data/CSP-S2026/NATIONAL.fp.json.gz",
    );
  });

  it("round-trips a response without consuming the original stream", async () => {
    const entries = new Map<string, Response>();
    const cache = {
      match: async (url: string) => entries.get(url)?.clone(),
      put: async (url: string, response: Response) => {
        entries.set(url, response.clone());
      },
      delete: async (url: string) => entries.delete(url),
    } as unknown as Cache;
    const response = new Response(new Uint8Array([1, 2, 3]), {
      headers: { "content-length": "3", "content-type": "application/gzip" },
    });

    await writeCachedFingerprint(cache, source, "BJ", response);
    const cached = await readCachedFingerprint(cache, source, "BJ");

    expect(cached).not.toBeNull();
    expect(cached?.headers.get("content-length")).toBe("3");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(new Uint8Array(await cached!.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
