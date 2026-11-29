# Stories

A **story** is a looping script that steers the *effects* over time: brightness, colour, motion,
tunnels, spirals, symmetry, flashes, darkness, how fast fractals morph, and whether you see
classic fractals or flames. It does not pick the fractals themselves; those keep morphing on their
own. Think of it as the "trip arc" laid over the endless fractal stream.

Every monitor evaluates the same story from the same clock, so all screens stay in step.

## Using them

- **Settings → Story**: pick one; the description shows below. *None – free running* = no script.
- **Story length**: stretches or squeezes the whole story (0.25× – 4×). 2× turns a 10-minute story
  into 20 minutes. Changing it mid-story jumps to a different point.
- **Restart story**: starts it from the beginning now. Picking a story also starts it from the beginning.
- **Tray → Story** has the same list plus *Restart story*.
- Stories **loop**: after the last phase it ramps back into the first.

## Built-in stories

| Story | Length | Phases | Character |
|---|---|---|---|
| Classic arc | 38:00 | baseline › onset › come-up › peak › plateau › comedown › afterglow | The textbook arc: breathing and drift, emerging geometry, tunnels and spirals at the peak, long plateau. |
| Organic waves | 30:00 | baseline › onset › turbulent come-up › peak › waves › comedown | Flowing and alive: heavy breathing, liquid drift, slow spirals and waves instead of hard geometry. |
| Breakthrough | 11:42 | stillness › vibration › rush › white-out › hyperspace › return › afterglow | Short and intense: vibration, a rush down a tunnel, white-out, dense crystalline geometry. |
| Klüver's form constants | 10:00 | lattice › cobweb › tunnel › spiral | The four recurring hallucination geometries, 2.5 minutes each. |
| Gentle drift | 25:00 | settle › glow › ease | Subtle and calm; good as an everyday background. |
| Mushroom trip | 14:00 | baseline › come-up › visuals › peak › plateau › comedown | Breathing surfaces, deep colour, organic geometry, slow tunnel. |
| Acid peak | 11:00 | onset › tracers › crystal lattice › geometry peak › afterglow | Long trails, colour shifting, sharp lattices, 12-fold peak. |
| Hyperspace | 6:55 | calm › rush › chrysanthemum › hyperspace › return › afterglow | DMT-style: fast rush, spinning 12-fold bloom, dense lattice. |
| Salvia pull | 3:50 | still › pull › zipper › void › snap back | Short and intense: sideways spin, 2-fold "zipper", black void. |
| Dark turn | 8:00 | uneasy › drain › jitter › trough › relief | Bad-trip arc: colours drain, grain, strobing, black trough, relief. |
| Geometry ladder | 13:00 | level 1 drifting › … › level 6 immersion › descent | Climbs geometry levels 2 → 4 → 6 → 8 → 12-fold, then down. |
| Flame voyage | 16:00 | veils › mandala bloom › nebula tunnel › bubble worlds › starburst › drifting filaments | Montage like fractal-art videos; switches between flames and classic. |
| Interdimensional flight | 10:30 | drift › glide › hover › drifting back › deep glide › warp surges › arrival | Flying through the fractal worlds: steady banking glides, a hover, warp surges. Speeds and banking measured from trip-simulation fly-through videos. |

The first five are the original stories of the KDE Plasma version (identical on both). The trip-style stories were written from the general vocabulary of "trip simulation" videos
(breathing, tracers, form constants, tunnels, breakthrough), not copied from any one video.

