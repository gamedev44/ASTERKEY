# ASTERKEY (Aster-Key.JS)

[![HTML5](https://img.shields.io/badge/HTML5-single--file-E34F26?style=flat-square&logo=html5&logoColor=white)](#)
[![JavaScript](https://img.shields.io/badge/JavaScript-ES2020-F7DF1E?style=flat-square&logo=javascript&logoColor=black)](#)
[![MediaPipe](https://img.shields.io/badge/MediaPipe-FaceMesh%20%2B%20SelfieSegmentation-0097A7?style=flat-square)](#)

Browser webcam tool: real-time background removal and replacement, face-aware Auto Track, manual zoom and pan, and capture.

---

## Table of Contents

- [Overview](#overview)
- [Project Structure](#project-structure)
- [Quick Start](#quick-start)
- [Auto Track](#auto-track)
- [Configuration](#configuration)
- [Changelog](#changelog)
- [Bugs Fixed](#bugs-fixed)
- [Testing](#testing)

---

## Overview

The app is one file, `index.html`: markup, CSS and one inline script. MediaPipe SelfieSegmentation produces the person mask and FaceMesh supplies landmarks for Auto Track. `onResults` composites the masked webcam feed over the background, with zoom and pan applied to the canvas. MediaPipe loads from jsDelivr at pinned versions.

---

## Project Structure

```text
ASTERKEY-main/
├── index.html                    # Entire app: UI, styles, tracking, compositing
├── tests/
│   └── autotrack.test.mjs        # Node test of the real inline script, with stubbed DOM and MediaPipe
└── .github/workflows/static.yml  # GitHub Pages deploy
```

---

## Quick Start

The camera needs a secure context, so serve the folder rather than opening the file directly:

```bash
python3 -m http.server 8000      # then open http://localhost:8000
node tests/autotrack.test.mjs    # optional: stabilizer tests, no browser needed
```

---

## Auto Track

- **Position** follows the face centre continuously: a 0.2 s approach, capped at 0.6 of the frame per second.
- **Zoom** targets Auto Zoom ÷ smoothed face width, clamped to the Zoom slider's 1–3 range. Face width is EMA-smoothed (0.35 s). The zoom goal changes only when the target moves more than 6% from it, and then glides at most 0.35 per second. Jitter and small movements leave the zoom still.
- **Settling:** after a face is (re)acquired, zoom waits 1 s for the width filter to settle before retargeting.
- **Outliers:** zero-size, non-finite and frame-clipped meshes are ignored. A single jump of more than 35% in width or 25% in centre is held back for up to three measurements, then accepted if it persists.
- **Dropouts:** no retargeting while the face is missing, so zoom and pan hold. Dropouts up to 1 s keep the filter state; longer ones re-acquire from the next face.
- While Auto Track is on, the Zoom, Pan X and Pan Y sliders are disabled and mirror the applied values. Auto Zoom and Auto Off X/Y still apply. Turning it off keeps the current framing.

---

## Configuration

Tuning constants live in the `AT` object at the top of the inline script (times in seconds, rates per second). The controls are unchanged: Expand, Feather, Zoom, Pan X/Y, Auto Zoom, Auto Off X/Y and BG colour, plus Upload BG, BG URL and Capture.

Auto Zoom is the face's share of frame width: 1 fills the frame with the face (the default), while roughly 0.3–0.4 keeps head and shoulders in frame.

---

## Changelog

### Unreleased

- Auto Track: stabilized zoom and pan (see [Auto Track](#auto-track)). Replaces the per-frame `zoom = 1 / width` assignment.
- Manual Zoom and Pan sliders lock while Auto Track is on and mirror the applied values.
- Canvas keeps the feed's aspect ratio (`object-fit: contain`).
- MediaPipe scripts pinned to the versions jsDelivr currently serves unversioned.
- The webcam is opened once, by camera_utils.
- Added `tests/autotrack.test.mjs`.

---

## Bugs Fixed

1. **Zoom hunting.** Zoom was recomputed from every raw face measurement, so landmark jitter pulsed it on every frame. On a stationary face the original reversed direction 187–207 times in 10 s; the repaired version does not reverse at all.
2. **Zoom beyond the manual range.** Auto Track had no clamp, so zoom reached 25× in testing while the slider sat at its 3× maximum, and the UI showed the wrong value.
3. **Camera loop froze on any error.** camera_utils only schedules the next frame when `onFrame` resolves, and `onFrame` had no error handling, so one MediaPipe error stopped the camera for good.
4. **Webcam opened twice.** `setup()` requested a stream, then `cam.start()` requested another, and the first stream was never stopped.
5. **Mode button before load.** Clicking it before the models existed threw a `TypeError` and left the mode and its label out of sync.
6. **Manual sliders overwritten.** Auto Track rewrote the Zoom and Pan sliders every frame, so manual values vanished.
7. **Frame-clipped faces.** A face cut off by the frame edge has a smaller bounding box, which falsely zoomed in.
8. **Stretched video.** The canvas was sized to the window, ignoring the feed's aspect ratio.
9. **Per-frame waste.** Feathering created a canvas and read pixels back every frame, and the canvas was resized (clearing it) every frame.
10. **Object URL leak.** Uploaded backgrounds never had their object URL revoked.

---

## Testing

Run in Node 22 against the real inline script, with a stubbed DOM and MediaPipe. The sandbox had no browser, webcam or CDN access.

- **Passing (16/16):** stability under 1, 2 and 4% width noise; a real approach with the rate cap and 3× limit; dropouts hold; short and long re-acquisition; spike rejection; invalid meshes ignored; the 1–3 clamp and slider mirroring; manual zoom and pan with Auto Track off, and slider locking; pan independent of size; matching results at 30 and 15 fps; a failing MediaPipe send does not stop the loop; one camera request; UI handlers run before the models load.
- **Syntax:** the inline script compiles.
- **Not verified:** real webcam behaviour and visual smoothness; MediaPipe output; any browser, including `object-fit` on canvas; camera permission prompts; frame rate on your hardware.
