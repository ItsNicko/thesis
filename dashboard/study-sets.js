import { dbApi } from "./db.js";
import { authApi } from "./auth.js";
import { uiApi } from "./ui.js";
import { AITutor } from "./ai-tutor.js";
import {
  AI_COURSES,
  getDownloadedCourseNames,
  saveDownloadedCourseNames,
} from "./course-library.js";
import {
  getDueConcepts,
  summarizeRetention,
  updateConceptRetention,
} from "./study-retention.js";

export class StudySetManager {
  constructor() {
    this.studySets = [];
    this.downloadedCourses = [];
    this.openCourseFolders = new Set();
    this.activeSet = null;
    this.userProgress = null;
    this.currentSession = {
      mode: null,
      questions: [],
      currentIndex: 0,
      correctCount: 0,
      totalCount: 0,
      conceptId: null,
      answers: [],
    };
  }

  async init() {
    await this.loadStudySets();
    this.setupEventListeners();
    const params = new URLSearchParams(window.location.search);
    const setName = params.get("set");
    if (params.get("view") === "study" && setName) {
      const index = this.studySets.findIndex((set) => set.testName === setName);
      if (index >= 0 && this.downloadedCourses.includes(setName)) {
        await this.openStudySet(index);
      } else {
        this.switchView("study-view");
        uiApi.showToast(
          index >= 0
            ? `Download ${setName} from Topics to open the shared set.`
            : "That study set could not be found.",
          index >= 0 ? "info" : "error",
        );
      }
    }
  }
  async loadStudySets() {
    try {
      const response = await fetch("./tests.json");
      if (!response.ok) throw new Error(`Course catalog request failed (${response.status}).`);
      const catalog = await response.json();
      const localCourses = (catalog.tests || []).map((course) => ({
        ...course,
        tag: course.tag || "",
        isVerified: true,
      }));
      const knownNames = new Set(localCourses.map(({ testName }) => testName));
      this.studySets = [
        ...localCourses,
        ...AI_COURSES.filter(({ testName }) => !knownNames.has(testName)),
      ];
      this.downloadedCourses = getDownloadedCourseNames();

      this.renderStudySetsList();
    } catch (e) {
      console.error("Failed to load topics:", e);
      uiApi.showToast("Topics could not be loaded. Refresh to try again.", "error");
    }
  }

  renderStudySetsList() {
    const list = document.getElementById("study-sets-list");
    if (!list) return;

    const downloadedCount = document.getElementById("downloaded-course-count");
    if (downloadedCount) {
      downloadedCount.textContent = `${this.downloadedCourses.length} downloaded`;
    }
    const folders = new Map([
      ["math", { title: "Math", courses: [] }],
      ["deca", { title: "DECA", courses: [] }],
      ["fbla", { title: "FBLA", courses: [] }],
      ["tsa", { title: "TSA", courses: [] }],
      ["acalympics", { title: "Acalympics", courses: [] }],
      ["other", { title: "Other subjects", courses: [] }],
    ]);
    this.studySets.forEach((set, idx) => {
      folders.get(this.courseFolderKey(set)).courses.push({ set, idx });
    });

    list.replaceChildren(...[...folders.entries()]
      .filter(([, folder]) => folder.courses.length)
      .map(([key, folder]) => {
        const details = document.createElement("details");
        details.className = "course-folder";
        details.dataset.courseFolder = key;
        details.open = this.openCourseFolders.has(key);

        const summary = document.createElement("summary");
        summary.className = "course-folder-summary";
        const title = document.createElement("span");
        title.className = "course-folder-title";
        title.textContent = folder.title;
        const count = document.createElement("span");
        count.className = "course-folder-count";
        count.textContent = `${folder.courses.length} ${folder.courses.length === 1 ? "topic" : "topics"}`;
        summary.append(title, count);

        const contents = document.createElement("div");
        contents.className = "course-folder-courses";
        folder.courses.forEach(({ set, idx }) => {
          contents.appendChild(this.createCourseCard(set, idx));
        });

        details.addEventListener("toggle", () => {
          if (details.open) this.openCourseFolders.add(key);
          else this.openCourseFolders.delete(key);
        });
        details.append(summary, contents);
        return details;
      }));

    this.studySets.forEach(async (set, idx) => {
      try {
        const metrics = await dbApi.getStudySetMetrics(set.testName);
        const uid = authApi.getCurrentUser()?.uid;
        const vote = uid ? await dbApi.getStudySetVote(uid, set.testName) : null;
        this.renderCourseRating(set.testName, metrics, idx, vote);
      } catch (error) {
        console.error(`Could not load metrics for ${set.testName}:`, error);
      }
    });
  }

