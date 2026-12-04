import { Renderer } from './renderer.js';
import { Drone } from './audio.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const params = new URLSearchParams(location.search);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- física ----------
const RS_KM_PER_MSUN = 2.95325;          // radio de Schwarzschild por masa solar (km)
const GM_SUN = 1.32712e20;               // m³/s²
const C_KMS = 299792.458;
const AU_KM = 1.495978707e8;

// ---------- formato en español ----------
const fmt = (x, d = 1) => x.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
function sci(x, d = 1) {
  if (x === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(x)));
  if (e >= -2 && e < 4) return fmt(x, e < 0 ? 3 : e < 1 ? 2 : e < 2 ? 1 : 0);
  const m = x / 10 ** e;
  return `${fmt(m, d)} × 10${String(e).split('').map((c) => SUP[c]).join('')}`;
}
function distance(km) {
  if (km > 0.2 * AU_KM) return `${fmt(km / AU_KM, km > 10 * AU_KM ? 0 : 2)} UA`;
  if (km > 1e6) return `${sci(km, 2)} km`;
  return `${fmt(km, km < 100 ? 1 : 0)} km`;
}

// ---------- recorrido de cámara por capítulo ----------
// d: distancia (rs) · incl: elevación sobre el disco · az: azimut · fov vertical · sx: desplazamiento del encuadre
const KEYS = [
  { d: 34,   incl: 6,   az: -95, fov: 36, sx: 0.20, roll: -4, look: 0 },
  { d: 23,   incl: 2.4, az: -70, fov: 44, sx: 0.24, roll: -2, look: 0 },
  { d: 19,   incl: 17,  az: -15, fov: 48, sx: 0.23, roll: 3,  look: 0 },
  { d: 10.5, incl: 0.7, az: 25,  fov: 54, sx: 0.21, roll: 0,  look: 0 },
  { d: 5.6,  incl: 9,   az: 70,  fov: 64, sx: 0.19, roll: -6, look: 0 },
  { d: 2.9,  incl: 20,  az: 115, fov: 88, sx: 0.0,  roll: 6,  look: -36 },
  { d: 1.32, incl: 4,   az: 150, fov: 100, sx: 0.0, roll: 0,  look: -64 },
  { d: 1.0,  incl: 3,   az: 170, fov: 104, sx: 0.0, roll: 0,  look: -72 },
];
function keyAt(f) {
  const i = clamp(Math.floor(f), 0, KEYS.length - 2), t = smooth(clamp(f - i, 0, 1));
  const a = KEYS[i], b = KEYS[i + 1], o = {};
  for (const k in a) o[k] = k === 'd' ? Math.exp(lerp(Math.log(a.d), Math.log(b.d), t)) : lerp(a[k], b[k], t);
  return o;
}

// ---------- estado ----------
const S = {
  mass: 10, lensing: 1, doppler: 1, lensT: 1, dopT: 1,
  free: false, spin: reduced ? 0.25 : 1, chapter: -1, f: 0,
  cam: { ...KEYS[0] }, ptr: { x: 0, y: 0, sx: 0, sy: 0 },
  freeCam: { d: 30, incl: 8, az: -90 },
  clock: { you: 0, far: 0 }, time: 0, diskTime: 0,
  fps: 60, rays: 0,
};

// ---------- arranque ----------
const canvas = $('#sky');
let R;
try {
  R = new Renderer(canvas);
} catch (e) {
  $('#loader-text').textContent = 'Tu navegador no soporta WebGL2. Prueba con Chrome, Edge, Firefox o Safari recientes.';
  throw e;
}
const mobile = matchMedia('(max-width: 820px)').matches || /Mobi|Android/i.test(navigator.userAgent);
let steps = Number(params.get('steps')) || (mobile ? 220 : 300);
R.scale = Number(params.get('scale')) || (mobile ? 0.45 : 0.6);
const fixedScale = params.has('scale');
const maxScale = Math.min(1, 1.35 / Math.min(window.devicePixelRatio || 1, 2));

const drone = new Drone();

R.ready().then(() => {
  document.body.classList.remove('loading');
  requestAnimationFrame(frame);
  window.horizonte = { S, R, ready: true };
}).catch((e) => {
  $('#loader-text').textContent = 'No se pudo compilar el shader: ' + e.message;
  console.error(e);
});

