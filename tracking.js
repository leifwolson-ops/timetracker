// tracking.js — the Tracking screen.

const SAVE_PAUSE_MS = 2000;   // a pause this long after typing saves the box
const FEED_ROWS = 10;         // rows shown in the log feed

const S = {
  date: null,          // 'YYYY-MM-DD' of the visit list being tracked
  visits: [],          // visits for S.date, sorted
  activeId: 'other',   // visit id, or 'other'
  dayLog: new Map(),   // id -> log entry, for S.date
  shown: {},           // act -> index of the episode / comment being shown (null = latest)
  draft: null,         // { ts } — a comment whose time is set but has no text yet
  customLabel: 'Custom',
  queue: Promise.resolve(),
};

const $ = id => document.getElementById(id);

// Run database changes one at a time, in order.
function enqueue(fn) {
  S.queue = S.queue.then(fn).catch(err => { console.error(err); toast('Could not save: ' + err.message); });
  return S.queue;
}

let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}

// ---------- Date ----------
function initialDate() {
  const today = dateKey();
  try {
    const saved = JSON.parse(localStorage.getItem('trackingDate') || 'null');
    // Keep a date the user picked today; a new day starts on today's date.
    if (saved && saved.date && saved.setOn === today) return saved.date;
  } catch (e) { /* ignore */ }
  return today;
}

function saveDate() {
  localStorage.setItem('trackingDate', JSON.stringify({ date: S.date, setOn: dateKey() }));
}

// ---------- Active visit ----------
function activeVisit() { return S.visits.find(v => v.id === S.activeId) || null; }
function activeKey() {
  const v = activeVisit();
  return v ? visitKey(v.time, v.suffix) : OTHER;
}

function setActive(id) {
  if (S.activeId === id) return;
  S.activeId = id;
  S.shown = {};
  S.draft = null;
  S.customLabel = customLabelFor(activeKey());
  localStorage.setItem('activeVisit', JSON.stringify({ date: S.date, id }));
  markActive();
  renderActions(true);
}

// The Custom label box shows the label most recently entered for this visit.
function customLabelFor(key) {
  try {
    const saved = JSON.parse(localStorage.getItem('customLabels') || '{}');
    if (saved.date === S.date && saved.labels && saved.labels[key]) return saved.labels[key];
  } catch (e) { /* ignore */ }
  const recs = rowsFor(key).filter(r => r.act === 'custom').sort((a, b) => b.mod - a.mod);
  return recs.length ? recs[0].action : 'Custom';
}

function rememberCustomLabel(label) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('customLabels') || '{}'); } catch (e) { /* ignore */ }
  if (saved.date !== S.date) saved = { date: S.date, labels: {} };
  saved.labels[activeKey()] = label;
  localStorage.setItem('customLabels', JSON.stringify(saved));
}

// Highlight the active visit without rebuilding the list (so a focused box stays focused).
function markActive() {
  $('otherRow').classList.toggle('active', S.activeId === 'other');
  document.querySelectorAll('#visitList .visit').forEach(row =>
    row.classList.toggle('active', row.dataset.id === String(S.activeId)));
}

// ---------- Reading the active visit's entries ----------
function rowsFor(key) { return [...S.dayLog.values()].filter(r => r.visit === key); }

function episodes(act, key) {
  const byEp = new Map();
  rowsFor(key || activeKey()).filter(r => r.act === act).forEach(r => {
    const e = byEp.get(r.ep) || { ep: r.ep, start: null, stop: null };
    if (r.type === 'Start') e.start = r; else if (r.type === 'Stop') e.stop = r;
    byEp.set(r.ep, e);
  });
  const t = e => (e.start || e.stop).ts;
  return [...byEp.values()].sort((a, b) => t(a) - t(b) || (a.start ? a.start.id : 0) - (b.start ? b.start.id : 0));
}

function singles(act) {
  return rowsFor(activeKey()).filter(r => r.act === act).sort((a, b) => a.ts - b.ts || a.id - b.id);
}

function isRunning(e) { return !!(e && e.start && !e.stop); }

// The most recent episode that has a Start but no Stop, if any.
function runningEpisode(eps) {
  for (let i = eps.length - 1; i >= 0; i--) if (isRunning(eps[i])) return eps[i];
  return null;
}

function shownIndex(act, count) {
  const i = S.shown[act];
  return i == null || i >= count ? count - 1 : Math.max(0, i);
}

function shownEpisode(act) {
  const eps = episodes(act);
  return eps.length ? eps[shownIndex(act, eps.length)] : null;
}

