import { DoomscrollManager } from "./doomscroll.js";
import { StudySetManager } from "./study-sets.js";
import { GamesManager } from "./games.js";
import { AITutor } from "./ai-tutor.js";
import { initAuthUI } from "./auth-ui.js";
import { authApi } from "./auth.js";
import { uiApi } from "./ui.js";
import { dbApi } from "./db.js";
import { SecureExamManager } from "./secure-exam.js";
import { testEngine } from "./test-engine.js";
import {
  AI_COURSES,
  courseCategory,
  getDownloadedCourseNames,
} from "./course-library.js";

const studySetManager = new StudySetManager();
window.studySetManager = studySetManager;

let secureExamManager = null;
let currentPracticeStartedAt = 0;
let currentPracticeRunId = null;
let friendsLoadId = 0;
let secureExamStartInProgress = false;

function createLeaderboardAvatar(url, username) {
  const avatar = document.createElement("span");
  avatar.className = "leaderboard-avatar";
  avatar.setAttribute("aria-hidden", "true");
  const fallback = document.createElement("span");
  fallback.className = "leaderboard-avatar-fallback";
  fallback.textContent = String(username || "L").trim().charAt(0).toUpperCase() || "L";
  avatar.appendChild(fallback);
  if (url) {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("load", () => fallback.remove(), { once: true });
    image.addEventListener("error", () => image.remove(), { once: true });
    avatar.appendChild(image);
  }
  return avatar;
}

window.handleDashboardViewChange = (viewId) => {
  if (viewId === "analysis-view") {
    const signedIn = Boolean(authApi.getCurrentUser());
    const gate = document.getElementById("analysisGate");
    const content = document.getElementById("analysisContent");
    if (gate) gate.style.display = signedIn ? "none" : "flex";
    if (content) content.style.display = signedIn ? "block" : "none";
  }
  if (viewId === "friends-view") void loadFriendsView();
  if (viewId === "practice-view") void loadPracticeLeaderboard();
  if (viewId === "games-view") void window.gamesManager?.loadWallet();
};