  courseFolderKey(set) {
    const name = String(set.testName || "").toLowerCase();
    const tag = String(set.tag || "").toLowerCase();
    if (name === "acalympics" || tag.includes("acalympics")) return "acalympics";
    if (tag.includes("deca")) return "deca";
    if (tag.includes("fbla")) return "fbla";
    if (tag.includes("tsa") || name.includes("tsa") || tag.includes("technology")) return "tsa";
    if (tag.includes("math") || tag.includes("calculus") || name.includes("calculus") || name.startsWith("math")) return "math";
    return "other";
  }

  createCourseCard(set, idx) {
    const downloaded = this.downloadedCourses.includes(set.testName);
    const card = document.createElement("article");
    card.className = "course-card";
    card.innerHTML = `
      <div class="course-card-heading">
        <span class="course-download-state">${downloaded ? "In your topics" : set.path ? "Ready to download" : "AI topic"}</span>
      </div>
      <h2>${set.displayName || set.testName}</h2>
      <p class="course-card-meta">${set.questionCount ? `${set.questionCount} practice questions` : set.path ? "Question bank included" : "Questions generated as you study"}</p>
      <div class="course-card-rating" aria-label="Topic rating">
        <div class="course-rating-bar" role="img" aria-label="No ratings yet">
          <span id="set-rating-likes-${idx}" style="width:0%"></span>
          <span id="set-rating-dislikes-${idx}" style="width:0%"></span>
        </div>
        <div class="course-vote-actions">
          <button type="button" class="course-vote-btn" data-course-vote="up" aria-label="Rate ${set.testName} as useful">Useful <span id="set-votes-up-${idx}">0</span></button>
          <button type="button" class="course-vote-btn" data-course-vote="down" aria-label="Rate ${set.testName} as not useful">Not useful <span id="set-votes-down-${idx}">0</span></button>
          <span id="set-rating-percent-${idx}">No ratings</span>
        </div>
      </div>
      <div class="course-card-actions">
        <button type="button" class="btn-secondary" data-course-open="${idx}"${downloaded ? "" : " disabled"}>Open flashcards</button>
        <button type="button" class="${downloaded ? "btn-secondary" : "btn-primary"}" data-course-download="${idx}">${downloaded ? "Remove" : "Download"}</button>
      </div>`;
    card.querySelector("[data-course-open]")?.addEventListener("click", () => this.openStudySet(idx));
    card.querySelector("[data-course-download]")?.addEventListener("click", () => this.toggleCourseDownload(set.testName));
    card.querySelectorAll("[data-course-vote]").forEach((button) => {
      button.addEventListener("click", () => this.handleCourseVote(set.testName, button.dataset.courseVote));
    });
    return card;
  }

  renderCourseRating(courseName, metrics, idx = null, vote = null) {
    const likes = Number(metrics.thumbsUp) || 0;
    const dislikes = Number(metrics.thumbsDown) || 0;
    const total = likes + dislikes;
    const percentage = total ? Math.round((likes / total) * 100) : 0;
    const likesCount = idx === null ? "course-like-count" : `set-votes-up-${idx}`;
    const dislikesCount = idx === null ? "course-dislike-count" : `set-votes-down-${idx}`;
    const percentLabel = idx === null ? "course-rating-percent" : `set-rating-percent-${idx}`;
    const barLikes = idx === null ? "course-rating-likes" : `set-rating-likes-${idx}`;
    const barDislikes = idx === null ? "course-rating-dislikes" : `set-rating-dislikes-${idx}`;
    const likesEl = document.getElementById(likesCount);
    const dislikesEl = document.getElementById(dislikesCount);
    if (likesEl) likesEl.textContent = likes;
    if (dislikesEl) dislikesEl.textContent = dislikes;
    const percentEl = document.getElementById(percentLabel);
    if (percentEl) percentEl.textContent = total ? `${percentage}% like this topic` : "No ratings yet";
    const likesBar = document.getElementById(barLikes);
    const dislikesBar = document.getElementById(barDislikes);
    if (likesBar) {
      likesBar.style.width = `${Math.max(0, total ? percentage : 0)}%`;
      likesBar.title = total ? `${likes} likes` : "No ratings yet";
    }
    if (dislikesBar) {
      dislikesBar.style.width = total ? `${Math.max(0, 100 - percentage)}%` : "0%";
      dislikesBar.title = total ? `${dislikes} dislikes` : "No ratings yet";
    }
    const bar = likesBar?.parentElement;
    if (bar) bar.setAttribute("aria-label", total ? `${percentage}% likes, ${100 - percentage}% dislikes` : "No ratings yet");
    if (idx === null) {
      document.getElementById("course-like-btn")?.setAttribute("aria-pressed", String(vote === "up"));
      document.getElementById("course-dislike-btn")?.setAttribute("aria-pressed", String(vote === "down"));
    } else {
      const card = document.getElementById(likesCount)?.closest(".course-card");
      card?.querySelector('[data-course-vote="up"]')?.setAttribute("aria-pressed", String(vote === "up"));
      card?.querySelector('[data-course-vote="down"]')?.setAttribute("aria-pressed", String(vote === "down"));
    }
  }

