import { dbApi } from "./db.js";
import { authApi } from "./auth.js";
import { uiApi } from "./ui.js";
import { getDownloadedCourseNames } from "./course-library.js";
import { AITutor } from "./ai-tutor.js";

const GAMES = [
  { id: "blackjack", name: "Blackjack", eyebrow: "21 · Card table", icon: "♠", description: "Build a hand to 21. Beat the dealer without going over." },
  { id: "roulette", name: "Roulette", eyebrow: "00 · The wheel", icon: "◉", description: "Pick a color, even or odd, or call a number." },
  { id: "slots", name: "Slots", eyebrow: "777 · Reels", icon: "7", description: "Spin three reels. Matching symbols pay out." },
  { id: "dice", name: "Dice", eyebrow: "2–12 · Roll", icon: "⚄", description: "Call the total. The less likely the roll, the bigger the return." },
];
const LOCAL_WALLETS_KEY = "thesis.casinoWallets";
const SLOT_SYMBOLS = ["🍒", "🍋", "🔔", "💎", "7️⃣"];
const RED_NUMBERS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

function courseKey(name) {
  return String(name).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function cardValue(card) {
  if (card.rank === "A") return 11;
  if (["K", "Q", "J"].includes(card.rank)) return 10;
  return Number(card.rank);
}

function handValue(hand) {
  let total = hand.reduce((sum, card) => sum + cardValue(card), 0);
  let aces = hand.filter((card) => card.rank === "A").length;
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return total;
}

function drawCard() {
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const suits = ["♠", "♥", "♦", "♣"];
  return {
    rank: ranks[Math.floor(Math.random() * ranks.length)],
    suit: suits[Math.floor(Math.random() * suits.length)],
  };
}

export class GamesManager {
  constructor() {
    this.dashboard = document.getElementById("casino-course-controls");
    this.playScreen = document.getElementById("casino-table");
    this.gameContent = document.getElementById("casino-game-content");
    this.courseSelect = document.getElementById("casino-course-selector");
    this.courseNames = new Map();
    this.coursePaths = new Map();
    this.questionCache = new Map();
    this.wallet = null;
    this.run = null;
    this.openingGame = false;
    this.walletLoadId = 0;
    this.leaderboardLoadId = 0;

    this.courseSelect?.addEventListener("change", () => void this.selectCourse());
    document.getElementById("casino-back-btn")?.addEventListener("click", () => this.showLobby());
    document.getElementById("casino-games-container")?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-casino-game]");
      if (button) void this.openGame(button.dataset.casinoGame);
    });
    this.gameContent?.addEventListener("click", (event) => this.handleGameClick(event));
    this.gameContent?.addEventListener("change", (event) => {
      if (!this.run) return;
      if (event.target.matches("[data-casino-bet]")) this.run.bet = Number(event.target.value);
      if (event.target.matches("[data-number-pick]")) this.run.numberPick = Number(event.target.value);
    });
    window.addEventListener("courses-updated", () => this.loadCourses());
    authApi.onAuthChange((user) => {
      if (this.run && this.run.uid !== user?.uid) {
        this.run = null;
        this.playScreen.hidden = true;
        this.dashboard.hidden = false;
      }
      void this.loadWallet();
    });
  }

  async init() {
    this.renderGames();
    await this.loadCoursePaths();
    this.loadCourses();
  }

  async loadCoursePaths() {
    try {
      const response = await fetch("./tests.json");
      if (!response.ok) throw new Error(`Course list request failed (${response.status}).`);
      const catalog = await response.json();
      for (const course of catalog.tests || []) {
        if (course.testName && course.path) this.coursePaths.set(courseKey(course.testName), course.path);
      }
    } catch (error) {
      console.warn("Course question files could not be indexed:", error);
    }
  }

  async loadCourseQuestions(course, uid) {
    const cached = this.questionCache.get(course.courseId);
    if (cached?.length) return [...cached];
    const questions = [];
    const path = this.coursePaths.get(course.courseId);
    if (path) {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`Questions for ${course.courseName} could not be loaded.`);
      const bank = await response.json();
      const groups = Array.isArray(bank.topics) ? bank.topics : [];
      if (groups.length) {
        for (const group of groups) {
          for (const question of group.questions || []) questions.push({ ...question, topic: question.topic || group.topic });
        }
      } else if (Array.isArray(bank.questions)) {
        questions.push(...bank.questions);
      } else if (Array.isArray(bank.tests)) {
        for (const test of bank.tests) questions.push(...(test.questions || []));
      }
    }

    const validQuestions = questions.filter((question) =>
      typeof question?.question === "string" &&
      Array.isArray(question.options) && question.options.length >= 2 &&
      typeof question.correctAnswer === "string" &&
      question.options.includes(question.correctAnswer),
    );
    if (validQuestions.length) {
      this.questionCache.set(course.courseId, validQuestions);
      return [...validQuestions];
    }

    const tutor = window.aiTutor || new AITutor();
    const generated = await tutor.generateQuestions({
      topic: course.courseName,
      difficulty: "balanced",
      count: 12,
      uid,
      context: `Create accurate multiple-choice questions that teach useful concepts specifically for the ${course.courseName} course. Keep explanations short and practical.`,
    });
    const aiQuestions = (Array.isArray(generated) ? generated : []).filter((question) =>
      typeof question?.question === "string" &&
      Array.isArray(question.options) && question.options.length >= 2 &&
      typeof question.correctAnswer === "string" &&
      question.options.includes(question.correctAnswer),
    );
    if (!aiQuestions.length) throw new Error(`No topic questions are ready for ${course.courseName}. Try again later.`);
    this.questionCache.set(course.courseId, aiQuestions);
    return [...aiQuestions];
  }

  renderGames() {
    const container = document.getElementById("casino-games-container");
    if (!container) return;
    container.replaceChildren(...GAMES.map((game) => {
      const card = document.createElement("article");
      card.className = `casino-game-card casino-game-${game.id}`;
      const art = document.createElement("div");
      art.className = "casino-game-art";
      art.setAttribute("aria-hidden", "true");
      art.innerHTML = `<span>${game.icon}</span><i></i><i></i><i></i>`;
      const copy = document.createElement("div");
      copy.className = "casino-game-copy";
      const eyebrow = document.createElement("span");
      eyebrow.className = "casino-kicker";
      eyebrow.textContent = game.eyebrow;
      const title = document.createElement("h3");
      title.textContent = game.name;
      const description = document.createElement("p");
      description.textContent = game.description;
      copy.append(eyebrow, title, description);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn-primary";
      button.dataset.casinoGame = game.id;
      button.textContent = "Take a seat";
      card.append(art, copy, button);
      return card;
    }));
    this.renderWallet();
  }

  loadCourses() {
    const names = getDownloadedCourseNames().sort((a, b) => a.localeCompare(b));
    const selected = this.courseSelect?.value;
    this.courseNames = new Map(names.map((name) => [courseKey(name), name]));
    if (this.courseSelect) {
      this.courseSelect.replaceChildren();
      names.forEach((name) => {
        const option = document.createElement("option");
        option.value = courseKey(name);
        option.textContent = name;
        this.courseSelect.appendChild(option);
      });
      if (selected && this.courseNames.has(selected)) this.courseSelect.value = selected;
      this.courseSelect.disabled = names.length === 0;
    }
    const empty = document.getElementById("casino-no-courses");
    if (empty) empty.hidden = names.length > 0;
    const hasCourses = names.length > 0;
    const controls = document.getElementById("casino-course-controls");
    if (controls) controls.hidden = !hasCourses;
    if (hasCourses) void this.loadWallet();
    else {
      this.wallet = null;
      this.renderWallet();
      this.renderLeaderboard([]);
    }
  }

  currentCourse() {
    const courseId = this.courseSelect?.value;
    return courseId ? { courseId, courseName: this.courseNames.get(courseId) || courseId } : null;
  }

  readLocalWallet(course) {
    let wallets = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(LOCAL_WALLETS_KEY) || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) wallets = parsed;
    } catch (error) {
      console.warn("Could not read local casino wallets:", error);
    }
    const saved = wallets[course.courseId];
    const savedBalance = Number(saved?.balance);
    const wallet = {
      courseId: course.courseId,
      courseName: course.courseName,
      username: "Guest",
      balance: saved && Number.isFinite(savedBalance) ? Math.max(0, savedBalance) : 2000,
      brokeCount: Math.max(0, Number(saved?.brokeCount) || 0),
      localOnly: true,
    };
    if (wallet.balance === 0) {
      wallet.balance = 2000;
      wallet.brokeCount++;
      this.writeLocalWallet(wallet);
    } else if (!saved) this.writeLocalWallet(wallet);
    return wallet;
  }

  writeLocalWallet(wallet) {
    try {
      const parsed = JSON.parse(localStorage.getItem(LOCAL_WALLETS_KEY) || "{}");
      const wallets = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      wallets[wallet.courseId] = {
        balance: wallet.balance,
        brokeCount: wallet.brokeCount,
      };
      localStorage.setItem(LOCAL_WALLETS_KEY, JSON.stringify(wallets));
    } catch (error) {
      console.warn("Could not save local casino wallet:", error);
    }
  }

  async loadWallet() {
    const loadId = ++this.walletLoadId;
    const course = this.currentCourse();
    const user = authApi.getCurrentUser();
    if (!course || this.run) {
      this.wallet = null;
      this.renderWallet();
      await this.loadLeaderboard();
      return;
    }
    if (!user) {
      this.wallet = this.readLocalWallet(course);
      this.renderWallet();
      await this.loadLeaderboard();
      return;
    }
    try {
      const profile = await dbApi.getUserProfile(user.uid);
      const avatarUrl = profile?.avatarUrl || user.photoURL || "";
      const wallet = await dbApi.getCourseCasinoWallet(
        user.uid,
        course.courseId,
        course.courseName,
        profile?.username || user.displayName || "Learner",
        avatarUrl,
      );
      if (loadId !== this.walletLoadId || this.currentCourse()?.courseId !== course.courseId) return;
      this.wallet = wallet;
      this.renderWallet();
      await this.loadLeaderboard();
    } catch (error) {
      if (loadId !== this.walletLoadId) return;
      console.error("Could not load the course casino wallet:", error);
      this.wallet = null;
      this.renderWallet("Could not load this topic wallet. Check your connection and try again.");
    }
  }

  async selectCourse() {
    this.wallet = null;
    this.renderWallet();
    await this.loadWallet();
  }

  renderWallet(message = "") {
    const course = this.currentCourse();
    const balance = document.getElementById("casino-wallet-balance");
    const broke = document.getElementById("casino-broke-count");
    const note = document.getElementById("casino-wallet-note");
    const user = authApi.getCurrentUser();
    const leaderboardCourse = document.getElementById("casino-leaderboard-course");
    if (leaderboardCourse) leaderboardCourse.textContent = course?.courseName || "";
    if (balance) balance.textContent = this.wallet ? `$${this.wallet.balance.toLocaleString()}` : "—";
    if (broke) broke.textContent = this.wallet ? `${this.wallet.brokeCount} times` : "—";
    if (note) {
      note.textContent = message || (!course
        ? "Download a topic to open its play-money wallet."
        : !user
          ? "Guest wallet saved in this browser. Sign in to compete on the topic leaderboard."
          : this.wallet
            ? `${course.courseName} wallet · fictional credits only`
            : "Loading your topic wallet…");
    }
    const games = document.getElementById("casino-games-container");
    if (games) games.querySelectorAll("button").forEach((button) => {
      button.disabled = !this.wallet || !course;
    });
  }

  async loadLeaderboard() {
    const loadId = ++this.leaderboardLoadId;
    const course = this.currentCourse();
    if (!course) return this.renderLeaderboard([]);
    const list = document.getElementById("casino-leaderboard-list");
    if (list) list.textContent = "Loading players…";
    try {
      const rows = await dbApi.getCourseCasinoLeaderboard(course.courseId);
      const publicProfiles = await dbApi.getPublicProfiles(rows.map((row) => row.uid));
      if (loadId !== this.leaderboardLoadId || this.currentCourse()?.courseId !== course.courseId) return;
      this.renderLeaderboard(rows.map((row) => ({
        ...row,
        username: publicProfiles.get(row.uid)?.username || row.username,
        avatarUrl: publicProfiles.get(row.uid)?.avatarUrl || row.avatarUrl,
      })));
    } catch (error) {
      if (loadId !== this.leaderboardLoadId) return;
      console.error("Could not load the course casino leaderboard:", error);
      if (list) list.textContent = "Could not load this leaderboard. Try again.";
    }
  }

  renderLeaderboard(rows) {
    const list = document.getElementById("casino-leaderboard-list");
    if (!list) return;
    list.replaceChildren();
    if (!this.currentCourse()) {
      list.textContent = "Download a topic to see its leaderboard.";
      return;
    }
    if (!rows.length) {
      list.textContent = authApi.getCurrentUser()
        ? "No players yet. Open a table to start the first wallet."
        : "Sign in to add your wallet to this topic leaderboard.";
      return;
    }
    rows.slice(0, 20).forEach((row, index) => {
      const item = document.createElement("li");
      item.className = "casino-leaderboard-row";
      const rank = document.createElement("span");
      rank.className = "casino-rank";
      rank.textContent = String(index + 1).padStart(2, "0");
      const name = document.createElement("strong");
      name.textContent = row.username || "Learner";
      const person = document.createElement("span");
      person.className = "casino-leaderboard-person";
      const avatar = document.createElement("span");
      avatar.className = "casino-leaderboard-avatar";
      avatar.setAttribute("aria-hidden", "true");
      const fallback = document.createElement("span");
      fallback.textContent = String(name.textContent).trim().charAt(0).toUpperCase() || "L";
      avatar.appendChild(fallback);
      if (row.avatarUrl) {
        const image = document.createElement("img");
        image.src = row.avatarUrl;
        image.alt = "";
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        image.addEventListener("load", () => fallback.remove(), { once: true });
        image.addEventListener("error", () => image.remove(), { once: true });
        avatar.appendChild(image);
      }
      person.append(avatar, name);
      const balance = document.createElement("span");
      balance.className = "casino-score-balance";
      balance.textContent = `$${(Number(row.balance) || 0).toLocaleString()}`;
      const broke = document.createElement("span");
      broke.className = "casino-score-broke";
      broke.textContent = `Broke ${Number(row.brokeCount) || 0} ${Number(row.brokeCount) === 1 ? "time" : "times"}`;
      item.append(rank, person, balance, broke);
      list.appendChild(item);
    });
  }

  async openGame(gameId) {
    if (this.openingGame) return;
    const game = GAMES.find((candidate) => candidate.id === gameId);
    const course = this.currentCourse();
    const user = authApi.getCurrentUser();
    if (!game || !course) return uiApi.showPopup("Download a topic before opening a table.");
    this.openingGame = true;
    this.run = null;
    try {
      await this.loadWallet();
      if (!this.wallet || this.currentCourse()?.courseId !== course.courseId) return;
      this.run = {
        game,
        course,
        uid: user?.uid || null,
        username: this.wallet.username || user?.displayName || "Learner",
        avatarUrl: this.wallet.avatarUrl || user?.photoURL || "",
        balance: this.wallet.balance,
        brokeCount: this.wallet.brokeCount,
        bet: Math.min(25, this.wallet.balance),
        numberPick: 0,
        busy: false,
        status: "Place a wager to get started. Credits are only for this course.",
        selected: game.id === "roulette" ? "red" : game.id === "dice" ? "7" : "",
        reels: ["🍒", "🍋", "🔔"],
        dice: [1, 1],
        phase: "ready",
        playerCards: [],
        dealerCards: [],
        questions: [],
        questionCursor: 0,
        questionsAsked: 0,
        questionsLoading: true,
        questionError: "",
        awaitingQuestion: false,
        activeQuestion: null,
        activeOptions: [],
        questionBonus: 0,
        correctStreak: 0,
        pendingQuestionFeedback: "",
      };
      this.dashboard.hidden = true;
      this.playScreen.hidden = false;
      this.run.status = `Preparing ${course.courseName} questions...`;
      this.renderGame();
      try {
        this.run.questions = await this.loadCourseQuestions(course, user?.uid || null);
        this.run.status = `Answer a ${course.courseName} question before each round. Correct answers earn bonus credits.`;
      } catch (error) {
        this.run.questionError = error.message || `Questions for ${course.courseName} are unavailable.`;
        this.run.status = this.run.questionError;
      } finally {
        if (this.run) {
          this.run.questionsLoading = false;
          this.renderGame();
        }
      }
    } finally {
      this.openingGame = false;
    }
  }

  showLobby() {
    this.run = null;
    if (this.playScreen) this.playScreen.hidden = true;
    if (this.dashboard) this.dashboard.hidden = false;
    void this.loadWallet();
  }

  async handleGameClick(event) {
    const run = this.run;
    if (!run || run.busy) return;
    const answer = event.target.closest("[data-course-answer]");
    if (answer) return this.answerCourseQuestion(Number(answer.dataset.courseAnswer));
    const betButton = event.target.closest("[data-bet-preset]");
    if (betButton) {
      run.bet = Math.min(Number(betButton.dataset.betPreset), run.balance);
      this.renderGame();
      return;
    }
    const pick = event.target.closest("[data-game-pick]:not(select)");
    if (pick) {
      run.selected = pick.dataset.gamePick;
      this.renderGame();
      return;
    }
    const action = event.target.closest("[data-game-action]")?.dataset.gameAction;
    if (!action) return;
    if (action === "retry-questions") {
      run.questionsLoading = true;
      run.questionError = "";
      this.renderGame();
      try {
        run.questions = await this.loadCourseQuestions(run.course, run.uid);
      } catch (error) {
        run.questionError = error.message || "Topic questions are unavailable.";
      } finally {
        run.questionsLoading = false;
        run.status = run.questionError || `Ready for a ${run.course.courseName} question.`;
        this.renderGame();
      }
      return;
    }
    if (action === "hit") return this.hitBlackjack();
    if (action === "stand") return this.standBlackjack();
    if (action === "deal" && run.game.id === "blackjack" && run.phase !== "ready") {
      run.phase = "ready";
      run.playerCards = [];
      run.dealerCards = [];
      run.status = "Place a wager, then answer a question for your next hand.";
      this.renderGame();
      return;
    }
    const input = this.gameContent.querySelector("[data-casino-bet]");
    if (input) run.bet = Number(input.value);
    if (!Number.isInteger(run.bet) || run.bet < 1 || run.bet > run.balance) {
      uiApi.showPopup(`Choose a whole number from $1 to $${run.balance.toLocaleString()}.`);
      return;
    }
    return this.askCourseQuestion();
  }

  askCourseQuestion() {
    const run = this.run;
    if (!run || !run.questions.length) return;
    const question = run.questions[run.questionCursor % run.questions.length];
    run.questionCursor++;
    run.activeQuestion = question;
    run.activeOptions = [...question.options].sort(() => Math.random() - 0.5);
    run.awaitingQuestion = true;
    run.pendingQuestionFeedback = "";
    run.questionBonus = 0;
    run.status = `Quick ${run.course.courseName} challenge: answer to start your round.`;
    this.renderGame();
  }

  answerCourseQuestion(index) {
    const run = this.run;
    if (!run?.awaitingQuestion || run.busy) return;
    const question = run.activeQuestion;
    const selected = run.activeOptions[index];
    if (!selected) return;
    run.awaitingQuestion = false;
    run.questionsAsked++;
    if (selected === question.correctAnswer) {
      run.correctStreak++;
      run.questionBonus = 10 + Math.min((run.correctStreak - 1) * 2, 20);
      run.pendingQuestionFeedback = `Correct! +$${run.questionBonus} knowledge bonus. ${question.Help || ""}`.trim();
    } else {
      run.correctStreak = 0;
      run.pendingQuestionFeedback = `Good try. The answer is ${question.correctAnswer}. No credits were lost. ${question.Help || ""}`.trim();
    }
    run.activeQuestion = null;
    run.activeOptions = [];
    run.status = run.pendingQuestionFeedback;
    if (run.game.id === "blackjack") return this.dealBlackjack();
    if (run.game.id === "roulette") return this.playRoulette();
    if (run.game.id === "dice") return this.playDice();
    if (run.game.id === "slots") return this.playSlots();
  }

  renderQuestionGate(run) {
    if (run.questionsLoading) return `<section class="casino-question-gate"><p class="casino-kicker">${escapeHTML(run.course.courseName)} knowledge check</p><h3>Loading your topic questions…</h3></section>`;
    if (run.questionError || !run.questions.length) return `<section class="casino-question-gate"><p class="casino-kicker">Topic knowledge check</p><h3>Questions aren’t ready yet</h3><p>${escapeHTML(run.questionError || "No questions are available for this topic.")}</p><button type="button" class="btn-primary" data-game-action="retry-questions">Try again</button></section>`;
    const question = run.activeQuestion;
    return `<section class="casino-question-gate"><div class="casino-question-heading"><span class="casino-question-icon" aria-hidden="true">?</span><div><p class="casino-kicker">${escapeHTML(question.topic || run.course.courseName)} · knowledge bonus</p><h3>Answer to start the round</h3></div></div><p class="casino-question-text">${escapeHTML(question.question)}</p><div class="casino-question-options">${run.activeOptions.map((option, index) => `<button type="button" class="casino-question-option" data-course-answer="${index}">${escapeHTML(option)}</button>`).join("")}</div><small>Correct answers earn bonus credits. Wrong answers never cost credits.</small></section>`;
  }

  renderGame() {
    const run = this.run;
    if (!run || !this.gameContent) return;
    const presets = [25, 100, 500].filter((amount) => amount <= run.balance);
    const course = escapeHTML(run.course.courseName);
    this.gameContent.innerHTML = `
      <article class="casino-table casino-table-${run.game.id}${run.animating ? " is-animating" : ""}">
        <header class="casino-table-header">
          <div><p class="casino-kicker">${course} · play credits</p><h2>${escapeHTML(run.game.name)}</h2></div>
          <div class="casino-table-wallet"><span>Available</span><strong>$${run.balance.toLocaleString()}</strong></div>
        </header>
        <div class="casino-table-scene">${this.renderGameScene(run)}</div>
        ${run.awaitingQuestion || run.questionsLoading || run.questionError ? this.renderQuestionGate(run) : `<div class="casino-play-controls">
          ${this.renderPicks(run)}
          <label class="casino-bet-control">Wager
            <div class="casino-bet-row">
              <span>$</span><input data-casino-bet type="number" min="1" max="${run.balance}" step="1" value="${Math.min(run.bet, run.balance)}" aria-label="Wager amount"${run.busy ? " disabled" : ""}>
            </div>
          </label>
          <div class="casino-bet-presets" aria-label="Quick wager">
            ${presets.map((amount) => `<button type="button" class="casino-chip" data-bet-preset="${amount}"${run.busy ? " disabled" : ""}>$${amount}</button>`).join("")}
            <button type="button" class="casino-chip casino-chip-max" data-bet-preset="${run.balance}"${run.busy ? " disabled" : ""}>All in</button>
          </div>
          <div class="casino-action-row">${this.renderActions(run)}</div>
        </div>`}
        <p class="casino-game-status" role="status" aria-live="polite">${escapeHTML(run.status)}</p>
        <p class="casino-footnote">Fictional topic credits only · no purchases, transfers, or cash value</p>
      </article>`;
    this.gameContent.querySelector("[data-casino-bet]")?.addEventListener("input", (event) => {
      const value = Number(event.target.value);
      if (Number.isInteger(value) && value > 0 && value <= run.balance) run.bet = value;
    });
  }

  renderPicks(run) {
    const disabled = run.busy ? " disabled" : "";
    if (run.game.id === "roulette") {
      const picks = [["red", "Red"], ["black", "Black"], ["even", "Even"], ["odd", "Odd"], ["number", "Number"]];
      return `<div class="casino-pick-group"><span>Place your call</span><div>${picks.map(([value, label]) => `<button type="button" class="casino-pick${run.selected === value ? " is-selected" : ""}" data-game-pick="${value}"${disabled}>${label}</button>`).join("")}</div>${run.selected === "number" ? `<label class="casino-number-pick">Number <select data-number-pick${disabled}>${Array.from({ length: 37 }, (_, number) => `<option value="${number}"${run.numberPick === number ? " selected" : ""}>${number}</option>`).join("")}</select></label>` : ""}</div>`;
    }
    if (run.game.id === "dice") {
      return `<div class="casino-pick-group"><span>Pick the total</span><div>${["under", "7", "over"].map((value) => `<button type="button" class="casino-pick${run.selected === value ? " is-selected" : ""}" data-game-pick="${value}"${disabled}>${value === "under" ? "Under 7" : value === "over" ? "Over 7" : "Lucky 7"}</button>`).join("")}</div></div>`;
    }
    return "";
  }

  renderActions(run) {
    const disabled = run.busy || run.questionsLoading || !run.questions.length ? " disabled" : "";
    if (run.game.id === "blackjack" && run.phase === "playing") {
      return `<button type="button" class="btn-secondary" data-game-action="hit"${disabled}>Hit</button><button type="button" class="btn-primary" data-game-action="stand"${disabled}>Stand</button>`;
    }
    if (run.game.id === "blackjack" && run.phase === "settled") {
      return `<button type="button" class="btn-primary" data-game-action="deal"${disabled}>Deal another hand</button>`;
    }
    return `<button type="button" class="btn-primary casino-play-button" data-game-action="play"${disabled}>${run.game.id === "blackjack" ? "Deal hand" : run.game.id === "slots" ? "Spin reels" : run.game.id === "roulette" ? "Spin wheel" : "Roll dice"}</button>`;
  }

  renderGameScene(run) {
    if (run.game.id === "slots") return `<div class="casino-slot-machine"><div class="casino-machine-top">THESIS · COURSE JACKPOT</div><div class="casino-reels">${run.reels.map((symbol) => `<span>${symbol}</span>`).join("")}</div><div class="casino-machine-base"><i></i><i></i><i></i></div></div>`;
    if (run.game.id === "roulette") return `<div class="casino-roulette-scene"><div class="casino-roulette-wheel" aria-label="Roulette wheel"><div class="casino-wheel-center">${run.resultNumber ?? "00"}</div></div><div class="casino-roulette-track">${Array.from({ length: 12 }, (_, index) => `<span class="${index === 0 ? "is-green" : RED_NUMBERS.has(index * 3) ? "is-red" : "is-black"}">${index * 3}</span>`).join("")}</div></div>`;
    if (run.game.id === "dice") return `<div class="casino-dice-stage"><span class="casino-die">${run.dice[0]}</span><span class="casino-die">${run.dice[1]}</span><strong>${run.resultNumber ?? "?"}</strong></div>`;
    return `<div class="casino-blackjack-table"><div class="casino-dealer-hand"><span>DEALER <b>${run.phase === "playing" ? handValue(run.dealerCards.slice(0, 1)) : run.dealerCards.length ? handValue(run.dealerCards) : "—"}</b></span><div>${run.dealerCards.map((card, index) => this.renderCard(card, run.phase === "playing" && index === 1)).join("") || "<small>Cards appear after the deal</small>"}</div></div><div class="casino-player-hand"><span>YOUR HAND <b>${run.playerCards.length ? handValue(run.playerCards) : "—"}</b></span><div>${run.playerCards.map((card) => this.renderCard(card)).join("") || "<small>Ready when you are</small>"}</div></div></div>`;
  }

  renderCard(card, hidden = false) {
    if (hidden) return `<span class="casino-playing-card is-hidden" aria-label="Hidden card">✦</span>`;
    const red = ["♥", "♦"].includes(card.suit);
    return `<span class="casino-playing-card${red ? " is-red" : ""}"><b>${card.rank}</b><i>${card.suit}</i></span>`;
  }

  async playSlots() {
    const run = this.run;
    run.busy = true;
    run.animating = true;
    run.status = "The reels are turning...";
    run.reels = run.reels.map(() => SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)]);
    this.renderGame();
    await new Promise((resolve) => setTimeout(resolve, 720));
    if (this.run !== run) return;
    const indices = run.reels.map(() => Math.floor(Math.random() * SLOT_SYMBOLS.length));
    run.reels = indices.map((index) => SLOT_SYMBOLS[index]);
    run.animating = false;
    const counts = new Map();
    run.reels.forEach((symbol) => counts.set(symbol, (counts.get(symbol) || 0) + 1));
    const matches = Math.max(...counts.values());
    const multiple = matches === 3 ? ({ "🍒": 5, "🍋": 4, "🔔": 8, "💎": 12, "7️⃣": 20 }[run.reels[0]]) : matches === 2 ? 1.5 : 0;
    const delta = multiple ? Math.floor(run.bet * multiple) - run.bet : -run.bet;
    run.busy = false;
    await this.settle(delta, multiple ? `${run.reels.join("  ")} — ${multiple}× return!` : `${run.reels.join("  ")} — no match this spin.`);
  }

  async playRoulette() {
    const run = this.run;
    run.busy = true;
    run.animating = true;
    run.resultNumber = null;
    run.status = "The wheel is spinning...";
    this.renderGame();
    await new Promise((resolve) => setTimeout(resolve, 850));
    if (this.run !== run) return;
    const number = Math.floor(Math.random() * 37);
    const color = number === 0 ? "green" : RED_NUMBERS.has(number) ? "red" : "black";
    let wins = false;
    let profitMultiple = 1;
    if (run.selected === "number") {
      wins = number === Number(run.numberPick || 0);
      profitMultiple = 35;
    } else if (["red", "black"].includes(run.selected)) wins = color === run.selected;
    else if (run.selected === "even") wins = number !== 0 && number % 2 === 0;
    else if (run.selected === "odd") wins = number % 2 === 1;
    run.resultNumber = number;
    run.animating = false;
    const delta = wins ? run.bet * profitMultiple : -run.bet;
    run.busy = false;
    await this.settle(delta, `${number} ${color.toUpperCase()} · ${wins ? `You called it. +$${delta.toLocaleString()}.` : "Not this spin."}`);
  }

  async playDice() {
    const run = this.run;
    run.busy = true;
    run.animating = true;
    run.resultNumber = null;
    run.status = "Rolling...";
    this.renderGame();
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (this.run !== run) return;
    run.dice = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
    const total = run.dice[0] + run.dice[1];
    run.resultNumber = total;
    const wins = run.selected === "under" ? total < 7 : run.selected === "over" ? total > 7 : total === 7;
    const profitMultiple = run.selected === "7" ? 4 : 1;
    const delta = wins ? run.bet * profitMultiple : -run.bet;
    run.animating = false;
    run.busy = false;
    await this.settle(delta, `The dice total ${total}. ${wins ? `Nice call. +$${delta.toLocaleString()}.` : "Better luck next roll."}`);
  }

  async dealBlackjack() {
    const run = this.run;
    run.busy = true;
    run.playerCards = [drawCard(), drawCard()];
    run.dealerCards = [drawCard(), drawCard()];
    run.phase = "playing";
    run.status = "Hit to draw another card or stand to hold your total.";
    const player = handValue(run.playerCards);
    const dealer = handValue(run.dealerCards);
    if (player === 21 || dealer === 21) {
      if (player === 21 && dealer === 21) await this.finishBlackjack(0, "Both have blackjack. Push.");
      else if (player === 21) await this.finishBlackjack(Math.floor(run.bet * 1.5), "Blackjack! You win 3:2.");
      else await this.finishBlackjack(-run.bet, "Dealer blackjack. The hand goes to the dealer.");
      return;
    }
    run.busy = false;
    this.renderGame();
  }

  async hitBlackjack() {
    const run = this.run;
    run.playerCards.push(drawCard());
    const total = handValue(run.playerCards);
    if (total > 21) {
      await this.finishBlackjack(-run.bet, `Bust at ${total}. The dealer takes the hand.`);
      return;
    }
    run.status = `You have ${total}. Hit again or stand.`;
    this.renderGame();
  }

  async standBlackjack() {
    const run = this.run;
    while (handValue(run.dealerCards) < 17) run.dealerCards.push(drawCard());
    const player = handValue(run.playerCards);
    const dealer = handValue(run.dealerCards);
    if (dealer > 21 || player > dealer) await this.finishBlackjack(run.bet, `You win ${player} to ${dealer > 21 ? "bust" : dealer}.`);
    else if (player === dealer) await this.finishBlackjack(0, `Push at ${player}. Your wager is returned.`);
    else await this.finishBlackjack(-run.bet, `Dealer wins ${dealer} to ${player}.`);
  }

  async finishBlackjack(delta, status) {
    this.run.phase = "settled";
    await this.settle(delta, status);
  }

  async settle(delta, status) {
    const run = this.run;
    if (!run) return;
    delta += run.questionBonus || 0;
    status = [run.pendingQuestionFeedback, status].filter(Boolean).join(" ");
    run.questionBonus = 0;
    run.pendingQuestionFeedback = "";
    run.busy = true;
    this.renderGame();
    try {
      if (delta !== 0) {
        const updated = run.uid
          ? await dbApi.changeCourseCasinoBalance(
            run.uid,
            run.course.courseId,
            run.course.courseName,
            run.username,
            delta,
            run.avatarUrl || "",
          )
          : this.changeLocalBalance(delta);
        run.balance = updated.balance;
        run.brokeCount = updated.brokeCount;
        this.wallet = updated;
        run.status = updated.replenished
          ? `${status} Your topic wallet hit $0. $2,000 play credits were restored. Broke ${updated.brokeCount} ${updated.brokeCount === 1 ? "time" : "times"}.`
          : status;
      } else {
        run.status = status;
      }
      run.bet = Math.min(run.bet, run.balance);
      this.renderGame();
      await this.loadLeaderboard();
    } catch (error) {
      console.error("Casino round could not be saved:", error);
      run.status = error.message || "Could not save this round. Check your connection and try again.";
      this.renderGame();
    } finally {
      if (this.run) {
        this.run.busy = false;
        this.renderGame();
      }
    }
  }

  changeLocalBalance(delta) {
    const run = this.run;
    let balance = run.balance + delta;
    let brokeCount = run.brokeCount;
    let replenished = false;
    if (balance < 0) throw new Error("Your wallet changed. Choose a smaller wager.");
    if (balance === 0 && delta < 0) {
      balance = 2000;
      brokeCount++;
      replenished = true;
    }
    const wallet = {
      courseId: run.course.courseId,
      courseName: run.course.courseName,
      username: "Guest",
      balance,
      brokeCount,
      localOnly: true,
      replenished,
    };
    this.writeLocalWallet(wallet);
    return wallet;
  }
}
