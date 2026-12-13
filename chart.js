// chart.js — the Chart screen: one day as a Gantt-style chart drawn with SVG.

const LABEL_W = 58;     // visit time labels, left of the chart area
const RIGHT_PAD = 10;
const HEADER_H = 22;    // hour labels
const TOP_PAD = 14;     // room above the first row (for Other work before the first visit)
const ROW = 22;         // distance between row centres
const BAR_H = 10;       // bar height
const LINE_H = 16;      // lines stick out above and below the bars
const LINE_W = 3;       // about as wide as a bold lowercase "i"

const COLOR = {
  greyBar: '#d9d9d9', greyLine: '#6f6f6f',
  greenBar: '#bfe5c0', greenLine: '#3c9a45',
  redBar: '#f4c4c4', redLine: '#d04848',
  grid: '#eeeeee', label: '#444', number: '#1a5fb4',
};

const C = { days: [], index: -1 };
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

  const header = document.getElementById('hourHeader');
  const body = document.getElementById('chartBody');
  header.innerHTML = '';
  body.innerHTML = '';
  const visits = date ? await visitsForDate(date) : [];
  const log = date ? await logForDate(date) : [];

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
  if (!hasData) { document.getElementById('commentsTable').hidden = true; return; }

  // Time span: from the day's earliest event to its latest.
  const times = [];
  rows.forEach(r => { times.push(r.time); if (r.duration) times.push(r.time + r.duration); });
  log.forEach(r => times.push(minutesOf(r.ts)));
  let t0 = Math.floor(Math.min(...times) / 10) * 10;
  let t1 = Math.ceil(Math.max(...times) / 10) * 10;
  if (t1 - t0 < 60) t1 = t0 + 60;

  const width = Math.max(260, document.getElementById('chartScroll').clientWidth);
  const plotW = width - LABEL_W - RIGHT_PAD;
  const x = m => LABEL_W + (m - t0) * plotW / (t1 - t0);
  const rowY = i => TOP_PAD + ROW / 2 + i * ROW;
  const height = TOP_PAD + rows.length * ROW + TOP_PAD;

  // ----- Hour header (stays put while scrolling) and gridlines -----
  header.setAttribute('width', width);
  header.setAttribute('height', HEADER_H);
  body.setAttribute('width', width);
  body.setAttribute('height', height);
  const gridLayer = el('g');
  const barLayer = el('g');
  const lineLayer = el('g');
  const numberLayer = el('g');
  body.append(gridLayer, barLayer, lineLayer, numberLayer);

  for (let h = Math.ceil(t0 / 60) * 60; h <= t1; h += 60) {
    const hx = x(h);
    const label = String(Math.floor(h / 60) % 12 || 12);
    header.append(el('text', { x: hx, y: HEADER_H - 6, 'text-anchor': 'middle', 'font-size': 12, fill: COLOR.label }, label));
    gridLayer.append(el('line', { x1: hx, x2: hx, y1: 0, y2: height, stroke: COLOR.grid, 'stroke-width': 1 }));
  }

  // ----- Visit labels -----
  rows.forEach((r, i) => {
    body.append(el('text', { x: LABEL_W - 8, y: rowY(i) + 4, 'text-anchor': 'end', 'font-size': 12, fill: COLOR.label },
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
    const late = m => isInRoom && slotEnd != null && m > slotEnd;
    if (e.start != null && e.stop != null) {
      const a = Math.min(e.start, e.stop), b = Math.max(e.start, e.stop);
      if (!isInRoom) bar(a, b, y, COLOR.greyBar);
      else if (slotEnd == null || b <= slotEnd) bar(a, b, y, COLOR.greenBar);
      else if (a >= slotEnd) bar(a, b, y, COLOR.redBar);
      else { bar(a, slotEnd, y, COLOR.greenBar); bar(slotEnd, b, y, COLOR.redBar); }
    } else {
      // Only a start or only a stop: a line in the colour its bar would have been.
      const m = e.start != null ? e.start : e.stop;
      line(m, y, !isInRoom ? COLOR.greyLine : late(m) ? COLOR.redLine : COLOR.greenLine);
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
  let t = null;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(draw, 150); });
  await draw();
}

init().catch(err => { console.error(err); toast('Could not open the database: ' + err.message); });
