// Choosing a position by turning the pot itself in a 3D view.
//
// Dragging sideways turns the pot about the vertical: any angle is fine and it
// stays where it is let go. Dragging up or down tips it over, and when it is
// let go the nearest face drops flat on the table. The camera stands on the
// paper markers' side, so the face in front is the one turned to the markers.

import { matMul, axisAngle } from './vec.js';
import { poseTransform, copyPose } from './pot.js';
import { dropOnFace, placementOf, turnDrag, tipDrag } from './orientation.js';

const LOCK_PX = 6; // movement after which a drag is either a turn or a tip
const DROP_MS = 220;

export class PosePicker {
  constructor(canvas) {
    this.canvas = canvas;
    this.onChange = () => {}; // called with every new position
    this.R = null;
    this.drag = null;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('keydown', (e) => this.key(e));
  }

  /** Start from `pose`. It stays exactly as it is until the pot is moved. */
  start(viewer, pot, pose) {
    cancelAnimationFrame(this.frame);
    this.viewer = viewer;
    this.pot = pot;
    this.drag = null;
    this.pose = copyPose(pose);
    this.R = poseTransform(pot, pose).R;
    this.draw(this.R);
  }

  stop() {
    cancelAnimationFrame(this.frame);
    this.R = this.drag = null;
  }

  draw(R) {
    this.viewer.setPose(poseTransform(this.pot, { R }));
  }

  /** Put the pot down from rotation `R`: the nearest face goes flat on the table. */
  drop(R) {
    const { axis, angle, R: flat } = dropOnFace(this.pot, R);
    this.R = flat;
    this.pose = placementOf(this.pot, flat);
    this.onChange(this.pose);
    cancelAnimationFrame(this.frame);
    if (angle < 0.002 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.draw(flat);
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, Math.max(0, now - t0) / DROP_MS);
      this.draw(t < 1 ? matMul(axisAngle(axis, angle * t * t), R) : flat);
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  down(e) {
    if (!this.R || this.drag || e.button > 0) return;
    cancelAnimationFrame(this.frame);
    this.draw(this.R);
    this.canvas.setPointerCapture(e.pointerId);
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, kind: null, R: this.R };
  }

  move(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.kind) {
      if (Math.hypot(dx, dy) < LOCK_PX) return;
      // Count from here, so the pot does not jump.
      Object.assign(d, { kind: Math.abs(dx) >= Math.abs(dy) ? 'turn' : 'tip', x: e.clientX, y: e.clientY });
      return;
    }
    d.R = d.kind === 'turn' ? turnDrag(this.R, dx) : tipDrag(this.R, dy);
    this.draw(d.R);
    this.onChange(placementOf(this.pot, dropOnFace(this.pot, d.R).R));
  }

  up(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    if (d.R !== this.R) this.drop(d.R);
  }

  /** Arrow keys: left and right turn by 1 degree (Shift: 10), up and down tip to the next face. */
  key(e) {
    if (!this.R || this.drag) return;
    const side = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const tip = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!side && !tip) return;
    e.preventDefault();
    const rad = Math.PI / 180;
    if (side) {
      this.drop(matMul(axisAngle([0, 0, 1], side * (e.shiftKey ? 10 : 1) * rad), this.R));
      return;
    }
    const { bottom } = placementOf(this.pot, this.R);
    for (let a = 5; a <= 180; a += 5) {
      const R = matMul(axisAngle([0, 1, 0], tip * a * rad), this.R);
      if (placementOf(this.pot, dropOnFace(this.pot, R).R).bottom !== bottom) {
        this.drop(R);
        return;
      }
    }
  }
}
