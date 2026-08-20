// ---------------------------------------------------------------------------
// Vehicle Maintenance Log
// Plain state -> render, persisted to localStorage. No frameworks, no build step.
//
// State:
//   fuelLog    : [{ id, date, odometer, amount, litres }]   sorted by odometer for display
//   service    : { lastServiceDate, lastServiceOdometer }   intervalKm fixed at 25000
//   documents  : { insuranceDate, roadTaxDate }
//
// Every mutation: update the relevant state slice, persist it, call render().
// ---------------------------------------------------------------------------

const SERVICE_INTERVAL_KM = 25000;

const STORAGE_KEYS = {
  fuel: 'vm-fuel-log',
  service: 'vm-service',
  documents: 'vm-documents',
};

let fuelLog = loadJSON(STORAGE_KEYS.fuel, []);
let service = loadJSON(STORAGE_KEYS.service, { lastServiceDate: '', lastServiceOdometer: '' });
let documents = loadJSON(STORAGE_KEYS.documents, { insuranceDate: '', roadTaxDate: '' });

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function saveJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Fuel log
// ---------------------------------------------------------------------------

function saveFuelLog() { saveJSON(STORAGE_KEYS.fuel, fuelLog); }

function addFuelEntry(entry) {
  fuelLog.push({ id: crypto.randomUUID(), ...entry });
  saveFuelLog();
  render();
}

function deleteFuelEntry(id) {
  fuelLog = fuelLog.filter((e) => e.id !== id);
  saveFuelLog();
  render();
}

// Rows sorted by odometer ascending, each annotated with km driven since the
// previous top-up, cost per km, and fuel economy (km/L) covered since that
// top-up (economy is measured on the litres of *this* fill, since that's the
// fuel that was actually burned over the preceding distance).
function computeFuelRows() {
  const sorted = [...fuelLog].sort((a, b) => a.odometer - b.odometer);
  return sorted.map((entry, i) => {
    const prev = sorted[i - 1];
    const kmSinceLast = prev ? entry.odometer - prev.odometer : null;
    const costPerKm = kmSinceLast && kmSinceLast > 0 ? entry.amount / kmSinceLast : null;
    const kmPerLitre = kmSinceLast && kmSinceLast > 0 && entry.litres > 0 ? kmSinceLast / entry.litres : null;
    return { ...entry, kmSinceLast, costPerKm, kmPerLitre };
  });
}

function getCurrentOdometer() {
  const rows = computeFuelRows();
  if (rows.length) return rows[rows.length - 1].odometer;
  const svcOdo = Number(service.lastServiceOdometer);
  return Number.isFinite(svcOdo) ? svcOdo : 0;
}

// Average km driven per day, derived from the span of the fuel log. Used to
// project a calendar date for the next service. Returns null when there
// isn't enough data (fewer than two entries, or they land on the same day).
function getAvgKmPerDay() {
  const rows = computeFuelRows();
  if (rows.length < 2) return null;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const days = (new Date(last.date) - new Date(first.date)) / 86400000;
  const km = last.odometer - first.odometer;
  if (days <= 0 || km <= 0) return null;
  return km / days;
}

// ---------------------------------------------------------------------------
// CSV export / import
// ---------------------------------------------------------------------------

