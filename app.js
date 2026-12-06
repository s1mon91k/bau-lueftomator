{
'use strict';
// ───────────────────────── Konfiguration ─────────────────────────
const SITE = { lat: 51.9436, lon: 6.8664, name: 'Südlohn' };
const RADIUS_KM = 20, HISTORY_DAYS = 3;
const GIST = { user: 's1mon91k', id: '7433e58e9ecf1b984d3b523854f375d6', file: 'bau-lueftomator.json' };
const DEF = { moderate: 3.5, urgent: 8, rhCritical: 85, rhDry: 60, cooldown: 60 };
const C = { vent: '#4f94ff', red: '#f5433d', yellow: '#d9a340', green: '#4dba7a', accent: '#6cb4d4', out: '#c3c8cf', text: '#e3e5e8', dim: '#8c929a', faint: '#5b616a', stroke: '#252a30', stroke2: '#3a4048', grid: 'rgba(255,255,255,.05)' };
const LEVEL = [
  { key: 0, color: C.green, head: 'Lüften nicht nötig', short: 'Nicht nötig' },
  { key: 1, color: C.yellow, head: 'Lüften lohnt sich', short: 'Lohnt sich' },
  { key: 2, color: C.red, head: 'Dringend lüften!', short: 'Dringend' },
];
const SRC = { dwd: { code: 'DWD', title: 'Amtliche Messstation (DWD)' }, osm: { code: 'OSM', title: 'senseBox / openSenseMap' }, sc: { code: 'SC', title: 'Sensor.Community' } };

// ───────────────────────── Helfer ─────────────────────────
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n = (v, d = 1) => Number(v).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const sg = (v, d = 1) => (v >= 0 ? '+' : '−') + n(Math.abs(v), d);
const pad = x => String(x).padStart(2, '0');
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const tm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dt = d => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}. ${tm(d)}`;
const wdt = d => `${WD[d.getDay()]} ${tm(d)}`;
const now = () => Date.now();
const H = 3600e3;
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
async function getJSON(url, ms = 25000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
async function getText(url, ms = 20000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.text(); }
  finally { clearTimeout(t); }
}
/** Bricht ein Versprechen nach ms ab (Schutz gegen hängende Abrufe im Kiosk-Betrieb). */
const within = (p, ms, msg = 'Zeitüberschreitung') => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
function distKm(lat, lon) {
  const R = 6371, dLa = (lat - SITE.lat) * Math.PI / 180, dLo = (lon - SITE.lon) * Math.PI / 180;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(SITE.lat * Math.PI / 180) * Math.cos(lat * Math.PI / 180) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ───────────────────────── Physik ─────────────────────────
const svp = t => 6.112 * Math.exp(17.62 * t / (243.12 + t));
const AH = (t, rh) => 216.7 * (Math.max(0, Math.min(rh, 100)) / 100 * svp(t)) / (273.15 + t);
const dew = (t, rh) => { const r = Math.max(Math.min(rh, 100), .5), g = Math.log(r / 100) + 17.62 * t / (243.12 + t); return 243.12 * g / (17.62 - g); };
const rhFrom = (t, ah) => 100 * ah / AH(t, 100);
const rd = (date, t, h) => ({ date, t, h, ah: AH(t, h), dp: dew(t, h) });
function bucket(rs, sec) {
  const m = new Map();
  for (const r of rs) { const k = Math.floor(r.date / 1000 / sec); const b = m.get(k) || { t: 0, h: 0, n: 0 }; b.t += r.t; b.h += r.h; b.n++; m.set(k, b); }
  return [...m.keys()].sort((a, b) => a - b).map(k => { const b = m.get(k); return rd((k + .5) * sec * 1000, b.t / b.n, b.h / b.n); });
}

/** Der Aqara FP300 meldet Temperatur und Feuchte getrennt und oft nur stündlich; die 5-min-Abfrage liefert dazwischen
 *  den alten Wert. Je Kanal merken, wann ein Wert wirklich neu war, und abs. Feuchte nur aus zusammenpassenden Werten
 *  bilden: hat sich die Temperatur seit der letzten Feuchtemeldung um ≥ 0,5 °C geändert, gilt der letzte stimmige Wert. */
const PAIR_TOL = 0.5;
function pairSeries(entries) {
  let tAtH = 0, prev = null;
  for (const e of entries) {
    e.newT = !prev || e.t !== prev.t; e.newH = !prev || e.h !== prev.h;
    if (e.newH) tAtH = e.t;
    e.tRep = e.newT ? e.date : prev.tRep; e.hRep = e.newH ? e.date : prev.hRep;
    e.ok = Math.abs(e.t - tAtH) < PAIR_TOL;
    e.raw = AH(e.t, e.h); e.ah = e.ok || !prev ? e.raw : prev.ah;
    prev = e;
  }
  return entries;
}
const age = d => { const m = Math.round((now() - d) / 60e3); return m < 1 ? 'jetzt' : m < 120 ? `vor ${m} min` : `vor ${Math.round(m / 60)} h`; };
const mmss = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };

// ───────────────────────── Zustand ─────────────────────────
const S = {
  stations: [], gist: null, status: {}, updated: null,
  ref: store.get('ref', 'auto'), filter: null, histHours: store.get('histHours', 72), trendHours: store.get('trendHours', 12),
};
const settings = () => { const st = Object.assign({}, DEF, S.gist?.settings || {}); st.urgent = Math.max(st.urgent, st.moderate + .5); return st; };

// ───────────────────────── Datenquellen ─────────────────────────
async function loadDWD() {
  const src = await getJSON(`https://api.brightsky.dev/sources?lat=${SITE.lat}&lon=${SITE.lon}&max_dist=${RADIUS_KM * 1000}`);
  const cutoff = now() - 36 * H, groups = new Map();
  for (const s of src.sources) {
    if (s.observation_type === 'forecast' || !s.dwd_station_id || new Date(s.last_record) < cutoff) continue;
    (groups.get(s.dwd_station_id) || groups.set(s.dwd_station_id, []).get(s.dwd_station_id)).push(s);
  }
  const from = new Date(now() - HISTORY_DAYS * 86400e3).toISOString(), to = new Date(now() + H).toISOString();
  const res = await Promise.all([...groups].map(async ([id, ss]) => {
    try {
      const nice = ss.find(s => s.observation_type === 'synop' || s.observation_type === 'historical') || ss[0];
      const [hist, cur] = await Promise.all([
        getJSON(`https://api.brightsky.dev/weather?dwd_station_id=${id}&date=${from}&last_date=${to}`),
        getJSON(`https://api.brightsky.dev/current_weather?dwd_station_id=${id}`).catch(() => null)]);
      const obs = new Set(hist.sources.filter(s => s.observation_type !== 'forecast').map(s => s.id));
      const history = hist.weather.filter(w => obs.has(w.source_id) && w.temperature != null && w.relative_humidity != null && new Date(w.timestamp) <= now())
        .map(w => rd(+new Date(w.timestamp), w.temperature, w.relative_humidity));
      let latest = history.at(-1);
      const c = cur?.weather, fb = c?.fallback_source_ids || {};
      if (c && c.temperature != null && c.relative_humidity != null && !fb.temperature && !fb.relative_humidity) {
        const r = rd(+new Date(c.timestamp), c.temperature, c.relative_humidity);
        if (!latest || r.date > latest.date) { latest = r; history.push(r); }
      }
      if (!latest) return null;
      const name = nice.station_name === nice.station_name.toUpperCase() ? nice.station_name.toLowerCase().replace(/(^|[\s/-])\S/g, m => m.toUpperCase()) : nice.station_name;
      return { id: 'dwd-' + id, src: 'dwd', name, lat: nice.lat, lon: nice.lon, detail: 'DWD ' + id, latest, history };
    } catch { return null; }
  }));
  return res.filter(Boolean);
}

async function loadOSM() {
  const boxes = await getJSON(`https://api.opensensemap.org/boxes?near=${SITE.lon},${SITE.lat}&maxDistance=${RADIUS_KM * 1000}&exposure=outdoor&full=true`);
  const cutoff = now() - 3 * H, from = new Date(now() - HISTORY_DAYS * 86400e3).toISOString(), to = new Date(now() + 600e3).toISOString();
  const out = await Promise.all(boxes.map(async b => {
    const ss = b.sensors || [], lc = s => s.title.toLowerCase();
    const temp = ss.find(s => lc(s).includes('temp') && !/boden|wasser|soil/.test(lc(s)));
    const hum = ss.find(s => /feucht|humid/.test(lc(s)) && !/boden|soil/.test(lc(s)));
    const lm = temp?.lastMeasurement, hm = hum?.lastMeasurement;
    if (!temp || !hum || !lm?.createdAt || !hm || new Date(lm.createdAt) < cutoff) return null;
    let history = [];
    try {
      const [td, hd] = await Promise.all([temp, hum].map(s => getJSON(`https://api.opensensemap.org/boxes/${b._id}/data/${s._id}?from-date=${from}&to-date=${to}&format=json`)));
      const series = pts => { const m = new Map(); for (const p of pts) { const k = Math.floor(+new Date(p.createdAt) / 600e3); (m.get(k) || m.set(k, []).get(k)).push(+p.value); } return m; };
      const ts = series(td), hs = series(hd);
      for (const k of [...ts.keys()].filter(k => hs.has(k)).sort((a, b) => a - b)) {
        const t = ts.get(k).reduce((a, b) => a + b) / ts.get(k).length, h = hs.get(k).reduce((a, b) => a + b) / hs.get(k).length;
        if (t > -40 && t < 60 && h >= 0 && h <= 100.5) history.push(rd((k + .5) * 600e3, t, Math.min(h, 100)));
      }
    } catch {}
    const latest = rd(+new Date(lm.createdAt), +lm.value, Math.min(+hm.value, 100));
    const c = b.currentLocation.coordinates;
    return { id: 'osm-' + b._id, src: 'osm', name: b.name, lat: c[1], lon: c[0], detail: b.model || 'senseBox', latest, history };
  }));
  return out.filter(Boolean);
}

