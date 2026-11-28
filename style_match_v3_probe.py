"""Development benchmark. Known labels evaluate channels, never change candidate scores."""
import argparse
import json
from pathlib import Path
import time
import style_match_v3 as v3


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--root',type=Path,default=Path(__file__).resolve().parent/'data')
    p.add_argument('--cases',type=Path,required=True)
    p.add_argument('--cache-dir',type=Path,default=Path(__file__).resolve().parent/'.cache')
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--diagnostics',action='store_true')
    args=p.parse_args()
    cases=json.loads(args.cases.read_text())['cases']
    cache=v3.Cache(args.cache_dir)
    report=[]
    started=time.perf_counter()
    for year in ('2024','2025'):
        authors=v3.load_authors(args.root,year,cache)
        cache.db.commit()
        print(year,len(authors),'loaded',flush=True)
        vector=v3.prepare(authors)
        for case in cases:
            if year not in case['expected']: continue
            root=(args.cases.parent/case['code']).parent if 'code' in case else args.root/case['target']
            targets=[cache.get(f) for f in sorted(root.rglob('*.cpp'))]
            scores=v3.components(authors,targets,diagnostics=args.diagnostics,vector=vector)
            ranks={}
            for channel in list(next(iter(scores.values())))+['default']:
                rows=v3.rank(scores,None if channel=='default' else {channel:1})
                ranks[channel]=next(i for i,r in enumerate(rows,1) if r['author']==case['expected'][year])
            entry=dict(case=case['id'],year=year,expected=case['expected'][year],ranks=ranks,scores=scores)
            report.append(entry)
            print(case['id'],year,ranks,flush=True)
            args.out.write_text(json.dumps(dict(version=v3.VERSION,results=report,seconds=time.perf_counter()-started)))
        cache.db.commit()
    cache.db.close()


if __name__=='__main__': main()