// ---------- scroll → capítulo continuo ----------
const sections = $$('.chapter');
function chapterPos() {
  const mid = window.scrollY + innerHeight / 2;
  const centers = sections.map((s) => s.offsetTop + s.offsetHeight / 2);
  centers[0] = innerHeight / 2; // el primer capítulo empieza arriba del todo
  if (mid <= centers[0]) return 0;
  for (let i = 0; i < centers.length - 1; i++) {
    if (mid < centers[i + 1]) return i + (mid - centers[i]) / (centers[i + 1] - centers[i]);
  }
  return centers.length - 1;
}

const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle('seen', e.isIntersecting)), { threshold: 0.18 });
sections.forEach((s) => io.observe(s));

// ---------- controles ----------
function setToggle(name, on) {
  if (name === 'lensing') S.lensT = on ? 1 : 0;
  else S.dopT = on ? 1 : 0;
  document.body.classList.toggle('no-' + name, !on);
  $$(`[data-toggle="${name}"]`).forEach((b) => b.setAttribute('aria-pressed', String(on)));
}
$$('[data-toggle]').forEach((b) => b.addEventListener('click', () => {
  const n = b.dataset.toggle;
  setToggle(n, (n === 'lensing' ? S.lensT : S.dopT) < 0.5);
}));

function setMass(m) {
  S.mass = m;
  $$('[data-mass]').forEach((b) => b.classList.toggle('on', Number(b.dataset.mass) === m));
}
$$('[data-mass]').forEach((b) => b.addEventListener('click', () => setMass(Number(b.dataset.mass))));

$('#btn-sound').addEventListener('click', (e) => {
  const on = !drone.on;
  on ? drone.start() : drone.stop();
  e.currentTarget.setAttribute('aria-pressed', String(on));
});

$$('.rail a, .mark').forEach((a) => a.addEventListener('click', (e) => {
  const t = $(a.getAttribute('href'));
  if (!t) return;
  e.preventDefault();
  if (S.free) exitFree();
  const y = t.id === 'intro' ? 0 : t.offsetTop + t.offsetHeight / 2 - innerHeight / 2;
  window.scrollTo({ top: y, behavior: 'smooth' });
}));
$('#btn-again').addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

// modo libre
const iDist = $('#i-dist'), iIncl = $('#i-incl'), iSpin = $('#i-spin');
const distFromSlider = (v) => Math.exp(lerp(Math.log(1.6), Math.log(80), v / 1000));
const sliderFromDist = (d) => (1000 * (Math.log(d) - Math.log(1.6))) / (Math.log(80) - Math.log(1.6));
function syncFreeUI() {
  iDist.value = sliderFromDist(S.freeCam.d);
  iIncl.value = S.freeCam.incl;
  $('#o-dist').textContent = `${fmt(S.freeCam.d, 1)} rₛ`;
  $('#o-incl').textContent = `${fmt(S.freeCam.incl, 0)}°`;
  $('#o-spin').textContent = `×${fmt(S.spin, 1)}`;
}
function enterFree() {
  const c = S.cam;
  S.freeCam = { d: clamp(c.d < 1.7 ? 18 : c.d, 1.6, 80), incl: clamp(c.incl, -80, 80), az: c.az };
  S.free = true;
  setToggle('lensing', true); setToggle('doppler', true);
  document.body.classList.add('free-mode');
  $('#free').hidden = false;
  syncFreeUI();
}
function exitFree() {
  S.free = false;
  S.spin = reduced ? 0.25 : 1;
  iSpin.value = S.spin * 100;
  document.body.classList.remove('free-mode');
  $('#free').hidden = true;
}
$('#btn-explore').addEventListener('click', () => (S.free ? exitFree() : enterFree()));
$('#btn-explore2').addEventListener('click', enterFree);
$('#btn-back').addEventListener('click', exitFree);
iDist.addEventListener('input', () => { S.freeCam.d = distFromSlider(+iDist.value); syncFreeUI(); });
iIncl.addEventListener('input', () => { S.freeCam.incl = +iIncl.value; syncFreeUI(); });
iSpin.addEventListener('input', () => { S.spin = +iSpin.value / 100; syncFreeUI(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.free) exitFree(); });

