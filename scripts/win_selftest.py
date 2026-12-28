"""Windows build check: the direct-read code (used for phones) must copy a normal file exactly,
without the Windows copy window. Run with the packed Python."""
import hashlib, importlib.util, os, sys, tempfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('engine', root / 'src-tauri' / 'engine' / 'iphone_engine.py')
eng = importlib.util.module_from_spec(spec)
spec.loader.exec_module(eng)

src = Path(tempfile.mkdtemp()) / 'sample.bin'
src.write_bytes(os.urandom(9 * 1024 * 1024 + 123))  # more than two chunks


class Fake:
    Path = str(src)


m = eng.WindowsMtp()
m.items['x/sample.bin'] = Fake()
part = src.with_name('out.part')
m._call(m._read_stream, 'x/sample.bin', part)
a, b = hashlib.sha256(src.read_bytes()).hexdigest(), hashlib.sha256(part.read_bytes()).hexdigest()
print('direct read', 'OK' if a == b else 'MISMATCH', part.stat().st_size)
sys.exit(0 if a == b else 1)
