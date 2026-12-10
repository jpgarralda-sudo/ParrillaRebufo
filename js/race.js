// Procedural race on the circuit centreline (no pre-baked animation).
// Pure JS, no dependencies, so it can also be tested with node.

const smoothstep = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

export const COLORS = ['#f36161', '#59b3f9', '#fdda3f', '#6ce1a0', '#f9b359', '#cb89ed', '#3fe7ed', '#f9a0d3', '#ededed', '#c4d36c'];
export const HERO = 0; // car index of the car every camera follows (red)

export function createRace(pts, { lapTime = 46, gap = 0.7, swapTime = 2.5 } = {}) {
  // --- 1. closed polyline -> uniform arc-length samples ---------------------
  const n = pts.length;
  const cum = [0];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const L = cum[n];
  const N = Math.round(L / 0.2);
  const ds = L / N;
  let X = new Float64Array(N), Z = new Float64Array(N);
  for (let k = 0, j = 0; k < N; k++) {
    const s = k * ds;
    while (cum[j + 1] < s) j++;
    const a = (s - cum[j]) / (cum[j + 1] - cum[j]);
    const p = pts[j], q = pts[(j + 1) % n];
    X[k] = p[0] + (q[0] - p[0]) * a;
    Z[k] = p[1] + (q[1] - p[1]) * a;
  }
  const boxSmooth = (arr, w) => {
    const out = new Float64Array(N);
    for (let i = 0; i < N; i++) { let s = 0; for (let d = -w; d <= w; d++) s += arr[(i + d + N) % N]; out[i] = s / (2 * w + 1); }
    return out;
  };
  X = boxSmooth(boxSmooth(X, 3), 3); Z = boxSmooth(boxSmooth(Z, 3), 3);

  // --- 2. tangent, heading, curvature ---------------------------------------
  const TX = new Float64Array(N), TZ = new Float64Array(N), H = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i - 1 + N) % N, b = (i + 1) % N;
    const dx = X[b] - X[a], dz = Z[b] - Z[a], l = Math.hypot(dx, dz);
    TX[i] = dx / l; TZ[i] = dz / l;
    H[i] = Math.atan2(-TZ[i], TX[i]); // car forward = (cos h, 0, -sin h)
  }
  const curv = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (i - 2 + N) % N, b = (i + 2) % N;
    let d = H[b] - H[a]; d = Math.atan2(Math.sin(d), Math.cos(d));
    curv[i] = d / (4 * ds);
  }
  const K = boxSmooth(curv, 8);

  // --- 3. speed profile (slow in corners, braking and acceleration limits) ---
  const v2 = new Float64Array(N);
  for (let i = 0; i < N; i++) { const v = 9 / (1 + 2.5 * 4 * Math.abs(K[i])); v2[i] = v * v; }
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < 2 * N; i++) { const a = i % N, b = (i + 1) % N; v2[b] = Math.min(v2[b], v2[a] + 2 * 8 * ds); }
    for (let i = 2 * N - 1; i >= 0; i--) { const a = i % N, b = (i + 1) % N; v2[a] = Math.min(v2[a], v2[b] + 2 * 14 * ds); }
  }
  const vraw = Array.from(v2, Math.sqrt);
  const tc = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) tc[i + 1] = tc[i] + ds / (0.5 * (vraw[i] + vraw[(i + 1) % N]));
  const kscale = lapTime / tc[N];
  for (let i = 0; i <= N; i++) tc[i] *= kscale;
  const speed = vraw.map((v) => v / kscale);
  const vmax = Math.max(...speed);

  // reference distance travelled after time t (periodic: one lap every lapTime seconds)
  function sRef(t) {
    const laps = Math.floor(t / lapTime);
    const u = t - laps * lapTime;
    let lo = 0, hi = N;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (tc[mid] <= u) lo = mid; else hi = mid; }
    const a = (u - tc[lo]) / (tc[lo + 1] - tc[lo]);
    return (lo + a) * ds + laps * L;
  }
  const speedAt = (s) => speed[Math.floor((((s % L) + L) % L) / ds) % N];

  // --- 4. grid and overtakes ---------------------------------------------------
  // Start grid: the hero starts 6th. Afterwards a scripted sequence of overtakes (one every ~6 s, forever)
  // swaps two neighbouring cars each time. Every car keeps its own lane; the attacker only dodges sideways
  // (away from the victim) while passing, and its time offset moves forward by one gap while the victim's
  // moves back by one gap. Offsets only ever change by +-gap smoothly, so no car's progress ever reverses.
  const HERO_SLOT = 5;
  const others = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const carAtSlot = [];
  for (let s = 0, o = 0; s < 10; s++) carAtSlot.push(s === HERO_SLOT ? HERO : others[o++]);
  const slotOf = []; carAtSlot.forEach((c, s) => { slotOf[c] = s; });
  const tau = slotOf.map((s) => -gap * s);                       // time offset behind the front row
  const baseLane = slotOf.map((s) => (s % 2 === 0 ? 0.3 : -0.3)); // alternate sides on the grid
  const DODGE = 0.8;                                              // sideways dodge of the attacker (m)

  const SPACING = 6, WINDOW = 1.7, FIRST = 4.5, HORIZON = 3600;
  const events = [];
  const offs = [tau.slice()];                  // offs[k][car]: time offset once k overtakes have finished
  let order = carAtSlot.slice();                // order[0] = front-most car
  let recent = [];
  let seed = 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let k = 0; FIRST + k * SPACING < HORIZON; k++) {
    const target = FIRST + k * SPACING;
    const free = (i) => !recent.includes(order[i]) && !recent.includes(order[i - 1]) && !(target < 90 && order[i - 1] === HERO); // the hero is not overtaken early on
    let r = -1;
    const hi = order.indexOf(HERO);
    if (k % 3 === 0 && hi > 0 && free(hi)) r = hi;               // keep the hero (default camera) in the action
    if (r < 0) {
      const cand = []; for (let i = 1; i < 10; i++) if (free(i)) cand.push(i);
      r = cand.length ? cand[Math.floor(rnd() * cand.length)] : 1 + Math.floor(rnd() * 9);
    }
    const att = order[r], vic = order[r - 1];
    const off = offs[k];
    let best = null;
    for (let tp = target - WINDOW; tp <= target + WINDOW + 1e-9; tp += 0.25) {  // do it on a fast stretch
      let worst = 1;
      for (let u = -swapTime / 2; u <= swapTime / 2; u += 0.25) worst = Math.min(worst, speedAt(sRef(tp + u + off[att])) / vmax);
      if (!best || worst > best.worst) best = { tp, worst };
    }
    const dir = baseLane[att] === baseLane[vic] ? 1 : Math.sign(baseLane[att] - baseLane[vic]);
    events.push({ tp: best.tp, worst: best.worst, att, vic, dir, t0: best.tp - swapTime / 2, t1: best.tp + swapTime / 2 });
    const next = off.slice(); next[att] += gap; next[vic] -= gap; offs.push(next);
    order[r - 1] = att; order[r] = vic;
    recent = [att, vic, ...recent].slice(0, 4);
  }
  const passes = events;

  // the overtake whose window contains t (windows never overlap) and how many are already finished
  function eventIndex(t) {
    let lo = 0, hi = events.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (events[mid].t1 <= t) lo = mid + 1; else hi = mid; }
    return lo;
  }
  function timeOffset(car, t) {
    const i = eventIndex(t);
    let d = offs[i][car];
    const e = events[i];
    if (e && e.t0 <= t) {
      const b = smoothstep((t - e.t0) / swapTime);
      if (car === e.att) d += gap * b; else if (car === e.vic) d -= gap * b;
    }
    return d;
  }
  function lane(car, t) {
    const e = events[eventIndex(t)];
    let v = baseLane[car];
    if (e && e.t0 <= t && car === e.att) { const u = (t - e.t0) / swapTime, sn = Math.sin(Math.PI * u); v += e.dir * DODGE * sn * sn; }
    return v;
  }

  // --- 5. sampling -------------------------------------------------------------
  function place(s, ln) {
    const f = (((s % L) + L) % L) / ds;
    const i0 = Math.floor(f) % N, i1 = (i0 + 1) % N, a = f - Math.floor(f);
    const x = X[i0] + (X[i1] - X[i0]) * a, z = Z[i0] + (Z[i1] - Z[i0]) * a;
    let dh = H[i1] - H[i0]; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    const h = H[i0] + dh * a;
    const tx = Math.cos(h), tz = -Math.sin(h);
    return { x: x + -tz * ln, z: z + tx * ln, h };
  }

  function state(t) {
    const cars = [];
    for (let c = 0; c < 10; c++) {
      const s = sRef(t + timeOffset(c, t));
      cars.push({ s, ...place(s, lane(c, t)) });
    }
    const order = cars.map((c, i) => [c.s, i]).sort((a, b) => b[0] - a[0]).map((e) => e[1]);
    const rank = new Array(10);
    order.forEach((car, pos) => { rank[car] = pos + 1; });
    return { cars, order, rank };
  }

  return { L, N, ds, lapTime, state, passes, vmax, speedAt, sRef, X, Z, H, place };
}