// puntero: paralaje en la historia, órbita en modo libre
const pointers = new Map();
let pinch0 = 0, pinchD0 = 0;
canvas.addEventListener('pointerdown', (e) => {
  if (!S.free) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinch0 = Math.hypot(a.x - b.x, a.y - b.y); pinchD0 = S.freeCam.d;
  }
});
canvas.addEventListener('pointermove', (e) => {
  if (!S.free || !pointers.has(e.pointerId)) return;
  const p = pointers.get(e.pointerId);
  if (pointers.size === 1) {
    S.freeCam.az -= (e.clientX - p.x) * 0.25;
    S.freeCam.incl = clamp(S.freeCam.incl + (e.clientY - p.y) * 0.2, -80, 80);
  }
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch0 > 0) S.freeCam.d = clamp(pinchD0 * (pinch0 / d), 1.6, 80);
  }
  syncFreeUI();
});
const up = (e) => { pointers.delete(e.pointerId); pinch0 = 0; };
canvas.addEventListener('pointerup', up);
canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', (e) => {
  if (!S.free) return;
  e.preventDefault();
  S.freeCam.d = clamp(S.freeCam.d * Math.exp(e.deltaY * 0.0012), 1.6, 80);
  syncFreeUI();
}, { passive: false });
addEventListener('pointermove', (e) => {
  S.ptr.x = (e.clientX / innerWidth) * 2 - 1;
  S.ptr.y = (e.clientY / innerHeight) * 2 - 1;
});

// ---------- cámara ----------
function camMatrix(c) {
  const inc = (c.incl * Math.PI) / 180, az = (c.az * Math.PI) / 180;
  const pos = [c.d * Math.cos(inc) * Math.cos(az), c.d * Math.sin(inc), c.d * Math.cos(inc) * Math.sin(az)];
  const L = Math.hypot(...pos);
  const f = pos.map((x) => -x / L);
  let r = [f[1] * 0 - f[2] * 1, f[2] * 0 - f[0] * 0, f[0] * 1 - f[1] * 0]; // f × (0,1,0)
  const rl = Math.hypot(...r); r = r.map((x) => x / rl);
  let u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  // giro de la mirada (para no tener siempre la sombra en el centro)
  const lk = ((c.look || 0) * Math.PI) / 180, lc = Math.cos(lk), ls = Math.sin(lk);
  const f1 = f.map((x, i) => x * lc + r[i] * ls), r1 = r.map((x, i) => x * lc - f[i] * ls);
  const ro = (c.roll * Math.PI) / 180, cs = Math.cos(ro), sn = Math.sin(ro);
  const r2 = r1.map((x, i) => x * cs + u[i] * sn), u2 = u.map((x, i) => u[i] * cs - r1[i] * sn);
  return { pos, rot: new Float32Array([...r2, ...u2, ...f1]) };
}

// ---------- telemetría ----------
const H = { r: $('#h-r'), km: $('#h-km'), dil: $('#h-dil'), esc: $('#h-esc'), tid: $('#h-tid') };
function tidalG(rRs) {
  const GM = GM_SUN * S.mass, rsM = RS_KM_PER_MSUN * 1000 * S.mass;
  return (2 * GM * 1.8) / Math.pow(rRs * rsM, 3) / 9.81;
}
let hudT = 0;
function updateHUD(r) {
  const rs = RS_KM_PER_MSUN * S.mass;
  const dil = 1 / Math.sqrt(Math.max(1 - 1 / r, 1e-6));
  const tg = tidalG(r);
  H.r.textContent = `${fmt(r, 2)} rₛ`;
  H.km.textContent = distance(r * rs);
  H.dil.textContent = `= ${dil > 1e3 ? sci(dil) : fmt(dil, dil < 10 ? 3 : 1)} s lejos`;
  const esc = Math.sqrt(Math.min(1, 1 / r));
  H.esc.textContent = `${fmt(esc, 3)} c · ${fmt(esc * C_KMS, 0)} km/s`;
  H.tid.textContent = `${sci(tg)} g`;
  $('#tid-live').textContent = `${sci(tg)} g`;
  $('#tid-verdict').textContent =
    tg < 0.05 ? '— no lo notarías' : tg < 3 ? '— lo notarías, pero sobrevives' : tg < 40 ? '— insoportable' : '— te estiraría como un fideo';
  $('#rays').textContent = `${fmt(S.rays / 1e6, 1)} millones de`;
}