// Simple view manager to handle navigation
async function initializeDashboard() {
  initAuthUI();

  if (!document.body.classList.contains("dashboard-app")) {
    authApi
      .init()
      .catch((error) => console.error("Auth initialization failed:", error));
    return;
  }

  // Register auth listener first so we don't miss the initial state
  authApi.onAuthChange(async (user) => {
    console.log(
      "Auth state changed:",
      user ? `User ${user.uid} logged in` : "User logged out",
    );
    await handleAuthStateChange(user);
  });

  document.getElementById("logoutBtn")?.addEventListener("click", async () => {
    await authApi.signOut();
    window.location.reload();
  });

  document
    .getElementById("deleteAccountBtn")
    ?.addEventListener("click", async () => {
      if (
        confirm(
          "Delete your sign-in account? You will lose access to this account. Your profile will be marked deleted, but study records, social records, and uploaded files may remain in the service. This does not erase all associated data.",
        )
      ) {
        try {
          const user = authApi.getCurrentUser();
          if (!user) return;
          await dbApi.deleteUserProfile(user.uid);
          await authApi.deleteAccount();
          uiApi.showPopup("Account deleted successfully.");
          window.location.reload();
        } catch (e) {
          console.error("Delete account failed:", e);
          uiApi.showPopup("Error deleting account: " + e.message);
        }
      }
    });

  document
    .getElementById("viewProfileBtn")
    ?.addEventListener("click", async () => {
      const user = authApi.getCurrentUser();
      if (!user) return uiApi.showPopup("Please log in to view your profile.");

      try {
        const profile = await dbApi.getUserProfile(user.uid);
        const scores = await dbApi.fetchUserScores(user.uid);

        const totalPoints = scores.reduce((sum, s) => sum + (s.points || 0), 0);
        const testsCount = new Set(scores.map((s) => s.testId)).size;

        document.getElementById("profileAvatar").src =
          profile?.avatarUrl || "https://www.gravatar.com/avatar/?d=mp&s=120";
        document.getElementById("profileName").textContent =
          profile?.username || user.displayName || "User";
        document.getElementById("profileUid").textContent = `UID: ${user.uid}`;
        document.getElementById("profileTotalPoints").textContent = totalPoints;
        document.getElementById("profileTestsCount").textContent = testsCount;

        switchView("profile-view");
      } catch (e) {
        console.error("Failed to load public profile:", e);
        uiApi.showPopup("Error loading profile.");
      }
    });

  document.getElementById("backToAccountBtn")?.addEventListener("click", () => {
    switchView("account-view");
  });

  document.getElementById("openPrivacyBtn")?.addEventListener("click", () => {
    window.location.href = "../privacy.html";
  });

  document.getElementById("openTosBtn")?.addEventListener("click", () => {
    window.location.href = "../terms.html";
  });

  document.getElementById("save-research-consent")?.addEventListener("click", async () => {
    const user = authApi.getCurrentUser();
    const status = document.getElementById("research-consent-status");
    if (!user) {
      if (status) status.textContent = "Sign in before saving a research choice.";
      return;
    }
    const accepted = document.getElementById("research-consent-checkbox")?.checked;
    if (accepted && !confirm("Confirm that you are 18 or older and consent to the optional research data described above.")) {
      return;
    }
    if (status) status.textContent = "Saving…";
    try {
      if (accepted) {
        await dbApi.setResearchConsent(user.uid, true);
        if (status) status.textContent = "Your choice is saved. You can opt out any time.";
      } else {
        await dbApi.revokeResearchConsent(user.uid);
        if (status) status.textContent = "Opted out. Previously collected research events were deleted.";
      }
    } catch (error) {
      console.error("Could not save research consent:", error);
      if (status) status.textContent = "Could not save your choice. Please try again.";
    }
  });

  document.getElementById("copy-friend-code")?.addEventListener("click", async () => {
    const code = document.getElementById("my-friend-code")?.textContent;
    if (!code || code === "Sign in to create a code") return;
    try {
      await navigator.clipboard.writeText(code);
      document.getElementById("friend-status").textContent = "Friend code copied.";
    } catch (error) {
      console.error("Could not copy friend code:", error);
      document.getElementById("friend-status").textContent = "Copy failed. Select and copy the code manually.";
    }
  });

  document.getElementById("friend-code-input")?.addEventListener("input", (event) => {
    event.currentTarget.value = event.currentTarget.value
      .replace(/[^a-f0-9]/gi, "")
      .slice(0, 8)
      .toUpperCase();
  });

  document.getElementById("friend-request-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const user = authApi.getCurrentUser();
    const status = document.getElementById("friend-status");
    const code = document.getElementById("friend-code-input")?.value;
    if (!user) {
      if (status) status.textContent = "Sign in to send friend requests.";
      return;
    }
    if (!/^[A-F0-9]{8}$/i.test(String(code || "").trim())) {
      if (status) status.textContent = "Enter the 8-character friend code.";
      return;
    }
    if (status) status.textContent = "Sending request…";
    try {
      await dbApi.sendFriendRequest(user.uid, code);
      document.getElementById("friend-code-input").value = "";
      if (status) status.textContent = "Friend request sent.";
      await loadFriendsView();
    } catch (error) {
      console.error("Could not send friend request:", error);
      if (status) status.textContent = error.message || "Could not send friend request.";
    }
  });

  document.querySelectorAll("[data-practice-board-scope]").forEach((button) => {
    button.addEventListener("click", () => {
      document.querySelectorAll("[data-practice-board-scope]").forEach((tab) => {
        const active = tab === button;
        tab.classList.toggle("is-active", active);
        tab.setAttribute("aria-pressed", String(active));
      });
      loadPracticeLeaderboard();
    });
  });
  document.getElementById("refresh-practice-leaderboard")?.addEventListener("click", () => {
    loadPracticeLeaderboard();
  });
  document.getElementById("refresh-friends")?.addEventListener("click", async () => {
    await loadFriendsView();
    await loadPracticeLeaderboard();
  });

  document
    .getElementById("saveUsernameBtn")
    ?.addEventListener("click", async () => {
      const user = authApi.getCurrentUser();
      if (!user) return;
      const newUsername = document
        .getElementById("updateUsername")
        .value.trim();
      if (!newUsername) return uiApi.showPopup("Please enter a username.");
      try {
        await dbApi.updateUserProfile(user.uid, { username: newUsername });
        uiApi.showPopup("Username updated!");
        handleAuthStateChange(user);
      } catch (e) {
        uiApi.showPopup("Error updating username.");
      }
    });

  document.getElementById("uploadAvatarBtn")?.addEventListener("click", () => {
    document.getElementById("avatarUpload").click();
  });

  document
    .getElementById("avatarUpload")
    ?.addEventListener("change", async (e) => {
      const user = authApi.getCurrentUser();
      if (!user) return;
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const statusEl = document.getElementById("avatarStatus");
        if (statusEl) statusEl.textContent = "Uploading...";

        const avatarUrl = await dbApi.uploadAvatar(user.uid, file);
        await dbApi.updateUserProfile(user.uid, { avatarUrl });

        uiApi.showPopup("Avatar updated successfully!");
        handleAuthStateChange(user);
      } catch (e) {
        console.error("Avatar upload failed:", e);
        document.getElementById("avatarStatus").textContent = `Upload failed: ${e.message}`;
        uiApi.showPopup("Error uploading avatar.");
      }
    });

  authApi.init()
    .then(() => console.log("Auth initialized successfully"))
    .catch((error) => console.error("Auth initialization failed:", error));

  initDropdowns();
  loadExamTopics();
  populateHierarchicalDropdowns();
  window.addEventListener("courses-updated", populateHierarchicalDropdowns);
  testEngine
    .loadTests()
    .then((tests) => {
      const countEl = document.getElementById("stat-tests");
      if (countEl) countEl.textContent = tests.length.toLocaleString();
    })
    .catch((e) => {
      console.error("Failed to load available tests:", e);
      const countEl = document.getElementById("stat-tests");
      if (countEl) countEl.textContent = "Unavailable";
      uiApi.showToast("Test list could not be loaded. Refresh to try again.", "error");
    });
  studySetManager.init().catch((error) => {
    console.error("Study sets failed to initialize:", error);
  });

  const doomscrollManager = new DoomscrollManager();
  window.doomscrollManager = doomscrollManager;

  const gamesManager = new GamesManager();
  window.gamesManager = gamesManager;
  gamesManager.init().catch((error) => {
    console.error("Game Center failed to initialize:", error);
  });

  const aiTutor = new AITutor();
  window.aiTutor = aiTutor;

  document
    .getElementById("exam-start-btn")
    ?.addEventListener("click", startSecureExam);
  document.getElementById("exam-prev-btn")?.addEventListener("click", () => {
    if (!secureExamManager) return;
    secureExamManager.examState.currentIndex--;
    renderSecureQuestion();
  });
  document.getElementById("exam-next-btn")?.addEventListener("click", () => {
    if (!secureExamManager) return;
    secureExamManager.examState.currentIndex++;
    renderSecureQuestion();
  });
  document.getElementById("exam-submit-btn")?.addEventListener("click", () => {
    if (!secureExamManager) return;
    if (confirm("Are you sure you want to submit the exam?")) {
      secureExamManager.submitExam();
    }
  });
  document.getElementById("exam-restart-btn")?.addEventListener("click", () => {
    secureExamManager = null;
    switchView("dashboard-view");
  });
  document.getElementById("exam-redo-btn")?.addEventListener("click", () => {
    secureExamManager = null;
    document.getElementById("exam-report").style.display = "none";
    document.getElementById("exam-setup").style.display = "block";
    void startSecureExam();
  });
  document.getElementById("exam-another-btn")?.addEventListener("click", () => {
    secureExamManager = null;
    document.getElementById("exam-report").style.display = "none";
    document.getElementById("exam-setup").style.display = "block";
    document.getElementById("exam-topic-selector")?.scrollIntoView({ behavior: "smooth", block: "center" });
    document.querySelector("#exam-topic-selector .dropdown-header")?.focus();
  });
  window.addEventListener("exam-submitted", showSecureReport);
  document
    .getElementById("startBtn")
    ?.addEventListener("click", startPracticeTest);
  document.getElementById("quickPracticeBtn")?.addEventListener("click", () => {
    switchView("practice-view");
    document.getElementById("dropdownHeader")?.focus();
  });
  document.getElementById("quickAnalysisBtn")?.addEventListener("click", () => {
    switchView("analysis-view");
    const user = authApi.getCurrentUser();
    const gate = document.getElementById("analysisGate");
    const content = document.getElementById("analysisContent");
    if (!user) {
      if (gate) gate.style.display = "flex";
      if (content) content.style.display = "none";
      return;
    }
    if (gate) gate.style.display = "none";
    if (content) content.style.display = "block";
    const selectedTest =
      document.getElementById("analysisTestDropdown")?.dataset.value;
    if (selectedTest) updateAnalytics(selectedTest);
  });
  document.getElementById("analysisAccountBtn")?.addEventListener("click", () => {
    switchView("account-view");
    document.getElementById("username")?.focus();
  });
  document.addEventListener("click", (e) => {
    const item = e.target.closest(".dropdown-item");
    if (item) {
      const dropdown = item.closest(".custom-dropdown");
      if (dropdown?.id === "analysisTestDropdown") {
        updateAnalytics(item.dataset.value);
      }
      if (dropdown?.id === "testDropdown") {
        loadPracticeLeaderboard(item.dataset.value);
      }
    }
  });

  const requestedView = new URLSearchParams(window.location.search).get("view");
  const viewByQuery = {
    dashboard: "dashboard-view",
    practice: "practice-view",
    analysis: "analysis-view",
    study: "study-view",
    tutor: "ai-view",
    exam: "exam-view",
    games: "games-view",
    friends: "friends-view",
  };
  if (viewByQuery[requestedView]) switchView(viewByQuery[requestedView]);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initializeDashboard, {
    once: true,
  });
} else {
  void initializeDashboard();
}

