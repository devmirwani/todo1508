# Employee Attendance

Plain HTML/CSS/JS, no build step, no framework. A small Python backend persists
shared state in SQLite so the admin dashboard and kiosk use the same records.

## Running it

Because `kiosk.html` needs camera access (`getUserMedia`) and the pages use the
shared SQLite API, don't double-click the files. Start the backend instead:

```
cd employee-attendance
python3 server.py
```

Then open `http://localhost:8000/index.html` (main app) and, on a tablet on
the same network, `http://<your-ip>:8000/kiosk.html` (shared clock-in kiosk).
The SQLite database is created as `attendance.db` in this folder.
Camera access requires `https://` or `localhost` — plain `http://` to another
device's IP will not get camera permission from most browsers, so for a real
tablet deployment put this behind HTTPS (a reverse proxy, ngrok, Tailscale
Funnel, etc.) or rely on the kiosk's manual name-tap fallback, which always
works over plain HTTP.

## What's here

- **Clock tab** — pick your name, clock in/out, optional remark.
- **Dashboard tab** — today's Present/Late/Absent, a monthly calendar per
  employee, and a total-hours summary exportable to CSV.
- **Employees tab** — manage the roster, generate/print a QR code per
  employee (stretch goal).
- **Admin tab** — the late-arrival rule engine setting, a table of every
  clock record with edit/delete, and an audit log. Every admin change
  requires a typed reason.
- **kiosk.html** — stretch goal: a full-screen shared-tablet screen that
  scans an employee's QR code (via the browser's `BarcodeDetector` API,
  where supported — Chrome/Edge on Android and desktop; Safari/Firefox fall
  back to the manual name grid) and auto-toggles clock in/out, or lets
  someone tap their name instead.

## Rule engine

"Late" is a simple threshold rule: any clock-in after the configured time
(default 9:15 AM, editable in the Admin tab) is flagged late at the moment
it's recorded. Changing the threshold only affects clock-ins from then on —
past records keep whatever flag they were stamped with.

## Known limitations

- **Basic local server** — the SQLite API is intended for a local assignment
  or demo deployment. Add authentication and HTTPS before exposing it publicly.
- **No authentication** — anyone with the browser can clock in as anyone
  else from the Clock tab, and the kiosk's manual grid has the same
  property. The QR/camera flow at least requires physically having (or
  photographing) someone's code.
- **BarcodeDetector support varies** — Safari and Firefox don't implement it
  as of this writing, so kiosk.html falls back to the manual name grid
  there automatically.
