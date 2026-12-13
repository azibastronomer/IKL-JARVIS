from flask import Flask, jsonify, request
from datetime import datetime
import uuid

app = Flask(__name__)
UPDATES = []
ACTIVE_CALL = None

@app.route("/api/updates", methods=["GET"])
def get_updates():
    since = request.args.get("since", "").strip()
    if not since:
        payload = {"updates": UPDATES[-10:]}
    else:
        idx = next((i for i, u in enumerate(UPDATES) if u["id"] == since), None)
        payload = {"updates": UPDATES[idx + 1:] if idx is not None else []}
    if ACTIVE_CALL and ACTIVE_CALL.get("status") == "ringing":
        payload["call"] = ACTIVE_CALL
    return jsonify(payload)

@app.route("/api/call/initiate", methods=["POST"])
def initiate_call():
    global ACTIVE_CALL
    data = request.get_json(force=True, silent=True) or {}
    call_id = str(data.get("call_id") or uuid.uuid4())
    ACTIVE_CALL = {
        "call_id": call_id,
        "status": "ringing",
        "caller": data.get("caller", "JARVIS"),
        "reason": data.get("reason", "JARVIS initiated call"),
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }
    return jsonify({"ok": True, "call": ACTIVE_CALL}), 201

@app.route("/api/alert", methods=["POST"])
def push_alert():
    data = request.get_json(force=True, silent=True) or {}
    item = {
        "id": str(uuid.uuid4()),
        "title": data.get("title", "Home Attention"),
        "message": data.get("message", "Something at home needs your attention, Boss."),
        "speak": data.get("speak", data.get("message", "Boss, something at home needs your attention.")),
        "urgent": bool(data.get("urgent", True)),
        "timestamp": datetime.utcnow().isoformat() + "Z"
    }
    UPDATES.append(item)
    return jsonify({"ok": True, "alert": item}), 201

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8787)
