"""Context-conditioned formatting fingerprints; labels never enter the scorer."""
import argparse
import bisect
from collections import Counter, defaultdict
import hashlib
import json
import math
from pathlib import Path
import re
import sqlite3
import time

from style_match_v2 import LEX
from style_match_remote import KEYWORDS

VERSION = 'v3.2'
CONTROL = {'if','for','while','switch','catch'}
KEEP = KEYWORDS | {'ll','pii','ull','i64','int64_t'}
OPS = set('=+-*/%<>!&|^?:') | {'++','--','==','!=','<=','>=','&&','||','<<','>>'}
COMPOUND = {'+=','-=','*=','/=','%=','&=','|=','^=','<<=','>>=','->','->*','::','.*','...'}
OPS |= COMPOUND
_operators=r'\+\+|--|==|!=|<=|>=|&&|\|\||<<|>>'
assert _operators in LEX.pattern
TOKEN_RE=re.compile(LEX.pattern.replace(_operators,'|'.join(re.escape(op) for op in sorted(OPS,key=lambda s:(-len(s),s)))),re.S)


def extract(raw):
    code=raw.decode('utf-8',errors='replace')
    ends=[i for i,c in enumerate(code) if c=='\n']
    lines=code.splitlines()
    directives=set()
    continuing=False
    headers=[]
    for i,line in enumerate(lines):
        if continuing or line.lstrip().startswith('#'):
            directives.add(i)
            continuing=line.rstrip().endswith('\\')
            m=re.match(r'\s*#\s*include\s*[<"]([^>"]+)',line)
            if m: headers.append(m[1])
        else:
            continuing=False
    tokens=[]
    for m in TOKEN_RE.finditer(code):
        value=m.group()
        if bisect.bisect_left(ends,m.start()) in directives or value.startswith(('//','/*')):
            continue
        if value.startswith(('"',"'",'R"')):
            value='STR'
        tokens.append((value,m.start(),m.end()))
    def shape(value):
        if value in KEEP: return value
        if value=='STR': return 'STR'
        if value[:1].isdigit(): return 'NUM'
        if re.fullmatch(r'[A-Za-z_]\w*',value): return 'ID'
        return value
    def gap(s):
        if '\n' in s: return 'NL'
        if '\t' in s: return 'TAB'
        return 'SP' if s else 'NONE'
    profiles=defaultdict(Counter)
    names=Counter()
    normalized=[]
    previous_line=-1
    for i,(v,a,b) in enumerate(tokens):
        s=shape(v)
        if s=='ID': names[v]+=1
        normalized.append(s)
        line=bisect.bisect_left(ends,a)
        if line!=previous_line:
            prefix=code[(ends[line-1]+1 if line else 0):a]
            if not prefix.strip():
                profiles['indent']['tab' if '\t' in prefix else 'space' if prefix else 'none']+=1
                width=len(prefix.expandtabs(4))
                if width: profiles['indent_unit'][str(width%4)]+=1
            previous_line=line
        if i:
            pv,pa,pb=tokens[i-1]
            ps=shape(pv)
            g=gap(code[pb:a])
            # Conditional distributions avoid confusing frequency of an algorithm with style.
            if v in OPS or v in {'(',')','[',']','{','}',',',';'}:
                profiles['before:'+v][g]+=1
            if pv in OPS or pv in {'(',')','[',']','{','}',',',';'}:
                profiles['after:'+pv][g]+=1
            if pv in CONTROL or v in CONTROL:
                profiles['control:'+ps+':'+s][g]+=1
            if ps=='ID' and s=='(':
                profiles['call_paren'][g]+=1
            if ps in ('int','ll','long','bool','char','double') and s=='ID':
                profiles['type_identifier'][g]+=1
            if v==',' and i+1<len(tokens):
                profiles['comma_pair'][g+'/'+gap(code[b:tokens[i+1][1]])]+=1
            if v in OPS:
                profiles['operator_pair:'+v][g+'/'+gap(code[b:tokens[i+1][1]]) if i+1<len(tokens) else g]+=1
    # Whitespace-marked token n-grams retain layout but erase variable names/values.
    sequence=[]
    for i,s in enumerate(normalized):
        if i: sequence.append('@'+gap(code[tokens[i-1][2]:tokens[i][1]]))
        sequence.append(s)
    grams=Counter()
    for n in (3,5):
        grams.update(' '.join(sequence[i:i+n]) for i in range(len(sequence)-n+1))
    lexical=Counter()
    for n in (2,3):
        lexical.update(' '.join(normalized[i:i+n]) for i in range(len(normalized)-n+1))
    # No literal/problem names in normalized streams; exact names are a separate low-weight channel.
    return dict(profiles={k:dict(v) for k,v in profiles.items()},grams=dict(grams),lexical=dict(lexical),names=dict(names),headers=dict(Counter(headers)),size=len(tokens))