async function loadSC() {
  const data = await getJSON(`https://data.sensor.community/airrohr/v1/filter/area=${SITE.lat},${SITE.lon},${RADIUS_KM}`);
  const by = new Map();
  for (const e of data) {
    if (+e.location?.indoor === 1) continue;
    const v = {}; for (const x of e.sensordatavalues || []) v[x.value_type] = parseFloat(x.value);
    const d = +new Date(e.timestamp.replace(' ', 'T') + 'Z');
    if (!(v.temperature > -40 && v.temperature < 60 && v.humidity >= 0 && v.humidity <= 100.5)) continue;
    const prev = by.get(e.sensor.id);
    if (!prev || prev.latest.date < d) by.set(e.sensor.id, { e, latest: rd(d, v.temperature, Math.min(v.humidity, 100)) });
  }
  const day = new Date(now() - 86400e3).toISOString().slice(0, 10);
  return Promise.all([...by].map(async ([id, { e, latest }]) => {
    const type = e.sensor.sensor_type.name;
    let history = [];
    try {
      const csv = await getText(`https://archive.sensor.community/${day}/${day}_${type.toLowerCase()}_sensor_${id}.csv`);
      const [head, ...lines] = csv.trim().split(/\r?\n/); const hd = head.split(';');
      const ti = hd.indexOf('timestamp'), tt = hd.indexOf('temperature'), hh = hd.indexOf('humidity');
      if (ti >= 0 && tt >= 0 && hh >= 0) history = bucket(lines.map(l => l.split(';')).map(c => ({ date: +new Date(c[ti] + 'Z'), t: +c[tt], h: Math.min(+c[hh], 100) }))
        .filter(r => r.t > -40 && r.t < 60 && r.h >= 0 && !isNaN(r.date)), 600);
    } catch {}
    history.push(latest);
    return { id: 'sc-' + id, src: 'sc', name: 'Sensor ' + id, lat: +e.location.latitude, lon: +e.location.longitude, detail: type, latest, history };
  }));
}

async function loadGist() {
  try {
    const g = await getJSON(`https://api.github.com/gists/${GIST.id}`);
    return JSON.parse(g.files[GIST.file].content);
  } catch {
    return JSON.parse(await getText(`https://gist.githubusercontent.com/${GIST.user}/${GIST.id}/raw/${GIST.file}?t=${now()}`));
  }
}

// ───────────────────────── Logik ─────────────────────────
const fresh = s => now() - s.latest.date < 3 * H;
function plausibility() {
  const dwd = S.stations.filter(s => s.src === 'dwd' && fresh(s)).map(s => s.latest), out = {};
  const bT = dwd.length ? median(dwd.map(r => r.t)) : null, bA = dwd.length ? median(dwd.map(r => r.ah)) : null;
  for (const s of S.stations) {
    if (s.src === 'dwd') continue; const r = s.latest;
    if (bT != null && Math.abs(r.t - bT) > 4) out[s.id] = { kind: 'out', text: `Temperatur weicht ${sg(r.t - bT)} K vom DWD-Mittel ab – Sensor evtl. an Hauswand oder in der Sonne.` };
    else if (bA != null && Math.abs(r.ah - bA) > 2.5) out[s.id] = { kind: 'out', text: `Abs. Feuchte weicht ${sg(r.ah - bA)} g/m³ vom DWD-Mittel ab.` };
    else if (r.h >= 99) out[s.id] = { kind: 'sat', text: 'Feuchtesensor zeigt ≥ 99 % – günstige Sensoren gehen bei Nebel oft in Sättigung.' };
  }
  return out;
}
function outdoorRef() {
  const issues = plausibility(), usable = S.stations.filter(s => fresh(s) && !issues[s.id]);
  if (S.ref === 'median') {
    const p = usable.map(s => s.latest); if (!p.length) return null;
    const t = median(p.map(r => r.t)), ah = median(p.map(r => r.ah));
    return { t, h: Math.min(100, rhFrom(t, ah)), ah, dp: dew(t, Math.min(100, rhFrom(t, ah))), date: Math.max(...p.map(r => r.date)), label: `Median aus ${p.length} Stationen`, id: null };
  }
  let s = S.stations.find(x => x.id === S.ref && fresh(x));
  if (!s) s = [...usable].filter(x => x.src === 'dwd').sort((a, b) => distKm(a.lat, a.lon) - distKm(b.lat, b.lon))[0]
    || [...usable].sort((a, b) => distKm(a.lat, a.lon) - distKm(b.lat, b.lon))[0];
  if (!s) return null;
  return { ...s.latest, label: `${s.name} · ${n(distKm(s.lat, s.lon))} km`, id: s.id };
}
/** Ampel aus Raumfeuchte × Trocknungspotenzial: Rot = Raumfeuchte kritisch (unabhängig vom Δ) oder sehr großes Δ
 *  (ab „dringend“, solange die Raumluft nicht schon trocken ist), Gelb = Lüften hilft (Δ ≥ Schwelle) bei unkritischer
 *  Feuchte, Grün = Raumluft trocken oder Lüften hilft kaum. */
