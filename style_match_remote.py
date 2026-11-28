#!/usr/bin/env python3
"""Dependency-free author-style similarity scorer for contest C++ sources."""

from __future__ import annotations

import argparse
import math
import re
from collections import Counter
from pathlib import Path


KEYWORDS = {
    "alignas", "alignof", "and", "and_eq", "asm", "auto", "bitand", "bitor",
    "bool", "break", "case", "catch", "char", "char16_t", "char32_t", "class",
    "compl", "const", "constexpr", "const_cast", "continue", "decltype",
    "default", "delete", "do", "double", "dynamic_cast", "else", "enum",
    "explicit", "export", "extern", "false", "float", "for", "friend", "goto",
    "if", "inline", "int", "long", "mutable", "namespace", "new", "noexcept",
    "not", "not_eq", "nullptr", "operator", "or", "or_eq", "private",
    "protected", "public", "register", "reinterpret_cast", "return", "short",
    "signed", "sizeof", "static", "static_assert", "static_cast", "struct",
    "switch", "template", "this", "thread_local", "throw", "true", "try",
    "typedef", "typeid", "typename", "union", "unsigned", "using", "virtual",
    "void", "volatile", "wchar_t", "while", "xor", "xor_eq",
    "cin", "cout", "cerr", "endl", "scanf", "printf", "freopen", "fclose",
    "stdin", "stdout", "stderr", "vector", "pair", "map", "set", "queue",
    "stack", "deque", "string", "sort", "max", "min", "swap", "memset",
    "push_back", "size", "first", "second", "main", "std",
}

IDENT_RE = re.compile(r"[A-Za-z_]\w*")
NUMBER_RE = re.compile(r"(?<![\w.])(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fFlLuU]*")
STRING_RE = re.compile(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'')
COMMENT_RE = re.compile(r"//[^\n]*|/\*.*?\*/", re.S)


def strip_comments_and_strings(code: str) -> tuple[str, int, int]:
    line_comments = len(re.findall(r"//[^\n]*", code))
    block_comments = len(re.findall(r"/\*.*?\*/", code, re.S))
    code = COMMENT_RE.sub(" ", code)
    code = STRING_RE.sub('""', code)
    return code, line_comments, block_comments


def normalize_identifiers(code: str, keep_style_names: bool) -> str:
    def repl(match: re.Match[str]) -> str:
        name = match.group(0)
        if name in KEYWORDS:
            return name
        return f"I{len(name)}" if keep_style_names else "I"

    return IDENT_RE.sub(repl, code)


def ratio(a: float, b: float) -> float:
    return float(a) / float(b) if b else 0.0


