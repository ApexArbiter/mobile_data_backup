#!/usr/bin/env python3
"""Pack a complete Python, with every library the engine needs, into src-tauri/python/.

The app ships this folder inside its installer, so users never install Python or
libraries themselves. Run it before `cargo tauri build` (the GitHub build does).

    python3 scripts/bundle_python.py

Python comes from python-build-standalone (the same builds uv uses). The download is
checked against the release's published SHA-256 before it is used.
"""
import hashlib, json, os, shutil, subprocess, sys, tarfile, urllib.request
from pathlib import Path

TAG = '20261215'
VERSION = '3.12.16'
BASE = f'https://github.com/astral-sh/python-build-standalone/releases/download/{TAG}'
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'src-tauri' / 'python'
REQS = ROOT / 'src-tauri' / 'engine' / 'requirements.txt'
CACHE = ROOT / '.cache'

if sys.platform == 'win32':
    TRIPLE, PY = 'x86_64-pc-windows-msvc', OUT / 'python.exe'
elif sys.platform.startswith('linux'):
    TRIPLE, PY = 'x86_64-unknown-linux-gnu', OUT / 'bin' / 'python3'
else:
    sys.exit('Only Windows and Linux are supported.')
NAME = f'cpython-{VERSION}+{TAG}-{TRIPLE}-install_only_stripped.tar.gz'


def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'photo-backup-build'})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def main():
    CACHE.mkdir(exist_ok=True)
    arc = CACHE / NAME
    if not arc.exists():
        print(f'Downloading {NAME}')
        arc.write_bytes(get(f'{BASE}/{NAME}'))
    sums = get(f'{BASE}/SHA256SUMS').decode()
    want = next((l.split()[0] for l in sums.splitlines() if l.strip().endswith(NAME)), None)
    have = hashlib.sha256(arc.read_bytes()).hexdigest()
    if want != have:
        arc.unlink()
        sys.exit(f'Checksum does not match for {NAME}: expected {want}, got {have}')
    print('Checksum OK')

    # fresh folder each time (only this build folder, which this script owns)
    if OUT.exists():
        shutil.rmtree(OUT)
    with tarfile.open(arc) as t:
        t.extractall(OUT.parent, filter='data')  # the archive holds one top folder: python/
    print('Installing libraries:', ', '.join(l.split(';')[0].strip() for l in REQS.read_text().splitlines()
                                             if l.strip() and not l.startswith('#')))
    subprocess.run([str(PY), '-m', 'pip', 'install', '--no-compile', '--disable-pip-version-check', '--no-warn-script-location',
                    '--only-binary', ':all:', '-r', str(REQS)], check=True)

    # make it smaller: parts the engine never uses
    lib = OUT / ('Lib' if sys.platform == 'win32' else f'lib/python{VERSION.rsplit(".", 1)[0]}')
    for sub in ['test', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip', 'lib2to3', 'pydoc_data']:
        shutil.rmtree(lib / sub, ignore_errors=True)
    # extras of the iPhone library that the engine never loads (developer shells, web servers, pip)
    site = lib / 'site-packages'
    for name in ['jedi', 'parso', 'IPython', 'ipython_pygments_lexers', 'matplotlib_inline', 'stack_data',
                 'asttokens', 'executing', 'pure_eval', 'traitlets', 'fastapi', 'starlette', 'uvicorn', 'pip', 'av', 'gifs']:
        for p in list(site.glob(name)) + list(site.glob(name + '.libs')) + list(site.glob(name + '-*.dist-info')) + list(site.glob(name.lower() + '-*.dist-info')):
            shutil.rmtree(p, ignore_errors=True)
    for p in list(OUT.rglob('__pycache__')):
        shutil.rmtree(p, ignore_errors=True)
    for p in [OUT / 'include', OUT / 'share']:
        shutil.rmtree(p, ignore_errors=True)

    # check everything imports with the packed Python
    code = ('from pymobiledevice3.lockdown import create_using_usbmux; '
            'from pymobiledevice3.services.afc import AfcService; from pymobiledevice3.usbmux import list_devices; '
            'import PIL.Image, pillow_heif') + (', comtypes' if sys.platform == 'win32' else '')
    subprocess.run([str(PY), '-I', '-c', code + "; print('All libraries load')"], check=True)
    (OUT / '.gitkeep').touch()
    size = sum(f.stat().st_size for f in OUT.rglob('*') if f.is_file())
    print(f'Packed Python is ready: {OUT} ({size / 1e6:.0f} MB)')


if __name__ == '__main__':
    main()