function switchView(viewId) {
  document.querySelectorAll(".view").forEach((v) => (v.style.display = "none"));
  const target = document.getElementById(viewId);
  if (target) {
    target.style.display = "block";
    window.animateDashboardView?.(target);
  }

  document.querySelectorAll(".nav-item").forEach((nav) => {
    nav.classList.toggle("active", nav.getAttribute("data-view") === viewId);
  });
  window.handleDashboardViewChange?.(viewId);
}

async function loadPracticeLeaderboard(testId) {
  const list = document.getElementById("practice-leaderboard-list");
  if (!list) return;
  const selectedTest = testId || document.getElementById("testDropdown")?.dataset.value;
  if (!selectedTest) {
    list.textContent = "Select a test to see scores.";
    return;
  }
  list.textContent = "Loading scores…";
  const scope = document.querySelector("[data-practice-board-scope].is-active")?.dataset.practiceBoardScope || "everyone";
  const user = authApi.getCurrentUser();
  try {
    if (scope === "friends" && !user) {
      list.textContent = "Sign in to see friend scores.";
      return;
    }
    const friendUids = scope === "friends"
      ? (await dbApi.getFriends(user.uid)).map((friend) => friend.uid)
      : [];
    const rows = await dbApi.fetchLeaderboard(selectedTest, { scope, friendUids });
    const publicProfiles = await dbApi.getPublicProfiles(rows.map((row) => row.uid));
    list.replaceChildren();
    if (!rows.length) {
      list.textContent = scope === "friends" && !friendUids.length
        ? "Add friends to see their scores here."
        : "No scores yet for this test.";
      return;
    }
    rows.slice(0, 20).forEach((row, index) => {
      const entry = document.createElement("li");
      entry.className = "practice-leaderboard-row";
      const profile = publicProfiles.get(row.uid);
      const username = profile?.username || row.username || "Learner";
      const person = document.createElement("span");
      person.className = "leaderboard-person";
      person.append(createLeaderboardAvatar(profile?.avatarUrl || row.avatarUrl, username));
      const name = document.createElement("strong");
      name.textContent = username;
      person.appendChild(name);
      const rank = document.createElement("span");
      rank.className = "leaderboard-rank";
      rank.textContent = String(index + 1).padStart(2, "0");
      const score = document.createElement("span");
      score.className = "leaderboard-score";
      score.textContent = `${Number(row.score) || 0} points`;
      entry.append(rank, person, score);
      list.appendChild(entry);
    });
  } catch (error) {
    console.error("Failed to load practice leaderboard:", error);
    list.textContent = "Could not load scores. Please try again.";
  }
}

async function loadFriendsView() {
  const loadId = ++friendsLoadId;
  const user = authApi.getCurrentUser();
  const codeEl = document.getElementById("my-friend-code");
  const requestsList = document.getElementById("friend-requests-list");
  const friendsList = document.getElementById("friends-list");
  if (!user) {
    if (codeEl) codeEl.textContent = "Sign in to create a code";
    if (requestsList) requestsList.textContent = "Sign in to view requests.";
    if (friendsList) friendsList.textContent = "Sign in to see friends.";
    return;
  }
  if (requestsList) requestsList.textContent = "Loading requests…";
  if (friendsList) friendsList.textContent = "Loading friends…";
  try {
    const profile = await dbApi.getUserProfile(user.uid);
    if (loadId !== friendsLoadId || authApi.getCurrentUser()?.uid !== user.uid) return;
    const code = await dbApi.ensureFriendCode(user.uid, profile?.username || user.displayName);
    if (codeEl) codeEl.textContent = code;
    const [requests, friends] = await Promise.all([
      dbApi.getFriendRequests(user.uid),
      dbApi.getFriends(user.uid),
    ]);
    if (loadId !== friendsLoadId || authApi.getCurrentUser()?.uid !== user.uid) return;
    const profileUids = [
      ...new Set([
        ...requests.received.map((request) => request.senderUid),
        ...requests.sent.map((request) => request.recipientUid),
        ...friends.map((friend) => friend.uid),
      ]),
    ];
    const profiles = await dbApi.getPublicProfiles(profileUids);
    if (loadId !== friendsLoadId || authApi.getCurrentUser()?.uid !== user.uid) return;
    const profileFor = (uid) => profiles.get(uid) || {};
    requestsList.replaceChildren();
    if (!requests.received.length && !requests.sent.length) {
      requestsList.textContent = "No pending requests.";
    }
    for (const request of requests.received) {
      const item = document.createElement("li");
      const profile = profileFor(request.senderUid);
      const name = document.createElement("strong");
      name.textContent = profile.username || "A learner";
      const person = document.createElement("span");
      person.className = "friend-person";
      person.append(createLeaderboardAvatar(profile.avatarUrl, name.textContent), name);
      item.appendChild(person);
      for (const [label, accept] of [["Accept", true], ["Decline", false]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn-secondary";
        button.textContent = label;
        button.addEventListener("click", async () => {
          button.disabled = true;
          button.textContent = "Saving…";
          try {
            await dbApi.respondToFriendRequest(user.uid, request.id, request.senderUid, accept);
            const status = document.getElementById("friend-status");
            if (status) status.textContent = accept ? "Friend request accepted." : "Request declined.";
            await loadFriendsView();
            if (accept) await loadPracticeLeaderboard();
          } catch (error) {
            console.error("Could not respond to friend request:", error);
            const status = document.getElementById("friend-status");
            if (status) status.textContent = error.message || "Could not update this request.";
            button.disabled = false;
            button.textContent = label;
          }
        });
        item.appendChild(button);
      }
      requestsList.appendChild(item);
    }
    for (const request of requests.sent) {
      const item = document.createElement("li");
      const profile = profileFor(request.recipientUid);
      const person = document.createElement("span");
      person.className = "friend-person";
      const name = document.createElement("span");
      name.textContent = `Request sent to ${profile.username || "a learner"}`;
      person.append(createLeaderboardAvatar(profile.avatarUrl, name.textContent), name);
      item.appendChild(person);
      requestsList.appendChild(item);
    }
    friendsList.replaceChildren();
    if (!friends.length) friendsList.textContent = "No friends yet.";
    for (const friend of friends) {
      const item = document.createElement("li");
      const profile = profileFor(friend.uid);
      const name = document.createElement("strong");
      name.textContent = profile.username || "Learner";
      const person = document.createElement("span");
      person.className = "friend-person";
      person.append(createLeaderboardAvatar(profile.avatarUrl, name.textContent), name);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn-secondary";
      remove.textContent = "Remove";
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        remove.textContent = "Removing…";
        try {
          await dbApi.removeFriend(user.uid, friend.id);
          const status = document.getElementById("friend-status");
          if (status) status.textContent = `${name.textContent} removed from your friends.`;
          await loadFriendsView();
          await loadPracticeLeaderboard();
        } catch (error) {
          console.error("Could not remove friend:", error);
          const status = document.getElementById("friend-status");
          if (status) status.textContent = error.message || "Could not remove friend.";
          remove.disabled = false;
          remove.textContent = "Remove";
        }
      });
      item.append(person, remove);
      friendsList.appendChild(item);
    }
  } catch (error) {
    if (loadId !== friendsLoadId) return;
    console.error("Failed to load friends:", error);
    if (codeEl) codeEl.textContent = "Could not load friend code.";
    if (requestsList) requestsList.textContent = "Could not load requests. Please try again.";
    if (friendsList) friendsList.textContent = "Could not load friends. Please try again.";
  }
}

