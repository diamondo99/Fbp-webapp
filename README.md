# Grow plan app for the polyhedral plant pot

A mobile web app that helps someone grow a pea plant into an unusual shape
with a pot that can rest on different faces. Gravity and the light (by
default a lamp straight above the pot) make the stem bend, so changing which face the pot rests on changes the shape.

The app:

1. **Generates a target shape** and a grow plan to reach it, such as
   "days 3–5: rest on this marker, turn that marker towards the window".
   Faces are shown as their ArUco markers, never as numbers.
2. **Shows the shape in 3D** inside the real pot model (`.glb`), day by day.
3. **Lets the user change the plan.** Tap a step to get a 3D model of the pot.
   Drag sideways to turn it to any angle, or up and down to tip it over; it
   always drops flat onto the nearest face. The number of days can be changed
   there too.
4. **Follows what actually happened.** Each day the user taps *Done*,
   picks the faces they actually used, or takes a photo. If the pot was placed
   differently, the target shape changes to match. The app does not try to
   steer back to the old shape.
5. **Reads the pot's position from a photo.** It finds the ArUco markers and
   works out which face is on the table.

Everything runs in the browser, so it can be hosted for free on GitHub Pages.
Data is saved on the phone (browser storage), per profile.

## Pages

| Page | What it is for |
|------|----------------|
| **Home** | With the watering recorder on (Settings): a Watering box that must be filled in each day before the camera opens, or ticked "I will water after taking the picture". After a picture, a box for notes. |
| **Home** | The project name (markers 0–10), the date and the day of the grow plan. A camera box (off until you press *Turn camera on*; the same button turns it off): the app checks the markers while you aim and warns when too few can be read. A good picture logs today's position and opens the grow plan. |
| **Grow plan** | The 3D view (plant, the lamp above with its light cone, the A4 sheet, and the target line: only the part that grows next is bright red `#E82F17`, fading smoothly to dark blue `#0B054D`), the day slider, the plan steps, two **other grow plans** (small 3D views with *Change to this plan*), and *Setup and settings* (light: lamp above or window; watering recorder on/off). |
| **Tests, top switch** | Choose the dodecahedron or the icosahedron for the three tests. Each pot keeps its own test rounds, and the grow plan keeps its own pot. |
| **Test 1 · Collect** | Take any number of pictures; each position counts as 3 days (changeable). The plant is only shown after *Done*. |
| **Test 2 · Paint** | Each picture adds a position with a days slider; the plant updates live. |
| **Test 3 · Follow** | A target shape is given; take a picture per step to try to follow it. Shows a match score and an optional hint. |
| **Profile** | Several profiles, each with its own plan, log and test rounds, and a **picture diary**: a calendar with the days a picture was taken; tap a day to see its pictures and notes. |

## Demo setup: the A4 sheet (default)

The light comes from a lamp straight above the pot. Put the pot in the middle
of the A4 sheet that has ArUco markers **101 and 102** (4×4 dictionary,
`ARUCO_4X4_1000_ID101/102.svg`) along one edge. Keep the pot and both
markers in the picture. The app works out which pot face points towards the
markers' edge; that is the "markers" face in the plan. With overhead light
this turn does not change how the plant grows, but it keeps the pot's
position exact.

## Demo setup: the window (optional, Settings → Light → Window)

Put the mockup window on a sheet of paper, with ArUco markers **101 and 102**
(4×4 dictionary, the `ARUCO_4X4_1000_ID101/102.svg` files) on the paper along
the window's edge nearest the pot. Keep the pot and both window markers in the
picture. The app works out the direction from the pot to that edge and picks
the pot face that points most towards it. With one window marker it gives a
rough guess; with none it asks you to pick the window face.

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
| `js/planner.js` | Generates plans (seeded random, so a shape can be reproduced) in which the plant always has room: never through the table or back through the pot. Merges the plan with the daily log, and computes the target shape. |
| `js/aruco.js` | Draws markers as SVG and finds four-sided outlines in pictures (using js-aruco2). |
| `js/pose3d.js` | Finds the pot and the A4 sheet in a picture. The place of every marker on the pot is known, so one readable marker predicts where the others must be; all visible faces are then checked and lined up together. Works with rough prints, dark pots and faces seen from the side. |
| `js/orientation.js` | How the pot stands: measured against the A4 sheet (exact turn, and tilt when it is propped up), or only the face on the table when the sheet is not in view. |
| `js/colors.js` | The colours of the target line (bright red for the day that grows next, fading to blue). |
| `js/photos.js` | Diary pictures, stored in the browser's IndexedDB. |
| `js/photo.js` | Checks a live frame or a picture: enough markers or a warning, and the pose. |
| `js/camera.js` | The live camera box. |
| `js/modes.js` | The three test modes (no user interface). |
| `js/store.js` | Profiles in browser storage. |
| `js/viewer.js` | three.js view of the pot and the stem. |
| `js/posepicker.js` | Choosing a position by turning the pot in 3D: free turning about the vertical, and the nearest face drops flat on the table. Used for plan steps, "I placed it differently" and the picture check. |
| `js/app.js` | The pages and the user interface. |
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
  (6 of the 11 faces on the dodecahedron, 10 of 19 on the icosahedron), and only
  when the plant as grown by then stays clear of the table.
- **The window** is in one fixed direction. The pot's turn towards it is set
  by "face towards the window", which the user picks from the faces that
  point roughly sideways.
- **Photos.** Taken pictures store the measured position, not the nearest
  preset. With both paper markers in view the turn is exact to about a degree
  or two. A pot that stands flat reads as up to 4° tilted in the project's own
  photos, so below 8° the app takes it as flat; above that it keeps the tilt.
  Without the paper the app assumes the photo is upright and taken from
  somewhat above (about 35° down), and the user confirms the markers side.
  The paper markers must be printed on one sheet as in `aruco.docx` (distance
  between their centres 5.33 times their size).
- **Plant shape from photos** is not built yet. Photos only give the pot
  position for now.

## Third-party code

- [three.js](https://threejs.org) r160 (MIT), in `vendor/three/`
- [js-aruco2](https://github.com/damianofalcioni/js-aruco2) 2.0.0 (MIT / BSD), in `vendor/js-aruco2/`

Both are copied into the repository, so the app works without a CDN.
