import { AITutor } from "./ai-tutor.js";
import { authApi } from "./auth.js";

export class SecureExamManager {
  constructor(options = {}) {
    this.options = {
      strictLockdown: options.strictLockdown || false,
      ...options,
    };

    this.suspicionScore = {
      fullscreenExits: 0,
      tabSwitches: 0,
      blurEvents: 0,
      inactiveTime: 0,
      reloadEvents: 0,
    };

    this.isActive = false;
    this.isPaused = false;
    this.startTime = null;
    this.totalInactiveTime = 0;
    this.lastBlurTime = null;

    this.examState = {
      topic: "",
      difficulty: "",
      questions: [],
      userAnswers: {},
      currentIndex: 0,
      timeLeft: 0,
      timeLimitMinutes: 0,
      durationMs: 0,
      timerInterval: null,
      isSubmitted: false,
    };

    this.handlers = {
      fullscreenchange: this.handleFullscreenChange.bind(this),
      visibilitychange: this.handleVisibilityChange.bind(this),
      blur: this.handleBlur.bind(this),
      focus: this.handleFocus.bind(this),
      keydown: this.handleKeyDown.bind(this),
      resize: this.handleResize.bind(this),
      beforeunload: this.handleBeforeUnload.bind(this),
    };
  }

  async initializeExam(topic, difficulty, count, context = "", timeLimitMinutes = 0) {
    this.examState.topic = topic;
    this.examState.difficulty = difficulty;
    this.examState.timeLimitMinutes = timeLimitMinutes;
    this.examState.durationMs = 0;
    this.examState.questions = [];
    this.examState.userAnswers = {};
    this.examState.currentIndex = 0;
    this.examState.isSubmitted = false;
    this.suspicionScore = {
      fullscreenExits: 0,
      tabSwitches: 0,
      blurEvents: 0,
      inactiveTime: 0,
      reloadEvents: 0,
    };
    this.totalInactiveTime = 0;

    const tutor = window.aiTutor || new AITutor();

    await tutor.generateQuestions({
      topic,
      difficulty,
      count,
      context,
      uid: authApi.getCurrentUser()?.uid,
      onBatch: (batch) => {
        if (batch.length === 0) return;

        this.examState.questions.push(...batch);
        const status = document.querySelector("[data-exam-generation-status]");
        if (status) {
          status.textContent = `${this.examState.questions.length} of ${count} questions ready.`;
        }
      },
    });

    if (this.examState.questions.length === 0) {
      throw new Error("No questions could be generated for this topic.");
    }

    this.examState.timeLeft = timeLimitMinutes > 0 ? timeLimitMinutes * 60 : 0;
    return true;
  }

  async startPreExam(onAgreement) {
    if (document.querySelector(".exam-lock-overlay")) {
      return Promise.resolve(true);
    }

    try {
      await document.documentElement.requestFullscreen();
    } catch (e) {
      console.warn("Fullscreen request failed", e);
    }

    return new Promise((resolve) => {
      const overlay = this.createLockOverlay(
        "Exam Requirements",
        "Fullscreen helps keep the exam focused. Leaving fullscreen or switching tabs may be recorded. Copying or selecting text is allowed and does not affect your score.",
        "I agree and wish to begin",
      );

      const btn = overlay.querySelector("button");
      btn.onclick = () => {
        overlay.remove();
        onAgreement();
        resolve(true);
      };
    });
  }

  enableRestrictions() {
    this.isActive = true;
    document.body.classList.add("exam-focus-mode");

    Object.entries(this.handlers).filter(([event]) => event !== "beforeunload").forEach(([event, handler]) => {
      document.addEventListener(event, handler);
    });
    window.addEventListener("beforeunload", this.handlers.beforeunload);

    this.startTime = Date.now();
    this.startTimer();
  }

  disableRestrictions() {
    this.isActive = false;
    document.body.classList.remove("exam-focus-mode");

    Object.entries(this.handlers).filter(([event]) => event !== "beforeunload").forEach(([event, handler]) => {
      document.removeEventListener(event, handler);
    });
    window.removeEventListener("beforeunload", this.handlers.beforeunload);

    this.stopTimer();
  }

  startTimer() {
    this.updateTimerUI();
    if (this.examState.timeLeft <= 0) return;
    this.examState.timerInterval = setInterval(() => {
      this.examState.timeLeft--;
      this.updateTimerUI();
      if (this.examState.timeLeft <= 0) {
        this.submitExam();
      }
    }, 1000);
  }

  stopTimer() {
    clearInterval(this.examState.timerInterval);
  }

