import type { AuthorMeta } from "../data/types";
import type { FingerprintMap } from "./score";

export interface DatasetSource {
  dataset: string;
  version: string;
  sourceCapBytes: number;
  base: string;
}

export type WorkerRequest =
  | {
      type: "load";
      requestId: number;
      source: DatasetSource;
      province: string;
    }
  | {
      type: "score";
      requestId: number;
      source: DatasetSource;
      province: string;
      code: string;
    }
  | {
      type: "cancel";
      requestId: number;
    };

export type WorkerResponse =
  | {
      type: "progress";
      requestId: number;
      province: string;
      stage: "download" | "extract" | "score";
      loaded: number;
      total: number;
      source?: "network" | "memory" | "cache";
    }
  | {
      type: "loaded";
      requestId: number;
      dataset: string;
      province: string;
    }
  | {
      type: "result";
      requestId: number;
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
  | {
      type: "error";
      requestId: number;
      cancelled: boolean;
      message: string;
    };

export interface FingerprintBundle {
  authors: FingerprintMap;
  meta: Record<string, AuthorMeta>;
  sourceCapBytes: number;
}

export class RequestGate {
  private nextId = 1;
  private currentId = 0;

  start(): number {
    this.currentId = this.nextId++;
    return this.currentId;
  }

  cancel(): number | null {
    const current = this.currentId;
    this.currentId = 0;
    return current || null;
  }

  accepts(requestId: number): boolean {
    return requestId === this.currentId;
  }

  finish(requestId: number): void {
    if (this.accepts(requestId)) {
      this.currentId = 0;
    }
  }
}

export function isCancelledError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}