function exportFuelCSV() {
  const rows = computeFuelRows();
  const header = ['Date', 'Odometer (km)', 'Litres', 'Amount', 'Km since last top-up', 'km per litre', 'Cost per km'];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push([
      r.date,
      r.odometer,
      r.litres != null ? r.litres.toFixed(2) : '',
      r.amount.toFixed(2),
      r.kmSinceLast ?? '',
      r.kmPerLitre ? r.kmPerLitre.toFixed(2) : '',
      r.costPerKm ? r.costPerKm.toFixed(3) : '',
    ].join(','));
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `fuel-log-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function importFuelCSV(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
  if (!lines.length) return;
  // Skip a header row if the first cell isn't a date.
  const startIdx = /^\d{4}-\d{2}-\d{2}$/.test(lines[0].split(',')[0].trim()) ? 0 : 1;
  const imported = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = lines[i].split(',');
    const date = cols[0]?.trim();
    const odometer = Number(cols[1]);
    const litres = Number(cols[2]);
    const amount = Number(cols[3]);
    if (!date || !Number.isFinite(odometer) || !Number.isFinite(litres) || !Number.isFinite(amount)) continue;
    imported.push({ id: crypto.randomUUID(), date, odometer, litres, amount });
  }
  if (imported.length) {
    fuelLog = fuelLog.concat(imported);
    saveFuelLog();
    render();
  }
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

function saveService(next) {
  service = next;
  saveJSON(STORAGE_KEYS.service, service);
  render();
}

function getServiceStatus() {
  const lastOdo = Number(service.lastServiceOdometer);
  if (!service.lastServiceDate || !Number.isFinite(lastOdo)) return null;

  const currentOdo = getCurrentOdometer();
  const nextOdo = lastOdo + SERVICE_INTERVAL_KM;
  const kmSince = currentOdo - lastOdo;
  const kmRemaining = nextOdo - currentOdo;

  const avgKmPerDay = getAvgKmPerDay();
  const estimatedDate = avgKmPerDay && kmRemaining > 0
    ? addDays(new Date(), kmRemaining / avgKmPerDay)
    : null;

  let level;
  if (kmRemaining <= 0) level = 'critical';
  else if (kmRemaining <= 500) level = 'serious';
  else if (kmRemaining <= 2000) level = 'warning';
  else level = 'good';

  return { lastOdo, nextOdo, kmSince, kmRemaining, estimatedDate, level };
}

// ---------------------------------------------------------------------------
// Insurance / road tax
// ---------------------------------------------------------------------------

function saveDocuments(next) {
  documents = next;
  saveJSON(STORAGE_KEYS.documents, documents);
  render();
}

function getDateStatus(isoDate) {
  if (!isoDate) return null;
  const due = new Date(isoDate);
  const days = Math.ceil((due - startOfToday()) / 86400000);
  let level;
  if (days < 0) level = 'critical';
  else if (days <= 7) level = 'serious';
  else if (days <= 30) level = 'warning';
  else level = 'good';
  return { due, days, level };
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}
function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + Math.round(n));
  return d;
}
function formatDate(d) {
  if (!(d instanceof Date) || isNaN(d)) return '—';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
function formatCurrency(n) {
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const STATUS_LABEL = { good: 'OK', warning: 'Due soon', serious: 'Due very soon', critical: 'Overdue' };
const STATUS_ICON = { good: '✓', warning: '!', serious: '‼', critical: '✕' };

function badgeHTML(level, text) {
  return `<span class="badge ${level}"><span aria-hidden="true">${STATUS_ICON[level]}</span>${text}</span>`;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  renderStatTiles();
  renderTimelineChart();
  renderFuelTable();
  renderCostChart();
  renderKmChart();
  renderServiceStatus();
  renderDocumentsStatus();
}

// Populate the settings forms from saved state once, at startup only. Doing
// this on every render() would stomp on whatever the *other* form has
// in-progress whenever either one is saved (they share a render pass).
function initFormValues() {
  document.getElementById('service-date').value = service.lastServiceDate || '';
  document.getElementById('service-odometer').value = service.lastServiceOdometer || '';
  document.getElementById('insurance-date').value = documents.insuranceDate || '';
  document.getElementById('roadtax-date').value = documents.roadTaxDate || '';
}

function renderStatTiles() {
  const mount = document.getElementById('stat-tiles');
  const currentOdo = getCurrentOdometer();
  const svc = getServiceStatus();
  const tiles = [
    { label: 'Current odometer', value: currentOdo ? `${currentOdo.toLocaleString()} km` : '—', sub: '' },
    {
      label: 'Next service',
      value: svc ? `${svc.nextOdo.toLocaleString()} km` : '—',
      sub: svc ? (svc.kmRemaining > 0 ? `${svc.kmRemaining.toLocaleString()} km remaining` : `${Math.abs(svc.kmRemaining).toLocaleString()} km overdue`) : 'Set last service info below',
      level: svc?.level,
    },
  ];
  mount.innerHTML = tiles.map((t) => `
    <div class="stat-tile">
      <div class="label">${t.label}</div>
      <div class="value">${t.value}</div>
      ${t.sub ? `<div class="sub">${t.sub}</div>` : ''}
    </div>
  `).join('');
}

function renderFuelTable() {
  const tbody = document.getElementById('fuel-tbody');
  const empty = document.getElementById('fuel-empty');
  const rows = computeFuelRows().slice().reverse(); // newest first

  empty.hidden = rows.length !== 0;

  tbody.innerHTML = rows.map((r) => `
    <tr>
      <td>${formatDate(new Date(r.date))}</td>
      <td>${r.odometer.toLocaleString()}</td>
      <td>${r.litres != null ? r.litres.toFixed(2) : '—'}</td>
      <td>${formatCurrency(r.amount)}</td>
      <td>${r.kmSinceLast != null ? r.kmSinceLast.toLocaleString() : '—'}</td>
      <td>${r.kmPerLitre != null ? r.kmPerLitre.toFixed(2) : '—'}</td>
      <td>${r.costPerKm != null ? r.costPerKm.toFixed(3) : '—'}</td>
      <td><button class="row-delete" data-id="${r.id}" aria-label="Delete entry" type="button">×</button></td>
    </tr>
  `).join('');

  tbody.querySelectorAll('.row-delete').forEach((btn) => {
    btn.addEventListener('click', () => deleteFuelEntry(btn.dataset.id));
  });
}

function renderServiceStatus() {
  const mount = document.getElementById('service-status');
  const svc = getServiceStatus();
  if (!svc) {
    mount.innerHTML = `<p class="hint">Add the odometer reading and date of the last service to start tracking.</p>`;
    return;
  }
  mount.innerHTML = `
    <div class="status-row">
      <span class="status-name">Km since last service</span>
      <span class="status-detail">${svc.kmSince.toLocaleString()} / ${SERVICE_INTERVAL_KM.toLocaleString()} km</span>
      ${badgeHTML(svc.level, STATUS_LABEL[svc.level])}
    </div>
    <div class="status-row">
      <span class="status-name">Next service due at</span>
      <span class="status-detail">${svc.nextOdo.toLocaleString()} km${svc.estimatedDate ? ` · est. ${formatDate(svc.estimatedDate)}` : ''}</span>
    </div>
  `;
}

function renderDocumentsStatus() {
  const mount = document.getElementById('documents-status');
  const insurance = getDateStatus(documents.insuranceDate);
  const roadTax = getDateStatus(documents.roadTaxDate);

  const row = (name, status) => {
    if (!status) return `<div class="status-row"><span class="status-name">${name}</span><span class="status-detail">Not set</span></div>`;
    const detail = status.days < 0
      ? `${formatDate(status.due)} · ${Math.abs(status.days)} days overdue`
      : `${formatDate(status.due)} · ${status.days} days left`;
    return `
      <div class="status-row">
        <span class="status-name">${name}</span>
        <span class="status-detail">${detail}</span>
        ${badgeHTML(status.level, STATUS_LABEL[status.level])}
      </div>
    `;
  };

  mount.innerHTML = row('Insurance', insurance) + row('Road tax', roadTax);
}

// ---------------------------------------------------------------------------
// Charts (inline SVG, no libraries)
// ---------------------------------------------------------------------------

function ensureTooltip(mount) {
  let tip = mount.querySelector('.viz-tooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.className = 'viz-tooltip';
    mount.appendChild(tip);
  }
  return tip;
}
function showTooltip(mount, evt, text) {
  const tip = ensureTooltip(mount);
  const rect = mount.getBoundingClientRect();
  tip.textContent = text;
  tip.style.left = `${evt.clientX - rect.left}px`;
  tip.style.top = `${evt.clientY - rect.top}px`;
  tip.classList.add('visible');
}
function hideTooltip(mount) {
  const tip = mount.querySelector('.viz-tooltip');
  if (tip) tip.classList.remove('visible');
}

// Timeline chart: plots Next Service / Insurance / Road Tax due dates on a
// single horizontal date axis, colour-coded by urgency. Colour is never the
// only cue — every point also carries an icon + text label with its date.
function renderTimelineChart() {
  const mount = document.getElementById('timeline-chart');
  const svc = getServiceStatus();

  const events = [];
  if (svc?.estimatedDate) {
    events.push({ label: 'Service', date: svc.estimatedDate, level: svc.level, note: `est. ${svc.nextOdo.toLocaleString()} km` });
  }
  const insurance = getDateStatus(documents.insuranceDate);
  if (insurance) events.push({ label: 'Insurance', date: insurance.due, level: insurance.level });
  const roadTax = getDateStatus(documents.roadTaxDate);
  if (roadTax) events.push({ label: 'Road tax', date: roadTax.due, level: roadTax.level });

  if (!events.length) {
    mount.innerHTML = `<p class="hint">Set a service reading and/or insurance & road tax dates to see them plotted here.</p>`;
    return;
  }

  events.sort((a, b) => a.date - b.date);

  const today = startOfToday();
  const minDate = new Date(Math.min(today, ...events.map((e) => e.date)));
  const maxDate = new Date(Math.max(today, ...events.map((e) => e.date)));
  const padMs = Math.max((maxDate - minDate) * 0.12, 3 * 86400000);
  const domainStart = new Date(minDate - padMs);
  const domainEnd = new Date(maxDate.getTime() + padMs);

  const W = 640, H = 130, padL = 16, padR = 16, axisY = 56;
  const x = (d) => padL + ((d - domainStart) / (domainEnd - domainStart)) * (W - padL - padR);

  const statusColor = (level) => `var(--status-${level})`;

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Upcoming vehicle dates timeline">`;
  svg += `<line x1="${padL}" y1="${axisY}" x2="${W - padR}" y2="${axisY}" stroke="var(--border-strong)" stroke-width="1"/>`;

  // "Today" marker
  const tx = x(today);
  svg += `<line x1="${tx}" y1="${axisY - 8}" x2="${tx}" y2="${axisY + 8}" stroke="var(--muted)" stroke-width="2"/>`;
  svg += `<text x="${tx}" y="${axisY + 22}" font-size="10" fill="var(--muted)" text-anchor="middle">Today</text>`;

  events.forEach((e, i) => {
    const cx = x(e.date);
    const above = i % 2 === 0;
    const dotY = axisY;
    const labelY = above ? axisY - 20 : axisY + 34;
    const color = statusColor(e.level);
    svg += `<line x1="${cx}" y1="${axisY}" x2="${cx}" y2="${above ? labelY + 6 : labelY - 12}" stroke="${color}" stroke-width="1" opacity="0.5"/>`;
    svg += `<circle class="vm-point" data-idx="${i}" cx="${cx}" cy="${dotY}" r="6" fill="${color}" stroke="var(--card-bg)" stroke-width="2" style="cursor:pointer"/>`;
    svg += `<text x="${cx}" y="${labelY}" font-size="11" font-weight="600" fill="var(--text)" text-anchor="middle">${STATUS_ICON[e.level]} ${e.label}</text>`;
    svg += `<text x="${cx}" y="${labelY + 13}" font-size="10" fill="var(--text-secondary)" text-anchor="middle">${formatDate(e.date)}</text>`;
  });

  svg += `</svg>`;
  mount.innerHTML = svg;

  mount.querySelectorAll('.vm-point').forEach((el) => {
    const e = events[Number(el.dataset.idx)];
    el.addEventListener('mousemove', (evt) => showTooltip(mount, evt, `${e.label}: ${formatDate(e.date)}${e.note ? ` (${e.note})` : ''}`));
    el.addEventListener('mouseleave', () => hideTooltip(mount));
  });
}

