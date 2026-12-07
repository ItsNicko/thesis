import OpenAI from "https://cdn.jsdelivr.net/npm/openai@4.28.0/+esm";
import { dbApi } from "./db.js";
import { authApi } from "./auth.js";
import { uiApi } from "./ui.js";

function hasBalancedAnswerLengths(question) {
  const correct = question?.correctAnswer;
  if (typeof correct !== "string" || !Array.isArray(question?.options)) return false;
  return question.options
    .filter((option) => option !== correct)
    .some((option) => option.length > correct.length);
}

function questionSimilarity(left, right) {
  const stopWords = new Set(["the", "and", "for", "with", "from", "that", "this", "which", "what", "when", "where", "does", "was", "were", "are", "into", "about"]);
  const tokens = (value) => new Set(String(value || "").toLowerCase().match(/[a-z0-9]+/g)?.filter((word) => word.length > 2 && !stopWords.has(word)) || []);
  const first = tokens(left);
  const second = tokens(right);
  if (!first.size || !second.size) return 0;
  const overlap = [...first].filter((word) => second.has(word)).length;
  return overlap / (first.size + second.size - overlap);
}

const client = new OpenAI({
  apiKey: "proxy-active",
  baseURL: "https://geminiapi.itsnickofranco.workers.dev",
  dangerouslyAllowBrowser: true,
  timeout: 45_000,
  maxRetries: 0,
  defaultHeaders: {
    "X-App-Key":
      "4f9f3f0f9dfaf4e5d7e6b7d4e0f1a8c2c7e9b4d8f5a1e3c6b2d9f8a7c4e1b6d3",
  },
});

export class AITutor {
  constructor() {
    this.saveQueue = Promise.resolve();
    this.syncStructurePromise = null;
    this.testCatalogPromise = null;
    this.topicContextCache = new Map();
    this.localQuestionCache = new Map();
    this.state = {
      config: {
        topic: "",
        goal: "",
        level: "",
        preference: "",
        difficulty: "",
        sessionLength: "",
      },
      session: {
        sessionId: null,
        mode: document.documentElement.dataset.tutorMode || "learn",
        history: [],
        progress: 0,
        questionsAnswered: 0,
        totalCorrect: 0,
        mastery: {
          strong: new Set(),
          weak: new Set(),
          scores: {}, // topic -> score
        },
        isWaitingForConfidence: false,
        pendingConcept: "",
        isResponding: false,
        lastAnswerCorrect: null,
      },
      recentLog: {
        sessions: [],
        sessionPage: 0,
        expandedSessionId: null,
        messagePage: {}, // sessionId -> pageIndex
      },
    };

    console.log("AI Tutor: Initializing...");
    this.initListeners();
  }