// Comments plus the unsaved draft, in time order.
function commentList() {
  const list = singles('comment');
  if (S.draft) list.push({ draft: true, ts: S.draft.ts, comment: '' });
  return list;
}
function shownComment() {
  const list = commentList();
  return list.length ? list[shownIndex('comment', list.length)] : null;
}

function actionDef(act) { return ACTIONS.find(a => a.key === act); }

// Show the episode with this id in its action row.
function showEpisode(act, ep) {
  const eps = episodes(act);
  const i = eps.findIndex(e => e.ep === ep);
  S.shown[act] = i < 0 || i === eps.length - 1 ? null : i;
}

// ---------- Writing ----------
function newEntry(act, type, ts, extra) {
  const label = act === 'custom' ? (S.customLabel || 'Custom') : actionDef(act).label;
  return Object.assign({ date: S.date, visit: activeKey(), act, action: label, type, ts, comment: '' }, extra || {});
}

function newEp() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

async function put(rec) { await logPut(rec); }   // the change listener updates the screen
async function del(rec) { await logDelete(rec); }

// Segment button: stop if running, otherwise stop this visit's running segment and start this one.
async function segmentButton(act) {
  const now = tsNowOn(S.date);
  const run = runningEpisode(episodes(act));
  let ep;
  if (run) {
    ep = run.ep;
    await put(newEntry(act, 'Stop', now, { ep, action: run.start.action }));
  } else {
    // Starting a segment stops this visit's running segment. Custom is independent:
    // it neither stops the others nor is stopped by them.
    for (const a of ACTIONS) {
      if (act === 'custom') break;
      if (a.kind !== 'segment' || a.key === act || a.key === 'custom') continue;
      const r = runningEpisode(episodes(a.key));
      if (r) await put(newEntry(a.key, 'Stop', now, { ep: r.ep, action: r.start.action }));
    }
    ep = newEp();
    await put(newEntry(act, 'Start', now, { ep }));
  }
  showEpisode(act, ep);
  renderActions();
}

// Write a time into a box's slot. ts = null deletes the entry.
async function writeTime(act, field, ts) {
  const def = actionDef(act);
  if (def.kind === 'segment') {
    const e = shownEpisode(act);
    const rec = e && (field === 'start' ? e.start : e.stop);
    if (rec) {
      if (ts == null) await del(rec);
      else { rec.ts = ts; await put(rec); }
    } else if (ts != null) {
      const type = field === 'start' ? 'Start' : 'Stop';
      const ep = e ? e.ep : newEp();
      const other = e && (e.start || e.stop);
      const extra = { ep };
      if (other) extra.action = other.action;
      await put(newEntry(act, type, ts, extra));
      showEpisode(act, ep);
    }
    if (rec && ts != null) showEpisode(act, rec.ep);   // keep showing it if its time order changed
  } else if (act === 'arrived') {
    const list = singles('arrived');
    const rec = list[list.length - 1];
    if (rec) {
      if (ts == null) await del(rec);
      else { rec.ts = ts; await put(rec); }
    } else if (ts != null) {
      await put(newEntry('arrived', 'Single', ts));
    }
  } else if (act === 'comment') {
    const c = shownComment();
    if (ts == null) return;            // a comment needs a time; clearing the text deletes it
    if (!c) { S.draft = { ts }; S.shown.comment = null; }
    else if (c.draft) S.draft.ts = ts;
    else { c.ts = ts; await put(c); }
  }
  renderActions();
}

async function writeComment(text) {
  text = text.trim();
  const c = shownComment();
  if (!c) {
    if (text) await put(newEntry('comment', 'Single', tsNowOn(S.date), { comment: text }));
  } else if (c.draft) {
    if (text) {
      const ts = S.draft.ts;
      S.draft = null;
      await put(newEntry('comment', 'Single', ts, { comment: text }));
      S.shown.comment = null;
    }
  } else if (!text) {
    await del(c);
  } else if (text !== c.comment) {
    c.comment = text;
    await put(c);
  }
  renderActions();
}

function commentButton() {
  const c = shownComment();
  if (!(c && c.draft)) S.draft = { ts: tsNowOn(S.date) };
  else S.draft.ts = tsNowOn(S.date);
  S.shown.comment = null;
  renderActions();
  const box = document.querySelector('.arow.comment .ctext');
  box.focus();
}

async function renameCustom(label) {
  label = label.trim() || 'Custom';
  S.customLabel = label;
  rememberCustomLabel(label);
  const e = shownEpisode('custom');
  if (e) {
    for (const r of [e.start, e.stop]) {
      if (r && r.action !== label) { r.action = label; await put(r); }
    }
  }
  renderActions();
}

