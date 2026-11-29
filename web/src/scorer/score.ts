/** Arithmetic parity with `style_match_v3.prepare/components/rank`. */

import type { Counter, Profiles } from "./extract";

export interface AuthorFingerprint {
  g: Counter;
  l: Counter;
  n: Counter;
  p: Profiles;
  size: number;
  files?: Array<{ task: string; source: string; path: string; size: number }>;
}

export type FingerprintMap = Record<string, AuthorFingerprint>;

export interface Components {
  profile: number;
  grams: number;
  lexical: number;
  names: number;
}

export interface RankedAuthor {
  author: string;
  score: number;
  components: Components;
}

export const DEFAULT_WEIGHTS: Components = {
  profile: 0.5,
  grams: 0.4,
  lexical: 0.05,
  names: 0.05,
};

export type Channel = "g" | "l" | "n";

export function profileScore(a: Profiles, b: Profiles): number {
  let numerator = 0;
  let denominator = 0;
  for (const key of Object.keys(a)) {
    const x = a[key];
    const y = b[key];
    if (!y) {
      continue;
    }
    const nx = sumValues(x);
    const ny = sumValues(y);
    const smallest = Math.min(nx, ny);
    const evidence = Math.sqrt(smallest / (smallest + 4));
    const states = new Set([...Object.keys(x), ...Object.keys(y)]);
    let distance = 0;
    for (const state of states) {
      distance += Math.abs((x[state] ?? 0) / nx - (y[state] ?? 0) / ny);
    }
    distance /= 2;
    numerator += evidence * (1 - distance);
    denominator += evidence;
  }
  if (!denominator) {
    return 0;
  }
  const confidence = Math.min(1, denominator / 12);
  return 0.5 + (numerator / denominator - 0.5) * confidence;
}

function sumValues(counter: Counter): number {
  let total = 0;
  for (const value of Object.values(counter)) {
    total += value;
  }
  return total;
}

const CHANNELS: Channel[] = ["g", "l", "n"];

export function vectorize(
  counter: Counter,
  idf: Record<string, number>,
  unseenIdf: number,
): Counter {
  const values: Counter = {};
  for (const [key, count] of Object.entries(counter)) {
    if (count > 0) {
      values[key] = (1 + Math.log(count)) * (idf[key] ?? unseenIdf);
    }
  }
  let norm = 0;
  for (const value of Object.values(values)) {
    norm += value * value;
  }
  norm = Math.sqrt(norm);
  if (!norm) {
    return {};
  }
  for (const key of Object.keys(values)) {
    values[key] /= norm;
  }
  return values;
}

export function cosine(a: Counter, b: Counter): number {
  let total = 0;
  const [small, large] = Object.keys(a).length > Object.keys(b).length ? [b, a] : [a, b];
  for (const [key, value] of Object.entries(small)) {
    total += value * (large[key] ?? 0);
  }
  return total;
}

export interface QueryFeatures {
  g: Counter;
  l: Counter;
  n: Counter;
  p: Profiles;
}

export interface ScoringStatistics {
  authorCount: number;
  idf: Record<Channel, Counter>;
}

export function statistics(authors: FingerprintMap): ScoringStatistics {
  const authorCount = Object.keys(authors).length;
  const idf = {} as Record<Channel, Counter>;
  for (const channel of CHANNELS) {
    const counts: Counter = {};
    for (const fingerprint of Object.values(authors)) {
      for (const key of Object.keys(fingerprint[channel])) increment(counts, key);
    }
    for (const key of Object.keys(counts)) {
      counts[key] = 1 + Math.log((authorCount + 1) / (counts[key] + 1));
    }
    idf[channel] = counts;
  }
  return { authorCount, idf };
}

export function createScorer(model: ScoringStatistics, query: QueryFeatures) {
  const unseen = 1 + Math.log(model.authorCount + 1);
  const vectors = {
    g: vectorize(query.g, model.idf.g, unseen),
    l: vectorize(query.l, model.idf.l, unseen),
    n: vectorize(query.n, model.idf.n, unseen),
  };
  return (author: string, fingerprint: AuthorFingerprint): RankedAuthor => {
    const components: Components = {
      profile: profileScore(query.p, fingerprint.p),
      grams: cosine(vectors.g, vectorize(fingerprint.g, model.idf.g, unseen)),
      lexical: cosine(vectors.l, vectorize(fingerprint.l, model.idf.l, unseen)),
      names: cosine(vectors.n, vectorize(fingerprint.n, model.idf.n, unseen)),
    };
    const score = DEFAULT_WEIGHTS.profile * components.profile +
      DEFAULT_WEIGHTS.grams * components.grams +
      DEFAULT_WEIGHTS.lexical * components.lexical +
      DEFAULT_WEIGHTS.names * components.names;
    return { author, score, components };
  };
}

export function compareRanks(left: RankedAuthor, right: RankedAuthor): number {
  return right.score - left.score ||
    (left.author < right.author ? -1 : left.author > right.author ? 1 : 0);
}

export function keepTop(rows: RankedAuthor[], row: RankedAuthor, limit: number): void {
  rows.push(row);
  rows.sort(compareRanks);
  if (rows.length > limit) rows.pop();
}

export function rank(authors: FingerprintMap, query: QueryFeatures, limit = Infinity): RankedAuthor[] {
  const score = createScorer(statistics(authors), query);
  const rows: RankedAuthor[] = [];
  for (const [author, fingerprint] of Object.entries(authors)) {
    if (limit === Infinity) rows.push(score(author, fingerprint));
    else keepTop(rows, score(author, fingerprint), limit);
  }
  return rows.sort(compareRanks);
}

function increment(counter: Counter, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}
