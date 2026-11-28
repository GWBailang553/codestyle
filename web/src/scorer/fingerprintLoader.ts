import { NATIONAL_CODE, type AuthorMeta } from "../data/types";
import {
  deleteCachedFingerprint,
  openFingerprintCache,
  readCachedFingerprint,
  writeCachedFingerprint,
} from "./cache";
import { MAX_SOURCE_BYTES } from "./extract";
import {
  isCancelledError,
  type DatasetSource,
  type FingerprintBundle,
} from "./protocol";
import type { FingerprintMap } from "./score";
import { readGzipJson, readGzipNationalBundle } from "./stream";

export interface FingerprintCacheEntry extends FingerprintBundle {
  bytes: number;
}

const memoryCache = new Map<string, FingerprintCacheEntry>();

function cacheKey(source: DatasetSource, province: string): string {
  return `${source.dataset}@${source.version}@${source.sourceCapBytes}/${province}`;
}

function readFingerprintResponse(
  response: Response,
  province: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<FingerprintBundle> {
  return province === NATIONAL_CODE
    ? readGzipNationalBundle(response, signal, onProgress)
    : readGzipJson<FingerprintBundle>(response, signal, onProgress);
}

async function networkFingerprints(
  source: DatasetSource,
  province: string,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ payload: FingerprintBundle; response: Response }> {
  const url = `${source.base.replace(/\/$/, "")}/data/${encodeURIComponent(source.dataset)}/${encodeURIComponent(province)}.fp.json.gz`;
  const response = await fetch(url, { cache: "force-cache", signal });
  if (!response.ok) {
    throw new Error(`数据加载失败 (${response.status})`);
  }
  const payload = await readFingerprintResponse(
    response.clone(),
    province,
    signal,
    onProgress,
  );
  return { payload, response };
}

export async function loadFingerprints(
  source: DatasetSource,
  province: string,
  controller: AbortController,
  onProgress: (loaded: number, total: number) => void,
  onSource?: (source: "network" | "memory" | "cache") => void,
): Promise<FingerprintCacheEntry> {
  const key = cacheKey(source, province);
  const existing = memoryCache.get(key);
  if (existing) {
    onSource?.("memory");
    onProgress(1, 1);
    return existing;
  }

  const persistent = await openFingerprintCache(source);
  let payload: FingerprintBundle;
  let bytes = 0;
  const cached = persistent
    ? await readCachedFingerprint(persistent, source, province)
    : null;

  if (cached) {
    bytes = Number(cached.headers.get("content-length") ?? 0);
    onSource?.("cache");
    onProgress(0, bytes);
    try {
      payload = await readFingerprintResponse(
        cached,
        province,
        controller.signal,
        onProgress,
      );
    } catch (error) {
      if (persistent) {
        await deleteCachedFingerprint(persistent, source, province);
      }
      if (isCancelledError(error)) {
        throw error;
      }
      const retried = await networkFingerprints(
        source,
        province,
        controller.signal,
        onProgress,
      );
      payload = retried.payload;
      bytes = Number(retried.response.headers.get("content-length") ?? 0);
      if (persistent) {
        await writeCachedFingerprint(persistent, source, province, retried.response);
      }
    }
  } else {
    onSource?.("network");
    const response = await networkFingerprints(
      source,
      province,
      controller.signal,
      onProgress,
    );
    payload = response.payload;
    bytes = Number(response.response.headers.get("content-length") ?? 0);
    if (persistent) {
      await writeCachedFingerprint(persistent, source, province, response.response);
    }
  }

  if (payload.sourceCapBytes !== MAX_SOURCE_BYTES) {
    throw new Error("数据版本与页面版本不一致，请重新生成数据。");
  }
  const entry = {
    authors: payload.authors as FingerprintMap,
    meta: payload.meta as Record<string, AuthorMeta>,
    sourceCapBytes: payload.sourceCapBytes,
    bytes,
  };
  if (!controller.signal.aborted) {
    memoryCache.set(key, entry);
  }
  return entry;
}