// ---------- Textbox behaviour ----------
// opts.onEmptyTap(): value to put in an empty box when tapped (or null to leave it empty)
// opts.onSave(text): called when the text changed and the box is saved
function wireBox(input, opts) {
  let timer = null;
  let selectOnMouseUp = false;

  input.addEventListener('focus', () => {
    if (opts.onFocus) opts.onFocus();
    if (!input.value && opts.onEmptyTap) {
      const v = opts.onEmptyTap();
      if (v != null) input.value = v;
    }
    input.dataset.orig = input.value;
    selectOnMouseUp = true;
    input.select();
    const v0 = input.value;
    setTimeout(() => { if (input.value === v0) input.setSelectionRange(0, input.value.length); }, 0);
  });
  // Stop the click that focused the box from collapsing the selection.
  input.addEventListener('mouseup', e => { if (selectOnMouseUp) { e.preventDefault(); selectOnMouseUp = false; } });
  input.addEventListener('input', () => {
    selectOnMouseUp = false;
    input.classList.remove('bad');
    clearTimeout(timer);
    timer = setTimeout(() => input.blur(), SAVE_PAUSE_MS);
  });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
  input.addEventListener('blur', () => {
    clearTimeout(timer);
    if (input.value !== input.dataset.orig) {
      const text = input.value;
      input.dataset.orig = text;
      opts.onSave(text);
    }
  });
}

// A time box: empty tap logs now; typed text is parsed; clearing deletes.
function wireTimeBox(input, act, field) {
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('autocomplete', 'off');
  wireBox(input, {
    onEmptyTap: () => {
      const ts = tsNowOn(S.date);
      enqueue(() => writeTime(act, field, ts));
      return formatDigits(tsMinutes(ts));
    },
    onSave: text => {
      if (!text.trim()) { enqueue(() => writeTime(act, field, null)); return; }
      const m = parseTime(text);
      if (m == null) {
        input.classList.add('bad');
        toast('Not a valid time: ' + text);
        renderActions(true);
        return;
      }
      enqueue(() => writeTime(act, field, tsFor(S.date, m)));
    },
  });
}

// ---------- Building the action rows ----------
function buildActions() {
  const box = $('actions');
  box.innerHTML = '';
  for (const a of ACTIONS) {
    const row = document.createElement('div');
    row.className = 'arow' + (a.kind === 'single' ? ' single' : '') + (a.key === 'comment' ? ' comment' : '');
    row.dataset.act = a.key;

    if (a.key === 'custom') {
      const cell = document.createElement('div');
      cell.className = 'custom-cell';
      const lab = document.createElement('input');
      lab.className = 'clabel';
      lab.value = 'Custom';
      lab.setAttribute('aria-label', 'Custom label');
      wireBox(lab, { onSave: text => enqueue(() => renameCustom(text)) });
      const btn = document.createElement('button');
      btn.className = 'abtn';
      btn.type = 'button';
      btn.textContent = '▶';
      btn.title = 'Start or stop the custom segment';
      btn.addEventListener('click', () => {
        S.customLabel = lab.value.trim() || 'Custom';
        rememberCustomLabel(S.customLabel);
        enqueue(() => segmentButton('custom'));
      });
      cell.append(lab, btn);
      row.append(cell);
    } else {
      const btn = document.createElement('button');
      btn.className = 'abtn';
      btn.type = 'button';
      btn.textContent = a.label;
      row.append(btn);
      if (a.key === 'comment') btn.addEventListener('click', commentButton);
      else if (a.kind === 'segment') btn.addEventListener('click', () => enqueue(() => segmentButton(a.key)));
      // Arrived: tapping the button does exactly what tapping its box does.
      else btn.addEventListener('click', () => row.querySelector('.tbox').focus());
    }

    const fields = a.kind === 'segment' ? ['start', 'stop'] : ['single'];
    for (const f of fields) {
      const inp = document.createElement('input');
      inp.className = 'tbox';
      inp.dataset.field = f;
      inp.setAttribute('aria-label', a.label + ' ' + f);
      wireTimeBox(inp, a.key, f);
      row.append(inp);
    }

    if (a.key === 'comment') {
      const txt = document.createElement('input');
      txt.className = 'ctext';
      txt.placeholder = 'comment';
      txt.setAttribute('aria-label', 'Comment text');
      wireBox(txt, {
        onFocus: () => { if (!shownComment()) { S.draft = { ts: tsNowOn(S.date) }; renderActions(); } },
        onSave: text => enqueue(() => writeComment(text)),
      });
      row.append(txt);
    }

    const arrows = document.createElement('div');
    arrows.className = 'arrows';
    row.append(arrows);
    box.append(row);
  }
}