  toggleCourseDownload(courseName) {
    const previousCourses = this.downloadedCourses;
    const isDownloaded = this.downloadedCourses.includes(courseName);
    this.downloadedCourses = isDownloaded
      ? this.downloadedCourses.filter((name) => name !== courseName)
      : [...this.downloadedCourses, courseName];
    try {
      saveDownloadedCourseNames(this.downloadedCourses);
      this.renderStudySetsList();
      uiApi.showToast(isDownloaded ? "Topic removed from your library." : "Topic downloaded to your library.", "success");
    } catch (error) {
      this.downloadedCourses = previousCourses;
      console.error("Could not save downloaded course:", error);
      uiApi.showToast("The topic could not be saved. Check your browser storage settings.", "error");
    }
  }

  async handleCourseVote(courseName, vote) {
    const uid = authApi.getCurrentUser()?.uid;
    if (!uid) {
      uiApi.showPopup("Sign in to rate this topic.");
      return;
    }
    try {
      await dbApi.voteOnStudySet(uid, courseName, vote);
      this.renderStudySetsList();
      if (this.activeSet?.id === courseName) await this.updateSocialMetrics();
    } catch (error) {
      console.error(`Could not save ${vote} vote for ${courseName}:`, error);
      uiApi.showToast("Your topic rating could not be saved. Please try again.", "error");
    }
  }

  async openStudySet(idx) {
    const setMeta = this.studySets[idx];
    if (!this.downloadedCourses.includes(setMeta.testName)) {
      uiApi.showPopup("Download this topic before opening it.");
      return;
    }
    try {
      let setContent;
      if (setMeta.path) {
        const res = await fetch(setMeta.path);
        if (!res.ok) throw new Error(`Course file not found (${res.status})`);
        setContent = await res.json();
        if (!setContent.testName && Array.isArray(setContent.tests)) {
          setContent = setContent.tests[0];
        }
      } else {
        const tutor = window.aiTutor || new AITutor();
        const generated = await tutor.generateQuestions({
          topic: setMeta.testName,
          difficulty: "beginner",
          count: 10,
          uid: authApi.getCurrentUser()?.uid,
        });
        setContent = {
          testName: setMeta.testName,
          topics: [{ topic: setMeta.testName, questions: generated }],
        };
      }
      if (!Array.isArray(setContent?.topics)) throw new Error("This topic has no flashcards yet.");

      this.activeSet = {
        meta: setMeta,
        content: setContent,
        id: setMeta.testName,
      };
    } catch (e) {
      uiApi.showPopup(`Error loading topic: ${e.message}`);
      return;
    }

    const uid = authApi.getCurrentUser()?.uid;
    this.userProgress = null;
    if (uid) {
      try {
        this.userProgress = (await dbApi.getStudySetProgress(
          uid,
          this.activeSet.id,
        )) || {
          mastery: 0,
          retention: 0,
          weakConcepts: [],
          reviewsDue: 0,
          concepts: {},
        };
      } catch (e) {
        console.error("Failed to load saved study progress:", e);
        this.userProgress = {
          mastery: 0,
          retention: 0,
          weakConcepts: [],
          reviewsDue: 0,
          concepts: {},
        };
        uiApi.showToast(
          "Saved progress couldn't be loaded. You can still study this set.",
          "error",
        );
      }
    }

    this.renderDashboard();
    this.switchView("study-set-dashboard-view");
  }

  renderDashboard() {
    const { activeSet, userProgress } = this;
    if (!activeSet) return;
    const progressSummary = summarizeRetention(
      userProgress?.concepts,
      activeSet.content.topics.map(({ topic }) => topic),
    );

    const titleEl = document.getElementById("study-set-title");
    if (titleEl) titleEl.textContent = activeSet.id;

    const mastery = progressSummary.mastery;
    const retention = progressSummary.retention;
    const weakCount = progressSummary.weakConcepts.length;
    const reviews = progressSummary.reviewsDue;

    const masteryEl = document.getElementById("study-set-mastery");
    if (masteryEl) this.animateMetric(masteryEl, mastery, "%");
    const retentionEl = document.getElementById("study-set-retention");
    if (retentionEl) this.animateMetric(retentionEl, retention, "%");
    const retentionRing = document.querySelector(".retention-ring");
    if (retentionRing) {
      retentionRing.style.setProperty(
        "--retention-angle",
        `${retention * 3.6}deg`,
      );
      retentionRing.setAttribute("aria-label", `Estimated recall ${retention}%`);
    }
    const weakEl = document.getElementById("study-set-weak");
    if (weakEl) this.animateMetric(weakEl, weakCount);
    const reviewsEl = document.getElementById("study-set-reviews");
    if (reviewsEl) this.animateMetric(reviewsEl, reviews);
    const retentionSummary = document.getElementById("retention-summary-text");
    if (retentionSummary) {
      retentionSummary.textContent = !authApi.getCurrentUser()
        ? "Sign in to save your recall progress."
        : reviews > 0
          ? `${reviews} ${reviews === 1 ? "concept is" : "concepts are"} ready for review.`
          : "Your next review is scheduled when it will help most.";
    }

    this.updateRecommendedAction();
    this.setupDashboardListeners();
    this.updateSocialMetrics();
  }

