/**
 * Port of `style_match_v3.extract`, used both to fingerprint the corpus at
 * build time (verified against the Python reference) and to fingerprint queries
 * in the browser so that both sides use identical features.
 */

import {
  collectPreprocessorLines,
  lowerBound,
  newlineOffsets,
  tokenize,
} from "./lex";
import {
  CONTROL,
  OPS,
  PUNCTUATION,
  TYPE_IDENTIFIER_PREFIX,
  shape,
} from "./vocabulary";

export type Counter = Record<string, number>;
export type Profiles = Record<string, Counter>;

export interface Features {
  grams: Counter;
  lexical: Counter;
  names: Counter;
  profiles: Profiles;
  headers: Counter;
  size: number;
}

export const MAX_SOURCE_BYTES = 20000;

export function capSource(code: string): { code: string; truncated: boolean } {
  const encoded = new TextEncoder().encode(code);
  if (encoded.length <= MAX_SOURCE_BYTES) {
    return { code, truncated: false };
  }
  let end = MAX_SOURCE_BYTES;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return {
    code: new TextDecoder().decode(encoded.subarray(0, end)),
    truncated: true,
  };
}

function increment(counter: Counter, key: string): void {
  counter[key] = (counter[key] ?? 0) + 1;
}

function gap(text: string): string {
  if (text.includes("\n")) {
    return "NL";
  }
  if (text.includes("\t")) {
    return "TAB";
  }
  return text ? "SP" : "NONE";
}

function expandTabs(prefix: string, width = 4): number {
  let column = 0;
  for (const char of prefix) {
    if (char === "\t") {
      column += width - (column % width);
    } else {
      column += 1;
    }
  }
  return column;
}

export function extract(code: string): Features {
  const offsets = newlineOffsets(code);
  const directives = collectPreprocessorLines(code);
  const headers: Counter = {};
  const includePattern = /^\s*#\s*include\s*[<"]([^>"]+)/;
  const lines = code.split(/\r\n|\n|\r/);
  let previousLine = -1;

  for (let line = 0; line < lines.length; line += 1) {
    if (!directives.has(line)) {
      continue;
    }
    const match = includePattern.exec(lines[line]);
    if (match) {
      increment(headers, match[1]);
    }
  }

  // Mirror Python: drop tokens whose line belongs to a preprocessing directive.
  const kept = tokenize(code).filter((token) => {
    const line = lowerBound(offsets, token.start);
    return !directives.has(line);
  });

  const profiles: Profiles = {};
  const names: Counter = {};
  const normalized: string[] = [];
  const addProfile = (key: string, value: string): void => {
    profiles[key] ??= {};
    increment(profiles[key], value);
  };

  for (let i = 0; i < kept.length; i += 1) {
    const token = kept[i];
    const value = token.value.startsWith('"') || token.value.startsWith("'") || token.value.startsWith('R"')
      ? "STR"
      : token.value;
    const shaped = shape(value);
    if (shaped === "ID") {
      increment(names, token.value);
    }
    normalized.push(shaped);

    const line = lowerBound(offsets, token.start);
    if (line !== previousLine) {
      const lineStart = line === 0 ? 0 : offsets[line - 1] + 1;
      const prefix = code.slice(lineStart, token.start);
      if (!prefix.trim()) {
        addProfile("indent", prefix.includes("\t") ? "tab" : prefix ? "space" : "none");
        const width = expandTabs(prefix);
        if (width) {
          addProfile("indent_unit", String(width % 4));
        }
      }
      previousLine = line;
    }

    if (i === 0) {
      continue;
    }
    const previous = kept[i - 1];
    const previousShaped = normalized[i - 1];
    const between = code.slice(previous.end, token.start);
    const spacing = gap(between);

    if (OPS.has(token.value) || PUNCTUATION.has(token.value)) {
      addProfile(`before:${token.value}`, spacing);
    }
    if (OPS.has(previous.value) || PUNCTUATION.has(previous.value)) {
      addProfile(`after:${previous.value}`, spacing);
    }
    if (CONTROL.has(previous.value) || CONTROL.has(token.value)) {
      addProfile(`control:${previousShaped}:${shaped}`, spacing);
    }
    if (previousShaped === "ID" && shaped === "(") {
      addProfile("call_paren", spacing);
    }
    if (TYPE_IDENTIFIER_PREFIX.has(previousShaped) && shaped === "ID") {
      addProfile("type_identifier", spacing);
    }
    if (token.value === "," && i + 1 < kept.length) {
      addProfile(
        "comma_pair",
        `${spacing}/${gap(code.slice(token.end, kept[i + 1].start))}`,
      );
    }
    if (OPS.has(token.value)) {
      const second = i + 1 < kept.length ? gap(code.slice(token.end, kept[i + 1].start)) : "NONE";
      addProfile(`operator_pair:${token.value}`, `${spacing}/${second}`);
    }
  }

  const sequence: string[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    if (i > 0) {
      sequence.push(`@${gap(code.slice(kept[i - 1].end, kept[i].start))}`);
    }
    sequence.push(normalized[i]);
  }

  const grams: Counter = {};
  for (const width of [3, 5]) {
    for (let i = 0; i + width <= sequence.length; i += 1) {
      increment(grams, sequence.slice(i, i + width).join(" "));
    }
  }

  const lexical: Counter = {};
  for (const width of [2, 3]) {
    for (let i = 0; i + width <= normalized.length; i += 1) {
      increment(lexical, normalized.slice(i, i + width).join(" "));
    }
  }

  const orderedProfiles: Profiles = {};
  for (const key of Object.keys(profiles).sort()) {
    orderedProfiles[key] = profiles[key];
  }

  return {
    grams,
    lexical,
    names,
    profiles: orderedProfiles,
    headers,
    size: kept.length,
  };
}