function setBox(input, value, force) {
  if (!force && document.activeElement === input) return;  // don't disturb typing
  input.value = value;
  input.dataset.orig = value;
  input.classList.remove('bad');
}

function renderArrows(row, act, count) {
  const arrows = row.querySelector('.arrows');
  arrows.innerHTML = '';
  if (count < 2) return;
  const idx = shownIndex(act, count);
  const prev = document.createElement('button');
  prev.type = 'button';
  prev.textContent = '‹';
  prev.disabled = idx === 0;
  prev.addEventListener('click', () => { S.shown[act] = idx - 1; renderActions(); });
  const n = document.createElement('span');
  n.className = 'epn';
  n.textContent = (idx + 1) + '/' + count;
  const next = document.createElement('button');
  next.type = 'button';
  next.textContent = '›';
  next.disabled = idx === count - 1;
  next.addEventListener('click', () => { S.shown[act] = idx + 1 >= count - 1 ? null : idx + 1; renderActions(); });
  arrows.append(prev, n, next);
}

function renderActions(force) {
  const fmt = r => (r ? formatDigits(tsMinutes(r.ts)) : '');
  for (const a of ACTIONS) {
    const row = document.querySelector(`.arow[data-act="${a.key}"]`);
    if (a.kind === 'segment') {
      const eps = episodes(a.key);
      const e = eps.length ? eps[shownIndex(a.key, eps.length)] : null;
      setBox(row.querySelector('[data-field="start"]'), fmt(e && e.start), force);
      setBox(row.querySelector('[data-field="stop"]'), fmt(e && e.stop), force);
      row.querySelector('.abtn').classList.toggle('on', !!runningEpisode(eps));
      renderArrows(row, a.key, eps.length);
      if (a.key === 'custom') {
        const label = e ? (e.start || e.stop).action : S.customLabel;
        setBox(row.querySelector('.clabel'), label, force);
      }
    } else if (a.key === 'arrived') {
      const list = singles('arrived');
      setBox(row.querySelector('.tbox'), fmt(list[list.length - 1]), force);
    } else if (a.key === 'comment') {
      const list = commentList();
      const c = list.length ? list[shownIndex('comment', list.length)] : null;
      setBox(row.querySelector('.tbox'), c ? formatDigits(tsMinutes(c.ts)) : '', force);
      setBox(row.querySelector('.ctext'), c ? c.comment : '', force);
      renderArrows(row, 'comment', list.length);
    }
  }
  renderRunningDots();
}

// ---------- Visit list ----------
function renderVisits() {
  const list = $('visitList');
  list.innerHTML = '';
  $('otherRow').classList.toggle('active', S.activeId === 'other');
  let prevEnd = null;
  S.visits.forEach(v => {
    const row = document.createElement('div');
    row.className = 'visit' + (v.id === S.activeId ? ' active' : '') +
      (prevEnd != null && v.time > prevEnd ? ' gap' : '');
    row.dataset.id = v.id;
    prevEnd = Math.max(prevEnd || 0, v.time + v.duration);

    const t = document.createElement('input');
    t.className = 'vtime';
    t.value = formatDigits(v.time);
    t.setAttribute('inputmode', 'numeric');
    t.setAttribute('aria-label', 'Visit time');
    wireBox(t, {
      onFocus: () => enqueue(() => setActive(v.id)),
      onSave: text => enqueue(() => changeVisitTime(v.id, text)),
    });

    const suf = document.createElement('span');
    suf.className = 'vsuf';
    suf.textContent = v.suffix || '';

    const d = document.createElement('input');
    d.className = 'vdur';
    d.value = String(v.duration);
    d.setAttribute('inputmode', 'numeric');
    d.setAttribute('aria-label', 'Duration in minutes');
    wireBox(d, {
      onFocus: () => enqueue(() => setActive(v.id)),
      onSave: text => enqueue(() => changeVisitDuration(v.id, text)),
    });

    const dot = document.createElement('span');
    dot.className = 'running';
    dot.hidden = true;

    row.append(t, suf, d, dot);
    row.addEventListener('click', () => enqueue(() => setActive(v.id)));
    list.append(row);
  });
  renderRunningDots();
}

