// Real-race dashboard (WEC 2023, 6 Hours of Monza). All data comes from assets/monza2023.json
// (lap and sector times). Positions at the timing lines are measured; between lines they are estimated.
import * as THREE from 'three';

const CLASS_COLORS = { HYPERCAR: 0x39ff6a, LMP2: 0x3fe7ed, 'LMGTE Am': 0xff7ad9 };
const AMBER = 0xffb000;
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const fmt = (s, d = 3) => (s == null ? '--' : s.toFixed(d));
const fmtLap = (s) => { if (s == null) return '--'; const m = Math.floor(s / 60); return m + ':' + (s - m * 60).toFixed(3).padStart(6, '0'); };
const fmtClock = (t) => { const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60); return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; };
const median = (a) => { const b = [...a].sort((x, y) => x - y); const n = b.length; return n ? (n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2) : null; };

export async function createDashboard(ctx) {
  const { scene, renderer, race, track, bbox, onOpen, onClose } = ctx;
  const $ = (id) => document.getElementById(id);
  const data = await (await fetch('assets/monza2023.json')).json();

  // ---------------------------------------------------------------------------
  // 1. Data preparation
  // ---------------------------------------------------------------------------
  const scLaps = new Set();
  (data.race_control || []).forEach((r) => { for (let l = r.start_lap; l <= r.end_lap; l++) scLaps.add(l); });

  const cars = data.cars.map((c, idx) => {
    const n = c.laps.length;
    const T0 = new Float64Array(n), LT = new Float64Array(n), S1 = new Float64Array(n), S2 = new Float64Array(n), S3 = new Float64Array(n);
    const pit = new Array(n), drv = new Array(n);
    let cum = 0;
    c.laps.forEach((l, i) => { T0[i] = cum; LT[i] = l[1]; S1[i] = l[2]; S2[i] = l[3]; S3[i] = l[4]; pit[i] = l[5]; drv[i] = l[6]; cum += l[1]; });
    return { ...c, idx, n, T0, LT, S1, S2, S3, pit, drv, endT: cum, retired: c.status !== 'Classified' };
  });
  const maxT = Math.max(...cars.map((c) => c.endT));

  // Reference sector times per class: median of "green" laps (no pit, not under safety car, within 107% of the class best)
  const ref = {};
  const shares = [[], [], []];
  for (const cls of Object.keys(CLASS_COLORS)) {
    const rows = [];
    cars.filter((c) => c.cls === cls).forEach((c) => {
      for (let i = 0; i < c.n; i++) if (c.pit[i] == null && !(i > 0 && c.pit[i - 1] != null) && !scLaps.has(i + 1) && i > 0) rows.push([c.LT[i], c.S1[i], c.S2[i], c.S3[i]]);
    });
    const best = Math.min(...rows.map((r) => r[0]));
    const green = rows.filter((r) => r[0] <= best * 1.07);
    ref[cls] = { s1: median(green.map((r) => r[1])), s2: median(green.map((r) => r[2])), s3: median(green.map((r) => r[3])), n: green.length, best };
    green.forEach((r) => { shares[0].push(r[1] / r[0]); shares[1].push(r[2] / r[0]); shares[2].push(r[3] / r[0]); });
  }
  // Time share of each sector (median over green laps) -> where the sector lines sit on the digital circuit
  const F1 = median(shares[0]);
  const F2 = F1 + median(shares[1]);

  // Digital circuit: distance travelled as a function of the fraction of lap time, from our speed profile
  const LUT_N = 4096, lut = new Float64Array(LUT_N + 1);
  for (let i = 0; i <= LUT_N; i++) lut[i] = Math.min(1, (race.sRef((i / LUT_N) * race.lapTime * 0.99999) % race.L) / race.L);
  lut[LUT_N] = 1;
  const distAt = (m) => { const x = Math.min(1, Math.max(0, m)) * LUT_N; const i = Math.min(LUT_N - 1, Math.floor(x)); return lut[i] + (lut[i + 1] - lut[i]) * (x - i); };

  // Grid: lap 1 finish order decides where each car starts behind the line
  const lap1Order = [...cars].sort((a, b) => a.LT[0] - b.LT[0]).map((c) => c.idx);
  const gridOff = new Array(cars.length);
  lap1Order.forEach((ci, r) => { gridOff[ci] = 0.0035 * (r + 1); });

  // Position of one car at race time t: lap (float), sector, distance fraction, flags
  function stateOf(c, t) {
    if (t >= c.endT) return { done: true, lapF: c.n, d: 0, lap: c.n, k: 2, i: c.n - 1 };
    let lo = 0, hi = c.n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (c.T0[mid] <= t) lo = mid; else hi = mid - 1; }
    const i = lo, u = t - c.T0[i];
    let k, w, Fa, Fb;
    if (u < c.S1[i]) { k = 0; w = u / c.S1[i]; Fa = 0; Fb = F1; }
    else if (u < c.S1[i] + c.S2[i]) { k = 1; w = (u - c.S1[i]) / c.S2[i]; Fa = F1; Fb = F2; }
    else { k = 2; w = (u - c.S1[i] - c.S2[i]) / c.S3[i]; Fa = F2; Fb = 1; }
    let d = distAt(Fa + w * (Fb - Fa));
    if (i === 0) d = -gridOff[c.idx] + (1 + gridOff[c.idx]) * d;
    return { done: false, lapF: i + d, d, lap: i + 1, k, i, inPit: c.pit[i] != null };
  }

  // Overtake candidates: order swap between two consecutive timing lines (measured crossing times only)
  const lines = []; // lines[L] = [{c, t}] ; L = lapIndex*3 + sector
  cars.forEach((c) => {
    for (let i = 0; i < c.n; i++) {
      const t1 = c.T0[i] + c.S1[i], t2 = t1 + c.S2[i], t3 = c.T0[i] + c.LT[i];
      [t1, t2, t3].forEach((t, k) => { const L = i * 3 + k; (lines[L] = lines[L] || []).push({ c: c.idx, t }); });
    }
  });
  const overtakes = [];
  for (let L = 3; L < lines.length - 1; L++) { // from lap 2 on (the start is a shuffle, not an overtake)
    const A = lines[L], B = lines[L + 1];
    if (!A || !B) continue;
    A.sort((x, y) => x.t - y.t);
    const tb = new Map(B.map((e) => [e.c, e.t]));
    const lap = Math.floor(L / 3) + 1, lapNext = Math.floor((L + 1) / 3) + 1;
    if (scLaps.has(lap) || scLaps.has(lapNext)) continue;
    for (let a = 0; a < A.length; a++) {
      for (let b = a + 1; b < A.length && A[b].t - A[a].t < 12; b++) {
        const ca = cars[A[a].c], cb = cars[A[b].c];
        if (ca.cls !== cb.cls) continue;
        const ta = tb.get(ca.idx), tbb = tb.get(cb.idx);
        if (ta == null || tbb == null || tbb >= ta) continue;
        const flagged = [ca, cb].some((c) => { const i = Math.floor(L / 3), j = Math.floor((L + 1) / 3); return c.pit[i] != null || c.pit[j] != null || (i > 0 && c.pit[i - 1] != null); });
        if (flagged) continue;
        overtakes.push({ t: Math.max(ta, tbb), L: L + 1, lap: lapNext, k: (L + 1) % 3, att: cb.idx, vic: ca.idx, cls: ca.cls });
      }
    }
  }
  overtakes.sort((x, y) => x.t - y.t);

  // ---------------------------------------------------------------------------
  // 2. 3D map: the same vector cars, with the real car numbers on the roof
  // ---------------------------------------------------------------------------
  const cx = (bbox.minX + bbox.maxX) / 2, cz = (bbox.minZ + bbox.maxZ) / 2;
  const cam = new THREE.PerspectiveCamera(38, 1.4, 0.5, 2500);
  const view = { x: cx, z: cz, h: 200, hFit: 200, follow: false };
  // Cars are drawn as numbered circles on a 2D canvas over the map (projected from the top-down camera)
  const dots = document.createElement('canvas');
  dots.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  const dctx = dots.getContext('2d');
  const proj = new THREE.Vector3();
  const sp = cars.map(() => ({ x: 0, y: 0, vis: false, a: 1 }));

  // ---------------------------------------------------------------------------
  // 3. UI
  // ---------------------------------------------------------------------------
  const modal = $('dash'), mapEl = $('dash-map');
  mapEl.style.position = 'relative';
  mapEl.appendChild(dots);
  const st = { t: 0, playing: true, speed: 60, sel: -1, layers: { map: true, filters: true, metrics: true, overtakes: true }, fCls: '', fTeam: '', fDrv: '', open: false, lastHud: 0 };

  $('dash-title').textContent = `WEC 2023 · 6 HORAS DE MONZA · CARRERA`;
  $('dash-source').textContent = `Datos: ${data.meta.source}. Instantanea descargada el ${data.meta.retrieved}. Posicion exacta solo en las lineas de sector; entre lineas, estimada con el perfil de velocidad del circuito digital.`;
  const timeEl = $('dash-time'), lapEl = $('dash-lap'), scEl = $('dash-sc'), slider = $('dash-slider');
  slider.max = Math.ceil(maxT);

  const clsSel = $('f-class'), teamSel = $('f-team'), drvSel = $('f-driver');
  const opt = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t || v; return o; };
  clsSel.append(opt('', 'Todas las clases'), ...Object.keys(CLASS_COLORS).map((c) => opt(c)));
  teamSel.append(opt('', 'Todas las escuderias'), ...[...new Set(cars.map((c) => c.team))].sort().map((t) => opt(t)));
  drvSel.append(opt('', 'Todos los pilotos'), ...[...new Set(cars.flatMap((c) => c.drivers))].sort().map((d) => opt(d)));

  const matches = (c) => !st.layers.filters || ((!st.fCls || c.cls === st.fCls) && (!st.fTeam || c.team === st.fTeam) && (!st.fDrv || c.drivers.includes(st.fDrv)));

  // classification table
  const tbody = $('dash-rows');
  const rows = cars.map((c) => {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td class="p"></td><td class="n"></td><td class="c"></td><td class="t"></td><td class="g"></td>';
    tr.addEventListener('click', () => select(c.idx));
    return tr;
  });

  function select(i) {
    st.sel = st.sel === i ? -1 : i;
    view.follow = st.sel >= 0 && view.follow;
    $('dash-follow').disabled = st.sel < 0;
    refreshColors(); hud(true);
  }
  function refreshColors() {}

  function snapshot(t) {
    const s = cars.map((c) => ({ c, ...stateOf(c, t) }));
    const order = s.map((e, i) => i).sort((a, b) => (s[b].lapF - s[a].lapF) || (cars[a].endT - cars[b].endT));
    return { s, order };
  }

  // classification gap at the last measured line (seconds to the car ahead / to the leader)
  function lastLineTime(c, t) {
    const x = stateOf(c, t);
    if (x.done) return { L: c.n * 3 - 1, t: c.endT };
    const i = x.i, u = t - c.T0[i];
    let k = -1, tt = c.T0[i];
    if (u >= c.S1[i]) { k = 0; tt = c.T0[i] + c.S1[i]; }
    if (u >= c.S1[i] + c.S2[i]) { k = 1; tt = c.T0[i] + c.S1[i] + c.S2[i]; }
    return { L: i * 3 + k, t: tt };
  }
  function crossingTime(c, L) {
    const i = Math.floor(L / 3), k = L % 3;
    if (i < 0 || i >= c.n) return null;
    return k === 0 ? c.T0[i] + c.S1[i] : k === 1 ? c.T0[i] + c.S1[i] + c.S2[i] : c.T0[i] + c.LT[i];
  }

  function hud(force) {
    const now = performance.now();
    if (!force && now - st.lastHud < 100) return;
    st.lastHud = now;
    const { s, order } = snapshot(st.t);
    const leader = s[order[0]];
    timeEl.textContent = fmtClock(st.t);
    lapEl.textContent = `VUELTA ${leader.lap} / ${cars[order[0]].n}`;
    const sc = scLaps.has(leader.lap);
    scEl.style.opacity = sc ? 1 : 0;
    if (document.activeElement !== slider) slider.value = st.t;

    // classification
    tbody.replaceChildren();
    const classPos = {};
    order.forEach((ci, pos) => {
      const c = cars[ci];
      classPos[c.cls] = (classPos[c.cls] || 0) + 1;
      if (!matches(c)) return;
      const tr = rows[ci];
      const lead = cars[order[0]];
      const lapsDown = leader.lap - s[ci].lap;
      let gap = '';
      if (pos === 0) gap = 'LIDER';
      else if (c.endT <= st.t && c.retired) gap = 'RET';
      else if (lapsDown >= 1 && s[ci].lapF < s[order[0]].lapF - 0.5) gap = '+' + Math.round(s[order[0]].lapF - s[ci].lapF) + ' V';
      else { const ll = lastLineTime(c, st.t); const tl = crossingTime(lead, ll.L); gap = tl == null ? '' : '+' + (ll.t - tl).toFixed(1) + 's'; }
      tr.className = (ci === st.sel ? 'sel ' : '') + (c.retired ? 'ret' : '');
      tr.children[0].textContent = pos + 1;
      tr.children[1].textContent = c.no;
      tr.children[2].textContent = c.cls === 'LMGTE Am' ? 'GTE' : c.cls === 'HYPERCAR' ? 'HYP' : 'LMP2';
      tr.children[2].style.color = hex(CLASS_COLORS[c.cls]);
      tr.children[3].textContent = c.team + (st.layers.filters && (st.fCls || st.fTeam || st.fDrv) ? `  (${c.cls} P${classPos[c.cls]})` : '');
      tr.children[4].textContent = gap;
      tbody.appendChild(tr);
    });

    // metrics (selected car)
    $('dash-metrics').style.display = st.layers.metrics ? '' : 'none';
    if (st.layers.metrics) {
      const el = $('dash-metrics-body');
      if (st.sel < 0) el.innerHTML = '<p class="dim">Elige un coche en el mapa o en la clasificacion.</p>';
      else {
        const c = cars[st.sel], x = s[st.sel], r = ref[c.cls];
        const i = Math.min(c.n - 1, x.done ? c.n - 1 : x.i);
        const dcol = (v) => (v == null ? '' : v < -0.05 ? 'good' : v > 0.3 ? 'bad' : '');
        const line = (j) => {
          const d1 = c.S1[j] - r.s1, d2 = c.S2[j] - r.s2, d3 = c.S3[j] - r.s3;
          return `<tr><td>${j + 1}${c.pit[j] != null ? ' PIT' : scLaps.has(j + 1) ? ' SC' : ''}</td><td>${fmtLap(c.LT[j])}</td>` +
            `<td>${fmt(c.S1[j])} <i class="${dcol(d1)}">${d1 >= 0 ? '+' : ''}${fmt(d1, 2)}</i></td>` +
            `<td>${fmt(c.S2[j])} <i class="${dcol(d2)}">${d2 >= 0 ? '+' : ''}${fmt(d2, 2)}</i></td>` +
            `<td>${fmt(c.S3[j])} <i class="${dcol(d3)}">${d3 >= 0 ? '+' : ''}${fmt(d3, 2)}</i></td></tr>`;
        };
        const done = x.done ? c.n : x.i; // completed laps
        let body = '';
        for (let j = Math.max(0, done - 6); j < done; j++) body += line(j);
        const sh = [r.s1, r.s2, r.s3].map((v) => (100 * v / (r.s1 + r.s2 + r.s3)).toFixed(1));
        const ts = x.done ? 'FIN' : x.inPit ? 'vuelta con boxes (posicion estimada)' : scLaps.has(x.lap) ? 'safety car (posicion estimada)' : `sector ${x.k + 1}: estimada entre lineas`;
        el.innerHTML = `<div class="m-head"><b>#${c.no}</b> ${c.vehicle} · ${c.team}<br><span class="dim">${c.drivers.join(' / ')} · piloto ahora: ${c.drv[i] || '--'}</span></div>` +
          `<div class="dim">Referencia ${c.cls} (mediana de ${r.n} vueltas verdes): S1 ${fmt(r.s1)} · S2 ${fmt(r.s2)} · S3 ${fmt(r.s3)} · reparto ${sh.join(' / ')} %</div>` +
          `<table class="mt"><thead><tr><th>V</th><th>Tiempo</th><th>S1 / delta</th><th>S2 / delta</th><th>S3 / delta</th></tr></thead><tbody>${body || '<tr><td colspan="5" class="dim">Sin vueltas completadas aun</td></tr>'}</tbody></table>` +
          `<div class="dim">Calidad de la posicion: ${ts}. Medida solo al cruzar cada linea.</div>`;
      }
    }

    // overtakes
    $('dash-overtakes').style.display = st.layers.overtakes ? '' : 'none';
    if (st.layers.overtakes) {
      const el = $('dash-overtakes-body');
      let hi = 0, lo = 0, h2 = overtakes.length;
      while (lo < h2) { const mid = (lo + h2) >> 1; if (overtakes[mid].t <= st.t) lo = mid + 1; else h2 = mid; }
      hi = lo;
      const list = [];
      for (let j = hi - 1; j >= 0 && list.length < 8; j--) { const o = overtakes[j]; if (!matches(cars[o.att]) && !matches(cars[o.vic])) continue; list.push(o); }
      el.innerHTML = list.length ? list.map((o) => `<li data-t="${o.t.toFixed(1)}"><b>#${cars[o.att].no}</b> pasa a <b>#${cars[o.vic].no}</b> <span class="dim">${o.cls} · V${o.lap} · ${fmtClock(o.t)}</span></li>`).join('') : '<li class="dim">Sin adelantamientos candidatos todavia con este filtro.</li>';
      $('dash-ot-count').textContent = `${overtakes.length} candidatos en total`;
    }
    st.snap = { s, order };
  }

  // ---------------------------------------------------------------------------
  // 4. Controls
  // ---------------------------------------------------------------------------
  const playBtn = $('dash-play');
  const setPlay = (p) => { st.playing = p; playBtn.textContent = p ? 'PAUSA' : 'PLAY'; };
  playBtn.addEventListener('click', () => setPlay(!st.playing));
  document.querySelectorAll('#dash-speeds button').forEach((b) => b.addEventListener('click', () => {
    st.speed = Number(b.dataset.v);
    document.querySelectorAll('#dash-speeds button').forEach((x) => x.classList.toggle('on', x === b));
  }));
  slider.addEventListener('input', () => { st.t = Number(slider.value); hud(true); });
  $('dash-restart').addEventListener('click', () => { st.t = 0; hud(true); });
  $('dash-fit').addEventListener('click', () => { view.x = cx; view.z = cz; view.h = view.hFit; view.follow = false; $('dash-follow').classList.remove('on'); });
  $('dash-follow').addEventListener('click', () => { view.follow = !view.follow; $('dash-follow').classList.toggle('on', view.follow); if (view.follow) view.h = Math.min(view.h, 60); });
  $('dash-follow').disabled = true;
  ['map', 'filters', 'metrics', 'overtakes'].forEach((k) => {
    const el = $('lay-' + k);
    el.addEventListener('change', () => {
      st.layers[k] = el.checked;
      $('dash-filters').style.display = st.layers.filters ? '' : 'none';
      $('dash-mapwrap').style.display = st.layers.map ? '' : 'none';
      modal.classList.toggle('nomap', !st.layers.map);
      hud(true);
    });
  });
  [[clsSel, 'fCls'], [teamSel, 'fTeam'], [drvSel, 'fDrv']].forEach(([el, k]) => el.addEventListener('change', () => { st[k] = el.value; hud(true); }));
  $('f-clear').addEventListener('click', () => { st.fCls = st.fTeam = st.fDrv = ''; clsSel.value = teamSel.value = drvSel.value = ''; hud(true); });
  $('dash-overtakes-body').addEventListener('click', (e) => { const li = e.target.closest('li[data-t]'); if (li) { st.t = Math.max(0, Number(li.dataset.t) - 6); hud(true); } });

  // map: wheel = zoom, drag = pan, click = select a car
  let drag = null;
  mapEl.addEventListener('wheel', (e) => { e.preventDefault(); view.h = Math.min(view.hFit * 1.2, Math.max(14, view.h * Math.exp(e.deltaY * 0.0015))); }, { passive: false });
  mapEl.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, vx: view.x, vz: view.z, moved: false }; mapEl.setPointerCapture(e.pointerId); });
  mapEl.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = mapEl.getBoundingClientRect(), wh = 2 * view.h * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) { drag.moved = true; view.follow = false; $('dash-follow').classList.remove('on'); }
    view.x = drag.vx - (dx / r.height) * wh; view.z = drag.vz - (dy / r.height) * wh;
  });
  mapEl.addEventListener('pointerup', (e) => {
    if (drag && !drag.moved) {
      const r = mapEl.getBoundingClientRect();
      let best = -1, bd = 14 * 14;
      cars.forEach((c, k) => { if (!sp[k].vis) return; const d = (sp[k].x - (e.clientX - r.left)) ** 2 + (sp[k].y - (e.clientY - r.top)) ** 2; if (d <= bd) { bd = d; best = k; } });
      if (best >= 0) select(best);
    }
    drag = null;
  });

  // ---------------------------------------------------------------------------
  // 5. Per-frame
  // ---------------------------------------------------------------------------
  function frame(dt) {
    if (st.playing) { st.t = Math.min(maxT, st.t + dt * st.speed); if (st.t >= maxT) setPlay(false); }
    const { s } = snapshot(st.t);
    const pos = cars.map((c, i) => {
      const x = s[i];
      return { gone: x.done && (c.retired || st.t > c.endT + 25), pl: race.place(((x.d % 1) + 1) % 1 * race.L, (i % 2 ? 1 : -1) * 0.9) };
    });
    if (view.follow && st.sel >= 0) { const r = pos[st.sel].pl; view.x += (r.x - view.x) * 0.15; view.z += (r.z - view.z) * 0.15; }
    hud(false);
    if (!st.layers.map) return;

    // overtake pulses are shown by tinting the two cars involved for a few seconds
    // (the list in the side panel is the main output)
    const rect = mapEl.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    cam.aspect = rect.width / rect.height;
    cam.position.set(view.x, view.h, view.z);
    cam.up.set(0, 0, -1);
    cam.lookAt(view.x, 0, view.z);
    cam.updateProjectionMatrix();
    const W = window.innerWidth, H = window.innerHeight;
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, W, H); renderer.setScissor(0, 0, W, H); renderer.clear();
    renderer.setViewport(rect.left, H - rect.bottom, rect.width, rect.height);
    renderer.setScissor(rect.left, H - rect.bottom, rect.width, rect.height);
    renderer.render(scene, cam);
    renderer.setScissorTest(false);

    cam.updateMatrixWorld();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (dots.width !== Math.round(rect.width * dpr) || dots.height !== Math.round(rect.height * dpr)) { dots.width = Math.round(rect.width * dpr); dots.height = Math.round(rect.height * dpr); }
    dctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    dctx.clearRect(0, 0, rect.width, rect.height);
    const R = 10;
    const orderDraw = cars.map((c, i) => i).sort((a, b) => (a === st.sel) - (b === st.sel));
    dctx.textAlign = 'center'; dctx.textBaseline = 'middle';
    for (const i of orderDraw) {
      const c = cars[i], q = pos[i];
      proj.set(q.pl.x, 0, q.pl.z).project(cam);
      const X = (proj.x * 0.5 + 0.5) * rect.width, Y = (-proj.y * 0.5 + 0.5) * rect.height;
      sp[i].x = X; sp[i].y = Y; sp[i].vis = !q.gone && matches(c);
      if (q.gone) continue;
      const ok = matches(c), sel = i === st.sel, col = sel ? AMBER : (CLASS_COLORS[c.cls] || 0x39ff6a);
      dctx.globalAlpha = ok ? 1 : 0.15;
      dctx.beginPath(); dctx.arc(X, Y, sel ? R + 3 : R, 0, Math.PI * 2);
      dctx.fillStyle = '#010603'; dctx.fill();
      dctx.lineWidth = sel ? 2.5 : 1.5; dctx.strokeStyle = hex(col); dctx.stroke();
      dctx.fillStyle = hex(col); dctx.font = `bold ${String(c.no).length > 2 ? 8 : 10}px ui-monospace, monospace`;
      dctx.fillText(String(c.no), X, Y + 0.5);
    }
    dctx.globalAlpha = 1;
  }

  function open() {
    if (st.open) return;
    st.open = true;
    modal.classList.add('open');
    document.body.classList.add('dash-open');
    onOpen();
    // fit the whole circuit in the map area
    const rect = mapEl.getBoundingClientRect();
    const tanH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)), asp = Math.max(0.5, rect.width / Math.max(1, rect.height));
    const halfW = (bbox.maxX - bbox.minX) / 2 + 22, halfH = (bbox.maxZ - bbox.minZ) / 2 + 22;
    view.hFit = Math.max(halfH / tanH, halfW / (tanH * asp)); view.h = view.hFit; view.x = cx; view.z = cz;
    hud(true);
  }
  function close() {
    if (!st.open) return;
    st.open = false;
    modal.classList.remove('open');
    document.body.classList.remove('dash-open');
    onClose();
  }
  $('dash-close').addEventListener('click', close);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); if (st.open && e.code === 'Space' && !/SELECT|INPUT/.test(document.activeElement.tagName)) { e.preventDefault(); setPlay(!st.playing); } });
  $('dash-speeds').querySelector('[data-v="60"]').classList.add('on');
  $('dash-filters').style.display = '';
  setPlay(true);

  return {
    open, close, frame,
    get isOpen() { return st.open; },
    info: { cars: cars.length, laps: cars.reduce((a, c) => a + c.n, 0), overtakes: overtakes.length, F1, F2, maxT },
    _debug: { st, cars, view, overtakes, stateOf, ref, snapshot },
  };
}
