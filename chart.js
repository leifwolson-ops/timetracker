// chart.js — the Chart screen: one day as a Gantt-style chart drawn with SVG.

const LABEL_W = 58;     // visit time labels, left of the chart area
const LEFT_PAD = 8;     // room left of the first hour line, inside the chart area
const RIGHT_PAD = 10;
const MIN_ZOOM = 1, MAX_ZOOM = 12;
const HEADER_H = 22;    // hour labels
const TOP_PAD = 14;     // room above the first row (for Other work before the first visit)
const ROW = 22;         // distance between row centres
const BAR_H = 10;       // bar height
const LINE_H = 16;      // lines stick out above and below the bars
const LINE_W = 3;       // about as wide as a bold lowercase "i"

const COLOR = {
  greyBar: '#d9d9d9', greyLine: '#6f6f6f',
  blueBar: '#c4dcf4', blueLine: '#4a8fd6',     // Rooming
  greenBar: '#bfe5c0', greenLine: '#3c9a45',
  redBar: '#f4c4c4', redLine: '#d04848',
  grid: '#eeeeee', label: '#444', number: '#1a5fb4',
};

const C = { days: [], index: -1, visits: [], log: [], zoom: 1, geom: null };
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(name, attrs, text) {
  const e = document.createElementNS(SVG_NS, name);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
}

// '9:00', '9:00 A' (no AM/PM, to keep the labels narrow)
function shortVisit(time, suffix) {
  const h = Math.floor(time / 60) % 12 || 12;
  return h + ':' + String(time % 60).padStart(2, '0') + (suffix ? ' ' + suffix : '');
}

function keyToTime(key) {
  const [h, m] = key.split(' ')[0].split(':').map(Number);
  return h * 60 + m;
}

function prettyDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

