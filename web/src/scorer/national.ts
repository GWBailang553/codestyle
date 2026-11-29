import type { AuthorMeta } from "../data/types";
import { NATIONAL_CODE } from "../data/types";
import { clearFingerprintMemory, withFingerprintResponse } from "./fingerprintLoader";
import type { DatasetSource } from "./protocol";
import { createScorer, keepTop, type QueryFeatures, type RankedAuthor } from "./score";
import { readNationalRecords } from "./stream";

/** Only global IDF, the current author, and the best ten survive each record. */
export async function streamNational(
  source: DatasetSource,
  controller: AbortController,
  onProgress: (loaded: number, total: number) => void,
  onSource?: (source: "network" | "memory" | "cache") => void,
  query?: QueryFeatures,
) {
  clearFingerprintMemory();
  return withFingerprintResponse(source, NATIONAL_CODE, controller, onProgress, async (response) => {
    const top: RankedAuthor[] = [];
    const meta: Record<string, AuthorMeta> = {};
    let score: ReturnType<typeof createScorer> | undefined;
    let candidateCount = 0;
    let expected = 0;
    await readNationalRecords(response, controller.signal, onProgress, (header) => {
      if (header.format !== "national-records-v2" || !header.idf ||
          !Number.isInteger(header.authorCount) || header.authorCount! < 0 ||
          header.dataset !== source.dataset || header.version !== source.version ||
          header.sourceCapBytes !== source.sourceCapBytes) {
        throw new Error("全国特征包需要更新，请重新生成数据并刷新页面。");
      }
      expected = header.authorCount!;
      if (query) score = createScorer({ authorCount: expected, idf: header.idf }, query);
    }, (record) => {
      if (record.kind !== "author") return;
      candidateCount++;
      if (!score) return;
      keepTop(top, score(record.author, record.value), 10);
      if (top.some((row) => row.author === record.author) && record.meta) {
        meta[record.author] = record.meta;
      }
      const retained = new Set(top.map((row) => row.author));
      for (const author of Object.keys(meta)) if (!retained.has(author)) delete meta[author];
    });
    if (candidateCount !== expected) throw new Error("全国特征包不完整，请重新生成数据。");
    return { top, meta, candidateCount };
  }, onSource);
}