// Generic single-series bar chart for the fuel-log breakdowns (amount / km
// driven per top-up). One hue, thin bars, rounded data-ends, hover tooltip.
function renderBarChart(mount, points, { valueFormat, unit }) {
  if (!points.length) {
    mount.innerHTML = `<p class="hint">Add at least two fuel entries to see this chart.</p>`;
    return;
  }

  const W = 300, H = 130, padL = 4, padR = 4, padT = 8, padB = 20;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxVal = Math.max(...points.map((p) => p.value), 1);
  const barGap = 4;
  const barW = Math.max((innerW - barGap * (points.length - 1)) / points.length, 2);

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart">`;
  svg += `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="var(--border)" stroke-width="1"/>`;

  points.forEach((p, i) => {
    const barH = Math.max((p.value / maxVal) * innerH, 2);
    const bx = padL + i * (barW + barGap);
    const by = H - padB - barH;
    svg += `<rect class="vm-bar" data-idx="${i}" x="${bx}" y="${by}" width="${barW}" height="${barH}" rx="2" fill="var(--series-1)"/>`;
  });

  // Direct-label first and last bar only, to keep it selective.
  [0, points.length - 1].forEach((i) => {
    const p = points[i];
    const bx = padL + i * (barW + barGap) + barW / 2;
    svg += `<text x="${bx}" y="${H - 6}" font-size="9" fill="var(--muted)" text-anchor="middle">${p.label}</text>`;
  });

  svg += `</svg>`;
  mount.innerHTML = svg;

  mount.querySelectorAll('.vm-bar').forEach((el) => {
    const p = points[Number(el.dataset.idx)];
    el.addEventListener('mousemove', (evt) => showTooltip(mount, evt, `${p.label}: ${valueFormat(p.value)}${unit ? ` ${unit}` : ''}`));
    el.addEventListener('mouseleave', () => hideTooltip(mount));
  });
}

