/// <reference lib="webworker" />

import { NATIONAL_CODE } from "../data/types";
import { streamNational } from "./national";

import { capSource, extract } from "./extract";
import { loadFingerprints } from "./fingerprintLoader";
import { rank } from "./score";
import {
  isCancelledError,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol";

interface ActiveRequest {
  controller: AbortController;
}

const active = new Map<number, ActiveRequest>();

function post(message: WorkerResponse): void {
  self.postMessage(message);
}

function reportProgress(
  requestId: number,
  province: string,
  stage: "download" | "extract" | "score",
  loaded: number,
  total: number,
  source?: "network" | "memory" | "cache",
): void {
  post({ type: "progress", requestId, province, stage, loaded, total, source });
}

async function run(
  requestId: number,
  province: string,
  work: (
    controller: AbortController,
    onProgress: (loaded: number, total: number) => void,
    onSource: (source: "network" | "memory" | "cache") => void,
  ) => Promise<void>,
): Promise<void> {
  active.get(requestId)?.controller.abort();
  const controller = new AbortController();
  active.set(requestId, { controller });
  try {
    let source: "network" | "memory" | "cache" | undefined;
    await work(controller, (loaded, total) => {
      reportProgress(requestId, province, "download", loaded, total, source);
    }, (nextSource) => {
      source = nextSource;
    });
  } catch (error) {
    post({
      type: "error",
      requestId,
      cancelled: controller.signal.aborted || isCancelledError(error),
      message: error instanceof Error ? error.message : String(error),
    });
  } finally {
    active.delete(requestId);
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === "cancel") {
    active.get(request.requestId)?.controller.abort();
    return;
  }
  if (request.type === "load") {
    void run(request.requestId, request.province, async (controller, progress, setSource) => {
      if (request.province === NATIONAL_CODE) {
        await streamNational(request.source, controller, progress, setSource);
      } else {
        await loadFingerprints(request.source, request.province, controller, progress, setSource);
      }
      post({
        type: "loaded",
        requestId: request.requestId,
        dataset: request.source.dataset,
        province: request.province,
      });
    });
    return;
  }

  void run(request.requestId, request.province, async (controller, progress, setSource) => {
    const { code: capped, truncated } = capSource(request.code);
    if (request.province === NATIONAL_CODE) {
      reportProgress(request.requestId, request.province, "extract", 0, 0);
      const features = extract(capped);
      const result = await streamNational(request.source, controller, progress, setSource, {
        g: features.grams, l: features.lexical, n: features.names, p: features.profiles,
      });
      post({ type: "result", requestId: request.requestId, dataset: request.source.dataset,
        province: request.province, ...result,
        top: result.top.map((row) => ({ ...row, components: { ...row.components } })),
        truncated, bytes: capped.length });
      return;
    }
    const bundle = await loadFingerprints(
      request.source,
      request.province,
      controller,
      progress,
      setSource,
    );
    if (controller.signal.aborted) {
      throw new DOMException("请求已取消", "AbortError");
    }
    reportProgress(request.requestId, request.province, "extract", 0, 0);
    const features = extract(capped);
    if (controller.signal.aborted) {
      throw new DOMException("请求已取消", "AbortError");
    }
    const authors = bundle.authors;
    reportProgress(
      request.requestId,
      request.province,
      "score",
      0,
      Object.keys(authors).length,
    );
    const rows = rank(authors, {
      g: features.grams,
      l: features.lexical,
      n: features.names,
      p: features.profiles,
    }, 10);
    if (controller.signal.aborted) {
      throw new DOMException("请求已取消", "AbortError");
    }
    post({
      type: "result",
      requestId: request.requestId,
      dataset: request.source.dataset,
      province: request.province,
      candidateCount: Object.keys(authors).length,
      top: rows.slice(0, 10).map((row) => ({
        author: row.author,
        score: row.score,
        components: { ...row.components },
      })),
      meta: bundle.meta,
      truncated,
      bytes: capped.length,
    });
  });
};