// ---------- bucle ----------
let last = performance.now(), qT = 0, qAcc = 0, qN = 0;
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.1);
  last = now;
  S.time += dt;
  S.diskTime += dt * S.spin;

  const f = (S.f = chapterPos());
  const ch = clamp(Math.round(f), 0, 7);
  if (ch !== S.chapter) {
    S.chapter = ch;
    $$('.rail li').forEach((li) => li.classList.toggle('on', Number(li.dataset.i) === ch));
    if (!S.free) { setToggle('lensing', true); setToggle('doppler', true); }
  }
  document.body.classList.toggle('at-end', f > 6.7 && !S.free);
  document.body.classList.toggle('at-intro', f < 0.45 && !S.free);

  // objetivo de cámara
  const aspect = innerWidth / innerHeight;
  const portrait = aspect < 1;
  S.ptr.sx = lerp(S.ptr.sx, S.ptr.x, 1 - Math.exp(-dt * 2));
  S.ptr.sy = lerp(S.ptr.sy, S.ptr.y, 1 - Math.exp(-dt * 2));
  let tgt;
  if (S.free) tgt = { ...S.freeCam, fov: S.freeCam.d < 4 ? 80 : 55, sx: 0, roll: 0, look: 0 };
  else {
    tgt = keyAt(f);
    tgt.az += S.ptr.sx * 6 + Math.sin(S.time * 0.05) * 3;
    tgt.incl += S.ptr.sy * 2.5;
    if (aspect < 1.25) { tgt.sx = 0; tgt.look *= 0.5; }
  }
  const k = params.has('snap') ? 1 : 1 - Math.exp(-dt * (S.free ? 8 : 3.2));
  const c = S.cam;
  c.d = Math.exp(lerp(Math.log(c.d), Math.log(tgt.d), k));
  for (const key of ['incl', 'az', 'fov', 'sx', 'roll', 'look']) c[key] = lerp(c[key], tgt[key], k);
  c.incl = clamp(c.incl, -82, 82);

  const snap = params.has('snap');
  S.lensing = snap ? S.lensT : lerp(S.lensing, S.lensT, 1 - Math.exp(-dt * 2.5));
  S.doppler = snap ? S.dopT : lerp(S.doppler, S.dopT, 1 - Math.exp(-dt * 3));

  const r = Math.max(c.d, 1.0005);
  const fade = S.free ? 1 : 1 - smooth(clamp((f - 6.45) / 0.45, 0, 1));

  // relojes del capítulo 4
  if (Math.abs(f - 4) < 0.7) {
    S.clock.far += dt; S.clock.you += dt * Math.sqrt(1 - 1 / r);
    $('#clk-you').textContent = `${fmt(S.clock.you, 1)} s`;
    $('#clk-far').textContent = `${fmt(S.clock.far, 1)} s`;
  } else if (Math.abs(f - 4) > 1.2) { S.clock.you = S.clock.far = 0; }

  const { pos, rot } = camMatrix(c);
  let tanFov = Math.tan((c.fov * Math.PI) / 360);
  if (aspect < 1.3) tanFov *= Math.min(2.4, 1.3 / aspect);
  const shift = [c.sx, portrait && !S.free ? -0.12 : 0];

  if (fade > 0.002) {
    R.draw({
      time: S.time, diskTime: S.diskTime, camPos: pos, camRot: rot, tanFov, shift,
      lensing: S.lensing, doppler: S.doppler, camR: r, diskGain: 1, steps,
      bloom: 0.9, exposure: 1.0 + 0.25 * smooth(clamp((f - 5) / 1.4, 0, 1)), fade, aberr: 0.012 + 0.05 * smooth(clamp((f - 5.2) / 1.2, 0, 1)),
    });
  } else {
    const gl = R.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.clearColor(0.02, 0.02, 0.02, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  }

  drone.update(r, fade);
  hudT += dt;
  if (hudT > 0.1) { hudT = 0; updateHUD(r); }

  // calidad adaptativa
  S.fps = lerp(S.fps, 1 / Math.max(dt, 1e-3), 0.05);
  S.rays = R.w * R.h * S.fps;
  qAcc += dt; qN++; qT += dt;
  if (qT > 0.6 && !fixedScale && fade > 0.002) {
    const avg = qAcc / qN;
    if (avg > 0.024) R.scale = Math.max(0.28, R.scale * 0.88);
    else if (avg < 0.0185) R.scale = Math.min(maxScale, R.scale * 1.04);
    qT = qAcc = qN = 0;
  }
  requestAnimationFrame(frame);
}
