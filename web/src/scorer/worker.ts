/// <reference lib="webworker" />

import { capSource, extract, MAX_SOURCE_BYTES } from "./extract";
import { rank, type FingerprintMap } from "./score";
import type { AuthorMeta } from "../data/types";

export interface ScoreRequest {
  type: "score";
  dataset: string;
  province: string;
  code: string;
  base: string;
}

export type WorkerRequest =
  | ScoreRequest
  | {
      type: "load";
      dataset: string;
      province: string;
      base: string;
    };

export type WorkerResponse =
  | { type: "progress"; stage: "download" | "extract" | "score"; loaded: number; total: number }
  | {
      type: "result";
      dataset: string;
      province: string;
      candidateCount: number;
      top: Array<{
        author: string;
        score: number;
        components: Record<string, number>;
      }>;
      meta: Record<string, AuthorMeta>;
      truncated: boolean;
      bytes: number;
    }
  | { type: "error"; message: string };

interface FingerprintCacheEntry {
  authors: FingerprintMap;
  meta: Record<string, AuthorMeta>;
}

const cache = new Map<string, FingerprintCacheEntry>();

function cacheKey(dataset: string, province: string): string {
  return `${dataset}/${province}`;
}

async function readGzipJson<T>(url: string, onProgress: (loaded: number, total: number) => void): Promise<T> {
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) {
    throw new Error(`数据加载失败 (${response.status})`);
  }
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!response.body || typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器。");
  }

  let loaded = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      onProgress(loaded, total);
      controller.enqueue(chunk);
    },
  });
  const decompressed = response.body
    .pipeThrough(counter)
    .pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<
      Uint8Array,
      Uint8Array
    >);
  return (await new Response(decompressed).json()) as T;
}

async function loadFingerprints(
  dataset: string,
  province: string,
  base: string,
  onProgress: (loaded: number, total: number) => void,
): Promise<FingerprintCacheEntry> {
  const key = cacheKey(dataset, province);
  const existing = cache.get(key);
  if (existing) {
    onProgress(1, 1);
    return existing;
  }
  const url = `${base.replace(/\/$/, "")}/data/${dataset}/${province}.fp.json.gz`;
  const payload = await readGzipJson<{
    authors: FingerprintMap;
    meta: Record<string, AuthorMeta>;
    sourceCapBytes: number;
  }>(url, onProgress);
  if (payload.sourceCapBytes !== MAX_SOURCE_BYTES) {
    throw new Error("数据版本与页面版本不一致，请重新生成数据。");
  }
  cache.set(key, payload);
  return { authors: payload.authors, meta: payload.meta };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  try {
    if (request.type === "load") {
      await loadFingerprints(request.dataset, request.province, request.base, (loaded, total) => {
        self.postMessage({
          type: "progress",
          stage: "download",
          loaded,
          total,
        } satisfies WorkerResponse);
      });
      return;
    }

    const { code: capped, truncated } = capSource(request.code);
    self.postMessage({
      type: "progress",
      stage: "download",
      loaded: 0,
      total: 0,
    } satisfies WorkerResponse);
    const bundle = await loadFingerprints(request.dataset, request.province, request.base, (loaded, total) => {
      self.postMessage({
        type: "progress",
        stage: "download",
        loaded,
        total,
      } satisfies WorkerResponse);
    });
    const authors = bundle.authors;
    self.postMessage({
      type: "progress",
      stage: "extract",
      loaded: 0,
      total: 0,
    } satisfies WorkerResponse);
    const features = extract(capped);
    self.postMessage({
      type: "progress",
      stage: "score",
      loaded: 0,
      total: Object.keys(authors).length,
    } satisfies WorkerResponse);
    const rows = rank(authors, {
      g: features.grams,
      l: features.lexical,
      n: features.names,
      p: features.profiles,
    });
    self.postMessage({
      type: "result",
      dataset: request.dataset,
      province: request.province,
      candidateCount: rows.length,
      top: rows.slice(0, 10).map((row) => ({
        author: row.author,
        score: row.score,
        components: { ...row.components },
      })),
      meta: bundle.meta,
      truncated,
      bytes: capped.length,
    } satisfies WorkerResponse);
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : String(error),
    } satisfies WorkerResponse);
  }
};
