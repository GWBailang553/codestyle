import { NATIONAL_CODE, type AuthorMeta } from "../data/types";
import type { FingerprintBundle } from "./protocol";
import type { FingerprintMap } from "./score";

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

interface NationalHeader {
  dataset: string;
  province: string;
  version: string;
  sourceCapBytes: number;
  format: "national-records-v1";
}

type NationalRecord =
  | { kind: "author"; author: string; value: FingerprintMap[string] }
  | { kind: "meta"; author: string; value: AuthorMeta };

export async function readGzipNationalBundle(
  response: Response,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<FingerprintBundle> {
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!response.body || typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器。");
  }
  const reader = decompress(
    progressStream(response.body, signal, onProgress, total),
  ).getReader();
  const decoder = new TextDecoder();
  const authors: FingerprintMap = {};
  const meta: Record<string, AuthorMeta> = {};
  let header: NationalHeader | null = null;
  let buffer = "";

  const consumeLine = (line: string): void => {
    if (!line.trim()) {
      return;
    }
    const parsed = JSON.parse(line) as NationalHeader | NationalRecord;
    if (header === null) {
      const candidate = parsed as Partial<NationalHeader>;
      if (
        candidate.format !== "national-records-v1" ||
        candidate.province !== NATIONAL_CODE
      ) {
        throw new Error("全国特征包格式不兼容。");
      }
      if (typeof candidate.sourceCapBytes !== "number") {
        throw new Error("全国特征包缺少截断长度。");
      }
      header = candidate as NationalHeader;
      return;
    }
    const record = parsed as NationalRecord;
    if (record.kind === "author") {
      authors[record.author] = record.value;
    } else if (record.kind === "meta") {
      meta[record.author] = record.value;
    } else {
      throw new Error("全国特征包包含未知记录。");
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        consumeLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    }
    buffer += decoder.decode();
    consumeLine(buffer);
  } finally {
    reader.releaseLock();
  }
  if (!header) {
    throw new Error("全国特征包缺少文件头。");
  }
  const resultHeader: NationalHeader = header;
  return {
    authors,
    meta,
    sourceCapBytes: resultHeader.sourceCapBytes,
  };
}