function levelOf(delta, rh, st) {
  if (rh >= st.rhCritical) return 2;
  if (rh < Math.min(st.rhDry, st.rhCritical - 1)) return 0;
  if (delta >= st.urgent) return 2;
  return delta >= st.moderate ? 1 : 0;
}
let indCache = { g: null };
function indoor() {
  const g = S.gist; if (!g?.room) return null;
  if (indCache.g !== g) {
    const entries = pairSeries((g.entries || []).map(e => ({ date: e[0] * 1000, t: e[1], h: e[2], out: e[3] })).sort((a, b) => a.date - b.date));
    const log = (g.log || []).map(x => ({ ...x, start: x.start * 1e3, end: x.end * 1e3, afterDate: x.afterDate ? x.afterDate * 1e3 : null })).sort((a, b) => a.start - b.start);
    indCache = { g, entries, log };
  }
  const { entries, log } = indCache, le = entries.at(-1);
  // Lüftungsstatus aus der Mac-App; ohne Aktualisierung (Mac aus) nach 3 h verwerfen.
  let vent = g.vent || null;
  if (vent && now() - (vent.end || vent.plannedEnd) * 1e3 > 3 * H) vent = null;
  if (vent?.phase === 'running' && now() > vent.plannedEnd * 1e3) vent = { ...vent, phase: 'measuring', end: vent.plannedEnd, pending: true };
  // Nach „Fenster zu“: Ruhezeit (grün, „Frisch gelüftet“), danach Ergebnis bzw. „Ergebnis folgt“ – auch ohne neuen Upload.
  if (vent && vent.phase !== 'running') {
    const until = (vent.end || vent.plannedEnd) * 1e3 + settings().cooldown * 60e3, pending = vent.phase === 'measuring' || !!vent.pending;
    vent = { ...vent, until, pending, phase: now() < until ? 'cooldown' : pending ? 'measuring' : 'result' };
  }
  if (vent?.phase === 'result' && now() - vent.end * 1e3 > 2 * H) vent = null;
  return { ...g.room, ah: le && now() - le.date < 30 * 60e3 ? le.ah : AH(g.room.temperature, g.room.humidity), dp: dew(g.room.temperature, g.room.humidity),
    entries, log, lastE: le, vent, last: g.room.lastReading ? +new Date(g.room.lastReading) : (le?.date ?? null) };
}
const ventActive = i => !!i?.vent && (i.vent.phase === 'running' || i.vent.phase === 'cooldown');
function hints(o, i, lvl, delta) {
  const out = [], warmed = rhFrom(i.temperature, o.ah);
  if (delta > 0) out.push([lvl === 0 ? C.dim : C.green, '↯', `Außenluft auf ${n(i.temperature)} °C erwärmt hätte nur ${n(warmed, 0)} % rel. Feuchte.`]);
  if (o.t < 0) out.push([C.yellow, '❄', 'Frost draußen: nur kurz & kräftig querlüften (5–10 min). Frischen Estrich und Leitungen nicht auskühlen lassen.']);
  else if (o.t < 8 && lvl >= 1) out.push([C.dim, '♨', 'Kalte Luft nimmt erwärmt viel Wasser auf: Heizen + Stoßlüften im Wechsel beschleunigt die Trocknung deutlich.']);
  if (i.humidity >= settings().rhCritical) out.push([C.red, '!', `Innen ${n(i.humidity, 0)} % rF – Schimmelgefahr an kalten Bauteilen. Taupunkt innen: ${n(i.dp)} °C.`]);
  if (o.dp >= i.temperature - 2 && delta < 0) out.push([C.red, '!', `Tauwassergefahr: Außen-Taupunkt ${n(o.dp)} °C liegt nahe der Innentemperatur.`]);
  if (i.temperature < 5) out.push([C.yellow, '!', 'Unter 5 °C innen trocknet praktisch nichts – Bautrockner oder Heizung einsetzen.']);
  if (now() - o.date > 3 * H) out.push([C.yellow, '◷', 'Außenwert ist älter als 3 h.']);
  return out;
}
// ───────────────────────── SVG-Diagramme ─────────────────────────
const charts = new Map();
function chart(el, spec) { el._spec = spec; if (!charts.has(el)) { const ro = new ResizeObserver(() => drawChart(el)); ro.observe(el); charts.set(el, ro); } drawChart(el); }
function niceTicks(lo, hi, cnt = 4) {
  const span = hi - lo || 1, step0 = span / cnt, mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0) || step0;
  const out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6)); return out;
}
function drawChart(el) {
  const sp = el._spec; if (!sp) return;
  const W = el.clientWidth, Hh = el.clientHeight; if (!W || !Hh) return;
  const L = sp.bare ? 0 : 34, R = sp.bare ? 0 : 6, T = sp.bare ? 3 : 14, B = sp.bare ? 3 : 18;
  const xs = sp.series.flatMap(s => s.pts.map(p => p[0]));
  const ys = sp.series.flatMap(s => s.pts.map(p => p[1])).concat((sp.hrules || []).map(r => r.y)).concat((sp.bars || []).flatMap(b => [b.y0 || 0, (b.y0 || 0) + b.y]));
  if (!xs.length) { el.innerHTML = `<div class="empty">${esc(sp.empty || 'Keine Daten')}</div>`; return; }
  const x0 = sp.xMin ?? Math.min(...xs), x1 = sp.xMax ?? Math.max(...xs);
  let y0 = sp.yMin ?? Math.min(...ys), y1 = sp.yMax ?? Math.max(...ys); if (y1 - y0 < .5) { y0 -= .5; y1 += .5; }
  const yPad = sp.yMin == null ? (y1 - y0) * .08 : 0; y0 -= yPad; y1 += sp.yMax == null ? yPad : 0;
  const X = v => L + (v - x0) / (x1 - x0 || 1) * (W - L - R), Y = v => T + (1 - (v - y0) / (y1 - y0 || 1)) * (Hh - T - B);
  let g = '';
  if (!sp.bare) {
    for (const v of niceTicks(y0, y1, Hh < 130 ? 3 : 4)) g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="${C.grid}"/><text x="${L - 5}" y="${Y(v) + 3}" text-anchor="end" fill="${C.faint}" font-size="9" font-family="var(--mono)">${n(v, Math.abs(y1 - y0) < 6 ? 1 : 0)}</text>`;
    const span = x1 - x0, step = span <= 30 * H ? 6 * H : span <= 4 * 86400e3 ? 12 * H : span <= 8 * 86400e3 ? 86400e3 : 2 * 86400e3;
    const off = new Date(x0).getTimezoneOffset() * 60e3;
    for (let t = Math.ceil((x0 - off) / step) * step + off; t <= x1; t += step) {
      const d = new Date(t), lab = step < 86400e3 ? (W < 520 ? pad2h(d) : `${WD[d.getDay()]} ${pad(d.getHours())}`) : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`;
      g += `<line x1="${X(t)}" x2="${X(t)}" y1="${T}" y2="${Hh - B}" stroke="${C.grid}"/><text x="${X(t)}" y="${Hh - 4}" text-anchor="middle" fill="${C.faint}" font-size="9" font-family="var(--mono)">${lab}</text>`;
    }
  }
  for (const b of sp.ybands || []) { const ya = Y(Math.min(Math.max(b.y1, y0), y1)), yb = Y(Math.min(Math.max(b.y0, y0), y1)); if (yb > ya) g += `<rect x="${L}" y="${ya}" width="${W - L - R}" height="${yb - ya}" fill="${b.color}"/>`; }
  for (const b of sp.bands || []) g += `<rect x="${X(b.x0)}" y="${T}" width="${Math.max(1, X(b.x1) - X(b.x0))}" height="${Hh - T - B}" fill="${b.color}"/>`;
  for (const r of sp.hrules || []) g += `<line x1="${L}" x2="${W - R}" y1="${Y(r.y)}" y2="${Y(r.y)}" stroke="${r.color}" stroke-dasharray="${r.dash || '5 4'}" stroke-width="1.2"/>${r.label ? `<text x="${L + 4}" y="${Y(r.y) - 4}" fill="${r.color}" font-size="9" font-family="var(--mono)">${esc(r.label)}</text>` : ''}`;
  for (const v of sp.vrules || []) g += `<line x1="${X(v.x)}" x2="${X(v.x)}" y1="${T}" y2="${Hh - B}" stroke="${v.color}" stroke-dasharray="${v.dash || '2 3'}"/>${v.label ? `<text x="${X(v.x)}" y="${T - 3}" text-anchor="middle" fill="${v.color}" font-size="9" font-family="var(--mono)">${esc(v.label)}</text>` : ''}`;
  for (const b of sp.bars || []) { if (!(b.y > 0)) continue; const bw = Math.max(3, (X(x0 + b.w) - X(x0)) * .7), base = Math.max(b.y0 || 0, y0); g += `<rect x="${X(b.x) - bw / 2}" y="${Y(base + b.y)}" width="${bw}" height="${Math.max(0, Y(base) - Y(base + b.y))}" fill="${b.color || C.accent}" opacity="${b.op ?? .8}"/>`; }
  for (const s of sp.series) {
    if (s.pts.length < 2) continue;
    let d = ''; let prev = null;
    for (const p of s.pts) { const gap = prev && s.gap && p[0] - prev > s.gap; d += (d && !gap ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1); prev = p[0]; }
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 1.5}" ${s.opacity ? `stroke-opacity="${s.opacity}"` : ''} ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} stroke-linejoin="round" stroke-linecap="round"/>`;
  }
  for (const m of sp.marks || []) g += m.shape === 'tri' ? `<path d="M${X(m.x) - 5} ${Y(m.y) - 9}h10l-5 7z" fill="${m.color}"/>` : `<rect x="${X(m.x) - 3}" y="${Y(m.y) - 3}" width="6" height="6" fill="${m.color}"/>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="${esc(sp.label || 'Diagramm')}">${g}<line class="cx" y1="${T}" y2="${Hh - B}" stroke="${C.dim}" visibility="hidden"/></svg>`;
  if (sp.tip) {
    const svg = el.firstChild, cx = svg.querySelector('.cx'), tip = $('tooltip');
    svg.onmousemove = ev => {
      const r = svg.getBoundingClientRect(), xv = x0 + (ev.clientX - r.left - L) / (W - L - R) * (x1 - x0);
      if (xv < x0 || xv > x1) { tip.hidden = true; cx.setAttribute('visibility', 'hidden'); return; }
      const html = sp.tip(xv); if (!html) return;
      cx.setAttribute('x1', ev.clientX - r.left); cx.setAttribute('x2', ev.clientX - r.left); cx.setAttribute('visibility', 'visible');
      tip.innerHTML = html; tip.hidden = false;
      const tw = tip.offsetWidth; tip.style.left = Math.min(ev.clientX + 12, innerWidth - tw - 8) + 'px'; tip.style.top = (ev.clientY + 12) + 'px';
    };
    svg.onmouseleave = () => { tip.hidden = true; cx.setAttribute('visibility', 'hidden'); };
  }
}
const pad2h = d => pad(d.getHours()) + 'h';
const nearest = (arr, x) => arr.reduce((b, p) => Math.abs(p.date - x) < Math.abs(b.date - x) ? p : b, arr[0]);

// ───────────────────────── Rendering ─────────────────────────
const metric = (l, v, u = '', color) => `<div class="m"><div class="l">${esc(l)}</div><div class="v"${color ? ` style="color:${color}"` : ''}>${esc(v)}<small>${esc(u)}</small></div></div>`;