async function populateAnalysisDropdown(uid) {
  try {
    const scores = await dbApi.fetchUserScores(uid);
    const completedTests = [...new Set(scores.map((s) => s.testId))];

    const menu = document.querySelector("#analysisTestDropdown .dropdown-menu");
    if (!menu) return;

    if (completedTests.length === 0) {
      menu.innerHTML = `<div class="dropdown-item" style="color: var(--text-muted); cursor: default;" data-value="">No tests completed yet</div>`;
      menu.firstElementChild.tabIndex = 0;
      menu.firstElementChild.setAttribute("role", "button");
      return;
    }

    const items = completedTests
      .map(
        (testId) => `
      <div class="dropdown-item" data-value="${testId}">${testId}</div>
    `,
      )
      .join("");

    menu.innerHTML = items;
    menu.querySelectorAll(".dropdown-item").forEach((item) => {
      item.tabIndex = 0;
      item.setAttribute("role", "button");
    });
  } catch (e) {
    console.error("Failed to populate analysis dropdown:", e);
  }
}

async function handleAuthStateChange(user) {
  const accountNameEl = document.getElementById("accountName");
  const userAvatarEl = document.getElementById("userAvatar");
  const statAccountEl = document.getElementById("stat-account");
  const logoutBtn = document.getElementById("logoutBtn");
  const userAccountFields = document.getElementById("userAccountFields");
  const authForm = document.getElementById("authForm");
  const updateUsernameInput = document.getElementById("updateUsername");

  if (user) {
    const fallbackUsername = user.displayName || user.email?.split("@")[0] || "User";
    if (accountNameEl) accountNameEl.textContent = fallbackUsername;
    if (updateUsernameInput) updateUsernameInput.value = fallbackUsername;
    if (statAccountEl) statAccountEl.textContent = "Member";
    if (logoutBtn) logoutBtn.style.display = "block";
    if (document.getElementById("deleteAccountBtn"))
      document.getElementById("deleteAccountBtn").style.display = "block";
    if (userAccountFields) userAccountFields.style.display = "flex";
    if (authForm) authForm.style.display = "none";

    try {
      const profile = await dbApi.getUserProfile(user.uid);
      if (profile) {
        const username = profile.username || fallbackUsername;
        if (accountNameEl) accountNameEl.textContent = username;
        if (updateUsernameInput) updateUsernameInput.value = username;
        if (profile.avatarUrl && userAvatarEl) {
          userAvatarEl.src = profile.avatarUrl;
        }
      }
      try {
        await dbApi.syncPublicProfile(user.uid, {
          username: profile?.username || fallbackUsername,
          avatarUrl: profile?.avatarUrl || user.photoURL || "",
        });
      } catch (profileSyncError) {
        console.warn("Could not refresh the public leaderboard profile:", profileSyncError);
      }
      const consent = await dbApi.getResearchConsent(user.uid);
      const consentCheckbox = document.getElementById("research-consent-checkbox");
      const consentStatus = document.getElementById("research-consent-status");
      if (consentCheckbox) consentCheckbox.checked = consent?.accepted === true;
      if (consentStatus) {
        consentStatus.textContent = consent?.accepted
          ? "Opted in. You can opt out here; existing research events will be deleted."
          : "Research collection is off unless you choose to opt in.";
      }
      const authStatus = document.getElementById("authStatus");
      if (authStatus) authStatus.textContent = "";
    } catch (e) {
      console.error("Failed to load user profile:", e);
      const authStatus = document.getElementById("authStatus");
      if (authStatus) authStatus.textContent = "Signed in, but some account details could not be loaded.";
    }
    await populateAnalysisDropdown(user.uid);
    if (window.aiTutor) {
      await window.aiTutor.loadRecentLog();
    }
  } else {
    const consentCheckbox = document.getElementById("research-consent-checkbox");
    const consentStatus = document.getElementById("research-consent-status");
    if (consentCheckbox) {
      consentCheckbox.checked = false;
      consentCheckbox.disabled = true;
    }
    if (consentStatus) consentStatus.textContent = "Sign in to manage an optional research choice.";
    const saveConsentButton = document.getElementById("save-research-consent");
    if (saveConsentButton) saveConsentButton.disabled = true;
    if (accountNameEl) accountNameEl.textContent = "Guest User";
    if (userAvatarEl)
      userAvatarEl.src = "https://www.gravatar.com/avatar/?d=mp&s=32";
    if (statAccountEl) statAccountEl.textContent = "Guest";
    if (logoutBtn) logoutBtn.style.display = "none";
    if (document.getElementById("deleteAccountBtn"))
      document.getElementById("deleteAccountBtn").style.display = "none";
    if (userAccountFields) userAccountFields.style.display = "none";
    if (authForm) authForm.style.display = "flex";
  }
  if (user) {
    const consentCheckbox = document.getElementById("research-consent-checkbox");
    const saveConsentButton = document.getElementById("save-research-consent");
    if (consentCheckbox) consentCheckbox.disabled = false;
    if (saveConsentButton) saveConsentButton.disabled = false;
  }
  if (document.getElementById("friends-view")?.style.display === "block") {
    await loadFriendsView();
  }
  if (document.getElementById("practice-view")?.style.display === "block") {
    await loadPracticeLeaderboard();
  }
  if (document.getElementById("games-view")?.style.display === "block") {
    await window.gamesManager?.loadWallet();
  }
}

