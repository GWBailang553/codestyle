#!/usr/bin/env python3
"""Generate golden extraction fixtures for the TypeScript scorer tests."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import style_match_v3 as v3  # noqa: E402

FIXTURES = [
    "int main(){int x=0;x=x+1;return x;}\n",
    "int main() {\n    int longerName = 0;\n    longerName = longerName + 1;\n    return longerName;\n}\n",
    '#include <bits/stdc++.h>\nusing namespace std;\nint main(){\n\tfor(int i=0;i<3;i++) cout<<i;\n\treturn 0;\n}\n',
    "int main(){const char*s=R\"tag(a)b)tag\";puts(\"//alpha\");/*beta*/return 0;}\n",
    "int main(){a += 2; b = 3; x >>= 1; y->*z; p...q;}\n",
    "int main(){puts(\"/*not a comment*/\");return 0;}\n",
    "int main(){ // trailing\n  int a = 1;\n\n  return a;\n}\r\n",
    "int main(){int * p=&x; if(x){++x;}else{x--;}while(x>0)x--;}\n",
    "/*!!@@##$$%%^^&&**((  ))   [[ ]] {{ }} ,, ;;*/int main(){return 0;}",
    "\t\tint main()\r\n\t{\r\n\t\treturn 0;\t\r\n\t}\r\n",
    'int main(){auto s=R"xy(int x = 1;)xy"; auto t=R"tag(R"inner")tag";return 0;}',
    "int main(){char c='\\'';char d='\\n';const char*s=\"a\\\"b\";return(c+d+s[0]);}",
    "#define M(x) \\\n  ((x)+1)\n#include<cstdio>\nint main(){return M(1);}\n",
    "int main(){a<b<c;x=y==z;!p&&q||r;t^=u;v|=w;n%=2;return 0;}",
]


def main() -> None:
    output = []
    for index, code in enumerate(FIXTURES):
        features = v3.extract(code.encode())
        output.append({"name": f"fixture-{index}", "code": code, "expected": features})
    target = ROOT / "web/test/fixtures/extract.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(output, ensure_ascii=False, indent=2))
    print(f"wrote {target} ({len(output)} fixtures)")


if __name__ == "__main__":
    main()
