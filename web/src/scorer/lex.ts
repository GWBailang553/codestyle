/**
 * Tokeniser mirroring `style_match_v2.LEX` / `style_match_v3.TOKEN_RE`.
 *
 * Python uses a named backreference for C++ raw strings which JavaScript's
 * RegExp does not support, so raw strings are recognised by a hand-written
 * scanner before the regular-expression pass.
 */

export interface Token {
  value: string;
  start: number;
  end: number;
}

const RAW_STRING = /^R"([^ ()\\\t\r\n]{0,16})\(/;
const ESCAPED_DOUBLE = /^"(?:\\.|[^"\\])*"/;
const ESCAPED_SINGLE = /^'(?:\\.|[^'\\])*'/;
const LINE_COMMENT = /^\/\/[^\n]*/;
const BLOCK_COMMENT = /^\/\*[\s\S]*?\*\//;
const IDENTIFIER = /^[A-Za-z_]\w*/;
const NUMBER = /^\d+(?:\.\d+)?/;
// Alternation order must mirror Python's TOKEN_RE; `<<=` has to precede `<<`
// and `>>=` before `>>` for longest-match semantics.
const OPERATOR = /^(?:->\*|\.\.\.|<<=|>>=|!=|%=|&&|&=|\*=|\+\+|\+=|--|-=|->|\.\*|\/=|::|<<|<=|==|>=|>>|\^=|\|=|\|\|)/;
const OTHER = /^[^\s]/;

/**
 * Ordering matters: comments and literals are matched before identifiers and
 * operators so that e.g. `//` inside a string is never seen as a comment.
 */
export function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < code.length) {
    const rest = code.slice(index);
    const char = code[index];
    const previous = index;

    if (char === "R" && code[index + 1] === '"') {
      const head = RAW_STRING.exec(rest);
      if (head) {
        const delimiter = head[1];
        const close = `)${delimiter}"`;
        const closeAt = code.indexOf(close, index + head[0].length);
        if (closeAt !== -1) {
          const end = closeAt + close.length;
          tokens.push({ value: code.slice(index, end), start: index, end });
          index = end;
          continue;
        }
      }
    }

    for (const [pattern, kind] of [
      [ESCAPED_DOUBLE, "literal"],
      [ESCAPED_SINGLE, "literal"],
      [LINE_COMMENT, "comment"],
      [BLOCK_COMMENT, "comment"],
      [IDENTIFIER, "token"],
      [NUMBER, "token"],
      [OPERATOR, "token"],
      [OTHER, "token"],
    ] as const) {
      const match = pattern.exec(rest);
      if (!match) {
        continue;
      }
      const value = match[0];
      const end = index + value.length;
      if (kind !== "comment") {
        tokens.push({ value, start: index, end });
      }
      index = end;
      break;
    }

    if (index === previous) {
      // Python's `finditer` skips characters that no alternative matches
      // (whitespace being the common case); do the same instead of stalling.
      index += 1;
    }
  }
  return tokens;
}

export function collectPreprocessorLines(code: string): Set<number> {
  const lines = code.split(/\r\n|\n|\r/);
  const directives = new Set<number>();
  let continuing = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (continuing || /^\s*#/.test(line)) {
      directives.add(i);
      continuing = line.replace(/\s+$/, "").endsWith("\\");
    } else {
      continuing = false;
    }
  }
  return directives;
}

export function newlineOffsets(code: string): number[] {
  const offsets: number[] = [];
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) {
      offsets.push(i);
    }
  }
  return offsets;
}

export function lowerBound(values: number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (values[mid] < target) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}
