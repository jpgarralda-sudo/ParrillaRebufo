import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createRace, HERO } from './race.js';

const gsap = window.gsap;
const ScrollTrigger = window.ScrollTrigger;
gsap.registerPlugin(ScrollTrigger);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const N_MODES = 5;            // 0 front, 1 sector, 2 top-down, 3 drone, 4 map
const SEG = 0.2;              // each camera mode owns 20% of the scroll (scroll = camera, not race time)
const MAP_SPREAD = 2.4;       // schematic stretch of the gaps on the final map
const REF_ASPECT = 16 / 9;
const CAM_NAMES = ['CAM 01 / FRONTAL', 'CAM 02 / SECTOR', 'CAM 03 / CENITAL', 'CAM 04 / DRON', 'CAM 05 / MAPA'];

const GREEN = 0x39ff6a, AMBER = 0xffb000;
const LINE_COLORS = {
  Track: 0x39ff6a, Kerbs: 0x2fd65a, Gantry: 0x9dffb4, Buildings: 0x2fd65a, StartLine: 0xffffff,
  Paved: 0x1c8f40, Runoff: 0x15702f, Trees: 0x1d9041, Ground: 0x0d4a21,
};

const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const clamp01 = (x) => Math.min(1, Math.max(0, x));

// ---------------------------------------------------------------------------
// Renderer / scene: black screen, vector lines
// ---------------------------------------------------------------------------
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: params.has('shot') });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setClearColor(0x010603, 1);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x010603, 30, 400);

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1500);

const fillMat = new THREE.MeshBasicMaterial({ color: 0x010603, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
const lineMats = {};
const lineMat = (hex) => (lineMats[hex] = lineMats[hex] || new THREE.LineBasicMaterial({ color: hex, transparent: true }));

// Turns every mesh into "black fill + outline of its polygons" (hidden-line vector look)
function vectorize(root, colorFor, angle = 28, matOverride = null) {
  const meshes = [];
  root.traverse((o) => { if (o.isMesh) meshes.push(o); });
  for (const m of meshes) {
    const edges = new THREE.EdgesGeometry(m.geometry, angle);
    m.material = fillMat;
    const lines = new THREE.LineSegments(edges, matOverride || lineMat(colorFor(m)));
    m.add(lines);
  }
}

function nodeName(o) {
  for (let n = o; n; n = n.parent) { const m = /^Monza_([A-Za-z]+)/.exec(n.name || ''); if (m) return m[1]; }
  return '';
}

// A faint ground grid gives the eye something to read speed from
function buildGrid(minX, maxX, minZ, maxZ, step) {
  const v = [];
  for (let x = Math.floor(minX / step) * step; x <= maxX; x += step) v.push(x, -0.03, minZ, x, -0.03, maxZ);
  for (let z = Math.floor(minZ / step) * step; z <= maxZ; z += step) v.push(minX, -0.03, z, maxX, -0.03, z);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x0d4a21 }));
  scene.add(l);
}

// ---------------------------------------------------------------------------
// Assets: the circuit model + the car models. The race itself is simulated in race.js
// ---------------------------------------------------------------------------
const fill = document.getElementById('loader-fill');
const prog = { circuit: 0, cars: 0 };
const setLoader = () => { fill.style.width = ((prog.circuit * 0.85 + prog.cars * 0.15) * 100).toFixed(0) + '%'; };
const gltf = new GLTFLoader();
const loadGLB = (url, key) => gltf.loadAsync(url, (e) => { if (e.lengthComputable) { prog[key] = e.loaded / e.total; setLoader(); } });

let track, race, bbox;
const carObjs = [], carMats = [];
let focus = HERO;            // the car every camera follows (changeable on the map)
let raceT = 0;               // race clock, runs by itself (the scroll only moves the camera)
const fp = { pos: new THREE.Vector3(), h: 0, init: false, glide: 0 };
const carPos = Array.from({ length: 10 }, () => new THREE.Vector3());
const carHead = new Array(10).fill(0);
let cur = null;