  async updateSocialMetrics() {
    const { activeSet } = this;
    const uid = authApi.getCurrentUser()?.uid;
    if (!activeSet) return;

    const metrics = await dbApi.getStudySetMetrics(activeSet.id);
    const vote = uid ? await dbApi.getStudySetVote(uid, activeSet.id) : null;
    this.renderCourseRating(activeSet.id, metrics, null, vote);

    if (uid) {
      const liked = await dbApi.isSetLiked(uid, activeSet.id);
      const saved = await dbApi.isSetSaved(uid, activeSet.id);

      const likeBtn = document.getElementById("like-set-btn");
      const saveBtn = document.getElementById("save-set-btn");

      const likeIcon = document.getElementById("like-icon-svg");
      const saveIcon = document.getElementById("save-icon-svg");
      const likeText = document.getElementById("like-text");
      const saveText = document.getElementById("save-text");

      if (likeText) likeText.textContent = liked ? "Liked" : "Like";
      likeBtn?.classList.toggle("active", liked);
      if (liked && likeIcon) {
        likeIcon.setAttribute("fill", "currentColor");
      } else if (likeIcon) {
        likeIcon.setAttribute("fill", "none");
      }

      if (saveText) saveText.textContent = saved ? "Saved" : "Save";
      saveBtn?.classList.toggle("active", saved);
      if (saved && saveIcon) {
        saveIcon.setAttribute("fill", "currentColor");
      } else if (saveIcon) {
        saveIcon.setAttribute("fill", "none");
      }
    }
  }

  setupDashboardListeners() {
    const bindClick = (id, fn) => {
      const el = document.getElementById(id);
      if (el) el.onclick = fn;
    };

    bindClick("backToStudySetsBtn", () => this.switchView("study-view"));
    bindClick("action-start-learning", () => this.startSession("learn"));
    bindClick("action-quick-review", () => this.startSession("review"));
    bindClick("action-study-weak", () => this.startSession("weak"));
    bindClick("action-practice-questions", () => this.startSession("practice"));
    bindClick("action-take-assessment", () => this.startSession("assessment"));
    bindClick("action-flashcards", () => this.startSession("flashcards"));
    bindClick("course-like-btn", () => this.handleCourseVote(this.activeSet?.id, "up"));
    bindClick("course-dislike-btn", () => this.handleCourseVote(this.activeSet?.id, "down"));
    bindClick("action-concept-explorer", () => this.openExplorer());
    bindClick("like-set-btn", () => this.handleSocialAction("like"));
    bindClick("save-set-btn", () => this.handleSocialAction("save"));
    bindClick("share-set-btn", () => this.handleShare());
    bindClick("rate-set-btn", () => this.handleRate());
  }

  async handleRate() {
    const uid = authApi.getCurrentUser()?.uid;
    if (!uid) {
      uiApi.showPopup("Please sign in to rate this set.");
      return;
    }

    const modal = document.getElementById("rating-modal");
    const stars = document.querySelectorAll(".star");
    const submitBtn = document.getElementById("submit-rating-btn");
    const closeBtn = document.getElementById("close-rating-modal");

    let selectedRating = 0;

    const updateStars = (rating) => {
      stars.forEach((s, i) => {
        s.classList.toggle("active", i < rating);
      });
    };

    stars.forEach((star) => {
      star.onclick = () => {
        selectedRating = parseInt(star.dataset.value);
        updateStars(selectedRating);
      };
    });

    submitBtn.onclick = async () => {
      if (selectedRating === 0) {
        uiApi.showPopup("Please select a rating.");
        return;
      }

      try {
        await dbApi.submitRating(uid, this.activeSet.id, selectedRating);
        uiApi.showPopup("Rating submitted successfully!");
        this.updateSocialMetrics();
        modal.style.display = "none";
      } catch (e) {
        console.error("Error submitting rating:", e);
        uiApi.showPopup("Failed to submit rating.");
      }
    };

    closeBtn.onclick = () => {
      modal.style.display = "none";
    };

    modal.style.display = "flex";
    updateStars(0);
  }

