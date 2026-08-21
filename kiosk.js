// ---------------------------------------------------------------------------
// Kiosk clock-in screen (stretch goal)
//
// Reads/writes the shared SQLite API used by index.html. Camera access
// (getUserMedia) requires https:// or localhost.
//
// Two ways to clock in/out here:
//   1. Scan the employee's QR code (their id) with the camera, via the
//      BarcodeDetector API where the browser supports it.
//   2. Tap your name in the manual grid below (always available as a
//      fallback, and the only option on browsers without BarcodeDetector).
// ---------------------------------------------------------------------------

let state = { employees: [], events: [], audit: [], settings: { lateThreshold: '09:15' } };

async function loadState() {
  const response = await fetch('/api/state');
  if (!response.ok) throw new Error('Unable to load attendance data');
  state = await response.json();
}

function saveState() {
  return fetch('/api/state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state),
  });
}

function pad2(n) { return String(n).padStart(2, '0'); }
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function nowTimeHM() {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function timeToMinutes(hm) { const [h, m] = hm.split(':').map(Number); return h * 60 + m; }
function formatTime12(hm) {
  const [h, m] = hm.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${pad2(m)} ${ampm}`;
}

function isLateClockIn(timeHM, settings) {
  return timeToMinutes(timeHM) > timeToMinutes(settings.lateThreshold);
}

function nextActionFor(events, employeeId, dateISO) {
  const todays = events.filter((e) => e.employeeId === employeeId && e.date === dateISO).sort((a, b) => a.time.localeCompare(b.time));
  const last = todays[todays.length - 1];
  return !last || last.type === 'out' ? 'in' : 'out';
}

async function recordClock(employeeId, type) {
  const date = todayISO();
  const time = nowTimeHM();
  const evt = {
    id: crypto.randomUUID(),
    employeeId, date, type, time,
    timestamp: new Date(`${date}T${time}:00`).toISOString(),
    remark: '',
    late: type === 'in' ? isLateClockIn(time, state.settings) : false,
    source: 'kiosk',
    edited: false,
    editReason: null,
  };
  state.events.push(evt);
  await saveState();
  return evt;
}

async function clockEmployee(employeeId) {
  const employees = state.employees;
  const emp = employees.find((e) => e.id === employeeId && e.active);
  if (!emp) {
    showConfirm({ name: 'Unknown code', action: 'Not a recognized employee QR code', late: false, error: true });
    return;
  }
  const action = nextActionFor(state.events, employeeId, todayISO());
  const evt = await recordClock(employeeId, action);
  showConfirm({
    name: emp.name,
    action: action === 'in' ? `Clocked IN at ${formatTime12(evt.time)}` : `Clocked OUT at ${formatTime12(evt.time)}`,
    late: evt.late,
  });
  renderEmployeeGrid();
}

// ---------------------------------------------------------------------------
// Confirmation overlay
// ---------------------------------------------------------------------------

let confirmTimer = null;
function showConfirm({ name, action, late, error }) {
  const overlay = document.getElementById('confirm-overlay');
  overlay.classList.toggle('late', !!late);
  document.getElementById('confirm-icon').textContent = error ? '⚠️' : (late ? '⏰' : '✅');
  document.getElementById('confirm-name').textContent = name;
  document.getElementById('confirm-action').textContent = action;
  overlay.classList.remove('hidden');
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => overlay.classList.add('hidden'), 3000);
}
document.getElementById('confirm-dismiss').addEventListener('click', () => {
  clearTimeout(confirmTimer);
  document.getElementById('confirm-overlay').classList.add('hidden');
});

// ---------------------------------------------------------------------------
// Manual fallback grid
// ---------------------------------------------------------------------------

function renderEmployeeGrid() {
  const employees = state.employees.filter((e) => e.active);
  const events = state.events;
  const query = document.getElementById('employee-search').value.trim().toLowerCase();
  const grid = document.getElementById('employee-grid');

  const filtered = query ? employees.filter((e) => e.name.toLowerCase().includes(query)) : employees;

  if (!employees.length) {
    grid.innerHTML = `<p class="camera-unavailable">No employees set up yet — add them in the main app (index.html) first.</p>`;
    return;
  }

  grid.innerHTML = filtered.map((e) => {
    const action = nextActionFor(events, e.id, todayISO());
    return `<button type="button" data-id="${e.id}">${escapeHTML(e.name)}<span class="action-hint">Tap to clock ${action}</span></button>`;
  }).join('') || `<p class="camera-unavailable">No match.</p>`;

  grid.querySelectorAll('button[data-id]').forEach((b) => b.addEventListener('click', () => clockEmployee(b.dataset.id)));
}
function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
document.getElementById('employee-search').addEventListener('input', renderEmployeeGrid);

// ---------------------------------------------------------------------------
// Camera QR scanning via BarcodeDetector (falls back to manual grid only)
// ---------------------------------------------------------------------------

let lastScan = { id: null, at: 0 };

async function startScanner() {
  const wrap = document.getElementById('video-wrap');
  const hint = document.getElementById('scan-hint');

  if (!('BarcodeDetector' in window)) {
    wrap.innerHTML = `<p class="camera-unavailable">Your browser doesn't support in-page QR scanning.<br>Use the name grid below instead.</p>`;
    return;
  }
  let formats = [];
  try { formats = await BarcodeDetector.getSupportedFormats(); } catch { /* ignore */ }
  if (!formats.includes('qr_code')) {
    wrap.innerHTML = `<p class="camera-unavailable">QR scanning isn't supported on this device.<br>Use the name grid below instead.</p>`;
    return;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch {
    wrap.innerHTML = `<p class="camera-unavailable">Camera access was denied or unavailable.<br>Use the name grid below instead.</p>`;
    return;
  }

  const video = document.getElementById('scan-video');
  video.srcObject = stream;
  await video.play();

  const detector = new BarcodeDetector({ formats: ['qr_code'] });
  hint.textContent = 'Point your QR code at the camera';

  const scanLoop = async () => {
    try {
      const codes = await detector.detect(video);
      if (codes.length) {
        const value = codes[0].rawValue;
        const now = Date.now();
        // Debounce: ignore the same code re-scanned within 4s (camera keeps
        // seeing it while the person walks away).
        if (!(value === lastScan.id && now - lastScan.at < 4000)) {
          lastScan = { id: value, at: now };
          clockEmployee(value);
        }
      }
    } catch { /* transient detection errors are fine, just retry */ }
    requestAnimationFrame(scanLoop);
  };
  requestAnimationFrame(scanLoop);
}

// ---------------------------------------------------------------------------
// Clock display + init
// ---------------------------------------------------------------------------

function tick() {
  const now = new Date();
  document.getElementById('kiosk-time').textContent = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}
setInterval(tick, 1000);
tick();

loadState().then(() => {
  renderEmployeeGrid();
  setInterval(async () => {
    try { await loadState(); renderEmployeeGrid(); } catch { /* keep the last known roster */ }
  }, 5000);
  startScanner();
}).catch((error) => {
  document.querySelector('main').insertAdjacentHTML('afterbegin', `<p class="camera-unavailable">${error.message}. Start server.py to connect to SQLite.</p>`);
});