function renderHeader() {
  const st = Object.entries(SRC).map(([k, s]) => {
    const x = S.status[k] || {}; const c = x.state === 'ok' ? C.green : x.state === 'err' ? C.red : C.yellow;
    return `<span title="${esc(s.title)}${x.msg ? ' – ' + esc(x.msg) : ''}"><i class="dot" style="background:${c}"></i>${s.code} <b>${x.state === 'ok' ? x.count : x.state === 'err' ? 'ERR' : '…'}</b></span>`;
  });
  const hs = S.status.home || {}, i = indoor();
  st.push(`<span title="Bau-Werte aus Apple Home (Mac-App)"><i class="dot" style="background:${hs.state === 'ok' && i?.last && now() - i.last < 20 * 60e3 ? C.green : hs.state === 'err' ? C.red : C.yellow}"></i>HOME <b>${i?.last ? tm(new Date(i.last)) : '–'}</b></span>`);
  $('status').innerHTML = st.join('');
  $('updated').textContent = S.updated ? 'UPDATE ' + tm(new Date(S.updated)) : 'LADE …';
  $('stationcount').textContent = `${S.stations.filter(fresh).length} STATIONEN · ${RADIUS_KM} KM`;
}

function renderHero() {
  const o = outdoorRef(), i = indoor(), st = settings();
  const sel = $('refSel');
  sel.innerHTML = [['auto', 'Automatisch (nächste DWD)'], ['median', 'Median aller Stationen']]
    .concat(S.stations.filter(fresh).map(s => [s.id, `${s.name} (${n(distKm(s.lat, s.lon))} km)`]))
    .map(([v, t]) => `<option value="${esc(v)}"${v === S.ref ? ' selected' : ''}>${esc(t)}</option>`).join('');
  if (o) $('outBlock').innerHTML = big('AUSSEN JETZT · GEMESSEN', o.t, o.h, `ABS. ${n(o.ah)} g/m³ · TP ${n(o.dp)} °C`, `${o.label} · ${tm(new Date(o.date))}`) + `<button class="hbtn" data-hist="out">↗ Verlauf anzeigen</button>`;
  const rhC = i ? (i.humidity >= st.rhCritical ? C.red : i.humidity < Math.min(st.rhDry, st.rhCritical - 1) ? C.green : C.yellow) : null;
  if (i) $('inBlock').innerHTML = big('BAU JETZT · APPLE HOME', i.temperature, i.humidity, `ABS. ${n(i.ah)} g/m³ · TP ${n(i.dp)} °C`, i.last ? `Messung ${dt(new Date(i.last))}` : 'noch keine Messung', rhC)
    + (i.lastE ? `<div class="s" title="Der Sensor meldet einen Wert nur bei Änderung – oft nur etwa stündlich. Die abs. Feuchte wird nur aus zusammenpassenden Werten berechnet.">SENSOR NEU: T ${tm(new Date(i.lastE.tRep))} (${age(i.lastE.tRep)}) · rF ${tm(new Date(i.lastE.hRep))} (${age(i.lastE.hRep)})</div>` : '')
    + `<button class="hbtn" data-hist="in">↗ Verlauf anzeigen</button>`;
  else $('inBlock').innerHTML = `<div class="t">BAU JETZT · APPLE HOME</div><p class="faint small">Noch keine Bau-Werte – die Mac-App lädt sie alle 5 min hoch.</p>`;
  const hero = $('hero'), active = ventActive(i), stale = !!(i?.last && now() - i.last > 15 * 60e3);
  document.querySelector('.verdict').hidden = active; $('ventBox').hidden = !active;
  const light = $('light');
  const running = active && i.vent.phase === 'running', cool = active && i.vent.phase === 'cooldown';
  hero.classList.toggle('vent', running);
  light.classList.toggle('vent', running); light.classList.toggle('run', running); light.classList.toggle('stale', stale && !active);
  if (cool) for (const el of light.children) { el.className = +el.dataset.l === 0 ? 'on' : ''; el.style.setProperty('--c', LEVEL[+el.dataset.l].color); }
  if (active) renderVent(i);
  $('heroBanner').innerHTML = (stale ? `<div class="banner s">⚠ BAU-WERTE VERALTET · LETZTE MESSUNG ${dt(new Date(i.last))} (${age(i.last)})<span class="r">LÄUFT DIE MAC-APP? INTERNET?</span></div>` : '')
    + (i?.vent?.phase === 'result' ? ventResult(i.vent) : '')
    + (i?.vent?.phase === 'measuring' ? `<div class="banner v">≋ LETZTE LÜFTUNG ${tm(new Date(i.vent.start * 1e3))}–${tm(new Date(i.vent.end * 1e3))}<span class="r" style="color:${C.vent}">ERGEBNIS FOLGT MIT DEN NÄCHSTEN SENSORWERTEN</span></div>` : '');
  if (!o || !i) { hero.classList.remove('alarm'); if (active) document.title = (running ? '💨' : '🟢') + ' Simons Bau Lüftomator'; return; }
  const delta = i.ah - o.ah, lvl = levelOf(delta, i.humidity, st), L = LEVEL[lvl], helps = delta >= st.moderate;
  hero.classList.toggle('alarm', lvl === 2 && !active);
  $('heroSub').textContent = `Raum: ${i.name} · Grün = nicht nötig · Gelb = lohnt sich · Rot = dringend lüften`;
  if (!cool) for (const el of $('light').children) { const on = +el.dataset.l === lvl; el.className = on && !active ? 'on' + (lvl === 2 ? ' blink' : '') : ''; el.style.setProperty('--c', LEVEL[+el.dataset.l].color); }
  const hl = $('headline'); hl.textContent = lvl === 2 && !helps ? 'Feuchte kritisch!' : L.head; hl.style.color = L.color;
  const rhs = n(i.humidity, 0) + ' %';
  $('message').textContent = lvl === 2 && i.humidity < st.rhCritical ? `Sehr großes Trocknungspotenzial (Δ ${sg(delta)} g/m³) – jetzt kräftig querlüften. Jeder Kubikmeter Luftaustausch trägt rund ${n(delta, 0)} g Wasser hinaus.`
    : lvl === 2 ? (helps ? `Die Raumfeuchte ist mit ${rhs} kritisch und die Außenluft deutlich trockener – jetzt kräftig querlüften. Jeder Kubikmeter Luftaustausch trägt rund ${n(delta)} g Wasser hinaus.`
      : `Die Raumfeuchte ist mit ${rhs} kritisch, aber Lüften hilft gerade kaum (Δ ${sg(delta)} g/m³). Heizen oder Bautrockner einsetzen.`)
    : lvl === 1 ? `Die Außenluft ist trockener (Δ ${sg(delta)} g/m³) – Lüften trocknet. Die Raumfeuchte ist mit ${rhs} noch unkritisch.`
    : i.humidity < st.rhDry ? `Die Raumluft ist mit ${rhs} bereits trocken – Lüften ist nicht nötig.`
    : delta < 0 ? 'Die Außenluft enthält mehr Wasser als die Innenluft. Lüften würde den Rohbau befeuchten.' : 'Kaum Unterschied zwischen innen und außen. Lüften bringt jetzt praktisch keine Trocknung.';
  $('delta').textContent = sg(delta) + ' g/m³';
  $('scale').innerHTML = scaleBar('TROCKNUNGSPOTENZIAL Δ', delta, 'g/m³', Math.min(-2, Math.floor(st.moderate - 2)), Math.max(10, Math.ceil(st.urgent + 2)),
      [[st.moderate, C.green], [st.urgent, C.yellow], [Infinity, C.red]], `LOHNT SICH AB ${n(st.moderate)} · DRINGEND AB ${n(st.urgent)}`, 1)
    + scaleBar('RAUMFEUCHTE', i.humidity, '%', 40, 100, [[st.rhDry, C.green], [st.rhCritical, C.yellow], [Infinity, C.red]], `TROCKEN < ${n(st.rhDry, 0)} · KRITISCH ≥ ${n(st.rhCritical, 0)}`, 0);
  const mx = Math.max(i.ah, o.ah, 10) * 1.1, row = (lab, c, t, h, ah, dp) => `<tr><td><span class="lbl" style="--c:${c}">${lab}</span></td><td>${n(t)}<u>°C</u></td><td>${n(h, 0)}<u>%</u></td><td><b>${n(ah)}</b><u>g/m³</u></td><td>${n(dp)}<u>°C</u></td><td class="meter" style="--c:${c}"><div><i style="width:${Math.min(ah / mx, 1) * 100}%"></i></div></td></tr>`;
  $('cmp').innerHTML = `<table><tr><th></th><th>TEMP</th><th>REL. F.</th><th>ABS. FEUCHTE</th><th>TAUPUNKT</th><th></th></tr>${row('AUSSEN', C.out, o.t, o.h, o.ah, o.dp)}${row('INNEN', C.accent, i.temperature, i.humidity, i.ah, i.dp)}</table>`;
  $('hints').innerHTML = hints(o, i, lvl, delta).map(([c, s, t]) => `<li><b style="color:${c}">${s}</b><span>${esc(t)}</span></li>`).join('');
  document.title = `${running ? '💨' : cool ? '🟢' : ['🟢', '🟡', '🔴'][lvl]} Simons Bau Lüftomator`;
}
/** Statt der Empfehlung: Lüftung läuft (Timer) bzw. Ruhezeit „Frisch gelüftet“ mit Messstatus beider Kanäle. */
function renderVent(i) {
  const v = i.vent, t0 = v.start * 1e3;
  if (v.phase === 'running') {
    $('ventBox').innerHTML = `<div class="vhead">Lüftung läuft</div><div class="vtimer"><span id="ventTimer">${mmss(now() - t0)}</span><small>MIN</small></div>
      <div class="vsub">SEIT ${tm(new Date(t0))} · ENDET AUTOMATISCH ${tm(new Date(v.plannedEnd * 1e3))}</div>
      <p class="msg">Ampel pausiert. Fenster ganz auf, am besten quer durchs Haus – 5 bis 15 Minuten reichen. Beenden mit „Fenster zu“ in der Mac-App.</p>`;
    return;
  }
  const end = (v.end || v.plannedEnd) * 1e3, le = i.lastE, left = Math.max(1, Math.ceil((v.until - now()) / 60e3));
  const ch = (name, nw, last) => `<div class="vch${nw ? ' ok' : ''}"><i></i><span>${name}</span>${nw ? 'NEU ' + tm(new Date(nw * 1e3)) : 'AUSSTEHEND' + (last ? ' · ZULETZT ' + tm(new Date(last)) : '')}</div>`;
  $('ventBox').innerHTML = `<div class="vhead cool">Frisch gelüftet</div><div class="vtimer"><span id="ventLeft" data-until="${v.until}">${left}</span><small>MIN RUHE</small></div>
    <div class="vsub">GELÜFTET ${tm(new Date(t0))}–${tm(new Date(end))} · ${Math.max(1, Math.round((end - t0) / 60e3))} MIN · LÜFTEN NICHT NÖTIG BIS ${tm(new Date(v.until))}</div>
    <p class="msg">Gerade gelüftet – die Ampel bleibt bis ${tm(new Date(v.until))} grün. Die Wirkung wird ausgewertet, sobald der Sensor Temperatur und Feuchte neu gemeldet hat (oft erst nach rund einer Stunde).</p>
    ${v.pending ? `<div class="vchs">${ch('TEMPERATUR', v.tNew, le?.tRep)}${ch('FEUCHTE', v.hNew, le?.hRep)}</div>` : ventResult(v)}`;
}
const ventResult = v => `<div class="banner v">≋ LETZTE LÜFTUNG ${tm(new Date(v.start * 1e3))}–${tm(new Date(v.end * 1e3))}<span class="r" style="color:${C.vent}">${v.drop != null ? sg(-v.drop, 2) + ' g/m³ · ' : ''}≈ ${n(v.liters ?? 0, 2)} L RAUS</span></div>`;
setInterval(() => {
  const el = $('ventTimer'), v = S.gist?.vent; if (el && v) el.textContent = mmss(now() - v.start * 1e3);
  const lf = $('ventLeft'); if (!lf || $('ventBox').hidden) return;
  const ms = +lf.dataset.until - now(); if (ms <= 0) renderHero(); else lf.textContent = Math.ceil(ms / 60e3);
}, 1000);
function scaleBar(title, v, unit, lo, hi, bands, cap, dig) {
  const px = x => (Math.min(Math.max(x, lo), hi) - lo) / (hi - lo) * 100; let from = lo, segs = '';
  for (const [to, c] of bands) { segs += `<div class="seg3" style="left:${px(from)}%;width:${px(to) - px(from)}%;background:${c}66"></div>`; from = to; }
  return `<div class="sc"><div class="lab top"><span>${title}</span><b>${n(v, dig)} ${unit}</b></div><div class="bar">${segs}<div class="mk" style="left:calc(${px(v)}% - 1px)"></div></div><div class="lab"><span>${n(lo, 0)}</span><span>${cap}</span><span>${n(hi, 0)}</span></div></div>`;
}
/** hc: eigene Farbe für die rel. Feuchte (Zone trocken / unkritisch / kritisch wie auf der Skala). */
function big(title, t, h, d, s, hc) {
  return `<div class="t">${esc(title)}</div><div class="v"><span>${n(t)}</span><small>°C</small></div><div class="v"><span${hc ? ` style="color:${hc}"` : ''}>${n(h, 0)}</span><small>% rF</small></div><div class="d">${esc(d)}</div><div class="s">${esc(s)}</div>`;
}

