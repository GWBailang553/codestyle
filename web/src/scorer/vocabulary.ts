/** Keyword table shared with `style_match_remote.KEYWORDS`. */
export const KEYWORDS = new Set([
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
]);

export const CONTROL = new Set(["if", "for", "while", "switch", "catch"]);

export const KEEP = new Set([
  ...KEYWORDS,
  "ll",
  "pii",
  "ull",
  "i64",
  "int64_t",
]);

const BASE_OPERATORS = [..."=+-*/%<>!&|^?:"];
const MULTI_OPERATORS = [
  "++", "--", "==", "!=", "<=", ">=", "&&", "||", "<<", ">>",
  "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=",
  "->", "->*", "::", ".*", "...",
];

export const OPS = new Set([...BASE_OPERATORS, ...MULTI_OPERATORS]);

export const PUNCTUATION = new Set(["{", "}", "(", ")", "[", "]", ",", ";"]);

export const TYPE_IDENTIFIER_PREFIX = new Set(["int", "ll", "long", "bool", "char", "double"]);

export function shape(value: string): string {
  if (KEEP.has(value)) {
    return value;
  }
  if (value === "STR") {
    return "STR";
  }
  if (/^\d/.test(value)) {
    return "NUM";
  }
  if (/^[A-Za-z_]\w*$/.test(value)) {
    return "ID";
  }
  return value;
}
