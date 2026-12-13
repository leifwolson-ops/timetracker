// export.js — the Export screen: every logged event as a tab-separated table.

const COLUMNS = ['Date', 'Visit', 'Action', 'Type', 'Timestamp', 'Comment'];

// '09:00 A' -> '9:00 A'; 'Other' stays.
function exportVisit(key) {
  return key === OTHER ? OTHER : key.replace(/^0/, '');
}

// Tabs and line breaks inside a value would break the columns, so they become spaces.
function clean(v) { return String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim(); }

function toRows(log) {
  return log
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.ts - b.ts || a.id - b.id)
    .map(r => [r.date, exportVisit(r.visit), r.action, r.type, format24(tsMinutes(r.ts)), r.comment || ''].map(clean));
}

function toText(rows) {
  return [COLUMNS, ...rows].map(r => r.join('\t')).join('\n');
}

let exportText = '';

function render(rows) {
  const box = document.getElementById('tableBox');
  box.innerHTML = '';
  document.getElementById('count').textContent = rows.length + (rows.length === 1 ? ' event' : ' events');
  if (!rows.length) {
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = 'Nothing has been logged yet.';
    box.append(p);
    return;
  }
  const table = document.createElement('table');
  const head = document.createElement('tr');
  COLUMNS.forEach(c => { const th = document.createElement('th'); th.textContent = c; head.append(th); });
  const thead = document.createElement('thead');
  thead.append(head);
  const tbody = document.createElement('tbody');
  rows.forEach(r => {
    const tr = document.createElement('tr');
    r.forEach(v => { const td = document.createElement('td'); td.textContent = v; tr.append(td); });
    tbody.append(tr);
  });
  table.append(thead, tbody);
  box.append(table);
}

async function copyAll() {
  try {
    await navigator.clipboard.writeText(exportText);
  } catch (e) {
    // Older browsers, or pages not served over HTTPS: copy through a hidden text area.
    const ta = document.createElement('textarea');
    ta.value = exportText;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, exportText.length);
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) { toast('Could not copy. Select the table and copy it by hand.'); return; }
  }
  toast('Copied. Paste it into a spreadsheet or anywhere else.');
}

async function init() {
  await openDB();
  const rows = toRows(await dbGetAll('log'));
  exportText = toText(rows);
  render(rows);
  document.getElementById('copyBtn').addEventListener('click', copyAll);
}

init().catch(err => { console.error(err); toast('Could not open the database: ' + err.message); });
