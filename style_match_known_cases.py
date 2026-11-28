"""Evaluate user-confirmed pairs without fitting or cross-year scoring."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import time
from pathlib import Path


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--root',type=Path,default=Path(__file__).resolve().parent/'data')
    p.add_argument('--cases',type=Path,required=True)
    p.add_argument('--cache-dir',type=Path,default=Path(__file__).resolve().parent/'.cache')
    p.add_argument('--output',type=Path,required=True)
    p.add_argument('--engines',default='v3')
    p.add_argument('--case-ids',default='',help='comma-separated case IDs; default all')
    args=p.parse_args()
    engines=args.engines.split(',')
    if not engines or any(engine not in ('legacy','v2','v3') for engine in engines):
        p.error('--engines must contain legacy, v2 or v3')
    cases=json.loads(args.cases.read_text())['cases']
    if args.case_ids:
        selected=set(args.case_ids.split(','))
        cases=[case for case in cases if case['id'] in selected]
        if {case['id'] for case in cases}!=selected: p.error('unknown case ID')
    script=Path(__file__).with_name('style_match_remote.py')
    results=[]
    for case in cases:
        if 'code' in case:
            file=(args.cases.parent/case['code']).resolve()
            target_root,target=file.parent,'.'
        else:
            target_root,target=args.root.resolve(),case['target']
        files=sorted((target_root/target).rglob('*.cpp'))
        if not files:
            p.error(f'no target sources for {case["id"]}')
        hashes={str(f):hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
        queries=[dict(dataset=year,root=args.root,year=year,expected=expected,author_prefix='BJ-S') for year,expected in case['expected'].items()]
        for extra in case.get('additional',[]):
            queries.append(dict(extra,root=(args.root.parent/extra['root']).resolve()))
        for query in queries:
            year,expected=query['year'],query['expected']
            candidate_root=query['root']
            if not (candidate_root/year/expected).is_dir():
                p.error(f'missing expected candidate directory: {candidate_root/year/expected}')
            for engine in engines:
                command=[sys.executable,str(script),'--engine',engine,'--root',str(candidate_root),'--target-root',str(target_root),'--target',target,'--years',year,'--author-prefix',query['author_prefix'],'--top','100000','--cache-dir',str(args.cache_dir)]
                started=time.perf_counter()
                run=subprocess.run(command,text=True,capture_output=True)
                if run.returncode:
                    raise RuntimeError(f'{case["id"]}/{year}/{engine}: {run.stderr}')
                ranked=[]
                for line in run.stdout.splitlines():
                    match=re.match(r'\s*(\d+)\s+(?:'+re.escape(year)+r'/)?(BJ-(?:S)?\d+)\s+([0-9.]+)',line)
                    if match:
                        ranked.append(dict(rank=int(match[1]),author=match[2],score=float(match[3])))
                hit=next((r for r in ranked if r['author']==expected),None)
                result=dict(case=case['id'],year=query['dataset'],engine=engine,expected=expected,rank=hit['rank'] if hit else None,score=hit['score'] if hit else None,top=ranked[:10],target_hashes=hashes,seconds=time.perf_counter()-started)
                negatives=case.get('negative',{}).get(year,[])
                result['negative_candidates']=[r for r in ranked if r['author'] in negatives]
                if negatives:
                    result['disambiguated']=bool(hit and len(result['negative_candidates'])==len(negatives) and all(hit['rank']<r['rank'] for r in result['negative_candidates']))
                results.append(result)
                print(json.dumps(result,ensure_ascii=False),flush=True)
                # Persist progress after each independent query.
                args.output.parent.mkdir(parents=True,exist_ok=True)
                args.output.write_text(json.dumps(dict(results=results),ensure_ascii=False,indent=2))
    summary={}
    for engine in engines:
        ranks=[r['rank'] for r in results if r['engine']==engine]
        n=len(ranks)
        summary[engine]=dict(queries=n,top1=sum(r==1 for r in ranks)/n,top5=sum(r is not None and r<=5 for r in ranks)/n,top10=sum(r is not None and r<=10 for r in ranks)/n,mrr=sum(1/r for r in ranks if r)/n)
    args.output.write_text(json.dumps(dict(summary=summary,results=results),ensure_ascii=False,indent=2))
    print(json.dumps(summary,indent=2))


if __name__=='__main__':
    main()