// Minutes since midnight of a timestamp, keeping seconds as a fraction.
function minutesOf(ts) {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

// Group a visit's segment entries into episodes: { act, start, stop } in minutes.
function episodesOf(rows) {
  const byEp = new Map();
  rows.filter(r => r.type === 'Start' || r.type === 'Stop').forEach(r => {
    const e = byEp.get(r.ep) || { act: r.act, start: null, stop: null };
    if (r.type === 'Start') e.start = minutesOf(r.ts); else e.stop = minutesOf(r.ts);
    byEp.set(r.ep, e);
  });
  return [...byEp.values()];
}

async function loadDays() {
  const [visits, log] = await Promise.all([dbGetAll('visits'), dbGetAll('log')]);
  const set = new Set();
  visits.forEach(v => set.add(v.date));
  log.forEach(r => set.add(r.date));
  C.days = [...set].sort();
}

async function draw() {
  const date = C.days[C.index];
  document.getElementById('dayLabel').textContent = date ? prettyDate(date) : 'No days yet';
  document.getElementById('prevDay').disabled = C.index <= 0;
  document.getElementById('nextDay').disabled = C.index < 0 || C.index >= C.days.length - 1;

  C.visits = date ? await visitsForDate(date) : [];
  C.log = date ? await logForDate(date) : [];
  render();
}

// Draw the loaded day at the current zoom.
function render() {
  const header = document.getElementById('hourHeader');
  const labels = document.getElementById('labels');
  const body = document.getElementById('chartBody');
  header.innerHTML = '';
  labels.innerHTML = '';
  body.innerHTML = '';
  const visits = C.visits;
  const log = C.log;

  // Rows: the day's visits, plus any visit times that have entries but are no
  // longer in the visit list (so nothing logged is hidden).
  const rows = visits.map(v => ({ key: visitKey(v.time, v.suffix), time: v.time, suffix: v.suffix, duration: v.duration }));
  const known = new Set(rows.map(r => r.key));
  [...new Set(log.map(r => r.visit))].filter(k => k !== OTHER && !known.has(k)).forEach(k => {
    rows.push({ key: k, time: keyToTime(k), suffix: k.split(' ')[1] || '', duration: 0 });
  });
  rows.sort((a, b) => a.time - b.time || a.suffix.localeCompare(b.suffix));

  const hasData = rows.length || log.length;
  document.getElementById('emptyNote').hidden = !!hasData;
  document.getElementById('chartGrid').hidden = !hasData;
  if (!hasData) { document.getElementById('commentsTable').hidden = true; C.geom = null; return; }

  // Time span: from the day's earliest event to its latest.
  const times = [];
  rows.forEach(r => { times.push(r.time); if (r.duration) times.push(r.time + r.duration); });
  log.forEach(r => times.push(minutesOf(r.ts)));
  let t0 = Math.floor(Math.min(...times) / 10) * 10;
  let t1 = Math.ceil(Math.max(...times) / 10) * 10;
  if (t1 - t0 < 60) t1 = t0 + 60;

  // At zoom 1 the whole day fits the screen; zooming in widens it and it scrolls sideways.
  const viewW = Math.max(260, document.getElementById('chartScroll').clientWidth);
  const plotW = (viewW - LABEL_W - LEFT_PAD - RIGHT_PAD) * C.zoom;
  const width = LEFT_PAD + plotW + RIGHT_PAD;
  const x = m => LEFT_PAD + (m - t0) * plotW / (t1 - t0);
  C.geom = { t0, t1, plotW };
  const rowY = i => TOP_PAD + ROW / 2 + i * ROW;
  const height = TOP_PAD + rows.length * ROW + TOP_PAD;

  // ----- Hour header (stays put while scrolling) and gridlines -----
  header.setAttribute('width', width);
  header.setAttribute('height', HEADER_H);
  body.setAttribute('width', width);
  body.setAttribute('height', height);
  labels.setAttribute('width', LABEL_W);
  labels.setAttribute('height', height);
  const gridLayer = el('g');
  const barLayer = el('g');
  const lineLayer = el('g');
  const numberLayer = el('g');
  body.append(gridLayer, barLayer, lineLayer, numberLayer);

  // Hour lines; when zoomed in far enough, faint quarter-hour lines and labels too.
  const pxPerHour = plotW / (t1 - t0) * 60;
  const step = pxPerHour >= 240 ? 15 : pxPerHour >= 120 ? 30 : 60;
  for (let m = Math.ceil(t0 / step) * step; m <= t1; m += step) {
    const hx = x(m);
    const onHour = m % 60 === 0;
    const label = (Math.floor(m / 60) % 12 || 12) + (onHour ? '' : ':' + String(m % 60).padStart(2, '0'));
    header.append(el('text', { x: hx, y: HEADER_H - 6, 'text-anchor': 'middle', 'font-size': onHour ? 12 : 10,
      fill: onHour ? COLOR.label : '#999' }, label));
    gridLayer.append(el('line', { x1: hx, x2: hx, y1: 0, y2: height, stroke: onHour ? COLOR.grid : '#f6f6f6', 'stroke-width': 1 }));
  }

  // ----- Visit labels -----
  rows.forEach((r, i) => {
    labels.append(el('text', { x: LABEL_W - 8, y: rowY(i) + 4, 'text-anchor': 'end', 'font-size': 12, fill: COLOR.label },
      shortVisit(r.time, r.suffix)));
  });

  const bar = (a, b, y, fill) => {
    if (b <= a) b = a + 0.5;
    barLayer.append(el('rect', { x: x(a), y: y - BAR_H / 2, width: Math.max(1, x(b) - x(a)), height: BAR_H, fill, rx: 1.5 }));
  };
  const line = (m, y, color) => {
    lineLayer.append(el('rect', { x: x(m) - LINE_W / 2, y: y - LINE_H / 2, width: LINE_W, height: LINE_H, fill: color }));
  };

  // Draw one episode. slotEnd is when the visit's slot ends (null for Other work).
  function drawEpisode(e, y, slotEnd) {
    const isInRoom = e.act === 'inroom';
    const isRooming = e.act === 'rooming';
    const late = m => isInRoom && slotEnd != null && m > slotEnd;
    if (e.start != null && e.stop != null) {
      const a = Math.min(e.start, e.stop), b = Math.max(e.start, e.stop);
      if (isRooming) bar(a, b, y, COLOR.blueBar);
      else if (!isInRoom) bar(a, b, y, COLOR.greyBar);
      else if (slotEnd == null || b <= slotEnd) bar(a, b, y, COLOR.greenBar);
      else if (a >= slotEnd) bar(a, b, y, COLOR.redBar);
      else { bar(a, slotEnd, y, COLOR.greenBar); bar(slotEnd, b, y, COLOR.redBar); }
    } else {
      // Only a start or only a stop: a line in the colour its bar would have been.
      const m = e.start != null ? e.start : e.stop;
      line(m, y, isRooming ? COLOR.blueLine : !isInRoom ? COLOR.greyLine : late(m) ? COLOR.redLine : COLOR.greenLine);
    }
  }

  // ----- Comments, numbered through the day in time order -----
  const comments = log.filter(r => r.act === 'comment').sort((a, b) => a.ts - b.ts);
  const commentNo = new Map(comments.map((c, i) => [c.id, i + 1]));
  const number = (m, y, n) => {
    numberLayer.append(el('text', {
      x: x(m), y: y + 4, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: COLOR.number,
      stroke: '#fff', 'stroke-width': 3, 'paint-order': 'stroke',
    }, String(n)));
  };

  // ----- Visit rows -----
  rows.forEach((r, i) => {
    const y = rowY(i);
    const slotEnd = r.duration ? r.time + r.duration : null;
    const entries = log.filter(e => e.visit === r.key);
    episodesOf(entries).forEach(e => drawEpisode(e, y, slotEnd));
    line(r.time, y, COLOR.greyLine);   // scheduled start
    // Scheduled end (time + duration): a thin grey line, so it can't be mistaken for an event.
    if (slotEnd != null) {
      lineLayer.append(el('rect', { x: x(slotEnd) - 0.75, y: y - LINE_H / 2, width: 1.5, height: LINE_H, fill: COLOR.greyLine }));
    }
    entries.filter(e => e.act === 'arrived').forEach(e => {
      const m = minutesOf(e.ts);
      line(m, y, m > r.time ? COLOR.redLine : COLOR.greyLine);
    });
    entries.filter(e => e.act === 'comment').forEach(e => number(minutesOf(e.ts), y, commentNo.get(e.id)));
  });

  // ----- Other work: between the visits it falls between, by start time -----
  // It straddles the boundary between those two rows instead of adding a row.
  const otherY = m => {
    let k = -1;   // index of the last visit starting at or before m
    rows.forEach((r, i) => { if (r.time <= m) k = i; });
    return TOP_PAD + (k + 1) * ROW;
  };
  const other = log.filter(e => e.visit === OTHER);
  episodesOf(other).forEach(e => {
    const startM = e.start != null ? e.start : e.stop;
    drawEpisode(e, otherY(startM), null);
  });
  other.filter(e => e.act === 'comment').forEach(e => {
    const m = minutesOf(e.ts);
    number(m, otherY(m), commentNo.get(e.id));
  });
  other.filter(e => e.act === 'arrived').forEach(e => line(minutesOf(e.ts), otherY(minutesOf(e.ts)), COLOR.greyLine));

  // ----- Comment table -----
  const tb = document.getElementById('commentRows');
  tb.innerHTML = '';
  comments.forEach(c => {
    const tr = document.createElement('tr');
    [String(commentNo.get(c.id)), visitLabel(c.visit), c.comment].forEach(v => {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    });
    tb.append(tr);
  });
  document.getElementById('commentsTable').hidden = !comments.length;
}

// ---------- Zoom ----------
// Change the zoom, keeping the time under anchorX (px from the scroller's left edge) in place.
function setZoom(z, anchorX) {
  z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
  const scroller = document.getElementById('chartScroll');
  const g = C.geom;
  if (anchorX == null) anchorX = LABEL_W + (scroller.clientWidth - LABEL_W) / 2;
  let tAnchor = null;
  if (g) tAnchor = g.t0 + (scroller.scrollLeft + anchorX - LABEL_W - LEFT_PAD) / g.plotW * (g.t1 - g.t0);
  C.zoom = z;
  localStorage.setItem('chartZoom', String(z));
  document.getElementById('zoom').value = String(z);
  render();
  if (tAnchor != null && C.geom) {
    const ng = C.geom;
    scroller.scrollLeft = (tAnchor - ng.t0) / (ng.t1 - ng.t0) * ng.plotW + LEFT_PAD + LABEL_W - anchorX;
  }
}

function wireZoom() {
  const scroller = document.getElementById('chartScroll');
  const slider = document.getElementById('zoom');
  slider.min = MIN_ZOOM;
  slider.max = MAX_ZOOM;
  slider.value = String(C.zoom);
  slider.addEventListener('input', () => setZoom(parseFloat(slider.value)));
  document.getElementById('zoomOut').addEventListener('click', () => setZoom(C.zoom / 1.5));
  document.getElementById('zoomIn').addEventListener('click', () => setZoom(C.zoom * 1.5));

  // Pinch with two fingers on a touchscreen.
  let pinch = null, frame = 0;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroller.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      const left = scroller.getBoundingClientRect().left;
      pinch = { d0: dist(e.touches), z0: C.zoom, ax: (e.touches[0].clientX + e.touches[1].clientX) / 2 - left };
    }
  }, { passive: true });
  scroller.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const z = pinch.z0 * dist(e.touches) / pinch.d0;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => setZoom(z, pinch && pinch.ax));
  }, { passive: false });
  scroller.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; });
  // Safari's own page-zoom gesture would fight the chart's.
  scroller.addEventListener('gesturestart', e => e.preventDefault());

  // Trackpad pinch or Ctrl + mouse wheel on a computer.
  scroller.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const left = scroller.getBoundingClientRect().left;
    setZoom(C.zoom * Math.exp(-e.deltaY * 0.01), e.clientX - left);
  }, { passive: false });
}

function go(delta) {
  const i = C.index + delta;
  if (i < 0 || i >= C.days.length) return;
  C.index = i;
  draw();
}

async function init() {
  await openDB();
  await loadDays();
  const want = trackingDate();
  C.index = C.days.indexOf(want);
  if (C.index < 0) C.index = C.days.length - 1;
  document.getElementById('prevDay').addEventListener('click', () => go(-1));
  document.getElementById('nextDay').addEventListener('click', () => go(1));
  C.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, parseFloat(localStorage.getItem('chartZoom')) || 1));
  wireZoom();
  let t = null;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(render, 150); });
  await draw();
}

init().catch(err => { console.error(err); toast('Could not open the database: ' + err.message); });