  updateRecommendedAction() {
    const { userProgress } = this;
    const actionText = document.getElementById("recommended-action-text");
    const actionBtn = document.getElementById("recommended-action-btn");

    if (!actionText || !actionBtn) return;

    const summary = summarizeRetention(
      userProgress?.concepts,
      this.activeSet?.content.topics.map(({ topic }) => topic) || [],
    );
    if (!userProgress || summary.mastery === 0) {
      actionText.textContent = "Start your first learning session";
      actionBtn.textContent = "Start learning";
      actionBtn.onclick = () => this.startSession("learn");
      return;
    }

    if (summary.reviewsDue > 0) {
      actionText.textContent = `You have ${summary.reviewsDue} concepts due for review`;
      actionBtn.textContent = "Review now";
      actionBtn.onclick = () => this.startSession("review");
    } else if (summary.weakConcepts.length > 0) {
      const weak = summary.weakConcepts[0];
      actionText.textContent = `Fix misunderstanding in ${weak}`;
      actionBtn.textContent = "Practice this concept";
      actionBtn.onclick = () => this.startSession("weak", weak);
    } else {
      actionText.textContent = "Take an assessment to verify mastery";
      actionBtn.textContent = "Start assessment";
      actionBtn.onclick = () => this.startSession("assessment");
    }
  }

  async handleSocialAction(action) {
    const uid = authApi.getCurrentUser()?.uid;
    if (!uid) {
      uiApi.showPopup("Please sign in to " + action + " this set.");
      return;
    }

    try {
      await dbApi.toggleStudySetAction(uid, this.activeSet.id, action);
      uiApi.showPopup(`${action === "like" ? "Liked" : "Saved"} successfully!`);
      this.updateSocialMetrics();
    } catch (e) {
      console.error(`Error toggling ${action}:`, e);
      uiApi.showPopup(`Failed to ${action} set.`);
    }
  }

  handleShare() {
    const url =
      window.location.href.split("?")[0] +
      `?view=study&set=${encodeURIComponent(this.activeSet.id)}`;

    if (navigator.share) {
      navigator
        .share({
          title: `Check out the ${this.activeSet.id} topic!`,
          text: `I'm studying ${this.activeSet.id} on Thesis. Join me!`,
          url: url,
        })
        .catch((error) => {
          console.error("Error sharing:", error);
          this.copyToClipboard(url);
        });
    } else {
      this.copyToClipboard(url);
    }
  }

  copyToClipboard(url) {
    navigator.clipboard.writeText(url).then(() => {
      uiApi.showPopup("Link copied to clipboard!");
    });
  }

