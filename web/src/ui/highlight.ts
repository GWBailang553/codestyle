const KEYWORDS = new Set([
  "alignas", "alignof", "asm", "auto", "bool", "break", "case", "catch", "char",
  "class", "const", "constexpr", "const_cast", "continue", "decltype", "default",
  "delete", "do", "double", "dynamic_cast", "else", "enum", "explicit", "export",
  "extern", "false", "float", "for", "friend", "goto", "if", "inline", "int",
  "long", "mutable", "namespace", "new", "noexcept", "nullptr", "operator",
  "private", "protected", "public", "register", "reinterpret_cast", "return",
  "short", "signed", "sizeof", "static", "static_assert", "static_cast", "struct",
  "switch", "template", "this", "throw", "true", "try", "typedef", "typeid",
  "typename", "union", "unsigned", "using", "virtual", "void", "volatile",
  "wchar_t", "while", "std", "cin", "cout", "cerr", "endl", "scanf", "printf",
  "freopen", "fclose", "vector", "pair", "map", "set", "queue", "stack", "deque",
  "string", "sort", "max", "min", "swap", "memset", "push_back", "size", "first",
  "second", "main",
]);

const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)|([^\s])/g;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function highlightCpp(code: string): string {
  let output = "";
  let last = 0;
  for (const match of code.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    output += escapeHtml(code.slice(last, index));
    const [text, comment, literal, number, identifier] = match;
    let className = "";
    if (comment) {
      className = "tok-comment";
    } else if (literal) {
      className = "tok-string";
    } else if (number) {
      className = "tok-number";
    } else if (identifier && KEYWORDS.has(identifier)) {
      className = "tok-keyword";
    }
    output += className
      ? `<span class="${className}">${escapeHtml(text)}</span>`
      : escapeHtml(text);
    last = index + text.length;
  }
  output += escapeHtml(code.slice(last));
  return output;
}
