"""Cached, file-level style matching. Standard library only."""
import argparse
import hashlib
import json
import math
import re
import sqlite3
import time
import bisect
import resource
from concurrent.futures import ProcessPoolExecutor
from collections import Counter
from pathlib import Path
import style_match_remote as old

VERSION = 'v2.4'
# Ordered alternatives prevent comment markers in literals being interpreted as comments.
LEX = re.compile(r'R"(?P<delim>[^ ()\\\t\r\n]{0,16})\(.*?\)(?P=delim)"|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|//[^\n]*|/\*.*?\*/|[A-Za-z_]\w*|\d+(?:\.\d+)?|\+\+|--|==|!=|<=|>=|&&|\|\||<<|>>|[^\s]', re.S)


def extract(raw):
    text = raw.decode('utf-8', errors='replace')
    newlines = [i for i,c in enumerate(text) if c == '\n']
    preprocessor, continuation = set(), False
    for i,line in enumerate(text.splitlines()):
        if continuation or line.lstrip().startswith('#'):
            preprocessor.add(i)
            continuation = line.rstrip().endswith('\\')
        else:
            continuation = False
    tokens, masked = [], list(text)
    line_comments = block_comments = 0
    for m in LEX.finditer(text):
        value = m.group()
        if bisect.bisect_left(newlines,m.start()) in preprocessor:
            for i in range(m.start(),m.end()):
                if masked[i] not in '\r\n': masked[i] = ' '
            continue
        if value.startswith(('//', '/*', '"', "'", 'R"')):
            line_comments += value.startswith('//')
            block_comments += value.startswith('/*')
            for i in range(m.start(), m.end()):
                if masked[i] not in '\r\n':
                    masked[i] = ' '
            if not value.startswith(('//', '/*')):
                tokens.append(('LITERAL', m.start(), m.end()))
        else:
            tokens.append((value, m.start(), m.end()))
    clean = ''.join(masked)
    f = old.extract_features(clean)
    f['crlf'] = float(b'\r\n' in raw)
    f['include_no_space'] = float(bool(re.search(r'#include<', text)))
    directives = '\n'.join(line for i,line in enumerate(text.splitlines()) if i in preprocessor)
    f['include_bits'] = float('bits/stdc++.h' in directives)
    f['define_int_long_long'] = float(bool(re.search(r'#\s*define\s+int\s+long\s+long', directives)))
    f['define_ll'] = float(bool(re.search(r'#\s*define\s+ll\s+long\s+long', directives)))
    f['comment_line_ratio'] = old.ratio(line_comments,len(text.splitlines()))
    f['block_comment_ratio'] = old.ratio(block_comments,len(text.splitlines()))
    functions, stack = [], []
    control_layout, brace_layout = [0,0], [0,0]
    for i,(value,_,_) in enumerate(tokens):
        if value == '(':
            stack.append(tokens[i-1][0] if i else '')
        elif value == ')' and stack:
            name = stack.pop()
            j = i+1
            if j<len(tokens) and name in {'if','for','while'}:
                control_layout[1] += 1
                control_layout[0] += '\n' not in text[tokens[i][2]:tokens[j][1]]
            if j<len(tokens) and tokens[j][0]=='const':
                j += 1
            if j<len(tokens) and tokens[j][0]=='{':
                brace_layout[1] += 1
                brace_layout[0] += '\n' not in text[tokens[i][2]:tokens[j][1]]
            if j<len(tokens) and tokens[j][0]=='{' and name not in {'if','for','while','switch','catch'} and re.fullmatch(r'[A-Za-z_]\w*',name):
                functions.append(name)
    f['function_per_100_lines'] = old.ratio(100*len(functions),len(text.splitlines()))
    f['function_name_len'] = old.ratio(sum(map(len,functions)),len(functions))
    lines = [x for x in clean.splitlines() if x.strip() and not x.lstrip().startswith('#')]
    lengths = [len(x.expandtabs(4)) for x in lines]
    for name, p in [('median', .5), ('p90', .9), ('p95', .95)]:
        f['line_' + name] = old.percentile(lengths, p)
    opportunities = {}
    f['control_body_same_line'] = old.ratio(*control_layout)
    opportunities['control_body_same_line'] = control_layout[1]
    f['same_line_brace_ratio'] = old.ratio(*brace_layout)
    opportunities['same_line_brace_ratio'] = brace_layout[1]
    for limit in (80, 120, 160):
        f[f'line_over_{limit}'] = old.ratio(sum(x > limit for x in lengths), len(lengths))
        opportunities[f'line_over_{limit}'] = len(lengths)
    # Count completed statements outside parentheses (excluding for-header semicolons).
    depth, start, count, line_ends = 0, None, 0, Counter()
    bins = [[0, 0] for _ in range(4)]
    breaks = [0, 0]
    continuation_indents = []
    previous = None
    for value, a, b in tokens:
        if previous and (previous[0] in {',', '+', '-', '*', '/', '=', '&&', '||', '<<', '>>'} or value in {',', '+', '-', '*', '/', '=', '&&', '||'}):
            breaks[1] += 1
            breaks[0] += '\n' in text[previous[2]:a]
            if '\n' in text[previous[2]:a]:
                prefix = text[text.rfind('\n',0,a)+1:a]
                if not prefix.strip(): continuation_indents.append(len(prefix.expandtabs(4)))
        previous = (value, a, b)
        if value == '(':
            depth += 1
        elif value == ')':
            depth = max(0, depth - 1)
        if start is None:
            start, count = a, 0
        count += 1
        if value in {'{', '}'} and depth == 0:
            start, count = None, 0
        elif value == ';' and depth == 0:
            idx = 0 if count < 10 else 1 if count < 25 else 2 if count < 50 else 3
            bins[idx][1] += 1
            bins[idx][0] += '\n' in text[start:b]
            line_ends[bisect.bisect_left(newlines, a)] += 1
            start, count = None, 0
    for i, (yes, total) in enumerate(bins):
        f[f'wrap_bin_{i}'] = old.ratio(yes, total)
        opportunities[f'wrap_bin_{i}'] = total
    f['operator_wrap'] = old.ratio(*breaks)
    opportunities['operator_wrap'] = breaks[1]
    f['multi_statement_line'] = old.ratio(sum(n > 1 for n in line_ends.values()), len(line_ends))
    opportunities['multi_statement_line'] = len(line_ends)
    f['continuation_indent_median'] = old.percentile(continuation_indents,.5)
    opportunities['continuation_indent_median'] = len(continuation_indents)
    norm = [v if v in old.KEYWORDS or not re.match(r'[A-Za-z_0-9]', v) else 'N' if v[0].isdigit() else 'I' + str(len(v)) for v, _, _ in tokens]
    token_counts = Counter(' '.join(norm[i:i+2]) for i in range(len(norm)-1))
    # Layout view retains original gaps while replacing identifiers/literals.
    parts, pos = [], 0
    for normalized, (_, a, b) in zip(norm, tokens):
        parts.extend((clean[pos:a], normalized))
        pos = b
    layout = ''.join(parts) + clean[pos:]
    chars = Counter(layout[i:i+3] for i in range(len(layout)-2))
    examples = [dict(line=i+1,text=line[:240]) for i,line in enumerate(text.splitlines()) if len(line)>80][:5]
    return dict(features=f, opportunities=opportunities, tokens=dict(token_counts), chars=dict(chars), size=len(tokens),examples=examples)