// A small green dot marks visits that have a segment still running.
function renderRunningDots() {
  document.querySelectorAll('#visitList .visit').forEach(row => {
    const v = S.visits.find(x => String(x.id) === row.dataset.id);
    if (!v) return;
    const key = visitKey(v.time, v.suffix);
    const running = ACTIONS.some(a => {
      if (a.kind !== 'segment') return false;
      return !!runningEpisode(episodes(a.key, key));
    });
    row.querySelector('.running').hidden = !running;
  });
}

async function changeVisitTime(id, text) {
  const v = S.visits.find(x => x.id === id);
  if (!v) return;
  const oldKey = visitKey(v.time, v.suffix);
  if (!text.trim()) {
    // Clearing the time removes the visit, but only if nothing is logged against it.
    if (rowsFor(oldKey).length) { toast('This visit has logged entries, so it was not removed.'); renderVisits(); return; }
    await dbDelete('visits', id);
    if (S.activeId === id) S.activeId = 'other';
    await reloadVisits({});
    renderActions();
    return;
  }
  const m = parseTime(text);
  if (m == null) { toast('Not a valid time: ' + text); renderVisits(); return; }
  if (m === v.time) { renderVisits(); return; }
  v.time = m;
  await dbPut('visits', v);
  await reloadVisits({ [id]: oldKey });
  renderActions();
}

async function changeVisitDuration(id, text) {
  const v = S.visits.find(x => x.id === id);
  if (!v) return;
  const n = parseInt(text, 10);
  if (!(n > 0 && n <= 600)) { toast('Duration must be 1–600 minutes'); renderVisits(); return; }
  v.duration = n;
  await dbPut('visits', v);
  renderVisits();
}

async function addVisit() {
  const last = S.visits[S.visits.length - 1];
  const time = last ? Math.min(last.time + last.duration, 23 * 60 + 50) : 8 * 60;
  const duration = last ? last.duration : 20;
  const v = await dbPut('visits', { date: S.date, time, suffix: '', duration });
  await reloadVisits({});
  S.activeId = null;
  setActive(v.id);
  const input = document.querySelector(`#visitList .visit[data-id="${v.id}"] .vtime`);
  if (input) { input.scrollIntoView({ block: 'nearest' }); input.focus(); }
}

async function reloadVisits(oldKeysById) {
  S.visits = await normalizeVisits(S.date, oldKeysById);
  renderVisits();
}

// ---------- Log feed ----------
function renderFeed() {
  const rows = [...S.dayLog.values()].sort((a, b) => b.mod - a.mod || b.id - a.id).slice(0, FEED_ROWS);
  const tb = $('feed');
  tb.innerHTML = '';
  rows.forEach(r => {
    const tr = document.createElement('tr');
    [visitLabel(r.visit), r.action, r.type, formatClock(tsMinutes(r.ts)), r.comment || ''].forEach((txt, i) => {
      const td = document.createElement('td');
      td.textContent = txt;
      if (i === 4) td.className = 'cm';
      tr.append(td);
    });
    tb.append(tr);
  });
}

onLogChange((op, rec) => {
  if (rec.date !== S.date) return;
  if (op === 'delete') S.dayLog.delete(rec.id);
  else S.dayLog.set(rec.id, rec);
  renderFeed();
  renderRunningDots();
});

// ---------- Loading ----------
async function loadDate() {
  S.visits = await visitsForDate(S.date);
  S.dayLog = new Map((await logForDate(S.date)).map(r => [r.id, r]));
  let id = 'other';
  try {
    const saved = JSON.parse(localStorage.getItem('activeVisit') || 'null');
    if (saved && saved.date === S.date && (saved.id === 'other' || S.visits.some(v => v.id === saved.id))) id = saved.id;
    else if (S.visits.length) id = S.visits[0].id;
  } catch (e) { /* ignore */ }
  S.activeId = id;
  S.shown = {};
  S.draft = null;
  S.customLabel = customLabelFor(activeKey());
  renderVisits();
  renderActions(true);
  renderFeed();
}

async function init() {
  await openDB();
  await seedVisitsIfEmpty();
  S.date = initialDate();
  const dateBox = $('date');
  dateBox.value = S.date;
  dateBox.addEventListener('change', () => {
    if (!dateBox.value) { dateBox.value = S.date; return; }
    S.date = dateBox.value;
    saveDate();
    enqueue(loadDate);
  });
  $('otherRow').addEventListener('click', () => enqueue(() => setActive('other')));
  $('addVisit').addEventListener('click', () => enqueue(addVisit));
  buildActions();
  await loadDate();
}

init().catch(err => { console.error(err); toast('Could not open the database: ' + err.message); });
