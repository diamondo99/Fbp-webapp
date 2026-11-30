// 3D view of the pot (from the .glb) and the stem, using three.js.
// The model files and the simulation use Blender's frame (Z up, mm);
// three.js is Y up, so (x, y, z) -> (x, z, -y), the same as the glTF exporter.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const toThree = ([x, y, z]) => new THREE.Vector3(x, z, -y);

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
    this.scene.add(table);
    const win = new THREE.Mesh(
      new THREE.PlaneGeometry(140, 200),
      new THREE.MeshBasicMaterial({ color: 0xbfe3ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide }),
    );
    win.position.set(190, 130, 0);
    win.rotation.y = -Math.PI / 2;
    this.scene.add(win);

    this.potGroup = new THREE.Group();
    this.potGroup.matrixAutoUpdate = false;
    this.scene.add(this.potGroup);
    this.stemMaterial = new THREE.MeshStandardMaterial({ color: 0x3f8f3a, roughness: 0.6 });
    this.ghostMaterial = new THREE.LineBasicMaterial({ color: 0x9aa59a, transparent: true, opacity: 0.8 });

    this.resize();
    window.addEventListener('resize', () => this.resize());
    const loop = () => {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      requestAnimationFrame(loop);
    };
    loop();
  }

  resize() {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  async setPotModel(url) {
    if (this.potMesh) this.potGroup.remove(this.potMesh);
    const gltf = await new GLTFLoader().loadAsync(url);
    this.potMesh = gltf.scene;
    this.potMesh.traverse((o) => {
      if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.85, flatShading: true });
    });
    this.potGroup.add(this.potMesh);
  }

  setPose(transform) {
    this.potGroup.matrix.copy(poseMatrix(transform));
    this.potGroup.matrixWorldNeedsUpdate = true;
  }

  /** Stem points (pot frame) up to `uptoIndex`; optional ghost = full target. */
  setStem(points, uptoIndex, ghostPoints) {
    for (const key of ['stem', 'ghost']) {
      if (this[key]) {
        this.potGroup.remove(this[key]);
        this[key].geometry.dispose();
        this[key] = null;
      }
    }
    const pts = points.slice(0, Math.max(2, uptoIndex + 1)).map(toThree);
    if (pts.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(pts);
      this.stem = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.max(8, pts.length * 2), 2.2, 8, false), this.stemMaterial);
      this.potGroup.add(this.stem);
    }
    if (ghostPoints && ghostPoints.length >= 2) {
      this.ghost = new THREE.Line(new THREE.BufferGeometry().setFromPoints(ghostPoints.map(toThree)), this.ghostMaterial);
      this.potGroup.add(this.ghost);
    }
  }

  /** Point the camera so a stem of `stemLength` mm fits in any pot position, plus the window. */
  frame(stemLength) {
    const r = Math.max(100, stemLength * 0.5 + 30);
    const sphere = new THREE.Sphere(new THREE.Vector3(30, r * 0.55, 0), r);
    const dist = sphere.radius / Math.sin((this.camera.fov * Math.PI) / 360) * 0.9;
    const dir = new THREE.Vector3(-0.25, 0.35, 1).normalize();
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = dist / 50;
    this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
  }
}