def extract_features(code: str) -> dict[str, float]:
    # A few uploaded files are ~100 KB of pathological/generated content.
    # Sampling keeps every normal contest source intact and bounds regex cost.
    if len(code) > 20000:
        code = code[:20000]
    raw = code
    lines = raw.splitlines()
    nonempty = [line for line in lines if line.strip()]
    code_no_comments, line_comments, block_comments = strip_comments_and_strings(raw)
    n_lines = max(len(lines), 1)
    n_nonempty = max(len(nonempty), 1)
    n_semicolons = code_no_comments.count(";")
    n_braces = code_no_comments.count("{")
    n_parens = code_no_comments.count("(")

    indent_lines = [line for line in nonempty if line[:1] in " \t"]
    tab_indent = sum(line.startswith("\t") for line in indent_lines)
    space_indent = sum(line.startswith(" ") for line in indent_lines)
    four_indent = sum(
        len(line) - len(line.lstrip(" ")) in (4, 8, 12, 16, 20, 24, 28, 32)
        and line.startswith(" ") for line in indent_lines
    )
    all_indents = [m.group(0) for line in nonempty if (m := re.match(r"[ \t]+", line))]
    tabs = sum("\t" in x for x in all_indents)
    mixed = sum("\t" in x and " " in x for x in all_indents)

    identifiers = IDENT_RE.findall(code_no_comments)
    custom_ids = [x for x in identifiers if x not in KEYWORDS]
    id_lengths = [len(x) for x in custom_ids]
    upper_ids = sum(x.isupper() for x in custom_ids)
    lower_ids = sum(x.islower() for x in custom_ids)
    single_ids = sum(len(x) == 1 for x in custom_ids)
    snake_ids = sum("_" in x for x in custom_ids)
    camel_ids = sum(bool(re.search(r"[a-z][A-Z]", x)) for x in custom_ids)
    numeric_ids = sum(bool(re.search(r"\d", x)) for x in custom_ids)

    func_names = []
    for line in code_no_comments.splitlines():
        if "(" not in line or ")" not in line:
            continue
        if not (line.rstrip().endswith("{") or line.rstrip().endswith(")")):
            continue
        before = line.split("(", 1)[0].strip()
        match = re.search(r"([A-Za-z_]\w*)\s*$", before)
        if match:
            name = match.group(1)
            if name not in KEYWORDS and name not in {"if", "for", "while", "switch", "catch"}:
                func_names.append(name)

    assignments = len(re.findall(r"(?<![=!<>])=(?!=)", code_no_comments))
    commas = code_no_comments.count(",")
    comma_space = len(re.findall(r",\s", code_no_comments))
    semicolon_space = len(re.findall(r";\s", code_no_comments))
    if_space = len(re.findall(r"\bif\s+\(", code_no_comments))
    if_nospace = len(re.findall(r"\bif\(", code_no_comments))
    for_space = len(re.findall(r"\bfor\s+\(", code_no_comments))
    for_nospace = len(re.findall(r"\bfor\(", code_no_comments))
    while_space = len(re.findall(r"\bwhile\s+\(", code_no_comments))
    while_nospace = len(re.findall(r"\bwhile\(", code_no_comments))
    brace_same = len(re.findall(r"\)\s*\{", code_no_comments))
    brace_next = len(re.findall(r"\)\s*\n\s*\{", code_no_comments))
    control_braces = len(
        re.findall(r"\b(?:if|for|while|switch)\s*\([^)]*\)\s*\{", code_no_comments)
    )
    control_no_brace = len(
        re.findall(r"\b(?:if|for|while)\s*\([^)]*\)\s*(?!\{)[^\n;{}]+;", code_no_comments)
    )
    trailing_ws = sum(line.endswith((" ", "\t")) for line in lines)
    blank_lines = sum(not line.strip() for line in lines)
    long_lines = sum(len(line) > 120 for line in lines)
    very_long_lines = sum(len(line) > 200 for line in lines)
    line_lengths = [len(line) for line in lines]
    compact_lines = sum(
        len(re.findall(r"[;{}]", line)) >= 2 and bool(line.strip()) for line in lines
    )

    return {
        "tab_indent_ratio": ratio(tabs, len(all_indents)),
        "space_indent_ratio": ratio(space_indent, len(indent_lines)),
        "four_space_indent_ratio": ratio(four_indent, len(indent_lines)),
        "mixed_indent_ratio": ratio(mixed, len(all_indents)),
        "indent_line_ratio": ratio(len(indent_lines), n_nonempty),
        "blank_line_ratio": ratio(blank_lines, n_lines),
        "trailing_ws_ratio": ratio(trailing_ws, n_lines),
        "crlf": float("\r\n" in raw),
        "final_newline": float(raw.endswith("\n")),
        "long_line_ratio": ratio(long_lines, n_lines),
        "very_long_line_ratio": ratio(very_long_lines, n_lines),
        "avg_line_len": ratio(sum(line_lengths), n_lines),
        "max_line_len": float(max(line_lengths, default=0)),
        "compact_line_ratio": ratio(compact_lines, n_lines),
        "semicolons_per_line": ratio(n_semicolons, n_nonempty),
        "braces_per_line": ratio(n_braces, n_nonempty),
        "parens_per_line": ratio(n_parens, n_nonempty),
        "chars_per_line": ratio(len(code_no_comments), n_nonempty),
        "comma_space_ratio": ratio(comma_space, commas),
        "semicolon_space_ratio": ratio(semicolon_space, n_semicolons),
        "assign_space_ratio": ratio(len(re.findall(r"\s=\s", code_no_comments)), assignments),
        "if_space_ratio": ratio(if_space, if_space + if_nospace),
        "for_space_ratio": ratio(for_space, for_space + for_nospace),
        "while_space_ratio": ratio(while_space, while_space + while_nospace),
        "same_line_brace_ratio": ratio(brace_same, brace_same + brace_next),
        "control_brace_ratio": ratio(control_braces, control_braces + control_no_brace),
        "brace_density": ratio(n_braces, n_semicolons),
        "include_no_space": float(bool(re.search(r"#\s*include\s*<", raw))),
        "include_bits": float("bits/stdc++.h" in raw),
        "using_namespace_std": float("using namespace std" in code_no_comments),
        "typedef_long_long": float("typedef long long" in code_no_comments),
        "using_ll": float(bool(re.search(r"using\s+ll\s*=", code_no_comments))),
        "define_int_long_long": float(
            bool(re.search(r"#\s*define\s+int\s+long\s+long", raw))
        ),
        "define_ll": float(bool(re.search(r"#\s*define\s+ll\s+long\s+long", raw))),
        "scanf_ratio": ratio(len(re.findall(r"\bscanf\s*\(", code_no_comments)), n_nonempty),
        "printf_ratio": ratio(len(re.findall(r"\bprintf\s*\(", code_no_comments)), n_nonempty),
        "cin_ratio": ratio(len(re.findall(r"\bcin\s*>>", code_no_comments)), n_nonempty),
        "cout_ratio": ratio(len(re.findall(r"\bcout\s*<<", code_no_comments)), n_nonempty),
        "freopen_ratio": ratio(len(re.findall(r"\bfreopen\s*\(", code_no_comments)), n_nonempty),
        "fclose_ratio": ratio(len(re.findall(r"\bfclose\s*\(", code_no_comments)), n_nonempty),
        "endl_ratio": ratio(len(re.findall(r"\bendl\b", code_no_comments)), n_nonempty),
        "ios_sync": float(bool(re.search(r"sync_with_stdio", code_no_comments))),
        "signed_main": float(bool(re.search(r"\bsigned\s+main\s*\(", code_no_comments))),
        "return_zero": float(bool(re.search(r"return\s+0\s*;", code_no_comments))),
        "range_for_ratio": ratio(
            len(re.findall(r"\bfor\s*\([^;]*:[^;]*\)", code_no_comments)), n_nonempty
        ),
        "while_ratio": ratio(len(re.findall(r"\bwhile\s*\(", code_no_comments)), n_nonempty),
        "increment_prefix_ratio": ratio(
            len(re.findall(r"\+\+\s*[A-Za-z_]\w*", code_no_comments)),
            code_no_comments.count("++") + code_no_comments.count("--"),
        ),
        "comment_line_ratio": ratio(line_comments, n_lines),
        "block_comment_ratio": ratio(block_comments, n_lines),
        "function_per_100_lines": ratio(len(func_names) * 100, n_lines),
        "struct_per_100_lines": ratio(
            len(re.findall(r"\bstruct\s+[A-Za-z_]\w*", code_no_comments)) * 100, n_lines
        ),
        "vector_ratio": ratio(len(re.findall(r"\bvector\s*<", code_no_comments)), n_nonempty),
        "pair_ratio": ratio(len(re.findall(r"\bpair\s*<", code_no_comments)), n_nonempty),
        "memset_ratio": ratio(len(re.findall(r"\bmemset\s*\(", code_no_comments)), n_nonempty),
        "single_char_id_ratio": ratio(single_ids, len(custom_ids)),
        "upper_id_ratio": ratio(upper_ids, len(custom_ids)),
        "lower_id_ratio": ratio(lower_ids, len(custom_ids)),
        "snake_id_ratio": ratio(snake_ids, len(custom_ids)),
        "camel_id_ratio": ratio(camel_ids, len(custom_ids)),
        "numeric_id_ratio": ratio(numeric_ids, len(custom_ids)),
        "avg_id_len": ratio(sum(id_lengths), len(id_lengths)),
        "function_name_len": ratio(sum(map(len, func_names)), len(func_names)),
        "global_decl_ratio": ratio(
            len(re.findall(
                r"(?m)^(?:const\s+)?(?:int|long|ll|double|char|bool|string|vector|pair|struct)\b[^;{}]*;",
                code_no_comments,
            )),
            n_nonempty,
        ),
        "namespace_ratio": ratio(
            len(re.findall(r"\bnamespace\s+", code_no_comments)), n_nonempty
        ),
        "semicolon_per_brace": ratio(n_semicolons, n_braces),
        "comma_per_semicolon": ratio(commas, n_semicolons),
        "paren_per_semicolon": ratio(n_parens, n_semicolons),
    }


