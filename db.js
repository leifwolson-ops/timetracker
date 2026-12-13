// db.js — shared database setup, reads and writes, and time parsing/formatting.
// Plain JavaScript, no libraries. Loaded by every page before its own script.

const DB_NAME = 'clinicTracker';
const DB_VERSION = 1;

// ---------- Time parsing and formatting ----------
// Times of day are handled as minutes since midnight (0–1439).

// Parse a typed time. Accepts 3 or 4 digits (with or without a colon):
//   700–1159  -> AM
//   1200–1259 -> noon hour
//   100–659   -> PM (3 digits below 700)
//   1300–2359 -> 24-hour
// An optional trailing a/am/p/pm overrides the AM/PM guess.
// Returns minutes since midnight, or null if the text is not a valid time.
function parseTime(text) {
  if (text == null) return null;
  let s = String(text).trim().toLowerCase().replace(/\s+/g, '');
  if (!s) return null;
  let ampm = null;
  const m = s.match(/^(.*?)(a|am|p|pm)$/);
  if (m) { s = m[1]; ampm = m[2][0]; }
  s = s.replace(':', '');
  if (!/^\d{3,4}$/.test(s)) return null;
  let h = parseInt(s.slice(0, s.length - 2), 10);
  const min = parseInt(s.slice(-2), 10);
  if (min > 59 || h > 23) return null;
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === 'a') h = h === 12 ? 0 : h;
    else h = h === 12 ? 12 : h + 12;
  } else if (h >= 1 && h < 7) {
    h += 12; // 100–659 are afternoon times
  }
  return h * 60 + min;
}

// 914, 130, 1205 — the compact digits format used in textboxes.
function formatDigits(minutes) {
  if (minutes == null) return '';
  const h24 = Math.floor(minutes / 60), mm = minutes % 60;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return String(h) + String(mm).padStart(2, '0');
}

// 9:14 AM
function formatClock(minutes) {
  if (minutes == null) return '';
  const h24 = Math.floor(minutes / 60), mm = minutes % 60;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return h + ':' + String(mm).padStart(2, '0') + (h24 < 12 ? ' AM' : ' PM');
}

// 13:14 (used by Export)
function format24(minutes) {
  if (minutes == null) return '';
  return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0');
}

// Minutes since midnight of a timestamp (ms).
function tsMinutes(ts) {
  const d = new Date(ts);
  return d.getHours() * 60 + d.getMinutes();
}

// 'YYYY-MM-DD' for a Date (local time).
function dateKey(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
    String(d.getDate()).padStart(2, '0');
}

// Timestamp (ms) for a date key plus minutes since midnight (seconds = 0).
function tsFor(date, minutes) {
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60, 0, 0).getTime();
}

// Timestamp for "now" on the given date (keeps the current clock time and seconds).
function tsNowOn(date) {
  const now = new Date();
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(y, mo - 1, d, now.getHours(), now.getMinutes(), now.getSeconds(), 0).getTime();
}

// ---------- Visit keys ----------
// A log entry names its visit by a key: 'Other', or time + optional suffix,
// e.g. '09:00' or '09:00 A'. Suffixes exist only for double-booked slots.
const OTHER = 'Other';

function visitKey(time, suffix) {
  return format24(time).padStart(5, '0') + (suffix ? ' ' + suffix : '');
}

// '9:00 AM', '9:00 AM A', or 'Other' — for display.
function visitLabel(key) {
  if (key === OTHER) return OTHER;
  const [t, suf] = key.split(' ');
  const [h, m] = t.split(':').map(Number);
  return formatClock(h * 60 + m) + (suf ? ' ' + suf : '');
}

// ---------- Actions ----------
const ACTIONS = [
  { key: 'arrived', label: 'Arrived', kind: 'single' },
  { key: 'rooming', label: 'Rooming', kind: 'segment' },
  { key: 'precharting', label: 'Pre-charting', kind: 'segment' },
  { key: 'charting', label: 'Charting', kind: 'segment' },
  { key: 'inroom', label: 'In room', kind: 'segment' },
  { key: 'custom', label: 'Custom', kind: 'segment' },
  { key: 'comment', label: 'Comment', kind: 'single' },
];

// ---------- Database ----------
// Stores:
//   templates: { id, name, rows: [{ time, duration }] }
//   visits:    { id, date, time, suffix, duration }
//   log:       { id, date, visit, act, action, type, ts, comment, ep, mod }
//     act    = action key (see ACTIONS); action = label shown/exported
//     type   = 'Single' | 'Start' | 'Stop'
//     ep     = episode id shared by a segment's Start and Stop
//     mod    = when the entry was last changed (for the log feed)

let _dbPromise = null;