## Trip simulator
Settings → Trip simulator (or the tray's Story → Trip simulator) generates a story for a substance,
a dose and a length. Every start is a new random trip, with the same arc on every screen.

| Substance | Usual length | What dominates |
|---|---|---|
| LSD | 60 min (about 10 h for real) | breathing, drifting surfaces, symmetrical textures, strong tracers, bright colour, in waves |
| Psilocybin mushrooms | 60 min (about 5½ h) | melting, breathing, organic tunnels, deep waves, introspective dark dips |
| DMT | 15 min (about 15 min) | a chrysanthemum within seconds, hyperspace, dense geometry, rushes, a quick return |
| Mescaline | 90 min (about 12 h) | vivid colour, lattices and form constants, a long gentle plateau |

A trip runs: sober, onset, a come-up in waves, a peak of themed waves (geometry, melting, tracers,
colour, flight, and so on), comedown, afterglow. Doses are light, common, strong and heroic. Strong
and heroic can bring one breakthrough, and heroic adds a short ego dissolution (except DMT). Dark turns
come by chance, more often on mushrooms. The profiles follow the effects people describe (the Effect
Index vocabulary and trip reports). They're visual impressions, not pharmacology.

The story id is `trip:<substance>:<dose 1-4>:<minutes>`, for example `trip:lsd:3:60`. The trip is
seeded by the story's start time, so Restart story gives a new one.

## Stories made from videos

**Settings → Story from a video**: paste a YouTube link or pick a video file, optionally give it a
name, press *Make story*. For links it first shows the title, uploader, length and data size and
only continues when you confirm. The video is streamed and analysed (about 4 s per minute of video);
nothing is saved. The result is selected and starts playing right away.

They are stored as JSON in `%APPDATA%\FractalDream\stories\` (*Open my stories folder* in Settings)
and listed with "(from video)". Delete a file there to remove the story.

What the analyzer looks at (64×36 pixels, 2 frames per second), and what it turns into:

| In the video | Becomes |
|---|---|
| brightness | intensity; very dark → *fade* |
| colourfulness | saturation |
| colour drift over time | hueSpeed |
| motion compared with the video's own calm level | drift, morphRate, trails |
| scene cuts | faster morphing, shorter trails |
| zooming in/out | zoomSpeed, *tunnel*; sustained, it's flight: *fly*, flySpeed (sign = forward/back), surge (rushes and recoils) |
| rotation | rotSpeed, *spiral* |
| fine detail compared with the video's own level | grain (noise), *lattice* |
| radial symmetry (2–12-fold) | forced kaleidoscope (*sym*, *symMix*) |
| brightness pulsing / sudden jumps | breathing / flash |
| black background with thin bright filaments | flames (only when clear; otherwise your Style setting decides) |

It then merges similar 5-second windows into phases (about one per 45 s) and names them
(drift, rush, tunnel, spiral, mandala, lattice, void, white-out, filaments, …). Current ones:

- **LSD Peak Simulation Replication** (1:12): drift › rush. Live-action footage with subtle effects
  and a breathing peak.
- **DMT Trip Audiovisuals** (1:57:58, 29 phases): a calm montage, steady morphing with gentle spin,
  frequent mirror symmetry and a few 6- and 12-fold mandalas. That video has no trip arc.

## Writing your own

Put a `.json` file in `%APPDATA%\FractalDream\stories\`. It appears in the list the next time the
Settings window or the tray menu opens.

```json
{ "name": "My story", "description": "Shown under the picker.",
  "phases": [
    { "name": "calm",  "duration": 120, "fx": { "drift": 0.2, "morphRate": 0.7 } },
    { "name": "spin",  "duration": 90, "ramp": 20, "fx": { "spiral": 0.6, "rotSpeed": 0.1, "symMix": 1, "sym": 8 } },
    { "name": "dark",  "duration": 60,  "fx": { "fade": 0.6, "flames": 1 } }
  ] }
```

- `duration`: seconds. `ramp`: seconds to blend from the previous phase (default: half the
  duration, at most 30). The first phase ramps from the last one, because stories loop.
- Any key you leave out uses its default.

| Key | Default | Range (typical) | What it does |
|---|---|---|---|
| intensity | 1 | 0.4 – 1.3 | overall brightness |
| saturation | 1 | 0.3 – 1.6 | colour strength (0 = grey) |
| breathing | 0 | 0 – 0.6 | radial pulsing |
| drift | 0.15 | 0 – 0.7 | flowing, melting warp |
| tunnel | 0 | 0 – 0.9 | log-polar rings; for flames: nested shrinking copies |
| spiral | 0 | 0 – 0.8 | spiral twist |
| lattice | 0 | 0 – 0.8 | repeating grid; for flames: tiled copies |
| sym | 0 | 0, 2 – 12 | forced kaleidoscope order (0 = the fractal's own) |
| symMix | 0 | 0 – 1 | how strongly `sym` is forced |
| flash | 0 | 0 – 0.7 | white-out |
| fade | 0 | 0 – 0.8 | towards black |
| noise | 0 | 0 – 0.8 | film grain (also fringes the trails slightly) |
| chroma | 0 | 0 – 1 | colour split: red and blue pulled apart around the centre |
| trail | -1 | 0.3 – 0.95 | trails/tracers (-1 = your Trails setting) |
| flames | -1 | 0 – 1 | share of flames vs classic fractals (-1 = your Style setting) |
| zoomSpeed | 0.05 | 0 – 0.4 | zoom in/out speed |
| rotSpeed | 0.02 | -0.15 – 0.15 | rotation speed (sign = direction) |
| hueSpeed | 0.01 | 0 – 0.1 | colour cycling speed |
| morphRate | 1 | 0.25 – 3 | how fast fractals change (× normal) |
| fly | -1 | 0 – 1 | **flying through**: layers of the image come towards you and pass by (-1 = your Fly through setting) |
| flySpeed | 0.25 | -0.6 – 1 | flight speed in log-scale per second: 0.25 doubles sizes every ~2.8 s; negative flies backwards |
| steer | 0.3 | 0 – 1 | how far the flight's vanishing point wanders (banking) |
| surge | 0 | 0 – 1 | quick rushes forward and recoils, as in DMT-style videos |
| melt | 0 | 0 – 1 | surfaces flow and drip, on fractals and on video |
| journey | -1 | 0 – 1 | **3D journey**: 1 flies through the 3D worlds, 0 shows the 2D fractals, in between crossfades (-1 = your Engine setting). Trips set it in their flight phases |
| video | -1 | 0 – 1 | how much of the playing video shows, if one is set: 0 fractals, 0.5 both, 1 video only (-1 = your Video mix setting) |

The five *speed/rate* keys (including flySpeed) are integrated over time, so changing them speeds motion up or slows it
down smoothly instead of jumping.

Quick test in a browser (from the project): `python -m http.server 8765 --directory web`, then
`http://127.0.0.1:8765/index.html?debug=1&story=builtin:hyperspace&storyStart=<epoch seconds - offset>`
shows the phase and values in the overlay.