def normalized_views(code: str) -> tuple[str, str]:
    if len(code) > 20000:
        code = code[:20000]
    code_no_comments, _, _ = strip_comments_and_strings(code)
    char_view = NUMBER_RE.sub("N", normalize_identifiers(code_no_comments, False))
    char_view = char_view.replace("\r\n", "\n")

    token_view = NUMBER_RE.sub("N", normalize_identifiers(code_no_comments, True))
    token_view = re.sub(r"([{}()\[\];,.:?+\-*/%<>=!&|^~])", r" \1 ", token_view)
    token_view = re.sub(r"\s+", " ", token_view).strip()
    return char_view, token_view


def aggregate(vectors: list[dict[str, float]], weights: list[float] | None = None) -> dict[str, float]:
    if not vectors:
        return {}
    weights = weights or [1.0] * len(vectors)
    total = sum(weights)
    return {
        key: sum(vector[key] * weight for vector, weight in zip(vectors, weights)) / total
        for key in vectors[0]
    }


def cosine_from_counters(a: Counter, b: Counter) -> float:
    if not a or not b:
        return 0.0
    if len(a) > len(b):
        a, b = b, a
    dot = sum(value * b.get(key, 0) for key, value in a.items())
    na = math.sqrt(sum(value * value for value in a.values()))
    nb = math.sqrt(sum(value * value for value in b.values()))
    return dot / (na * nb) if na and nb else 0.0


