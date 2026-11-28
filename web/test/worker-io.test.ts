import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { isCancelledError } from "../src/scorer/protocol";
import { readGzipJson } from "../src/scorer/stream";

function gzipResponse(value: unknown): Response {
  const body = gzipSync(Buffer.from(JSON.stringify(value)));
  return new Response(body, {
    headers: { "content-length": String(body.byteLength) },
  });
}

describe("worker stream I/O", () => {
  it("streams download progress and parses gzip JSON", async () => {
    const progress = vi.fn();
    const signal = new AbortController().signal;
    const payload = await readGzipJson<{ ok: boolean }>(
      gzipResponse({ ok: true }),
      signal,
      progress,
    );

    expect(payload).toEqual({ ok: true });
    expect(progress).toHaveBeenCalled();
    const [loaded, total] = progress.mock.calls.at(-1)!;
    expect(loaded).toBe(total);
    expect(total).toBeGreaterThan(0);
  });

  it("propagates cancellation while reading a response", async () => {
    const controller = new AbortController();
    const response = gzipResponse({ ok: true });
    const result = readGzipJson(response, controller.signal, () => {
      controller.abort();
    });

    await expect(result).rejects.toSatisfy(isCancelledError);
  });

  it("rejects a non-gzip response", async () => {
    const response = new Response("not gzip", {
      headers: { "content-length": "8" },
    });
    await expect(
      readGzipJson(response, new AbortController().signal, () => {}),
    ).rejects.toBeDefined();
  });
});
