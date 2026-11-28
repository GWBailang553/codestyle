import tempfile
import unittest
import subprocess
import sys
import json
from pathlib import Path
import style_match_v3 as v3


class ContextMatchingTests(unittest.TestCase):
    def test_contexts_survive_renaming(self):
        a=v3.extract(b'int main(){int x=0;x=x+1;return x;}')
        b=v3.extract(b'int main(){int longerName=0;longerName=longerName+1;return longerName;}')
        self.assertEqual(a['grams'],b['grams'])
        self.assertEqual(a['profiles'],b['profiles'])
        self.assertNotEqual(a['names'],b['names'])

    def test_compound_operator(self):
        a=v3.extract(b'int main(){a += 2; b = 3; x >>= 1;}')
        self.assertEqual(a['profiles']['before:='],{'SP':1})
        self.assertEqual(a['profiles']['before:+='],{'SP':1})
        self.assertEqual(a['profiles']['before:>>='],{'SP':1})

    def test_comment_and_literal_contents(self):
        a=v3.extract(b'int main(){puts("//alpha");return 0;}')
        b=v3.extract(b'int main(){puts("/*beta*/");return 0;}')
        self.assertEqual(a['grams'],b['grams'])
        self.assertEqual(a['profiles'],b['profiles'])
        self.assertNotIn('alpha',a['names'])

    def test_candidate_labels_do_not_affect_scores(self):
        a=v3.extract(b'int main(){int x=0;x++;return x;}')
        b=v3.extract(b'int main() {\n    int y = 1;\n    return y;\n}')
        first=v3.components({'AA':[a],'BB':[b]},[a])
        second=v3.components({'BB':[a],'AA':[b]},[a])
        self.assertEqual(first['AA'],second['BB'])
        self.assertEqual(first['BB'],second['AA'])

    def test_cache_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            source=root/'code.cpp'
            source.write_bytes(b'int main(){return 0;}')
            cache=v3.Cache(root/'cache')
            a=cache.get(source)
            self.assertEqual(a,cache.get(source))
            self.assertEqual(cache.parsed,1)
            source.write_bytes(b'int main(){return 123;}')
            self.assertNotEqual(a['sha256'],cache.get(source)['sha256'])
            cache.db.close()

    def test_cli_csp_and_noip_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            source=b'int main(){int x=0;return x;}\n'
            for path in (root/'input/2024/BJ-S00001/a.cpp',root/'input_noip2024/BJ-Senior/answers/BJ-0001/a.cpp',root/'cases/case/source.cpp'):
                path.parent.mkdir(parents=True,exist_ok=True)
                path.write_bytes(source)
            manifest=root/'cases/cases.json'
            case=dict(id='test',code='case/source.cpp',expected={'2024':'BJ-S00001'})
            case['additional']=[dict(dataset='NOIP2024',root='input_noip2024/BJ-Senior',year='answers',author_prefix='BJ-',expected='BJ-0001')]
            manifest.write_text(json.dumps(dict(cases=[case])))
            command=[sys.executable,str(Path(__file__).with_name('style_match_known_cases.py')),'--root',str(root/'input'),'--cases',str(manifest),'--engines','v3','--cache-dir',str(root/'cache'),'--output',str(root/'results.json')]
            subprocess.run(command,check=True,capture_output=True,text=True)
            first=json.loads((root/'results.json').read_text())
            self.assertEqual([r['rank'] for r in first['results']],[1,1])
            self.assertEqual(first['summary']['v3']['top10'],1)
            subprocess.run(command,check=True,capture_output=True,text=True)
            second=json.loads((root/'results.json').read_text())
            self.assertEqual([r['score'] for r in first['results']],[r['score'] for r in second['results']])
            base=[sys.executable,str(Path(__file__).with_name('style_match_remote.py')),'--root',str(root/'input'),'--target-root',str(root/'cases/case'),'--target','.','--years','2024','--cache-dir',str(root/'cache')]
            subprocess.run(base+['--json-out',str(root/'default.json')],check=True,capture_output=True,text=True)
            subprocess.run(base+['--engine','v3','--json-out',str(root/'explicit.json')],check=True,capture_output=True,text=True)
            default=json.loads((root/'default.json').read_text())
            explicit=json.loads((root/'explicit.json').read_text())
            self.assertEqual(default['version'],v3.VERSION)
            self.assertEqual(default['datasets'],explicit['datasets'])
            self.assertEqual(default['parsed'],0)


if __name__=='__main__': unittest.main()