// ───────────────────────── Ampel-Verlauf + Trend ─────────────────────────
const FIT_H = 5, HORIZON_H = 3, JUMP = 0.3, REBOUND_H = 2, T_DROP = 0.8;
function trendStation() {
  const o = outdoorRef(); let s = o?.id ? S.stations.find(x => x.id === o.id) : null;
  if (!s) s = S.stations.filter(x => x.src === 'dwd' && fresh(x)).sort((a, b) => distKm(a.lat, a.lon) - distKm(b.lat, b.lon))[0];
  return s;
}
function outAHAt(hist, t, fb) {
  if (!hist.length) return fb;
  if (t < hist[0].date || t - hist.at(-1).date > 2 * H) return fb ?? hist.at(-1).ah;
  if (t >= hist.at(-1).date) return hist.at(-1).ah;
  let lo = 0, hi = hist.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (hist[m].date <= t) lo = m; else hi = m; }
  const a = hist[lo], b = hist[hi], f = (t - a.date) / ((b.date - a.date) || 1); return a.ah + (b.ah - a.ah) * f;
}
/** Ohne Lüften steigt die Innenfeuchte nur (Estrich/Wände geben Wasser ab):
 *  Rate nur aus dem Anstieg zwischen stimmigen Feuchtemeldungen, Lüftungsdellen + Wiederanstieg danach ignoriert,
 *  abs. Feuchte nie fallend, Außenluft konstant; rel. Feuchte mit dem Temperaturtrend der letzten 2 h (z. B. Heizen). */