  async openExplorer() {
    this.switchView("study-set-explorer-view");
    const { activeSet } = this;

    const explorerTitle = document.getElementById("explorer-title");
    if (explorerTitle) explorerTitle.textContent = activeSet.id;
    
    const treeContainer = document.getElementById("concept-tree-container");
    if (!treeContainer) return;

    const concepts = [...new Set(activeSet.content.topics.map((t) => t.topic))];

    treeContainer.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 12px;">
        <div style="font-weight: 700; font-size: 16px; margin-bottom: 8px;">${activeSet.id}</div>
        ${concepts
          .map(
            (c) => `
          <div class="concept-node" style="cursor: pointer; padding: 10px; border: 1px solid var(--border-color); display: flex; justify-content: space-between; align-items: center; transition: all 0.2s;" onclick="window.studySetManager.showConceptDetail('${c}')">
            <span>${c}</span>
            <span class="mastery-tag ${this.getMasteryClass(c)}">${this.getConceptMastery(c)}%</span>
          </div>
        `,
          )
          .join("")}
      </div>
    `;
  }

  getConceptMastery(conceptId) {
    return this.userProgress?.concepts?.[conceptId]?.mastery || 0;
  }

  getMasteryClass(conceptId) {
    const m = this.getConceptMastery(conceptId);
    return m > 70 ? "strong" : "weak";
  }

  async showConceptDetail(conceptId) {
    const panel = document.getElementById("concept-detail-panel");
    if (!panel) return;
    panel.style.display = "block";

    const nameEl = document.getElementById("detail-concept-name");
    if (nameEl) nameEl.textContent = conceptId;

    const masteryEl = document.getElementById("detail-mastery");
    if (masteryEl) masteryEl.textContent = `${this.getConceptMastery(conceptId)}%`;

    const lastReviewed =
      this.userProgress?.concepts?.[conceptId]?.lastReviewed || "Never";
    const lastReviewedEl = document.getElementById("detail-last-reviewed");
    if (lastReviewedEl) lastReviewedEl.textContent = lastReviewed;

    const mistakes = this.userProgress?.concepts?.[conceptId]
      ?.commonMistakes || ["No common mistakes recorded yet."];
    const mistakesEl = document.getElementById("detail-mistakes");
    if (mistakesEl) {
      mistakesEl.innerHTML = mistakes
        .map((m) => `<li>• ${m}</li>`)
        .join("");
    }

    const practiceBtn = document.getElementById("detail-practice-btn");
    if (practiceBtn) practiceBtn.onclick = () =>
      this.startSession("practice", conceptId);

    const learnBtn = document.getElementById("detail-learn-btn");
    if (learnBtn) learnBtn.onclick = () =>
      this.startSession("learn", conceptId);

    const reviewBtn = document.getElementById("detail-review-btn");
    if (reviewBtn) reviewBtn.onclick = () =>
      this.startSession("review", conceptId);
  }

  async startSession(mode, conceptId = null) {
    this.switchView("study-session-view");
    const title = document.getElementById("session-title");

    const modeNames = {
      learn: "Guided Learning",
      review: "Quick Review",
      weak: "Weak Area Focus",
      practice: "Practice Questions",
      assessment: "Mastery Assessment",
      flashcards: "Flashcards",
    };

    title.textContent = modeNames[mode];

    // Mark as used to increment learners
    const uid = authApi.getCurrentUser()?.uid;
    if (uid && this.activeSet) {
      // Use a non-blocking call or handle error gracefully
      dbApi.markSetUsed(uid, this.activeSet.id).catch((e) => {
        console.warn("Failed to mark set as used:", e);
      });
    }

    // 1. Prepare Questions
    let questions = [];

    const allQuestions = this.activeSet.content.topics.flatMap((t) =>
      t.questions.map((q) => ({ ...q, topic: t.topic })),
    );

    if (conceptId) {
      questions = allQuestions.filter((q) => q.topic === conceptId);
    } else {
      if (mode === "learn") {
        const topic =
          this.activeSet.content.topics[
            Math.floor(Math.random() * this.activeSet.content.topics.length)
          ];
        questions = topic.questions.map((q) => ({ ...q, topic: topic.topic }));
      } else if (mode === "review" || mode === "weak") {
        const dueTopics = mode === "review"
          ? getDueConcepts(this.userProgress?.concepts)
          : [];
        const weakTopics = this.userProgress?.weakConcepts || [];
        const reviewTopics = dueTopics.length ? dueTopics : weakTopics;
        if (reviewTopics.length > 0) {
          const topic = dueTopics.length
            ? dueTopics[0]
            : reviewTopics[Math.floor(Math.random() * reviewTopics.length)];
          questions = allQuestions.filter((q) => q.topic === topic);
        } else {
          questions = allQuestions.slice(0, 10);
        }
      } else if (mode === "practice") {
        questions = this.shuffleArray([...allQuestions]).slice(0, 10);
      } else if (mode === "assessment") {
        questions = this.shuffleArray([...allQuestions]).slice(0, 20);
      } else if (mode === "flashcards") {
        questions = this.shuffleArray([...allQuestions]);
      }
    }

    if (questions.length === 0) {
      uiApi.showPopup("There are no practice questions available for this study mode yet.");
      this.switchView("study-set-dashboard-view");
      return;
    }

    this.currentSession = {
      mode,
      questions: this.shuffleArray(questions),
      currentIndex: 0,
      correctCount: 0,
      totalCount: questions.length,
      conceptId,
      answers: [],
      flashcardRetries: new Set(),
    };

    this.renderCurrentQuestion();
  }

  shuffleArray(arr) {
    const newArr = [...arr];
    for (let i = newArr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [newArr[i], newArr[j]] = [newArr[j], newArr[i]];
    }
    return newArr;
  }

  renderCurrentQuestion() {
    const { questions, currentIndex, totalCount } = this.currentSession;
    const container = document.getElementById("session-container");

    const progress = Math.round((currentIndex / totalCount) * 100);
    document.getElementById("session-progress-text").textContent =
      `${progress}%`;
    document.getElementById("session-progress-bar").style.width =
      `${progress}%`;

    if (currentIndex >= totalCount) {
      this.completeSession();
      return;
    }

    const q = questions[currentIndex];
    if (!q || typeof q.question !== "string" || !Array.isArray(q.options) ||
        typeof q.correctAnswer !== "string" || !q.options.includes(q.correctAnswer)) {
      uiApi.showToast("An incomplete question was skipped.", "error");
      questions.splice(currentIndex, 1);
      this.currentSession.totalCount = questions.length;
      this.renderCurrentQuestion();
      return;
    }
    const card = document.createElement("article");
    card.className = "study-session-card";
    const prompt = document.createElement("div");
    prompt.className = "question";
    prompt.textContent = q.question;
    const options = document.createElement("div");
    options.className = "options";
    q.options.forEach((option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn-secondary";
      button.textContent = option;
      button.addEventListener("click", () => this.handleAnswer(option));
      options.appendChild(button);
    });
    const feedback = document.createElement("div");
    feedback.id = "session-feedback";
    feedback.hidden = true;
    const status = document.createElement("div");
    status.id = "feedback-status";
    const help = document.createElement("div");
    help.id = "feedback-text";
    const next = document.createElement("button");
    next.type = "button";
    next.className = "btn-primary";
    next.textContent = "Next question";
    next.addEventListener("click", () => this.nextQuestion());
    feedback.append(status, help, next);
    card.append(prompt, options, feedback);
    container.replaceChildren(card);
  }
  renderFlashcard(question, index, total) {
    const container = document.getElementById("session-container");
    container.replaceChildren();
    const card = document.createElement("article");
    card.className = "flashcard study-session-card";
    const progress = document.createElement("span");
    progress.className = "eyebrow";
    progress.textContent = `Card ${index} of ${total}`;
    const prompt = document.createElement("h2");
    prompt.className = "flashcard-prompt";
    prompt.textContent = question.question;
    const reveal = document.createElement("button");
    reveal.type = "button";
    reveal.className = "btn-primary";
    reveal.textContent = "Reveal answer";
    reveal.addEventListener("click", () => {
      const answer = document.createElement("div");
      answer.className = "flashcard-answer";
      const answerTitle = document.createElement("strong");
      answerTitle.textContent = question.correctAnswer;
      answer.appendChild(answerTitle);
      if (question.Help) {
        const help = document.createElement("p");
        help.textContent = question.Help;
        answer.appendChild(help);
      }
      const actions = document.createElement("div");
      actions.className = "flashcard-actions";
      [
        { text: "Review again", correct: false, className: "btn-secondary" },
        { text: "Got it", correct: true, className: "btn-primary" },
      ].forEach(({ text, correct, className }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = className;
        button.textContent = text;
        button.addEventListener("click", () => this.rateFlashcard(question, correct));
        actions.appendChild(button);
      });
      reveal.remove();
      card.append(answer, actions);
    });
    card.append(progress, prompt, reveal);
    container.appendChild(card);
  }

  rateFlashcard(question, remembered) {
    if (remembered) this.currentSession.correctCount++;
    this.currentSession.answers.push({ topic: question.topic, correct: remembered });
    const retryKey = question.question;
    if (!remembered && !this.currentSession.flashcardRetries.has(retryKey)) {
      this.currentSession.flashcardRetries.add(retryKey);
      this.currentSession.questions.push(question);
      this.currentSession.totalCount++;
    }
    this.currentSession.currentIndex++;
    this.renderCurrentQuestion();
  }

  handleAnswer(selected) {
    const q = this.currentSession.questions[this.currentSession.currentIndex];
    if (!q) return;
    const isCorrect = selected === q.correctAnswer;

    if (isCorrect) {
      this.currentSession.correctCount++;
    }
    this.currentSession.answers.push({ topic: q.topic, correct: isCorrect });

    const feedback = document.getElementById("session-feedback");
    const status = document.getElementById("feedback-status");
    const text = document.getElementById("feedback-text");

    feedback.hidden = false;
    feedback.classList.toggle("session-feedback-correct", isCorrect);
    status.textContent = isCorrect ? "Correct." : "Not quite. Review the answer, then continue.";
    status.style.color = isCorrect
      ? "var(--color-correct)"
      : "var(--color-wrong)";
    text.textContent = q.Help || `Correct answer: ${q.correctAnswer}`;

    document.querySelectorAll(".options button").forEach((btn) => {
      btn.disabled = true;
      if (btn.textContent.trim() === q.correctAnswer) {
        btn.classList.add("correct");
      } else if (btn.textContent.trim() === selected && !isCorrect) {
        btn.classList.add("incorrect");
      }
    });
  }

  nextQuestion() {
    this.currentSession.currentIndex++;
    this.renderCurrentQuestion();
  }

  async completeSession() {
    const { correctCount, totalCount } = this.currentSession;

    const uid = authApi.getCurrentUser()?.uid;
    let progressSaveFailed = false;
    if (uid && this.activeSet) {
      const concepts = { ...this.userProgress?.concepts };
      const answersByTopic = this.currentSession.answers.reduce((groups, answer) => {
        groups[answer.topic] ||= { correct: 0, total: 0 };
        groups[answer.topic].correct += Number(answer.correct);
        groups[answer.topic].total++;
        return groups;
      }, {});
      Object.entries(answersByTopic).forEach(([topic, result]) => {
        concepts[topic] = updateConceptRetention(
          concepts[topic],
          result.correct,
          result.total,
        );
      });
      const summary = summarizeRetention(
        concepts,
        this.activeSet.content.topics.map(({ topic }) => topic),
      );

      const progress = {
        ...summary,
        concepts,
      };
      try {
        await dbApi.updateStudySetProgress(uid, this.activeSet.id, progress);
        this.userProgress = progress;
      } catch (e) {
        progressSaveFailed = true;
        console.error("Failed to save study progress:", e);
        uiApi.showToast(
          "Session complete, but progress couldn't be saved. Check your connection and try again.",
          "error",
        );
      }
    }

    this.renderDashboard();
    this.switchView("study-set-dashboard-view");
    this.celebrateRetention(correctCount, totalCount, progressSaveFailed);
  }

  animateMetric(element, target, suffix = "") {
    const previous = Number.parseInt(element.textContent, 10) || 0;
    element.dataset.value = String(target);
    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    if (prefersReducedMotion || previous === target) {
      element.textContent = `${target}${suffix}`;
      return;
    }

    const startedAt = performance.now();
    const duration = 720;
    const update = (now) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 4);
      const value = Math.round(previous + (target - previous) * eased);
      element.textContent = `${value}${suffix}`;
      if (progress < 1) requestAnimationFrame(update);
    };

    requestAnimationFrame(update);
  }

  celebrateRetention(correctCount, totalCount, progressSaveFailed = false) {
    const celebration = document.getElementById("retention-celebration");
    if (!celebration) return;

    celebration
      .querySelectorAll(".retention-confetti-piece")
      .forEach((piece) => piece.remove());
    celebration.classList.remove("retention-celebrating");

    const summary = document.getElementById("retention-summary-text");
    if (summary) {
      summary.textContent = authApi.getCurrentUser()
        ? progressSaveFailed
          ? `Session complete — ${correctCount} of ${totalCount} correct. Progress could not be saved, so your previous review plan is still shown.`
          : `Session complete — ${correctCount} of ${totalCount} correct. Your recall plan is up to date.`
        : "Session complete. Sign in to save your recall progress.";
    }

    if (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      !authApi.getCurrentUser()
    ) {
      return;
    }

    for (let index = 0; index < 16; index++) {
      const piece = document.createElement("span");
      piece.className = "retention-confetti-piece";
      piece.setAttribute("aria-hidden", "true");
      piece.style.setProperty("--confetti-x", `${Math.random() * 220 - 110}px`);
      piece.style.setProperty("--confetti-y", `${Math.random() * -70 - 45}px`);
      piece.style.setProperty("--confetti-turn", `${Math.random() * 360}deg`);
      piece.style.setProperty("--confetti-delay", `${Math.random() * 120}ms`);
      piece.addEventListener("animationend", () => {
        piece.remove();
        if (!celebration.querySelector(".retention-confetti-piece")) {
          celebration.classList.remove("retention-celebrating");
        }
      }, { once: true });
      celebration.appendChild(piece);
    }

    requestAnimationFrame(() => {
      celebration.classList.add("retention-celebrating");
    });
  }

  switchView(viewId) {
    document
      .querySelectorAll(".view")
      .forEach((v) => (v.style.display = "none"));
    const target = document.getElementById(viewId);
    if (target) {
      target.style.display = "block";
      window.animateDashboardView?.(target);
    }

    document.querySelectorAll(".nav-item").forEach((item) => {
      item.classList.toggle(
        "active",
        item.getAttribute("data-view") === viewId,
      );
    });
  }

  setupEventListeners() {
    document
      .getElementById("backToDashboardBtn")
      ?.addEventListener("click", () => {
        this.switchView("study-set-dashboard-view");
      });
    document.getElementById("exitSessionBtn")?.addEventListener("click", () => {
      this.switchView("study-set-dashboard-view");
    });
    this.setupRatingModalListeners();
  }

  setupRatingModalListeners() {
    const modal = document.getElementById("rating-modal");
    if (!modal) return;

    const stars = document.querySelectorAll(".star");
    const submitBtn = document.getElementById("submit-rating-btn");
    const closeBtn = document.getElementById("close-rating-modal");

    let selectedRating = 0;

    const updateStars = (rating) => {
      stars.forEach((s, i) => {
        s.classList.toggle("active", i < rating);
      });
    };

    stars.forEach((star) => {
      star.onclick = () => {
        selectedRating = parseInt(star.dataset.value);
        updateStars(selectedRating);
      };
    });

    submitBtn.onclick = async () => {
      const uid = authApi.getCurrentUser()?.uid;
      if (!uid) {
        uiApi.showPopup("Please sign in to rate this set.");
        return;
      }

      if (selectedRating === 0) {
        uiApi.showPopup("Please select a rating.");
        return;
      }

      try {
        await dbApi.submitRating(uid, this.activeSet.id, selectedRating);
        uiApi.showPopup("Rating submitted successfully!");
        this.updateSocialMetrics();
        modal.style.display = "none";
      } catch (e) {
        console.error("Error submitting rating:", e);
        uiApi.showPopup("Failed to submit rating.");
      }
    };

    closeBtn.onclick = () => {
      modal.style.display = "none";
    };
  }

  async handleRate() {
    const uid = authApi.getCurrentUser()?.uid;
    if (!uid) {
      uiApi.showPopup("Please sign in to rate this set.");
      return;
    }

    const modal = document.getElementById("rating-modal");
    if (modal) {
      modal.style.display = "flex";
      // Reset stars to 0 when opening
      const stars = document.querySelectorAll(".star");
      stars.forEach((s) => s.classList.remove("active"));
    }
  }
}
