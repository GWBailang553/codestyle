import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fingerprintCacheUrl,
  openFingerprintCache,
} from "../src/scorer/cache";
import { clearFingerprintMemory, loadFingerprints } from "../src/scorer/fingerprintLoader";
import { MAX_SOURCE_BYTES } from "../src/scorer/extract";
import type { DatasetSource } from "../src/scorer/protocol";

const source: DatasetSource = {
  dataset: "CSP-S2026",
  version: "v3.2",
  sourceCapBytes: MAX_SOURCE_BYTES,
  base: "https://example.test/codestyle/",
};

function gzipResponse(value: unknown): Response {
  const body = gzipSync(Buffer.from(JSON.stringify(value)));
  return new Response(body, {
    headers: { "content-length": String(body.byteLength) },
  });
}

function payload(province: string) {
  return {
    dataset: source.dataset,
    province,
    version: source.version,
    sourceCapBytes: source.sourceCapBytes,
    authors: {},
    meta: {},
  };
}

afterEach(() => {
  clearFingerprintMemory();
  vi.unstubAllGlobals();
});

describe("fingerprint loader", () => {
  it("evicts the previous province from memory when selections change", async () => {
    vi.stubGlobal("caches", undefined);
    const fetchMock = vi.fn(async () => gzipResponse(payload("BJ")));
    vi.stubGlobal("fetch", fetchMock);
    const load = (province: string) => loadFingerprints(source, province, new AbortController(), () => {});
    await load("BJ");
    await load("BJ");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await load("SH");
    await load("BJ");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("falls back to a direct stream when persistent storage runs out of space", async () => {
    vi.stubGlobal("caches", {
      keys: async () => [],
      open: async () => ({
        match: async () => null,
        put: async (_url: string, response: Response) => {
          await response.arrayBuffer();
          throw new Error("quota exceeded");
        },
        delete: async () => true,
      }),
    });
    const fetchMock = vi.fn(async () => gzipResponse(payload("BJ")));
    vi.stubGlobal("fetch", fetchMock);
    const result = await loadFingerprints(source, "BJ", new AbortController(), () => {});
    expect(result.authors).toEqual({});
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back to the network when a cached response is corrupt", async () => {
    const cacheUrl = fingerprintCacheUrl(source, "BJ");
    const cacheStore = new Map<string, Response>();
    cacheStore.set(cacheUrl, new Response("invalid gzip"));
    const match = vi.fn(async (url: string) => cacheStore.get(url)?.clone());
    const put = vi.fn(async (url: string, response: Response) => {
      cacheStore.set(url, response.clone());
    });
    const remove = vi.fn(async (url: string) => {
      cacheStore.delete(url);
    });
    const cache = { match, put, delete: remove } as unknown as Cache;
    vi.stubGlobal("caches", {
      keys: async () => [],
      open: async () => cache,
    });
    const fetchMock = vi.fn(async () => gzipResponse(payload("BJ")));
    vi.stubGlobal("fetch", fetchMock);

    const loaded = await loadFingerprints(
      source,
      "BJ",
      new AbortController(),
      () => {},
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith(cacheUrl);
    expect(put).toHaveBeenCalledWith(cacheUrl, expect.any(Response));
    expect(loaded.sourceCapBytes).toBe(MAX_SOURCE_BYTES);
    expect(await openFingerprintCache(source)).toBe(cache);
  });

  it("uses cache storage instead of the network on a cold network-free hit", async () => {
    const cacheUrl = fingerprintCacheUrl(source, "HB");
    const cacheStore = new Map<string, Response>([
      [cacheUrl, gzipResponse(payload("HB"))],
    ]);
    const cache = {
      match: async (url: string) => cacheStore.get(url)?.clone() ?? null,
      put: async (url: string, response: Response) => {
        cacheStore.set(url, response.clone());
      },
      delete: async (url: string) => cacheStore.delete(url),
    } as unknown as Cache;
    vi.stubGlobal("caches", {
      keys: async () => [],
      open: async () => cache,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const sources: string[] = [];

    const loaded = await loadFingerprints(
      source,
      "HB",
      new AbortController(),
      () => {},
      (value) => sources.push(value),
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(loaded.meta).toEqual({});
    expect(sources).toEqual(["cache"]);
  });

  it("fails rather than silently using stale data when the network is unavailable", async () => {
    const cacheUrl = fingerprintCacheUrl(source, "SD");
    const cache = {
      match: async (url: string) =>
        url === cacheUrl ? new Response("corrupt") : null,
      put: async () => {},
      delete: async () => {},
    } as unknown as Cache;
    vi.stubGlobal("caches", {
      keys: async () => [],
      open: async () => cache,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );

    await expect(
      loadFingerprints(source, "SD", new AbortController(), () => {}),
    ).rejects.toThrow("offline");
  });

  it("loads the national fingerprint through the same cache protocol", async () => {
    const cacheUrl = fingerprintCacheUrl(source, "NATIONAL");
    const body = gzipSync(
      Buffer.from(
        [
          JSON.stringify({
            dataset: source.dataset,
            province: "NATIONAL",
            version: source.version,
            sourceCapBytes: source.sourceCapBytes,
            format: "national-records-v1",
          }),
          "",
        ].join("\n"),
      ),
    );
    const cacheStore = new Map<string, Response>([
      [
        cacheUrl,
        new Response(body, {
          headers: { "content-length": String(body.byteLength) },
        }),
      ],
    ]);
    const cache = {
      match: async (url: string) => cacheStore.get(url)?.clone() ?? null,
      put: async (url: string, response: Response) => {
        cacheStore.set(url, response.clone());
      },
      delete: async (url: string) => cacheStore.delete(url),
    } as unknown as Cache;
    vi.stubGlobal("caches", {
      keys: async () => [],
      open: async () => cache,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const loaded = await loadFingerprints(
      source,
      "NATIONAL",
      new AbortController(),
      () => {},
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(loaded.authors).toEqual({});
  });
});