def combined_counter(views: list[str], n: int, token_mode: bool = False) -> Counter:
    total: Counter = Counter()
    for view in views:
        if token_mode:
            tokens = view.split()
            total.update(
                tuple(tokens[i:i + n]) for i in range(max(0, len(tokens) - n + 1))
            )
        else:
            total.update(view[i:i + n] for i in range(max(0, len(view) - n + 1)))
    return total


def percentile(values: list[float], p: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    pos = (len(ordered) - 1) * p
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return ordered[lo]
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (pos - lo)


def load_authors(
    root: Path, year: str, author_prefix: str, author_glob: str | None = None
) -> dict[str, list[Path]]:
    result = {}
    pattern = author_glob or f"{author_prefix}*"
    for author_dir in sorted((root / year).glob(pattern)):
        if not author_dir.is_dir():
            continue
        files = sorted(author_dir.rglob("*.cpp"))
        if len(files) >= 2:
            result[author_dir.name] = files
    return result


def main() -> None:
    parser = argparse.ArgumentParser(epilog='Default engine: v3. Use --engine legacy or --engine v2 for historical scorers; see README.md.')
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent / "data")
    parser.add_argument("--target-root", type=Path, default=None)
    parser.add_argument("--target", type=str, required=True)
    parser.add_argument("--years", default="2024,2025")
    parser.add_argument("--author-prefix", default="BJ-S")
    parser.add_argument("--author-glob", default=None)
    parser.add_argument("--dataset-label", default="")
    parser.add_argument("--top", type=int, default=30)
    args = parser.parse_args()

    target_root = args.target_root or args.root
    target_files = sorted((target_root / args.target).rglob("*.cpp"))
    if not target_files:
        raise SystemExit(f"no target .cpp files under {target_root / args.target}")

    target_features = []
    target_chars = []
    target_tokens = []
    for path in target_files:
        code = path.read_text(encoding="utf-8", errors="ignore")
        target_features.append(extract_features(code))
        char_view, token_view = normalized_views(code)
        target_chars.append(char_view)
        target_tokens.append(token_view)
    target_feat = aggregate(target_features)

    years = [year.strip() for year in args.years.split(",") if year.strip()]
    authors = {}
    for year in years:
        authors.update(
            {
                f"{args.dataset_label}{year}/{name}": files
                for name, files in load_authors(
                    args.root, year, args.author_prefix, args.author_glob
                ).items()
            }
        )

    author_features = {}
    author_chars = {}
    author_tokens = {}
    for key, files in authors.items():
        feats = []
        chars = []
        tokens = []
        for path in files:
            code = path.read_text(encoding="utf-8", errors="ignore")
            feats.append(extract_features(code))
            char_view, token_view = normalized_views(code)
            chars.append(char_view)
            tokens.append(token_view)
        author_features[key] = aggregate(feats)
        author_chars[key] = chars
        author_tokens[key] = tokens

    keys = list(authors)
    scales = {}
    for name in target_feat:
        values = [author_features[key][name] for key in keys]
        q25, q75 = percentile(values, 0.25), percentile(values, 0.75)
        scales[name] = (q75 - q25) / 1.349 if q75 > q25 else 0.0

    style_scores = {}
    style_details = {}
    for key in keys:
        diffs = []
        details = []
        for name, target_value in target_feat.items():
            scale = scales[name]
            if scale <= 1e-9:
                continue
            z = min(abs(target_value - author_features[key][name]) / scale, 5.0)
            diffs.append(z)
            details.append((name, target_value, author_features[key][name], z))
        mean_z = sum(diffs) / len(diffs) if diffs else 99.0
        style_scores[key] = math.exp(-mean_z / 2.5)
        style_details[key] = sorted(details, key=lambda item: item[3])

    target_char_counter = combined_counter(target_chars, 3)
    target_token_counter = combined_counter(target_tokens, 2, token_mode=True)
    rows = []
    for key in keys:
        char_score = cosine_from_counters(
            target_char_counter, combined_counter(author_chars[key], 3)
        )
        token_score = cosine_from_counters(
            target_token_counter, combined_counter(author_tokens[key], 2, token_mode=True)
        )
        final = 0.50 * style_scores[key] + 0.30 * token_score + 0.20 * char_score
        rows.append((final, style_scores[key], token_score, char_score, key))
    rows.sort(reverse=True)

    print(f"target: {target_root / args.target} ({len(target_files)} files)")
    print(f"candidates: {len(keys)} authors with >=2 cpp files")
    print(
        f"dataset: label={args.dataset_label!r} years={years} "
        f"author_prefix={args.author_prefix!r} author_glob={args.author_glob!r}"
    )
    print("score = 0.50*style + 0.30*token-bigram + 0.20*char-trigram")
    print()
    print(f"{'rank':>4}  {'year/id':<16} {'final':>7} {'style':>7} {'token':>7} {'char':>7}")
    for rank, (final, style, token, char, key) in enumerate(rows[:args.top], 1):
        print(f"{rank:4d}  {key:<16} {final:7.4f} {style:7.4f} {token:7.4f} {char:7.4f}")

    print("\nClosest style dimensions for the top candidate:")
    top_key = rows[0][-1]
    for name, target_value, candidate_value, z in style_details[top_key][:15]:
        print(
            f"  {name:<30} target={target_value:8.4f} "
            f"candidate={candidate_value:8.4f} z={z:5.2f}"
        )

    print("\nPer-year leaders:")
    for year in years:
        prefix = f"{args.dataset_label}{year}/"
        year_rows = [row for row in rows if row[-1].startswith(prefix)]
        print(
            f"  {year}: "
            + ", ".join(f"{row[-1].split('/')[-1]} ({row[0]:.4f})" for row in year_rows[:5])
        )


if __name__ == "__main__":
    import sys
    selection = argparse.ArgumentParser(add_help=False)
    explicit_engine = any(x == '--engine' or x.startswith('--engine=') for x in sys.argv[1:])
    selection.add_argument('--engine', choices=('legacy','v2','v3'), default='v3')
    selected, remaining = selection.parse_known_args()
    sys.argv[1:] = remaining
    if selected.engine == 'legacy':
        cache_parser = argparse.ArgumentParser(add_help=False)
        cache_parser.add_argument('--cache-dir',type=Path)
        cache_args, remaining = cache_parser.parse_known_args()
        sys.argv[1:] = remaining
        if cache_args.cache_dir is not None or not explicit_engine:
            from style_match_legacy_cache import run
            run(sys.modules[__name__],cache_args.cache_dir or Path(__file__).resolve().parent / '.cache')
        else:
            main()
    elif selected.engine == 'v2':
        from style_match_v2 import main as v2_main
        v2_main()
    else:
        from style_match_v3 import main as v3_main
        v3_main()