function promptForAccount(message) {
  uiApi.showPopup(message);
  document.querySelectorAll(".view").forEach((v) => (v.style.display = "none"));
  const accountView = document.getElementById("account-view");
  if (accountView) accountView.style.display = "block";
  document.querySelectorAll(".nav-item").forEach((nav) => {
    nav.classList.toggle(
      "active",
      nav.getAttribute("data-view") === "account-view",
    );
  });
}

async function loadExamTopics() {
  // This is now handled by populateHierarchicalDropdowns
}

function initDropdowns() {
  document.querySelectorAll(".dropdown-header").forEach((header) => {
    header.setAttribute("role", "button");
    header.setAttribute("aria-haspopup", "true");
    header.setAttribute("aria-expanded", "false");
    header.tabIndex = 0;
  });

  document.querySelectorAll(".dropdown-item").forEach((item) => {
    item.tabIndex = 0;
    item.setAttribute("role", "button");
    if (item.classList.contains("has-submenu")) {
      item.setAttribute("aria-expanded", "false");
    }
  });

  document.addEventListener("click", (e) => {
    const header = e.target.closest(".dropdown-header");
    const item = e.target.closest(".dropdown-item");
    const dropdown = e.target.closest(".custom-dropdown");

    if (header) {
      e.stopPropagation();
      const menu = header.nextElementSibling;
      const isOpen = menu.classList.contains("show");

      document
        .querySelectorAll(".dropdown-menu")
        .forEach((m) => m.classList.remove("show"));
      document
        .querySelectorAll(".dropdown-header")
        .forEach((dropdownHeader) =>
          dropdownHeader.setAttribute("aria-expanded", "false"),
        );
      document.querySelectorAll(".has-submenu.submenu-open").forEach((item) => {
        item.classList.remove("submenu-open");
        item.setAttribute("aria-expanded", "false");
      });

      if (!isOpen) {
        menu.classList.add("show");
        header.setAttribute("aria-expanded", "true");
      }
      return;
    }

    if (item) {
      const parentDropdown = item.closest(".custom-dropdown");
      if (!parentDropdown) return;

      if (item.classList.contains("has-submenu")) {
        const isExpanded = item.classList.toggle("submenu-open");
        item.setAttribute("aria-expanded", String(isExpanded));
        parentDropdown.querySelectorAll(".has-submenu").forEach((category) => {
          if (category !== item) {
            category.classList.remove("submenu-open");
            category.setAttribute("aria-expanded", "false");
          }
        });
        return;
      }

      const header = parentDropdown.querySelector(".dropdown-header");
      const menu = parentDropdown.querySelector(".dropdown-menu");

      e.stopPropagation();
      header.textContent = item.textContent;
      header.setAttribute("aria-expanded", "false");
      parentDropdown.dataset.value = item.dataset.value;
      menu.classList.remove("show");
      parentDropdown
        .querySelectorAll(".has-submenu")
        .forEach((category) => {
          category.classList.remove("submenu-open");
          category.setAttribute("aria-expanded", "false");
        });

      if (parentDropdown.id === "exam-topic-selector") {
        const customInput = document.getElementById("exam-custom-topic");
        if (customInput) {
          customInput.style.display =
            item.dataset.value === "custom" ? "block" : "none";
          if (item.dataset.value === "custom") customInput.focus();
        }
      }
      if (parentDropdown.id === "ai-topic-selector") {
        const customWrap = document.getElementById("ai-custom-topic-wrap");
        const customInput = document.getElementById("ai-custom-topic");
        if (customWrap) customWrap.hidden = item.dataset.value !== "custom";
        if (item.dataset.value === "custom") customInput?.focus();
      }
      return;
    }

    if (!dropdown && !e.target.closest(".sidebar")) {
      document
        .querySelectorAll(".dropdown-menu")
        .forEach((m) => m.classList.remove("show"));
      document
        .querySelectorAll(".dropdown-header")
        .forEach((dropdownHeader) =>
          dropdownHeader.setAttribute("aria-expanded", "false"),
        );
      document.querySelectorAll(".has-submenu.submenu-open").forEach((item) => {
        item.classList.remove("submenu-open");
        item.setAttribute("aria-expanded", "false");
      });
    }
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if (event.key === "Escape") {
      document.querySelectorAll(".dropdown-menu.show").forEach((menu) => {
        menu.classList.remove("show");
        menu
          .closest(".custom-dropdown")
          ?.querySelector(".dropdown-header")
          ?.setAttribute("aria-expanded", "false");
      });
      document.querySelectorAll(".has-submenu.submenu-open").forEach((item) => {
        item.classList.remove("submenu-open");
        item.setAttribute("aria-expanded", "false");
      });
      return;
    }

    if (
      (event.key === "Enter" || event.key === " ") &&
      target instanceof HTMLElement &&
      (target.matches(".dropdown-header") ||
        target.matches(".dropdown-item"))
    ) {
      event.preventDefault();
      target.click();
    }
  });
}