function renderCostChart() {
  const rows = computeFuelRows();
  const points = rows.map((r) => ({ label: formatDate(new Date(r.date)).replace(/,.*/, ''), value: r.amount }));
  renderBarChart(document.getElementById('cost-chart'), points, { valueFormat: (v) => formatCurrency(v) });
}

function renderKmChart() {
  const rows = computeFuelRows().filter((r) => r.kmSinceLast != null);
  const points = rows.map((r) => ({ label: formatDate(new Date(r.date)).replace(/,.*/, ''), value: r.kmSinceLast }));
  renderBarChart(document.getElementById('km-chart'), points, { valueFormat: (v) => v.toLocaleString(), unit: 'km' });
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

document.getElementById('fuel-form').addEventListener('submit', (evt) => {
  evt.preventDefault();
  const date = document.getElementById('fuel-date').value;
  const odometer = Number(document.getElementById('fuel-odometer').value);
  const litres = Number(document.getElementById('fuel-litres').value);
  const amount = Number(document.getElementById('fuel-amount').value);
  if (!date || !Number.isFinite(odometer) || !Number.isFinite(litres) || !Number.isFinite(amount)) return;
  addFuelEntry({ date, odometer, litres, amount });
  evt.target.reset();
  document.getElementById('fuel-date').focus();
});

document.getElementById('export-csv').addEventListener('click', exportFuelCSV);

document.getElementById('import-csv').addEventListener('change', (evt) => {
  const file = evt.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => importFuelCSV(String(reader.result));
  reader.readAsText(file);
  evt.target.value = '';
});

document.getElementById('service-form').addEventListener('submit', (evt) => {
  evt.preventDefault();
  const lastServiceDate = document.getElementById('service-date').value;
  const lastServiceOdometer = Number(document.getElementById('service-odometer').value);
  if (!lastServiceDate || !Number.isFinite(lastServiceOdometer)) return;
  saveService({ lastServiceDate, lastServiceOdometer });
});

document.getElementById('documents-form').addEventListener('submit', (evt) => {
  evt.preventDefault();
  saveDocuments({
    insuranceDate: document.getElementById('insurance-date').value,
    roadTaxDate: document.getElementById('roadtax-date').value,
  });
});

initFormValues();
render();