  updateTimerUI() {
    const timerEl = document.getElementById("exam-timer");
    if (!timerEl) return;

    if (this.examState.timeLimitMinutes <= 0) {
      timerEl.textContent = "No limit";
      timerEl.style.color = "var(--text-primary)";
      return;
    }

    const mins = Math.floor(this.examState.timeLeft / 60);
    const secs = this.examState.timeLeft % 60;
    timerEl.textContent = `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;

    if (this.examState.timeLeft < 300) {
      timerEl.style.color = "var(--color-wrong)";
    }
  }

  pauseExam(reason) {
    if (this.isPaused) return;
    this.isPaused = true;

    const overlay = this.createLockOverlay(
      "Exam Paused",
      `Reason: ${reason}. Please return to the exam environment to continue.`,
      "Resume Exam",
    );

    const btn = overlay.querySelector("button");
    btn.onclick = async () => {
      try {
        await document.documentElement.requestFullscreen();
      } catch (e) {}
      overlay.remove();
      this.isPaused = false;
    };
  }

  handleFullscreenChange() {
    if (!this.isActive) return;
    if (!document.fullscreenElement) {
      this.suspicionScore.fullscreenExits++;
      this.pauseExam("Fullscreen exited");
      if (
        this.options.strictLockdown &&
        this.suspicionScore.fullscreenExits >= 3
      ) {
        this.autoSubmit("Too many fullscreen exits");
      }
    }
  }

  handleVisibilityChange() {
    if (!this.isActive) return;
    if (document.visibilityState === "hidden") {
      this.suspicionScore.tabSwitches++;
      this.lastBlurTime = Date.now();
      if (this.options.strictLockdown && this.suspicionScore.tabSwitches >= 1) {
        this.pauseExam("Tab switch detected");
      }
    } else {
      if (this.lastBlurTime) {
        this.totalInactiveTime += Date.now() - this.lastBlurTime;
        this.lastBlurTime = null;
      }
    }
  }

  handleBlur() {
    if (!this.isActive) return;
    this.suspicionScore.blurEvents++;
    this.lastBlurTime = Date.now();
    this.pauseExam("Window lost focus");
  }

  handleFocus() {
    if (!this.isActive) return;
    if (this.lastBlurTime) {
      this.totalInactiveTime += Date.now() - this.lastBlurTime;
      this.lastBlurTime = null;
    }
  }

  handleKeyDown(e) {
    if (!this.isActive || ["c", "a"].includes(e.key.toLowerCase())) return;
    const forbidden = ["v", "f", "p", "s"];
    if (e.ctrlKey && forbidden.includes(e.key.toLowerCase())) {
      e.preventDefault();
    }
  }

  handleResize() {
    if (!this.isActive) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (width < 1000 && height < 600) {
      this.suspicionScore.blurEvents++;
    }
  }

  handleBeforeUnload(e) {
    if (!this.isActive) return;
    this.suspicionScore.reloadEvents++;
    e.preventDefault();
    e.returnValue = "";
  }

  autoSubmit(reason) {
    alert(`Exam auto-submitted: ${reason}`);
    this.submitExam();
  }

  submitExam() {
    if (this.examState.isSubmitted) return;
    this.examState.isSubmitted = true;
    this.examState.durationMs = this.startTime ? Date.now() - this.startTime : 0;
    this.stopTimer();
    this.disableRestrictions();
    window.dispatchEvent(new CustomEvent("exam-submitted"));
  }

  calculateIntegrityScore() {
    let penalty = 0;
    penalty += this.suspicionScore.fullscreenExits * 15;
    penalty += this.suspicionScore.tabSwitches * 10;
    penalty += this.suspicionScore.blurEvents * 5;
    penalty += Math.floor(this.totalInactiveTime / 1000) * 2;
    return Math.max(0, 100 - penalty);
  }

  getIntegrityReport() {
    return {
      score: this.calculateIntegrityScore(),
      details: {
        "Fullscreen Exits": this.suspicionScore.fullscreenExits,
        "Tab Switches": this.suspicionScore.tabSwitches,
        "Blur Events": this.suspicionScore.blurEvents,
        "Inactive Time": `${Math.round(this.totalInactiveTime / 1000)} seconds`,
        Reloads: this.suspicionScore.reloadEvents,
      },
    };
  }

  createLockOverlay(title, message, btnText) {
    const overlay = document.createElement("div");
    overlay.className = "exam-lock-overlay";
    overlay.innerHTML = `
      <div class="exam-lock-panel">
        <h2>${title}</h2>
        <p>${message}</p>
        <button class="btn-primary">${btnText}</button>
      </div>
    `;
    document.body.appendChild(overlay);
    return overlay;
  }
}
