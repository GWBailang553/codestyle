import tempfile
import unittest
import subprocess
import sys
import json
import os
from pathlib import Path
from style_match_v2 import extract, Cache


class MatchingTests(unittest.TestCase):
    def test_literals(self):
        data = extract(b'const char*s="//not a comment"; auto t=R"x(/*text*/)x"; //comment\nint main(){return 0;}')
        self.assertIn('return N',data['tokens'])
        self.assertNotIn('comment',str(data['tokens']))

    def test_wrap(self):
        a = extract(b'int main(){a=b+c+d+e+f+g+h+i+j+k+l;}')
        b = extract(b'int main(){a=b+c+d+e+f+\ng+h+i+j+k+l;}')
        self.assertEqual(a['tokens'],b['tokens'])
        self.assertNotEqual([a['features'][f'wrap_bin_{i}'] for i in range(4)], [b['features'][f'wrap_bin_{i}'] for i in range(4)])
        short = extract(b'int main(){return 0;}')
        self.assertEqual(short['opportunities']['wrap_bin_3'],0)

    def test_crlf_and_for(self):
        data = extract(b'int main(){\r\nfor(int i=0;i<10;i++){a++;}\r\n}')
        self.assertEqual(data['features']['crlf'],1)
        self.assertEqual(sum(v for k,v in data['opportunities'].items() if k.startswith('wrap_bin')),1)

    def test_cache(self):
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            file = root/'a.cpp'
            file.write_bytes(b'int main(){return 0;}')
            cache = Cache(root/'cache')
            a = cache.get(file)
            self.assertEqual(a,cache.get(file))
            self.assertEqual(cache.parsed,1)
            file.write_bytes(b'int main(){return 123;}')
            b = cache.get(file)
            self.assertNotEqual(a['sha256'],b['sha256'])
            self.assertEqual(cache.parsed,2)
            stamp=file.stat()
            file.write_bytes(b'int main(){return 456;}')
            os.utime(file,ns=(stamp.st_atime_ns,stamp.st_mtime_ns))
            cache.verify=True
            self.assertNotEqual(b['sha256'],cache.get(file)['sha256'])
            cache.db.close()

    def test_cli_and_legacy_compatibility(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for author in ('BJ-S1','BJ-S2'):
                directory = root/'2024'/author
                directory.mkdir(parents=True)
                for i in range(2):
                    (directory/f'{i}.cpp').write_text('int main(){int a=0;return a;}\n' if author=='BJ-S1' else 'int main() {\n    return 1;\n}\n')
            (root/'target').mkdir()
            (root/'target'/'a.cpp').write_text('int main(){int a=0;return a;}\n')
            script = Path(__file__).with_name('style_match_remote.py')
            base = [sys.executable,str(script),'--root',str(root),'--target','target','--years','2024']
            legacy = subprocess.check_output(base+['--engine','legacy'],text=True)
            cached = subprocess.check_output(base+['--engine','legacy','--cache-dir',str(root/'cache')],text=True)
            self.assertEqual(legacy,cached)
            alternate = subprocess.check_output(base+['--engine=legacy','--cache-dir='+str(root/'cache')],text=True)
            self.assertEqual(legacy,alternate)
            subprocess.check_call(base+['--engine','v2','--cache-dir',str(root/'cache'),'--json-out',str(root/'cold.json')],stdout=subprocess.DEVNULL)
            subprocess.check_call(base+['--engine','v2','--cache-dir',str(root/'cache'),'--json-out',str(root/'warm.json')],stdout=subprocess.DEVNULL)
            cold=json.loads((root/'cold.json').read_text())
            warm=json.loads((root/'warm.json').read_text())
            self.assertEqual(cold['datasets'],warm['datasets'])
            self.assertEqual(warm['parsed'],0)
            self.assertTrue(warm['timings']['2024']['vector_cache_hit'])
            subprocess.check_call(base+['--engine','v2','--workers','2','--rebuild-cache','--cache-dir',str(root/'pool'),'--json-out',str(root/'pool.json')],stdout=subprocess.DEVNULL)
            parallel=json.loads((root/'pool.json').read_text())
            self.assertEqual(warm['datasets'],parallel['datasets'])
            subprocess.check_call(base+['--engine','v2','--no-dataset-cache','--cache-dir',str(root/'cache'),'--json-out',str(root/'uncached.json')],stdout=subprocess.DEVNULL)
            self.assertEqual(warm['datasets'],json.loads((root/'uncached.json').read_text())['datasets'])


if __name__ == '__main__':
    unittest.main()
