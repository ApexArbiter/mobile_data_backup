#!/usr/bin/env python3
# iPhone Photo Backup engine.
# Copies photos and videos from an iPhone (or an Android phone, with --source android) over the cable.
# It only READS from the phone and never deletes anything, on the phone or on the drive
# (the one exception: its own unfinished "*.part" temp file when a copy is stopped).
# It never opens or decodes a photo: it works with file names, sizes and dates only.
# Every message is one JSON object per line on stdout, for the app to read.
#
#   iphone_engine.py [--source iphone|android] [--adb PATH] info
#   iphone_engine.py pair
#   iphone_engine.py media  [filters]
#   iphone_engine.py copy   --dest FOLDER [--mount MOUNTPOINT] [--test N] [--workers N] [filters]
#   iphone_engine.py verify --dest FOLDER [--report-dir FOLDER] [filters]
#
#   iphone_engine.py get-adb --dir FOLDER        (download Google's Android platform-tools)
#   iphone_engine.py thumbd  --cache FOLDER      (thumbnail helper for the app's photo viewer)
#
# filters: --layout ym|y|ymd|flat   --no-edited   --types photo,video,sidecar,other
import argparse, asyncio, csv, hashlib, html, json, os, re, shutil, subprocess, sys, threading, time
from collections import deque, defaultdict
from datetime import datetime
from pathlib import Path

GB = 1024 ** 3
CHUNK = 4 * 1024 * 1024
SKIP_NAMES = {'not-copied.csv'}
KINDS = {
    'photo': {'.heic', '.heif', '.jpg', '.jpeg', '.png', '.dng', '.gif', '.tif', '.tiff', '.webp', '.bmp'},
    'video': {'.mov', '.mp4', '.m4v', '.avi', '.3gp', '.hevc'},
    'sidecar': {'.aae', '.xmp'},
}


def kind_of(name):
    ext = Path(name).suffix.lower()
    for k, exts in KINDS.items():
        if ext in exts:
            return k
    return 'other'


def emit(event, **kw):
    kw = {'event': event, **kw}
    print(json.dumps(kw, default=str), flush=True)


class DriveLost(Exception):
    pass


class PhoneError(Exception):
    """A phone problem, with a message for the user."""


class PhoneLost(PhoneError):
    """The phone was disconnected while copying."""


def is_connection_error(e):
    n = type(e).__name__
    return (isinstance(e, (ConnectionError, asyncio.IncompleteReadError, BrokenPipeError, PhoneLost))
            or 'Connection' in n or 'NotConnected' in n or 'NoDevice' in n)


def disk(fn, *args, **kw):
    # Anything that touches the drive goes through here, so a drive problem is never
    # mistaken for a phone problem (and the other way round).
    try:
        return fn(*args, **kw)
    except OSError as e:
        raise DriveLost(f'{e.strerror or type(e).__name__} ({type(e).__name__})') from e


async def connect(autopair=False, pair_timeout=None):
    from pymobiledevice3.lockdown import create_using_usbmux
    return await create_using_usbmux(autopair=autopair, pair_timeout=pair_timeout)


def device_dict(lk):
    v = lk.all_values
    return {
        'name': v.get('DeviceName'),
        'model': lk.display_name or v.get('ProductType'),
        'ios': v.get('ProductVersion'),
        'paired': bool(getattr(lk, 'paired', False)),
    }


async def close(lk):
    try:
        await lk.close()
    except Exception:
        pass


# ---------------------------------------------------------------- phone sources
# Both give the same file list: (path on phone, folder, name, size, born, modified, is_edited)
# and copy one file to the drive the same careful way (.part file, size check, rename).

class IphoneSource:
    def __init__(self, a):
        self.a = a

    async def __aenter__(self):
        from pymobiledevice3.services.afc import AfcService
        self.lk = await connect(autopair=False)
        self.info = device_dict(self.lk)
        emit('device', connected=True, **self.info)
        self._afc = AfcService(self.lk)
        self.afc = await self._afc.__aenter__()
        return self

    async def __aexit__(self, *exc):
        await self._afc.__aexit__(*exc)

    async def scan(self, edited=True):
        return await scan(self.afc, edited=edited)

    async def copy(self, job, prog, drive_ok):
        await copy_one(self.afc, job, prog, drive_ok)


ANDROID_DIRS = ('/sdcard/DCIM', '/sdcard/Pictures', '/sdcard/Movies')
NAME_DATE = re.compile(r'(?<!\d)(20\d\d)-?(\d\d)-?(\d\d)(?:[ _-]?(\d\d)[-_.]?(\d\d)[-_.]?(\d\d))?')