async function startSecureExam() {
  if (secureExamStartInProgress) return;
  const topicSelector = document.getElementById("exam-topic-selector");
  let topic = topicSelector?.dataset.value || "";

  if (topic === "custom") {
    topic = document.getElementById("exam-custom-topic").value.trim();
  }

  const count = parseInt(document.getElementById("exam-count").value);
  const timeLimitMinutes = parseInt(document.getElementById("exam-time-limit").value);
  const diffSelector = document.getElementById("exam-diff-selector");
  const difficulty = diffSelector?.dataset.value || "balanced";

  if (!topic) return uiApi.showPopup("Please enter a study topic.");
  if (!Number.isInteger(count) || count < 1 || count > 50)
    return uiApi.showPopup("Choose a whole number from 1 to 50 questions.");
  if (!Number.isInteger(timeLimitMinutes) || timeLimitMinutes < 0 || timeLimitMinutes > 300)
    return uiApi.showPopup("Choose a time limit from 0 to 300 minutes. Enter 0 for no limit.");

  const user = authApi.getCurrentUser();
  if (!user)
    return promptForAccount("You must be signed in to take a locked exam.");

  secureExamStartInProgress = true;
  const startButton = document.getElementById("exam-start-btn");
  const startLabel = startButton?.textContent || "Begin Locked Exam";
  if (startButton) {
    startButton.disabled = true;
    startButton.textContent = "Preparing exam…";
  }
  try {
    let contextContent = "";
    try {
      const res = await fetch("../AI-Context/context.json");
      const contextData = await res.json();
      if (contextData[topic] && contextData[topic].context) {
        const ctxRes = await fetch(contextData[topic].context);
        contextContent = await ctxRes.text();
      }
    } catch (e) {
      console.error("Context fetch error:", e);
    }

    secureExamManager = new SecureExamManager({ strictLockdown: true });

    const agreed = await secureExamManager.startPreExam(() => {});
    if (!agreed) return;

    // Generate only after the learner agrees to the exam requirements.
    const initPromise = secureExamManager.initializeExam(
      topic,
      difficulty,
      count,
      contextContent,
      timeLimitMinutes,
    );

    // After agreement, check if questions are ready. If not, show loading overlay.
    let loadingOverlay = null;
    try {
      // We use a wrapper to show overlay only if we actually have to wait
      await Promise.race([
        initPromise,
        new Promise((resolve) =>
          setTimeout(() => {
            if (secureExamManager.examState.questions.length < count) {
              loadingOverlay = uiApi.createOverlay("exam-loading-overlay");
              loadingOverlay.innerHTML = `
              <div class="panel-base" style="text-align: center;">
                <h2 style="margin-bottom: 12px;">Preparing your exam</h2>
                <p data-exam-topic style="color: var(--text-secondary); margin-bottom: 8px;"></p>
                <p data-exam-generation-status role="status" aria-live="polite" style="color: var(--text-secondary); margin-bottom: 20px;">Checking saved questions and preparing a question set…</p>
                <div style="display: flex; justify-content: center; gap: 8px;">
                  <div class="dot" style="width: 8px; height: 8px; background: var(--accent-primary); border-radius: 50%; animation: bounce 0.6s infinite alternate;"></div>
                  <div class="dot" style="width: 8px; height: 8px; background: var(--accent-primary); border-radius: 50%; animation: bounce 0.6s infinite alternate 0.2s;"></div>
                  <div class="dot" style="width: 8px; height: 8px; background: var(--accent-primary); border-radius: 50%; animation: bounce 0.6s infinite alternate 0.4s;"></div>
                </div>
                <style>
                  @keyframes bounce { from { transform: translateY(0); } to { transform: translateY(-10px); } }
                </style>
              </div>
            `;
              const topicLabel = loadingOverlay.querySelector("[data-exam-topic]");
              if (topicLabel) topicLabel.textContent = topic;
              const generationStatus = loadingOverlay.querySelector("[data-exam-generation-status]");
              if (generationStatus) {
                generationStatus.textContent = `${secureExamManager.examState.questions.length} of ${count} questions ready.`;
              }
              resolve();
            } else {
              resolve();
            }
          }, 100),
        ),
      ]);

      await initPromise;
    } finally {
      if (loadingOverlay) loadingOverlay.remove();
    }

    secureExamManager.enableRestrictions();

    document.getElementById("exam-setup").style.display = "none";
    document.getElementById("exam-interface").style.display = "block";
    document.getElementById("exam-active-topic").textContent = topic;

    renderSecureQuestion();
  } catch (e) {
    console.error("Secure Exam Error:", e);
    uiApi.showPopup(e.message || "The exam could not be prepared. Please try again.");
  } finally {
    secureExamStartInProgress = false;
    if (startButton) {
      startButton.disabled = false;
      startButton.textContent = startLabel;
    }
  }
}

function renderSecureQuestion() {
  if (!secureExamManager) return;
  const state = secureExamManager.examState;
  const q = state.questions[state.currentIndex];

  document.getElementById("exam-progress-text").textContent =
    `Question ${state.currentIndex + 1} of ${state.questions.length}`;
  document.getElementById("exam-question-text").textContent = q.question;

  const optionsContainer = document.getElementById("exam-options-container");
  optionsContainer.innerHTML = "";

  q.options.forEach((opt) => {
    const btn = document.createElement("button");
    btn.className = "exam-option-btn";
    if (state.userAnswers[state.currentIndex] === opt)
      btn.classList.add("selected");
    btn.textContent = opt;
    btn.onclick = () => {
      state.userAnswers[state.currentIndex] = opt;
      renderSecureQuestion();
    };
    optionsContainer.appendChild(btn);
  });

  document.getElementById("exam-prev-btn").disabled = state.currentIndex === 0;
  document.getElementById("exam-next-btn").disabled =
    state.currentIndex === state.questions.length - 1;
}

function showSecureReport() {
  if (!secureExamManager) return;

  document.getElementById("exam-interface").style.display = "none";
  document.getElementById("exam-report").style.display = "block";

  const state = secureExamManager.examState;
  let score = 0;
  state.questions.forEach((q, idx) => {
    if (state.userAnswers[idx] === q.correctAnswer) score++;
  });

  document.getElementById("exam-final-score").textContent =
    `${score} / ${state.questions.length}`;

  const report = secureExamManager.getIntegrityReport();
  const answered = Object.keys(state.userAnswers).length;
  const unanswered = Math.max(0, state.questions.length - answered);
  const incorrect = Math.max(0, answered - score);
  const accuracy = answered ? Math.round((score / answered) * 100) : 0;
  const durationSeconds = Math.max(0, Math.round(state.durationMs / 1000));
  const timeUsed = `${Math.floor(durationSeconds / 60)}m ${String(durationSeconds % 60).padStart(2, "0")}s`;
  const analyticsSummary = document.getElementById("exam-analytics-summary");
  analyticsSummary.replaceChildren();
  [
    ["Accuracy", `${accuracy}%`],
    ["Correct", String(score)],
    ["Incorrect", String(incorrect)],
    ["Unanswered", String(unanswered)],
    ["Time used", timeUsed],
    ["Average per question", `${Math.round(durationSeconds / Math.max(1, state.questions.length))}s`],
  ].forEach(([label, value]) => {
    const item = document.createElement("div");
    item.className = "exam-analytics-stat";
    const valueEl = document.createElement("strong");
    valueEl.textContent = value;
    const labelEl = document.createElement("span");
    labelEl.textContent = label;
    item.append(valueEl, labelEl);
    analyticsSummary.appendChild(item);
  });

  const topicStats = new Map();
  state.questions.forEach((question, index) => {
    const topic = String(question.topic || "General").trim() || "General";
    const stats = topicStats.get(topic) || { correct: 0, total: 0 };
    stats.total++;
    if (state.userAnswers[index] === question.correctAnswer) stats.correct++;
    topicStats.set(topic, stats);
  });
  const topicBreakdown = document.getElementById("exam-topic-breakdown");
  topicBreakdown.replaceChildren();
  for (const [topic, stats] of topicStats) {
    const row = document.createElement("div");
    row.className = "exam-topic-row";
    const label = document.createElement("span");
    label.textContent = topic;
    const result = document.createElement("strong");
    result.textContent = `${stats.correct}/${stats.total} · ${Math.round((stats.correct / stats.total) * 100)}%`;
    row.append(label, result);
    topicBreakdown.appendChild(row);
  }

  const summaryContainer = document.getElementById("exam-integrity-summary");
  summaryContainer.innerHTML = Object.entries(report.details)
    .map(
      ([key, value]) => `
    <div class="integrity-report-row">
      <span>${key}</span>
      <strong>${value}</strong>
    </div>
  `,
    )
    .join("");

  document.getElementById("exam-integrity-score").textContent =
    `${report.score}%`;
}

