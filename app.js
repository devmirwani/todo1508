// ---------------------------------------------------------------------------
// Employee Attendance
// Plain state -> render, persisted through the shared SQLite API.
//
// State:
//   employees : [{ id, name, active, createdAt }]
//   events    : [{ id, employeeId, date, type: 'in'|'out', time, timestamp,
//                  remark, late, source: 'self'|'kiosk'|'admin',
//                  edited, editReason }]
//   audit     : [{ id, timestamp, action: 'add'|'edit'|'delete', employeeId,
//                  employeeName, summary, reason }]
//   settings  : { lateThreshold: 'HH:MM' }
//
// Every mutation: update the relevant state slice, persist it, call render().
// ---------------------------------------------------------------------------

let employees = [];
let events = [];
let audit = [];
let settings = { lateThreshold: '09:15' };

// UI-only state (not persisted)
let activeTab = 'clock';
let clockEmployeeId = employees[0]?.id || '';
let calendarEmployeeId = employees[0]?.id || '';
let calendarMonth = new Date().getMonth();
let calendarYear = new Date().getFullYear();
let summaryMonth = new Date().getMonth();
let summaryYear = new Date().getFullYear();
let adminFilterEmployee = '';
let editingEventId = null;

async function loadState() {
  const response = await fetch('/api/state');
  if (!response.ok) throw new Error('Unable to load attendance data');
  const state = await response.json();
  employees = state.employees;
  events = state.events;
  audit = state.audit;
  settings = state.settings;
  clockEmployeeId = employees[0]?.id || '';
  calendarEmployeeId = employees[0]?.id || '';
}

function saveState() {
  return fetch('/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ employees, events, audit, settings }),
  });
}

// ---------------------------------------------------------------------------
// Date / time helpers
// ---------------------------------------------------------------------------

