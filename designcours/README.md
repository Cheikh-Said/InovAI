# Page Peel — curl to reveal

A click-driven page corner fold built with HTML, CSS and vanilla JavaScript,
rendered on a single `<canvas>` through raw WebGL (no libraries, no build step,
no server, no external assets). All paths are relative, so it works on GitHub
Pages or straight from `file://`.

## Live demo

```
https://<username>.github.io/<repository>/designcours/designCourse.html
```

## Files

```
designcours/
├── designCourse.html       # masthead, card stack, WebGL canvas, two buttons
├── css/style.css           # layout, cards, paper zones, join hit target
├── js/page-peel.js         # WebGL peel engine, configurable fold geometry
└── README.md
```

## The layer stack

1. **Card 3** — two thin 1 px edges at 3 px / 6 px offset behind card 2, no block
   shadow, lighter than card 2.
2. **Card 2** — the real card underneath: heading, one line of copy and the
   **Are you sure?** button.  Positioned by JS from the active fold geometry.
3. **Card 1** — the page, drawn on the WebGL canvas.  Stays opaque wherever paper
   exists; the translucent flap is composited last, depth writes off, sorted back
   to front.

## Public API

```js
pagePeel.setPeel({ corner: 'BR', size: 'auto' }); // or { corner: 'TL', size: 0.35 }
pagePeel.getPeel();                              // { corner, size, minSize }
```

- `corner`: `'TL' | 'TR' | 'BL' | 'BR'` (diagonal corner peel) or `'L' | 'R' | 'T' | 'B'`
  (whole edge peel, fold line parallel to that edge).
- `size`: `'auto'` (default, smallest fold that fully reveals the button with
  24 px clearance), a number `0..1` (fraction of the card's shorter side), or a
  string like `'180px'`.
- `minSize: false` disables the automatic minimum.
- Initial values come from `data-corner` / `data-size` on `.paper-wrap`.

Calling `setPeel` while open animates the corner closed first, then switches —
never a jump.

## Geometry

One 80 × 100 mesh, one surface function, eight directions.

Fold frame: origin `O`, inward unit vector `u`, perpendicular `v`, folded
distance `t(q) = t · (1 − 0.06·(q/qMax)²)` (a gently bowed crease) and curl radius
`r(q) = t / (1.25π) · lerp(0.85|0.95, 1.15|1.05)` (grows along the fold line for
corner peels).

```
angle = d / r          // d = t(q) - s, s = signed distance along the fold
lateral offset = r·sin(angle)
height         = r·(1 − cos(angle))
position       = p + u·(d − r·sin(angle))
```

There is no flat reflected branch: the deepest point rolls through about 1.25π,
so the whole flap stays on the cylindrical surface. Corner peels tilt the fold
11° off the diagonal; edge peels keep `u` perpendicular to the chosen edge.

The same `surface()` drives rendering, the shadow and the numeric overlap guard,
so they cannot disagree.

## Interaction

- Click or tap **Join us**: fade out in 150 ms, then ease-in-out fold for 900 ms.
- Repeated clicks during the animation are ignored.
- **Are you sure?** is `disabled` until the fold is fully open.
- **Escape** or a click outside the card closes the corner and restores
  **Join us**.
- No hover and no drag peeling. Both controls are keyboard-accessible real
  buttons. `requestAnimationFrame` stops when the motion settles. Reduced
  motion skips the animation.

## Deployment

Push the `designcours/` folder to `main`; the existing
`.github/workflows/static.yml` publishes the repository root. Open
`https://<username>.github.io/<repository>/designcours/designCourse.html`.

## Verification

Headless-browser screenshots at 0%, 25%, 50%, 75% and 100% open for every corner at
`size: 'auto'`, `0.35` and `0.6`:

- 0% — nothing but card 1 and the thin stack edges.
- 50% / 100% — no straight horizontal or vertical edge on the flap, no pixel of
  flap or shadow outside the card, the button fully visible and not overlapped.
- Switching the corner while open animates closed first and has no visual glitch.

Check keyboard/touch input and rendering on physical devices manually.