async function populateHierarchicalDropdowns() {
  try {
    const res = await fetch("./tests.json");
    if (!res.ok) throw new Error(`Course dropdown request failed (${res.status}).`);
    const data = await res.json();
    const downloadedNames = new Set(getDownloadedCourseNames());
    const availableTests = [
      ...(data.tests || []).map((test) => ({
        ...test,
        tag: courseCategory(test.tag),
      })),
      ...AI_COURSES,
    ];
    const tests = availableTests.filter((test) => downloadedNames.has(test.testName));

    const tags = {};
    tests.forEach((t) => {
      const tag = t.tag || "Other";
      if (!tags[tag]) tags[tag] = [];
      tags[tag].push(t);
    });

    const dropdowns = [
      { selector: "#testDropdown", includeCustom: false, includeGenerated: true },
      { selector: "#analysisTestDropdown", includeCustom: false, includeGenerated: false },
      { selector: "#ai-topic-selector", includeCustom: true, includeGenerated: true },
      { selector: "#doomscroll-topic-selector", includeCustom: false, includeGenerated: true },
      { selector: "#exam-topic-selector", includeCustom: true, includeGenerated: true },
    ];

    dropdowns.forEach((config) => {
      const menu = document.querySelector(`${config.selector} .dropdown-menu`);
      if (!menu) return;

      const menuTests = config.selector === "#testDropdown"
        ? (data.tests || [])
          .filter((test) => downloadedNames.has(test.testName) && (test.path || test.aiGenerated))
          .map((test) => ({ ...test, tag: courseCategory(test.tag) }))
        : tests;

      let html = "";
      if (!menuTests.length) {
        html = '<div class="dropdown-item" aria-disabled="true">Download a topic to add it here</div>';
      }
      const dropdownTags = config.includeGenerated
        ? menuTests.reduce((available, test) => {
          const tag = test.tag || "Other";
          if (!available[tag]) available[tag] = [];
          available[tag].push(test);
          return available;
        }, {})
        : menuTests.reduce((available, test) => {
          if (!test.path) return available;
          const tag = test.tag || "Other";
          if (!available[tag]) available[tag] = [];
          available[tag].push(test);
          return available;
        }, {});
      if (Object.keys(dropdownTags).length === 0) {
        html = '<div class="dropdown-item" aria-disabled="true">Download a topic to add it here</div>';
      }
      Object.entries(dropdownTags).forEach(([tag, testsList]) => {
        html += `
          <div class="dropdown-item has-submenu">
            <span class="dropdown-category-label">${tag}</span>
            <div class="dropdown-submenu">
              ${testsList
                .map(
                  (t) => `
                <div class="dropdown-item" data-value="${t.testName}">${t.displayName || t.testName}</div>
              `,
                )
                .join("")}
            </div>
          </div>
        `;
      });

      if (config.includeCustom) {
        html += `
          <div class="dropdown-item" data-value="custom" tabindex="0" role="option">Custom Topic...</div>
        `;
      }

      menu.innerHTML = html;
      menu.querySelectorAll(".dropdown-item").forEach((item) => {
        item.tabIndex = 0;
        item.setAttribute("role", "button");
        if (item.classList.contains("has-submenu")) {
          item.setAttribute("aria-expanded", "false");
        }
      });
    });
  } catch (e) {
    console.error("Failed to populate course dropdowns:", e);
    uiApi.showToast("Topic lists could not be loaded. Refresh to try again.", "error");
  }
}

async function startPracticeTest() {
  const dropdown = document.getElementById("testDropdown");
  const topic = dropdown?.dataset.value;

  if (!topic) return uiApi.showPopup("Please select a test.");

  try {
    await testEngine.loadTests();
    const testIdx = testEngine.tests.findIndex((t) => t.testName === topic);
    if (testIdx === -1) return uiApi.showPopup("Test not found in tests.json.");

    const selectedTest = testEngine.tests[testIdx];
    const test = selectedTest.aiGenerated
      ? await testEngine.startGeneratedTest(selectedTest, authApi.getCurrentUser()?.uid || null)
      : await testEngine.startTest(testIdx);
    if (!test) return uiApi.showPopup("Failed to start test.");
    currentPracticeStartedAt = Date.now();
    currentPracticeRunId = crypto.randomUUID();
    const user = authApi.getCurrentUser();
    dbApi.recordResearchEvent(user?.uid, "practice_started", {
      runId: currentPracticeRunId,
      testId: test.testName,
    }).catch((error) => console.error("Could not record opt-in practice event:", error));

    switchView("study-session-view");
    const titleEl = document.getElementById("session-title");
    if (titleEl) titleEl.textContent = `Practice: ${test.displayName || test.testName}`;
    renderPracticeQuestion();
  } catch (e) {
    console.error("Practice Test Error:", e);
    uiApi.showPopup(e.message || "Error starting practice test.");
  }
}