// Car number painted on the roof of the existing vector car (flat decal, readable from above)
const roofMats = [];
const roofDecal = { y: null, x: 0 };
function numberTexture(n) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  let fs = 112;
  g.font = `bold ${fs}px ui-monospace, "Courier New", monospace`;
  while (g.measureText(String(n)).width > 116 && fs > 30) { fs -= 6; g.font = `bold ${fs}px ui-monospace, "Courier New", monospace`; }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#000000'; g.fillRect(0, 0, 128, 128);          // opaque backing hides the roof wireframe under the number
  g.fillStyle = '#ffffff';
  g.fillText(String(n), 64, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function addRoofNumber(node, n) {
  node.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(node);
  const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
  if (roofDecal.y === null) {
    // find the cabin roof height with a ray from above (ignoring the outline lines)
    const ray = new THREE.Raycaster(new THREE.Vector3(cx, box.max.y + 1, cz), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObject(node, true).find((h) => h.object.isMesh);
    roofDecal.y = hit ? hit.point.y : box.max.y * 0.8;
    roofDecal.x = cx;
  }
  const mat = new THREE.MeshBasicMaterial({ map: numberTexture(n), color: n - 1 === focus ? AMBER : GREEN, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  roofMats.push(mat);
  const decal = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34), mat);
  decal.name = 'roofDecal';
  // plane normal -> up, text "up" -> car forward (+x), so the number reads with the car pointing to the top of the screen
  const m4 = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0));
  decal.quaternion.setFromRotationMatrix(m4);
  decal.position.set(roofDecal.x, roofDecal.y + 0.012, cz);
  node.add(decal);
}