def date_from_name(name):
    # Android names often hold the capture time: IMG_20240131_142233.jpg, Screenshot_2024-01-31-14-22-33.png
    m = NAME_DATE.search(name)
    if not m:
        return None
    try:
        y, mo, d = int(m[1]), int(m[2]), int(m[3])
        h, mi, se = (int(m[4]), int(m[5]), int(m[6])) if m[4] else (12, 0, 0)
        dt = datetime(y, mo, d, h, mi, se)
        return dt if datetime(2000, 1, 1) < dt < datetime.now().replace(year=datetime.now().year + 1) else None
    except ValueError:
        return None


class Adb:
    def __init__(self, path):
        self.path = path if path and os.path.isfile(path) else shutil.which('adb')
        self.serial = None

    def run(self, *args, timeout=30):
        if not self.path:
            raise PhoneError('The Android tools are not installed yet.')
        cmd = [self.path] + (['-s', self.serial] if self.serial else []) + list(args)
        try:
            r = subprocess.run(cmd, capture_output=True, timeout=timeout, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise PhoneLost('The Android phone stopped answering. Check the cable and unlock it.')
        return r.returncode, r.stdout.decode('utf-8', 'replace'), r.stderr.decode('utf-8', 'replace')

    def devices(self):
        _, out, _ = self.run('devices', '-l')
        devs = []
        lines = out.splitlines()
        start = next((i + 1 for i, l in enumerate(lines) if l.startswith('List of devices')), len(lines))
        for line in lines[start:]:
            parts = line.strip().split(None, 1)
            if len(parts) < 2 or parts[0].startswith('*'):
                continue
            serial, rest = parts
            state = rest.split()[0] if rest else ''
            if rest.startswith('no permissions'):
                state = 'no_permissions'
            model = re.search(r'model:(\S+)', rest)
            devs.append({'serial': serial, 'state': state, 'model': model[1].replace('_', ' ') if model else ''})
        return devs

    def pick(self):
        devs = self.devices()
        ready = [d for d in devs if d['state'] == 'device']
        if ready:
            self.serial = ready[0]['serial']
            return ready[0], devs
        return None, devs

    def prop(self, name):
        _, out, _ = self.run('shell', 'getprop', name)
        return out.strip()

    def describe(self):
        brand = self.prop('ro.product.brand').capitalize()
        model = self.prop('ro.product.model')
        name = self.prop('persist.sys.device_name') or self.prop('ro.product.marketname') or model
        info = {'name': name or 'Android phone', 'model': ' '.join(x for x in (brand, model) if x),
                'android': self.prop('ro.build.version.release'), 'paired': True, 'kind': 'android'}
        code, out, _ = self.run('shell', 'df', '-k', '/sdcard')
        try:
            cols = out.strip().splitlines()[-1].split()
            info['phone_total'] = int(cols[1]) * 1024
            info['phone_free'] = int(cols[3]) * 1024
        except (IndexError, ValueError):
            pass
        return info


def android_problem(devs):
    states = {d['state'] for d in devs}
    if not devs:
        return None
    if 'unauthorized' in states:
        return 'unauthorized'
    if 'no_permissions' in states:
        return 'no_permissions'
    return 'offline'


class AndroidSource:
    def __init__(self, a):
        self.a = a
        self.adb = Adb(a.adb)

    async def __aenter__(self):
        dev, devs = self.adb.pick()
        if not dev:
            p = android_problem(devs)
            raise PhoneError({
                None: 'No Android phone found. Plug it in, unlock it and turn on USB debugging.',
                'unauthorized': 'Unlock the Android phone and tap Allow on the USB debugging question.',
                'no_permissions': 'This computer is not allowed to use the phone yet. Install the Android USB rules in the app.',
            }.get(p, 'The Android phone is not ready. Unplug it, plug it in again and unlock it.'))
        self.info = self.adb.describe()
        emit('device', connected=True, **self.info)
        return self

    async def __aexit__(self, *exc):
        pass

    async def scan(self, edited=True):
        sh = ('for d in ' + ' '.join(ANDROID_DIRS) + '; do [ -d "$d" ] && '
              'find "$d" -type f ! -path "*/.*" -exec stat -c "%s|%Y|%n" {} + ; done 2>/dev/null')
        emit('scan', stage='originals', folder=0, folders=1, files=0)
        code, out, err = await asyncio.to_thread(self.adb.run, 'shell', sh, timeout=900)
        if code != 0 and not out.strip():
            raise PhoneLost('Could not read the Android phone. Unlock it and check the cable.')
        files = []
        for line in out.splitlines():
            parts = line.rstrip('\r').split('|', 2)
            if len(parts) != 3 or not parts[0].isdigit():
                continue
            size, mtime, path = int(parts[0]), int(parts[1]), parts[2]
            folder, name = path.rsplit('/', 1) if '/' in path else ('', path)
            mod = datetime.fromtimestamp(mtime)
            born = date_from_name(name) or mod
            files.append((path, folder.rsplit('/', 1)[-1], name, size, born, mod, False))
            if len(files) % 1000 == 0:
                emit('scan', stage='originals', folder=0, folders=1, files=len(files))
        files.sort()
        emit('scanned', files=len(files), originals=len(files), edited=0, bytes=sum(f[3] for f in files), folders=1)
        return files

    async def copy(self, job, prog, drive_ok):
        p, target, size, mod = job
        if not drive_ok():
            raise DriveLost('the drive was disconnected')
        disk(target.parent.mkdir, parents=True, exist_ok=True)
        part = target.with_name(target.name + '.part')
        prog.inflight.add(part)
        proc = await asyncio.create_subprocess_exec(
            self.adb.path, '-s', self.adb.serial, 'pull', p, str(part),
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            _, err = await asyncio.wait_for(proc.communicate(), timeout=max(180, size / 1e6))
            err = err.decode('utf-8', 'replace')
            if proc.returncode != 0:
                if not drive_ok():
                    raise DriveLost('the drive was disconnected')
                low = err.lower()
                if 'no devices' in low or 'offline' in low or ('device' in low and 'not found' in low):
                    raise PhoneLost('The Android phone was disconnected. Plug it in again and unlock it.')
                raise ValueError(err.strip().splitlines()[-1] if err.strip() else 'adb pull failed')
            if disk(part.stat).st_size != size:
                raise ValueError(f'got {part.stat().st_size} of {size} bytes')
            disk(os.replace, part, target)
            disk(os.utime, target, (mod.timestamp(), mod.timestamp()))
            prog.b += size
            prog.n += 1
        except BaseException:
            if proc.returncode is None:
                proc.kill()
                try:
                    await asyncio.wait_for(proc.wait(), 5)
                except BaseException:
                    pass
            try:  # remove our own unfinished temp file, never anything else
                part.unlink()
            except OSError:
                pass
            raise
        finally:
            prog.inflight.discard(part)


def source(a):
    return AndroidSource(a) if a.source == 'android' else IphoneSource(a)


# ---------------------------------------------------------------- info / pair

async def cmd_info_android(a):
    adb = Adb(a.adb)
    if not adb.path:
        emit('device', connected=False, problem='no_adb', kind='android')
        return 0
    dev, devs = await asyncio.to_thread(adb.pick)
    if not dev:
        p = android_problem(devs)
        emit('device', connected=bool(devs), paired=False, problem=p, kind='android',
             model=(devs[0]['model'] if devs else ''))
        return 0
    emit('device', connected=True, **await asyncio.to_thread(adb.describe))
    return 0


async def cmd_pair_android(a):
    adb = Adb(a.adb)
    for _ in range(45):
        dev, devs = await asyncio.to_thread(adb.pick)
        if dev:
            emit('pair', status='trusted', **await asyncio.to_thread(adb.describe))
            return 0
        emit('pair', status='waiting', detail=android_problem(devs) or 'none')
        await asyncio.sleep(2)
    emit('pair', status='timeout')
    return 1


async def cmd_info(a):
    if a.source == 'android':
        return await cmd_info_android(a)
    from pymobiledevice3.usbmux import list_devices
    try:
        devs = await list_devices()
    except Exception as e:
        emit('device', connected=False, problem='usbmuxd', detail=type(e).__name__)
        return 0
    if not [d for d in devs if d.connection_type == 'USB']:
        emit('device', connected=False)
        return 0
    try:
        lk = await connect(autopair=False)
    except Exception as e:
        n = type(e).__name__
        emit('device', connected=True, paired=False,
             problem='locked' if 'Password' in n else 'not_trusted', detail=n)
        return 0
    info = device_dict(lk)
    try:  # storage numbers, if the phone gives them
        disk_info = await lk.get_value(domain='com.apple.disk_usage')
        info['phone_total'] = disk_info.get('TotalDiskCapacity')
        info['phone_free'] = disk_info.get('AmountDataAvailable')
    except Exception:
        pass
    emit('device', connected=True, **info)
    await close(lk)
    return 0


async def cmd_pair(a):
    if a.source == 'android':
        return await cmd_pair_android(a)
    last = ''
    for _ in range(40):
        try:
            lk = await connect(autopair=True, pair_timeout=30)
            if lk.paired:
                emit('pair', status='trusted', **device_dict(lk))
                await close(lk)
                return 0
            await close(lk)
        except Exception as e:
            last = type(e).__name__
            if 'UserDenied' in last:
                emit('pair', status='denied')
                return 1
            emit('pair', status='waiting', detail=last)
        await asyncio.sleep(2)
    emit('pair', status='timeout', detail=last)
    return 1


# ---------------------------------------------------------------- scan / filter / plan
# A file is (phone path, DCIM folder, name, size, born, modified, is_edited)

async def scan(afc, edited=True):
    out, sem = [], asyncio.Semaphore(16)

    async def one(d, n):
        async with sem:
            p = f'/DCIM/{d}/{n}'
            s = await afc.stat(p)
            if s.get('st_ifmt') == 'S_IFREG':
                out.append((p, d, n, s['st_size'], s['st_birthtime'], s['st_mtime'], False))

    dirs = sorted(x for x in await afc.listdir('/DCIM') if not x.startswith('.'))
    for i, d in enumerate(dirs, 1):
        if (await afc.stat('/DCIM/' + d)).get('st_ifmt') != 'S_IFDIR':
            continue
        await asyncio.gather(*(one(d, n) for n in await afc.listdir('/DCIM/' + d) if n not in ('.', '..')))
        emit('scan', stage='originals', folder=i, folders=len(dirs), files=len(out))

    originals = len(out)
    found = []
    if edited:
        # Edited photos/videos are kept apart from the originals: copy them too, next to the original.
        born = {(d, Path(n).stem): b for _, d, n, _, b, _, _ in out}
        base = '/PhotoData/Mutations/DCIM'

        async def edit(d, item):
            async with sem:
                adj = f'{base}/{d}/{item}/Adjustments'
                try:
                    names = await afc.listdir(adj)
                except Exception as e:
                    if 'NotFound' in type(e).__name__:
                        return
                    raise
                for n in names:
                    if n.startswith('FullSizeRender.'):
                        s = await afc.stat(f'{adj}/{n}')
                        found.append((f'{adj}/{n}', d, f'{item} (edited){Path(n).suffix}', s['st_size'],
                                      born.get((d, item), s['st_birthtime']), s['st_mtime'], True))

        if await afc.exists(base):
            mdirs = [x for x in await afc.listdir(base) if not x.startswith('.')]
            for i, d in enumerate(mdirs, 1):
                await asyncio.gather(*(edit(d, it) for it in await afc.listdir(f'{base}/{d}') if not it.startswith('.')))
                emit('scan', stage='edited', folder=i, folders=len(mdirs), files=len(out) + len(found))
    out += found
    out.sort()
    emit('scanned', files=len(out), originals=originals, edited=len(found),
         bytes=sum(x[3] for x in out), folders=len(dirs))
    return out


def apply_filters(files, a):
    types = set((a.types or 'photo,video,sidecar,other').split(','))
    return [f for f in files if kind_of(f[2]) in types]


def folder_for(dest, born, layout):
    if layout == 'flat':
        return dest
    if layout == 'y':
        return dest / f'{born:%Y}'
    if layout == 'ymd':
        return dest / f'{born:%Y}' / f'{born:%Y-%m}' / f'{born:%Y-%m-%d}'
    return dest / f'{born:%Y}' / f'{born:%Y-%m}'


def plan(files, dest, layout='ym'):
    used, jobs = set(), []
    for p, d, n, size, born, mod, _ in files:
        folder = folder_for(dest, born, layout)
        target = folder / n
        if str(target).lower() in used:  # same name twice in one folder: keep both
            target = folder / f'{Path(n).stem}_{d}{Path(n).suffix}'
        used.add(str(target).lower())
        jobs.append((p, target, size, mod))
    return jobs


def add_filter_args(p):
    p.add_argument('--layout', default='ym', choices=['ym', 'y', 'ymd', 'flat'])
    p.add_argument('--no-edited', action='store_true')
    p.add_argument('--types', default='photo,video,sidecar,other')


# ---------------------------------------------------------------- media (summary, no copy)

async def cmd_media(a):
    async with source(a) as src:
        files = apply_filters(await src.scan(edited=not a.no_edited), a)
    kinds = defaultdict(lambda: [0, 0])
    years = defaultdict(lambda: [0, 0])
    months = defaultdict(lambda: [0, 0])
    exts = defaultdict(lambda: [0, 0])
    for p, d, n, size, born, mod, ed in files:
        k = 'edited' if ed else kind_of(n)
        for bucket, key in ((kinds, k), (years, f'{born:%Y}'), (months, f'{born:%Y-%m}'),
                            (exts, Path(n).suffix.upper().lstrip('.') or '(none)')):
            bucket[key][0] += 1
            bucket[key][1] += size
    largest = sorted(files, key=lambda f: -f[3])[:15]
    dates = [f[4] for f in files]
    emit('media', files=len(files), bytes=sum(f[3] for f in files),
         kinds={k: {'files': v[0], 'bytes': v[1]} for k, v in kinds.items()},
         years=[{'key': k, 'files': v[0], 'bytes': v[1]} for k, v in sorted(years.items())],
         months=[{'key': k, 'files': v[0], 'bytes': v[1]} for k, v in sorted(months.items())],
         exts=[{'key': k, 'files': v[0], 'bytes': v[1]} for k, v in sorted(exts.items(), key=lambda x: -x[1][1])],
         largest=[{'name': f[2], 'bytes': f[3], 'date': f'{f[4]:%Y-%m-%d}'} for f in largest],
         first=f'{min(dates):%Y-%m-%d}' if dates else None, last=f'{max(dates):%Y-%m-%d}' if dates else None)
    return 0


# ---------------------------------------------------------------- copy

class Progress:
    def __init__(self, files, size, n0, b0):
        self.files, self.size, self.n, self.b = files, size, n0, b0
        self.h = deque([(time.time(), b0)])
        self.name = ''
        self.inflight = set()  # Android: .part files being written by adb right now

    def done_bytes(self):
        extra = 0
        for p in list(self.inflight):
            try:
                extra += os.path.getsize(p)
            except OSError:
                pass
        return self.b + extra

    def send(self):
        now = time.time()
        b = min(self.done_bytes(), self.size)
        self.h.append((now, b))
        while len(self.h) > 2 and now - self.h[0][0] > 30:
            self.h.popleft()
        dt = now - self.h[0][0]
        sp = (b - self.h[0][1]) / dt if dt > 1 else 0
        left = (self.size - b) / sp if sp > 1000 else None
        emit('progress', files_done=self.n, files_total=self.files, bytes_done=b,
             bytes_total=self.size, speed=sp, eta=left, current=self.name)


async def copy_one(afc, job, prog, drive_ok):
    p, target, size, mod = job
    if not drive_ok():
        raise DriveLost('the drive was disconnected')
    disk(target.parent.mkdir, parents=True, exist_ok=True)
    part = target.with_name(target.name + '.part')
    got = 0
    h = await asyncio.wait_for(afc.fopen(p), 60)
    try:
        f = disk(open, part, 'wb')
        try:
            while got < size:
                c = await asyncio.wait_for(afc.pread(h, min(CHUNK, size - got), got), 60)
                if not c:
                    break
                disk(f.write, c)
                got += len(c)
                prog.b += len(c)
            disk(f.flush)
            disk(os.fsync, f.fileno())
        finally:
            try:
                f.close()
            except OSError:
                pass
        if got != size or disk(part.stat).st_size != size:
            raise ValueError(f'got {got} of {size} bytes')
        disk(os.replace, part, target)
        disk(os.utime, target, (mod.timestamp(), mod.timestamp()))
        prog.n += 1
    except BaseException:
        prog.b -= got
        try:  # remove our own unfinished temp file, never anything else
            part.unlink()
        except OSError:
            pass
        raise
    finally:
        try:
            await asyncio.wait_for(afc.fclose(h), 10)
        except Exception:
            pass


async def cmd_copy(a):
    dest = Path(a.dest).absolute()
    mount = Path(a.mount).absolute() if a.mount else None
    if mount and (not os.path.ismount(mount) or mount not in [dest, *dest.parents]):
        emit('error', code='drive_missing', message=f'The drive is not connected at {mount}.')
        return 3
    disk(dest.mkdir, parents=True, exist_ok=True)
    dev0 = disk(os.stat, dest).st_dev

    def drive_ok():
        try:
            return os.stat(dest).st_dev == dev0 and (mount is None or os.path.ismount(mount))
        except OSError:
            return False

    emit('start', dest=str(dest))
    async with source(a) as src:
        jobs = plan(apply_filters(await src.scan(edited=not a.no_edited), a), dest, a.layout)
        if a.test:
            step = max(1, len(jobs) // a.test)
            jobs = list(dict.fromkeys(jobs[::step][:a.test]))
        todo, n0, b0 = [], 0, 0
        for j in jobs:
            try:
                same = j[1].stat().st_size == j[2]
            except FileNotFoundError:
                same = False
            if same:
                n0, b0 = n0 + 1, b0 + j[2]
            else:
                todo.append(j)
        need = sum(j[2] for j in todo)
        free = disk(shutil.disk_usage, dest).free
        emit('plan', files=len(jobs), bytes=sum(j[2] for j in jobs), skip_files=n0, skip_bytes=b0,
             todo_files=len(todo), todo_bytes=need, free_bytes=free)
        if free < need + 2 * GB:
            emit('error', code='no_space', message=f'Not enough space on the drive: need {need / GB:.1f} GB, '
                                                   f'only {free / GB:.1f} GB free.')
            return 1
        prog = Progress(len(jobs), sum(j[2] for j in jobs), n0, b0)
        q, failed, t0 = deque(todo), [], time.time()

        async def worker():
            while q:
                j = q.popleft()
                prog.name = j[1].name
                for attempt in (1, 2):
                    try:
                        await src.copy(j, prog, drive_ok)
                        break
                    except DriveLost:
                        raise
                    except Exception as e:
                        if is_connection_error(e):
                            raise
                        if attempt == 2:  # this one file could not be read: note it and go on
                            failed.append((j[0], j[2], f'{type(e).__name__}: {e}'))
                            emit('file_failed', file=j[0], reason=type(e).__name__)

        async def ticker():
            while True:
                prog.send()
                await asyncio.sleep(0.5)

        tick = asyncio.create_task(ticker())
        ws = [asyncio.create_task(worker()) for _ in range(max(1, min(a.workers, 6)))]
        try:
            await asyncio.gather(*ws)
        finally:
            for w in ws:
                w.cancel()
            tick.cancel()
            await asyncio.gather(*ws, tick, return_exceptions=True)
            prog.send()
        dt = time.time() - t0
        csv_path = dest / 'not-copied.csv'
        if failed:
            with open(csv_path, 'w', newline='', encoding='utf-8-sig') as f:
                csv.writer(f).writerows([('File', 'Size', 'Reason'), *failed])
        emit('done', files_done=prog.n, files_total=len(jobs), bytes_done=prog.b, bytes_total=prog.size,
             copied_now=len(todo) - len(failed), skipped=n0, failed=len(failed),
             failed_list=str(csv_path) if failed else None, seconds=dt,
             avg_speed=(prog.b - b0) / max(dt, .1), test=bool(a.test))
        return 4 if failed else 0


# ---------------------------------------------------------------- verify (media check) + reports

def write_reports(rows, out_dir, summary):
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime('%Y-%m-%d_%H%M')
    csv_p = out_dir / f'backup-report-{stamp}.csv'
    html_p = out_dir / f'backup-report-{stamp}.html'
    head = ('Status', 'File on phone', 'Saved as', 'Size (bytes)', 'Size on drive', 'Date on phone', 'Date on drive')
    with open(csv_p, 'w', newline='', encoding='utf-8-sig') as f:
        csv.writer(f).writerows([head, *rows])
    color = {'OK': '#1a7f37', 'MISSING': '#c62828', 'SIZE DIFFERS': '#c62828', 'DATE DIFFERS': '#9a6700'}
    trs = ''.join(
        '<tr>' + ''.join(
            f'<td style="color:{color.get(c, "inherit")};font-weight:600">{html.escape(str(c))}</td>' if i == 0
            else f'<td>{html.escape(str(c))}</td>' for i, c in enumerate(r)) + '</tr>'
        for r in rows)
    s = summary
    doc = f"""<!doctype html><html><head><meta charset="utf-8"><title>iPhone backup report {stamp}</title>
<style>body{{font-family:system-ui,sans-serif;margin:32px;color:#17202b}}h1{{font-size:22px}}
table{{border-collapse:collapse;font-size:13px;width:100%}}td,th{{border-bottom:1px solid #dde3ea;padding:5px 8px;text-align:left}}
th{{background:#f4f6f9;position:sticky;top:0}}.k{{display:inline-block;margin:0 18px 12px 0}}.k b{{display:block;font-size:20px}}</style></head>
<body><h1>iPhone backup report</h1><p>{html.escape(s['device'] or '')} · checked {datetime.now():%Y-%m-%d %H:%M} · folder {html.escape(s['dest'])}</p>
<div><span class="k"><b>{s['phone_files']:,}</b>files on phone</span><span class="k"><b>{s['phone_bytes'] / GB:.2f} GB</b>on phone</span>
<span class="k"><b>{s['ok']:,}</b>OK on drive</span><span class="k"><b>{s['missing']:,}</b>missing</span>
<span class="k"><b>{s['wrong_size']:,}</b>size differs</span><span class="k"><b>{s['date_diff']:,}</b>date differs</span></div>
<table><thead><tr>{''.join(f'<th>{h}</th>' for h in head)}</tr></thead><tbody>{trs}</tbody></table></body></html>"""
    html_p.write_text(doc, encoding='utf-8')
    return str(csv_p), str(html_p)


async def cmd_verify(a):
    dest = Path(a.dest).absolute()
    if not dest.is_dir():
        emit('error', code='drive_missing', message=f'Folder not found: {dest}')
        return 3
    dev = {}
    async with source(a) as src:
        dev = src.info
        files = apply_filters(await src.scan(edited=not a.no_edited), a)
    jobs = plan(files, dest, a.layout)
    ok, missing, wrong, date_diff, rows = 0, [], [], [], []
    ok_bytes = todo_bytes = 0
    for i, (p, target, size, mod) in enumerate(jobs):
        rel = str(target.relative_to(dest))
        try:
            st = target.stat()
        except FileNotFoundError:
            missing.append(rel)
            todo_bytes += size
            rows.append(('MISSING', p, rel, size, '', f'{mod:%Y-%m-%d %H:%M:%S}', ''))
            continue
        ddate = datetime.fromtimestamp(st.st_mtime)
        if st.st_size != size:
            wrong.append(rel)
            todo_bytes += size
            status = 'SIZE DIFFERS'
        elif abs(st.st_mtime - mod.timestamp()) > 2:
            date_diff.append(rel)
            status = 'DATE DIFFERS'
            ok += 1  # same size: the photo is there, only the file date is different
            ok_bytes += size
        else:
            status = 'OK'
            ok += 1
            ok_bytes += size
        rows.append((status, p, rel, size, st.st_size, f'{mod:%Y-%m-%d %H:%M:%S}', f'{ddate:%Y-%m-%d %H:%M:%S}'))
        if i % 500 == 0:
            emit('scan', stage='checking', files=i, folders=len(jobs), folder=i)
    expected = {str(t) for _, t, s, _ in jobs}
    empty_ok = {str(t) for _, t, s, _ in jobs if s == 0}
    parts, empty, extra = [], [], 0
    for root, _, names in os.walk(dest):
        if a.report_dir and Path(root) == Path(a.report_dir).absolute():
            continue
        for n in names:
            f = os.path.join(root, n)
            if n.endswith('.part'):
                parts.append(os.path.relpath(f, dest))
                continue
            if n in SKIP_NAMES and root == str(dest):
                continue
            if f not in expected:
                extra += 1
            elif os.path.getsize(f) == 0 and f not in empty_ok:
                empty.append(os.path.relpath(f, dest))
    summary = dict(device=dev.get('name'), dest=str(dest), phone_files=len(jobs),
                   phone_bytes=sum(j[2] for j in jobs), ok=ok, missing=len(missing), wrong_size=len(wrong),
                   date_diff=len(date_diff), ok_bytes=ok_bytes, todo_bytes=todo_bytes)
    reports = None
    if a.report_dir:
        try:
            reports = write_reports(rows, Path(a.report_dir), summary)
        except OSError as e:
            emit('report_failed', message=str(e))
    emit('verify', **summary, missing_list=missing[:50], wrong_list=wrong[:50], date_list=date_diff[:50],
         part_files=len(parts), part_list=parts[:50], empty=len(empty), empty_list=empty[:50],
         extra_on_drive=extra, not_copied_csv=(dest / 'not-copied.csv').exists(),
         report_csv=reports[0] if reports else None, report_html=reports[1] if reports else None,
         all_good=not (missing or wrong or parts or empty))
    return 0


# ---------------------------------------------------------------- Android tools download

def cmd_get_adb(a):
    import urllib.request, zipfile
    plat = {'win32': 'windows', 'darwin': 'darwin'}.get(sys.platform, 'linux')
    url = f'https://dl.google.com/android/repository/platform-tools-latest-{plat}.zip'
    out = Path(a.dir)
    out.mkdir(parents=True, exist_ok=True)
    zpath = out / 'platform-tools.zip'
    emit('log', text=f'Downloading Android platform-tools from Google…')
    with urllib.request.urlopen(url, timeout=60) as r, open(zpath, 'wb') as f:
        total, got = int(r.headers.get('Content-Length') or 0), 0
        while True:
            c = r.read(256 * 1024)
            if not c:
                break
            f.write(c)
            got += len(c)
            emit('log', text=f'Downloaded {got / 1e6:.1f} of {total / 1e6:.1f} MB', pct=got / total * 100 if total else None)
    with zipfile.ZipFile(zpath) as z:
        z.extractall(out)
    zpath.unlink()
    adb = out / 'platform-tools' / ('adb.exe' if plat == 'windows' else 'adb')
    if plat != 'windows':
        adb.chmod(0o755)
    emit('log', text='Android tools are ready.', done=True, adb=str(adb))
    return 0


# ---------------------------------------------------------------- thumbnails for the photo viewer
# Reads requests (one JSON per line: {"path":..., "px":360}) on stdin, answers {"event":"thumb",...}.
# Pictures are made only for the app's own viewer and kept in the app's cache folder.

PIL_EXTS = {'.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.heic', '.heif', '.dng'}
VIDEO_EXTS = KINDS['video']


def make_thumb(src, dst, px):
    from PIL import Image, ImageOps
    ext = Path(src).suffix.lower()
    if ext in VIDEO_EXTS:
        import av
        with av.open(src) as c:
            st = c.streams.video[0]
            dur = float(c.duration or 0) / 1e6
            if dur > 2:
                c.seek(int(min(1.0, dur / 3) * 1e6))
            frame = next(c.decode(st))
            im = frame.to_image()
            meta = {'duration': dur, 'w': st.codec_context.width, 'h': st.codec_context.height}
    else:
        if ext in ('.heic', '.heif'):
            import pillow_heif
            pillow_heif.register_heif_opener()
        im = Image.open(src)
        w, h = im.size
        if im.getexif().get(0x0112, 1) in (5, 6, 7, 8):  # photo is stored turned on its side
            w, h = h, w
        meta = {'w': w, 'h': h}
        if im.format == 'JPEG':
            im.draft('RGB', (px, px))
        im = ImageOps.exif_transpose(im)
    im = im.convert('RGB')
    im.thumbnail((px, px))
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix('.tmp')
    im.save(tmp, 'JPEG', quality=82, optimize=True)
    os.replace(tmp, dst)
    return meta


def cmd_thumbd(a):
    cache = Path(a.cache)
    cache.mkdir(parents=True, exist_ok=True)
    jobs, cv, out_lock = deque(), threading.Condition(), threading.Lock()

    def say(**kw):
        with out_lock:
            emit('thumb', **kw)

    def work():
        while True:
            with cv:
                while not jobs:
                    cv.wait()
                req = jobs.pop()  # newest first: what is on screen now
            path, px = req.get('path', ''), int(req.get('px') or 360)
            try:
                st = os.stat(path)
                key = hashlib.sha1(f'{path}|{st.st_size}|{st.st_mtime_ns}|{px}'.encode()).hexdigest()
                dst = cache / key[:2] / f'{key}.jpg'
                meta_p = dst.with_suffix('.json')
                if dst.exists():
                    meta = json.loads(meta_p.read_text()) if meta_p.exists() else {}
                else:
                    meta = make_thumb(path, dst, px)
                    meta_p.write_text(json.dumps(meta))
                say(path=path, px=px, thumb=str(dst), **meta)
            except Exception as e:
                say(path=path, px=px, thumb=None, error=type(e).__name__)

    for _ in range(max(2, min(4, (os.cpu_count() or 2) // 2))):
        threading.Thread(target=work, daemon=True).start()
    for line in sys.stdin:
        try:
            req = json.loads(line)
        except ValueError:
            continue
        if req.get('clear'):
            with cv:
                jobs.clear()
            continue
        with cv:
            jobs.append(req)
            if len(jobs) > 3000:
                jobs.popleft()
            cv.notify()
    return 0


# ---------------------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--source', default='iphone', choices=['iphone', 'android'])
    ap.add_argument('--adb')
    sub = ap.add_subparsers(dest='cmd', required=True)
    g = sub.add_parser('get-adb')
    g.add_argument('--dir', required=True)
    t = sub.add_parser('thumbd')
    t.add_argument('--cache', required=True)
    sub.add_parser('info')
    sub.add_parser('pair')
    m = sub.add_parser('media')
    add_filter_args(m)
    c = sub.add_parser('copy')
    c.add_argument('--dest', required=True)
    c.add_argument('--mount')
    c.add_argument('--test', type=int, default=0)
    c.add_argument('--workers', type=int, default=2)
    add_filter_args(c)
    v = sub.add_parser('verify')
    v.add_argument('--dest', required=True)
    v.add_argument('--report-dir')
    add_filter_args(v)
    a = ap.parse_args()
    if a.cmd == 'get-adb':
        try:
            return cmd_get_adb(a)
        except Exception as e:
            emit('log', text=f'Download failed: {e}', error=True)
            return 1
    if a.cmd == 'thumbd':
        return cmd_thumbd(a)
    if a.source == 'iphone':
        try:
            import pymobiledevice3  # noqa: F401
        except ImportError:
            emit('error', code='engine_missing', message='The iPhone library is not installed yet.')
            return 6
    cmds = {'info': cmd_info, 'pair': cmd_pair, 'media': cmd_media, 'copy': cmd_copy, 'verify': cmd_verify}
    try:
        return asyncio.run(cmds[a.cmd](a))
    except KeyboardInterrupt:
        emit('stopped', message='Stopped. Run it again to continue: finished files are skipped.')
        return 2
    except DriveLost as e:
        emit('error', code='drive', message=f'Could not write to the drive: {e}. Check its cable and USB port.')
        return 3
    except PhoneError as e:
        emit('error', code='phone', message=str(e))
        return 5
    except Exception as e:
        n = type(e).__name__
        if a.source == 'android':
            emit('error', code='phone', message=f'The Android phone connection failed ({n}). '
                                                'Unlock it, check the cable, then try again.')
        elif 'Password' in n or 'NotPaired' in n or 'Pairing' in n:
            emit('error', code='not_trusted', message='Unlock the iPhone and tap Trust, then try again.')
        else:
            emit('error', code='phone', message=f'The iPhone connection failed ({n}). '
                                                'Unlock it, check the cable, then try again.')
        return 5


if __name__ == '__main__':
    sys.exit(main())
