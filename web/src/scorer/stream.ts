export async function readGzipJson<T>(
  response: Response,
  signal: AbortSignal,
  onProgress: (loaded: number, total: number) => void,
): Promise<T> {
  const total = Number(response.headers.get("content-length") ?? 0);
  if (!response.body || typeof DecompressionStream === "undefined") {
    throw new Error("当前浏览器不支持 gzip 解压，请升级浏览器。");
  }
  let loaded = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (signal.aborted) {
        const error = new DOMException("请求已取消", "AbortError");
        controller.error(error);
        void controller.terminate();
        return;
      }
      loaded += chunk.byteLength;
      onProgress(loaded, total);
      if (signal.aborted) {
        const error = new DOMException("请求已取消", "AbortError");
        controller.error(error);
        void controller.terminate();
        return;
      }
      controller.enqueue(chunk);
    },
  });
  const stream = response.body
    .pipeThrough(counter)
    .pipeThrough(
      new DecompressionStream("gzip") as unknown as ReadableWritablePair<
        Uint8Array,
        Uint8Array
      >,
    );
  return (await new Response(stream).json()) as T;
}