// A new vector car for the dashboard: a copy of the existing car (same geometry), with its own colour and roof number
function makeVectorCar(label) {
  const root = carObjs[0].clone(true);
  const lineM = new THREE.LineBasicMaterial({ color: GREEN, transparent: true });
  const decalMat = new THREE.MeshBasicMaterial({ map: numberTexture(label), color: GREEN, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  root.traverse((o) => { if (o.isLineSegments) o.material = lineM; if (o.name === 'roofDecal') o.material = decalMat; });
  root.position.set(0, 0, 0); root.rotation.set(0, 0, 0); root.scale.setScalar(1);
  return { root, lineM, decalMat, setColor(h) { lineM.color.set(h); decalMat.color.set(h); } };
}

async function loadAll() {
  const [circuit, cars, tj] = await Promise.all([
    loadGLB('assets/circuit.glb', 'circuit'),
    loadGLB('assets/cars.glb', 'cars'),
    fetch('assets/track.json').then((r) => r.json()),
  ]);
  track = tj;
  race = createRace(track.pts);

  circuit.scene.traverse((o) => { o.matrixAutoUpdate = false; o.updateMatrix(); });
  vectorize(circuit.scene, (m) => LINE_COLORS[nodeName(m)] ?? GREEN);
  scene.add(circuit.scene);

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of track.pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  bbox = { minX, maxX, minZ, maxZ };
  buildGrid(minX - 90, maxX + 90, minZ - 90, maxZ + 90, 10);

  for (let i = 1; i <= 10; i++) {
    const name = 'CarX_' + String(i).padStart(2, '0');
    let node = null;
    cars.scene.traverse((o) => { if (o.name === name && !node) node = o; });
    node = node || new THREE.Group();
    node.removeFromParent();
    node.position.set(0, 0, 0); node.rotation.set(0, 0, 0);
    const cm = new THREE.LineBasicMaterial({ color: i - 1 === focus ? AMBER : GREEN, transparent: true });
    carMats.push(cm);
    vectorize(node, () => GREEN, 20, cm);
    scene.add(node); carObjs.push(node);
    addRoofNumber(node, i);
  }
}

function updateRace(t) {
  cur = race.state(t);
  for (let c = 0; c < 10; c++) {
    const s = cur.cars[c];
    carPos[c].set(s.x, 0.01, s.z);
    carHead[c] = s.h;
    carObjs[c].position.copy(carPos[c]);
    carObjs[c].rotation.set(0, s.h, 0);
  }
}

// ---------------------------------------------------------------------------
// One single camera. Each mode is a pure function of race time, so the camera
// can fly continuously from one mode to the next (and back) as you scroll.
// ---------------------------------------------------------------------------
const vfov = (lens, aspect) => THREE.MathUtils.radToDeg(2 * Math.atan(18 / lens / Math.max(aspect, REF_ASPECT)));
const tmpCam = new THREE.PerspectiveCamera();
const poses = Array.from({ length: N_MODES }, () => ({ pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 40 }));
const T = { a: new THREE.Vector3(), up: new THREE.Vector3(), tgt: new THREE.Vector3() };
const UP_Y = new THREE.Vector3(0, 1, 0), UP_NZ = new THREE.Vector3(0, 0, -1);
let station = null;
let aspect = 16 / 9;

const stations = [];
let stationIdx = -1, lastCut = -99;

function buildStations() {
  const pts = track.pts, n = pts.length;
  for (let i = 0; i < n; i += 30) {
    const p = pts[i], a = pts[(i - 25 + n) % n], b = pts[(i + 25) % n];
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
    let dx = p[0] - mx, dz = p[1] - mz, len = Math.hypot(dx, dz);
    if (len < 0.4) { const tx = b[0] - a[0], tz = b[1] - a[1], tl = Math.hypot(tx, tz) || 1; dx = -tz / tl; dz = tx / tl; len = 1; }
    stations.push(new THREE.Vector3(p[0] + (dx / len) * 12, 1.8, p[1] + (dz / len) * 12));
  }
}

// The trackside camera is fixed; the "director" only cuts to a closer one while that view is held or off screen,
// so the camera flights between modes never jump.
function updateStation(t, w1) {
  const hp = fp.pos;
  let nearest = 0, nd = Infinity;
  stations.forEach((st, i) => { const d = Math.hypot(st.x - hp.x, st.z - hp.z); if (d < nd) { nd = d; nearest = i; } });
  const curD = stationIdx >= 0 ? Math.hypot(stations[stationIdx].x - hp.x, stations[stationIdx].z - hp.z) : Infinity;
  const canCut = w1 < 0.02 || w1 > 0.98;
  if (stationIdx < 0 || (w1 < 0.02 && nearest !== stationIdx) || (canCut && nearest !== stationIdx && curD > nd + 8 && t - lastCut > 3)) {
    stationIdx = nearest; lastCut = t;
  }
  station = stations[stationIdx];
}

function setPose(i, pos, target, up, fov) {
  const P = poses[i];
  P.pos.copy(pos); P.fov = fov;
  tmpCam.position.copy(pos); tmpCam.up.copy(up); tmpCam.lookAt(target); tmpCam.updateMatrixWorld();
  P.quat.copy(tmpCam.quaternion);
}

// Cameras follow a smoothed copy of the focused car, so changing car makes them glide to the new one
function updateFocus(dt, snap) {
  const target = carPos[focus], th = carHead[focus];
  if (!fp.init || snap) { fp.pos.copy(target); fp.h = th; fp.init = true; return; }
  fp.glide = Math.max(0, fp.glide - dt);
  const k = 10 - 7.5 * smooth(fp.glide / 1.8);          // slower while gliding to a new car
  const a = 1 - Math.exp(-k * dt);
  fp.pos.lerp(target, a);
  let dh = th - fp.h; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
  fp.h += dh * a;
}

function computePoses(t) {
  const hp = fp.pos, h = fp.h;
  const fx = Math.cos(h), fz = -Math.sin(h);
  const UP = UP_Y;

  // 0 FRONT: ahead of the hero car, looking back at it
  setPose(0, T.a.set(hp.x + fx * 3.4 - fz * 0.35, 0.85, hp.z + fz * 3.4 + fx * 0.35), T.tgt.set(hp.x, 0.22, hp.z), UP, vfov(22, aspect));

  // 1 SECTOR: fixed trackside station, panning to follow the hero
  setPose(1, station, T.tgt.set(hp.x, 0.4, hp.z), UP, vfov(35, aspect));

  // 2 TOP-DOWN: straight above the hero, a little ahead
  setPose(2, T.a.set(hp.x + fx * 3, 18, hp.z + fz * 3), T.tgt.set(hp.x + fx * 3, 0, hp.z + fz * 3), UP_NZ, vfov(28, aspect));

  // 3 DRONE: behind the hero, slowly orbiting
  const ang = Math.atan2(-fz, -fx) + Math.sin(t * 0.35) * 0.95;
  setPose(3, T.a.set(hp.x + Math.cos(ang) * 7.5, 5.6, hp.z + Math.sin(ang) * 7.5), T.tgt.set(hp.x, 0.2, hp.z), UP, vfov(24, aspect));

  // 4 MAP: high above the circuit, fitted to the screen
  const cx = (bbox.minX + bbox.maxX) / 2, cz = (bbox.minZ + bbox.maxZ) / 2;
  const fovV = 38, tanH = Math.tan(THREE.MathUtils.degToRad(fovV / 2));
  const halfH = (bbox.maxZ - bbox.minZ) / 2, halfW = (bbox.maxX - bbox.minX) / 2;
  const height = Math.max(halfH / tanH, halfW / (tanH * aspect)) * 1.45;
  const shift = halfH * 0.45; // circuit sits in the upper part, caption below
  setPose(4, T.a.set(cx, height, cz + shift), T.tgt.set(cx, 0, cz + shift), UP_NZ, fovV);
}

// weights[i]: how much of mode i is on screen (adjacent modes cross-fade through the camera flight)
const weights = new Array(N_MODES).fill(0);
function computeWeights(p) {
  weights.fill(0);
  const u = p / SEG;
  const i = Math.min(N_MODES - 1, Math.floor(u));
  if (i >= N_MODES - 1) { weights[N_MODES - 1] = 1; return { i: N_MODES - 1, b: 0 }; }
  const b = smooth((u - i - 0.5) / 0.5);
  weights[i] = 1 - b; weights[i + 1] = b;
  return { i, b };
}

function applyCamera(i, b) {
  const A = poses[i], B = poses[Math.min(N_MODES - 1, i + 1)];
  camera.position.lerpVectors(A.pos, B.pos, b);
  camera.quaternion.slerpQuaternions(A.quat, B.quat, b);
  camera.fov = A.fov + (B.fov - A.fov) * b;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------------------
// HUD: clock, tower, numbered circles (the cars turn into these on the map)
// ---------------------------------------------------------------------------
const clockEl = document.getElementById('clock');
const camLabel = document.getElementById('cam-label');
const towerEl = document.getElementById('tower');
const towerList = document.getElementById('tower-list');
const circlesEl = document.getElementById('circles');
const caps = [...document.querySelectorAll('.cap')];
const navBtns = [...document.querySelectorAll('#camnav button')];
const hintEl = document.getElementById('hint');
const mapHint = document.getElementById('map-hint');
const dashBtn = document.getElementById('dash-open');
const progressFill = document.getElementById('progress-fill');
const dots = [];
let lastOrderKey = '', lastLabel = '', lastActive = -1;
const V3 = new THREE.Vector3();

function buildHud() {
  for (let c = 0; c < 10; c++) {
    const d = document.createElement('div');
    d.className = 'dot' + (c === focus ? ' hero' : '');
    d.dataset.car = c; d.title = 'CAR ' + String(c + 1).padStart(2, '0');
    d.addEventListener('click', () => setFocus(c));
    circlesEl.appendChild(d);
    dots.push(d);
  }
  for (let i = 0; i < 10; i++) {
    const li = document.createElement('li');
    li.innerHTML = '<b></b><span></span>';
    li.addEventListener('click', () => setFocus(cur.order[i]));
    towerList.appendChild(li);
  }
}

function setFocus(c) {
  if (c === focus) return;
  focus = c; fp.glide = 1.8; lastOrderKey = '';
  carMats.forEach((m, i) => m.color.set(i === focus ? AMBER : GREEN));
  roofMats.forEach((m, i) => m.color.set(i === focus ? AMBER : GREEN));
  dots.forEach((d, i) => d.classList.toggle('hero', i === focus));
}

function updateHud(p, t, mapW) {
  // clock + position
  const mm = String(Math.floor(t / 60)).padStart(2, '0');
  const ss = (t % 60).toFixed(1).padStart(4, '0');
  clockEl.textContent = `CAR ${String(focus + 1).padStart(2, '0')}  P${cur.rank[focus]}  T+${mm}:${ss}`;

  // captions follow the camera weights
  caps.forEach((el, i) => {
    const w = clamp01((weights[i] - 0.55) / 0.4);
    el.style.opacity = w.toFixed(3);
    el.style.transform = `translateY(${((1 - w) * 18).toFixed(1)}px)`;
  });
  let active = 0;
  weights.forEach((w, i) => { if (w > weights[active]) active = i; });
  if (active !== lastActive) {
    lastActive = active;
    navBtns.forEach((b, i) => b.classList.toggle('on', i === active));
  }
  const label = CAM_NAMES[active] + '  [CAR ' + String(focus + 1).padStart(2, '0') + ']';
  if (label !== lastLabel) { lastLabel = label; camLabel.textContent = label; }

  // tower fades in after the cover
  towerEl.style.opacity = clamp01((p - 0.05) / 0.08).toFixed(2);
  hintEl.style.opacity = clamp01(1 - p / 0.04).toFixed(2);
  towerEl.style.pointerEvents = p > 0.06 ? 'auto' : 'none';
  circlesEl.style.pointerEvents = mapW > 0.7 ? 'auto' : 'none';
  mapHint.style.opacity = clamp01((mapW - 0.7) / 0.3).toFixed(2);
  dashBtn.style.opacity = clamp01((mapW - 0.7) / 0.3).toFixed(2);
  dashBtn.style.pointerEvents = mapW > 0.9 ? 'auto' : 'none';
  progressFill.style.height = (p * 100).toFixed(1) + '%';

  const key = cur.order.join(',');
  if (key !== lastOrderKey) {
    lastOrderKey = key;
    [...towerList.children].forEach((li, pos) => {
      const car = cur.order[pos];
      li.children[0].textContent = pos + 1;
      li.children[1].textContent = 'CAR ' + String(car + 1).padStart(2, '0');
      li.classList.toggle('hero', car === focus);
    });
  }

  // cars shrink to a point while numbered circles take over (map weight)
  const m = smooth(mapW);
  // spread the gaps forward from the last car so the numbered circles do not pile up
  const sLast = cur.cars[cur.order[9]].s;
  const k = 1 + (MAP_SPREAD - 1) * m;
  const W = window.innerWidth, H = window.innerHeight;
  for (let c = 0; c < 10; c++) {
    carObjs[c].scale.setScalar(Math.max(0.0001, 1 - m));
    const pl = race.place(sLast + (cur.cars[c].s - sLast) * k, 0);
    V3.set(pl.x, 0.4, pl.z).project(camera);
    const x = (V3.x * 0.5 + 0.5) * W, y = (-V3.y * 0.5 + 0.5) * H;
    const d = dots[c];
    d.style.opacity = clamp01((m - 0.15) / 0.5).toFixed(2);
    d.style.pointerEvents = 'inherit';
    d.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${(0.5 + 0.5 * m).toFixed(2)})`;
    d.textContent = cur.rank[c];
  }
}

// ---------------------------------------------------------------------------
// Frame
// ---------------------------------------------------------------------------
function render(p, dt = 1 / 60, snap = false) {
  const t = raceT;
  const { i, b } = computeWeights(p);
  updateRace(t);
  updateFocus(dt, snap);
  updateStation(t, weights[1]);
  computePoses(t);
  applyCamera(i, b);
  // fog opens up as the camera climbs to the map so the whole circuit stays visible
  const open = smooth(weights[2] * 0.4 + weights[4]);
  scene.fog.near = 30 + open * 600;
  scene.fog.far = 400 + open * 2500;
  // trees dissolve and the track brightens on the map
  lineMat(LINE_COLORS.Trees).opacity = 1 - smooth(weights[4] * 1.4);
  lineMat(LINE_COLORS.Runoff).opacity = 1 - 0.7 * smooth(weights[4]);
  renderer.render(scene, camera);
  updateHud(p, t, weights[4]);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  aspect = w / h;
}

// ---------------------------------------------------------------------------
// Scroll -> smoothed progress (GSAP), so the flight eases instead of stepping
// ---------------------------------------------------------------------------
const sp = { p: 0 };
let target = 0;

function setupScroll() {
  ScrollTrigger.create({
    trigger: '#scroller', start: 'top top', end: 'bottom bottom',
    onUpdate: (self) => { target = self.progress; gsap.to(sp, { p: target, duration: 1.0, ease: 'power3.out', overwrite: true }); },
  });
  navBtns.forEach((b) => b.addEventListener('click', () => {
    const i = Number(b.dataset.go);
    const p = i === 0 ? 0 : i * SEG + 0.035;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo({ top: p * max, behavior: 'smooth' });
  }));
}

let dash = null, dashLoading = false;
async function openDashboard() {
  if (dashLoading) return;
  if (!dash) {
    dashLoading = true;
    dashBtn.textContent = 'CARGANDO CARRERA REAL...';
    try {
      const { createDashboard } = await import('./dashboard.js');
      dash = await createDashboard({
        scene, renderer, race, track, bbox, makeVectorCar,
        onOpen: () => { carObjs.forEach((o) => { o.visible = false; }); lineMat(LINE_COLORS.Trees).opacity = 0.1; lineMat(LINE_COLORS.Runoff).opacity = 0.3; scene.fog.near = 1500; scene.fog.far = 5000; },
        onClose: () => { carObjs.forEach((o) => { o.visible = true; }); },
      });
    } catch (e) { console.error(e); dashBtn.textContent = 'ERROR AL CARGAR LOS DATOS'; dashLoading = false; return; }
    dashLoading = false;
    dashBtn.textContent = 'CARRERA REAL · MONZA 2023';
  }
  dash.open();
}
dashBtn.addEventListener('click', openDashboard);

(async () => {
  try {
    resize();
    await loadAll();
    resize();
    buildHud();
    buildStations();
    window.addEventListener('resize', resize);
    document.getElementById('loader').remove();

    if (params.has('p')) {
      // test / screenshot mode: fixed progress, no scroll
      sp.p = parseFloat(params.get('p'));
      raceT = parseFloat(params.get('t') || '20');
      if (params.has('focus')) setFocus(Number(params.get('focus')));
      render(sp.p, 1 / 60, true);
    } else {
      setupScroll();
      const max = document.documentElement.scrollHeight - window.innerHeight;
      target = sp.p = max > 0 ? window.scrollY / max : 0;
      gsap.ticker.add((time, deltaMs) => { const dt = Math.min(0.05, deltaMs / 1000); raceT += dt; if (dash && dash.isOpen) dash.frame(dt); else render(sp.p, dt); });
    }
    window.__app = { sp, render, race, setFocus, carObjs, roofDecal, openDashboard, get dash() { return dash; }, get raceT() { return raceT; }, set raceT(v) { raceT = v; } };
    document.documentElement.dataset.ready = '1';
  } catch (e) {
    console.error(e);
    document.getElementById('loader-text').textContent = 'ERROR AL CARGAR (abre la web desde un servidor local)';
  }
})();
