"""Tests the analyzer core on synthetic frames (no ffmpeg needed).

  python -I analyzer\\test_analyzer.py    (Windows repo)
  python3 -I tests/test_analyzer.py      (Plasma repo)
"""
import math
import os
import sys

sys.dont_write_bytecode = True   # keep __pycache__ out of the shipped folders
# Windows repo: next to the analyzer (analyzer/); Plasma repo: tests/ -> package/contents/code/
_here = os.path.dirname(os.path.abspath(__file__))
for _d in (_here, os.path.join(_here, '..', 'package', 'contents', 'code')):
    if os.path.isfile(os.path.join(_d, 'analyze_video.py')):
        sys.path.insert(0, _d)
        break
import analyze_video as av  # noqa: E402

W, H = av.W, av.H


def render(fn):
    """fn(x, y) in centred coords (px) -> (r, g, b) 0..1; returns rgb24 bytes."""
    out = bytearray(av.FRAME_BYTES)
    for y in range(H):
        for x in range(W):
            r, g, b = fn(x - av.CX, y - av.CY)
            i = 3 * (y * W + x)
            out[i:i + 3] = bytes(int(max(0, min(1, c)) * 255) for c in (r, g, b))
    return bytes(out)


def petals(k, rot=0.0, zoom=1.0, hue=0.0, bright=1.0):
    def fn(x, y):
        r = math.hypot(x, y) / zoom
        a = math.atan2(y, x) - rot
        v = 0.5 + 0.5 * math.cos(k * a) * math.cos(r * 0.6)
        return (bright * v * (0.6 + 0.4 * math.cos(hue)), bright * v * (0.6 + 0.4 * math.cos(hue + 2)),
                bright * v * (0.6 + 0.4 * math.cos(hue + 4)))
    return fn


def check(name, cond, detail=''):
    print(('ok   ' if cond else 'FAIL ') + name + (f'  ({detail})' if detail else ''))
    return cond


def main():
    good = True
    # 1. symmetry orders
    for k in (3, 4, 6, 8):
        _, l = av.measure(render(petals(k)), None)
        order, score = av.symmetry(l)
        good &= check(f'symmetry {k}-fold', order == k, f'got {order}, score {score:.2f}')
    noise = bytes((i * 2654435761 >> 7) & 255 for i in range(av.FRAME_BYTES))
    _, l = av.measure(noise, None)
    good &= check('no symmetry in noise', av.symmetry(l)[0] == 0, str(av.symmetry(l)))

    # 2. rotation and zoom fit
    _, a = av.measure(render(petals(5, rot=0.0)), None)
    _, b = av.measure(render(petals(5, rot=math.radians(4))), None)
    z, r, c = av.motion_fit(a, b)
    good &= check('rotation fit', abs(abs(r) - 4) < 1.5, f'rot {r:.2f} deg, conf {c:.2f}')
    spots = lambda zoom: (lambda x, y: ((0.5 + 0.5 * math.sin(x / zoom * 0.7) * math.sin(y / zoom * 0.9)),) * 3)
    _, a = av.measure(render(spots(1.0)), None)
    _, b = av.measure(render(spots(1.03)), None)
    z, r, c = av.motion_fit(a, b)
    good &= check('zoom fit', abs(math.exp(z) - 1.03) < 0.012, f'zoom {math.exp(z):.3f}, conf {c:.2f}')

    # 3. a whole "video": calm -> rotating 6-fold mandala -> dark -> flashes; 2 fps
    fps, frames = 2.0, []
    for i in range(60):   # 30 s calm, slow hue drift
        frames.append(render(petals(1, hue=i * 0.02, bright=0.5)))
    for i in range(60):   # 30 s spinning, zooming 6-fold
        frames.append(render(petals(6, rot=i * math.radians(6), zoom=1.03 ** i % 3 + 1, hue=1, bright=0.9)))
    for i in range(40):   # 20 s near black
        frames.append(render(petals(1, bright=0.05)))
    for i in range(40):   # 20 s strobing
        frames.append(render(petals(2, bright=1.0 if i % 4 == 0 else 0.4, hue=3)))
    meas = av.analyze_frames(frames)
    story = av.build_story(meas, fps, 5.0, 4, 1.0, 'synthetic', 'test')
    for p in story['phases']:
        fx = p['fx']
        print(f"     {p['name']:<18} {p['duration']:>5}s  sym {fx['sym']:>2} mix {fx['symMix']:.2f}  "
              f"spiral {fx['spiral']:.2f} fade {fx['fade']:.2f} flash {fx['flash']:.2f} rot {fx['rotSpeed']:+.3f}")
    ph = story['phases']
    good &= check('4 phases, 100 s total', len(ph) == 4 and abs(sum(p['duration'] for p in ph) - 100) < 0.5,
                  f'{len(ph)} phases, {sum(p["duration"] for p in ph)} s')
    good &= check('mandala phase has 6-fold symmetry', ph[1]['fx']['sym'] == 6 and ph[1]['fx']['symMix'] > 0.3)
    good &= check('mandala phase spins', abs(ph[1]['fx']['rotSpeed']) > 0.02 and ph[1]['fx']['spiral'] > 0)
    good &= check('dark phase fades', ph[2]['fx']['fade'] > 0.4, ph[2]['name'])
    good &= check('strobe phase flashes', ph[3]['fx']['flash'] > 0.2, ph[3]['name'])
    print('ALL OK' if good else 'SOME FAILED')
    return 0 if good else 1


if __name__ == '__main__':
    sys.exit(main())
