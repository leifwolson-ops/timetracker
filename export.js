// export.js — the Export screen: every logged event as CSV (comma-separated values).

const COLUMNS = ['Date', 'Visit', 'Action', 'Type', 'Timestamp', 'Comment'];

// '09:00 A' -> '9:00 A'; 'Other' stays.
function exportVisit(key) {
  return key === OTHER ? OTHER : key.replace(/^0/, '');
}

// CSV quoting: a value with a comma, quote or line break is wrapped in quotes,
// and quotes inside it are doubled.
function csvValue(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toRows(log) {
  return log
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.ts - b.ts || a.id - b.id)
    .map(r => [r.date, exportVisit(r.visit), r.action, r.type, format24(tsMinutes(r.ts)), r.comment || '']);
}

function toCSV(rows) {
  return [COLUMNS, ...rows].map(r => r.map(csvValue).join(',')).join('\r\n') + '\r\n';
}

let csvText = '';

async function copyAll() {
  try {
    await navigator.clipboard.writeText(csvText);
  } catch (e) {
    // Older browsers, or pages not served over HTTPS: copy through a hidden text area.
    const ta = document.createElement('textarea');
    ta.value = csvText;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, csvText.length);
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) { toast('Could not copy. Select the text and copy it by hand.'); return; }
  }
  toast('Copied');
}

// Save as a .csv file, which Excel and Numbers open straight into columns.
function download() {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'clinic-tracker-' + dateKey() + '.csv';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function init() {
  await openDB();
  const rows = toRows(await dbGetAll('log'));
  csvText = toCSV(rows);
  document.getElementById('count').textContent = rows.length + (rows.length === 1 ? ' event' : ' events');
  const out = document.getElementById('csv');
  out.textContent = rows.length ? csvText : 'Nothing has been logged yet.';
  out.classList.toggle('empty', !rows.length);
  document.getElementById('copyBtn').addEventListener('click', copyAll);
  document.getElementById('downloadBtn').addEventListener('click', download);
  document.getElementById('copyBtn').disabled = !rows.length;
  document.getElementById('downloadBtn').disabled = !rows.length;
}

init().catch(err => { console.error(err); toast('Could not open the database: ' + err.message); });
