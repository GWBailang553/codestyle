"""Optional cache around unchanged legacy feature functions."""
import hashlib
import json
import sqlite3
from pathlib import Path


def run(module, directory):
    directory = Path(directory)
    directory.mkdir(parents=True,exist_ok=True)
    db = sqlite3.connect(directory/'legacy.sqlite3')
    db.execute('CREATE TABLE IF NOT EXISTS cache(key TEXT PRIMARY KEY,value TEXT)')
    originals = {}
    def wrap(name):
        function = getattr(module,name)
        originals[name] = function
        def cached(code):
            key = 'legacy-1:'+name+':'+hashlib.sha256(code.encode()).hexdigest()
            row = db.execute('SELECT value FROM cache WHERE key=?',(key,)).fetchone()
            if row:
                value = json.loads(row[0])
                return tuple(value) if name=='normalized_views' else value
            value = function(code)
            db.execute('INSERT OR REPLACE INTO cache VALUES (?,?)',(key,json.dumps(value)))
            return value
        return cached
    try:
        for name in ('extract_features','normalized_views'):
            setattr(module,name,wrap(name))
        module.main()
        db.commit()
    finally:
        for name,function in originals.items():
            setattr(module,name,function)
        db.close()