class Cache:
    def __init__(self,directory):
        directory.mkdir(parents=True,exist_ok=True)
        self.db=sqlite3.connect(directory/'v3.sqlite3')
        self.db.execute('CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY,stamp TEXT,key TEXT)')
        self.db.execute('CREATE TABLE IF NOT EXISTS features(key TEXT PRIMARY KEY,value TEXT)')
        self.parsed=0

    def get(self,path):
        path=path.resolve()
        stat=path.stat()
        stamp=f'{VERSION}:{stat.st_size}:{stat.st_mtime_ns}'
        row=self.db.execute('SELECT stamp,key FROM files WHERE path=?',(str(path),)).fetchone()
        raw=None
        if row and row[0]==stamp: key=row[1]
        else:
            raw=path.read_bytes()
            key=VERSION+':'+hashlib.sha256(raw).hexdigest()
        saved=self.db.execute('SELECT value FROM features WHERE key=?',(key,)).fetchone()
        if saved: data=json.loads(saved[0])
        else:
            data=extract(raw if raw is not None else path.read_bytes())
            self.db.execute('INSERT OR REPLACE INTO features VALUES (?,?)',(key,json.dumps(data)))
            self.parsed+=1
        self.db.execute('INSERT OR REPLACE INTO files VALUES (?,?,?)',(str(path),stamp,key))
        if self.parsed and self.parsed%128==0: self.db.commit()
        return dict(data,path=str(path),sha256=key.split(':',1)[1])


def aggregate(files):
    result={k:Counter() for k in ('grams','lexical','names','headers')}
    profiles=defaultdict(Counter)
    for f in files:
        for k in result: result[k].update(f[k])
        for k,v in f['profiles'].items(): profiles[k].update(v)
    return dict(result,profiles=dict(profiles),size=sum(f['size'] for f in files))


def profile_score(a,b):
    numerator=denominator=0.
    for key,x in a['profiles'].items():
        y=b['profiles'].get(key)
        if not y: continue
        nx,ny=sum(x.values()),sum(y.values())
        evidence=math.sqrt(min(nx,ny)/(min(nx,ny)+4))
        distance=sum(abs(x.get(v,0)/nx-y.get(v,0)/ny) for v in x.keys()|y.keys())/2
        numerator+=evidence*(1-distance)
        denominator+=evidence
    if not denominator: return 0.
    confidence=min(1.,denominator/12)
    return .5+(numerator/denominator-.5)*confidence


def prepare(authors):
    idfs={}
    for channel in ('grams','lexical','names','headers'):
        df=Counter()
        for files in authors.values(): df.update(set(k for f in files for k in f[channel]))
        idfs[channel]={k:1+math.log((len(authors)+1)/(v+1)) for k,v in df.items()}
    def vector(f,channel):
        values={k:(1+math.log(v))*idfs[channel].get(k,1+math.log(len(authors)+1)) for k,v in f[channel].items() if v}
        norm=math.sqrt(sum(v*v for v in values.values()))
        return {k:v/norm for k,v in values.items()} if norm else {}
    return vector


