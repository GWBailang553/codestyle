"""Repeat earlier leave-one-file queries with v3; never adjust scoring weights."""
import argparse
import json
from pathlib import Path
import time
import style_match_v3 as v3


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--root',type=Path,default=Path(__file__).resolve().parent/'data')
    p.add_argument('--cache-dir',type=Path,default=Path(__file__).resolve().parent/'.cache')
    p.add_argument('--baselines',type=Path,nargs='+',required=True)
    p.add_argument('--out',type=Path,required=True)
    args=p.parse_args()
    cases={}
    for path in args.baselines:
        for record in json.loads(path.read_text())['records']:
            target=Path(record['target']).resolve()
            year=target.relative_to(args.root.resolve()).parts[0]
            key=(year,record['author'],str(target))
            cases.setdefault(key,{})[record['engine']]=record['rank']
    cache=v3.Cache(args.cache_dir)
    results=[]
    started=time.perf_counter()
    for year in sorted({key[0] for key in cases}):
        full=v3.load_authors(args.root,year,cache)
        for (case_year,expected,path),baseline in cases.items():
            if year!=case_year: continue
            authors=dict(full)
            authors[expected]=[f for f in full[expected] if f['path']!=path]
            if not authors[expected]: raise ValueError('holdout removed all candidate files')
            target=cache.get(Path(path))
            rows=v3.rank(v3.components(authors,[target]))
            rank=next(i for i,r in enumerate(rows,1) if r['author']==expected)
            record=dict(year=year,expected=expected,target=path,baseline=baseline,rank=rank)
            results.append(record)
            print(record,flush=True)
            args.out.write_text(json.dumps(dict(version=v3.VERSION,results=results,seconds=time.perf_counter()-started),indent=2))
        cache.db.commit()
    cache.db.close()


if __name__=='__main__': main()