function buildTrend(i, st, hours) {
  const hist = (trendStation()?.history || []).slice().sort((a, b) => a.date - b.date);
  const start = now() - Math.max(hours, FIT_H) * H, bk = new Map();
  for (const e of i.entries) {
    if (e.date < start) continue; const o = outAHAt(hist, e.date, e.out); if (o == null) continue;
    const k = Math.floor(e.date / 900e3), b = bk.get(k) || { i: 0, d: 0, h: 0, t: 0, n: 0 }; b.i += e.ah; b.d += e.ah - o; b.h += e.h; b.t += e.t; b.n++; bk.set(k, b);
  }
  const all = [...bk.keys()].sort((a, b) => a - b).map(k => { const b = bk.get(k); return { date: (k + .5) * 900e3, d: b.d / b.n, ind: b.i / b.n, rh: b.h / b.n, t: b.t / b.n }; });
  const res = { history: all.filter(p => p.date >= now() - hours * H), projection: [], slope: null, accel: null, next: null };
  const last = all.at(-1); if (!last || now() - last.date > 3 * H) return res;
  const anchors = i.entries.filter(e => e.date >= now() - FIT_H * H && e.newH && e.ok);
  const steps = []; let lastDrop = null;
  for (let k = 1; k < anchors.length; k++) {
    const a = anchors[k - 1], b = anchors[k], dt = (b.date - a.date) / H; if (dt > 2) continue;
    const dd = b.ah - a.ah;
    if (dd < -JUMP) { lastDrop = b.date; res.afterJump = true; continue; }
    if (lastDrop && b.date - lastDrop < REBOUND_H * H) continue;
    steps.push({ mid: a.date + dt * H / 2, dt, rise: Math.min(Math.max(dd, 0), dt) });
  }
  const total = steps.reduce((a, x) => a + x.dt, 0); if (total < 1) return res;
  const rate = steps.reduce((a, x) => a + x.rise, 0) / total;
  let acc = 0;
  if (total >= 3) {
    const split = steps[0].mid + (steps.at(-1).mid - steps[0].mid) / 2, old = steps.filter(x => x.mid < split), neu = steps.filter(x => x.mid >= split);
    const tO = old.reduce((a, x) => a + x.dt, 0), tN = neu.reduce((a, x) => a + x.dt, 0);
    if (tO >= 1 && tN >= 1) acc = (neu.reduce((a, x) => a + x.rise, 0) / tN - old.reduce((a, x) => a + x.rise, 0) / tO) / Math.max(total / 2, 1);
  }
  // mittlere Rate gilt für die zeitgewichtete Fenstermitte → auf „jetzt“ hochrechnen
  const meanMid = steps.reduce((a, x) => a + x.mid * x.dt, 0) / total;
  const rateNow = Math.max(0, rate + acc * (last.date - meanMid) / H);
  acc = Math.min(Math.max(acc, -rateNow / HORIZON_H), .5);
  res.slope = rateNow; res.accel = acc;
  // Temperaturtrend der letzten 2 h (nicht direkt nach einer Lüftung – da steigt sie nur zurück)
  const le = i.lastE, rec = i.entries.filter(e => e.date >= now() - 2 * H);
  let tSlope = 0; const f = rec.find(e => e.newT);
  if (le && f && le.date - f.date >= H && !rec.some((e, k) => k && e.t <= rec[k - 1].t - T_DROP)) tSlope = Math.min(Math.max((le.t - f.t) / ((le.date - f.date) / H), -1), 1.5);
  res.tSlope = tSlope;
  const cur = levelOf(last.d, last.rh, st), step = 1 / 6; res.projection = [last];
  let y = last.d;
  for (let x = 0; x < HORIZON_H - 1e-9;) {
    y = Math.min(y + Math.max(0, rateNow + acc * (x + step / 2)) * step, 25); x += step;
    // Innenfeuchte steigt → rel. Feuchte mit dem Temperaturtrend hochrechnen
    const rh = Math.min(100, rhFrom((le?.t ?? last.t) + Math.min(Math.max(tSlope * x, -3), 3), (le?.ah ?? last.ind) + (y - last.d)));
    const p = { date: last.date + x * H, d: y, rh }; res.projection.push(p);
    if (!res.next && levelOf(y, rh, st) !== cur) res.next = { date: p.date, lvl: levelOf(y, rh, st) };
  }
  return res;
}
/** Teilt eine Linie in Stücke gleicher Ampelfarbe (Stufe je Punkt aus Δ und Raumfeuchte; Wechsel auf halber Strecke). */
function colorSegments(pts, st, dash) {
  if (pts.length < 2) return [];
  const segs = []; let cur = [pts[0]], lv = levelOf(pts[0].d, pts[0].rh, st);
  for (const p of pts.slice(1)) {
    const l = levelOf(p.d, p.rh, st);
    if (l !== lv) { const a = cur.at(-1), mid = { date: (a.date + p.date) / 2, d: (a.d + p.d) / 2, rh: (a.rh + p.rh) / 2 }; cur.push(mid); segs.push({ lv, pts: cur }); cur = [mid]; lv = l; }
    cur.push(p);
  }
  segs.push({ lv, pts: cur });
  return segs.map(sg => ({ pts: sg.pts.map(p => [p.date, p.d]), color: LEVEL[sg.lv].color, width: dash ? 2 : 2.6, dash: dash ? '5 5' : null, opacity: dash ? .85 : 1 }));
}
function renderTrend() {
  const ranges = [['6 H', 6], ['12 H', 12], ['24 H', 24], ['3 T', 72]];
  $('trendRange').innerHTML = ranges.map(([l, h]) => `<button data-h="${h}" class="${h === S.trendHours ? 'on' : ''}">${l}</button>`).join('');
  const i = indoor(), st = settings(), mod = st.moderate;
  if (!i) { $('trendMetrics').innerHTML = ''; chart($('trendChart'), { series: [], empty: 'Warte auf Bau-Werte' }); return; }
  const tr = buildTrend(i, st, S.trendHours), last = tr.history.at(-1), pend = tr.projection.at(-1);
  $('trendMetrics').innerHTML = (last ? metric('Jetzt', sg(last.d), `g/m³ · ${n(last.rh, 0)} %`, LEVEL[levelOf(last.d, last.rh, st)].color) : '')
    + (tr.slope != null ? metric('Trend', sg(tr.slope, 2), 'g/m³/h', tr.slope > .05 ? C.red : tr.slope < -.05 ? C.green : null) : metric('Trend', 'noch unsicher', '(zu wenig ruhige Daten)'))
    + (pend ? metric(`In ${HORIZON_H} h (Trend)`, sg(pend.d), `g/m³ · ${n(pend.rh, 0)} %`, LEVEL[levelOf(pend.d, pend.rh, st)].color) : '')
    + (tr.next ? metric('Nächster Wechsel', `${LEVEL[tr.next.lvl].short} ca. ${tm(new Date(tr.next.date))}`, '', LEVEL[tr.next.lvl].color) : pend ? metric('Nächster Wechsel', `keiner in ${HORIZON_H} h`) : '');
  if (tr.history.length < 2) { chart($('trendChart'), { series: [], empty: 'NOCH ZU WENIG VERLAUF – der Trend erscheint ab etwa 1 Stunde Daten' }); return; }
  const vals = tr.history.concat(tr.projection).map(p => p.d);
  const yLo = Math.min(Math.min(...vals) - .5, mod - 1.5), yHi = Math.max(Math.max(...vals) + .5, mod + 2, st.urgent + .8);
  const both = tr.history.concat(tr.projection.slice(1));
  chart($('trendChart'), {
    label: 'Ampel-Verlauf', xMin: now() - S.trendHours * H, xMax: now() + HORIZON_H * H, yMin: yLo, yMax: yHi,
    ybands: [{ y0: mod, y1: st.urgent, color: C.yellow + '0f' }, { y0: st.urgent, y1: yHi, color: C.red + '0f' }],
    hrules: [{ y: mod, color: C.yellow + '66', dash: '3 3', label: `LÜFTEN HILFT AB ${n(mod)}` }, { y: st.urgent, color: C.red + '66', dash: '3 3', label: `DRINGEND AB ${n(st.urgent)}` }],
    vrules: [{ x: now(), color: C.stroke2, dash: '0', label: 'JETZT' }],
    series: [...colorSegments(tr.history, st, false), ...colorSegments(tr.projection, st, true)],
    marks: last ? [{ x: last.date, y: last.d, color: LEVEL[levelOf(last.d, last.rh, st)].color }] : [],
    tip: x => { const p = nearest(both, x); if (!p) return ''; const l = LEVEL[levelOf(p.d, p.rh, st)]; return `<b>${p.date > now() ? 'TREND ' : ''}${wdt(new Date(p.date))}</b><br><span style="color:${l.color}">Δ ${sg(p.d)} g/m³ · ${n(p.rh, 0)} % rF<br>${l.head}</span>`; },
  });
  $('trendLegend').innerHTML = [2, 1, 0].map(k => `<span><em style="background:${LEVEL[k].color};height:2.5px"></em>${LEVEL[k].head.toUpperCase()}</span>`).join('')
    + `<span><em style="background:repeating-linear-gradient(90deg,${C.dim} 0 4px,transparent 4px 7px)"></em>TREND: ANSTIEG INNENFEUCHTE (LETZTE ${FIT_H} H, OHNE LÜFTUNGSDELLEN) · ROT = Δ ≥ ${n(st.urgent)} ODER RAUMFEUCHTE ≥ ${n(st.rhCritical, 0)} %</span>`;
}

function renderLog() {
  const i = indoor(); if (!i) { $('logMetrics').innerHTML = ''; $('logTable').innerHTML = ''; chart($('logBars'), { series: [], empty: 'Warte auf Bau-Werte' }); return; }
  const ev = i.log, done = ev.filter(e => !e.pending), sum = a => a.reduce((x, e) => x + e.liters, 0);
  const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  const today = done.filter(e => e.start >= +t0), week = done.filter(e => e.start > now() - 7 * 86400e3);
  $('logSub').textContent = `Per Knopf in der Mac-App protokolliert oder am Temperatursturz vermutet · Luftvolumen ${n(i.volume, 0)} m³`;
  $('logMetrics').innerHTML = metric('Wasser heute', n(sum(today), 2), 'L', C.accent) + metric('Wasser 7 T', n(sum(week)), 'L') + metric('Lüftungen 7 T', String(week.length), '×') + metric('Ø je Lüftung', week.length ? n(sum(week) / week.length, 2) : '–', 'L');
  // Wasser pro Tag, 14 Tage: bestätigt unten kräftig, nur vermutet blass darüber
  const days = []; for (let k = 13; k >= 0; k--) { const d = new Date(t0); d.setDate(d.getDate() - k); d.setHours(12); days.push({ x: +d, c: 0, s: 0 }); }
  for (const e of done) { const d = new Date(e.start); d.setHours(12, 0, 0, 0); const b = days.find(x => x.x === +d); if (b) b[e.confirmed ? 'c' : 's'] += e.liters; }
  chart($('logBars'), { label: 'Liter pro Tag', yMin: 0, series: [{ pts: days.map(d => [d.x, 0]), color: 'transparent' }],
    bars: days.flatMap(d => [{ x: d.x, y: d.c, w: 86400e3 }, { x: d.x, y: d.s, y0: d.c, w: 86400e3, op: .3 }]),
    xMin: days[0].x - 43200e3, xMax: days.at(-1).x + 43200e3,
    tip: x => { const d = days.reduce((b, p) => Math.abs(p.x - x) < Math.abs(b.x - x) ? p : b); return `<b>${pad(new Date(d.x).getDate())}.${pad(new Date(d.x).getMonth() + 1)}.</b><br><span style="color:${C.accent}">${n(d.c + d.s, 2)} L</span>${d.s ? ` (davon ${n(d.s, 2)} L vermutet)` : ''}`; } });
  const kind = e => e.kind === 'manual' ? `<td class="k" style="color:${C.vent}">KNOPF</td>` : e.confirmed ? '<td class="k">ERKANNT ✓</td>' : '<td class="k faint">VERMUTET</td>';
  $('logTable').innerHTML = ev.length ? `<div class="logwrap"><table class="log"><tr><th>ZEIT</th><th>ART</th><th>ABS. FEUCHTE</th><th>TEMP</th><th>WASSER</th></tr>${[...ev].reverse().map(e =>
    `<tr title="${e.pending ? 'Warte auf neue Temperatur- und Feuchtemeldung' : `Luftaustausch ${n(e.air, 2)} L + Nachverdunstung ${n(e.evap, 2)} L · rF ${n(e.rhBefore, 0)} → ${n(e.rhAfter, 0)} %${e.estimated ? ' · geschätzt' : ''}${e.kind === 'auto' ? ' · Zeitfenster geschätzt (Sensor meldet verzögert)' : ''}`}">
      <td class="faint">${e.kind === 'auto' ? '~' : ''}${dt(new Date(e.start))}–${tm(new Date(e.end))}</td>${kind(e)}<td>${n(e.ahBefore)}→${e.ahAfter != null ? n(e.ahAfter) : '…'}</td><td class="faint">${n(e.tBefore)}→${e.tAfter != null ? n(e.tAfter) : '…'}</td>
      <td class="w"${e.confirmed ? '' : ' style="opacity:.6"'}>${e.pending ? 'misst …' : (e.estimated ? '~' : '') + n(e.liters, 2) + ' L'}</td></tr>`).join('')}</table></div>`
    : `<p class="faint small">Noch keine Lüftung. In der Mac-App vor dem Lüften „Ich lüfte jetzt“ drücken – Lüftungen ohne Knopf werden am schnellen Temperatursturz vermutet.</p>`;
}

