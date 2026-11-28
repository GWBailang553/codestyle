import type { AuthorMeta, AuthorSourceBundle, DatasetManifest, DatasetMeta } from "./types";
import type { FingerprintMap } from "../scorer/score";
import { MAX_SOURCE_BYTES } from "../scorer/extract";

const BASE = import.meta.env.BASE_URL;

export function dataUrl(path: string): string {
  return `${BASE.replace(/\/$/, "")}/data/${path}`;
}

export async function loadDatasets(): Promise<DatasetMeta[]> {
  const response = await fetch(dataUrl("datasets.json"), { cache: "force-cache" });
  if (!response.ok) {
    throw new Error(`无法读取比赛列表 (${response.status})`);
  }
  return parseDatasets(await response.json());
}

export function parseDatasets(payload: unknown): DatasetMeta[] {
  if (!Array.isArray(payload)) {
    throw new Error("datasets.json 必须是数组");
  }
  return payload.map((item) => {
    const entry = item as Partial<DatasetMeta> & { provinces?: unknown };
    if (typeof entry.id !== "string" || typeof entry.label !== "string") {
      throw new Error("数据集条目缺少 id 或 label");
    }
    if (!Array.isArray(entry.provinces)) {
      throw new Error(`数据集 ${entry.id} 缺少省份列表`);
    }
    return {
      id: entry.id,
      label: entry.label,
      extractor: entry.extractor ?? "",
      provinces: entry.provinces as DatasetMeta["provinces"],
    };
  });
}

async function readGzipJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) {
    throw new Error(`数据加载失败 (${response.status}): ${url}`);
  }
  if (!response.body || typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器。");
  }
  const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
  return (await new Response(stream).json()) as T;
}

export async function loadManifest(dataset: string): Promise<DatasetManifest> {
  const response = await fetch(dataUrl(`${dataset}/manifest.json`), { cache: "force-cache" });
  if (!response.ok) {
    throw new Error(`无法读取数据集清单 (${response.status})`);
  }
  return (await response.json()) as DatasetManifest;
}

export interface FingerprintBundle {
  authors: FingerprintMap;
  meta: Record<string, AuthorMeta>;
  sourceCapBytes: number;
}

export async function loadFingerprints(
  dataset: string,
  province: string,
): Promise<FingerprintBundle> {
  const payload = await readGzipJson<{
    authors: FingerprintMap;
    meta: Record<string, AuthorMeta>;
    sourceCapBytes?: number;
  }>(dataUrl(`${dataset}/${province}.fp.json.gz`));
  if (payload.sourceCapBytes !== MAX_SOURCE_BYTES) {
    throw new Error(
      `数据截断长度不匹配 (${String(payload.sourceCapBytes ?? "?")} != ${MAX_SOURCE_BYTES})。请按当前版本重新生成数据。`,
    );
  }
  return { authors: payload.authors, meta: payload.meta, sourceCapBytes: payload.sourceCapBytes };
}

export async function loadSources(
  dataset: string,
  province: string,
  author: string,
): Promise<AuthorSourceBundle> {
  return readGzipJson<AuthorSourceBundle>(dataUrl(`${dataset}/src/${province}/${author}.json.gz`));
}
