"""Build the lazy asset index from public static files. Run from maap."""
import base64
import hashlib
import json
import re
from pathlib import Path
import subprocess
import sys

OUTPUT = Path('cache-index.json')
ROOTS = ('map.svg', 'js', 'css', 'fonts', 'planshet', 'ship', 'sys3d')
EXT = {'.js', '.css', '.woff2', '.svg', '.webp', '.png', '.jpg', '.bin', '.dzi', '.json'}


def build():
    raw = subprocess.check_output(['git', 'ls-files', '-co', '--exclude-standard', '-z', '--', *ROOTS])
    files = {}
    for name in sorted(set(raw.decode('utf8').split('\0')) - {''}):
        path = Path(name)
        if any(s.lower().startswith(('.', 'scenic-dynamo-')) or s.lower().endswith('.env')
               for s in path.parts) or path.suffix.lower() not in EXT or not path.is_file():
            continue
        data = path.read_bytes()
        if path.suffix in {'.js', '.css', '.svg', '.dzi', '.json'}:
            data = data.replace(b'\r\n', b'\n')
        digest = base64.b64encode(hashlib.sha256(data).digest()[:16]).decode()[:22]
        files[name] = [digest, len(data)]
    if 'map.svg' not in files or 'js/main.js' not in files:
        raise ValueError('Run from maap, missing map assets')
    return files


if __name__ == '__main__':
    index = build()
    def version(path, pattern):
        return re.search(pattern, Path(path).read_text('utf8'))[1]

    app = version('index.html', r'js/main\.js\?v=(\d+)')
    versions = {
        'js/vendor/three/': version('sys3d/sys3d-view.js', r'three\.module\.min\.js\?v=(\d+)'),
        'js/': app, 'css/': app,
        'planshet/': version('js/planshet.js', r'const PV\s*=\s*(\d+);'),
        'sys3d/': version('js/system-view.js', r'const SYS3D_VERSION\s*=\s*(\d+);'),
        'ship/ship.js': version('ship/index.html', r'ship\.js\?v=(\d+)'),
        'ship/bg/': str(json.loads(Path('ship/bg/bg.json').read_text('utf-8-sig'))['v']),
        'ship/bld/': str(json.loads(Path('ship/bld/buildings.json').read_text('utf-8-sig'))['v']),
    }
    body = (json.dumps({'@versions': versions, **index}, ensure_ascii=False, separators=(',', ':')) + '\n').encode()
    print(len(index), 'files,', sum(v[1] for v in index.values()), 'bytes, index', len(body))
    # A Windows checkout may convert the final LF to CRLF after rebase.
    if OUTPUT.exists() and OUTPUT.read_bytes().replace(b'\r\n', b'\n') == body:
        print('Index current')
    elif '--check' in sys.argv:
        sys.exit('Stale cache-index.json. Run python tools/cache_manifest.py')
    else:
        OUTPUT.write_bytes(body)