  initListeners() {
    // Setup form
    document
      .getElementById("ai-start-session-btn")
      ?.addEventListener("click", () => this.startSession());

    // Dropdowns in setup
    this.setupDropdown("ai-goal-selector", "exam-prep");
    this.setupDropdown("ai-level-selector", "beginner");
    this.setupDropdown("ai-pref-selector", "first-principles");
    this.setupDropdown("ai-diff-selector", "balanced");
    this.setupDropdown("ai-session-selector", "15");

    // Learning interface
    document
      .getElementById("ai-send-btn")
      ?.addEventListener("click", () => this.handleSendMessage());
    document
      .getElementById("ai-user-input")
      ?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          this.handleSendMessage();
        }
      });

    // Confidence buttons
    document.querySelectorAll(".conf-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const level = Number(e.currentTarget.dataset.level);
        this.handleConfidenceSubmit(level);
      });
    });

    // Reset session
    document
      .getElementById("ai-reset-session-btn")
      ?.addEventListener("click", () => this.resetSession());

    // History
    document
      .getElementById("ai-history-btn")
      ?.addEventListener("click", () => this.showHistory());
    document
      .getElementById("ai-history-close")
      ?.addEventListener("click", () => this.closeHistory());

    this.loadRecentLog();

    // Global click to close dropdowns
    document.addEventListener("click", (e) => {
      document.querySelectorAll(".custom-dropdown").forEach((dropdown) => {
        if (!dropdown.contains(e.target)) {
          dropdown.querySelector(".dropdown-menu")?.classList.remove("show");
        }
      });
    });
  }

  setupDropdown(id, defaultValue = "") {
    const container = document.getElementById(id);
    if (!container) {
      return;
    }

    const header = container.querySelector(".dropdown-header");
    const menu = container.querySelector(".dropdown-menu");

    if (!header || !menu) {
      return;
    }

    const defaultItem = [...menu.querySelectorAll(".dropdown-item")]
      .find((item) => item.dataset.value === defaultValue);
    if (defaultItem) {
      header.textContent = defaultItem.textContent.trim();
      container.dataset.value = defaultValue;
    }

    const handleHeaderClick = (e) => {
      e.preventDefault();
      e.stopPropagation();

      document.querySelectorAll(".dropdown-menu").forEach((m) => {
        if (m !== menu) m.classList.remove("show");
      });

      const isShowing = menu.classList.toggle("show");
    };

    header.removeEventListener("click", handleHeaderClick);
    header.addEventListener("click", handleHeaderClick);

    menu.querySelectorAll(".dropdown-item").forEach((item) => {
      item.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();

        const value = item.dataset.value;
        const text = item.textContent.trim();

        header.textContent = text;
        menu.classList.remove("show");
        container.dataset.value = value;
      });
    });
  }

  async startSession() {
    const topicSelector = document.getElementById("ai-topic-selector");
    const selectedTopic = topicSelector?.dataset.value || "";
    const customTopic = document.getElementById("ai-custom-topic")?.value.trim() || "";
    const topic = selectedTopic === "custom" ? customTopic : selectedTopic;
    if (!topic) {
      alert(selectedTopic === "custom" ? "Enter a custom topic to study." : "Please select a topic to study.");
      document.getElementById("ai-custom-topic")?.focus();
      return;
    }

    this.state.config = {
      topic,
      goal:
        document.getElementById("ai-goal-selector")?.dataset.value || "not-set",
      level:
        document.getElementById("ai-level-selector")?.dataset.value ||
        "not-set",
      preference:
        document.getElementById("ai-pref-selector")?.dataset.value || "not-set",
      difficulty:
        document.getElementById("ai-diff-selector")?.dataset.value || "not-set",
      sessionLength:
        document.getElementById("ai-session-selector")?.dataset.value ||
        "not-set",
    };
    this.state.session.mode =
      document.documentElement.dataset.tutorMode || this.state.session.mode;

    document.getElementById("ai-setup-container").style.display = "none";
    document.getElementById("ai-learning-container").style.display = "grid";

    this.updateDashboard();

    const startButton = document.getElementById("ai-start-session-btn");
    if (startButton) {
      startButton.disabled = true;
      startButton.textContent = "Starting session…";
    }
    this.state.session.sessionId = null;
    this.state.session.history = [];
    try {
      await this.initTutorConversation();
    } finally {
      if (startButton) {
        startButton.disabled = false;
        startButton.textContent = "Start Learning Session";
      }
    }
  }

  async initTutorConversation(userData = null) {
    const systemPrompt = await this.generateSystemPrompt(userData);
    this.state.session.history.push({ role: "system", content: systemPrompt });

    this.addSystemMessage(
      `Session started: ${this.state.config.topic} (${this.state.session.mode} mode)`,
    );

    await this.getTutorResponse(
      `Let's start with a quick recall check: what do you already know about ${this.state.config.topic}?`,
    );
  }

  async getSyncStructure() {
    if (!this.syncStructurePromise) {
      this.syncStructurePromise = fetch(new URL("../sync-structure.json", import.meta.url))
        .then((res) => {
          if (!res.ok) throw new Error(`Context index request failed (${res.status}).`);
          return res.json();
        })
        .catch((error) => {
          this.syncStructurePromise = null;
          throw error;
        });
    }
    return this.syncStructurePromise;
  }

  async getTopicContext(topic) {
    if (this.topicContextCache.has(topic)) return this.topicContextCache.get(topic);
    const contextPromise = this.loadTopicContext(topic);
    this.topicContextCache.set(topic, contextPromise);
    return contextPromise;
  }

  async loadTopicContext(topic) {
    try {
      const sync = await this.getSyncStructure();
      const config = sync[topic];
      if (!config?.context) return "";
      const res = await fetch(new URL(`../${config.context}`, import.meta.url));
      if (!res.ok) throw new Error(`Topic context request failed (${res.status}).`);
      return await res.text();
    } catch (e) {
      console.error("AI Tutor: Failed to fetch topic context:", e);
      this.topicContextCache.delete(topic);
      return "";
    }
  }

  async generateSystemPrompt(userData = null) {
    const { topic, goal, level, preference, difficulty, sessionLength } = this.state.config;
    const context = (await this.getTopicContext(topic)).slice(0, 10_000);
    const modeInstructions = {
      learn: "Explain the idea clearly, give one useful example, then check understanding.",
      quiz: "Ask one focused question at a time. Wait for an answer before explaining it.",
      socratic: "Guide the learner with one targeted question or hint at a time. Do not reveal the answer too early.",
    };
    const learnerContext = userData
      ? `Learner: ${userData.username}; recent results: ${userData.history.slice(-5).map((item) => `${item.testId}: ${item.points} points`).join(", ")}.`
      : "No learner history is available.";

    return `You are the study tutor for ${topic}. Help the learner understand and remember the material without sounding scripted or overly enthusiastic.\n\nLearner details: ${learnerContext}\nGoal: ${goal}; level: ${level}; preference: ${preference}; difficulty: ${difficulty}; session length: ${sessionLength} minutes.\nMode: ${this.state.session.mode}. ${modeInstructions[this.state.session.mode] || modeInstructions.learn}\n\nUse active recall. Ask one clear question at a time, respond directly to the learner's answer, and explain mistakes without shaming them. Keep most replies under 150 words. Vary phrasing naturally; do not add a forced question or praise to every reply. Use the course notes below as the source of truth. If they do not answer something, say so instead of inventing a course-specific fact. Use Markdown and LaTeX only where useful.\n\nAvailable actions: trigger_confidence_check after a meaningful explanation; suggest_notebook for formulas or diagrams worth writing down; summarize_progress at a real milestone; adjust_difficulty when the learner needs a change; trigger_multiple_choice for a short knowledge check. Use actions sparingly.\n\nCourse notes:\n${context || `No course notes are available. Use reliable general knowledge about ${topic} and flag uncertainty.`}`;
  }
  async handleSendMessage() {
    const inputEl = document.getElementById("ai-user-input");
    const message = inputEl.value.trim();
    if (!message) return;

    if (
      this.state.session.isWaitingForConfidence ||
      this.state.session.isResponding
    ) {
      return;
    }

    inputEl.value = "";
    this.addMessage("user", message);
    this.state.session.history.push({ role: "user", content: message });

    await this.getTutorResponse();
  }

  async getTutorResponse(overrideText = null) {
    if (overrideText) {
      this.addMessage("tutor", overrideText);
      this.state.session.history.push({
        role: "assistant",
        content: overrideText,
      });
      void this.saveSession();
      return;
    }

    const history = this.state.session.history;
    const systemMessage = history.find((message) => message.role === "system");
    const recentMessages = history
      .filter((message) => message.role !== "system")
      .slice(-12);
    const conceptSummary = Object.entries(this.state.session.mastery.scores)
      .map(([concept, score]) => `${concept}: ${Math.round(score)}% confidence`)
      .join("; ");
    const chatHistory = [
      ...(systemMessage ? [systemMessage] : []),
      ...(conceptSummary
        ? [{
            role: "system",
            content: `Session recall notes: ${conceptSummary}. Revisit low-confidence ideas later.`,
          }]
        : []),
      ...recentMessages,
    ];
    const thinkingDiv = this.addMessage("tutor", "Thinking…");
    thinkingDiv.classList.add("ai-thinking");
    const sendButton = document.getElementById("ai-send-btn");
    const inputEl = document.getElementById("ai-user-input");
    this.state.session.isResponding = true;
    if (sendButton) sendButton.disabled = true;
    if (inputEl) inputEl.disabled = true;

    const MAX_RETRIES = 2;
    let attempt = 0;
    let response;
    let requestError;

    while (attempt < MAX_RETRIES) {
      try {
        response = await client.chat.completions.create({
          model: "gemma-4-31b-it",
          messages: chatHistory,
          stream: true,
          max_tokens: 700,
          tools: [
            {
              type: "function",
              function: {
                name: "trigger_confidence_check",
                description:
                  "Optionally asks the student to rate confidence after a meaningful explanation. Include the specific concept name.",
                parameters: {
                  type: "object",
                  properties: {
                    concept: {
                      type: "string",
                      description: "The specific concept the student should rate.",
                    },
                  },
                  required: ["concept"],
                },
              },
            },
            {
              type: "function",
              function: {
                name: "suggest_notebook",
                description:
                  "Prompts the student to take out a notebook for complex concepts, formulas, or diagrams.",
                parameters: { type: "object", properties: {} },
              },
            },
            {
              type: "function",
              function: {
                name: "summarize_progress",
                description:
                  "Triggers a summary of the key concepts mastered so far in the session.",
                parameters: { type: "object", properties: {} },
              },
            },
            {
              type: "function",
              function: {
                name: "adjust_difficulty",
                description: "Changes the teaching difficulty level.",
                parameters: {
                  type: "object",
                  properties: {
                    level: {
                      type: "string",
                      enum: ["easy", "balanced", "hard", "exam"],
                      description: "The new difficulty level",
                    },
                  },
                  required: ["level"],
                },
              },
            },
            {
              type: "function",
              function: {
                name: "trigger_multiple_choice",
                description:
                  "Triggers a multiple-choice question UI to test knowledge.",
                parameters: {
                  type: "object",
                  properties: {
                    question: {
                      type: "string",
                      description: "The question to ask",
                    },
                    options: {
                      type: "array",
                      items: { type: "string" },
                      description: "4 possible options",
                    },
                    correctAnswer: {
                      type: "string",
                      description: "The correct option text",
                    },
                  },
                  required: ["question", "options", "correctAnswer"],
                },
              },
            },
          ],
        }, {
          maxRetries: 0,
        });
        break; // Success, exit retry loop
      } catch (e) {
        attempt++;
        const status = Number(e?.status || e?.statusCode);
        const isTransientGatewayError = [502, 503, 504].includes(status);
        if (isTransientGatewayError && attempt < MAX_RETRIES) {
          const delay = 450;
          console.warn(
            `Tutor API ${status} encountered. Retrying once in ${delay}ms.`,
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
        } else {
          requestError = e;
          break;
        }
      }
    }

    try {
      if (requestError) throw requestError;
      let fullResponse = "";
      thinkingDiv.remove();

      const messageDiv = this.addMessage("tutor", "");
      const pendingToolCalls = new Map();
      let renderPending = false;
      let renderFrame;
      const renderResponse = () => {
        renderPending = false;
        messageDiv.innerHTML = this.formatResponse(fullResponse);
        const chat = document.getElementById("ai-chat-history");
        chat.scrollTop = chat.scrollHeight;
      };

      for await (const chunk of response) {
        const delta = chunk.choices[0]?.delta;

        if (delta?.tool_calls) {
          for (const toolCall of delta.tool_calls) {
            const call = pendingToolCalls.get(toolCall.index) || {
              name: "",
              arguments: "",
            };
            call.name += toolCall.function?.name || "";
            call.arguments += toolCall.function?.arguments || "";
            pendingToolCalls.set(toolCall.index, call);
          }
        }

        const content = delta?.content || "";
        fullResponse += content;
        if (content && !renderPending) {
          renderPending = true;
          renderFrame = requestAnimationFrame(renderResponse);
        }
      }

      if (renderPending) {
        cancelAnimationFrame(renderFrame);
        renderResponse();
      }
      if (window.renderMathInElement) {
        renderMathInElement(messageDiv, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
          ],
          throwOnError: false,
        });
      }
      for (const call of pendingToolCalls.values()) {
        try {
          this.handleToolCall(call.name, JSON.parse(call.arguments || "{}"));
        } catch (error) {
          console.error("AI Tutor: Invalid tool call:", error);
        }
      }
      this.state.session.history.push({
        role: "assistant",
        content: fullResponse,
      });
      void this.saveSession();
    } catch (e) {
      if (thinkingDiv) thinkingDiv.remove();
      console.error("Tutor API Error:", e);
      const status = Number(e?.status || e?.statusCode);
      const errorText = status === 429
        ? "The tutor is busy right now. Wait a moment, then retry your question."
        : status >= 500
          ? `The AI service is temporarily unavailable (HTTP ${status}). Your question is still in the chat; try again shortly.`
          : !navigator.onLine
            ? "You appear to be offline. Reconnect, then retry your question."
            : "The tutor could not complete that reply. Your question is still in the chat; try again.";
      const errorMessage = this.addMessage("tutor", errorText);
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.className = "btn-secondary ai-retry-button";
      retryButton.textContent = "Retry response";
      retryButton.addEventListener("click", () => {
        if (this.state.session.isResponding) return;
        errorMessage.remove();
        void this.getTutorResponse();
      });
      errorMessage.appendChild(retryButton);
      void this.saveSession();
    } finally {
      this.state.session.isResponding = false;
      if (sendButton) sendButton.disabled = false;
      if (inputEl) inputEl.disabled = false;
    }
  }

  handleToolCall(name, args) {
    console.log(`AI Tutor Tool Call: ${name}`, args);
    switch (name) {
      case "trigger_confidence_check":
        this.state.session.pendingConcept =
          typeof args.concept === "string"
            ? args.concept.trim().slice(0, 100)
            : "";
        this.triggerConfidenceCheck();
        break;
      case "suggest_notebook":
        this.addSystemMessage(
          "Tutor suggests: Grab a notebook to sketch this out or take some notes.",
        );
        break;
      case "summarize_progress":
        this.addSystemMessage(
          "Milestone reached. You're mastering these concepts.",
        );
        break;
      case "adjust_difficulty":
        this.state.config.difficulty = args.level;
        this.addSystemMessage(`Difficulty adjusted to ${args.level}.`);
        break;
      case "trigger_multiple_choice":
        this.renderMCQuestion(args);
        break;
    }
  }

  renderMCQuestion({ question, options, correctAnswer }) {
    if (
      typeof question !== "string" ||
      !Array.isArray(options) ||
      options.length !== 4 ||
      !options.every((option) => typeof option === "string") ||
      typeof correctAnswer !== "string" ||
      !options.includes(correctAnswer)
    ) {
      console.error("AI Tutor: Ignoring invalid multiple-choice tool call.");
      return;
    }
    const history = document.getElementById("ai-chat-history");
    const container = document.createElement("div");
    container.className = "ai-message tutor";
    container.classList.add("ai-quick-quiz");
    const title = document.createElement("strong");
    title.textContent = "Quick quiz";
    const prompt = document.createElement("p");
    prompt.textContent = question;
    const choices = document.createElement("div");
    choices.className = "mc-options";
    for (const option of options) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mc-opt-btn";
      button.textContent = option;
      choices.append(button);
    }
    container.append(title, prompt, choices);

    container.querySelectorAll(".mc-opt-btn").forEach((btn) => {
      btn.onclick = () => {
        if (this.state.session.isResponding) return;
        const selected = btn.textContent.trim();
        const isCorrect = selected === correctAnswer;
        this.addSystemMessage(
          isCorrect
            ? "Correct. The tutor will help you make the idea stick."
            : `Not quite. The correct answer is: ${correctAnswer}`,
        );
        container
          .querySelectorAll(".mc-opt-btn")
          .forEach((b) => (b.disabled = true));
        this.addMessage("user", selected);
        this.state.session.history.push({
          role: "user",
          content: `Quick quiz: ${question}\nOptions: ${options.join(" | ")}\nMy answer: ${selected}\nResult: ${isCorrect ? "correct" : `incorrect; correct answer: ${correctAnswer}`}.`,
        });
        this.state.session.questionsAnswered++;
        this.updateDashboard();
        void this.getTutorResponse();
      };
    });

    history.appendChild(container);
    history.scrollTop = history.scrollHeight;
  }

  addMessage(role, content) {
    const history = document.getElementById("ai-chat-history");
    const div = document.createElement("div");
    div.className = `ai-message ${role}`;
    div.innerHTML = this.formatResponse(content);
    history.appendChild(div);

    if (window.renderMathInElement) {
      renderMathInElement(div, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
        ],
        throwOnError: false,
      });
    }

    history.scrollTop = history.scrollHeight;
    return div;
  }

  addSystemMessage(content) {
    this.addMessage("system", content);
  }

  formatResponse(text) {
    if (!text) return "";
    let cleanedText = text.replace(/<thought>[\s\S]*?<\/thought>/gi, "");
    if (cleanedText.includes("<thought>")) {
      cleanedText = cleanedText.split("<thought>")[0];
    }
    const thinkingPattern =
      /^(\s*[\*\-]\s*(Student's answer|Assessment|Plan|Validate|Synthesis|Socratic|Interleaving|Praise|Challenge):.*(\r?\n|$))+/i;
    cleanedText = cleanedText.replace(thinkingPattern, "").trim();

    return cleanedText
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.*?)\*/g, "<em>$1</em>")
      .replace(/^\s*[\*\-]\s+(.*)$/gm, "<li>$1</li>")
      .replace(/(<li>.*<\/li>)+/g, (match) => `<ul>${match}</ul>`)
      .replace(/\n/g, "<br>");
  }

  triggerConfidenceCheck() {
    const confidenceContainer = document.getElementById(
      "ai-confidence-container",
    );
    if (confidenceContainer) {
      confidenceContainer.style.display = "flex";
      this.state.session.isWaitingForConfidence = true;
    }
  }

  handleConfidenceSubmit(level) {
    if (!Number.isInteger(level) || level < 1 || level > 5) return;
    this.state.session.isWaitingForConfidence = false;
    document.getElementById("ai-confidence-container").style.display = "none";
    document
      .querySelectorAll(".conf-btn")
      .forEach((b) => b.classList.remove("active"));
    const concept =
      this.state.session.pendingConcept ||
      this.state.config.topic ||
      "General understanding";
    this.state.session.pendingConcept = "";
    this.addSystemMessage(`Confidence for ${concept}: ${level}/5`);
    this.state.session.questionsAnswered++;
    this.updateMastery(level, concept);
    this.updateDashboard();
    void this.saveSession();
  }

  updateMastery(confidence, concept) {
    const scores = this.state.session.mastery.scores;
    const previousScore = scores[concept];
    scores[concept] =
      previousScore === undefined
        ? confidence * 20
        : Math.round(previousScore * 0.6 + confidence * 20 * 0.4);
    if (scores[concept] >= 80) {
      this.state.session.mastery.strong.add(concept);
      this.state.session.mastery.weak.delete(concept);
    } else if (scores[concept] <= 40) {
      this.state.session.mastery.weak.add(concept);
      this.state.session.mastery.strong.delete(concept);
    } else {
      this.state.session.mastery.strong.delete(concept);
      this.state.session.mastery.weak.delete(concept);
    }
  }

  async generateQuestions({
    topic,
    difficulty,
    count = 5,
    existingQuestions = [],
    context = "",
    uid = null,
    onBatch = null,
  }) {
    const requestedCount = Math.max(1, Math.min(50, Math.floor(Number(count) || 5)));
    const existing = [...existingQuestions];
    const [contextResult, savedResult] = await Promise.allSettled([
      context ? Promise.resolve(context) : this.getTopicContext(topic),
      uid ? dbApi.fetchGeneratedQuestions(uid, topic) : Promise.resolve([]),
    ]);
    const finalContext = contextResult.status === "fulfilled"
      ? String(contextResult.value || "").slice(0, 14000)
      : "";
    const savedQuestions = savedResult.status === "fulfilled" ? savedResult.value : [];
    if (savedResult.status === "fulfilled") existing.push(...savedQuestions);
    else console.warn("AI Tutor: Saved questions could not be loaded:", savedResult.reason);

    const questionKey = (question) => String(question?.question || "")
      .trim()
      .toLocaleLowerCase();
    const seen = new Set(existing.map(questionKey).filter(Boolean));
    const allQuestions = [];
    const modelQuestions = [];
    const batchErrors = [];
    let rateLimited = false;
    let emptyBatchCount = 0;

    while (allQuestions.length < requestedCount) {
      const batchSize = Math.min(10, requestedCount - allQuestions.length);
      const exclusionList = [...new Set(existing.map(questionKey).filter(Boolean))]
        .slice(-12)
        .map((question) => question.slice(0, 180))
        .join("\n");
      const systemPrompt = `Write clear, accurate ${difficulty || "balanced"} multiple-choice study questions about ${topic}. Use the supplied course material when available. Return JSON only, shaped as {"questions":[{"question":"...","options":["...","...","...","..."],"correctAnswer":"exact option text","Help":"brief explanation","topic":"subtopic"}]}. Make exactly four distinct, plausible options, use one unambiguous correct answer, and avoid duplicates. The correct answer must be shorter than at least one incorrect option; keep all options similar in length so answer length does not reveal the key.\n\nCourse material:\n${finalContext || `Use reliable knowledge about ${topic}.`}\n\nRecently used questions to avoid:\n${exclusionList || "None."}`;
      const userPrompt = `Create ${batchSize} new questions. Keep every answer in the options array exactly as written.`;

      try {
        let response;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            response = await client.chat.completions.create({
              model: "gemma-4-31b-it",
              messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userPrompt },
              ],
              response_format: { type: "json_object" },
              max_tokens: 3_000,
            }, { maxRetries: 0 });
            break;
          } catch (error) {
            const status = Number(error?.status || error?.statusCode);
            if (attempt === 0 && [502, 503, 504].includes(status)) {
              await new Promise((resolve) => setTimeout(resolve, 450));
              continue;
            }
            throw error;
          }
        }

        let raw = response?.choices?.[0]?.message?.content;
        if (typeof raw !== "string" || !raw.trim()) {
          throw new Error("The AI service returned an empty question batch.");
        }
        raw = raw.replace(/<thought>[\s\S]*?<\/thought>/gi, "").trim();
        raw = raw.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
        const parsed = JSON.parse(raw);
        const candidates = Array.isArray(parsed)
          ? parsed
          : parsed.questions || parsed.tests || [];
        const valid = [];
        for (const question of candidates) {
          const key = questionKey(question);
          const isValid = question &&
            typeof question.question === "string" && question.question.trim() &&
            Array.isArray(question.options) && question.options.length === 4 &&
            question.options.every((option) => typeof option === "string" && option.trim()) &&
            new Set(question.options).size === 4 &&
            typeof question.correctAnswer === "string" &&
            question.options.includes(question.correctAnswer) &&
            hasBalancedAnswerLengths(question) &&
            ![...existing, ...valid].some((prior) => questionSimilarity(question.question, prior.question) >= 0.72);
          if (isValid && key && !seen.has(key) && valid.length < batchSize) {
            valid.push(question);
            seen.add(key);
          }
        }

        if (!valid.length) {
          emptyBatchCount++;
          if (emptyBatchCount < 3) continue;
          throw new Error("The AI service returned no usable, distinct questions.");
        }
        emptyBatchCount = 0;
        for (const question of valid) {
          question.question = question.question.trim();
          question.Help = typeof question.Help === "string" ? question.Help : "Review why this option fits the concept.";
          question.topic = typeof question.topic === "string" && question.topic.trim()
            ? question.topic.trim()
            : topic;
          seen.add(questionKey(question));
        }
        allQuestions.push(...valid);
        modelQuestions.push(...valid);
        existing.push(...valid);
        onBatch?.(valid);
      } catch (error) {
        batchErrors.push(error);
        const status = Number(error?.status || error?.statusCode);
        rateLimited ||= status === 429;
        console.error(`AI Tutor: Question batch stopped after ${allQuestions.length} usable questions:`, error);
        // A 500 from this Worker is not helped by making more sequential calls.
        break;
      }
    }

    if (allQuestions.length < requestedCount) {
      let localQuestions = [];
      try {
        localQuestions = await this.getLocalQuestions(topic, requestedCount, existing);
      } catch (error) {
        console.warn("AI Tutor: Local question fallback could not be loaded:", error);
      }
      const sessionSeen = new Set(existingQuestions.map(questionKey).filter(Boolean));
      const savedFallback = [];
      const localFallback = [];
      const collectFallback = (questions, target) => questions.forEach((question) => {
        const key = questionKey(question);
        const valid = typeof question?.question === "string" &&
          Array.isArray(question.options) && question.options.length === 4 &&
          typeof question.correctAnswer === "string" &&
            question.options.includes(question.correctAnswer) &&
            hasBalancedAnswerLengths(question) &&
            !existing.some((prior) => questionSimilarity(question.question, prior.question) >= 0.72);
        if (!valid || !key || sessionSeen.has(key)) return;
        sessionSeen.add(key);
        target.push(question);
      });
      collectFallback(savedQuestions, savedFallback);
      collectFallback(localQuestions, localFallback);
      const fallback = [...savedFallback, ...localFallback]
        .slice(0, requestedCount - allQuestions.length);
      if (fallback.length) {
        uiApi.showToast(
          savedFallback.length
            ? "AI generation is unavailable. Reusing questions saved from earlier sessions."
            : rateLimited
              ? "AI is rate-limited right now. Using questions from this course instead."
              : "AI question generation is unavailable. Using questions from this course instead.",
          "info",
        );
        allQuestions.push(...fallback);
        onBatch?.(fallback);
      }
    }

    if (allQuestions.length < requestedCount) {
      const status = Number(batchErrors[0]?.status || batchErrors[0]?.statusCode);
      const cause = status
        ? `The AI question service returned HTTP ${status}.`
        : batchErrors[0]?.message || "The AI question service could not be reached.";
      throw new Error(
        `Only ${allQuestions.length} of ${requestedCount} questions are available for ${topic}. ${cause} Try again later or choose a course with a question bank.`,
        batchErrors.length ? { cause: batchErrors[0] } : undefined,
      );
    }

    if (uid && modelQuestions.length > 0) {
      void dbApi.saveGeneratedQuestions(uid, topic, modelQuestions).catch((error) => {
        console.error("AI Tutor: Failed to save generated questions:", error);
        uiApi.showToast("Questions are ready, but your saved question history could not be updated.", "error");
      });
    }
    return allQuestions;
  }
  async getLocalQuestions(topic, count, existingQuestions) {
    if (!this.testCatalogPromise) {
      this.testCatalogPromise = fetch(new URL("./tests.json", import.meta.url))
        .then((response) => {
          if (!response.ok) throw new Error(`Failed to load local test list (${response.status}).`);
          return response.json();
        })
        .catch((error) => {
          this.testCatalogPromise = null;
          throw error;
        });
    }
    const { tests = [] } = await this.testCatalogPromise;
    const normalizedTopic = topic.trim().toLocaleLowerCase();
    const test = tests.find(
      (entry) => entry.testName.trim().toLocaleLowerCase() === normalizedTopic,
    );
    if (!test?.path) return [];

    if (!this.localQuestionCache.has(test.path)) {
      const questionsPromise = fetch(new URL(test.path, import.meta.url))
        .then((response) => {
          if (!response.ok) {
            throw new Error(`Failed to load local questions (${response.status}).`);
          }
          return response.json();
        })
        .then((testData) => (testData.topics || []).flatMap((section) =>
          (section.questions || []).map((question) => ({
            ...question,
            topic: question.topic || section.topic,
          })),
        ))
        .catch((error) => {
          this.localQuestionCache.delete(test.path);
          throw error;
        });
      this.localQuestionCache.set(test.path, questionsPromise);
    }
    const questions = await this.localQuestionCache.get(test.path);
    const existing = new Set(
      existingQuestions.map((question) =>
        question.question?.trim().toLocaleLowerCase(),
      ),
    );
    const available = questions.filter(
      (question) =>
        question.question &&
        Array.isArray(question.options) &&
        question.correctAnswer &&
        !existing.has(question.question.trim().toLocaleLowerCase()),
    );

    for (let index = available.length - 1; index > 0; index--) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [available[index], available[swapIndex]] = [
        available[swapIndex],
        available[index],
      ];
    }

    return available.slice(0, count);
  }

  updateDashboard() {
    const { config, session } = this.state;
    document.getElementById("ai-dash-topic").textContent = config.topic;
    document.getElementById("ai-dash-count").textContent =
      session.questionsAnswered;
    const scores = Object.values(session.mastery.scores);
    const masteryPercent = scores.length
      ? Math.round(scores.reduce((total, score) => total + score, 0) / scores.length)
      : 0;
    document.getElementById("ai-dash-mastery").textContent =
      `${masteryPercent}%`;
    document.getElementById("ai-dash-progress-bar").style.width =
      `${masteryPercent}%`;
    document.getElementById("ai-dash-progress-text").textContent =
      `${masteryPercent}%`;
    const strongContainer = document.getElementById("ai-dash-strong");
    strongContainer.replaceChildren(
      ...Array.from(session.mastery.strong, (concept) => {
        const tag = document.createElement("span");
        tag.className = "mastery-tag strong";
        tag.textContent = concept;
        return tag;
      }),
    );
    const weakContainer = document.getElementById("ai-dash-weak");
    weakContainer.replaceChildren(
      ...Array.from(session.mastery.weak, (concept) => {
        const tag = document.createElement("span");
        tag.className = "mastery-tag weak";
        tag.textContent = concept;
        return tag;
      }),
    );
  }

  saveSession() {
    const user = authApi.getCurrentUser();
    if (!user) {
      return Promise.resolve();
    }

    const saveTask = this.saveQueue.then(async () => {
      console.log(
        `AI Tutor: Attempting to save session. User: ${user.uid}, SessionID: ${this.state.session.sessionId}`,
      );
      const sessionData = {
        config: this.state.config,
        history: this.state.session.history,
        mode: this.state.session.mode,
        progress: this.state.session.progress,
        questionsAnswered: this.state.session.questionsAnswered,
        mastery: {
          strong: Array.from(this.state.session.mastery.strong),
          weak: Array.from(this.state.session.mastery.weak),
          scores: this.state.session.mastery.scores,
        },
      };

      if (this.state.session.sessionId) {
        await dbApi.updateChatSession(
          user.uid,
          this.state.session.sessionId,
          sessionData,
        );
      } else {
        const id = await dbApi.saveChatSession(user.uid, sessionData);
        this.state.session.sessionId = id;
        console.log(`AI Tutor: Session created and ID assigned: ${id}`);
      }
    });
    this.saveQueue = saveTask.catch((e) => {
      console.error("AI Tutor: CRITICAL save error:", e);
    });
    return this.saveQueue;
  }

  async loadSession(sessionId) {
    const user = authApi.getCurrentUser();
    if (!user) return;

    try {
      const sessions = await dbApi.fetchChatSessions(user.uid);
      const session = sessions.find((s) => s.id === sessionId);
      if (!session) return;

      this.state.session.sessionId = sessionId;
      this.state.config = session.config;
      this.state.session.mode = session.mode;
      this.state.session.history = session.history;
      this.state.session.progress = session.progress;
      this.state.session.questionsAnswered = session.questionsAnswered;
      this.state.session.mastery.strong = new Set(session.mastery?.strong || []);
      this.state.session.mastery.weak = new Set(session.mastery?.weak || []);
      this.state.session.mastery.scores = session.mastery?.scores || {};

      document.getElementById("ai-setup-container").style.display = "none";
      document.getElementById("ai-learning-container").style.display = "grid";

      this.updateDashboard();

      // Re-populate chat history
      const chatHistory = document.getElementById("ai-chat-history");
      chatHistory.innerHTML = "";
      this.state.session.history.forEach((msg) => {
        if (msg.role !== "system") {
          this.addMessage(
            msg.role === "assistant" ? "tutor" : msg.role,
            msg.content,
          );
        }
      });

      this.closeHistory();
    } catch (e) {
      console.error("AI Tutor: Failed to load session:", e);
    }
  }

  async showHistory() {
    const user = authApi.getCurrentUser();
    if (!user) return alert("Please log in to view your chat history.");

    const modal = document.getElementById("ai-history-modal");
    const list = document.getElementById("ai-history-list");

    modal.style.display = "flex";
    list.innerHTML =
      '<div style="text-align:center; padding:20px;">Loading history...</div>';

    try {
      const sessions = await dbApi.fetchChatSessions(user.uid);
      if (sessions.length === 0) {
        list.innerHTML =
          '<div style="text-align:center; padding:20px; color:var(--text-muted);">No saved sessions found.</div>';
        return;
      }

      list.innerHTML = sessions
        .map(
          (s) => `
        <div class="history-item" style="padding:12px; background:var(--surface-2); border:1px solid var(--border-color); border-radius:8px; cursor:pointer; display:flex; justify-content:space-between; align-items:center;" data-id="${s.id}">
          <div>
            <div style="font-weight:600; color:var(--text-primary);">${s.config.topic}</div>
            <div style="font-size:11px; color:var(--text-muted);">${new Date(s.timestamp?.seconds * 1000).toLocaleDateString()}</div>
          </div>
          <span style="font-size:12px; color:var(--accent-primary);">Load $\rightarrow$</span>
        </div>
      `,
        )
        .join("");

      list.querySelectorAll(".history-item").forEach((item) => {
        item.onclick = () => this.loadSession(item.dataset.id);
      });
    } catch (e) {
      list.innerHTML =
        '<div style="text-align:center; padding:20px; color:var(--color-wrong);">Failed to load history.</div>';
    }
  }

  closeHistory() {
    document.getElementById("ai-history-modal").style.display = "none";
  }

  async loadRecentLog() {
    const user = authApi.getCurrentUser();
    if (!user) {
      const logContainer = document.getElementById("ai-recent-log");
      if (logContainer) {
        logContainer.innerHTML =
          '<div style="text-align: center; color: var(--text-muted); padding: 20px;">Please log in to see your recent sessions.</div>';
      }
      return;
    }

    const logContainer = document.getElementById("ai-recent-log");
    if (!logContainer) return;

    try {
      const sessions = await dbApi.fetchChatSessions(user.uid);
      this.state.recentLog.sessions = sessions || [];
      this.state.recentLog.sessionPage = 0;
      this.state.recentLog.expandedSessionId = null;
      this.state.recentLog.messagePage = {};

      this.renderRecentLogPreview();
    } catch (e) {
      console.error("AI Tutor: Failed to load recent log:", e);
    }
  }

  renderRecentLogPreview() {
    const logContainer = document.getElementById("ai-recent-log");
    if (!logContainer) return;

    const { sessions, sessionPage, expandedSessionId, messagePage } =
      this.state.recentLog;
    if (!sessions || sessions.length === 0) {
      logContainer.innerHTML =
        '<div style="text-align: center; color: var(--text-muted); padding: 20px;">No recent sessions to display.</div>';
      return;
    }

    const sessionPageSize = 3;
    const sessionStart = sessionPage * sessionPageSize;
    const sessionEnd = sessionStart + sessionPageSize;
    const pageSessions = sessions.slice(sessionStart, sessionEnd);
    const totalSessionPages = Math.ceil(sessions.length / sessionPageSize);

    logContainer.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 12px; width: 100%;">
        <div class="session-list" style="display: flex; flex-direction: column; gap: 8px;">
          ${pageSessions
            .map((s) => {
              const isExpanded = expandedSessionId === s.id;
              const history = (s.history || []).filter(
                (msg) => msg.role !== "system",
              );
              const msgPage = messagePage[s.id] || 0;
              const msgStart = msgPage * 3;
              const msgEnd = msgStart + 3;
              const pageMsgs = history.slice(msgStart, msgEnd);
              const totalMsgPages = Math.ceil(history.length / 3);

              return `
              <div class="session-item" style="background: var(--surface-1); border: 1px solid var(--border-color); border-radius: 8px; overflow: hidden;">
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 10px; cursor: pointer;" 
                     onclick="this.closest('.session-item').dataset.expanded = !this.closest('.session-item').dataset.expanded; window.aiTutor.toggleSession('${s.id}')">
                  <div>
                    <div style="font-weight: 600; color: var(--text-primary); font-size: 14px;">${s.config?.topic || "Unknown Topic"}</div>
                    <div style="font-size: 11px; color: var(--text-muted);">${s.timestamp ? new Date(s.timestamp.seconds * 1000).toLocaleDateString() : "Unknown date"}</div>
                  </div>
                  <div style="display: flex; gap: 8px; align-items: center;">
                    <button class="btn-primary" style="padding: 4px 8px; font-size: 11px;" onclick="event.stopPropagation(); window.aiTutor.loadSession('${s.id}')">Resume</button>
                    <span style="font-size: 12px; color: var(--accent-primary);">${isExpanded ? "▴" : "▾"}</span>
                  </div>
                </div>
                ${
                  isExpanded
                    ? `
                  <div style="padding: 10px; background: var(--surface-2); border-top: 1px solid var(--border-color); display: flex; flex-direction: column; gap: 8px;">
                    <div style="display: flex; flex-direction: column; gap: 6px;">
                      ${
                        pageMsgs.length > 0
                          ? pageMsgs
                              .map(
                                (msg) => `
                        <div style="font-size: 12px; padding: 6px 10px; border-radius: 6px; background: ${msg.role === "assistant" ? "var(--surface-1)" : "var(--accent-soft)"}; border: 1px solid var(--border-color);">
                          <strong style="font-size: 10px; color: var(--text-muted); display: block;">${msg.role === "assistant" ? "Tutor" : "You"}</strong>
                          <div style="line-height: 1.4;">${this.formatResponse(msg.content)}</div>
                        </div>
                      `,
                              )
                              .join("")
                          : '<div style="text-align:center; color:var(--text-muted); font-size:11px; padding:5px;">No messages.</div>'
                      }
                    </div>
                    <div style="display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: 4px;">
                      <button class="msg-nav-btn" data-id="${s.id}" data-dir="prev" ${msgPage === 0 ? "disabled" : ""} style="background:none; border:none; cursor:pointer; color:var(--text-primary);">←</button>
                      <span style="font-size: 10px; color: var(--text-muted);">Page ${msgPage + 1} of ${totalMsgPages || 1}</span>
                      <button class="msg-nav-btn" data-id="${s.id}" data-dir="next" ${msgPage >= totalMsgPages - 1 ? "disabled" : ""} style="background:none; border:none; cursor:pointer; color:var(--text-primary);">→</button>
                    </div>
                  </div>
                `
                    : ""
                }
              </div>
            `;
            })
            .join("")}
        </div>
        <div style="display: flex; justify-content: center; align-items: center; gap: 16px; margin-top: 8px;">
          <button id="prev-session-page" ${sessionPage === 0 ? "disabled" : ""} style="background: none; border: none; cursor: pointer; color: var(--text-primary); font-size: 18px; padding: 0 8px;">←</button>
          <span style="font-size: 11px; color: var(--text-muted);">Sessions Page ${sessionPage + 1} of ${totalSessionPages || 1}</span>
          <button id="next-session-page" ${sessionPage >= totalSessionPages - 1 ? "disabled" : ""} style="background: none; border: none; cursor: pointer; color: var(--text-primary); font-size: 18px; padding: 0 8px;">→</button>
        </div>
      </div>
    `;

    document
      .getElementById("prev-session-page")
      ?.addEventListener("click", () => {
        this.state.recentLog.sessionPage--;
        this.renderRecentLogPreview();
      });

    document
      .getElementById("next-session-page")
      ?.addEventListener("click", () => {
        this.state.recentLog.sessionPage++;
        this.renderRecentLogPreview();
      });

    logContainer.querySelectorAll(".msg-nav-btn").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const id = btn.dataset.id;
        const dir = btn.dataset.dir;
        const current = this.state.recentLog.messagePage[id] || 0;
        this.state.recentLog.messagePage[id] =
          dir === "prev" ? Math.max(0, current - 1) : current + 1;
        this.renderRecentLogPreview();
      };
    });

    if (window.renderMathInElement) {
      renderMathInElement(logContainer, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "$", right: "$", display: false },
        ],
        throwOnError: false,
      });
    }
  }

  toggleSession(sessionId) {
    this.state.recentLog.expandedSessionId =
      this.state.recentLog.expandedSessionId === sessionId ? null : sessionId;
    this.renderRecentLogPreview();
  }

  resetSession() {
    if (
      !confirm(
        "Reset current session? Your progress will be saved before resetting.",
      )
    )
      return;
    this.saveSession().then(() => location.reload());
  }
}
