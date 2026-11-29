import { NATIONAL_CODE } from "../data/types";
import {
  deleteCachedFingerprint,
  fingerprintCacheUrl,
  openFingerprintCache,
  readCachedFingerprint,
  writeCachedFingerprint,
} from "./cache";
import { MAX_SOURCE_BYTES } from "./extract";
import { isCancelledError, type DatasetSource, type FingerprintBundle } from "./protocol";
import { readGzipJson, readGzipNationalBundle } from "./stream";

export interface FingerprintCacheEntry extends FingerprintBundle {
  bytes: number;
}

// Keep only the currently selected province. Compressed data remains on disk.
const memoryCache = new Map<string, FingerprintCacheEntry>();
export function clearFingerprintMemory(): void { memoryCache.clear(); }

type Progress = (loaded: number, total: number) => void;

/** Persist the compressed response before parsing, avoiding an unread tee branch.
 * If browser storage is unavailable, consume the network response directly.
 */
export async function withFingerprintResponse<T>(
  source: DatasetSource,
  province: string,
  controller: AbortController,
  onProgress: Progress,
  consume: (response: Response) => Promise<T>,
  onSource?: (source: "network" | "memory" | "cache") => void,
): Promise<T> {
  const persistent = await openFingerprintCache(source);
  const cached = persistent ? await readCachedFingerprint(persistent, source, province) : null;
  if (cached) {
    onSource?.("cache");
    try {
      return await consume(cached);
    } catch (error) {
      if (isCancelledError(error) || controller.signal.aborted) throw error;
      await deleteCachedFingerprint(persistent!, source, province);
    }
  }
  onSource?.("network");
  const fetchResponse = async () => {
    const response = await fetch(fingerprintCacheUrl(source, province), {
      cache: "no-cache", signal: controller.signal,
    });
    if (!response.ok) throw new Error(`数据加载失败 (${response.status})`);
    return response;
  };
  let response = await fetchResponse();
  if (persistent && response.body) {
    const total = Number(response.headers.get("content-length") ?? 0);
    let loaded = 0;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, sink) {
        if (controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
        loaded += chunk.byteLength;
        onProgress(loaded, total);
        sink.enqueue(chunk);
      },
    }));
    await writeCachedFingerprint(persistent, source, province, new Response(body, {
      headers: response.headers,
    }));
    if (controller.signal.aborted) throw new DOMException("请求已取消", "AbortError");
    // Quota/storage failure may have consumed the original response. Refetch
    // directly in that case; never retain a duplicate compressed body in RAM.
    response = await readCachedFingerprint(persistent, source, province) ?? await fetchResponse();
  }
  return consume(response);
}

export async function loadFingerprints(
  source: DatasetSource,
  province: string,
  controller: AbortController,
  onProgress: Progress,
  onSource?: (source: "network" | "memory" | "cache") => void,
): Promise<FingerprintCacheEntry> {
  const key = `${source.base}/${source.dataset}@${source.version}@${source.sourceCapBytes}/${province}`;
  const existing = memoryCache.get(key);
  if (existing) {
    onSource?.("memory");
    onProgress(1, 1);
    return existing;
  }
  memoryCache.clear();
  const entry = await withFingerprintResponse(source, province, controller, onProgress, async (response) => {
    const bytes = Number(response.headers.get("content-length") ?? 0);
    const payload = province === NATIONAL_CODE
      ? await readGzipNationalBundle(response, controller.signal, onProgress)
      : await readGzipJson<FingerprintBundle>(response, controller.signal, onProgress);
    if (payload.sourceCapBytes !== MAX_SOURCE_BYTES) {
      throw new Error("数据版本与页面版本不一致，请重新生成数据。");
    }
    return { ...payload, bytes };
  }, onSource);
  if (!controller.signal.aborted && province !== NATIONAL_CODE) {
    memoryCache.clear();
    memoryCache.set(key, entry);
  }
  return entry;
}
