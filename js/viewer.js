// 3D view of the pot (from the .glb) and the stem, using three.js.
// The model files and the simulation use Blender's frame (Z up, mm);
// three.js is Y up, so (x, y, z) -> (x, z, -y), the same as the glTF exporter.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { lineColors, LINE_NEAR, LINE_FAR } from './colors.js';
import { MARKER_BITS, WINDOW_IDS } from './aruco.js';

const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

export { LINE_NEAR, LINE_FAR };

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

/** A canvas texture of an ArUco marker (white margin, black border, 4x4 bits). */
function markerTexture(id) {
  const bits = MARKER_BITS[id];
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#000';
  g.fillRect(8, 8, 48, 48);
  g.fillStyle = '#fff';
  for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) if (bits && bits[r * 4 + k] === '1') g.fillRect(16 + k * 8, 16 + r * 8, 8, 8);
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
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
  /** `mini`: small preview that turns slowly and leaves touches to the page. */
  constructor(canvas, { mini = false } = {}) {
    this.canvas = canvas;
    this.mini = mini;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    this.camera.position.set(-60, 230, 420);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(40, 110, 0);
    this.controls.enableDamping = true;
    if (mini) {
      this.controls.enableZoom = false;
      this.controls.enablePan = false;
      this.controls.enabled = false;
      canvas.style.touchAction = 'pan-y';
      this.controls.autoRotate = true;
      this.controls.autoRotateSpeed = 1.2;
    }

    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x8a7f6a, 1.1);
    this.scene.add(this.hemi);
    // Side light, used in window mode only.
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    this.sun.position.set(300, 400, 200);
    this.scene.add(this.sun);

    // Table and window, in world coordinates. Window is towards +X.
    const table = new THREE.Mesh(
      new THREE.CircleGeometry(160, 64),
      new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 1 }),
    );
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    this.table = table;
    this.scene.add(table);

    this.buildSheet();
    this.buildSpotlight();
    this.buildWindow();
    this.setLightMode('overhead');
    if (mini) this.lampShade.visible = this.lampBulb.visible = this.beam.visible = false;

    this.potGroup = new THREE.Group();
    this.potGroup.matrixAutoUpdate = false;
    this.scene.add(this.potGroup);
    this.stemMaterial = new THREE.MeshStandardMaterial({ color: 0x3f8f3a, roughness: 0.6 });
    this.ghostMaterial = new THREE.LineBasicMaterial({ vertexColors: true });
    this.nextMaterial = new THREE.MeshBasicMaterial({ color: LINE_NEAR });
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

  // A4 sheet under the pot (pot in the middle), turned so that one
  // LONG edge (297 mm) is on the +X side. Markers 101 and 102 sit along that
  // long edge: that is the side the pose's "markers" face points to.
  buildSheet() {
    this.sheet = new THREE.Group();
    const A4_LONG = 297;
    const A4_SHORT = 210;
    const paper = new THREE.Mesh(
      new THREE.PlaneGeometry(A4_SHORT, A4_LONG), // x: short side, z: long side
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 }),
    );
    paper.rotation.x = -Math.PI / 2;
    paper.position.y = 0.3;
    paper.receiveShadow = true;
    this.sheet.add(paper);
    const size = 40;
    WINDOW_IDS.forEach((id, i) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: markerTexture(id) }));
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = Math.PI / 2; // marker's top towards the pot
      m.position.set(A4_SHORT / 2 - size / 2 - 8, 0.6, (i ? 1 : -1) * 90);
      this.sheet.add(m);
    });
    this.scene.add(this.sheet);
  }

  // Lamp straight above the pot: a spot light with a soft visible cone.
  buildSpotlight() {
    this.lamp = new THREE.Group();
    const spot = new THREE.SpotLight(0xfff4d6, 1.5, 0, Math.PI / 7, 0.6, 0);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.bias = -0.0005;
    this.lamp.add(spot);
    this.lamp.add(spot.target);
    this.spot = spot;
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(18, 34, 26, 32, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.6, side: THREE.DoubleSide }),
    );
    this.lamp.add(shade);
    const bulb = new THREE.Mesh(new THREE.CircleGeometry(30, 32), new THREE.MeshBasicMaterial({ color: 0xfff6dc }));
    bulb.rotation.x = Math.PI / 2;
    bulb.position.y = -10;
    this.lamp.add(bulb);
    this.lampShade = shade;
    this.lampBulb = bulb;
    // Visible light cone (open, additive, very faint).
    this.beam = new THREE.Mesh(
      new THREE.ConeGeometry(1, 1, 48, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0xffe7a8, transparent: true, opacity: 0.07, depthWrite: false,
        side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      }),
    );
    this.lamp.add(this.beam);
    this.scene.add(this.lamp);
    this.setLampHeight(520);
  }

  setLampHeight(h) {
    this.lampHeight = h;
    this.spot.position.set(0, h - 12, 0);
    this.spot.target.position.set(0, 0, 0);
    this.lampShade.position.y = h;
    this.lampBulb.position.y = h - 12;
    const r = Math.tan(this.spot.angle) * (h - 12);
    this.beam.scale.set(r, h - 12, r);
    this.beam.position.y = (h - 12) / 2;
    this.spot.shadow.camera.near = h / 4;
    this.spot.shadow.camera.far = h * 1.5;
    this.spot.shadow.camera.updateProjectionMatrix();
  }

  buildWindow() {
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
  }

  /** 'overhead' (lamp above the pot, A4 sheet) or 'window' (side light). */
  setLightMode(mode) {
    this.lightMode = mode === 'window' ? 'window' : 'overhead';
    const over = this.lightMode === 'overhead';
    this.window.visible = !over;
    this.sun.visible = !over;
    this.lamp.visible = over;
    this.sheet.visible = over;
    this.hemi.intensity = over ? 0.9 : 1.6;
    if (over) this.table.scale.setScalar(1.3);
    else this.setWindowDistance(this.windowDistance);
  }

  /** Put the window `distance` mm from the pot, towards +X. */
  setWindowDistance(distance) {
    this.windowDistance = distance;
    this.window.position.set(distance, 0, 0);
    if (this.lightMode === 'window') this.table.scale.setScalar(Math.max(1, (distance + 20) / 160));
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
      if (o.isMesh) {
        o.material = new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.85, flatShading: true });
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });
    this.potGroup.add(this.potMesh);
  }

  setPose(transform) {
    this.potGroup.matrix.copy(poseMatrix(transform));
    this.potGroup.matrixWorldNeedsUpdate = true;
  }

  /**
   * Stem points (pot frame) up to `upto` (index), drawn as a green tube.
   * `ghost`: the full target line. With `ghostDayEnds` and `today` only the
   * growth of day `today` is bright red; it fades smoothly to dark blue.
   */
  setStem({ points, upto = points ? points.length - 1 : 0, ghost, ghostDayEnds, today }) {
    for (const key of ['stem', 'ghost', 'nextTube']) {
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
      this.stem.castShadow = true;
      this.potGroup.add(this.stem);
    }
    if (ghost && ghost.length >= 2) {
      const geo = new THREE.BufferGeometry().setFromPoints(ghost.map(toThree));
      let mat = this.ghostPlainMaterial;
      if (ghostDayEnds && today != null) {
        const colors = new Float32Array(ghost.length * 3);
        lineColors(ghost.length, ghostDayEnds, today).forEach((c, i) => colors.set(c, i * 3));
        geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
        mat = this.ghostMaterial;
      }
      this.ghost = new THREE.Line(geo, mat);
      this.potGroup.add(this.ghost);
      // The day that grows next, as a thin bright red tube so it stands out.
      if (ghostDayEnds && today != null && today >= 0 && today < ghostDayEnds.length) {
        const a = today === 0 ? 0 : ghostDayEnds[today - 1];
        const seg = ghost.slice(a, ghostDayEnds[today] + 1).map(toThree);
        if (seg.length >= 2) {
          const curve = new THREE.CatmullRomCurve3(seg);
          this.nextTube = new THREE.Mesh(new THREE.TubeGeometry(curve, seg.length * 2, 1.3, 6, false), this.nextMaterial);
          this.potGroup.add(this.nextTube);
        }
      }
    }
  }

  /**
   * Point the camera so the pot and a stem of up to `stemLength` mm in any
   * direction are in view, plus the near edge of the window in window mode.
   */
  frame(stemLength) {
    const L = Math.max(120, stemLength);
    const over = this.lightMode !== 'window';
    const lampH = Math.max(0.9 * L, 160) + 110;
    const box = new THREE.Box3(
      new THREE.Vector3(over ? -Math.max(0.6 * L, 150) : -0.7 * L, 0, -0.4 * L),
      new THREE.Vector3(over ? Math.max(0.6 * L, 150) : this.windowDistance + 10, over ? lampH + 20 : Math.max(0.9 * L, 160), 0.4 * L),
    );
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dist = (sphere.radius / Math.sin((this.camera.fov * Math.PI) / 360)) * 0.8;
    const dir = new THREE.Vector3(-0.12, 0.32, 1).normalize();
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = dist / 50;
    this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
    this.setLampHeight(lampH);
  }

  /** Close-up on the pot and the first part of the stem (small viewers). */
  frameClose(stemLength) {
    const h = Math.min(Math.max(160, stemLength * 0.8), 260);
    const center = new THREE.Vector3(0, h * 0.42, 0);
    const dist = h * 2.0;
    const dir = new THREE.Vector3(-0.35, 0.45, 1).normalize();
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 50;
    this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
    this.setLampHeight(Math.max(420, stemLength + 200));
  }
}
