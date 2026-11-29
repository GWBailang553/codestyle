import type { DatasetSource } from "./protocol";

const CACHE_PREFIX = "codefind-fingerprints";
const CACHE_SCHEMA = 2;

export function fingerprintCacheName(source: DatasetSource): string {
  const sourceKey = `${source.dataset}@${source.version}@${source.sourceCapBytes}`;
  return `${CACHE_PREFIX}-${CACHE_SCHEMA}-${encodeURIComponent(sourceKey)}`;
}

export function fingerprintCacheUrl(source: DatasetSource, province: string): string {
  return `${source.base.replace(/\/$/, "")}/data/${encodeURIComponent(source.dataset)}/${encodeURIComponent(province)}.fp.json.gz`;
}

export async function openFingerprintCache(source: DatasetSource): Promise<Cache | null> {
  if (typeof caches === "undefined") {
    return null;
  }
  try {
    const cacheName = fingerprintCacheName(source);
    await deleteStaleFingerprintCaches(cacheName);
    return await caches.open(cacheName);
  } catch {
    return null;
  }
}

async function deleteStaleFingerprintCaches(current: string): Promise<void> {
  const names = await caches.keys();
  const stale = names.filter(
    (name) => name.startsWith(`${CACHE_PREFIX}-`) && name !== current,
  );
  await Promise.all(stale.map((name) => caches.delete(name)));
}

export async function readCachedFingerprint(
  cache: Cache,
  source: DatasetSource,
  province: string,
): Promise<Response | null> {
  try {
    return (await cache.match(fingerprintCacheUrl(source, province))) ?? null;
  } catch {
    return null;
  }
}

export async function writeCachedFingerprint(
  cache: Cache,
  source: DatasetSource,
  province: string,
  response: Response,
): Promise<void> {
  const url = fingerprintCacheUrl(source, province);
  try {
    await cache.put(url, response);
  } catch {
    // Storage quota errors must not break matching.
    try {
      await cache.delete(url);
    } catch {
      // The cache itself may be disabled.
    }
  }
}

export async function deleteCachedFingerprint(
  cache: Cache,
  source: DatasetSource,
  province: string,
): Promise<void> {
  try {
    await cache.delete(fingerprintCacheUrl(source, province));
  } catch {
    // Cache cleanup is best effort.
  }
}