class Cache:
    def __init__(self, directory, verify=False, rebuild=False):
        directory.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(directory / 'features.sqlite3')
        self.db.execute('CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, stamp TEXT, digest TEXT)')
        self.db.execute('CREATE TABLE IF NOT EXISTS features(key TEXT PRIMARY KEY, value TEXT)')
        self.db.execute('CREATE TABLE IF NOT EXISTS summaries(key TEXT PRIMARY KEY, value TEXT)')
        self.db.execute('CREATE TABLE IF NOT EXISTS datasets(key TEXT PRIMARY KEY, value TEXT)')
        if rebuild:
            self.db.execute('DELETE FROM files')
            self.db.execute('DELETE FROM features')
            self.db.execute('DELETE FROM summaries')
            self.db.execute('DELETE FROM datasets')
        self.verify, self.hits, self.parsed = verify, 0, 0

    def get(self, path, compact=False):
        stat = path.stat()
        stamp = f'{stat.st_size}:{stat.st_mtime_ns}:{VERSION}'
        row = self.db.execute('SELECT stamp,digest FROM files WHERE path=?', (str(path),)).fetchone()
        raw = None
        if row and row[0] == stamp and not self.verify:
            digest = row[1]
        else:
            raw = path.read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
        key = VERSION + ':' + digest
        saved = self.db.execute('SELECT value FROM summaries WHERE key=?', (key,)).fetchone() if compact else None
        if not saved:
            saved = self.db.execute('SELECT value FROM features WHERE key=?', (key,)).fetchone()
        if saved:
            result = json.loads(saved[0])
            self.hits += 1
        else:
            result = extract(raw if raw is not None else path.read_bytes())
            self.db.execute('INSERT OR REPLACE INTO features VALUES (?,?)', (key, json.dumps(result)))
            self.parsed += 1
            if self.parsed % 100 == 0:
                self.db.commit()
        if 'tokens' in result:
            summary = {k:v for k,v in result.items() if k not in ('tokens','chars')}
            self.db.execute('INSERT OR REPLACE INTO summaries VALUES (?,?)',(key,json.dumps(summary)))
        self.db.execute('INSERT OR REPLACE INTO files VALUES (?,?,?)', (str(path), stamp, digest))
        return dict(result, path=str(path), sha256=digest)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--engine', choices=['v2'], default='v2')
    p.add_argument('--root', type=Path, default=Path(__file__).resolve().parent / 'data')
    p.add_argument('--target-root', type=Path)
    p.add_argument('--target', required=True)
    p.add_argument('--years', default='2024,2025')
    p.add_argument('--author-prefix', default='BJ-S')
    p.add_argument('--author-glob')
    p.add_argument('--dataset-label', default='')
    p.add_argument('--top', type=int, default=30)
    p.add_argument('--workers', type=int, choices=range(1,5), default=1)
    p.add_argument('--cache-dir', type=Path, default=Path(__file__).resolve().parent / '.cache')
    p.add_argument('--verify-cache', action='store_true')
    p.add_argument('--rebuild-cache', action='store_true')
    p.add_argument('--json-out', type=Path)
    p.add_argument('--no-dataset-cache', action='store_true', help='avoid retaining holdout-specific dataset vectors')
    args = p.parse_args()
    started = time.perf_counter()
    cache = Cache(args.cache_dir, args.verify_cache, args.rebuild_cache)
    pool = ProcessPoolExecutor(max_workers=args.workers) if args.workers > 1 else None
    errors = []
    def load(paths, compact=False):
        result = []
        if pool:
            # Bounded batches; only the main process touches SQLite.
            for offset in range(0,len(paths),args.workers):
                pending = []
                for path in paths[offset:offset+args.workers]:
                    try:
                        raw = path.read_bytes()
                        key = VERSION + ':' + hashlib.sha256(raw).hexdigest()
                        if not cache.db.execute('SELECT 1 FROM features WHERE key=?',(key,)).fetchone():
                            pending.append((key,pool.submit(extract,raw)))
                    except OSError:
                        pass
                for key,future in pending:
                    cache.db.execute('INSERT OR REPLACE INTO features VALUES (?,?)',(key,json.dumps(future.result())))
                    cache.parsed += 1
                    if cache.parsed % 100 == 0:
                        cache.db.commit()
        for path in paths:
            try:
                file = cache.get(path.resolve(),compact)
                if file['size']:
                    result.append(file)
                else:
                    errors.append(f'{path}: no code tokens')
            except (OSError, UnicodeError) as e:
                errors.append(f'{path}: {e}')
        return result
    target = load(sorted(((args.target_root or args.root) / args.target).rglob('*.cpp')))
    if not target:
        p.error('no readable target files')
    reports = {}
    timings = {}
    for year in args.years.split(','):
        authors = {}
        for directory in sorted((args.root / year.strip()).glob(args.author_glob or args.author_prefix + '*')):
            if directory.is_dir():
                files = load(sorted(directory.rglob('*.cpp')),True)
                if files:
                    authors[directory.name] = files
        if not authors:
            errors.append(f'{year}: no candidates')
            continue
        loaded_at = time.perf_counter()
        dataset_key = hashlib.sha256(json.dumps([VERSION,sorted((k,[f['sha256'] for f in files]) for k,files in authors.items())]).encode()).hexdigest()
        stats_key = 'stats:' + dataset_key
        stats_saved = None if args.no_dataset_cache else cache.db.execute('SELECT value FROM datasets WHERE key=?',(stats_key,)).fetchone()
        vectors_exist = False if args.no_dataset_cache else cache.db.execute('SELECT 1 FROM datasets WHERE key=?',(dataset_key,)).fetchone()
        if not stats_saved or not vectors_exist:
            for files in authors.values():
                for i,f in enumerate(files):
                    if 'tokens' not in f:
                        files[i] = cache.get(Path(f['path']))
        if stats_saved:
            stats = json.loads(stats_saved[0])
            scales, rarity, idfs = stats['scales'],stats['rarity'],stats['idfs']
        else:
            means = [old.aggregate([f['features'] for f in files]) for files in authors.values()]
            scales, rarity, idfs = {}, {}, {}
            for name in means[0]:
                values = [m[name] for m in means]
                scale = (old.percentile(values, .75)-old.percentile(values, .25))/1.349
                avg = sum(values)/len(values)
                scales[name] = scale or math.sqrt(sum((x-avg)**2 for x in values)/len(values))
                rarity[name] = min(3,1+math.log((len(values)+1)/(sum(x>0 for x in values)+1))) if all(x in (0,1) for x in values) else 1
            for kind in ('tokens', 'chars'):
                df = Counter()
                for files in authors.values():
                    df.update(set(k for f in files for k in f[kind]))
                idfs[kind] = {k: min(3, 1+math.log((len(authors)+1)/(n+1))) for k,n in df.items()}
            if not args.no_dataset_cache:
                cache.db.execute('INSERT OR REPLACE INTO datasets VALUES (?,?)',(stats_key,json.dumps(dict(scales=scales,rarity=rarity,idfs=idfs,author_means=means))))
        def vector(file, kind):
            counts = {k: v*idfs[kind].get(k, 3) for k,v in file[kind].items()}
            norm = math.sqrt(sum(v*v for v in counts.values()))
            return {k: v/norm for k,v in counts.items()} if norm else {}
        saved = None if args.no_dataset_cache else cache.db.execute('SELECT value FROM datasets WHERE key=?',(dataset_key,)).fetchone()
        if saved:
            vectors = json.loads(saved[0])
        else:
            vectors = {f['sha256']: {k: vector(f,k) for k in idfs} for files in authors.values() for f in files}
            if not args.no_dataset_cache:
                cache.db.execute('INSERT OR REPLACE INTO datasets VALUES (?,?)',(dataset_key,json.dumps(vectors)))
        for f in target:
            if f['sha256'] not in vectors:
                vectors[f['sha256']] = {k:vector(f,k) for k in idfs}
        vectorized_at = time.perf_counter()
        dimensions = [(name,scale,0 if any(word in name for word in ('line','indent','space','brace','wrap','crlf','compact')) else 1,rarity[name]) for name,scale in scales.items() if scale>=1e-9]
        def pair(a,b, explain=False):
            groups = [[], []]
            details = []
            for name, scale, group, rare in dimensions:
                opportunity = min(a['opportunities'].get(name,10), b['opportunities'].get(name,10),10)/10
                if not opportunity:
                    continue
                z = min(5, abs(a['features'][name]-b['features'][name])/scale)
                groups[group].append((z,opportunity*rare))
                if explain:
                    details.append(dict(feature=name,target=a['features'][name],candidate=b['features'][name],difference=z,evidence=opportunity))
            scores = [math.exp(-sum(z*w for z,w in g)/sum(w for _,w in g)/2.5) if g else None for g in groups]
            for kind in ('tokens','chars'):
                x,y = vectors[a['sha256']][kind], vectors[b['sha256']][kind]
                if len(x)>len(y): x,y=y,x
                scores.append(sum(v*y.get(k,0) for k,v in x.items()) if x and y else None)
            weights = [.4,.3,.2,.1]
            total = sum(w*s for w,s in zip(weights,scores) if s is not None)/sum(w for w,s in zip(weights,scores) if s is not None)
            if explain:
                ordered = sorted(details,key=lambda d:d['difference'])
                return dict(score=total,groups=dict(zip(('layout','habits','tokens','chars'),scores)),support=ordered[:8],conflicts=list(reversed(ordered[-8:])),target=a['path'],candidate=b['path'],examples=b['examples'],coverage=min(1,sum(w for g in groups for _,w in g)/max(1,len(scales))))
            return total
        def weighted(values, files):
            weights = [min(1,f['size']/200) for f in files]
            return sum(v*w for v,w in zip(values,weights))/sum(weights) if sum(weights) else 0
        rows = []
        for author, files in authors.items():
            matrix = [[pair(a,b) for b in files] for a in target]
            forward = weighted([max(row) for row in matrix], target)
            reverse = weighted([max(row[j] for row in matrix) for j in range(len(files))], files)
            rows.append(dict(author=author, score=.8*forward+.2*reverse, forward=forward, reverse=reverse, files=[dict(path=f['path'],sha256=f['sha256']) for f in files], single_file=len(files)==1))
        rows.sort(key=lambda r:(-r['score'],r['author']))
        for row in rows[:20]:
            files = authors[row['author']]
            row['evidence'] = [pair(a,max(files,key=lambda b:pair(a,b)),True) for a in target]
        reports[args.dataset_label+year] = rows
        timings[year] = dict(vectors_seconds=vectorized_at-loaded_at,scoring_seconds=time.perf_counter()-vectorized_at,vector_cache_hit=bool(saved))
        print(f'\n{args.dataset_label}{year}: {len(rows)} candidates')
        for i,row in enumerate(rows[:args.top],1):
            print(f'{i:4} {row["author"]:18} {row["score"]:.6f}' + (' [single file]' if row['single_file'] else ''))
    cache.db.commit()
    if not reports:
        p.error('no readable candidate code files: ' + '; '.join(errors))
    report = dict(version=VERSION, datasets=reports, target=[dict(path=f['path'],sha256=f['sha256']) for f in target], errors=errors, parsed=cache.parsed, cache_hits=cache.hits, seconds=time.perf_counter()-started,timings=timings,peak_rss_kib=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
    if args.json_out:
        args.json_out.write_text(json.dumps(report,ensure_ascii=False,indent=2))
    print(f'parsed={cache.parsed} hits={cache.hits} seconds={report["seconds"]:.3f}')
    for error in errors:
        print('ERROR:',error)
    cache.db.close()
    if pool:
        pool.shutdown()


if __name__ == '__main__':
    main()
