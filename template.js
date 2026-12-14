// template.js — the Template screen.

const DEFAULT_DURATION = 20;
const BAR_FULL_MIN = 60;      // length bar fills its cell at 1 hour; shorter bars are proportional
const MAX_DURATION = 120;

const T = {
  templates: [],     // saved templates
  loadedId: null,    // id of the template loaded into the table, if any
  name: '',          // text in the name box
  rows: [],          // [{ time: minutes|null, duration }]
  dirty: false,      // table or name changed since load/save
};

const $ = id => document.getElementById(id);

// The table being edited is kept between visits to the page.
function saveDraft() {
  localStorage.setItem('templateDraft', JSON.stringify(
    { loadedId: T.loadedId, name: T.name, rows: T.rows, dirty: T.dirty }));
}

function loadDraft() {
  try {
    const d = JSON.parse(localStorage.getItem('templateDraft') || 'null');
    if (d && Array.isArray(d.rows)) {
      T.loadedId = d.loadedId; T.name = d.name || ''; T.rows = d.rows; T.dirty = !!d.dirty;
      return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

function blankRow() { return { time: null, duration: DEFAULT_DURATION }; }

function sortRows() {
  T.rows.sort((a, b) => (a.time == null) - (b.time == null) || (a.time || 0) - (b.time || 0));
}

function changed() {
  T.dirty = true;
  saveDraft();
  renderStatus();
}

// ---------- Saved templates ----------
function renderSaved() {
  const list = $('savedList');
  list.innerHTML = '';
  if (!T.templates.length) {
    const p = document.createElement('div');
    p.className = 'saved-empty';
    p.textContent = 'None saved yet.';
    list.append(p);
  }
  T.templates.forEach(t => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'saved-item' + (t.id === T.loadedId ? ' active' : '');
    b.textContent = t.name;
    b.addEventListener('click', () => loadTemplate(t.id));
    list.append(b);
  });
}

function renderStatus() {
  const loaded = T.templates.find(t => t.id === T.loadedId);
  $('tplName').value = T.name;
  $('saveBtn').disabled = !loaded;
  $('deleteBtn').disabled = !loaded;
  let s = loaded ? 'Loaded: ' + loaded.name : 'Not saved yet';
  if (T.dirty && loaded) s += ' (unsaved changes)';
  $('status').textContent = s;
}

async function loadTemplate(id) {
  const t = T.templates.find(x => x.id === id);
  if (!t) return;
  if (T.dirty && T.rows.some(r => r.time != null) && T.loadedId !== id) {
    if (!(await confirmBar('Your changes to this table are not saved. Load "' + t.name + '" anyway?', 'Load'))) return;
  }
  T.loadedId = t.id;
  T.name = t.name;
  T.rows = t.rows.map(r => ({ time: r.time, duration: r.duration }));
  if (!T.rows.length) T.rows.push(blankRow());
  T.dirty = false;
  saveDraft();
  renderAll();
}

function rowsToSave() {
  return T.rows.filter(r => r.time != null).map(r => ({ time: r.time, duration: r.duration }));
}

async function saveOver() {
  const t = T.templates.find(x => x.id === T.loadedId);
  if (!t) return;
  const name = $('tplName').value.trim() || t.name;
  t.name = name;
  t.rows = rowsToSave();
  await dbPut('templates', t);
  T.name = name;
  T.dirty = false;
  await refreshTemplates();
  toast('Saved "' + name + '"');
}

async function saveNew() {
  let name = $('tplName').value.trim();
  if (!name) { toast('Type a name for the new template first'); $('tplName').focus(); return; }
  if (T.templates.some(t => t.name.toLowerCase() === name.toLowerCase())) {
    toast('A template called "' + name + '" already exists. Use Save to update it, or pick another name.');
    return;
  }
  const t = await dbPut('templates', { name, rows: rowsToSave() });
  T.loadedId = t.id;
  T.name = name;
  T.dirty = false;
  await refreshTemplates();
  toast('Saved new template "' + name + '"');
}

async function deleteTemplate() {
  const t = T.templates.find(x => x.id === T.loadedId);
  if (!t) return;
  if (!(await confirmBar('Delete the saved template "' + t.name + '"? The table stays on screen.', 'Delete'))) return;
  await dbDelete('templates', t.id);
  T.loadedId = null;
  T.dirty = true;
  await refreshTemplates();
  toast('Deleted "' + t.name + '"');
}

async function refreshTemplates() {
  T.templates = await templatesAll();
  if (T.loadedId != null && !T.templates.some(t => t.id === T.loadedId)) T.loadedId = null;
  saveDraft();
  renderSaved();
  renderStatus();
}

// ---------- Table ----------
// The minutes and the length bar share one cell: the number sits on top of the bar.
function durCell(minutes, gap, input) {
  const outer = document.createElement('div');
  outer.className = 'durcell';
  const b = document.createElement('div');
  b.className = 'lenbar' + (gap ? ' gap' : '');
  b.style.width = Math.min(100, minutes / BAR_FULL_MIN * 100) + '%';
  outer.append(b);
  if (input) outer.append(input);
  else {
    const span = document.createElement('span');
    span.className = 'durnum';
    span.textContent = String(minutes);
    outer.append(span);
  }
  return outer;
}

function cell(tr, content, cls) {
  const td = document.createElement('td');
  if (cls) td.className = cls;
  if (content != null) td.append(content);
  tr.append(td);
  return td;
}

function button(text, title, onClick, cls) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = title;
  if (cls) b.className = cls;
  b.addEventListener('click', onClick);
  return b;
}

function renderRows(focusIndex) {
  const tb = $('rows');
  tb.innerHTML = '';
  let prevEnd = null;
  T.rows.forEach((r, i) => {
    // Unscheduled time between visits shows as an empty row with its own bar.
    if (r.time != null && prevEnd != null && r.time > prevEnd) {
      const g = document.createElement('tr');
      g.className = 'gaprow';
      const gm = r.time - prevEnd;
      cell(g, document.createTextNode('gap'), 'gaplabel');
      cell(g, null);
      cell(g, durCell(gm, true));
      cell(g, null);
      cell(g, null);
      tb.append(g);
    }
    if (r.time != null) prevEnd = Math.max(prevEnd || 0, r.time + r.duration);

    const tr = document.createElement('tr');

    const time = document.createElement('input');
    time.className = 'ttime';
    time.value = r.time == null ? '' : formatDigits(r.time);
    time.setAttribute('inputmode', 'numeric');
    time.setAttribute('autocomplete', 'off');
    time.setAttribute('aria-label', 'Visit time');
    wireBox(time, { onSave: text => setTime(r, text, time) });
    cell(tr, time);

    const nudge = document.createElement('div');
    nudge.className = 'nudge';
    nudge.append(button('−10', 'Earlier by 10 minutes', () => shift(r, -10)),
      button('+10', 'Later by 10 minutes', () => shift(r, 10)));
    cell(tr, nudge);

    const dur = document.createElement('input');
    dur.className = 'tdur';
    dur.value = String(r.duration);
    dur.setAttribute('inputmode', 'numeric');
    dur.setAttribute('autocomplete', 'off');
    dur.setAttribute('aria-label', 'Duration in minutes');
    wireBox(dur, { onSave: text => setDuration(r, text, dur) });
    cell(tr, durCell(r.duration, false, dur));

    const dnudge = document.createElement('div');
    dnudge.className = 'nudge';
    dnudge.append(button('−10', 'Shorter by 10 minutes', () => stretch(r, -10)),
      button('+10', 'Longer by 10 minutes', () => stretch(r, 10)));
    cell(tr, dnudge);

    const acts = document.createElement('div');
    acts.className = 'rowacts';
    acts.append(button('✕', 'Delete this row', () => removeRow(r), 'del'),
      button('+', 'Add a row below', () => addRow(r)));
    cell(tr, acts);

    tb.append(tr);
  });
  if (focusIndex != null) {
    const inputs = tb.querySelectorAll('.ttime');
    if (inputs[focusIndex]) inputs[focusIndex].focus();
  }
}

// A box saves when it loses focus, which can happen on the press of a button in
// the table. Redrawing then would swallow that button's click, so wait for the release.
let pointerDown = false, pendingRender = false;
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
const release = () => setTimeout(() => {
  pointerDown = false;
  if (pendingRender) { pendingRender = false; renderRows(); }
}, 0);
document.addEventListener('pointerup', release, true);
document.addEventListener('pointercancel', release, true);
function renderLater() { if (pointerDown) pendingRender = true; else renderRows(); }

function setTime(r, text, input) {
  if (!text.trim()) { r.time = null; }
  else {
    const m = parseTime(text);
    if (m == null) { input.classList.add('bad'); toast('Not a valid time: ' + text); input.value = r.time == null ? '' : formatDigits(r.time); return; }
    r.time = m;
  }
  sortRows();
  changed();
  renderLater();
}

function setDuration(r, text, input) {
  const n = parseInt(text, 10);
  if (!(n > 0 && n <= MAX_DURATION)) { toast('Duration must be 1–' + MAX_DURATION + ' minutes'); input.value = String(r.duration); return; }
  r.duration = n;
  changed();
  renderLater();
}

function shift(r, delta) {
  if (r.time == null) return;
  r.time = Math.min(23 * 60 + 59, Math.max(0, r.time + delta));
  sortRows();
  changed();
  renderRows();
}

function stretch(r, delta) {
  r.duration = Math.min(MAX_DURATION, Math.max(5, r.duration + delta));
  changed();
  renderRows();
}

function addRow(above) {
  const row = {
    time: above.time == null ? null : Math.min(23 * 60 + 50, above.time + above.duration),
    duration: above.duration,
  };
  T.rows.push(row);
  sortRows();
  changed();
  renderRows();
}

function removeRow(r) {
  const i = T.rows.indexOf(r);
  if (i >= 0) T.rows.splice(i, 1);
  if (!T.rows.length) T.rows.push(blankRow());
  changed();
  renderRows();
}

// ---------- Send to Tracking ----------
async function sendToTracking() {
  const rows = rowsToSave();
  if (!rows.length) { toast('The table has no visit times to send'); return; }
  const date = trackingDate();
  const current = await visitsForDate(date);
  const msg = current.length
    ? 'This replaces the ' + current.length + ' visits on the Tracking screen for ' + date + ' with these ' + rows.length + '. Send?'
    : 'Send these ' + rows.length + ' visits to the Tracking screen for ' + date + '?';
  if (!(await confirmBar(msg, 'Send'))) return;
  await replaceVisits(date, rows);
  localStorage.removeItem('activeVisit');
  location.href = 'tracking.html';
}

// ---------- Start ----------
function renderAll() {
  renderSaved();
  renderStatus();
  renderRows();
}

async function init() {
  await openDB();
  T.templates = await templatesAll();
  if (!loadDraft() || !T.rows.length) {
    T.rows = [blankRow()];   // first use: one blank row ready to fill in
  }
  if (T.loadedId != null && !T.templates.some(t => t.id === T.loadedId)) T.loadedId = null;

  wireBox($('tplName'), { onSave: text => { T.name = text.trim(); changed(); } });
  $('saveBtn').addEventListener('click', saveOver);
  $('saveNewBtn').addEventListener('click', saveNew);
  $('deleteBtn').addEventListener('click', deleteTemplate);
  $('sendBtn').addEventListener('click', sendToTracking);
  renderAll();
}

init().catch(err => { console.error(err); toast('Could not open the database: ' + err.message); });
