import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { isCancelledError } from "../src/scorer/protocol";
import { readGzipJson, readGzipNationalBundle, readNationalRecords } from "../src/scorer/stream";

function gzipResponse(value: unknown): Response {
  const body = gzipSync(Buffer.from(JSON.stringify(value)));
  return new Response(body, {
    headers: { "content-length": String(body.byteLength) },
  });
}

function nationalGzipResponse(lines: unknown[]): Response {
  const body = gzipSync(
    Buffer.from(lines.map((line) => JSON.stringify(line)).join("\n") + "\n"),
  );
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

  it("merges national author and metadata records", async () => {
    const progress = vi.fn();
    const response = nationalGzipResponse([
      {
        dataset: "CSP-S2026",
        province: "NATIONAL",
        version: "v3.2",
        sourceCapBytes: 20000,
        format: "national-records-v1",
      },
      {
        kind: "author",
        author: "BJ-S00001",
        value: {
          g: { "int main (": 1 },
          l: {},
          n: {},
          p: {},
          size: 10,
        },
      },
      {
        kind: "meta",
        author: "BJ-S00001",
        value: {
          id: "BJ-S00001",
          province: "BJ",
          name: "测试甲",
          school: "示例中学",
          oierdbId: null,
          oierdbLink: null,
          score: null,
          tasks: ["subway"],
          sourceCount: 1,
        },
      },
    ]);

    const bundle = await readGzipNationalBundle(
      response,
      new AbortController().signal,
      progress,
    );

    expect(Object.keys(bundle.authors)).toEqual(["BJ-S00001"]);
    expect(bundle.meta["BJ-S00001"].province).toBe("BJ");
    expect(bundle.sourceCapBytes).toBe(20000);
    expect(progress).toHaveBeenCalled();
  });

  it("stops between author records when scoring is cancelled", async () => {
    const controller = new AbortController();
    const visit = vi.fn(() => controller.abort());
    const response = nationalGzipResponse([
      { province: "NATIONAL", sourceCapBytes: 20000, format: "national-records-v2" },
      ...Array.from({ length: 300 }, (_, i) => ({
        kind: "author", author: String(i), value: { g: {}, l: {}, n: {}, p: {}, size: 0 },
      })),
    ]);
    await expect(readNationalRecords(response, controller.signal, () => {}, () => {}, visit))
      .rejects.toSatisfy(isCancelledError);
    expect(visit).toHaveBeenCalledOnce();
  });

  it("rejects an incompatible national header", async () => {
    const response = nationalGzipResponse([
      {
        dataset: "CSP-S2026",
        province: "NATIONAL",
        version: "v3.2",
        sourceCapBytes: 20000,
        format: "wrong",
      },
    ]);

    await expect(
      readGzipNationalBundle(
        response,
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow(/格式不兼容/);
  });
});
