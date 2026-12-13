/**
 * IKL JARVIS™ — HUD Visual Adapter
 * Binds read-only state snapshots from JarvisHudStateController to the
 * actual DOM elements in index.html without granting command authority.
 */

class JarvisHudRenderer {
  constructor(controller, options = {}) {
    this.controller = controller;
    this.root =
      options.root ||
      (typeof document !== "undefined" ? document.body : null);
    this.unsubscribe = null;
    this.lastSnapshot = null;

    this.refs = {
      hudCanvas: this.#byId("hudCanvas"),
      alertStack: this.#byId("alertStack"),
      dialogueBanner: this.#byId("dialogueBanner"),
      dialogueSpeaker: this.#byId("dialogueSpeaker"),
      dialogueStateTag: this.#byId("dialogueStateTag"),
      dialogueText: this.#byId("dialogueText"),
      currentModeReadout: this.#byId("currentModeReadout"),
      micStatusText: this.#byId("micStatusText"),
    };
  }

  #byId(id) {
    if (typeof document === "undefined") return null;
    return document.getElementById(id) || null;
  }

  mount() {
    if (!this.controller || typeof this.controller.subscribe !== "function") {
      throw new Error("Valid state controller with subscribe() is required.");
    }
    if (this.unsubscribe) return;

    this.unsubscribe = this.controller.subscribe((snapshot, event) => {
      this.render(snapshot, event);
    });
  }

  render(snapshot, event = null) {
    this.lastSnapshot = snapshot;
    if (!snapshot) return;

    const status = snapshot.status || "IDLE";
    const label = snapshot.statusLabel || "";

    if (this.root && this.root.dataset) {
      this.root.dataset.jarvisState = status;
      this.root.dataset.jarvisAlert = snapshot.alert
        ? snapshot.alert.severity
        : "none";
      this.root.dataset.jarvisAudioLevel = String(snapshot.audio?.level ?? 0);
      this.root.dataset.jarvisLoad = String(snapshot.telemetry?.load ?? 0);
    }

    if (this.refs.hudCanvas) {
      this.refs.hudCanvas.dataset.jarvisState = status;
      this.refs.hudCanvas.dataset.audioSource = snapshot.audio?.source || "none";
      this.refs.hudCanvas.style.setProperty(
        "--jarvis-audio-level",
        String(snapshot.audio?.level ?? 0)
      );
      this.refs.hudCanvas.style.setProperty(
        "--jarvis-telemetry-load",
        String(snapshot.telemetry?.load ?? 0)
      );
    }

    if (this.refs.currentModeReadout) {
      this.refs.currentModeReadout.textContent = status;
    }

    if (this.refs.dialogueStateTag) {
      this.refs.dialogueStateTag.textContent = status;
      this.refs.dialogueStateTag.dataset.state = status;
    }

    if (this.refs.dialogueSpeaker) {
      this.refs.dialogueSpeaker.textContent = "IKL JARVIS";
    }

    if (this.refs.dialogueText && label) {
      this.refs.dialogueText.textContent = label;
    }

    if (this.refs.dialogueBanner) {
      this.refs.dialogueBanner.dataset.state = status;
      this.refs.dialogueBanner.hidden = false;
    }

    if (this.refs.micStatusText) {
      if (snapshot.audio?.source === "mic") {
        const pct = Math.round((snapshot.audio.level ?? 0) * 100);
        this.refs.micStatusText.textContent = `MIC ${pct}%`;
      } else if (status === "LISTENING") {
        this.refs.micStatusText.textContent = "LISTENING";
      } else {
        this.refs.micStatusText.textContent = "STANDBY";
      }
    }

    if (this.refs.alertStack) {
      this.#renderAlerts(snapshot.alert);
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("ikl:jarvis-hud-rendered", {
          detail: { snapshot, event },
        })
      );
    }
  }

  #renderAlerts(alert) {
    const container = this.refs.alertStack;
    if (!container) return;

    const existing = container.querySelector('[data-ikl-managed-alert="true"]');
    if (!alert) {
      if (existing) existing.remove();
      return;
    }

    const card = existing || document.createElement("div");
    card.setAttribute("data-ikl-managed-alert", "true");
    card.dataset.severity = alert.severity || "error";
    card.className =
      "px-3 py-2 rounded border border-red-500/60 bg-red-950/70 text-red-200 text-xs font-mono";
    card.textContent = `[${alert.code}] ${alert.message}`;

    if (!existing) {
      container.prepend(card);
    }
  }

  unmount() {
    if (this.unsubscribe) {
      this.unsubscribe();
      this.unsubscribe = null;
    }
  }
}

if (typeof window !== "undefined") {
  window.IKLJarvisHudRendererClass = JarvisHudRenderer;
  window.IKLJarvisMountRenderer = function mountHudRenderer(options = {}) {
    const ctrl = options.controller || window.IKLJarvisHudController;
    const renderer = new JarvisHudRenderer(ctrl, options);
    renderer.mount();
    window.IKLJarvisHudRenderer = renderer;
    return renderer;
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { JarvisHudRenderer };
}