import { NATIONAL_CODE, type AuthorMeta } from "../data/types";
import type { FingerprintBundle } from "./protocol";
import type { FingerprintMap, ScoringStatistics } from "./score";

function abortError(): DOMException {
  return new DOMException("请求已取消", "AbortError");
}

function progressStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
  total: number,
): ReadableStream<Uint8Array> {
  let loaded = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (signal.aborted) {
          controller.error(abortError());
          void controller.terminate();
          return;
        }
        loaded += chunk.byteLength;
        onProgress(loaded, total);
        if (signal.aborted) {
          controller.error(abortError());
          void controller.terminate();
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
}

function decompress(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  return body.pipeThrough(
    new DecompressionStream("gzip") as unknown as ReadableWritablePair<
      Uint8Array,
      Uint8Array
    >,
  );
}

export async function readGzipJson<T>(
  response: Response,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<T> {
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!response.body || typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器。");
  }
  const stream = decompress(progressStream(response.body, signal, onProgress, total));
  return (await new Response(stream).json()) as T;
}

export interface NationalHeader extends Partial<ScoringStatistics> {
  dataset: string;
  province: string;
  version: string;
  sourceCapBytes: number;
  format: "national-records-v1" | "national-records-v2";
}

export type NationalRecord =
  | { kind: "author"; author: string; value: FingerprintMap[string]; meta?: AuthorMeta }
  | { kind: "meta"; author: string; value: AuthorMeta };

export async function readNationalRecords(
  response: Response,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
  onHeader: (header: NationalHeader) => void,
  onRecord: (record: NationalRecord) => void,
): Promise<void> {
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!response.body || typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器。");
  }
  const reader = decompress(
    progressStream(response.body, signal, onProgress, total),
  ).getReader();
  const decoder = new TextDecoder();
  let header: NationalHeader | null = null;
  let fragments: string[] = [];
  let recordsRead = 0;

  const consumeLine = (line: string): void => {
    if (!line.trim()) {
      return;
    }
    const parsed = JSON.parse(line) as NationalHeader | NationalRecord;
    if (header === null) {
      const candidate = parsed as Partial<NationalHeader>;
      if (
        (candidate.format !== "national-records-v1" && candidate.format !== "national-records-v2") ||
        candidate.province !== NATIONAL_CODE
      ) {
        throw new Error("全国特征包格式不兼容。");
      }
      if (typeof candidate.sourceCapBytes !== "number") {
        throw new Error("全国特征包缺少截断长度。");
      }
      header = candidate as NationalHeader;
      onHeader(header);
      return;
    }
    const record = parsed as NationalRecord;
    if (record.kind !== "author" && record.kind !== "meta") {
      throw new Error("全国特征包包含未知记录。");
    }
    onRecord(record);
  };

  try {
    while (true) {
      if (signal.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      const chunk = decoder.decode(value, { stream: true });
      let start = 0;
      let newline = chunk.indexOf("\n", start);
      while (newline >= 0) {
        if (signal.aborted) throw abortError();
        fragments.push(chunk.slice(start, newline));
        consumeLine(fragments.join(""));
        fragments = [];
        // Let cancel/new-selection messages run even when reading from disk.
        if (++recordsRead % 128 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        start = newline + 1;
        newline = chunk.indexOf("\n", start);
      }
      if (start < chunk.length) fragments.push(chunk.slice(start));
    }
    if (signal.aborted) throw abortError();
    fragments.push(decoder.decode());
    consumeLine(fragments.join(""));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!header) {
    throw new Error("全国特征包缺少文件头。");
  }
}

// Compatibility reader for small fixtures and tooling. The worker uses the
// record visitor above so national fingerprints never accumulate in memory.
export async function readGzipNationalBundle(
  response: Response,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<FingerprintBundle> {
  const authors: FingerprintMap = {};
  const meta: Record<string, AuthorMeta> = {};
  let sourceCapBytes = 0;
  await readNationalRecords(response, signal, onProgress, (header) => {
    sourceCapBytes = header.sourceCapBytes;
  }, (record) => {
    if (record.kind === "author") {
      authors[record.author] = record.value;
      if (record.meta) meta[record.author] = record.meta;
    } else meta[record.author] = record.value;
  });
  return { authors, meta, sourceCapBytes };
}
