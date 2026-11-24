#!/usr/bin/env python3
"""Fractal Dream video analyzer: turns a video (local file or URL) into a story JSON.

Links are streamed (ffmpeg reads the media URL from yt-dlp; nothing is saved), with a temp-file\ndownload as fallback or with --download. Stdlib only. Needs ffmpeg + ffprobe, and yt-dlp for URLs (looked up on PATH, in
%LOCALAPPDATA%\\FractalDream\\tools, next to this script in tools\\, and in WinGet\\Links).

  python -I analyze_video.py VIDEO_OR_URL [--name N] [--length X] [--fps F] [--window S]
                             [--phases N] [--out FILE] [--progress FILE]
  python -I analyze_video.py --info URL    metadata only (title, duration, size), no download
  python -I analyze_video.py --check       which tools are available (JSON)

Progress file: one line "<pid> <stage> <fraction> <text>", stage = start/download/analyze/done/
error/cancelled; "done" carries the output path. Creating "<progress>.cancel" cancels cleanly
(SIGINT/SIGTERM too). Exit 0 = success (prints the story path), 1 = error, 2 = cancelled.
"""
import argparse
import bisect
import colorsys
import glob
import json
import math
import operator
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

W, H = 64, 36                     # analysis resolution
FRAME_BYTES = W * H * 3
FORMAT = 'bv*[height<=360]/b[height<=360]/wv*/w'   # ~2 MB per minute; video only is enough
INSTALL = {'ffmpeg': 'winget install Gyan.FFmpeg', 'ffprobe': 'winget install Gyan.FFmpeg',
           'yt-dlp': 'winget install yt-dlp.yt-dlp'}
NO_WINDOW = 0x08000000 if os.name == 'nt' else 0


class Cancelled(Exception):
    pass


class Failure(Exception):
    """A friendly one-line error for the user."""


# ---------------------------------------------------------------- tools and processes

def find_tool(name):
    exe = name + ('.exe' if os.name == 'nt' else '')
    here = os.path.dirname(os.path.abspath(__file__))
    local = os.environ.get('LOCALAPPDATA', '')
    dirs = [os.path.join(here, 'tools'), os.path.join(local, 'FractalDream', 'tools')] if local else \
           [os.path.join(here, 'tools')]
    for d in dirs:
        for sub in ('', 'bin'):
            p = os.path.join(d, sub, exe)
            if os.path.isfile(p):
                return p
    p = shutil.which(name)
    if p:
        return p
    # A freshly installed tool may be missing from the PATH of an already running parent:
    # read the current PATH from the registry, then look in winget's links and package folders.
    for d in registry_path():
        p = os.path.join(d, exe)
        if os.path.isfile(p):
            return p
    if local:
        winget = os.path.join(local, 'Microsoft', 'WinGet')
        p = os.path.join(winget, 'Links', exe)
        if os.path.isfile(p):
            return p
        hits = sorted(glob.glob(os.path.join(winget, 'Packages', '*', exe)) +
                      glob.glob(os.path.join(winget, 'Packages', '*', '*', 'bin', exe)))
        if hits:
            return hits[0]
    return None


def registry_path():
    if os.name != 'nt':
        return []
    import winreg
    out = []
    for root, key in ((winreg.HKEY_CURRENT_USER, 'Environment'),
                      (winreg.HKEY_LOCAL_MACHINE, r'SYSTEM\CurrentControlSet\Control\Session Manager\Environment')):
        try:
            with winreg.OpenKey(root, key) as k:
                val = winreg.QueryValueEx(k, 'Path')[0]
            out += [os.path.expandvars(x.strip('"')) for x in val.split(';') if x.strip()]
        except OSError:
            pass
    return out


def need(name):
    p = find_tool(name)
    if not p:
        raise Failure(f'{name} was not found. Install it with: {INSTALL[name]}')
    return p


class Runner:
    """Starts child processes and kills the current one on cancel."""

    def __init__(self):
        self.cancelled = False
        self.children = []
        self.lock = threading.Lock()

    def cancel(self):
        self.cancelled = True
        with self.lock:
            for c in self.children:
                if c.poll() is None:
                    try:
                        c.kill()
                    except OSError:
                        pass

    def check(self):
        if self.cancelled:
            raise Cancelled()

    def popen(self, cmd, **kw):
        self.check()
        env = dict(os.environ, PYTHONIOENCODING='utf-8')
        kw.setdefault('stdin', subprocess.DEVNULL)
        p = subprocess.Popen(cmd, creationflags=NO_WINDOW, env=env, **kw)
        with self.lock:
            self.children = [c for c in self.children if c.poll() is None] + [p]
        if self.cancelled:
            self.cancel()
        return p

    def capture(self, cmd):
        p = self.popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate()
        self.check()
        if p.returncode:
            raise Failure(last_error(err.decode('utf-8', 'replace')) or f'{os.path.basename(cmd[0])} failed')
        return out.decode('utf-8', 'replace')


