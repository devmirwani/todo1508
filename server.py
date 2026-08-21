import json
import sqlite3
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "invoicing.db"
DEFAULT_STATE = {
    "clients": [],
    "catalogue": [],
    "quotations": [],
    "invoices": [],
    "settings": {
        "companyName": "Your Company",
        "companyEmail": "",
        "companyPhone": "",
        "companyAddress": "",
        "currency": "$",
        "defaultTaxRate": 0,
        "paymentTermsDays": 14,
        "quoteCounters": {},
        "invoiceCounters": {},
    },
}


def connect_db():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def initialize_db():
    with connect_db() as connection:
        connection.execute(
            "CREATE TABLE IF NOT EXISTS invoicing_state "
            "(name TEXT PRIMARY KEY, value TEXT NOT NULL)"
        )
        for name, value in DEFAULT_STATE.items():
            connection.execute(
                "INSERT OR IGNORE INTO invoicing_state (name, value) VALUES (?, ?)",
                (name, json.dumps(value)),
            )


def read_state():
    with connect_db() as connection:
        rows = connection.execute("SELECT name, value FROM invoicing_state").fetchall()
    state = dict(DEFAULT_STATE)
    state["settings"] = dict(DEFAULT_STATE["settings"])
    for row in rows:
        value = json.loads(row["value"])
        state[row["name"]] = value
    return state


def write_state(state):
    with connect_db() as connection:
        for name in DEFAULT_STATE:
            if name in state:
                connection.execute(
                    "INSERT INTO invoicing_state (name, value) VALUES (?, ?) "
                    "ON CONFLICT(name) DO UPDATE SET value = excluded.value",
                    (name, json.dumps(state[name])),
                )


class InvoicingHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlparse(self.path).path == "/api/state":
            self.send_json(read_state())
            return
        super().do_GET()

    def do_PUT(self):
        if urlparse(self.path).path != "/api/state":
            self.send_json({"error": "Not found"}, 404)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            state = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(state, dict):
                raise ValueError("state must be an object")
            write_state(state)
            self.send_json(read_state())
        except (ValueError, json.JSONDecodeError, sqlite3.Error) as error:
            self.send_json({"error": str(error)}, 400)


if __name__ == "__main__":
    initialize_db()
    server = ThreadingHTTPServer(("127.0.0.1", 8000), InvoicingHandler)
    print("Invoicing UI: http://127.0.0.1:8000/index.html")
    print("SQLite database:", DB_PATH)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