function openDB() {
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('templates')) {
        db.createObjectStore('templates', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('visits')) {
        const v = db.createObjectStore('visits', { keyPath: 'id', autoIncrement: true });
        v.createIndex('date', 'date');
      }
      if (!db.objectStoreNames.contains('log')) {
        const l = db.createObjectStore('log', { keyPath: 'id', autoIncrement: true });
        l.createIndex('date', 'date');
        l.createIndex('dateVisit', ['date', 'visit']);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  // Ask the browser to keep our data (Safari may clear storage for little-used sites).
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  return _dbPromise;
}

function _req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function _done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function _store(name, mode) {
  const db = await openDB();
  return db.transaction(name, mode || 'readonly').objectStore(name);
}

async function dbGetAll(name) { return _req((await _store(name)).getAll()); }
async function dbGetByIndex(name, index, value) {
  return _req((await _store(name)).index(index).getAll(value));
}
async function dbPut(name, rec) {
  const id = await _req((await _store(name, 'readwrite')).put(rec));
  rec.id = id;
  return rec;
}
async function dbDelete(name, id) { return _req((await _store(name, 'readwrite')).delete(id)); }

// Change listeners, so a page (e.g. the log feed) can react to log changes.
const _listeners = [];
function onLogChange(fn) { _listeners.push(fn); }
function _emit(op, rec) { _listeners.forEach(fn => fn(op, rec)); }

// ----- Log -----
async function logForDate(date) { return dbGetByIndex('log', 'date', date); }
async function logForVisit(date, visit) { return dbGetByIndex('log', 'dateVisit', [date, visit]); }

async function logPut(rec) {
  rec.mod = Date.now();
  await dbPut('log', rec);
  _emit('put', rec);
  return rec;
}

async function logDelete(rec) {
  await dbDelete('log', rec.id);
  _emit('delete', rec);
}

// Change the visit key of log entries in one transaction.
// mapping: { oldKey: newKey }. Each entry is moved at most once, so swaps work.
async function logRekey(date, mapping) {
  const keys = Object.keys(mapping).filter(k => mapping[k] !== k);
  if (!keys.length) return;
  const db = await openDB();
  const tx = db.transaction('log', 'readwrite');
  const store = tx.objectStore('log');
  const rows = await _req(store.index('date').getAll(date));
  const changed = [];
  rows.forEach(r => {
    if (r.visit in mapping && mapping[r.visit] !== r.visit) {
      r.visit = mapping[r.visit];
      r.mod = Date.now();
      store.put(r);
      changed.push(r);
    }
  });
  await _done(tx);
  changed.forEach(r => _emit('put', r));
}

// ----- Visits -----
async function visitsForDate(date) {
  const list = await dbGetByIndex('visits', 'date', date);
  return list.sort((a, b) => a.time - b.time || (a.suffix || '').localeCompare(b.suffix || '') || a.id - b.id);
}

// Recompute double-booking suffixes for a day's visits, save any that changed,
// and move log entries whose visit key changed. Returns the sorted list.
async function normalizeVisits(date, oldKeysById) {
  const list = await visitsForDate(date);
  const byTime = {};
  list.forEach(v => (byTime[v.time] = byTime[v.time] || []).push(v));
  const mapping = {};
  for (const t in byTime) {
    const group = byTime[t];
    group.forEach((v, i) => {
      const oldKey = (oldKeysById && oldKeysById[v.id]) || visitKey(v.time, v.suffix);
      const suffix = group.length > 1 ? String.fromCharCode(65 + i) : '';
      v.suffix = suffix;
      const newKey = visitKey(v.time, v.suffix);
      if (oldKey !== newKey) mapping[oldKey] = newKey;
    });
  }
  const db = await openDB();
  const tx = db.transaction('visits', 'readwrite');
  list.forEach(v => tx.objectStore('visits').put(v));
  await _done(tx);
  await logRekey(date, mapping);
  return list;
}

// Replace a day's visit list (Send to Tracking). rows: [{ time, duration }].
// Log entries are left alone; entries whose visit is not in the new list stay in the database.
async function replaceVisits(date, rows) {
  const db = await openDB();
  const tx = db.transaction('visits', 'readwrite');
  const store = tx.objectStore('visits');
  const old = await _req(store.index('date').getAll(date));
  old.forEach(v => store.delete(v.id));
  const sorted = rows.slice().sort((a, b) => a.time - b.time);
  sorted.forEach((r, i) => {
    const same = sorted.filter(x => x.time === r.time);
    const suffix = same.length > 1 ? String.fromCharCode(65 + same.indexOf(r)) : '';
    store.put({ date, time: r.time, suffix, duration: r.duration });
  });
  await _done(tx);
  return visitsForDate(date);
}

// ----- Templates -----
async function templatesAll() {
  const list = await dbGetAll('templates');
  return list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// ---------- Shared page helpers ----------

const SAVE_PAUSE_MS = 2000;   // a pause this long after typing saves a box

// The date the Tracking screen is working on. A date picked today is kept;
// a new day starts on today's date.
function trackingDate() {
  const today = dateKey();
  try {
    const saved = JSON.parse(localStorage.getItem('trackingDate') || 'null');
    if (saved && saved.date && saved.setOn === today) return saved.date;
  } catch (e) { /* ignore */ }
  return today;
}

function setTrackingDate(date) {
  localStorage.setItem('trackingDate', JSON.stringify({ date, setOn: dateKey() }));
}

let toastTimer = null;
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}

// Textbox behaviour: tapping selects all the text; a change is saved when the
// box loses focus or after a pause in typing (which also closes the keyboard).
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

// A yes/no question in a bar at the bottom of the screen (instead of a browser dialog).
// Resolves to true if the user taps the OK button.
function confirmBar(message, okLabel) {
  return new Promise(resolve => {
    const bar = document.createElement('div');
    bar.className = 'confirm-bar';
    const msg = document.createElement('div');
    msg.textContent = message;
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'primary';
    ok.textContent = okLabel || 'OK';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const done = v => { bar.remove(); resolve(v); };
    ok.addEventListener('click', () => done(true));
    cancel.addEventListener('click', () => done(false));
    const btns = document.createElement('div');
    btns.className = 'confirm-btns';
    btns.append(cancel, ok);
    bar.append(msg, btns);
    document.body.append(bar);
  });
}
