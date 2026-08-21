import json
import math
import sqlite3
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "vehicle_maintenance.db"
DEFAULT_SERVICE = {"lastServiceDate": "", "lastServiceOdometer": ""}
DEFAULT_DOCUMENTS = {"insuranceDate": "", "roadTaxDate": ""}


def connect_db():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def initialize_db():
    with connect_db() as connection:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS fuel_log (
                id TEXT PRIMARY KEY,
                date TEXT NOT NULL,
                odometer REAL NOT NULL CHECK (odometer >= 0),
                litres REAL NOT NULL CHECK (litres >= 0),
                amount REAL NOT NULL CHECK (amount >= 0)
            );
            CREATE TABLE IF NOT EXISTS settings (
                name TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS maintenance_log (
                id TEXT PRIMARY KEY,
                item TEXT NOT NULL,
                completed_date TEXT NOT NULL,
                cost REAL NOT NULL CHECK (cost >= 0),
                due_date TEXT,
                due_odometer REAL CHECK (due_odometer IS NULL OR due_odometer >= 0)
            );
            INSERT OR IGNORE INTO settings (name, value) VALUES
                ('service', '{"lastServiceDate":"","lastServiceOdometer":""}'),
                ('documents', '{"insuranceDate":"","roadTaxDate":"","insuranceCost":0,"roadTaxCost":0}');
            """
        )


def read_settings(connection, name, fallback):
    row = connection.execute("SELECT value FROM settings WHERE name = ?", (name,)).fetchone()
    return json.loads(row["value"]) if row else fallback


def write_settings(connection, name, value):
    connection.execute(
        "INSERT INTO settings (name, value) VALUES (?, ?) "
        "ON CONFLICT(name) DO UPDATE SET value = excluded.value",
        (name, json.dumps(value)),
    )


def fuel_entry(row):
    return {
        "id": row["id"],
        "date": row["date"],
        "odometer": row["odometer"],
        "litres": row["litres"],
        "amount": row["amount"],
    }


def maintenance_entry(row):
    return {
        "id": row["id"],
        "item": row["item"],
        "completedDate": row["completed_date"],
        "cost": row["cost"],
        "dueDate": row["due_date"] or "",
        "dueOdometer": row["due_odometer"],
    }


def read_json(handler):
    length = int(handler.headers.get("Content-Length", 0))
    return json.loads(handler.rfile.read(length) or b"{}")


def number(value, name):
    result = float(value)
    if not math.isfinite(result) or result < 0:
        raise ValueError(f"{name} must be a finite non-negative number")
    return result


class VehicleHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_error_json(self, message, status=400):
        self.send_json({"error": message}, status)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/state":
            with connect_db() as connection:
                rows = connection.execute(
                    "SELECT id, date, odometer, litres, amount FROM fuel_log ORDER BY odometer"
                ).fetchall()
                maintenance = connection.execute(
                    "SELECT id, item, completed_date, cost, due_date, due_odometer "
                    "FROM maintenance_log ORDER BY completed_date DESC"
                ).fetchall()
                self.send_json({
                    "fuelLog": [fuel_entry(row) for row in rows],
                    "maintenanceLog": [maintenance_entry(row) for row in maintenance],
                    "service": read_settings(connection, "service", DEFAULT_SERVICE),
                    "documents": read_settings(connection, "documents", DEFAULT_DOCUMENTS),
                })
            return
        if path == "/api/summary":
            year = urlparse(self.path).query.removeprefix("year=")
            if not year.isdigit() or len(year) != 4:
                self.send_error_json("year must be a four-digit number")
                return
            with connect_db() as connection:
                fuel = connection.execute(
                    "SELECT COALESCE(SUM(amount), 0) AS total FROM fuel_log WHERE date LIKE ?",
                    (f"{year}%",),
                ).fetchone()["total"]
                service_cost = connection.execute(
                    "SELECT COALESCE(SUM(cost), 0) AS total FROM maintenance_log WHERE completed_date LIKE ?",
                    (f"{year}%",),
                ).fetchone()["total"]
                documents = read_settings(connection, "documents", DEFAULT_DOCUMENTS)
            insurance = float(documents.get("insuranceCost", 0) or 0)
            road_tax = float(documents.get("roadTaxCost", 0) or 0)
            self.send_json({
                "year": int(year),
                "fuel": fuel,
                "service": service_cost,
                "insurance": insurance,
                "roadTax": road_tax,
                "total": fuel + service_cost + insurance + road_tax,
            })
            return
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            data = read_json(self)
            if path == "/api/fuel":
                entry = self.insert_fuel(data)
                self.send_json(entry, 201)
                return
            if path == "/api/fuel/import":
                entries = data.get("entries", [])
                if not isinstance(entries, list):
                    raise ValueError("entries must be a list")
                saved = [self.insert_fuel(entry) for entry in entries]
                self.send_json(saved, 201)
                return
            if path == "/api/maintenance":
                item = str(data.get("item", "")).strip()
                completed_date = str(data.get("completedDate", "")).strip()
                if not item or not completed_date:
                    raise ValueError("item and completedDate are required")
                entry = {
                    "id": str(uuid.uuid4()),
                    "item": item,
                    "completedDate": completed_date,
                    "cost": number(data.get("cost", 0), "cost"),
                    "dueDate": str(data.get("dueDate", "")).strip(),
                    "dueOdometer": number(data["dueOdometer"], "dueOdometer") if data.get("dueOdometer") not in (None, "") else None,
                }
                with connect_db() as connection:
                    connection.execute(
                        "INSERT INTO maintenance_log "
                        "(id, item, completed_date, cost, due_date, due_odometer) VALUES (?, ?, ?, ?, ?, ?)",
                        (entry["id"], entry["item"], entry["completedDate"], entry["cost"], entry["dueDate"], entry["dueOdometer"]),
                    )
                self.send_json(entry, 201)
                return
            self.send_error_json("Not found", 404)
        except (TypeError, ValueError, json.JSONDecodeError, sqlite3.Error) as error:
            self.send_error_json(str(error))

    def insert_fuel(self, data):
        date = str(data.get("date", "")).strip()
        if not date:
            raise ValueError("date is required")
        entry = {
            "id": str(uuid.uuid4()),
            "date": date,
            "odometer": number(data.get("odometer"), "odometer"),
            "litres": number(data.get("litres"), "litres"),
            "amount": number(data.get("amount"), "amount"),
        }
        with connect_db() as connection:
            connection.execute(
                "INSERT INTO fuel_log (id, date, odometer, litres, amount) VALUES (?, ?, ?, ?, ?)",
                tuple(entry.values()),
            )
        return entry

    def do_PUT(self):
        path = urlparse(self.path).path
        if path not in ("/api/service", "/api/documents"):
            self.send_error_json("Not found", 404)
            return
        try:
            data = read_json(self)
            if path == "/api/service":
                value = {
                    "lastServiceDate": str(data.get("lastServiceDate", "")),
                    "lastServiceOdometer": number(data.get("lastServiceOdometer"), "lastServiceOdometer"),
                }
                name = "service"
            else:
                value = {
                    "insuranceDate": str(data.get("insuranceDate", "")),
                    "roadTaxDate": str(data.get("roadTaxDate", "")),
                    "insuranceCost": number(data.get("insuranceCost", 0), "insuranceCost"),
                    "roadTaxCost": number(data.get("roadTaxCost", 0), "roadTaxCost"),
                }
                name = "documents"
            with connect_db() as connection:
                write_settings(connection, name, value)
            self.send_json(value)
        except (TypeError, ValueError, json.JSONDecodeError, sqlite3.Error) as error:
            self.send_error_json(str(error))

    def do_DELETE(self):
        path = urlparse(self.path).path
        if path.startswith("/api/fuel/"):
            table = "fuel_log"
            entry_id = path.removeprefix("/api/fuel/")
        elif path.startswith("/api/maintenance/"):
            table = "maintenance_log"
            entry_id = path.removeprefix("/api/maintenance/")
        else:
            self.send_error_json("Not found", 404)
            return
        if not entry_id:
            self.send_error_json("Not found", 404)
            return
        with connect_db() as connection:
            connection.execute(f"DELETE FROM {table} WHERE id = ?", (entry_id,))
        self.send_json({"ok": True})


if __name__ == "__main__":
    initialize_db()
    server = ThreadingHTTPServer(("127.0.0.1", 8000), VehicleHandler)
    print("Vehicle maintenance UI: http://127.0.0.1:8000")
    print(f"SQLite database: {DB_PATH}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
