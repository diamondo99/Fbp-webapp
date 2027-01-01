// Live camera in a reserved rectangle, with a marker check on the preview.
//
// mountCamera(container, { getPot, onPicture }) builds the box. The camera
// is off until the user presses "Turn camera on" (the same button turns it
// off again). Leaving the page calls stop().
// onPicture(canvas) gets the full-size frame when the user takes a picture
// (or a picked file, when there is no camera).

import { scanLive, outline } from './photo.js';

const LIVE_PAUSE_MS = 250; // at least this long between two checks; longer on slow phones

// `blocked()` (optional) returns a warning when the camera may not open yet
// (for example: watering not filled in), or nothing when it may.

export function mountCamera(container, { getPot, onPicture, shootLabel = 'Take picture', blocked = () => null }) {
  container.classList.add('camera-block');
  container.innerHTML = `
    <div class="camera">
      <video playsinline muted autoplay></video>
      <canvas class="overlay"></canvas>
      <div class="cam-msg">Camera is off.</div>
      <div class="cam-status" hidden></div>
    </div>
    <div class="actions cam-actions">
      <button type="button" class="secondary cam-toggle" aria-pressed="false">Turn camera on</button>
      <button type="button" class="primary shoot" disabled>${shootLabel}</button>
      <label class="button secondary upload">Use a saved photo<input type="file" accept="image/*" hidden></label>
    </div>
    <p class="status cam-note"></p>`;
  const video = container.querySelector('video');
  const overlay = container.querySelector('.overlay');
  const msg = container.querySelector('.cam-msg');
  const status = container.querySelector('.cam-status');
  const shoot = container.querySelector('.shoot');
  const toggle = container.querySelector('.cam-toggle');

  const setToggle = (on) => {
    toggle.textContent = on ? 'Turn camera off' : 'Turn camera on';
    toggle.setAttribute('aria-pressed', String(on));
  };
  toggle.addEventListener('click', () => (wanted ? stop() : start()));
  const fileInput = container.querySelector('input[type=file]');

  let stream = null;
  let timer = null;
  let wanted = false;

  const setMsg = (text) => {
    msg.textContent = text || '';
    msg.hidden = !text;
  };

  function showBlocked(text) {
    setMsg(`⚠ ${text}`);
    msg.classList.add('warn');
    container.querySelector('.camera').classList.remove('flash');
  }

  async function start() {
    const why = blocked();
    if (why) {
      showBlocked(why);
      return;
    }
    msg.classList.remove('warn');
    wanted = true;
    setToggle(true);
    if (stream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setMsg('The camera needs https (or localhost). Use a saved photo instead.');
      shoot.disabled = true;
      wanted = false;
      setToggle(false);
      return;
    }
    setMsg('Starting the camera…');
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        audio: false,
      });
      if (!wanted) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = s;
      video.srcObject = stream;
      await video.play().catch(() => {});
      setMsg('');
      shoot.disabled = false;
      timer = setTimeout(liveLoop, LIVE_PAUSE_MS);
    } catch (err) {
      setMsg(`No camera: ${err.message || err.name}. Use a saved photo instead.`);
      shoot.disabled = true;
      wanted = false;
      setToggle(false);
    }
  }

  function stop() {
    wanted = false;
    clearTimeout(timer);
    timer = null;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
    shoot.disabled = true;
    setToggle(false);
    setMsg('Camera is off.');
    msg.classList.remove('warn');
    status.hidden = true;
    overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
  }

  function liveLoop() {
    const t0 = performance.now();
    try {
      liveCheck();
    } finally {
      // Rest at least as long as the check took, so the page stays responsive.
      if (stream) timer = setTimeout(liveLoop, Math.max(LIVE_PAUSE_MS, performance.now() - t0));
    }
  }

  function liveCheck() {
    const pot = getPot();
    if (!pot || video.readyState < 2 || !container.offsetParent) return;
    const { detections, quality, width, height } = scanLive(pot, video);
    // Match the overlay to the video as shown (object-fit: cover).
    const cw = video.clientWidth;
    const ch = video.clientHeight;
    overlay.width = cw;
    overlay.height = ch;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, cw, ch);
    if (width) {
      const f = Math.max(cw / width, ch / height);
      outline(ctx, detections, f, (cw - width * f) / 2, (ch - height * f) / 2);
    }
    status.hidden = false;
    status.className = `cam-status ${quality.level}`;
    status.textContent = quality.level === 'bad' ? `⚠ ${quality.message}` : quality.message;
  }

  shoot.addEventListener('click', () => {
    if (!video.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    flash();
    onPicture(c);
  });

  container.querySelector('.upload').addEventListener('click', (e) => {
    const why = blocked();
    if (why) {
      e.preventDefault();
      showBlocked(why);
    }
  });

  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const why = blocked();
    if (why) {
      showBlocked(why);
      return;
    }
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const c = document.createElement('canvas');
    c.width = bitmap.width;
    c.height = bitmap.height;
    c.getContext('2d').drawImage(bitmap, 0, 0);
    onPicture(c);
  });

  function flash() {
    container.querySelector('.camera').classList.remove('flash');
    void container.offsetWidth;
    container.querySelector('.camera').classList.add('flash');
  }

  return { start, stop, clearBlocked: () => { if (!wanted && msg.classList.contains('warn')) { msg.classList.remove('warn'); setMsg('Camera is off.'); } }, setBusy: (b) => (shoot.disabled = b || !stream) };
}