function renderHistory() {
  const ranges = [['24 H', 24], ['3 T', 72], ['7 T', 168], ['14 T', 336]];
  $('histRange').innerHTML = ranges.map(([l, h]) => `<button data-h="${h}" class="${h === S.histHours ? 'on' : ''}">${l}</button>`).join('');
  const i = indoor(); const empty = 'NOCH ZU WENIG DATEN';
  if (!i || i.entries.length < 2) { for (const id of ['hAH', 'hRH', 'hT']) chart($(id), { series: [], empty }); $('histMetrics').innerHTML = ''; return; }
  const start = now() - S.histHours * H, raw = i.entries.filter(e => e.date >= start);
  // lange Zeiträume: 20-min-Mittel (abs. Feuchte aus den stimmigen Werten mitteln)
  let ind = raw;
  if (S.histHours > 72) {
    const m = new Map(); for (const e of raw) { const k = Math.floor(e.date / 1200e3), b = m.get(k) || { t: 0, h: 0, a: 0, n: 0 }; b.t += e.t; b.h += e.h; b.a += e.ah; b.n++; m.set(k, b); }
    ind = [...m.keys()].sort((a, b) => a - b).map(k => { const b = m.get(k); return { date: (k + .5) * 1200e3, t: b.t / b.n, h: b.h / b.n, ah: b.a / b.n }; });
  }
  const outPts = raw.filter(e => e.out != null).map(e => [e.date, e.out]);
  const ev = i.log.filter(e => e.start >= start && !e.pending);
  const bands = ev.map(e => ({ x0: e.start, x1: Math.max(e.end, e.start + 300e3), color: C.vent + (e.confirmed ? '33' : '14') }));
  const vr = ev.map(e => ({ x: e.start, color: e.confirmed ? C.vent : C.faint, dash: '0', label: n(e.liters, 2) + ' L' }));
  // Lücken (z. B. Verbindungsabbruch) nicht überbrücken
  const gap = S.histHours > 72 ? 50 * 60e3 : 20 * 60e3;
  const base = { xMin: start, xMax: now(), bands, tip: x => { const r = nearest(ind, x); return r ? `<b>${dt(new Date(r.date))}</b><br>${n(r.t)} °C · ${n(r.h, 0)} %<br><span style="color:${C.accent}">abs. ${n(r.ah)} g/m³</span>` : ''; } };
  chart($('hAH'), { ...base, label: 'Absolute Feuchte', series: [{ pts: outPts, color: C.out, dash: '4 3', width: 1.2, gap }, { pts: ind.map(r => [r.date, r.ah]), color: C.accent, width: 1.6, gap }], vrules: vr });
  chart($('hRH'), { ...base, label: 'Relative Feuchte', series: [{ pts: ind.map(r => [r.date, r.h]), color: C.text, width: 1.4, gap }], hrules: [{ y: 80, color: C.red + 'aa', dash: '3 3', label: '80 % SCHIMMELGRENZE' }] });
  chart($('hT'), { ...base, label: 'Temperatur', series: [{ pts: ind.map(r => [r.date, r.t]), color: C.text, width: 1.4, gap }] });
  const f = raw[0], l = raw.at(-1);
  $('histMetrics').innerHTML = f && l ? metric('rF min / max', `${n(Math.min(...raw.map(r => r.h)), 0)} / ${n(Math.max(...raw.map(r => r.h)), 0)}`, '%') + metric('Trend rF', sg(l.h - f.h, 0), '%-P') + metric('Trend abs.', sg(l.ah - f.ah), 'g/m³') + metric('Messungen', String(raw.length)) + metric('Lüftungen', String(ev.length), '×') + metric('Wasser raus', n(ev.reduce((a, e) => a + e.liters, 0), 2), 'L', C.accent) : '';
  $('histSub').textContent = `Apple Home, alle 5 min · abs. Feuchte nur aus zusammenpassenden Werten · zuletzt ${i.last ? dt(new Date(i.last)) : '–'}`;
}

function renderStations() {
  const issues = plausibility(), o = outdoorRef(), i = indoor(), st = settings();
  $('srcFilter').innerHTML = [['ALLE', null], ...Object.entries(SRC).map(([k, s]) => [s.code, k])].map(([l, k]) => `<button data-f="${k ?? ''}" class="${S.filter === k ? 'on' : ''}">${l}</button>`).join('');
  const rank = { dwd: 0, osm: 1, sc: 2 };
  const list = S.stations.filter(s => !S.filter || s.src === S.filter).sort((a, b) => rank[a.src] - rank[b.src] || distKm(a.lat, a.lon) - distKm(b.lat, b.lon));
  $('stations').innerHTML = list.map(s => {
    const r = s.latest, iss = issues[s.id], isRef = o?.id === s.id && S.ref !== 'median';
    const d = i ? i.ah - r.ah : null, lv = d != null ? LEVEL[levelOf(d, i.humidity, st)] : null;
    return `<button class="tile${isRef ? ' ref' : ''}${fresh(s) ? '' : ' stale'}" data-id="${esc(s.id)}" title="${esc(SRC[s.src].title)}${iss ? ' – ' + esc(iss.text) : ''}">
      <div class="hd">${SRC[s.src].code}${isRef ? ` <span class="badge" style="color:${C.accent}">REF</span>` : ''}${iss?.kind === 'out' ? ` <span class="badge" style="color:${C.yellow}">AUSREISSER</span>` : ''}<span class="km">${n(distKm(s.lat, s.lon))} km</span></div>
      <div class="nm">${esc(s.name)}</div>
      <div class="vals"><span><b>${n(r.t)}</b><small>°C</small></span><span>${n(r.h, 0)}<small>%</small>${iss?.kind === 'sat' ? `<small style="color:${C.yellow}"> ⚠</small>` : ''}</span><span>${n(r.ah)}<small>g/m³</small></span></div>
      <div class="sub"><span>TP ${n(r.dp)} °C</span>${lv ? `<span><i class="dot" style="background:${lv.color}"></i>Δ ${sg(d)} g/m³</span>` : ''}</div>
      <div class="spark fig" data-spark="${esc(s.id)}"></div>
      <div class="ft"><span>${fresh(s) ? 'MESSUNG ' + tm(new Date(r.date)) : 'VERALTET ' + dt(new Date(r.date))}</span><span>${esc(s.detail)}</span></div></button>`;
  }).join('') || `<p class="faint">Keine Stationen gefunden.</p>`;
  for (const el of document.querySelectorAll('[data-spark]')) {
    const s = S.stations.find(x => x.id === el.dataset.spark); if (!s) continue;
    let pts = s.history.filter(r => r.date > now() - 24 * H); if (pts.length > 120) pts = bucket(pts, 900);
    chart(el, pts.length > 1 ? { bare: true, series: [{ pts: pts.map(r => [r.date, r.ah]), color: C.out + 'd9', width: 1.2 }], xMin: now() - 24 * H, xMax: now() } : { series: [], empty: 'VERLAUF WIRD GESAMMELT' });
  }
}