function renderPracticeQuestion() {
  const { questions, currentIndex, progress } = testEngine;
  const container = document.getElementById("session-container");
  if (!container) return;

  const progressPercent = progress.total
    ? Math.round((progress.done / progress.total) * 100)
    : 0;
  const progressText = document.getElementById("session-progress-text");
  const progressBar = document.getElementById("session-progress-bar");
  
  if (progressText) progressText.textContent = `${progressPercent}%`;
  if (progressBar) progressBar.style.width = `${progressPercent}%`;

  if (testEngine.isGeneratedTest && currentIndex >= progress.total) {
    completePracticeTest();
    return;
  }
  if (testEngine.isGeneratedTest && currentIndex >= questions.length) {
    container.replaceChildren();
    const message = document.createElement("p");
    message.className = "question-generation-status";
    message.setAttribute("role", "status");
    message.textContent = testEngine.isFetchingAiQuestions
      ? `Preparing question ${currentIndex + 1} of ${progress.total}…`
      : testEngine.generationError || "Loading the next set of fresh questions…";
    container.appendChild(message);
    if (!testEngine.isFetchingAiQuestions) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn-primary";
      retry.textContent = testEngine.generationError ? "Retry question generation" : "Continue loading";
      retry.addEventListener("click", () => {
        testEngine.generationError = null;
        void testEngine.fetchAiQuestions()
          .then(() => renderPracticeQuestion())
          .catch(() => renderPracticeQuestion());
        renderPracticeQuestion();
      });
      container.appendChild(retry);
    }
    return;
  }
  if (currentIndex >= questions.length) {
    completePracticeTest();
    return;
  }

  if (testEngine.isGeneratedTest && questions.length - currentIndex <= 3 &&
      questions.length < progress.total && !testEngine.isFetchingAiQuestions &&
      !testEngine.generationError) {
    void testEngine.fetchAiQuestions().then(() => {
      if (testEngine.currentIndex >= testEngine.questions.length) renderPracticeQuestion();
    }).catch(() => {
      if (testEngine.currentIndex >= testEngine.questions.length) renderPracticeQuestion();
    });
  }

  const q = questions[currentIndex];
  if (!q || typeof q.question !== "string" || !Array.isArray(q.options) ||
      typeof q.correctAnswer !== "string" || !q.options.includes(q.correctAnswer)) {
    uiApi.showToast("An incomplete question was skipped.", "error");
    questions.splice(currentIndex, 1);
    testEngine.progress.total = questions.length;
    renderPracticeQuestion();
    return;
  }
  const card = document.createElement("article");
  card.className = "study-session-card";
  const question = document.createElement("div");
  question.className = "question";
  question.textContent = q.question;
  const options = document.createElement("div");
  options.className = "options";
  q.options.forEach((option) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn-secondary";
    button.textContent = option;
    button.addEventListener("click", () => window.handlePracticeAnswer(option));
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
  next.addEventListener("click", () => window.nextPracticeQuestion());
  feedback.append(status, help, next);
  card.append(question, options, feedback);
  container.replaceChildren(card);
}

window.handlePracticeAnswer = (selected) => {
  const q = testEngine.questions[testEngine.currentIndex];
  if (!q) return;
  const isCorrect = selected === q.correctAnswer;
  const topic = q.topic;

  if (isCorrect) {
    testEngine.handleCorrect(topic);
  } else {
    testEngine.handleWrong(topic);
  }

  testEngine.recordAnswer(testEngine.currentIndex, selected);
  const user = authApi.getCurrentUser();
  dbApi.recordResearchEvent(user?.uid, "practice_answer", {
    runId: currentPracticeRunId,
    testId: testEngine.currentTest?.testName,
    correct: isCorrect,
    round: testEngine.currentIndex + 1,
  }).catch((error) => console.error("Could not record opt-in practice event:", error));

  const feedback = document.getElementById("session-feedback");
  const status = document.getElementById("feedback-status");
  const text = document.getElementById("feedback-text");

  if (feedback) feedback.hidden = false;
  if (status) {
    status.textContent = isCorrect ? "Correct." : "Not quite. Review the answer, then continue.";
    status.style.color = isCorrect
      ? "var(--color-correct)"
      : "var(--color-wrong)";
  }
  if (text) text.textContent = q.Help || `Correct answer: ${q.correctAnswer}`;

  document.querySelectorAll(".options button").forEach((btn) => {
    btn.disabled = true;
    if (btn.textContent.trim() === q.correctAnswer) btn.classList.add("correct");
    else if (btn.textContent.trim() === selected && !isCorrect)
      btn.classList.add("incorrect");
  });
};

window.nextPracticeQuestion = () => {
  testEngine.currentIndex++;
  testEngine.progress.done++;
  renderPracticeQuestion();
};

async function completePracticeTest() {
  const result = testEngine.finalizeTest();
  const user = authApi.getCurrentUser();
  const durationMs = currentPracticeStartedAt ? Date.now() - currentPracticeStartedAt : 0;
  dbApi.recordResearchEvent(user?.uid, "practice_completed", {
    runId: currentPracticeRunId,
    testId: testEngine.currentTest?.testName,
    score: result.totalPoints,
    questionCount: testEngine.questions.length,
    durationMs,
  }).catch((error) => console.error("Could not record opt-in practice event:", error));

  if (user) {
    try {
      const profile = await dbApi.getUserProfile(user.uid);
      const username = profile?.username || user.displayName || "Anonymous";

      await dbApi.submitScore(
        testEngine.currentTest.testName,
        user.uid,
        username,
        result.totalPoints,
        result,
        profile?.avatarUrl || user.photoURL || "",
      );
      uiApi.showPopup(
        `Test Complete! Score: ${result.totalPoints}. Submitted to leaderboard!`,
      );
    } catch (e) {
      console.error("Failed to submit score:", e);
      uiApi.showPopup(
        `Test Complete! Score: ${result.totalPoints}. (Failed to submit to leaderboard)`,
      );
    }
  } else {
    uiApi.showPopup(
      `Test Complete! Score: ${result.totalPoints}. Login to save to leaderboard!`,
    );
  }

  switchView("dashboard-view");
}

async function updateAnalytics(testId) {
  const user = authApi.getCurrentUser();
  if (!user) {
    document.getElementById("analysisGate").style.display = "block";
    document.getElementById("analysisContent").style.display = "none";
    return;
  }

  document.getElementById("analysisGate").style.display = "none";
  document.getElementById("analysisContent").style.display = "block";

  try {
    const scores = await dbApi.fetchUserScores(user.uid);
    const testScores = scores.filter((s) => s.testId === testId);

    if (testScores.length === 0) {
      uiApi.showPopup("No data available for this test.");
      return;
    }

    let totalPointsSum = 0;
    let totalCorrect = 0;
    let totalQuestions = 0;
    let totalTimeSum = 0;

    testScores.forEach((s) => {
      totalPointsSum += s.points || 0;

      const topics = s.topicScores || {};
      Object.values(topics).forEach((t) => {
        totalCorrect += t.correct || 0;
        totalQuestions += t.total || 0;
      });

      totalTimeSum += s.analytics?.totalTime || 0;
    });

    const avgScore = Math.round(totalPointsSum / testScores.length);
    const bestScore = Math.max(...testScores.map((s) => s.points || 0));
    const accuracy =
      totalQuestions > 0
        ? Math.round((totalCorrect / totalQuestions) * 100)
        : 0;
    const avgResponseTime =
      totalQuestions > 0 ? Math.round(totalTimeSum / totalQuestions / 1000) : 0;
    const mastered = totalCorrect;

    document.getElementById("stat-accuracy").textContent = `${accuracy}%`;
    document.getElementById("stat-user-avg").textContent = avgScore;
    document.getElementById("stat-user-best").textContent = bestScore;
    document.getElementById("stat-time").textContent = `${avgResponseTime}s`;
    document.getElementById("stat-mastered").textContent = mastered;

    const globalAvg = await dbApi.fetchTestAverages(testId);
    document.getElementById("stat-global-avg").textContent =
      globalAvg?.averagePoints || 0;
  } catch (e) {
    console.error("Failed to update analytics:", e);
  }
}
