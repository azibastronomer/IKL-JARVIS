/**
 * IKL JARVIS™ — Independent Mock Event Runner
 * Emits simulated state, audio, alert, and telemetry events without modifying
 * the HUD or executing JARVIS commands.
 */

const EVENT_CHANNEL_NAME = "ikl-jarvis-events";
const WINDOW_EVENT_NAME = "ikl:jarvis-event";

const VALID_STATES = [
  "IDLE",
  "LISTENING",
  "THINKING",
  "SPEAKING",
  "EXECUTING",
  "ERROR",
];

const SCENARIOS = {
  wakeToSpeech: [
    {
      delayMs: 1200,
      event: {
        type: "state",
        state: "IDLE",
        label: "Core standing by — local perimeter quiet",
      },
    },
    {
      delayMs: 1800,
      event: {
        type: "state",
        state: "LISTENING",
        label: "Wake trigger detected — capturing voice input",
      },
    },
    {
      delayMs: 900,
      event: {
        type: "audio",
        source: "mic",
        level: 0.68,
      },
    },
    {
      delayMs: 1600,
      event: {
        type: "state",
        state: "THINKING",
        label: "Parsing intent & local context graph",
      },
    },
    {
      delayMs: 1200,
      event: {
        type: "telemetry",
        load: 0.74,
        latencyMs: 38,
        stream: "COGNITIVE_CORE",
      },
    },
    {
      delayMs: 1500,
      event: {
        type: "state",
        state: "EXECUTING",
        label: "Running local diagnostic routine",
      },
    },
    {
      delayMs: 1800,
      event: {
        type: "state",
        state: "SPEAKING",
        label: "Synthesizing response — all systems nominal",
      },
    },
    {
      delayMs: 1400,
      event: {
        type: "audio",
        source: "tts",
        level: 0.82,
      },
    },
    {
      delayMs: 1500,
      event: {
        type: "state",
        state: "IDLE",
        label: "Response complete — returning to standby",
      },
    },
  ],

  errorCycle: [
    {
      delayMs: 1200,
      event: {
        type: "state",
        state: "EXECUTING",
        label: "Attempting restricted subsystem call",
      },
    },
    {
      delayMs: 1000,
      event: {
        type: "alert",
        severity: "error",
        code: "CORE_POLICY_DENIED",
        message: "Action blocked by JARVIS Core permission boundary.",
      },
    },
    {
      delayMs: 900,
      event: {
        type: "state",
        state: "ERROR",
        label: "Fault state — awaiting recovery",
      },
    },
    {
      delayMs: 2200,
      event: {
        type: "state",
        state: "IDLE",
        label: "Recovered — standby restored",
      },
    },
  ],
};

class JarvisMockEventRunner {
  constructor(options = {}) {
    if (options.scenario && !SCENARIOS[options.scenario]) {
      throw new Error(`Unknown scenario: ${options.scenario}`);
    }

    this.scenarioName = options.scenario || "wakeToSpeech";
    this.loop = Boolean(options.loop);
    this.listeners = new Set();
    this.index = 0;
    this.timerId = null;
    this.running = false;
    this.destroyed = false;

    this.channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(EVENT_CHANNEL_NAME)
        : null;
  }

  #assertActive() {
    if (this.destroyed) {
      throw new Error("JarvisMockEventRunner has been destroyed.");
    }
  }

  onEvent(callback) {
    this.#assertActive();
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  setScenario(name) {
    this.#assertActive();
    if (!SCENARIOS[name]) {
      throw new Error(`Unknown scenario: ${name}`);
    }
    const wasRunning = this.running;
    this.stop();
    this.scenarioName = name;
    this.index = 0;
    if (wasRunning) {
      this.start();
    }
  }

  setLoop(enabled) {
    this.#assertActive();
    this.loop = Boolean(enabled);
  }

  emit(rawEvent) {
    this.#assertActive();
    if (!rawEvent || typeof rawEvent !== "object") return null;

    if (rawEvent.type === "state" && !VALID_STATES.includes(rawEvent.state)) {
      throw new Error(`Invalid JARVIS state: ${rawEvent.state}`);
    }

    const payload = {
      ...rawEvent,
      sourceMock: true,
      timestamp: new Date().toISOString(),
    };

    for (const listener of this.listeners) {
      listener(payload);
    }

    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(new CustomEvent(WINDOW_EVENT_NAME, { detail: payload }));
    }

    if (this.channel) {
      this.channel.postMessage(payload);
    }

    return payload;
  }

  step() {
    this.#assertActive();
    const steps = SCENARIOS[this.scenarioName] || [];
    if (steps.length === 0) return null;

    if (this.index >= steps.length) {
      if (this.loop) {
        this.index = 0;
      } else {
        this.stop();
        return null;
      }
    }

    const currentStep = steps[this.index];
    this.index += 1;
    return this.emit(currentStep.event);
  }

  #scheduleNext() {
    if (!this.running || this.destroyed) return;
    const steps = SCENARIOS[this.scenarioName] || [];

    if (this.index >= steps.length) {
      if (this.loop) {
        this.index = 0;
      } else {
        this.stop();
        return;
      }
    }

    const currentStep = steps[this.index];
    this.timerId = setTimeout(() => {
      if (!this.running || this.destroyed) return;
      this.index += 1;
      this.emit(currentStep.event);
      this.#scheduleNext();
    }, currentStep.delayMs ?? 1000);
  }

  start(options = {}) {
    this.#assertActive();
    if (options.scenario !== undefined) {
      if (!SCENARIOS[options.scenario]) {
        throw new Error(`Unknown scenario: ${options.scenario}`);
      }
      this.scenarioName = options.scenario;
      this.index = 0;
    }
    if (typeof options.loop === "boolean") {
      this.loop = options.loop;
    }
    if (this.running) return;

    this.running = true;
    this.#scheduleNext();
  }

  stop() {
    this.running = false;
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  reset() {
    this.#assertActive();
    this.stop();
    this.index = 0;
  }

  destroy() {
    this.stop();
    this.listeners.clear();
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    this.destroyed = true;
  }
}

const jarvisMockRunner = new JarvisMockEventRunner({
  scenario: "wakeToSpeech",
  loop: false,
});

// Expose globally for browser console / test harness inspection
if (typeof window !== "undefined") {
  window.IKLJarvisMock = {
    runner: jarvisMockRunner,
    scenarios: SCENARIOS,
    validStates: VALID_STATES,
    start: (opts) => jarvisMockRunner.start(opts),
    stop: () => jarvisMockRunner.stop(),
    step: () => jarvisMockRunner.step(),
    loop: (enabled) => jarvisMockRunner.setLoop(enabled),
    reset: () => jarvisMockRunner.reset(),
    emit: (ev) => jarvisMockRunner.emit(ev),
    destroy: () => jarvisMockRunner.destroy(),
  };
}

// Node / CommonJS compatibility if imported outside the browser
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    JarvisMockEventRunner,
    jarvisMockRunner,
    SCENARIOS,
    VALID_STATES,
  };
}