RUN = Runner()


def last_error(text):
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    errs = [l for l in lines if l.startswith('ERROR:')]
    msg = (errs or lines or [''])[-1]
    return re.sub(r'^ERROR:\s*(\[[^\]]+\]\s*)?', '', msg)[:300]


class Progress:
    def __init__(self, path):
        self.path = path
        self.cancel_path = path + '.cancel' if path else None
        self.last = 0.0
        self.stage = None

    def write(self, stage, frac, text, force=False):
        now = time.monotonic()
        if not force and stage == self.stage and now - self.last < 0.25:
            return
        self.last, self.stage = now, stage
        text = ' '.join(str(text).split())
        if not self.path:
            print(f'\r[{stage}] {frac * 100:3.0f}% {text}'.ljust(79)[:79], end='', file=sys.stderr, flush=True)
            return
        tmp = self.path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(f'{os.getpid()} {stage} {frac:.3f} {text}\n')
        for _ in range(20):     # the host may be reading the file right now
            try:
                os.replace(tmp, self.path)
                return
            except PermissionError:
                time.sleep(0.05)

    def watch(self):
        """Background thread: a "<progress>.cancel" file cancels the run."""
        def loop():
            while not RUN.cancelled:
                if self.cancel_path and os.path.exists(self.cancel_path):
                    RUN.cancel()
                    return
                time.sleep(0.3)
        threading.Thread(target=loop, daemon=True).start()


# ---------------------------------------------------------------- URL handling

def is_url(s):
    return bool(re.match(r'^[a-z][a-z0-9+.-]*://', s, re.I)) or s.lower().startswith(('www.', 'youtu.be/', 'youtube.com/'))


def url_info(url):
    out = RUN.capture([need('yt-dlp'), '--no-playlist', '--no-warnings', '-f', FORMAT, '-J', url])
    d = json.loads(out)
    size = d.get('filesize') or d.get('filesize_approx')
    if not size and d.get('requested_formats'):
        size = sum((f.get('filesize') or f.get('filesize_approx') or 0) for f in d['requested_formats']) or None
    if not size and d.get('duration') and d.get('tbr'):
        size = d['duration'] * d['tbr'] * 125       # kbit/s -> bytes
    return {'title': d.get('title') or url, 'duration': d.get('duration'), 'size': int(size) if size else None,
            'source': d.get('extractor_key') or d.get('extractor') or '', 'url': d.get('webpage_url') or url,
            'uploader': d.get('uploader') or d.get('channel') or ''}


def download(url, tmp, prog, frac_to):
    cmd = [need('yt-dlp'), '--no-playlist', '--no-warnings', '--newline', '--progress', '--no-part', '--no-mtime',
           '-f', FORMAT, '-o', os.path.join(tmp, 'video.%(ext)s'),
           '--print', 'before_dl:TITLE %(title)s',
           '--progress-template', 'download:PROG %(progress.downloaded_bytes)s %(progress.total_bytes)s '
                                  '%(progress.total_bytes_estimate)s', url]
    p = RUN.popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    title, tail = url, []
    for raw in p.stdout:
        line = raw.decode('utf-8', 'replace').strip()
        if line.startswith('PROG '):
            parts = (line.split() + ['NA'] * 3)[1:4]
            num = [float(x) if re.match(r'^[\d.]+$', x) else 0.0 for x in parts]
            total = num[1] or num[2]
            if total:
                prog.write('download', frac_to * min(1.0, num[0] / total),
                           f'Downloading {num[0] / 1e6:.1f} of {total / 1e6:.1f} MB')
        elif line.startswith('TITLE '):
            title = line[6:]
            prog.write('download', 0, f'Downloading {title}', force=True)
        elif line:
            tail = (tail + [line])[-20:]
    p.wait()
    RUN.check()
    files = [f for f in glob.glob(os.path.join(tmp, 'video.*')) if not f.endswith(('.part', '.ytdl'))]
    if p.returncode or not files:
        raise Failure(last_error('\n'.join(tail)) or 'The download failed.')
    return files[0], title