def cosine(a,b):
    if len(a)>len(b): a,b=b,a
    return sum(v*b.get(k,0) for k,v in a.items())


def components(authors,targets,diagnostics=False,vector=None):
    vector=vector or prepare(authors)
    channels=('grams','lexical','names','headers')
    target=aggregate(targets)
    tv={k:vector(target,k) for k in channels}
    result={}
    for author,files in authors.items():
        merged=aggregate(files)
        scores=dict(profile=profile_score(target,merged))
        if diagnostics:
            matches=sorted((profile_score(target,f) for f in files),reverse=True)
            scores.update(best_profile=matches[0],mean_profile=sum(matches)/len(matches))
        for k in channels:
            if not diagnostics and k not in DEFAULT_WEIGHTS: continue
            scores[k]=cosine(tv[k],vector(merged,k))
            if diagnostics: scores['best_'+k]=max(cosine(tv[k],vector(f,k)) for f in files)
        result[author]=scores
    return result


DEFAULT_WEIGHTS={'profile':.5,'grams':.4,'names':.05,'lexical':.05}


def rank(scores,weights=None):
    weights=weights or DEFAULT_WEIGHTS
    rows=[dict(author=a,score=sum(weights.get(k,0)*v for k,v in s.items()),components=s) for a,s in scores.items()]
    return sorted(rows,key=lambda r:(-r['score'],r['author']))


def load_authors(root,year,cache,prefix='BJ-S',pattern=None):
    authors={}
    for directory in sorted((root/year).glob(pattern or prefix+'*')):
        if directory.is_dir():
            files=[cache.get(p) for p in sorted(directory.rglob('*.cpp'))]
            files=[f for f in files if f['size']]
            if files: authors[directory.name]=files
    return authors


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--root',type=Path,default=Path(__file__).resolve().parent/'data')
    p.add_argument('--target-root',type=Path)
    p.add_argument('--target',required=True)
    p.add_argument('--years',default='2024,2025')
    p.add_argument('--author-prefix',default='BJ-S')
    p.add_argument('--author-glob')
    p.add_argument('--dataset-label',default='')
    p.add_argument('--cache-dir',type=Path,default=Path(__file__).resolve().parent/'.cache')
    p.add_argument('--json-out',type=Path)
    p.add_argument('--top',type=int,default=30)
    args=p.parse_args()
    started=time.perf_counter()
    cache=Cache(args.cache_dir)
    targets=[cache.get(f) for f in sorted(((args.target_root or args.root)/args.target).rglob('*.cpp'))]
    if not targets: p.error('no target files')
    reports={}
    for year in (y.strip() for y in args.years.split(',') if y.strip()):
        authors=load_authors(args.root,year,cache,args.author_prefix,args.author_glob)
        if not authors: p.error(f'no candidates in {year}')
        rows=rank(components(authors,targets))
        for row in rows:
            files=authors[row['author']]
            row['file_count']=len(files)
            row['files']=[dict(path=f['path'],sha256=f['sha256']) for f in files]
        reports[args.dataset_label+year]=rows
        print(year,len(rows),'candidates')
        for i,r in enumerate(rows[:args.top],1): print(f'{i:4d} {r["author"]:18} {r["score"]:.8f}')
    cache.db.commit()
    report=dict(version=VERSION,datasets=reports,seconds=time.perf_counter()-started,parsed=cache.parsed,weights=DEFAULT_WEIGHTS,target=[dict(path=f['path'],sha256=f['sha256']) for f in targets])
    if args.json_out: args.json_out.write_text(json.dumps(report,indent=2))
    print(f'seconds={report["seconds"]:.3f} parsed={cache.parsed}')
    cache.db.close()


if __name__=='__main__': main()