function pad2(n) { return String(n).padStart(2, '0'); }

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function nowTimeHM() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function isWeekend(dateISO) {
  const day = new Date(`${dateISO}T00:00:00`).getDay();
  return day === 0 || day === 6;
}
function formatDateLong(dateISO) {
  return new Date(`${dateISO}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'short', day: 'numeric' });
}
function formatDateShort(dateISO) {
  return new Date(`${dateISO}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function formatTime12(hm) {
  if (!hm) return '—';
  const [h, m] = hm.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad2(m)} ${ampm}`;
}
function formatHours(h) {
  if (h == null) return '—';
  const hrs = Math.floor(h);
  const mins = Math.round((h - hrs) * 60);
  return `${hrs}h ${pad2(mins)}m`;
}
function timeToMinutes(hm) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

// ---------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------

function saveEmployees() { saveState().catch((error) => console.error('Unable to save employees:', error)); }

function addEmployee(name) {
  const emp = { id: crypto.randomUUID(), name: name.trim(), active: true, createdAt: new Date().toISOString() };
  employees.push(emp);
  saveEmployees();
  if (!clockEmployeeId) clockEmployeeId = emp.id;
  if (!calendarEmployeeId) calendarEmployeeId = emp.id;
  render();
  return emp;
}

function toggleEmployeeActive(id) {
  const emp = employees.find((e) => e.id === id);
  if (!emp) return;
  emp.active = !emp.active;
  saveEmployees();
  render();
}

function deleteEmployee(id) {
  employees = employees.filter((e) => e.id !== id);
  saveEmployees();
  render();
}

function getEmployee(id) { return employees.find((e) => e.id === id); }

// ---------------------------------------------------------------------------
// Rule engine: late flagging
// ---------------------------------------------------------------------------

function isLateClockIn(timeHM) {
  return timeToMinutes(timeHM) > timeToMinutes(settings.lateThreshold);
}

function saveSettings(next) {
  settings = next;
  saveState().catch((error) => console.error('Unable to save settings:', error));
  // Late threshold changes only affect future clock-ins; existing events keep
  // the `late` flag they were stamped with at the time.
  render();
}

// ---------------------------------------------------------------------------
// Clock events
// ---------------------------------------------------------------------------

function saveEvents() { saveState().catch((error) => console.error('Unable to save events:', error)); }

// Determine the next action (in/out) for an employee based on today's events.
function nextActionFor(employeeId, dateISO = todayISO()) {
  const todays = events.filter((e) => e.employeeId === employeeId && e.date === dateISO).sort((a, b) => a.time.localeCompare(b.time));
  const last = todays[todays.length - 1];
  return !last || last.type === 'out' ? 'in' : 'out';
}

function recordClock(employeeId, type, { remark = '', source = 'self', dateISO, timeHM } = {}) {
  const date = dateISO || todayISO();
  const time = timeHM || nowTimeHM();
  const evt = {
    id: crypto.randomUUID(),
    employeeId,
    date,
    type,
    time,
    timestamp: new Date(`${date}T${time}:00`).toISOString(),
    remark: remark.trim(),
    late: type === 'in' ? isLateClockIn(time) : false,
    source,
    edited: false,
    editReason: null,
  };
  events.push(evt);
  saveEvents();
  return evt;
}

function eventsFor(employeeId, dateISO) {
  return events.filter((e) => e.employeeId === employeeId && e.date === dateISO).sort((a, b) => a.time.localeCompare(b.time));
}

// Pair chronological in/out events into shifts and sum worked hours for a day.
// Stray 'out' with no open 'in' is ignored; a second 'in' before a matching
// 'out' is ignored (the first stays open) — keeps the pairing forgiving of
// odd manual edits rather than throwing.
function computeDayHours(employeeId, dateISO) {
  const list = eventsFor(employeeId, dateISO);
  let openTime = null;
  let totalMinutes = 0;
  const shifts = [];
  for (const e of list) {
    if (e.type === 'in') {
      if (openTime == null) openTime = e.time;
    } else if (e.type === 'out' && openTime != null) {
      const mins = timeToMinutes(e.time) - timeToMinutes(openTime);
      if (mins > 0) totalMinutes += mins;
      shifts.push({ in: openTime, out: e.time });
      openTime = null;
    }
  }
  return { hours: totalMinutes / 60, shifts, openSince: openTime, events: list };
}

// Status for one employee on one date: present / late / absent / weekend / upcoming.
function computeDayStatus(employeeId, dateISO) {
  const today = todayISO();
  if (dateISO > today) return 'upcoming';
  if (isWeekend(dateISO)) return 'weekend';
  const list = eventsFor(employeeId, dateISO);
  const firstIn = list.find((e) => e.type === 'in');
  if (!firstIn) return 'absent';
  return firstIn.late ? 'late' : 'present';
}

// ---------------------------------------------------------------------------
// Admin overrides + audit log
// ---------------------------------------------------------------------------

function saveAudit() { saveState().catch((error) => console.error('Unable to save audit:', error)); }

function logAudit(action, employeeId, summary, reason) {
  audit.unshift({
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    action,
    employeeId,
    employeeName: getEmployee(employeeId)?.name || '(deleted employee)',
    summary,
    reason,
  });
  saveAudit();
}

function adminAddEvent({ employeeId, date, type, time, remark, reason }) {
  const evt = recordClock(employeeId, type, { remark, source: 'admin', dateISO: date, timeHM: time });
  evt.edited = true;
  evt.editReason = reason;
  saveEvents();
  logAudit('add', employeeId, `Added ${type === 'in' ? 'clock-in' : 'clock-out'} on ${date} at ${formatTime12(time)}`, reason);
  render();
}

function adminUpdateEvent(id, changes, reason) {
  const evt = events.find((e) => e.id === id);
  if (!evt) return;
  const before = `${evt.type} @ ${evt.time} on ${evt.date}`;
  Object.assign(evt, changes);
  if (changes.type === 'in' || (evt.type === 'in' && changes.time)) evt.late = isLateClockIn(evt.time);
  evt.timestamp = new Date(`${evt.date}T${evt.time}:00`).toISOString();
  evt.edited = true;
  evt.editReason = reason;
  saveEvents();
  const after = `${evt.type} @ ${evt.time} on ${evt.date}`;
  logAudit('edit', evt.employeeId, `Changed ${before} → ${after}`, reason);
  render();
}

function adminDeleteEvent(id, reason) {
  const evt = events.find((e) => e.id === id);
  if (!evt) return;
  events = events.filter((e) => e.id !== id);
  saveEvents();
  logAudit('delete', evt.employeeId, `Deleted ${evt.type} @ ${evt.time} on ${evt.date}`, reason);
  render();
}

// ---------------------------------------------------------------------------
// CSV export
// ---------------------------------------------------------------------------

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function downloadCSV(filename, header, rows) {
  const lines = [header.join(','), ...rows.map((r) => r.map(csvEscape).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function daysInMonth(year, month) { return new Date(year, month + 1, 0).getDate(); }

function exportMonthlySummaryCSV() {
  const year = summaryYear, month = summaryMonth;
  const nDays = daysInMonth(year, month);
  const rows = [];
  for (const emp of employees) {
    let totalHours = 0, present = 0, late = 0, absent = 0;
    for (let d = 1; d <= nDays; d++) {
      const dateISO = `${year}-${pad2(month + 1)}-${pad2(d)}`;
      if (dateISO > todayISO()) continue;
      const status = computeDayStatus(emp.id, dateISO);
      if (status === 'weekend') continue;
      totalHours += computeDayHours(emp.id, dateISO).hours;
      if (status === 'present') present++;
      else if (status === 'late') late++;
      else if (status === 'absent') absent++;
    }
    rows.push([emp.name, `${MONTH_NAMES[month]} ${year}`, formatHours(totalHours).replace('h ', ':').replace('m',''), present, late, absent]);
  }
  downloadCSV(`attendance-summary-${year}-${pad2(month + 1)}.csv`, ['Employee', 'Month', 'Total Hours (h:m)', 'Days Present', 'Days Late', 'Days Absent'], rows);
}

function exportRawEventsCSV() {
  const rows = events
    .slice()
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .map((e) => [
      getEmployee(e.employeeId)?.name || '(deleted employee)',
      e.date, e.type, e.time,
      e.type === 'in' ? (e.late ? 'Late' : 'On time') : '',
      e.remark, e.source, e.edited ? 'Yes' : 'No', e.editReason || '',
    ]);
  downloadCSV(`attendance-events-${todayISO()}.csv`, ['Employee', 'Date', 'Type', 'Time', 'Late?', 'Remark', 'Source', 'Edited', 'Edit reason'], rows);
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  populateEmployeeSelects();
  renderClockTab();
  renderTodayLists();
  renderCalendar();
  renderSummary();
  renderEmployeesTab();
  renderAdminTable();
  renderAuditLog();
  document.getElementById('late-threshold').value = settings.lateThreshold;
}

function populateEmployeeSelects() {
  const active = employees.filter((e) => e.active);
  const opts = (list, includeAll) => (includeAll ? `<option value="">All employees</option>` : '') +
    list.map((e) => `<option value="${e.id}">${escapeHTML(e.name)}</option>`).join('');

  const clockSel = document.getElementById('clock-employee');
  if (!active.find((e) => e.id === clockEmployeeId)) clockEmployeeId = active[0]?.id || '';
  clockSel.innerHTML = opts(active, false) || `<option value="">No employees yet</option>`;
  clockSel.value = clockEmployeeId;

  const calSel = document.getElementById('calendar-employee');
  if (!employees.find((e) => e.id === calendarEmployeeId)) calendarEmployeeId = employees[0]?.id || '';
  calSel.innerHTML = opts(employees, false) || `<option value="">No employees yet</option>`;
  calSel.value = calendarEmployeeId;

  const adminSel = document.getElementById('admin-filter-employee');
  adminSel.innerHTML = opts(employees, true);
  adminSel.value = adminFilterEmployee;

  const modalSel = document.getElementById('modal-employee');
  if (modalSel) {
    modalSel.innerHTML = opts(employees, false);
  }
}

function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- Clock tab ---

function renderClockTab() {
  const now = new Date();
  document.getElementById('clock-time').textContent = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  document.getElementById('clock-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  const inBtn = document.getElementById('clock-in-btn');
  const outBtn = document.getElementById('clock-out-btn');
  const statusLine = document.getElementById('clock-status-line');

  if (!clockEmployeeId) {
    inBtn.disabled = true; outBtn.disabled = true;
    statusLine.innerHTML = `<span class="hint">Add an employee in the Employees tab first.</span>`;
    return;
  }

  const action = nextActionFor(clockEmployeeId);
  inBtn.disabled = action !== 'in';
  outBtn.disabled = action !== 'out';

  const todays = eventsFor(clockEmployeeId, todayISO());
  const last = todays[todays.length - 1];
  if (!last) {
    statusLine.innerHTML = `<span class="hint">Not clocked in yet today.</span>`;
  } else if (last.type === 'in') {
    statusLine.innerHTML = `Clocked in at <strong>${formatTime12(last.time)}</strong>${last.late ? ' ' + badge('late', 'Late') : ''} — still on the clock.`;
  } else {
    const { hours } = computeDayHours(clockEmployeeId, todayISO());
    statusLine.innerHTML = `Clocked out at <strong>${formatTime12(last.time)}</strong> · ${formatHours(hours)} worked today.`;
  }
}

function badge(status, label) {
  return `<span class="badge ${status}">${label}</span>`;
}
const STATUS_LABEL = { present: 'Present', late: 'Late', absent: 'Absent', weekend: 'Weekend', upcoming: '' };

// --- Today's dashboard ---

function renderTodayLists() {
  const today = todayISO();
  const weekend = isWeekend(today);
  const active = employees.filter((e) => e.active);

  const present = [], late = [], absent = [];
  for (const emp of active) {
    const status = weekend ? 'weekend' : computeDayStatus(emp.id, today);
    const list = eventsFor(emp.id, today);
    const firstIn = list.find((e) => e.type === 'in');
    if (status === 'present') present.push({ emp, time: firstIn.time });
    else if (status === 'late') late.push({ emp, time: firstIn.time });
    else if (status === 'absent') absent.push({ emp });
  }

  const weekendNote = document.getElementById('weekend-note');
  weekendNote.hidden = !weekend;

  fillTodayList('present-list', 'present-count', present, (r) => `<span>${escapeHTML(r.emp.name)}</span><span class="time">${formatTime12(r.time)}</span>`);
  fillTodayList('late-list', 'late-count', late, (r) => `<span>${escapeHTML(r.emp.name)}</span><span class="time">${formatTime12(r.time)}</span>`);
  fillTodayList('absent-list', 'absent-count', absent, (r) => `<span>${escapeHTML(r.emp.name)}</span><span class="time">—</span>`);
}

function fillTodayList(listId, countId, rows, rowHTML) {
  document.getElementById(countId).textContent = rows.length;
  const el = document.getElementById(listId);
  el.innerHTML = rows.length
    ? rows.map((r) => `<li>${rowHTML(r)}</li>`).join('')
    : `<li class="hint" style="border:none;">None</li>`;
}

// --- Calendar tab ---

function renderCalendar() {
  const label = document.getElementById('calendar-month-label');
  label.textContent = `${MONTH_NAMES[calendarMonth]} ${calendarYear}`;

  const grid = document.getElementById('calendar-grid');
  const empId = calendarEmployeeId;
  if (!empId) {
    grid.innerHTML = `<p class="hint">Add an employee to see their calendar.</p>`;
    return;
  }

  const dow = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  let html = dow.map((d) => `<div class="calendar-dow">${d}</div>`).join('');

  const first = new Date(calendarYear, calendarMonth, 1);
  const startOffset = first.getDay();
  const nDays = daysInMonth(calendarYear, calendarMonth);

  for (let i = 0; i < startOffset; i++) html += `<div class="calendar-cell empty"></div>`;

  for (let d = 1; d <= nDays; d++) {
    const dateISO = `${calendarYear}-${pad2(calendarMonth + 1)}-${pad2(d)}`;
    const status = computeDayStatus(empId, dateISO);
    const { hours } = computeDayHours(empId, dateISO);
    const hoursLabel = hours > 0 ? formatHours(hours) : '';
    html += `
      <div class="calendar-cell status-${status}" data-date="${dateISO}" title="${STATUS_LABEL[status] || ''}">
        <span class="day-num">${d}</span>
        <span class="day-hours">${hoursLabel}</span>
      </div>
    `;
  }
  grid.innerHTML = html;

  grid.querySelectorAll('.calendar-cell[data-date]').forEach((cell) => {
    cell.addEventListener('click', () => openDayDetail(empId, cell.dataset.date));
  });
}

function openDayDetail(employeeId, dateISO) {
  const emp = getEmployee(employeeId);
  const { hours, shifts } = computeDayHours(employeeId, dateISO);
  const list = eventsFor(employeeId, dateISO);
  const status = computeDayStatus(employeeId, dateISO);

  const body = document.getElementById('day-detail-body');
  body.innerHTML = `
    <p><strong>${escapeHTML(emp?.name || '')}</strong> — ${formatDateLong(dateISO)}</p>
    <p>${status !== 'upcoming' ? badge(status, STATUS_LABEL[status]) : '<span class="hint">Upcoming</span>'} ${hours > 0 ? `· ${formatHours(hours)} worked` : ''}</p>
    ${list.length ? `
      <table><thead><tr><th>Type</th><th>Time</th><th>Remark</th></tr></thead>
      <tbody>${list.map((e) => `<tr><td>${e.type === 'in' ? 'Clock in' : 'Clock out'}${e.late ? ' ⚠' : ''}</td><td>${formatTime12(e.time)}</td><td>${escapeHTML(e.remark) || '—'}</td></tr>`).join('')}</tbody></table>
    ` : `<p class="hint">No clock events recorded.</p>`}
    <div class="modal-actions">
      <button type="button" class="btn btn-secondary" id="day-detail-to-admin">Edit in Admin</button>
      <button type="button" class="btn" id="day-detail-close">Close</button>
    </div>
  `;
  document.getElementById('day-detail-modal').classList.remove('hidden');
  document.getElementById('day-detail-close').addEventListener('click', closeDayDetail);
  document.getElementById('day-detail-to-admin').addEventListener('click', () => {
    closeDayDetail();
    adminFilterEmployee = employeeId;
    switchTab('admin');
    populateEmployeeSelects();
  });
}
function closeDayDetail() { document.getElementById('day-detail-modal').classList.add('hidden'); }

// --- Hours summary tab ---

function renderSummary() {
  document.getElementById('summary-month-label').textContent = `${MONTH_NAMES[summaryMonth]} ${summaryYear}`;
  const tbody = document.getElementById('summary-tbody');
  const empty = document.getElementById('summary-empty');
  const nDays = daysInMonth(summaryYear, summaryMonth);

  const rows = employees.map((emp) => {
    let totalHours = 0, present = 0, late = 0, absent = 0;
    for (let d = 1; d <= nDays; d++) {
      const dateISO = `${summaryYear}-${pad2(summaryMonth + 1)}-${pad2(d)}`;
      if (dateISO > todayISO()) continue;
      const status = computeDayStatus(emp.id, dateISO);
      if (status === 'weekend') continue;
      totalHours += computeDayHours(emp.id, dateISO).hours;
      if (status === 'present') present++;
      else if (status === 'late') late++;
      else if (status === 'absent') absent++;
    }
    return { emp, totalHours, present, late, absent };
  });

  empty.hidden = rows.length !== 0;
  tbody.innerHTML = rows.map((r) => `
    <tr>
      <td>${escapeHTML(r.emp.name)}</td>
      <td>${formatHours(r.totalHours)}</td>
      <td>${r.present}</td>
      <td>${r.late}</td>
      <td>${r.absent}</td>
    </tr>
  `).join('');
}

// --- Employees tab ---

function renderEmployeesTab() {
  const list = document.getElementById('employee-list');
  const empty = document.getElementById('employees-empty');
  empty.hidden = employees.length !== 0;

  list.innerHTML = employees.map((e) => `
    <li class="employee-row ${e.active ? '' : 'inactive'}">
      <span class="name">${escapeHTML(e.name)}</span>
      <span class="meta">${e.active ? 'Active' : 'Inactive'}</span>
      <button type="button" class="btn btn-secondary qr-btn" data-id="${e.id}">QR code</button>
      <button type="button" class="btn btn-secondary toggle-active-btn" data-id="${e.id}">${e.active ? 'Deactivate' : 'Activate'}</button>
      <button type="button" class="row-delete delete-employee-btn" data-id="${e.id}" aria-label="Delete employee">×</button>
    </li>
  `).join('');

  list.querySelectorAll('.qr-btn').forEach((b) => b.addEventListener('click', () => openQRModal(b.dataset.id)));
  list.querySelectorAll('.toggle-active-btn').forEach((b) => b.addEventListener('click', () => toggleEmployeeActive(b.dataset.id)));
  list.querySelectorAll('.delete-employee-btn').forEach((b) => b.addEventListener('click', () => {
    if (confirm('Delete this employee? Their clock history stays in the log but will show as "(deleted employee)".')) deleteEmployee(b.dataset.id);
  }));
}

// --- QR codes (stretch goal) ---
// Encodes the employee's id as the QR payload; kiosk.html scans it with the
// BarcodeDetector API (or manual name-tap fallback) to clock the employee in/out.

function openQRModal(employeeId) {
  const emp = getEmployee(employeeId);
  if (!emp) return;
  const qr = qrcode(0, 'M');
  qr.addData(employeeId);
  qr.make();
  const body = document.getElementById('qr-modal-body');
  body.innerHTML = `
    <div class="qr-block">
      ${qr.createSvgTag(6, 4)}
      <div class="qr-name">${escapeHTML(emp.name)}</div>
      <div class="qr-id">${employeeId}</div>
    </div>
    <p class="hint" style="text-align:center;">Scan this at the kiosk to clock in or out.</p>
    <div class="modal-actions">
      <button type="button" class="btn btn-secondary" id="qr-print">Print</button>
      <button type="button" class="btn" id="qr-close">Close</button>
    </div>
  `;
  document.getElementById('qr-modal').classList.remove('hidden');
  document.getElementById('qr-close').addEventListener('click', closeQRModal);
  document.getElementById('qr-print').addEventListener('click', () => window.print());
}
function closeQRModal() { document.getElementById('qr-modal').classList.add('hidden'); }

function printAllQRCodes() {
  if (!employees.length) return;
  const win = window.open('', '_blank');
  const blocks = employees.map((e) => {
    const qr = qrcode(0, 'M');
    qr.addData(e.id);
    qr.make();
    return `<div class="qr-block">${qr.createSvgTag(6, 4)}<div class="qr-name">${escapeHTML(e.name)}</div></div>`;
  }).join('');
  win.document.write(`
    <html><head><title>Employee QR codes</title><style>
      body { font-family: sans-serif; }
      .sheet { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; }
      .qr-block { text-align: center; }
      .qr-block svg { width: 160px; height: 160px; }
      .qr-name { font-weight: 700; margin-top: 6px; }
    </style></head><body><div class="sheet">${blocks}</div></body></html>
  `);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 300);
}

// --- Admin tab ---

function renderAdminTable() {
  const tbody = document.getElementById('admin-tbody');
  const empty = document.getElementById('admin-empty');

  let rows = events.slice().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  if (adminFilterEmployee) rows = rows.filter((e) => e.employeeId === adminFilterEmployee);
  rows = rows.slice(0, 200); // keep the table manageable

  empty.hidden = rows.length !== 0;

  tbody.innerHTML = rows.map((e) => `
    <tr>
      <td>${escapeHTML(getEmployee(e.employeeId)?.name || '(deleted employee)')}</td>
      <td>${e.date}</td>
      <td>${e.type === 'in' ? 'Clock in' : 'Clock out'}</td>
      <td>${formatTime12(e.time)}</td>
      <td>${e.type === 'in' ? (e.late ? badge('late', 'Late') : badge('present', 'On time')) : ''}</td>
      <td>${escapeHTML(e.remark) || '—'}</td>
      <td>${e.source}${e.edited ? ' · edited' : ''}</td>
      <td>
        <button type="button" class="row-edit edit-event-btn" data-id="${e.id}">Edit</button>
        <button type="button" class="row-delete delete-event-btn" data-id="${e.id}" aria-label="Delete">×</button>
      </td>
    </tr>
  `).join('');

  tbody.querySelectorAll('.edit-event-btn').forEach((b) => b.addEventListener('click', () => openEventModal(b.dataset.id)));
  tbody.querySelectorAll('.delete-event-btn').forEach((b) => b.addEventListener('click', () => {
    const reason = prompt('Reason for deleting this record (required):');
    if (reason && reason.trim()) adminDeleteEvent(b.dataset.id, reason.trim());
  }));
}

function renderAuditLog() {
  const el = document.getElementById('audit-list');
  if (!audit.length) {
    el.innerHTML = `<li class="hint" style="border:none;">No admin edits yet.</li>`;
    return;
  }
  el.innerHTML = audit.slice(0, 50).map((a) => `
    <li>
      <strong>${escapeHTML(a.employeeName)}</strong> — ${escapeHTML(a.summary)}<br>
      <span class="audit-reason">Reason: ${escapeHTML(a.reason)}</span> · ${new Date(a.timestamp).toLocaleString()}
    </li>
  `).join('');
}

// --- Add / edit event modal ---

function openEventModal(eventId) {
  editingEventId = eventId || null;
  const evt = eventId ? events.find((e) => e.id === eventId) : null;
  document.getElementById('event-modal-title').textContent = evt ? 'Edit clock record' : 'Add clock record';
  document.getElementById('modal-employee').value = evt ? evt.employeeId : (adminFilterEmployee || employees[0]?.id || '');
  document.getElementById('modal-date').value = evt ? evt.date : todayISO();
  document.getElementById('modal-type').value = evt ? evt.type : 'in';
  document.getElementById('modal-time').value = evt ? evt.time : nowTimeHM();
  document.getElementById('modal-remark').value = evt ? evt.remark : '';
  document.getElementById('modal-reason').value = '';
  document.getElementById('event-modal').classList.remove('hidden');
}
function closeEventModal() { document.getElementById('event-modal').classList.add('hidden'); editingEventId = null; }

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

document.getElementById('clock-employee').addEventListener('change', (e) => { clockEmployeeId = e.target.value; renderClockTab(); });
document.getElementById('clock-in-btn').addEventListener('click', () => {
  if (!clockEmployeeId) return;
  const remark = document.getElementById('clock-remark').value;
  recordClock(clockEmployeeId, 'in', { remark, source: 'self' });
  document.getElementById('clock-remark').value = '';
  render();
});
document.getElementById('clock-out-btn').addEventListener('click', () => {
  if (!clockEmployeeId) return;
  const remark = document.getElementById('clock-remark').value;
  recordClock(clockEmployeeId, 'out', { remark, source: 'self' });
  document.getElementById('clock-remark').value = '';
  render();
});

document.getElementById('add-employee-form').addEventListener('submit', (evt) => {
  evt.preventDefault();
  const input = document.getElementById('new-employee-name');
  if (!input.value.trim()) return;
  addEmployee(input.value);
  input.value = '';
});
document.getElementById('print-all-qr').addEventListener('click', printAllQRCodes);

document.getElementById('calendar-employee').addEventListener('change', (e) => { calendarEmployeeId = e.target.value; renderCalendar(); });
document.getElementById('calendar-prev').addEventListener('click', () => { calendarMonth--; if (calendarMonth < 0) { calendarMonth = 11; calendarYear--; } renderCalendar(); });
document.getElementById('calendar-next').addEventListener('click', () => { calendarMonth++; if (calendarMonth > 11) { calendarMonth = 0; calendarYear++; } renderCalendar(); });

document.getElementById('summary-prev').addEventListener('click', () => { summaryMonth--; if (summaryMonth < 0) { summaryMonth = 11; summaryYear--; } renderSummary(); });
document.getElementById('summary-next').addEventListener('click', () => { summaryMonth++; if (summaryMonth > 11) { summaryMonth = 0; summaryYear++; } renderSummary(); });
document.getElementById('export-summary-csv').addEventListener('click', exportMonthlySummaryCSV);
document.getElementById('export-events-csv').addEventListener('click', exportRawEventsCSV);

document.getElementById('admin-filter-employee').addEventListener('change', (e) => { adminFilterEmployee = e.target.value; renderAdminTable(); });
document.getElementById('add-event-btn').addEventListener('click', () => openEventModal(null));
document.getElementById('event-modal-cancel').addEventListener('click', closeEventModal);
document.getElementById('event-modal-form').addEventListener('submit', (evt) => {
  evt.preventDefault();
  const employeeId = document.getElementById('modal-employee').value;
  const date = document.getElementById('modal-date').value;
  const type = document.getElementById('modal-type').value;
  const time = document.getElementById('modal-time').value;
  const remark = document.getElementById('modal-remark').value;
  const reason = document.getElementById('modal-reason').value.trim();
  if (!employeeId || !date || !time || !reason) { alert('A reason is required for admin changes.'); return; }

  if (editingEventId) {
    adminUpdateEvent(editingEventId, { employeeId, date, type, time, remark }, reason);
  } else {
    adminAddEvent({ employeeId, date, type, time, remark, reason });
  }
  closeEventModal();
});

document.getElementById('late-threshold-form').addEventListener('submit', (evt) => {
  evt.preventDefault();
  const val = document.getElementById('late-threshold').value;
  if (val) saveSettings({ ...settings, lateThreshold: val });
});

document.getElementById('day-detail-modal').addEventListener('click', (e) => { if (e.target.id === 'day-detail-modal') closeDayDetail(); });
document.getElementById('qr-modal').addEventListener('click', (e) => { if (e.target.id === 'qr-modal') closeQRModal(); });
document.getElementById('event-modal').addEventListener('click', (e) => { if (e.target.id === 'event-modal') closeEventModal(); });

// Live clock tick
setInterval(() => { if (activeTab === 'clock') renderClockTab(); }, 1000);

loadState().then(render).catch((error) => {
  document.querySelector('main').insertAdjacentHTML('afterbegin', `<p class="hint">${error.message}. Start server.py to connect to SQLite.</p>`);
});
