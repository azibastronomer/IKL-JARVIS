from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import base64
import json
import os
import shutil
import threading
import time
import uuid

HOST = "127.0.0.1"
PORT = 8080
APP_NAME = "IKL-JARVIS"
ROOT_DIR = Path(__file__).resolve().parent


def _resolve_appdata_dir() -> Path:
    base = os.getenv("APPDATA") or os.path.expanduser("~/.local/share")
    target = Path(base) / APP_NAME
    target.mkdir(parents=True, exist_ok=True)
    return target


APPDATA_DIR = _resolve_appdata_dir()
LEGACY_FILENAMES = (
    "updates.json",
    "memory.json",
    "config.json",
    "approval_queue.json",
    "call_logs.json",
)


def _migrate_legacy_files(source_dir: Path, dest_dir: Path):
    for name in LEGACY_FILENAMES:
        old_file = source_dir / name
        new_file = dest_dir / name
        if old_file.exists() and not new_file.exists():
            try:
                shutil.move(str(old_file), str(new_file))
                print(f"[IKL APPDATA] Migrated {name} -> {new_file}")
            except OSError as exc:
                print(f"[IKL APPDATA] Failed to migrate {name}: {exc}")


_migrate_legacy_files(ROOT_DIR, APPDATA_DIR)
UPDATES_FILE = APPDATA_DIR / "updates.json"


def _default_updates():
    return [
        {
            "id": 1,
            "message": "IKL JARVIS relay online. Standing by for sensor and voice alerts.",
            "ts": int(time.time()),
        }
    ]


def _load_updates():
    if UPDATES_FILE.exists():
        try:
            data = json.loads(UPDATES_FILE.read_text(encoding="utf-8"))
            if isinstance(data, list) and data:
                max_id = max(int(item.get("id", 0)) for item in data)
                return data, max(1, max_id)
        except Exception as exc:
            print(f"[IKL APPDATA] Could not read updates.json, resetting default: {exc}")
    items = _default_updates()
    _save_updates(items)
    return items, 1


def _save_updates(items):
    tmp_file = UPDATES_FILE.with_suffix(".json.tmp")
    tmp_file.write_text(json.dumps(items, indent=2), encoding="utf-8")
    os.replace(tmp_file, UPDATES_FILE)


LOCK = threading.Lock()
UPDATES, NEXT_ID = _load_updates()

CALL_LOCK = threading.Lock()
CALL_STATE = {
    "call_id": None,
    "status": "idle",  # idle | ringing | active | ended
    "caller": "JARVIS",
    "reason": "Laptop JARVIS live call",
    "seq": 0,
    "to_phone_audio": [],
    "from_phone_audio": [],
}


def _next_call_seq():
    CALL_STATE["seq"] += 1
    return CALL_STATE["seq"]


LAST_AUTO_CALL_TS = 0
AUTO_CALL_COOLDOWN_SEC = 20


def _append_update(msg: str):
    global NEXT_ID
    with LOCK:
        NEXT_ID += 1
        entry = {"id": NEXT_ID, "message": msg, "ts": int(time.time())}
        UPDATES.append(entry)
        if len(UPDATES) > 200:
            del UPDATES[:-200]
        _save_updates(UPDATES)
        return entry


def _trigger_jarvis_call(caller="JARVIS", reason="Autonomous call initiated by JARVIS", force=False):
    global LAST_AUTO_CALL_TS
    now = int(time.time())
    with CALL_LOCK:
        if not force and (now - LAST_AUTO_CALL_TS) < AUTO_CALL_COOLDOWN_SEC:
            return None, False
        if not force and CALL_STATE["status"] in ("ringing", "active"):
            return None, False

        CALL_STATE["call_id"] = str(uuid.uuid4())[:8]
        CALL_STATE["status"] = "ringing"
        CALL_STATE["caller"] = str(caller or "JARVIS").strip() or "JARVIS"
        CALL_STATE["reason"] = str(reason or "Autonomous call initiated by JARVIS").strip()
        CALL_STATE["to_phone_audio"] = []
        CALL_STATE["from_phone_audio"] = []
        LAST_AUTO_CALL_TS = now
        snap = {
            "call_id": CALL_STATE["call_id"],
            "status": CALL_STATE["status"],
            "caller": CALL_STATE["caller"],
            "reason": CALL_STATE["reason"],
        }
    _append_update(f"Incoming call from {snap['caller']}: {snap['reason']}")
    return snap, True


class DevStaticHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        # Prevent stale caching while iterating on HUD & mock events
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def _send_json(self, status_code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_or_raw(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length).decode("utf-8", errors="replace").strip()
        if not raw:
            return {}
        try:
            data = json.loads(raw)
            return data if isinstance(data, dict) else {"raw": raw}
        except json.JSONDecodeError:
            return {"raw": raw}

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/updates":
            params = parse_qs(parsed.query)
            since_raw = params.get("since", ["0"])[0]
            try:
                since_id = int(since_raw)
            except ValueError:
                since_id = 0

            with LOCK:
                items = [u for u in UPDATES if u["id"] > since_id]
                latest_id = UPDATES[-1]["id"] if UPDATES else 0

            with CALL_LOCK:
                call_snapshot = {
                    "call_id": CALL_STATE["call_id"],
                    "status": CALL_STATE["status"],
                    "caller": CALL_STATE["caller"],
                    "reason": CALL_STATE["reason"],
                }

            self._send_json(
                200,
                {
                    "ok": True,
                    "latest_id": latest_id,
                    "updates": items,
                    "items": items,
                    "call": call_snapshot,
                },
            )
            return

        if parsed.path == "/api/storage":
            self._send_json(
                200,
                {
                    "ok": True,
                    "app_name": APP_NAME,
                    "appdata_dir": str(APPDATA_DIR),
                    "updates_file": str(UPDATES_FILE),
                },
            )
            return

        if parsed.path == "/api/push":
            params = parse_qs(parsed.query)
            msg = params.get("msg", ["Test alert from IKL JARVIS server."])[0].strip()
            if not msg:
                msg = "Test alert from IKL JARVIS server."

            entry = _append_update(msg)
            self._send_json(200, {"ok": True, "queued": entry})
            return

        if parsed.path == "/api/call/status":
            params = parse_qs(parsed.query)
            try:
                since_seq = int(params.get("since", ["0"])[0])
            except ValueError:
                since_seq = 0
            direction = params.get("dir", ["to-phone"])[0]

            with CALL_LOCK:
                source_list = (
                    CALL_STATE["from_phone_audio"]
                    if direction == "from-phone"
                    else CALL_STATE["to_phone_audio"]
                )
                new_chunks = [c for c in source_list if c["seq"] > since_seq]
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "call_id": CALL_STATE["call_id"],
                        "status": CALL_STATE["status"],
                        "caller": CALL_STATE["caller"],
                        "reason": CALL_STATE["reason"],
                        "seq": CALL_STATE["seq"],
                        "audio": new_chunks,
                    },
                )
            return

        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path in ("/api/updates", "/api/push"):
            data = self._read_json_or_raw()
            msg = str(
                data.get("message")
                or data.get("msg")
                or data.get("text")
                or data.get("raw")
                or ""
            ).strip()

            if not msg:
                msg = "Test alert from IKL JARVIS server."

            entry = _append_update(msg)
            self._send_json(200, {"ok": True, "queued": entry})
            return

        if parsed.path in ("/api/call/ring", "/api/call/initiate"):
            data = self._read_json_or_raw()
            caller = str(data.get("caller") or "JARVIS").strip() or "JARVIS"
            reason = str(
                data.get("reason")
                or (
                    "Autonomous call initiated by JARVIS"
                    if parsed.path.endswith("/initiate")
                    else "Incoming live link from laptop"
                )
            ).strip()
            force = bool(data.get("force", parsed.path.endswith("/ring")))
            snap, initiated = _trigger_jarvis_call(caller=caller, reason=reason, force=force)
            if not initiated:
                with CALL_LOCK:
                    current_snap = {
                        "call_id": CALL_STATE["call_id"],
                        "status": CALL_STATE["status"],
                        "caller": CALL_STATE["caller"],
                        "reason": CALL_STATE["reason"],
                    }
                self._send_json(200, {"ok": True, "throttled": True, "call": current_snap})
                return
            self._send_json(200, {"ok": True, "call": snap})
            return

        if parsed.path == "/api/call/answer":
            with CALL_LOCK:
                if CALL_STATE["call_id"] is None:
                    CALL_STATE["call_id"] = str(uuid.uuid4())[:8]
                CALL_STATE["status"] = "active"
                snap = {
                    "call_id": CALL_STATE["call_id"],
                    "status": CALL_STATE["status"],
                    "caller": CALL_STATE["caller"],
                    "reason": CALL_STATE["reason"],
                }
            self._send_json(200, {"ok": True, "call": snap})
            return

        if parsed.path == "/api/call/hangup":
            with CALL_LOCK:
                CALL_STATE["status"] = "ended"
                snap = {
                    "call_id": CALL_STATE["call_id"],
                    "status": CALL_STATE["status"],
                }
            self._send_json(200, {"ok": True, "call": snap})
            return

        if parsed.path in ("/api/call/audio/to-phone", "/api/call/audio/from-phone"):
            data = self._read_json_or_raw()
            b64_data = str(data.get("b64") or data.get("audio_b64") or "").strip()
            mime = str(data.get("mime") or "audio/webm").strip()
            text = str(data.get("text") or "").strip()

            if b64_data:
                try:
                    base64.b64decode(b64_data, validate=True)
                except Exception:
                    self._send_json(400, {"ok": False, "error": "Invalid base64 audio"})
                    return

            with CALL_LOCK:
                chunk = {
                    "seq": _next_call_seq(),
                    "mime": mime,
                    "b64": b64_data,
                    "text": text,
                    "ts": int(time.time()),
                }
                target = (
                    CALL_STATE["to_phone_audio"]
                    if parsed.path.endswith("/to-phone")
                    else CALL_STATE["from_phone_audio"]
                )
                target.append(chunk)
                if len(target) > 120:
                    del target[:-120]

            self._send_json(200, {"ok": True, "chunk": {"seq": chunk["seq"], "mime": mime}})
            return

        self.send_error(404, "Endpoint not found")


def main():
    handler = partial(DevStaticHandler, directory=str(ROOT_DIR))
    server = ThreadingHTTPServer((HOST, PORT), handler)
    print(f"[IKL STATIC SERVER] Serving {ROOT_DIR} at http://{HOST}:{PORT}")
    print(f"[IKL APPDATA] User data directory: {APPDATA_DIR}")
    print("[IKL STATIC SERVER] Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n[IKL STATIC SERVER] Shutting down cleanly.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()