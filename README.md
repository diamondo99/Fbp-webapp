# Grow plan app for the polyhedral plant pot

A mobile web app that helps someone grow a pea plant into an unusual shape
with a pot that can rest on different faces. Gravity and the window light
make the stem bend, so changing which face the pot rests on changes the shape.

The app:

1. **Generates a target shape** and a grow plan to reach it, such as
   "days 3–5: rest on this marker, turn that marker towards the window".
   Faces are shown as their ArUco markers, never as numbers.
2. **Shows the shape in 3D** inside the real pot model (`.glb`), day by day.
3. **Lets the user change the plan.** Tap a step to pick other faces or
   another number of days.
4. **Follows what actually happened.** Each day the user taps *Done*,
   picks the faces they actually used, or takes a photo. If the pot was placed
   differently, the target shape changes to match. The app does not try to
   steer back to the old shape.
5. **Reads the pot's position from a photo.** It finds the ArUco markers and
   works out which face is on the table.

Everything runs in the browser, so it can be hosted for free on GitHub Pages.
The plan is saved on the phone (browser storage).

## Run it locally

Any static file server works. With Python:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. To try it on a phone on the same Wi-Fi, open
`http://<your computer's IP>:8000`. The camera button only works over https
or on localhost, so use GitHub Pages for real phone tests.

## Put it online with GitHub Pages

1. Merge this branch into `main`.
2. On GitHub, open **Settings → Pages**. Under *Build and deployment* pick
   **Deploy from a branch**, then branch `main` and folder `/ (root)`, and save.
3. After a minute the app is at `https://diamondo99.github.io/Fbp-webapp/`.

GitHub Pages on a private repository needs a paid GitHub plan (GitHub Pro is
free for students through the GitHub Student Developer Pack). The other option
is to make the repository public.

## Tests

```bash
npm test
```

This needs Node 18 or later. The photo tests also need Python 3 with Pillow
(`pip install pillow`), only to decode the test JPEGs.

## How it works

| File | What it does |
|------|--------------|
| `js/pot.js` | Reads `assets/pots/*_aruco_corners.json`: face normals, the opening, and how the pot sits for a pose (face on the table + face towards the window). |
| `js/growth.js` | Stem simulation: logistic growth in length, with the tip turning up (gravitropism) and towards the window (phototropism). Stem already grown stays fixed to the pot. |
| `js/planner.js` | Generates plans (seeded random, so a shape can be reproduced), merges the plan with the daily log, and computes the target shape. |
| `js/aruco.js` | Draws markers as SVG and finds them in photos (DICT_4X4_50, using js-aruco2). |
| `js/orientation.js` | Fits the pot's rotation to the markers found and picks the face on the table. |
| `js/viewer.js` | three.js view of the pot and the stem. |
| `js/app.js` | The user interface. |
| `assets/pots/` | The pot models and marker positions, copied from the design folder. |
| `tools/blender/` | The Blender scripts that made the models and JSON files. |
| `data/test_results.csv` | The October 2026 light experiment (groups a–e = 100, 80, 60, 40, 20 % LED light). Not used by the app yet. |

### Assumptions to check (all are guesses)

- **Growth numbers.** Start length 10 mm, final length 300 mm, growth rate
  0.25 per day, gravitropism 1.5 per day (a tilted tip turns most of the way
  up in about a day), phototropism 0.5 per day, and window light coming in 20°
  above horizontal. They can be changed in *Setup* and should be calibrated with
  photos from the user test.
- **The plan starts upright** for 3 days so the sprout first grows out of the
  pot. After that it only uses faces where the opening does not point down
  (6 of the 11 faces on the dodecahedron).
- **The window** is in one fixed direction. The pot's turn towards it is set
  by "face towards the window", which the user picks from the faces that
  point roughly sideways.
- **Photos.** The photo must show at least two markers. The app assumes the
  photo is upright and taken from somewhat above (about 35° down). It cannot
  tell which side faces the window, so the user confirms that.
- **Plant shape from photos** is not built yet. Photos only give the pot
  position for now.

## Third-party code

- [three.js](https://threejs.org) r160 (MIT), in `vendor/three/`
- [js-aruco2](https://github.com/damianofalcioni/js-aruco2) 2.0.0 (MIT / BSD), in `vendor/js-aruco2/`

Both are copied into the repository, so the app works without a CDN.
