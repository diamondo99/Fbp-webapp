// 3D view of the pot (from the .glb) and the stem, using three.js.
// The model files and the simulation use Blender's frame (Z up, mm);
// three.js is Y up, so (x, y, z) -> (x, z, -y), the same as the glTF exporter.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

// Colours of the target line: today -> far from today.
export const LINE_NEAR = '#E82F17';
export const LINE_FAR = '#0B054D';

// One download per model, shared by all viewers.
const modelCache = new Map();
function loadModel(url) {
  if (!modelCache.has(url)) modelCache.set(url, new GLTFLoader().loadAsync(url));
  return modelCache.get(url);
}

/** Day index of each stem point, from the index of the last point of each day. */
export function pointDays(count, dayEnds) {
  const days = new Array(count);
  let d = 0;
  for (let i = 0; i < count; i++) {
    while (d < dayEnds.length - 1 && i > dayEnds[d]) d++;
    days[i] = d;
  }
  return days;
}

function poseMatrix(T) {
  // M = C * [R | t] * C^-1, with C the axis change above.
  const C = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1);
  const R = T.R;
  const M = new THREE.Matrix4().set(
    R[0][0], R[0][1], R[0][2], T.t[0],
    R[1][0], R[1][1], R[1][2], T.t[1],
    R[2][0], R[2][1], R[2][2], T.t[2],
    0, 0, 0, 1,
  );
  return C.clone().multiply(M).multiply(C.clone().invert());
}

export class PotViewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    this.camera.position.set(-60, 230, 420);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(40, 110, 0);
    this.controls.enableDamping = true;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7f6a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(300, 400, 200);
    this.scene.add(sun);

    // Table and window, in world coordinates. Window is towards +X.
    const table = new THREE.Mesh(
      new THREE.CircleGeometry(160, 64),
      new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 1 }),
    );
    table.rotation.x = -Math.PI / 2;
    this.table = table;
    this.scene.add(table);
    // Window: a big glass pane with a frame, standing on the far side of
    // the table, far enough away that the stem cannot reach it.
    this.window = new THREE.Group();
    this.windowSize = { w: 420, h: 460 };
    const { w: ww, h: wh } = this.windowSize;
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(ww, wh),
      new THREE.MeshBasicMaterial({ color: 0xbfe3ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
    );
    glass.position.y = wh / 2;
    this.window.add(glass);
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.9 });
    const bar = (w, h, x, y) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(6, h, w), frameMat);
      m.position.set(0, y, x);
      this.window.add(m);
    };
    bar(ww + 12, 12, 0, 0);
    bar(ww + 12, 12, 0, wh);
    bar(12, wh, -ww / 2, wh / 2);
    bar(12, wh, ww / 2, wh / 2);
    bar(8, wh, 0, wh / 2);
    glass.rotation.y = -Math.PI / 2;
    this.scene.add(this.window);
    this.setWindowDistance(380);

    this.potGroup = new THREE.Group();
    this.potGroup.matrixAutoUpdate = false;
    this.scene.add(this.potGroup);
    this.stemMaterial = new THREE.MeshStandardMaterial({ color: 0x3f8f3a, roughness: 0.6 });
    this.ghostMaterial = new THREE.LineBasicMaterial({ vertexColors: true });
    this.ghostPlainMaterial = new THREE.LineBasicMaterial({ color: 0x9aa59a, transparent: true, opacity: 0.8 });

    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas);
    const loop = () => {
      // Draw only while the canvas is on screen (pages that are hidden skip).
      if (canvas.offsetParent) {
        this.controls.update();
        this.renderer.render(this.scene, this.camera);
      }
      requestAnimationFrame(loop);
    };
    loop();
  }

  /** Put the window `distance` mm from the pot, towards +X. */
  setWindowDistance(distance) {
    this.windowDistance = distance;
    this.window.position.set(distance, 0, 0);
    this.table.scale.setScalar(Math.max(1, (distance + 20) / 160));
  }

  resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  async setPotModel(url) {
    if (this.potMesh) this.potGroup.remove(this.potMesh);
    const gltf = await loadModel(url);
    this.potMesh = gltf.scene.clone(true);
    this.potMesh.traverse((o) => {
      if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.85, flatShading: true });
    });
    this.potGroup.add(this.potMesh);
  }

  setPose(transform) {
    this.potGroup.matrix.copy(poseMatrix(transform));
    this.potGroup.matrixWorldNeedsUpdate = true;
  }

  /**
   * Stem points (pot frame) up to `upto` (index), drawn as a green tube.
   * `ghost`: the full target line. With `ghostDayEnds` and `today` it is
   * coloured from red (today) to dark blue (furthest day from today).
   */
  setStem({ points, upto = points ? points.length - 1 : 0, ghost, ghostDayEnds, today }) {
    for (const key of ['stem', 'ghost']) {
      if (this[key]) {
        this.potGroup.remove(this[key]);
        this[key].geometry.dispose();
        this[key] = null;
      }
    }
    const pts = points ? points.slice(0, Math.max(2, upto + 1)).map(toThree) : [];
    if (pts.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(pts);
      this.stem = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, pts.length * 2), 2.2, 8, false), this.stemMaterial);
      this.potGroup.add(this.stem);
    }
    if (ghost && ghost.length >= 2) {
      const geo = new THREE.BufferGeometry().setFromPoints(ghost.map(toThree));
      let mat = this.ghostPlainMaterial;
      if (ghostDayEnds && today != null) {
        const days = pointDays(ghost.length, ghostDayEnds);
        const last = ghostDayEnds.length - 1;
        const t0 = Math.max(0, Math.min(last, today));
        const span = Math.max(1, t0, last - t0);
        const near = new THREE.Color(LINE_NEAR);
        const far = new THREE.Color(LINE_FAR);
        const c = new THREE.Color();
        const colors = new Float32Array(ghost.length * 3);
        days.forEach((d, i) => {
          c.copy(near).lerp(far, Math.min(1, Math.abs(d - t0) / span));
          colors.set([c.r, c.g, c.b], i * 3);
        });
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        mat = this.ghostMaterial;
      }
      this.ghost = new THREE.Line(geo, mat);
      this.potGroup.add(this.ghost);
    }
  }

  /**
   * Point the camera so the pot, a stem of up to `stemLength` mm in any
   * direction, and the near edge of the window are all in view.
   */
  frame(stemLength) {
    const L = Math.max(120, stemLength);
    const box = new THREE.Box3(
      new THREE.Vector3(-0.7 * L, 0, -0.4 * L),
      new THREE.Vector3(this.windowDistance + 10, Math.max(0.9 * L, 160), 0.4 * L),
    );
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dist = (sphere.radius / Math.sin((this.camera.fov * Math.PI) / 360)) * 0.8;
    const dir = new THREE.Vector3(-0.12, 0.32, 1).normalize();
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = dist / 50;
    this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
  }
}