# ---------------------------------------------------------------- decoding

def probe_duration(path):
    try:
        out = RUN.capture([need('ffprobe'), '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path])
        return float(json.loads(out)['format']['duration'])
    except (Failure, KeyError, ValueError, TypeError):
        RUN.check()
        return 0.0


def resolve_stream(url):
    """Format id, headers, title and duration of the video track that will be streamed."""
    d = json.loads(RUN.capture([need('yt-dlp'), '--no-playlist', '--no-warnings', '-f', FORMAT, '-J', url]))
    fmt = d
    if not d.get('url') and d.get('requested_formats'):
        fmt = next((f for f in d['requested_formats'] if f.get('vcodec') not in (None, 'none')), d['requested_formats'][0])
    if not fmt.get('url'):
        raise Failure('Could not get a stream for this link.')
    headers = fmt.get('http_headers') or d.get('http_headers') or {}
    return fmt.get('format_id') or FORMAT, headers, d.get('title') or url, float(d.get('duration') or 0)


def stream_frames(url, format_id, fps):
    """yt-dlp writes the video to a pipe and ffmpeg decodes it: no file on disk, and yt-dlp's own
    downloader is not throttled to playback speed the way a plain HTTP stream is."""
    yt = RUN.popen([need('yt-dlp'), '--no-playlist', '--no-warnings', '--quiet', '--no-part', '-f', format_id,
                    '-o', '-', url], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    err = []
    threading.Thread(target=lambda: err.append(yt.stderr.read()), daemon=True).start()
    try:
        yield from decode_frames('pipe:0', fps, feed=yt)
    finally:
        if yt.poll() is None:
            yt.kill()
        yt.wait()
    RUN.check()


def decode_frames(path, fps, headers=None, feed=None):
    net = []
    if re.match(r'^https?://', path, re.I):
        net = ['-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '10']
        if headers:
            net += ['-headers', ''.join(f'{k}: {v}\r\n' for k, v in headers.items())]
    cmd = [need('ffmpeg'), '-nostdin', '-v', 'error', *net, '-i', path, '-an', '-sn', '-dn',
           '-vf', f'fps={fps},scale={W}:{H}:force_original_aspect_ratio=increase:flags=area,crop={W}:{H}',
           '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    p = RUN.popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **({'stdin': feed.stdout} if feed else {}))
    if feed:
        feed.stdout.close()     # ffmpeg owns the pipe now
    err = []
    threading.Thread(target=lambda: err.append(p.stderr.read()), daemon=True).start()
    count = 0
    while True:
        buf = p.stdout.read(FRAME_BYTES)
        if len(buf) < FRAME_BYTES:
            break
        count += 1
        yield buf
    p.wait()
    RUN.check()
    if p.returncode and not count:
        msg = last_error(err[0].decode('utf-8', 'replace')) if err and err[0] else ''
        raise Failure('ffmpeg could not read this video' + (f': {msg}' if msg else '.'))


# ---------------------------------------------------------------- per-frame measures

CX, CY = (W - 1) / 2, (H - 1) / 2


def bilinear_taps(points):
    taps = []
    for x, y in points:
        x = min(max(x, 0.0), W - 1.001)
        y = min(max(y, 0.0), H - 1.001)
        x0, y0 = int(x), int(y)
        fx, fy = x - x0, y - y0
        i = y0 * W + x0
        taps.append((i, i + 1, i + W, i + W + 1, (1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy))
    return taps


def sample(l, taps):
    return [l[a] * wa + l[b] * wb + l[c] * wc + l[d] * wd for a, b, c, d, wa, wb, wc, wd in taps]


# Zoom/rotation fit: which of 5x7 transforms of the previous frame best predicts this one.
ZOOMS = [0.92, 0.96, 1.0, 1.04, 1.08]       # per frame; > 1 = content grows (zooming in)
ROTS = [-18.0, -12.0, -6.0, 0.0, 6.0, 12.0, 18.0]   # degrees per frame
GRID = [(x, y) for y in range(4, H - 4, 2) for x in range(6, W - 6, 2)]
GRID_IDX = [y * W + x for x, y in GRID]


def _transforms():
    out = []
    for z in ZOOMS:
        for r in ROTS:
            a = math.radians(-r)
            ca, sa = math.cos(a), math.sin(a)
            pts = []
            for x, y in GRID:
                dx, dy = (x - CX) / z, (y - CY) / z
                pts.append((CX + dx * ca - dy * sa, CY + dx * sa + dy * ca))
            out.append(bilinear_taps(pts))
    return out


TRANSFORMS = _transforms()


def _refine(e, i):
    """Parabolic sub-step offset of the minimum at index i of an error list."""
    if i in (0, len(e) - 1):
        return 0.0
    den = e[i - 1] - 2 * e[i] + e[i + 1]
    return max(-0.5, min(0.5, (e[i - 1] - e[i + 1]) / (2 * den))) if den > 1e-12 else 0.0


def _interp(vals, x):
    i = max(0, min(len(vals) - 2, int(math.floor(x))))
    return vals[i] + (vals[i + 1] - vals[i]) * (x - i)


def motion_fit(prev, cur):
    """Returns (log zoom per frame, rotation degrees per frame, confidence 0..1)."""
    c = [cur[i] for i in GRID_IDX]
    n = len(c)
    errs = []
    for taps in TRANSFORMS:
        s = sample(prev, taps)
        errs.append(sum(abs(a - b) for a, b in zip(c, s)) / n)
    best = min(range(len(errs)), key=errs.__getitem__)
    zi, ri = divmod(best, len(ROTS))
    ez = [errs[k * len(ROTS) + ri] for k in range(len(ZOOMS))]
    er = [errs[zi * len(ROTS) + k] for k in range(len(ROTS))]
    z = _interp(ZOOMS, zi + _refine(ez, zi))
    r = _interp(ROTS, ri + _refine(er, ri))
    ident = errs[ZOOMS.index(1.0) * len(ROTS) + ROTS.index(0.0)]
    conf = (ident - errs[best]) / ident if ident > 1e-6 else 0.0
    return math.log(z), r, conf


# Radial symmetry: 120 angles x 8 rings from r = 4 px.
SYM_N = 120
SYM_RINGS = [4 + j * 13 / 7 for j in range(8)]
SYM_TAPS = bilinear_taps([(CX + r * math.cos(2 * math.pi * a / SYM_N), CY + r * math.sin(2 * math.pi * a / SYM_N))
                          for r in SYM_RINGS for a in range(SYM_N)])
ORDERS = [2, 3, 4, 5, 6, 8, 10, 12]


def symmetry(l):
    """Returns (order, score). A k-fold pattern correlates with itself rotated by 360/k
    but not by 180/k; that difference is the score. Picks the highest order >= 0.6 x top."""
    s = sample(l, SYM_TAPS)
    rings = []
    den = 0.0
    for k in range(len(SYM_RINGS)):
        v = s[k * SYM_N:(k + 1) * SYM_N]
        m = sum(v) / SYM_N
        v = [x - m for x in v]
        rings.append(v)
        den += sum(x * x for x in v)
    if den < 1e-4:
        return 0, 0.0
    cache = {}

    def corr(lag):
        if lag not in cache:
            cache[lag] = sum(sum(map(operator.mul, v, v[lag:] + v[:lag])) for v in rings) / den
        return cache[lag]

    scores = {}
    for k in ORDERS:
        half = SYM_N / (2 * k)
        hc = corr(int(half)) if half == int(half) else (corr(int(half)) + corr(int(half) + 1)) / 2
        scores[k] = corr(SYM_N // k) - hc
    top = max(scores.values())
    if top < 0.3:
        return 0, 0.0
    order = max(k for k in ORDERS if scores[k] >= 0.6 * top)
    return order, scores[order]


class Frame:
    __slots__ = ('lum', 'sat', 'hx', 'hy', 'detail', 'diff', 'zoom', 'rot', 'conf', 'sym', 'symScore', 'dark', 'peak')


def measure(rgb, prev_l):
    n = W * H
    l = [0.0] * n
    ssum = hx = hy = 0.0
    to_hsv = colorsys.rgb_to_hsv
    for i in range(n):
        r, g, b = rgb[3 * i] / 255.0, rgb[3 * i + 1] / 255.0, rgb[3 * i + 2] / 255.0
        l[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b
        h, s, v = to_hsv(r, g, b)
        s *= min(1.0, v * 3)            # dark pixels carry no colour
        ssum += s
        hx += s * math.cos(2 * math.pi * h)
        hy += s * math.sin(2 * math.pi * h)
    f = Frame()
    f.lum = sum(l) / n
    srt = sorted(l)
    f.dark = bisect.bisect_left(srt, 0.06) / n                  # share of near-black background
    f.peak = srt[int(n * 0.97)] / max(f.lum, 0.01)               # bright filaments vs the average
    f.sat = ssum / n
    f.hx, f.hy = hx / n, hy / n
    det = 0.0
    for y in range(H - 1):
        row = y * W
        for x in range(W - 1):
            i = row + x
            det += abs(l[i + 1] - l[i]) + abs(l[i + W] - l[i])
    f.detail = det / ((W - 1) * (H - 1))
    if prev_l is None:
        f.diff, f.zoom, f.rot, f.conf = 0.0, 0.0, 0.0, 0.0
    else:
        f.diff = sum(abs(a - b) for a, b in zip(l, prev_l)) / n
        f.zoom, f.rot, f.conf = motion_fit(prev_l, l)
    f.sym, f.symScore = symmetry(l)
    return f, l


def analyze_frames(frames, total=0, on_progress=None, check=None):
    """frames: iterable of rgb24 byte strings (W x H). Returns a list of Frame."""
    out, prev = [], None
    for i, rgb in enumerate(frames):
        if check:
            check()
        f, prev = measure(rgb, prev)
        out.append(f)
        if on_progress:
            on_progress(i + 1, total)
    return out


# ---------------------------------------------------------------- windows -> effects -> phases

def clamp(x, lo, hi):
    return lo if x < lo else hi if x > hi else x


def mean(xs, default=0.0):
    xs = list(xs)
    return sum(xs) / len(xs) if xs else default


def baseline(vals, floor):
    """Damped 25th percentile: the video's own 'calm' level, so busy footage doesn't saturate."""
    v = sorted(vals)
    if not v:
        return floor
    p25, med = v[len(v) // 4], v[len(v) // 2]
    return max(p25, 0.4 * med, floor)


def window_effects(fr, fps, base_diff, base_detail):
    secs = len(fr) / fps
    lum = mean(f.lum for f in fr)
    sat = mean(f.sat for f in fr)
    moving = fr[1:] or fr
    cut_level = max(5 * base_diff, 0.08)
    is_cut = lambda f: f.diff > cut_level and f.conf < 0.3     # a big change the motion fit can't explain
    cuts = [f for f in moving if is_cut(f)]
    motion = mean(min(f.diff / base_diff, 4.0) for f in moving)
    cut_rate = len(cuts) / secs
    detail = mean(f.detail for f in fr) / base_detail
    fits = [f for f in moving if f.conf > 0.15 and not is_cut(f)]
    w = len(fits) / max(1, len(moving))
    zoom = mean(f.zoom for f in fits) * fps * w           # log zoom per second
    # flight: sustained forward/backward motion, and how much it surges (rushes and recoils)
    zooms = [f.zoom * fps for f in fits]
    zoom_sd = math.sqrt(mean((z - zoom) ** 2 for z in zooms)) * w if zooms else 0.0
    rot = mean(f.rot for f in fits) * fps / 360 * w       # revolutions per second
    # hue drift: unwrapped hue angle slope
    ang, last, acc = [], None, 0.0
    for f in fr:
        if math.hypot(f.hx, f.hy) < 0.03:
            continue
        a = math.atan2(f.hy, f.hx)
        if last is not None:
            d = (a - last + math.pi) % (2 * math.pi) - math.pi
            acc += d
        last = a
        ang.append(acc)
    hue_rate = abs(ang[-1] - ang[0]) / (2 * math.pi) / secs if len(ang) > 1 else 0.0
    lum_std = math.sqrt(mean((f.lum - lum) ** 2 for f in fr))
    jump = max([fr[i].lum - fr[i - 1].lum for i in range(1, len(fr))] or [0.0])
    # symmetry: the dominant order, if it is there in at least 40% of the frames
    counts = {}
    for f in fr:
        if f.sym:
            counts[f.sym] = counts.get(f.sym, 0) + 1
    order, sym_strength = 0, 0.0
    if counts:
        o = max(counts, key=lambda k: (counts[k], k))
        if counts[o] >= 0.4 * len(fr):
            order = o
            sym_strength = mean(f.symScore for f in fr if f.sym == o) * counts[o] / len(fr)

    # fractal-flame look: mostly black background with thin, much brighter filaments
    dark = mean(f.dark for f in fr)
    peak = mean(f.peak for f in fr)
    flames = clamp((dark - 0.15) * 2.0, 0, 1) * clamp((peak - 2.0) / 3.0, 0, 1)

    fx = {
        'flames': round(flames, 2),
        'intensity': clamp(0.55 + 1.1 * lum, 0.4, 1.3),
        'saturation': clamp(0.35 + 1.5 * sat, 0.3, 1.6),
        'breathing': clamp((lum_std - 0.02) * 8, 0, 0.6),
        'drift': clamp(0.08 + 0.12 * motion, 0.05, 0.7),
        'tunnel': clamp((abs(zoom) - 0.05) * 5, 0, 0.9),
        'spiral': clamp((abs(rot) - 0.01) * 8, 0, 0.7),
        'lattice': clamp((detail - 1.6) * 0.35, 0, 0.6),
        'symMix': clamp(sym_strength * 1.5, 0, 1) if order else 0.0,
        'sym': order,
        'flash': clamp((jump - 0.06) * 3, 0, 0.7),
        'fade': clamp((0.15 - lum) * 5, 0, 0.8),
        'noise': clamp((detail - 1.2) * 0.2, 0, 0.35),
        'trail': clamp(0.45 + 0.1 * motion - 0.3 * cut_rate, 0.3, 0.92),
        'zoomSpeed': clamp(0.02 + 1.5 * abs(zoom), 0, 0.4),
        'rotSpeed': clamp(1.5 * rot, -0.15, 0.15) if abs(rot) > 0.004 else 0.02,
        'hueSpeed': clamp(0.005 + 0.8 * hue_rate, 0, 0.1),
        'morphRate': clamp(0.35 + 0.45 * motion + 0.6 * cut_rate, 0.25, 3.0),
        'fly': clamp((abs(zoom) - 0.04) * 3.5, 0, 1),
        'flySpeed': clamp(zoom, -0.6, 1.0),
        'surge': clamp((zoom_sd - 0.25) * 1.2, 0, 1),
    }
    return fx, secs


# Typical range of each key, to make distances comparable.
SCALE = {'flames': 1.0, 'intensity': 0.9, 'saturation': 1.3, 'breathing': 0.6, 'drift': 0.65, 'tunnel': 0.9, 'spiral': 0.7,
         'lattice': 0.6, 'symMix': 1.0, 'flash': 0.7, 'fade': 0.8, 'noise': 0.35, 'trail': 0.6,
         'zoomSpeed': 0.4, 'rotSpeed': 0.3, 'hueSpeed': 0.1, 'morphRate': 2.75,
         'fly': 1.0, 'flySpeed': 0.6, 'surge': 1.0}


def distance(a, b):
    d = sum(((a[k] - b[k]) / s) ** 2 for k, s in SCALE.items())
    d += 0.5 if (a['sym'] != b['sym'] and max(a['symMix'], b['symMix']) > 0.2) else 0.0
    return math.sqrt(d)


def merge_fx(a, wa, b, wb):
    out = {k: (a[k] * wa + b[k] * wb) / (wa + wb) for k in SCALE}
    out['sym'] = a['sym'] if a['symMix'] * wa >= b['symMix'] * wb else b['sym']
    return out


def segment(windows, target):
    """Bottom-up: merge the most similar adjacent segments until `target` remain."""
    segs = [{'fx': fx, 'secs': secs} for fx, secs in windows]
    while len(segs) > target:
        best, bi = None, 0
        for i in range(len(segs) - 1):
            a, b = segs[i], segs[i + 1]
            cost = distance(a['fx'], b['fx']) * (a['secs'] * b['secs'] / (a['secs'] + b['secs']))
            if best is None or cost < best:
                best, bi = cost, i
        a, b = segs[bi], segs[bi + 1]
        segs[bi:bi + 2] = [{'fx': merge_fx(a['fx'], a['secs'], b['fx'], b['secs']), 'secs': a['secs'] + b['secs']}]
    # No slivers: a phase shorter than a third of the average joins its more similar neighbour.
    total = sum(s['secs'] for s in segs)
    while len(segs) > 1:
        short = [i for i, s in enumerate(segs) if s['secs'] < total / len(segs) / 3]
        if not short:
            break
        i = min(short, key=lambda k: segs[k]['secs'])
        j = min((k for k in (i - 1, i + 1) if 0 <= k < len(segs)),
                key=lambda k: distance(segs[i]['fx'], segs[k]['fx']))
        lo = min(i, j)
        a, b = segs[lo], segs[lo + 1]
        segs[lo:lo + 2] = [{'fx': merge_fx(a['fx'], a['secs'], b['fx'], b['secs']), 'secs': a['secs'] + b['secs']}]
    return segs


def phase_name(fx):
    if fx['fade'] > 0.35:
        return 'void'
    if fx['flash'] > 0.3:
        return 'white-out'
    if fx['tunnel'] > 0.4:
        return 'tunnel'
    if fx['spiral'] > 0.35:
        return 'spiral'
    if fx['flames'] > 0.6:
        return 'filaments'
    if fx['symMix'] > 0.5 and fx['sym']:
        return f'mandala ({fx["sym"]}-fold)'
    if fx['lattice'] > 0.3:
        return 'lattice'
    if fx['morphRate'] > 1.8:
        return 'rush'
    if fx['intensity'] > 1.1 and fx['saturation'] > 1.1:
        return 'peak'
    if fx['breathing'] > 0.3:
        return 'breathing'
    if fx['morphRate'] < 0.6:
        return 'stillness'
    return 'drift'


def build_story(frames, fps, window, phases, length, name, description):
    if len(frames) < 2:
        raise Failure('The video is too short to analyze.')
    base_diff = baseline([f.diff for f in frames[1:]], 0.004)
    base_detail = baseline([f.detail for f in frames], 0.01)
    per = max(2, int(round(window * fps)))
    chunks = [frames[i:i + per] for i in range(0, len(frames), per)]
    if len(chunks) > 1 and len(chunks[-1]) < per / 2:
        chunks[-2] += chunks.pop()
    windows = [window_effects(c, fps, base_diff, base_detail) for c in chunks]
    total = sum(s for _, s in windows)
    target = phases or int(clamp(round(total / 45), 3, 30))
    segs = segment(windows, max(1, min(target, len(windows))))
    out = []
    for s in segs:
        fx = {k: round(v, 3) for k, v in s['fx'].items() if k != 'sym'}
        fx['sym'] = int(s['fx']['sym'])
        if fx['flames'] < 0.25:     # weak evidence at 64x36: leave the engine mix to the user's setting
            fx['flames'] = -1
        if fx['fly'] < 0.2:         # no real flight in this stretch: leave it to the user's setting
            fx['fly'] = -1
        dur = round(s['secs'] * length, 1)
        out.append({'name': phase_name(s['fx']), 'duration': dur, 'ramp': round(min(dur / 2, 20), 1), 'fx': fx})
    return {'name': name, 'description': description, 'phases': out}


# ---------------------------------------------------------------- main

def user_stories_dir():
    if os.name == 'nt':
        base = os.environ.get('APPDATA') or os.path.expanduser('~')
        return os.path.join(base, 'FractalDream', 'stories')
    # Linux / KDE Plasma wallpaper
    base = os.environ.get('XDG_DATA_HOME') or os.path.join(os.path.expanduser('~'), '.local', 'share')
    return os.path.join(base, 'fractaldream', 'stories')


def slug(s):
    s = re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')
    return (s or 'video')[:48].strip('-')


def unique_path(d, name):
    os.makedirs(d, exist_ok=True)
    p, n = os.path.join(d, slug(name) + '.json'), 2
    while os.path.exists(p):
        p, n = os.path.join(d, f'{slug(name)}-{n}.json'), n + 1
    return p


def fmt_time(sec):
    sec = int(round(sec))
    return f'{sec // 3600}:{sec // 60 % 60:02d}:{sec % 60:02d}' if sec >= 3600 else f'{sec // 60}:{sec % 60:02d}'


def clean_stale_temp():
    for d in glob.glob(os.path.join(tempfile.gettempdir(), 'fractaldream-video-*')):
        try:
            if time.time() - os.path.getmtime(d) > 86400:
                shutil.rmtree(d, ignore_errors=True)
        except OSError:
            pass


def run(args, prog):
    src = args.video.strip().strip('"')
    tmp = None
    try:
        prog.write('start', 0, 'Starting', force=True)
        need('ffmpeg')

        def analyze(path, duration, lo, verb='Analyzing', source_frames=None):
            expected = int(duration * args.fps) if duration else 0
            prog.write('analyze', lo, verb, force=True)

            def on_progress(i, total):
                f = i / total if total else 0.0
                prog.write('analyze', lo + (0.98 - lo) * min(1.0, f),
                           f'{verb} {fmt_time(i / args.fps)}' + (f' of {fmt_time(total / args.fps)}' if total else ''))
            fr = analyze_frames(source_frames if source_frames is not None else decode_frames(path, args.fps),
                                expected, on_progress, RUN.check)
            if expected and len(fr) < 0.9 * expected:
                raise Failure(f'The video ended early ({fmt_time(len(fr) / args.fps)} of {fmt_time(duration)}).')
            return fr

        frames = None
        if is_url(src):
            source = src
            if not args.download:   # stream: ffmpeg reads the video directly, nothing is saved
                try:
                    fmt_id, _, title, duration = resolve_stream(src)
                    frames = analyze(src, duration, 0.0, 'Streaming and analyzing',
                                     stream_frames(src, fmt_id, args.fps))
                except Failure as e:
                    RUN.check()
                    prog.write('download', 0, f'Streaming failed ({e}); downloading instead', force=True)
            if frames is None:
                tmp = tempfile.mkdtemp(prefix='fractaldream-video-')
                path, title = download(src, tmp, prog, 0.5)
                frames = analyze(path, probe_duration(path), 0.5)
        else:
            if not os.path.isfile(src):
                raise Failure(f'File not found: {src}')
            title, source = os.path.splitext(os.path.basename(src))[0], os.path.basename(src)
            frames = analyze(src, probe_duration(src), 0.0)
        secs = len(frames) / args.fps
        name = args.name or title
        story = build_story(frames, args.fps, args.window, args.phases, args.length, name,
                            f'Made from "{title}" ({fmt_time(secs)}), {{n}} phases.')
        story['description'] = story['description'].replace('{n}', str(len(story['phases'])))
        story['source'] = source
        out = args.out or unique_path(user_stories_dir(), name)
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        with open(out, 'w', encoding='utf-8') as f:
            json.dump(story, f, indent=1, ensure_ascii=False)
        prog.write('done', 1, out, force=True)
        if not prog.path:
            print(file=sys.stderr)
        print(out)
        return 0
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Turn a video (file or URL) into a Fractal Dream story.')
    ap.add_argument('video', nargs='?', help='local video file or URL (YouTube etc.)')
    ap.add_argument('--name', help='story name (default: the video title)')
    ap.add_argument('--length', type=float, default=1.0, help='time scale of the story (2 = twice as long)')
    ap.add_argument('--fps', type=float, default=2.0, help='analysis frames per second (default 2)')
    ap.add_argument('--window', type=float, default=5.0, help='analysis window in seconds (default 5)')
    ap.add_argument('--phases', type=int, default=0, help='number of phases (default: about one per 45 s)')
    ap.add_argument('--out', help='output file (default: the user stories folder, <name>.json)')
    ap.add_argument('--progress', help='progress file for the host app')
    ap.add_argument('--download', action='store_true', help='for links: download to a temp file instead of streaming')
    ap.add_argument('--info', metavar='URL', help='print title, duration and download size as JSON')
    ap.add_argument('--check', action='store_true', help='print which tools are available as JSON')
    args = ap.parse_args(argv)

    def on_signal(*_):
        RUN.cancel()
    for s in ('SIGINT', 'SIGTERM', 'SIGBREAK'):
        if hasattr(signal, s):
            signal.signal(getattr(signal, s), on_signal)

    if args.check:
        print(json.dumps({t: find_tool(t) for t in ('ffmpeg', 'ffprobe', 'yt-dlp')}))
        return 0
    if args.info:
        try:
            print(json.dumps(url_info(args.info.strip()), ensure_ascii=False))
            return 0
        except Failure as e:
            print(json.dumps({'error': str(e)}))
            return 1
        except (ValueError, OSError) as e:
            print(json.dumps({'error': f'Could not read the video info ({e}).'}))
            return 1
    if not args.video:
        ap.error('give a video file or URL')
    if not (0.25 <= args.fps <= 10 and 1 <= args.window <= 60 and 0.1 <= args.length <= 20 and 0 <= args.phases <= 100):
        ap.error('an option is out of range')

    prog = Progress(args.progress)
    prog.watch()
    clean_stale_temp()
    try:
        return run(args, prog)
    except Cancelled:
        prog.write('cancelled', 0, 'Cancelled', force=True)
        return 2
    except Failure as e:
        prog.write('error', 0, str(e), force=True)
        print(f'\nError: {e}', file=sys.stderr)
        return 1
    except Exception as e:  # noqa: BLE001 - last resort, still a one-liner
        if RUN.cancelled:
            prog.write('cancelled', 0, 'Cancelled', force=True)
            return 2
        prog.write('error', 0, f'Unexpected error: {e}', force=True)
        print(f'\nUnexpected error: {e!r}', file=sys.stderr)
        return 1
    finally:
        if args.progress:
            try:
                os.remove(args.progress + '.cancel')
            except OSError:
                pass


if __name__ == '__main__':
    sys.exit(main())
