"""Small deterministic within-year holdout benchmark; run on hongshi."""
import argparse
import json
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--root',type=Path,required=True)
    p.add_argument('--year',required=True)
    p.add_argument('--samples',type=int,default=8)
    p.add_argument('--cache-dir',type=Path,required=True)
    p.add_argument('--output',type=Path,required=True)
    a = p.parse_args()
    authors = {d.name:sorted(d.rglob('*.cpp')) for d in (a.root/a.year).glob('BJ-S*') if d.is_dir()}
    eligible = sorted(k for k,v in authors.items() if len(v)>=3)
    selected = random.Random(2070).sample(eligible,min(a.samples,200,len(eligible)))
    records = []
    script = Path(__file__).with_name('style_match_remote.py')
    with tempfile.TemporaryDirectory(prefix='style-holdout-') as temp:
        temp = Path(temp)
        for index,author in enumerate(selected):
            target = authors[author][0]
            root = temp/str(index)
            for name,files in authors.items():
                for i,file in enumerate(files):
                    if file==target:
                        continue
                    link = root/a.year/name/f'{i}.cpp'
                    link.parent.mkdir(parents=True,exist_ok=True)
                    link.symlink_to(file.resolve())
            hold = root/'target'/'hold.cpp'
            hold.parent.mkdir(parents=True)
            hold.symlink_to(target.resolve())
            for engine in ('legacy','v2'):
                command = [sys.executable,str(script),'--engine',engine,'--root',str(root),'--target','target','--years',a.year,'--top',str(len(authors))]
                if engine=='v2':
                    command += ['--cache-dir',str(a.cache_dir),'--no-dataset-cache']
                run = subprocess.run(command,text=True,capture_output=True,check=True)
                rank = None
                for line in run.stdout.splitlines():
                    match = re.match(r'\s*(\d+)\s+(?:'+re.escape(a.year)+r'/)?'+re.escape(author)+r'\s',line)
                    if match:
                        rank = int(match[1]); break
                records.append(dict(author=author,engine=engine,rank=rank,target=str(target)))
                print(records[-1],flush=True)
    summary = {}
    for engine in ('legacy','v2'):
        ranks = [r['rank'] for r in records if r['engine']==engine]
        n = max(1,len(ranks))
        summary[engine] = dict(samples=len(ranks),top1=sum(r==1 for r in ranks)/n,top5=sum(r is not None and r<=5 for r in ranks)/n,mrr=sum(1/r for r in ranks if r)/n)
    a.output.write_text(json.dumps(dict(summary=summary,records=records),indent=2))
    print(json.dumps(summary,indent=2))


if __name__=='__main__':
    main()