function renderTips() {
  $('tips').innerHTML = [
    ['Stoßlüften statt Kippen', '5–15 min Fenster ganz auf, am besten quer durchs Haus. Gekippte Fenster tauschen kaum Luft, kühlen aber Laibungen aus.'],
    ['Heizen + Lüften im Wechsel', 'Warme Luft nimmt viel mehr Wasser auf. Aufheizen, Feuchte aufnehmen lassen, dann kräftig querlüften.'],
    ['Kalte Tage sind Trockentage', 'Kalte Winterluft enthält kaum Wasser – selbst bei 95 % rF draußen. Entscheidend ist die absolute Feuchte.'],
    ['Schwül-warm: Fenster zu', 'Warme, feuchte Luft kondensiert an kühlen Wänden und Kellern. Bei Grün lieber Bautrockner laufen lassen.'],
    ['Richtig messen', 'Hygrometer in Raummitte auf ca. 1,5 m, nicht an Außenwand oder direkt nach dem Lüften ablesen.'],
    ['Belagsreife prüfen', 'Vor Parkett/Fliesen: CM-Messung. Zementestrich i. d. R. ≤ 2,0 CM-% (Fußbodenheizung ≤ 1,8 %).'],
  ].map(([t, d]) => `<li><div><b>${esc(t)}</b>${esc(d)}</div></li>`).join('');
}

// Jeder Bereich für sich: ein Fehler in einem Teil legt die übrigen nicht lahm.
function renderAll() { for (const f of [renderHeader, renderHero, renderTrend, renderLog, renderHistory, renderStations, renderModal]) { try { f(); } catch (e) { console.error(f.name, e); } } }

// ───────────────────────── Verlauf-Dialog (außen) ─────────────────────────
const M = { id: null, hours: 48 };
function openStation(id) {
  const o = outdoorRef();
  M.id = id || o?.id || S.stations.find(s => s.src === 'dwd')?.id || S.stations[0]?.id;
  if (!M.id) return;
  $('modal').hidden = false; renderModal(); $('mClose').focus();
}
function closeModal() { $('modal').hidden = true; $('tooltip').hidden = true; }
function renderModal() {
  if ($('modal').hidden) return;
  const s = S.stations.find(x => x.id === M.id); if (!s) return closeModal();
  const i = indoor(), iss = plausibility()[s.id];
  $('mTitle').textContent = 'Verlauf außen · ' + s.name;
  $('mSub').textContent = `${SRC[s.src].title} · ${s.detail} · ${n(distKm(s.lat, s.lon))} km${iss ? ' · ⚠ ' + iss.text : ''}`;
  $('mSel').innerHTML = [...S.stations].sort((a, b) => distKm(a.lat, a.lon) - distKm(b.lat, b.lon))
    .map(x => `<option value="${esc(x.id)}"${x.id === s.id ? ' selected' : ''}>${esc(SRC[x.src].code + ' · ' + x.name)} (${n(distKm(x.lat, x.lon))} km)</option>`).join('');
  $('mRange').innerHTML = [['24 H', 24], ['48 H', 48]].map(([l, h]) => `<button data-h="${h}" class="${h === M.hours ? 'on' : ''}">${l}</button>`).join('');
  const start = now() - M.hours * H; let d = s.history.filter(r => r.date >= start); if (d.length > 300) d = bucket(d, 1200);
  const T = d.map(r => r.t), RH = d.map(r => r.h), A = d.map(r => r.ah);
  $('mMetrics').innerHTML = d.length ? metric('Jetzt', `${n(s.latest.t)} / ${n(s.latest.h, 0)}`, '°C / %') + metric('Temp min / max', `${n(Math.min(...T))} / ${n(Math.max(...T))}`, '°C') + metric('rF min / max', `${n(Math.min(...RH), 0)} / ${n(Math.max(...RH), 0)}`, '%') + metric('Abs. min / max', `${n(Math.min(...A))} / ${n(Math.max(...A))}`, 'g/m³') + metric('Messpunkte', String(d.length)) : '';
  const tip = x => { const r = nearest(d, x); return r ? `<b>${dt(new Date(r.date))}</b><br>${n(r.t)} °C · TP ${n(r.dp)} °C<br>${n(r.h, 0)} % · abs. ${n(r.ah)} g/m³` : ''; };
  const base = { xMin: start, xMax: now(), tip, empty: 'Für diese Station liegt noch kein Verlauf vor.' };
  const gap = 3 * H;
  chart($('mT'), { ...base, label: 'Temperatur', series: d.length > 1 ? [{ pts: d.map(r => [r.date, r.dp]), color: C.dim, dash: '4 3', width: 1, gap }, { pts: d.map(r => [r.date, r.t]), color: C.text, width: 1.4, gap }] : [] });
  chart($('mRH'), { ...base, label: 'Relative Feuchte', yMin: 0, yMax: 100, series: d.length > 1 ? [{ pts: d.map(r => [r.date, r.h]), color: C.text, width: 1.4, gap }] : [] });
  const inPts = i ? i.entries.filter(e => e.date >= start).map(e => [e.date, e.ah]) : [];
  chart($('mAH'), { ...base, label: 'Absolute Feuchte', series: d.length > 1 ? [{ pts: d.map(r => [r.date, r.ah]), color: C.out, width: 1.5, gap }, { pts: inPts, color: C.accent, width: 1.4, gap: 40 * 60e3 }] : [] });
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-hist]'); if (!b) return;
  if (b.dataset.hist === 'out') openStation(); else $('verlauf').scrollIntoView({ behavior: 'smooth' });
});
$('mClose').addEventListener('click', closeModal);
$('modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('modal').hidden) closeModal(); });
$('mSel').addEventListener('change', e => { M.id = e.target.value; renderModal(); });
$('mRange').addEventListener('click', e => { const h = +e.target.dataset.h; if (h) { M.hours = h; renderModal(); } });

// ───────────────────────── Laden ─────────────────────────
let loading = false, loadStarted = 0;
async function refresh() {
  // Wächter: ein hängender Ladevorgang blockiert nach 2 min nicht mehr.
  if (loading && now() - loadStarted < 120e3) return;
  loading = true; loadStarted = now(); $('refresh').disabled = true;
  const jobs = { dwd: loadDWD, osm: loadOSM, sc: loadSC };
  for (const k in jobs) S.status[k] = { state: 'loading' };
  renderHeader();
  let pending = false;
  const redraw = () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; S.updated = now(); renderAll(); }); };
  const gistP = within(loadGist(), 30e3).then(g => { S.gist = g; S.status.home = { state: 'ok' }; redraw(); }).catch(e => { S.status.home = { state: 'err', msg: e.message }; });
  // Jede Quelle ersetzt beim Eintreffen nur ihre eigenen Stationen → Anzeige baut sich schrittweise auf.
  const srcP = Object.entries(jobs).map(([k, fn]) => within(fn(), 90e3).then(l => {
    S.status[k] = { state: 'ok', count: l.length };
    S.stations = S.stations.filter(s => s.src !== k).concat(l); redraw();
  }).catch(e => { S.status[k] = { state: 'err', msg: e.message }; redraw(); }));
  await Promise.allSettled([gistP, ...srcP]);
  S.updated = now();
  renderAll();
  loading = false; $('refresh').disabled = false;
}

$('refresh').addEventListener('click', refresh);
$('refSel').addEventListener('change', e => { S.ref = e.target.value; store.set('ref', S.ref); renderAll(); });
$('trendRange').addEventListener('click', e => { const h = +e.target.dataset.h; if (h) { S.trendHours = h; store.set('trendHours', h); renderTrend(); } });
$('histRange').addEventListener('click', e => { const h = +e.target.dataset.h; if (h) { S.histHours = h; store.set('histHours', h); renderHistory(); } });
$('srcFilter').addEventListener('click', e => { if (!e.target.dataset || !('f' in e.target.dataset)) return; S.filter = e.target.dataset.f || null; renderStations(); });
$('stations').addEventListener('click', e => { const t = e.target.closest('.tile'); if (!t) return; S.ref = t.dataset.id; store.set('ref', S.ref); renderAll(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
// Kiosk-Betrieb (Wand-Tablet): Display wach halten, Seite alle 6 h komplett neu laden (holt auch Code-Updates).
let wake = null;
async function keepAwake() { try { if ('wakeLock' in navigator && !document.hidden) wake = await navigator.wakeLock.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); });
document.addEventListener('click', keepAwake, { once: true });
keepAwake();
// Code-Updates: alle 5 min prüfen, ob eine neue Version veröffentlicht wurde → dann sofort neu laden.
let codeSig = null;
async function checkUpdate() {
  try {
    // index.html trägt die Versionsnummer (app.js?v=…); ändert sie sich, lädt die Seite neu und holt frische Dateien.
    const html = await getText('./?check=' + now(), 15000);
    const sig = (html.match(/app\.js\?v=([\w-]+)/) || [])[1] || html.length;
    if (codeSig && sig !== codeSig) location.reload(); codeSig = sig;
  } catch {}
}
checkUpdate(); setInterval(checkUpdate, 5 * 60e3);
setTimeout(() => location.reload(), 12 * H); // Speicher-Hygiene im Dauerbetrieb

renderTips();
refresh();
setInterval(refresh, 2 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.updated && now() - S.updated > 60e3) refresh(); });
}
