/**
 * IKL JARVIS™ — HUD Event Listener & Read-Only State Controller
 * Receives events from CustomEvent ("ikl:jarvis-event") or BroadcastChannel
 * ("ikl-jarvis-events") and maintains UI state without command authority.
 */

const HUD_EVENT_CHANNEL = "ikl-jarvis-events";
const HUD_WINDOW_EVENT = "ikl:jarvis-event";

const HUD_STATES = [
  "IDLE",
  "LISTENING",
  "THINKING",
  "SPEAKING",
  "EXECUTING",
  "ERROR",
];

class JarvisHudStateController {
  #handleWindowEvent = (event) => {
    if (this.destroyed || !event || !event.detail) return;
    this.ingest(event.detail);
  };

  #handleChannelMessage = (event) => {
    if (this.destroyed || !event || !event.data) return;
    this.ingest(event.data);
  };

  constructor() {
    this.subscribers = new Set();
    this.seenKeys = new Set();
    this.destroyed = false;

    this.state = {
      status: "IDLE",
      statusLabel: "Core standing by",
      audio: {
        source: null,
        level: 0,
        updatedAt: null,
      },
      alert: null,
      telemetry: {
        load: 0,
        latencyMs: null,
        stream: null,
        updatedAt: null,
      },
      lastEventAt: null,
    };

    if (typeof window !== "undefined") {
      window.addEventListener(HUD_WINDOW_EVENT, this.#handleWindowEvent);
    }

    this.channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(HUD_EVENT_CHANNEL)
        : null;

    if (this.channel) {
      this.channel.addEventListener("message", this.#handleChannelMessage);
    }
  }

  #makeDedupeKey(ev) {
    return `${ev.type}|${ev.timestamp || ""}|${ev.state || ""}|${ev.code || ""}|${ev.level ?? ""}`;
  }

  #markSeen(key) {
    if (this.seenKeys.has(key)) return false;
    this.seenKeys.add(key);
    if (this.seenKeys.size > 200) {
      const oldest = this.seenKeys.values().next().value;
      this.seenKeys.delete(oldest);
    }
    return true;
  }

  ingest(rawEvent) {
    if (this.destroyed || !rawEvent || typeof rawEvent !== "object") {
      return this.getSnapshot();
    }

    const key = this.#makeDedupeKey(rawEvent);
    if (!this.#markSeen(key)) {
      return this.getSnapshot();
    }

    const now = rawEvent.timestamp || new Date().toISOString();
    this.state.lastEventAt = now;

    switch (rawEvent.type) {
      case "state": {
        if (HUD_STATES.includes(rawEvent.state)) {
          this.state.status = rawEvent.state;
          if (typeof rawEvent.label === "string") {
            this.state.statusLabel = rawEvent.label;
          }
          if (rawEvent.state !== "ERROR") {
            this.state.alert = null;
          }
        }
        break;
      }

      case "audio": {
        const numericLevel = Number(rawEvent.level);
        this.state.audio = {
          source: rawEvent.source || "unknown",
          level: Number.isFinite(numericLevel)
            ? Math.max(0, Math.min(1, numericLevel))
            : 0,
          updatedAt: now,
        };
        break;
      }

      case "alert": {
        this.state.alert = {
          severity: rawEvent.severity || "info",
          code: rawEvent.code || "HUD_ALERT",
          message: rawEvent.message || "",
          updatedAt: now,
        };
        break;
      }

      case "telemetry": {
        const numericLoad = Number(rawEvent.load);
        const numericLatency = Number(rawEvent.latencyMs);
        this.state.telemetry = {
          load: Number.isFinite(numericLoad)
            ? Math.max(0, Math.min(1, numericLoad))
            : this.state.telemetry.load,
          latencyMs: Number.isFinite(numericLatency)
            ? numericLatency
            : this.state.telemetry.latencyMs,
          stream: rawEvent.stream || this.state.telemetry.stream,
          updatedAt: now,
        };
        break;
      }

      default:
        break;
    }

    const snapshot = this.getSnapshot();
    for (const fn of this.subscribers) {
      fn(snapshot, rawEvent);
    }
    return snapshot;
  }

  getSnapshot() {
    return {
      status: this.state.status,
      statusLabel: this.state.statusLabel,
      audio: { ...this.state.audio },
      alert: this.state.alert ? { ...this.state.alert } : null,
      telemetry: { ...this.state.telemetry },
      lastEventAt: this.state.lastEventAt,
    };
  }

  subscribe(callback) {
    if (typeof callback !== "function") return () => {};
    this.subscribers.add(callback);
    callback(this.getSnapshot(), null);
    return () => this.subscribers.delete(callback);
  }

  destroy() {
    this.destroyed = true;
    if (typeof window !== "undefined") {
      window.removeEventListener(HUD_WINDOW_EVENT, this.#handleWindowEvent);
    }
    if (this.channel) {
      this.channel.removeEventListener("message", this.#handleChannelMessage);
      this.channel.close();
      this.channel = null;
    }
    this.subscribers.clear();
    this.seenKeys.clear();
  }
}

const hudStateController = new JarvisHudStateController();

if (typeof window !== "undefined") {
  window.IKLJarvisHudController = hudStateController;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    JarvisHudStateController,
    hudStateController,
    HUD_STATES,
  };
}