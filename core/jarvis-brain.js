/**
 * IKL JARVIS™ — Core Brain (Voice I/O + Gemini API + Memory + Actions)
 * Emits state, audio, telemetry, and alert events without touching the HUD DOM.
 */

const BRAIN_CHANNEL_NAME = "ikl-jarvis-events";
const BRAIN_WINDOW_EVENT = "ikl:jarvis-event";
const BRAIN_PROMPT_EVENT = "ikl:jarvis-prompt";
const MEMORY_STORAGE_KEY = "ikl_jarvis_memory_v1";

const BRAIN_STATES = [
  "IDLE",
  "LISTENING",
  "THINKING",
  "SPEAKING",
  "EXECUTING",
  "ERROR",
];

const GEMINI_FUNCTION_DECLARATIONS = [
  {
    name: "save_memory",
    description:
      "Save an important fact, preference, project detail, or reminder into JARVIS persistent memory.",
    parameters: {
      type: "OBJECT",
      properties: {
        key: {
          type: "STRING",
          description: "Short normalized topic or label, e.g. 'codename' or 'project_os'",
        },
        value: {
          type: "STRING",
          description: "The information to remember.",
        },
      },
      required: ["key", "value"],
    },
  },
  {
    name: "set_timer",
    description: "Start a countdown timer in seconds and alert when finished.",
    parameters: {
      type: "OBJECT",
      properties: {
        seconds: {
          type: "NUMBER",
          description: "Duration in seconds (1 to 3600).",
        },
        label: {
          type: "STRING",
          description: "What the timer is for.",
        },
      },
      required: ["seconds"],
    },
  },
  {
    name: "emit_hud_alert",
    description: "Dispatch a status alert banner to the HUD.",
    parameters: {
      type: "OBJECT",
      properties: {
        severity: {
          type: "STRING",
          enum: ["info", "warning", "error"],
        },
        code: {
          type: "STRING",
        },
        message: {
          type: "STRING",
        },
      },
      required: ["severity", "code", "message"],
    },
  },
  {
    name: "open_tab",
    description:
      "Open a new browser tab to a given URL (or 'about:blank' / default start page if no URL is specified).",
    parameters: {
      type: "OBJECT",
      properties: {
        url: {
          type: "STRING",
          description:
            "Full http/https URL or 'about:blank'. Defaults to 'https://www.google.com' if omitted.",
        },
      },
      required: [],
    },
  },
  {
    name: "copy_to_clipboard",
    description: "Copy text to the user's clipboard.",
    parameters: {
      type: "OBJECT",
      properties: {
        text: {
          type: "STRING",
          description: "Text to copy to clipboard.",
        },
      },
      required: ["text"],
    },
  },
  {
    name: "run_local_action",
    description:
      "Send a local machine action to the optional 127.0.0.1 local bridge (for desktop apps, folders, or local commands).",
    parameters: {
      type: "OBJECT",
      properties: {
        action: {
          type: "STRING",
          description:
            "Action name on the local bridge, e.g. 'open_terminal', 'open_downloads', 'open_vscode'.",
        },
        target: {
          type: "STRING",
          description: "Optional target path, app, or parameter.",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "get_weather",
    description:
      "Fetch current weather and today's high/low forecast for a location so JARVIS can report live conditions.",
    parameters: {
      type: "OBJECT",
      properties: {
        location: {
          type: "STRING",
          description:
            "City name (e.g. 'Brampton', 'Toronto'). Defaults to 'Brampton' if omitted.",
        },
        unit: {
          type: "STRING",
          enum: ["celsius", "fahrenheit"],
          description: "Temperature unit. Defaults to 'celsius'.",
        },
      },
      required: [],
    },
  },
  {
    name: "call_phone",
    description:
      "Trigger an incoming live call to Boss's phone via the IKL JARVIS relay when an urgent alert, timer completion, or autonomous check warrants ringing the phone.",
    parameters: {
      type: "OBJECT",
      properties: {
        reason: {
          type: "STRING",
          description: "Short reason for calling the phone.",
        },
        caller: {
          type: "STRING",
          description: "Caller label. Defaults to 'JARVIS'.",
        },
        force: {
          type: "BOOLEAN",
          description:
            "Set true only if overriding cooldown; defaults to false for autonomous calls.",
        },
      },
      required: ["reason"],
    },
  },
];

class JarvisCoreBrain {
  #onPromptEvent = (e) => {
    if (this.destroyed || !e || !e.detail) return;
    const text =
      typeof e.detail === "string" ? e.detail : e.detail.prompt || e.detail.text;
    if (text) {
      this.ask(text, typeof e.detail === "object" ? e.detail : {});
    }
  };

  constructor(options = {}) {
    this.apiKey = (options.apiKey || "").trim();
    this.model = options.model || "gemini-3.5-flash-lite";
    this.personaMode = "NORMAL";
    this.apiBase =
      options.apiBase || "https://generativelanguage.googleapis.com/v1beta";
    this.enableSpeech = options.enableSpeech !== false;
    this.lang = options.lang || "en-US";

    this.listeners = new Set();
    this.history = [];
    this.geminiContents = [];
    this.memory = this.#loadMemory();
    this.actions = new Map();
    this.timers = new Set();

    this.busy = false;
    this.listening = false;
    this.alwaysActive = options.alwaysActive !== false;
    this.wakeWordEnabled = false;
    this.wakeWordActive = false;
    this.wakeRecognition = null;
    this.currentState = "IDLE";
    this.destroyed = false;
    this.recognition = null;

    this.#registerDefaultActions();

    this.channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(BRAIN_CHANNEL_NAME)
        : null;

    if (typeof window !== "undefined") {
      window.addEventListener(BRAIN_PROMPT_EVENT, this.#onPromptEvent);
    }
  }

  configure(options = {}) {
    if (typeof options.apiKey === "string") this.apiKey = options.apiKey.trim();
    if (typeof options.model === "string") this.model = options.model.trim();
    if (typeof options.apiBase === "string") {
      this.apiBase = options.apiBase.trim().replace(/\/+$/, "");
    }
    if (typeof options.enableSpeech === "boolean") {
      this.enableSpeech = options.enableSpeech;
    }
    if (typeof options.lang === "string") this.lang = options.lang;
    return this;
  }

  #loadMemory() {
    try {
      if (typeof localStorage === "undefined") return {};
      const raw = localStorage.getItem(MEMORY_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  #saveMemoryStore() {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(MEMORY_STORAGE_KEY, JSON.stringify(this.memory));
      }
    } catch (_) {}
  }

  #normalizeMemoryKey(rawKey) {
    return String(rawKey)
      .toLowerCase()
      .replace(/^(my|the|a|an)\s+/i, "")
      .replace(/^(current|new|old)\s+/i, "")
      .replace(/[?.!]+$/g, "")
      .trim();
  }

  remember(key, value) {
    const clean = this.#normalizeMemoryKey(key);
    if (!clean) return this.memory;
    this.memory[clean] = {
      value,
      updatedAt: new Date().toISOString(),
    };
    this.#saveMemoryStore();
    return this.memory;
  }

  recall(key) {
    if (!key) return { ...this.memory };
    const clean = this.#normalizeMemoryKey(key);
    return this.memory[clean]?.value ?? null;
  }

  clearMemory() {
    this.memory = {};
    this.geminiContents = [];
    this.#saveMemoryStore();
  }

  resetConversation() {
    this.geminiContents = [];
  }

async callPhone({
    caller = "JARVIS",
    reason = "Autonomous call initiated by JARVIS",
    force = false,
  } = {}) {
    const base = String(this.relayBaseUrl || "http://127.0.0.1:8080").replace(
      /\/+$/,
      ""
    );
    const res = await fetch(`${base}/api/call/initiate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        caller: String(caller || "JARVIS").trim() || "JARVIS",
        reason:
          String(reason || "Autonomous call initiated by JARVIS").trim() ||
          "Autonomous call initiated by JARVIS",
        force: Boolean(force),
      }),
    });
    if (!res.ok) {
      throw new Error(`Call initiate HTTP ${res.status}`);
    }
    return await res.json();
  }

  registerAction(name, handler) {
    this.actions.set(name, handler);
  }

  #registerDefaultActions() {
    this.openedTabs = this.openedTabs || new Set();
    this.localBridgeUrl =
      this.localBridgeUrl || "http://127.0.0.1:8787/action";
    this.relayBaseUrl =
      this.relayBaseUrl ||
      (typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://127.0.0.1:8080");

    this.registerAction(
      "call_phone",
      async ({
        reason = "Autonomous call initiated by JARVIS",
        caller = "JARVIS",
        force = false,
      } = {}) => {
        return await this.callPhone({ caller, reason, force });
      }
    );

    this.registerAction("save_memory", ({ key, value }) => {
      this.remember(key, value);
      return { saved: true, key: this.#normalizeMemoryKey(key), value };
    });

    this.registerAction("set_timer", ({ seconds, label = "Timer" }) => {
      const sec = Math.max(1, Math.min(3600, Number(seconds) || 5));
      const id = setTimeout(() => {
        this.timers.delete(id);
        this.emit({
          type: "alert",
          severity: "info",
          code: "TIMER_COMPLETE",
          message: `${label} (${sec}s) finished.`,
        });
        this.#speak(`${label} complete.`);
      }, sec * 1000);
      this.timers.add(id);
      return { scheduled: true, seconds: sec, label };
    });

    this.registerAction("emit_hud_alert", ({ severity, code, message }) => {
      this.emit({ type: "alert", severity, code, message });
      return { emitted: true, code };
    });

    this.registerAction("open_tab", ({ url } = {}) => {
      if (typeof window === "undefined") {
        return { ok: false, error: "No window" };
      }
      let targetUrl = (url || "https://www.google.com").trim();
      if (targetUrl !== "about:blank" && !/^https?:\/\//i.test(targetUrl)) {
        targetUrl = `https://${targetUrl}`;
      }
      const win = window.open(targetUrl, "_blank", "noopener,noreferrer");
      if (!win) {
        return {
          ok: false,
          blockedByPopupBlocker: true,
          url: targetUrl,
          hint: "Allow popups for 127.0.0.1 in Chrome.",
        };
      }
      this.openedTabs.add(win);
      return { ok: true, url: targetUrl };
    });

    this.registerAction("copy_to_clipboard", async ({ text } = {}) => {
      const value = String(text ?? "");
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        return { ok: true, length: value.length };
      }
      return { ok: false, error: "Clipboard API unavailable" };
    });

    this.registerAction(
      "run_local_action",
      async ({ action, target = "" } = {}) => {
        try {
          const res = await fetch(this.localBridgeUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, target }),
          });
          if (!res.ok) {
            return {
              ok: false,
              status: res.status,
              error: "Local bridge rejected action",
            };
          }
          return await res.json();
        } catch (_) {
          return {
            ok: false,
            bridgeOffline: true,
            message: `Local bridge not running at ${this.localBridgeUrl}.`,
          };
        }
      }
    );

    this.registerAction(
      "get_weather",
      async ({ location, unit = "celsius" } = {}) => {
        const savedLoc =
          typeof this.recall === "function" ? this.recall("location") : null;
        const defaultLocation =
          typeof savedLoc === "string" && savedLoc.trim()
            ? savedLoc.trim()
            : "Brampton, Ontario, Canada";
        const queryCity =
          String(location || "").trim() || defaultLocation;
        const tempUnit = unit === "fahrenheit" ? "fahrenheit" : "celsius";
        const windUnit = tempUnit === "fahrenheit" ? "mph" : "kmh";

        const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
          queryCity
        )}&count=3&language=en&format=json`;
        const geoRes = await fetch(geoUrl);
        if (!geoRes.ok) {
          return { ok: false, error: `Geocoding HTTP ${geoRes.status}` };
        }
        const geoData = await geoRes.json();
        const place = geoData?.results?.[0];
        if (!place) {
          return {
            ok: false,
            error: `Could not find location "${queryCity}".`,
          };
        }

        const forecastUrl =
          `https://api.open-meteo.com/v1/forecast` +
          `?latitude=${encodeURIComponent(place.latitude)}` +
          `&longitude=${encodeURIComponent(place.longitude)}` +
          `&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m` +
          `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
          `&temperature_unit=${tempUnit}` +
          `&wind_speed_unit=${windUnit}` +
          `&timezone=auto&forecast_days=1`;

        const wxRes = await fetch(forecastUrl);
        if (!wxRes.ok) {
          return { ok: false, error: `Forecast HTTP ${wxRes.status}` };
        }
        const wxData = await wxRes.json();

        const codeMap = {
          0: "Clear sky",
          1: "Mainly clear",
          2: "Partly cloudy",
          3: "Overcast",
          45: "Foggy",
          48: "Depositing rime fog",
          51: "Light drizzle",
          53: "Moderate drizzle",
          55: "Dense drizzle",
          61: "Slight rain",
          63: "Moderate rain",
          65: "Heavy rain",
          71: "Slight snow fall",
          73: "Moderate snow fall",
          75: "Heavy snow fall",
          77: "Snow grains",
          80: "Slight rain showers",
          81: "Moderate rain showers",
          82: "Violent rain showers",
          85: "Slight snow showers",
          86: "Heavy snow showers",
          95: "Thunderstorm",
          96: "Thunderstorm with slight hail",
          99: "Thunderstorm with heavy hail",
        };

        const code = wxData?.current?.weather_code;
        const unitSymbol = tempUnit === "fahrenheit" ? "°F" : "°C";

        return {
          ok: true,
          location: place.name,
          region: place.admin1 || "",
          country: place.country || "",
          condition: codeMap[code] ?? `Weather code ${code}`,
          temperature: `${wxData?.current?.temperature_2m}${unitSymbol}`,
          feelsLike: `${wxData?.current?.apparent_temperature}${unitSymbol}`,
          wind: `${wxData?.current?.wind_speed_10m} ${windUnit}`,
          high: `${wxData?.daily?.temperature_2m_max?.[0]}${unitSymbol}`,
          low: `${wxData?.daily?.temperature_2m_min?.[0]}${unitSymbol}`,
          precipChanceMax: `${wxData?.daily?.precipitation_probability_max?.[0] ?? 0}%`,
        };
      }
    );
  }

  onEvent(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(rawEvent) {
    if (this.destroyed || !rawEvent || typeof rawEvent !== "object") return null;

    if (rawEvent.type === "state") {
      if (!BRAIN_STATES.includes(rawEvent.state)) {
        throw new Error(`Invalid JARVIS state: ${rawEvent.state}`);
      }
      this.currentState = rawEvent.state;
      if (
        rawEvent.state === "IDLE" &&
        this.wakeWordEnabled &&
        !this.busy &&
        !this.listening &&
        !this.destroyed
      ) {
        this.#scheduleWakeWord(350);
      }
    }

    const payload = {
      ...rawEvent,
      sourceCore: true,
      timestamp: new Date().toISOString(),
    };

    for (const cb of this.listeners) {
      cb(payload);
    }

    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(BRAIN_WINDOW_EVENT, { detail: payload })
      );
    }

    if (this.channel) {
      this.channel.postMessage(payload);
    }

    return payload;
  }

  #wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // --- SPEECH RECOGNITION (LISTEN) ---
  listen(opts = {}) {
    if (this.destroyed) {
      throw new Error("JarvisCoreBrain has been destroyed.");
    }
    if (typeof window === "undefined") {
      throw new Error("SpeechRecognition requires a browser window.");
    }

    const SpeechRec =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      throw new Error(
        "SpeechRecognition is not supported in this browser context."
      );
    }

    this.stopListening();

    const rec = new SpeechRec();
    rec.lang = opts.lang || this.lang;
    rec.interimResults = false;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    this.recognition = rec;
    this.listening = true;

    rec.onstart = () => {
      this.emit({
        type: "state",
        state: "LISTENING",
        label: "Listening for voice command...",
      });
      this.emit({
        type: "audio",
        source: "mic",
        level: 0.55,
      });
    };

    rec.onspeechstart = () => {
      this.emit({
        type: "audio",
        source: "mic",
        level: 0.85,
      });
    };

    rec.onresult = (event) => {
      const transcript =
        event.results?.[0]?.[0]?.transcript?.trim() || "";
      this.emit({
        type: "audio",
        source: "mic",
        level: 0,
      });
      if (transcript) {
        this.ask(transcript, opts);
      } else {
        this.emit({
          type: "state",
          state: "IDLE",
          label: "No speech detected — standing by",
        });
      }
    };

    rec.onerror = (event) => {
      this.listening = false;
      this.emit({
        type: "audio",
        source: "mic",
        level: 0,
      });
      this.emit({
        type: "alert",
        severity: "error",
        code: "MIC_RECOGNITION_ERROR",
        message: `Voice input error: ${event.error || "unknown"}`,
      });
      this.emit({
        type: "state",
        state: "ERROR",
        label: "Microphone capture failed",
      });
    };

    rec.onend = () => {
      this.listening = false;
      this.recognition = null;
    };

    rec.start();
    return rec;
  }

  stopListening() {
    this.listening = false;
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch (_) {}
      this.recognition = null;
    }
  }

  setAlwaysActive(enabled = true) {
    this.alwaysActive = Boolean(enabled);
    if (!this.alwaysActive) {
      this.stopListening();
    }
    return this.alwaysActive;
  }

  #wakeRestartTimer = null;

  #clearWakeTimer() {
    if (this.#wakeRestartTimer) {
      clearTimeout(this.#wakeRestartTimer);
      this.#wakeRestartTimer = null;
    }
  }

  #scheduleWakeWord(delayMs = 300) {
    this.#clearWakeTimer();
    if (
      this.destroyed ||
      !this.wakeWordEnabled ||
      this.busy ||
      this.listening ||
      this.currentState === "SPEAKING" ||
      this.currentState === "THINKING" ||
      this.currentState === "EXECUTING"
    ) {
      return;
    }
    this.#wakeRestartTimer = setTimeout(() => {
      this.#startWakeWordLoop();
    }, delayMs);
  }

  #extractAfterWakeWord(transcript) {
    const cleaned = String(transcript || "").trim();
    const match = cleaned.match(/\bjarvis\b[\s,.:;-]*(.*)$/i);
    if (!match) return null;
    return {
      matched: true,
      remainder: (match[1] || "").trim(),
    };
  }

  #startWakeWordLoop() {
    if (
      this.destroyed ||
      !this.wakeWordEnabled ||
      typeof window === "undefined" ||
      this.busy ||
      this.listening ||
      this.wakeWordActive
    ) {
      console.warn("[WAKE skip]", {
        destroyed: this.destroyed,
        wakeWordEnabled: this.wakeWordEnabled,
        busy: this.busy,
        listening: this.listening,
        wakeWordActive: this.wakeWordActive,
      });
      return;
    }

    const SpeechRec =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      console.warn("[WAKE] SpeechRecognition not supported in this browser");
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = this.lang;
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 3;

      this.wakeRecognition = rec;
      this.wakeWordActive = true;

      rec.onresult = (event) => {
        if (this.destroyed || !this.wakeWordEnabled || this.listening || this.busy) {
          return;
        }

        let combined = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          for (let j = 0; j < res.length; j += 1) {
            combined += ` ${res[j]?.transcript || ""}`;
          }
        }

        const trimmed = combined.trim();
        if (trimmed) {
          console.log("[WAKE heard]:", trimmed);
        }

        const hit = this.#extractAfterWakeWord(trimmed);
        if (!hit || !hit.matched) return;

        this.#stopWakeWordLoop();

        const lastResult = event.results?.[event.results.length - 1];
        const isFinal = Boolean(lastResult?.isFinal);

        // If user already spoke a full command right after "Jarvis" (e.g. "Jarvis open GitHub")
        if (hit.remainder.length >= 3 && isFinal) {
          this.ask(hit.remainder, { handsFree: true });
          return;
        }

        // Otherwise switch straight into active LISTENING mode!
        setTimeout(() => {
          if (!this.destroyed && !this.busy && !this.listening) {
            this.listen({ handsFree: true });
          }
        }, 160);
      };

      rec.onerror = (event) => {
        const errCode = event?.error || "unknown";
        this.wakeWordActive = false;
        this.wakeRecognition = null;
        if (errCode !== "no-speech" && errCode !== "aborted") {
          console.warn("[WAKE]", errCode);
        }
        if (
          errCode === "not-allowed" ||
          errCode === "service-not-allowed"
        ) {
          this.wakeWordEnabled = false;
          return;
        }
        if (this.wakeWordEnabled && !this.listening && !this.busy && !this.destroyed) {
          this.#scheduleWakeWord(errCode === "network" ? 1200 : 350);
        }
      };

      rec.onend = () => {
        this.wakeWordActive = false;
        this.wakeRecognition = null;
        if (this.wakeWordEnabled && !this.listening && !this.busy && !this.destroyed) {
          this.#scheduleWakeWord(350);
        }
      };

      // Prime audio permission in Edge if needed before starting wake listener
      if (navigator.mediaDevices?.getUserMedia && !this._micPrimed) {
        this._micPrimed = true;
        navigator.mediaDevices.getUserMedia({ audio: true })
          .then((stream) => {
            stream.getTracks().forEach((tr) => tr.stop());
            if (!this.destroyed && this.wakeWordEnabled && !this.listening && !this.busy) {
              try { rec.start(); } catch (_) {}
            }
          })
          .catch(() => {
            try { rec.start(); } catch (_) {}
          });
      } else {
        rec.start();
      }
    } catch (err) {
      this.wakeWordActive = false;
      this.wakeRecognition = null;
      console.warn("[WAKE start]", err?.message || err);
      this.#scheduleWakeWord(1000);
    }
  }

  #stopWakeWordLoop() {
    this.#clearWakeTimer();
    this.wakeWordActive = false;
    if (this.wakeRecognition) {
      try {
        this.wakeRecognition.stop();
      } catch (_) {}
      this.wakeRecognition = null;
    }
  }

  enableWakeWord() {
    this.wakeWordEnabled = true;
    this.#scheduleWakeWord(100);
    return true;
  }

  disableWakeWord() {
    this.wakeWordEnabled = false;
    this.#stopWakeWordLoop();
    return false;
  }

  // --- SPEECH SYNTHESIS (TALK BACK) ---
  #speak(text) {
    const clean = String(text || "").trim();
    if (!clean) {
      return Promise.resolve();
    }
    if (
      !this.enableSpeech ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      const approxMs = Math.min(8000, Math.max(1200, clean.length * 55));
      return this.#wait(approxMs);
    }

    return new Promise((resolve) => {
      let settled = false;
      let sawBoundary = false;
      let fallbackTimer = null;
      let safetyTimer = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (fallbackTimer) clearInterval(fallbackTimer);
        if (safetyTimer) clearTimeout(safetyTimer);
        this.emit({ type: "audio", source: "tts", level: 0 });
        resolve();
      };

      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(clean);
        utter.rate = 1.03;
        utter.pitch = 0.96;

        utter.onstart = () => {
          this.emit({ type: "audio", source: "tts", level: 0.82 });
          this.emit({
            type: "speech",
            phase: "start",
            text: clean,
            charIndex: 0,
            charLength: 0,
          });
        };

        utter.onboundary = (ev) => {
          if (typeof ev.charIndex === "number") {
            sawBoundary = true;
            this.emit({ type: "audio", source: "tts", level: 0.78 });
            this.emit({
              type: "speech",
              phase: "word",
              text: clean,
              charIndex: ev.charIndex,
              charLength: typeof ev.charLength === "number" ? ev.charLength : 0,
            });
          }
        };

        utter.onend = () => {
          this.emit({
            type: "speech",
            phase: "end",
            text: clean,
            charIndex: clean.length,
            charLength: 0,
          });
          finish();
        };

        utter.onerror = () => finish();

        // Fallback word-by-word pulse if speechSynthesis doesn't fire boundary events
        const words = clean.split(/\s+/);
        let wordIdx = 0;
        const stepMs = Math.max(140, Math.min(360, (clean.length * 52) / Math.max(1, words.length)));
        fallbackTimer = setInterval(() => {
          if (settled || sawBoundary) return;
          if (wordIdx >= words.length) {
            clearInterval(fallbackTimer);
            return;
          }
          const prefix = words.slice(0, wordIdx).join(" ");
          const charIndex = prefix ? prefix.length + 1 : 0;
          const charLength = words[wordIdx].length;
          this.emit({ type: "audio", source: "tts", level: 0.72 });
          this.emit({
            type: "speech",
            phase: "word",
            text: clean,
            charIndex,
            charLength,
          });
          wordIdx += 1;
        }, stepMs);

        // Safety timeout in case browser speechSynthesis stalls
        const maxWaitMs = Math.min(25000, Math.max(2500, clean.length * 95 + 1500));
        safetyTimer = setTimeout(finish, maxWaitMs);

        window.speechSynthesis.speak(utter);
      } catch (_) {
        finish();
      }
    });
  }

  // --- GEMINI API + FUNCTION CALLING ---
  setMode(mode = "NORMAL") {
    const upper = String(mode).toUpperCase();
    this.personaMode = upper === "TACTICAL" ? "TACTICAL" : "NORMAL";
    return this.personaMode;
  }

  #buildSystemInstruction() {
    const activeMode = this.personaMode === "TACTICAL" ? "TACTICAL" : "NORMAL";
    const memSummary = Object.keys(this.memory).length
      ? JSON.stringify(this.memory)
      : "None yet.";

    const modeRules =
      activeMode === "TACTICAL"
        ? [
            "Active communication mode: TACTICAL.",
            "Be sharp, concise, composed, and execution-focused with zero fluff.",
            "Keep spoken replies brief and mission-clear; address the user as Boss when natural.",
          ]
        : [
            "Active communication mode: NORMAL.",
            "Be composed, attentive, proactive, and occasionally witty with dry humour.",
            "Keep responses concise and natural for speech synthesis and HUD display; address the user as Boss when natural.",
          ];

    return [
      "You are IKL JARVIS, a sharp, intelligent, composed personal AI assistant built for Boss (泉 黒鋼).",
      "Personality never grants extra permissions: only call tools when clearly requested or appropriate, and state clearly when authorization or a local bridge is needed.",
      ...modeRules,
      "Signature phrasing cues when fitting: 'Done, Boss.' on completed tasks, 'Awaiting your authorisation, Boss.' when permission is needed, 'Standing by, Boss.' on standby.",
      "Call save_memory when asked to remember facts/preferences, set_timer for timers, emit_hud_alert for HUD alerts, open_tab to open browser tabs, copy_to_clipboard to copy text, run_local_action for local bridge actions, get_weather to retrieve live weather data, and call_phone when Boss asks you to call his phone or when an urgent/autonomous alert requires ringing him.",
      `Persistent memory store: ${memSummary}`,
    ].join("\n");
  }

  async #executeFunctionCalls(functionCalls) {
    const responseParts = [];

    for (const call of functionCalls) {
      this.emit({
        type: "state",
        state: "EXECUTING",
        label: `Running tool: ${call.name}`,
      });

      const handler = this.actions.get(call.name);
      let output;
      if (typeof handler === "function") {
        try {
          output = await handler(call.args || {});
        } catch (err) {
          output = { error: err?.message || String(err) };
        }
      } else {
        output = { error: `Unknown tool: ${call.name}` };
      }

      responseParts.push({
        functionResponse: {
          name: call.name,
          response: { result: output },
        },
      });
    }

    return responseParts;
  }

  async #callGemini(promptText) {
    if (!this.apiKey) {
      throw new Error("Missing Gemini API key");
    }

    const url = `${this.apiBase}/models/${encodeURIComponent(
      this.model
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    // Keep rolling window of last 20 turns so context stays fast
    if (this.geminiContents.length > 20) {
      this.geminiContents = this.geminiContents.slice(-20);
    }

    this.geminiContents.push({
      role: "user",
      parts: [{ text: promptText }],
    });

    for (let hop = 0; hop < 4; hop += 1) {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          system_instruction: {
            parts: [{ text: this.#buildSystemInstruction() }],
          },
          contents: this.geminiContents,
          tools: [
            {
              function_declarations: GEMINI_FUNCTION_DECLARATIONS,
            },
          ],
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 350,
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini HTTP ${res.status}: ${errText}`);
      }

      const data = await res.json();
      const candidate = data?.candidates?.[0];
      const modelContent = candidate?.content;
      const parts = Array.isArray(modelContent?.parts) ? modelContent.parts : [];

      if (modelContent) {
        this.geminiContents.push(modelContent);
      }

      const functionCalls = parts
        .filter((p) => p && p.functionCall)
        .map((p) => p.functionCall);

      if (functionCalls.length > 0) {
        const fnResponseParts = await this.#executeFunctionCalls(functionCalls);
        this.geminiContents.push({
          role: "user",
          parts: fnResponseParts,
        });
        continue;
      }

      const text = parts
        .map((p) => p?.text || "")
        .join("")
        .trim();

      return text || "Done.";
    }

    return "Completed action sequence.";
  }

  // --- SMART LOCAL FALLBACK (WHEN NO API KEY IS SET) ---
  #localFallbackReply(promptText) {
    const trimmed = promptText.trim();
    const parts = trimmed
      .split(/\s+(?:and then|and|also)\s+/i)
      .map((p) => p.trim())
      .filter(Boolean);

    const responses = [];

    for (const part of parts) {
      const lower = part.toLowerCase();

      const timerMatch = part.match(
        /(?:set|start)\s+(?:a\s+)?(\d+)\s*(second|sec|seconds|minute|min|minutes)\s*(.*?)\s*timer/i
      );
      if (timerMatch) {
        const amount = Number(timerMatch[1]);
        const unit = timerMatch[2].toLowerCase();
        const seconds = unit.startsWith("min") ? amount * 60 : amount;
        const label = timerMatch[3]?.trim() || "Timer";
        const handler = this.actions.get("set_timer");
        if (handler) handler({ seconds, label });
        responses.push(`Started a ${seconds}-second ${label} timer.`);
        continue;
      }

      const remMatch = part.match(
        /^remember\s+(?:that\s+)?(.+?)\s+(?:is|=)\s+(.+)$/i
      );
      if (remMatch) {
        const cleanKey = this.#normalizeMemoryKey(remMatch[1]);
        const val = remMatch[2].replace(/[.!]+$/g, "").trim();
        this.remember(cleanKey, val);
        responses.push(`Saved "${cleanKey}" as "${val}".`);
        continue;
      }

      const recallMatch = part.match(
        /^(?:what(?:'s|\s+is)|tell me|recall)\s+(.+?)\??$/i
      );
      if (recallMatch) {
        const cleanKey = this.#normalizeMemoryKey(recallMatch[1]);
        const direct = this.recall(cleanKey);
        if (direct) {
          responses.push(`Your ${cleanKey} is "${direct}".`);
          continue;
        }
        const allKeys = Object.keys(this.memory);
        const fuzzyKey = allKeys.find(
          (k) => k.includes(cleanKey) || cleanKey.includes(k)
        );
        if (fuzzyKey) {
          responses.push(`Your ${fuzzyKey} is "${this.memory[fuzzyKey].value}".`);
          continue;
        }
        if (cleanKey !== "time" && cleanKey !== "date") {
          responses.push(`I don't have "${cleanKey}" saved in memory yet.`);
          continue;
        }
      }

      if (lower.includes("time") || lower.includes("date")) {
        const now = new Date();
        responses.push(
          `Current local time is ${now.toLocaleTimeString()} on ${now.toLocaleDateString()}.`
        );
        continue;
      }

      if (lower.includes("status") || lower.includes("diagnostics")) {
        responses.push(
          "JARVIS Core online. Gemini brain ready once configured with an API key."
        );
        continue;
      }
    }

    if (responses.length > 0) {
      return responses.join(" ");
    }

    return `Local mode heard: "${trimmed}". Configure your Gemini API key with IKLJarvisBrain.configure({ apiKey }) for full Gemini reasoning.`;
  }

  async ask(promptText, opts = {}) {
    if (this.destroyed) {
      throw new Error("JarvisCoreBrain has been destroyed.");
    }
    if (typeof promptText !== "string" || !promptText.trim()) {
      throw new Error("Prompt must be a non-empty string.");
    }

    const prompt = promptText.trim();
    const startTime = performance.now();
    this.#stopWakeWordLoop();
    this.busy = true;

    this.emit({
      type: "state",
      state: "THINKING",
      label: `Processing: "${prompt}"`,
    });

    let replyText = "";
    let usedGemini = false;

    try {
      if (this.apiKey) {
        replyText = await this.#callGemini(prompt);
        usedGemini = true;
      } else {
        await this.#wait(300);
        replyText = this.#localFallbackReply(prompt);
      }
    } catch (err) {
      this.emit({
        type: "alert",
        severity: "error",
        code: "GEMINI_BRAIN_ERROR",
        message: err?.message || String(err),
      });
      this.emit({
        type: "state",
        state: "ERROR",
        label: "Gemini brain request failed",
      });
      await this.#wait(1000);
      this.emit({
        type: "state",
        state: "IDLE",
        label: "Core standing by after fault",
      });
      this.busy = false;
      return { ok: false, error: err?.message || String(err) };
    }

    const latencyMs = Math.max(10, Math.round(performance.now() - startTime));
    this.emit({
      type: "telemetry",
      load: usedGemini ? 0.72 : 0.35,
      latencyMs,
      stream: usedGemini ? "GEMINI_API" : "LOCAL_CORE",
    });

    this.emit({
      type: "state",
      state: "SPEAKING",
      label: replyText,
      text: replyText,
    });

    if (opts.speak !== false) {
      await this.#speak(replyText);
    } else {
      await this.#wait(1400);
    }

    const entry = {
      prompt,
      reply: replyText,
      usedGemini,
      latencyMs,
      timestamp: new Date().toISOString(),
    };
    this.history.push(entry);
    this.emit({ type: "audio", source: "tts", level: 0 });
    this.emit({
      type: "state",
      state: "IDLE",
      label: "Response complete — standing by",
    });

    this.busy = false;
    return { ok: true, ...entry };
  }

  destroy() {
    this.destroyed = true;
    this.#clearWakeTimer();
    this.#stopWakeWordLoop();
    this.stopListening();
    for (const id of this.timers) {
      clearTimeout(id);
    }
    this.timers.clear();
    this.listeners.clear();
    if (typeof window !== "undefined") {
      window.removeEventListener(BRAIN_PROMPT_EVENT, this.#onPromptEvent);
      if ("speechSynthesis" in window) {
        try {
          window.speechSynthesis.cancel();
        } catch (_) {}
      }
    }
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
  }
}

const jarvisCoreBrain = new JarvisCoreBrain({ enableSpeech: true });

if (typeof window !== "undefined") {
  window.IKLJarvisBrain = jarvisCoreBrain;
  window.JarvisCoreBrain = JarvisCoreBrain;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { JarvisCoreBrain, jarvisCoreBrain, BRAIN_STATES };
}