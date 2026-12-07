import { 
  collection, 
  addDoc, 
  query, 
  orderBy, 
  limit, 
  getDocs, 
  where, 
  serverTimestamp, 
  doc, 
  setDoc, 
  getDoc, 
  runTransaction,
  deleteDoc,
  updateDoc,
  writeBatch
} from "https://www.gstatic.com/firebasejs/12.3.0/firebase-firestore.js";
import { 
  getStorage, 
  ref, 
  uploadBytes, 
  getDownloadURL 
} from "https://www.gstatic.com/firebasejs/12.3.0/firebase-storage.js";
import { db } from "../firebase-config.js";
import { app } from "../firebase-config.js";

const storage = getStorage(app);
const researchConsentCache = new Map();

export const dbApi = {
  async submitScore(testId, uid, username, points, topicScores = {}, avatarUrl = "") {
    if (!testId || !uid) throw new Error("missing testId or uid");
    const finalScore = Math.floor(Number(points) || 0);
    
    // 1. Save to Global Leaderboard
    const lbCol = collection(db, "leaderboards", testId, "scores");
    
    // Prevent duplicates: use a deterministic ID (uid + testId)
    const lbDocId = `${uid}_${testId}`;
    const lbRef = doc(lbCol, lbDocId);
    
    await setDoc(lbRef, {
      uid,
      username: username || "Anonymous",
      avatarUrl: avatarUrl || "",
      score: finalScore,
      timestamp: serverTimestamp(),
    }, { merge: true });

    // 2. Save to User's private history
    const userScoreCol = collection(db, "users", uid, "scores");
    const analytics = topicScores?.scores ? topicScores : null;
    const normalizedTopicScores = topicScores?.scores?.topics || topicScores?.topics || topicScores || {};

    await addDoc(userScoreCol, {
      testId,
      points: finalScore,
      timestamp: serverTimestamp(),
      topicScores: normalizedTopicScores,
      analytics,
    });

    return lbRef;
  },

  async fetchTopScores(testId, limitNum = 15) {
    if (!testId) throw new Error("missing testId");
    const col = collection(db, "leaderboards", testId, "scores");
    const q = query(col, orderBy("score", "desc"), limit(limitNum));
    const snap = await getDocs(q);
    const out = [];
    snap.forEach((d) => out.push({ id: d.id, ...d.data() }));
    return out;
  },

  async getPublicProfiles(uids = []) {
    const uniqueUids = [...new Set(uids)].filter(Boolean);
    try {
      const snapshots = await Promise.all(uniqueUids.map((uid) => getDoc(doc(db, "public_profiles", uid))));
      return new Map(snapshots.map((snapshot, index) => [
        uniqueUids[index],
        snapshot.exists() ? snapshot.data() : null,
      ]));
    } catch (error) {
      console.warn("Public leaderboard profiles are unavailable; using score names and initials:", error);
      return new Map(uniqueUids.map((uid) => [uid, null]));
    }
  },

  async syncPublicProfile(uid, { username, avatarUrl } = {}) {
    if (!uid) throw new Error("missing uid");
    await setDoc(doc(db, "public_profiles", uid), {
      uid,
      username: String(username || "Learner").slice(0, 80),
      avatarUrl: typeof avatarUrl === "string" ? avatarUrl.slice(0, 2048) : "",
      updatedAt: serverTimestamp(),
    });
  },

  async fetchLeaderboard(leaderboardId, { scope = "everyone", friendUids = [], limitNum = 100 } = {}) {
    if (!leaderboardId) throw new Error("missing leaderboardId");
    const scores = collection(db, "leaderboards", leaderboardId, "scores");

    if (scope === "friends") {
      const uniqueUids = [...new Set(friendUids)].filter(Boolean);
      const snapshots = await Promise.all(
        uniqueUids.map((uid) =>
          getDoc(doc(scores, `${uid}_${leaderboardId}`)),
        ),
      );
      return snapshots
        .filter((snapshot) => snapshot.exists())
        .map((snapshot) => ({ id: snapshot.id, ...snapshot.data() }))
        .sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0))
        .slice(0, limitNum);
    }

    const snap = await getDocs(
      query(scores, orderBy("score", "desc"), limit(limitNum)),
    );
    return snap.docs.map((scoreDoc) => ({ id: scoreDoc.id, ...scoreDoc.data() }));
  },

  async submitGameScore(gameId, difficulty, uid, username, score, runMetrics, avatarUrl = "") {
    if (!gameId || !difficulty || !uid) throw new Error("missing game score data");
    const leaderboardId = `game__${gameId}__${difficulty}`;
    const scoreRef = doc(
      db,
      "leaderboards",
      leaderboardId,
      "scores",
      `${uid}_${leaderboardId}`,
    );
    const finalScore = Math.max(0, Math.floor(Number(score) || 0));

    await runTransaction(db, async (transaction) => {
      const existing = await transaction.get(scoreRef);
      const bestScore = Number(existing.data()?.score) || 0;
      if (finalScore < bestScore) return;

      transaction.set(
        scoreRef,
        {
          uid,
          username: username || "Learner",
          avatarUrl: avatarUrl || "",
          score: finalScore,
          gameId,
          difficulty,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    });

    const attempts = collection(db, "users", uid, "game_attempts");
    await addDoc(attempts, {
      gameId,
      difficulty,
      score: finalScore,
      ...runMetrics,
      completedAt: serverTimestamp(),
    });
    return leaderboardId;
  },

  async getCourseCasinoWallet(uid, courseId, courseName, username = "Learner", avatarUrl = "") {
    if (!uid || !courseId || !courseName) throw new Error("missing casino wallet details");
    const walletRef = doc(db, "users", uid, "course_casino_wallets", courseId);
    const scoreRef = doc(db, "course_casino_leaderboards", courseId, "players", uid);
    return runTransaction(db, async (transaction) => {
      const walletSnapshot = await transaction.get(walletRef);
      const wallet = walletSnapshot.exists()
        ? walletSnapshot.data()
        : { balance: 2000, brokeCount: 0 };
      let balance = Math.max(0, Number(wallet.balance) || 0);
      let brokeCount = Math.max(0, Number(wallet.brokeCount) || 0);
      if (walletSnapshot.exists() && balance === 0) {
        balance = 2000;
        brokeCount++;
      }
      if (!walletSnapshot.exists() || Number(wallet.balance) !== balance || Number(wallet.brokeCount) !== brokeCount) {
        transaction.set(walletRef, {
          courseId,
          courseName,
          balance,
          brokeCount,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      transaction.set(scoreRef, {
        uid,
        username: username || "Learner",
        avatarUrl: avatarUrl || "",
        courseId,
        courseName,
        balance,
        brokeCount,
        updatedAt: serverTimestamp(),
      }, { merge: true });
      return { courseId, courseName, username: username || "Learner", avatarUrl, balance, brokeCount };
    });
  },

  async changeCourseCasinoBalance(uid, courseId, courseName, username, delta, avatarUrl = "") {
    if (!uid || !courseId || !courseName || !Number.isFinite(delta) || delta === 0) {
      throw new Error("invalid casino wallet update");
    }
    const walletRef = doc(db, "users", uid, "course_casino_wallets", courseId);
    const scoreRef = doc(db, "course_casino_leaderboards", courseId, "players", uid);
    return runTransaction(db, async (transaction) => {
      const walletSnapshot = await transaction.get(walletRef);
      const wallet = walletSnapshot.exists()
        ? walletSnapshot.data()
        : { balance: 2000, brokeCount: 0 };
      const currentBalance = Math.max(0, Number(wallet.balance) || 0);
      let balance = currentBalance + delta;
      let brokeCount = Math.max(0, Number(wallet.brokeCount) || 0);
      let replenished = false;
      if (balance < 0) throw new Error("Your course wallet changed. Refresh and try a smaller play.");
      if (balance === 0 && delta < 0) {
        balance = 2000;
        brokeCount++;
        replenished = true;
      }
      const walletData = {
        courseId,
        courseName,
        balance,
        brokeCount,
        createdAt: wallet.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      transaction.set(walletRef, walletData);
      transaction.set(scoreRef, {
        uid,
        username: username || "Learner",
        avatarUrl: avatarUrl || "",
        courseId,
        courseName,
        balance,
        brokeCount,
        updatedAt: serverTimestamp(),
      }, { merge: true });
      return { courseId, courseName, balance, brokeCount, replenished };
    });
  },

  async getCourseCasinoLeaderboard(courseId, count = 50) {
    if (!courseId) return [];
    const scores = collection(db, "course_casino_leaderboards", courseId, "players");
    const snapshot = await getDocs(query(scores, orderBy("balance", "desc"), limit(count)));
    return snapshot.docs
      .map((score) => ({ id: score.id, ...score.data() }))
      .sort((left, right) =>
        (Number(right.balance) || 0) - (Number(left.balance) || 0) ||
        (Number(left.brokeCount) || 0) - (Number(right.brokeCount) || 0),
      );
  },

  async ensureFriendCode(uid, username) {
    if (!uid) throw new Error("missing uid");
    const privateRef = doc(db, "users", uid, "private", "friend_code");

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
      const codeRef = doc(db, "friend_codes", code);
      try {
        const result = await runTransaction(db, async (transaction) => {
          const current = await transaction.get(privateRef);
          if (current.exists()) return current.data().code;

          // Do not read the public code collection to probe for collisions.
          // The create-only Firestore rule rejects an occupied code safely.
          transaction.set(codeRef, {
            uid,
            username: username || "Learner",
            createdAt: serverTimestamp(),
          });
          transaction.set(privateRef, { code, createdAt: serverTimestamp() });
          return code;
        });
        if (result) return result;
      } catch (error) {
        // A random code collision is extraordinarily unlikely; retry rather
        // than exposing a read permission just to check whether it exists.
        if (error?.code !== "permission-denied") throw error;
      }
    }
    throw new Error("Could not create a unique friend code. Please try again.");
  },

  async sendFriendRequest(senderUid, friendCode) {
    if (!senderUid || !friendCode) throw new Error("missing sender or friend code");
    const code = String(friendCode).trim().toUpperCase();
    const codeSnapshot = await getDoc(doc(db, "friend_codes", code));
    if (!codeSnapshot.exists()) throw new Error("Friend code not found.");
    const recipientUid = codeSnapshot.data().uid;
    if (!recipientUid || recipientUid === senderUid) {
      throw new Error("You cannot add yourself as a friend.");
    }

    const existingFriendships = await getDocs(
      query(
        collection(db, "friendships"),
        where("members", "array-contains", senderUid),
      ),
    );
    if (existingFriendships.docs.some((friendship) =>
      friendship.data().members?.includes(recipientUid),
    )) {
      throw new Error("You are already friends.");
    }

    const [sentRequests, receivedRequests] = await Promise.all([
      getDocs(query(
        collection(db, "friend_requests"),
        where("senderUid", "==", senderUid),
        where("recipientUid", "==", recipientUid),
      )),
      getDocs(query(
        collection(db, "friend_requests"),
        where("senderUid", "==", recipientUid),
        where("recipientUid", "==", senderUid),
      )),
    ]);
    const pendingExists = [...sentRequests.docs, ...receivedRequests.docs].some((request) => {
      const data = request.data();
      return data.status === "pending" &&
        ((data.senderUid === senderUid && data.recipientUid === recipientUid) ||
          (data.senderUid === recipientUid && data.recipientUid === senderUid));
    });
    if (pendingExists) throw new Error("A friend request between you is already pending.");

    await addDoc(collection(db, "friend_requests"), {
      senderUid,
      recipientUid,
      recipientCode: code,
      status: "pending",
      createdAt: serverTimestamp(),
    });
  },

  async getFriendRequests(uid) {
    if (!uid) throw new Error("missing uid");
    const requests = collection(db, "friend_requests");
    const [received, sent] = await Promise.all([
      getDocs(query(requests, where("recipientUid", "==", uid))),
      getDocs(query(requests, where("senderUid", "==", uid))),
    ]);
    return {
      received: received.docs
        .filter((request) => request.data().status === "pending")
        .map((request) => ({ id: request.id, ...request.data() })),
      sent: sent.docs
        .filter((request) => request.data().status === "pending")
        .map((request) => ({ id: request.id, ...request.data() })),
    };
  },

  async getFriends(uid) {
    if (!uid) throw new Error("missing uid");
    const snapshot = await getDocs(
      query(collection(db, "friendships"), where("members", "array-contains", uid)),
    );
    return snapshot.docs.map((friendship) => ({
      id: friendship.id,
      uid: friendship.data().members.find((member) => member !== uid),
    }));
  },

  async respondToFriendRequest(uid, requestId, senderUid, accept) {
    if (!uid || !requestId || !senderUid) throw new Error("missing friend request data");
    const members = [uid, senderUid].sort();
    const requestRef = doc(db, "friend_requests", requestId);
    const friendshipRef = doc(db, "friendships", members.join("__"));
    const batch = writeBatch(db);
    batch.update(requestRef, {
      status: accept ? "accepted" : "declined",
      respondedAt: serverTimestamp(),
    });
    if (accept) {
      batch.set(friendshipRef, {
        members,
        requestId,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
  },

  async removeFriend(uid, friendshipId) {
    if (!uid || !friendshipId) throw new Error("missing friendship data");
    await deleteDoc(doc(db, "friendships", friendshipId));
  },

  async getResearchConsent(uid) {
    if (!uid) throw new Error("missing uid");
    const snapshot = await getDoc(doc(db, "users", uid, "research", "consent"));
    const consent = snapshot.exists() ? snapshot.data() : null;
    researchConsentCache.set(uid, consent?.accepted === true);
    return consent;
  },

  async setResearchConsent(uid, accepted) {
    if (!uid) throw new Error("missing uid");
    await setDoc(
      doc(db, "users", uid, "research", "consent"),
      {
        accepted,
        consentVersion: "research-consent-v1",
        updatedAt: serverTimestamp(),
      },
    );
    researchConsentCache.set(uid, accepted);
  },

  async recordResearchEvent(uid, eventType, data = {}) {
    if (!uid || !eventType) return false;
    if (researchConsentCache.get(uid) !== true) {
      if (researchConsentCache.has(uid)) return false;
      const consent = await this.getResearchConsent(uid);
      if (!consent?.accepted) return false;
    }

    const allowedEventTypes = new Set([
      "practice_started",
      "practice_answer",
      "practice_completed",
      "game_started",
      "game_answer",
      "game_completed",
    ]);
    if (!allowedEventTypes.has(eventType)) {
      throw new Error(`Unsupported research event: ${eventType}`);
    }

    const event = {
      eventType,
      recordedAt: serverTimestamp(),
    };
    for (const key of ["runId", "testId", "gameId", "difficulty"]) {
      if (typeof data[key] === "string") event[key] = data[key].slice(0, 100);
    }
    for (const key of ["correct", "score", "questionCount", "durationMs", "round"]) {
      if (typeof data[key] === "boolean" || Number.isFinite(data[key])) {
        event[key] = data[key];
      }
    }
    await addDoc(collection(db, "users", uid, "research_events"), event);
    return true;
  },

  async revokeResearchConsent(uid) {
    if (!uid) throw new Error("missing uid");
    await this.setResearchConsent(uid, false);
    const events = await getDocs(collection(db, "users", uid, "research_events"));
    const batchSize = 400;
    for (let start = 0; start < events.docs.length; start += batchSize) {
      const batch = writeBatch(db);
      events.docs.slice(start, start + batchSize).forEach((event) => batch.delete(event.ref));
      await batch.commit();
    }
  },

  async fetchUserScores(uid) {
    if (!uid) throw new Error("missing uid");
    const col = collection(db, "users", uid, "scores");
    const q = query(col, orderBy("timestamp", "desc"));
    const snap = await getDocs(q);
    const out = [];
    snap.forEach((d) => out.push({ id: d.id, ...d.data() }));
    return out;
  },

  async fetchTestAverages(testId) {
    if (!testId) throw new Error("missing testId");
    const scores = await this.fetchTopScores(testId, 100);
    if (!scores?.length) return null;
    const sum = scores.reduce((s, e) => s + (Number(e.score) || 0), 0);
    return { averagePoints: Math.round(sum / scores.length), topicAverages: null };
  },

  async sendIssue({ message, email, page }) {
    if (!message) throw new Error("missing message");
    const col = collection(db, "reports");
    return await addDoc(col, {
      message: String(message).slice(0, 2000),
      email: email ? String(email).slice(0, 256) : null,
      page: page || "unknown",
      userAgent: navigator.userAgent,
      createdAt: serverTimestamp(),
    });
  },

  async writeLog(action, context) {
    if (!action) throw new Error("missing action");
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    await setDoc(doc(db, "logs", id), {
      action,
      context: context || {},
      timestamp: serverTimestamp(),
    });
    return true;
  },

  async getUserProfile(uid) {
    if (!uid) throw new Error("missing uid");
    const snap = await getDoc(doc(db, "users", uid));
    return snap?.exists() ? snap.data() : null;
  },

  async updateUserProfile(uid, data) {
    if (!uid) throw new Error("missing uid");
    await setDoc(doc(db, "users", uid), data, { merge: true });
    const profile = await this.getUserProfile(uid);
    await this.syncPublicProfile(uid, profile || data);
    return true;
  },
 
  async deleteUserProfile(uid) {
    if (!uid) throw new Error("missing uid");
    await setDoc(doc(db, "users", uid), { deleted: true, deletedAt: serverTimestamp() }, { merge: true });
    // Full recursive deletion of sub-collections would require a backend function.
    // For now, we mark the profile as deleted.
    return true;
  },
 
  async saveChatSession(uid, sessionData) {
    if (!uid) throw new Error("missing uid");
    console.log(`dbApi: Saving new chat session for user ${uid}...`);
    const col = collection(db, "users", uid, "ai_chats");
    const docRef = await addDoc(col, {
      ...sessionData,
      timestamp: serverTimestamp(),
    });
    console.log(`dbApi: Saved new session with ID: ${docRef.id}`);
    return docRef.id;
  },

  async saveGeneratedQuestions(uid, topic, questions) {
    if (!uid || !topic) throw new Error("missing uid or topic");
    const col = collection(db, "users", uid, "generated_questions");
    for (let offset = 0; offset < questions.length; offset += 450) {
      const batch = writeBatch(db);
      questions.slice(offset, offset + 450).forEach((question) => {
        batch.set(doc(col), {
          topic,
          ...question,
          timestamp: serverTimestamp(),
        });
      });
      await batch.commit();
    }
    return true;
  },

  async fetchGeneratedQuestions(uid, topic, limitNum = 50) {
    if (!uid || !topic) throw new Error("missing uid or topic");
    const col = collection(db, "users", uid, "generated_questions");
    const q = query(col, where("topic", "==", topic), limit(limitNum));
    const snap = await getDocs(q);
    const out = [];
    snap.forEach((d) => out.push(d.data()));
    return out;
  },

  async updateChatSession(uid, sessionId, sessionData) {
    if (!uid || !sessionId) throw new Error("missing uid or sessionId");
    console.log(`dbApi: Updating chat session ${sessionId} for user ${uid}...`);
    const docRef = doc(db, "users", uid, "ai_chats", sessionId);
    await setDoc(docRef, {
      ...sessionData,
      timestamp: serverTimestamp(),
    }, { merge: true });
    console.log(`dbApi: Successfully updated session ${sessionId}`);
    return true;
  },

  async getStudySetProgress(uid, setId) {
    if (!uid || !setId) throw new Error("missing uid or setId");
    const snap = await getDoc(doc(db, "users", uid, "study_sets", setId));
    return snap?.exists() ? snap.data() : null;
  },

  async updateStudySetProgress(uid, setId, data) {
    if (!uid || !setId) throw new Error("missing uid or setId");
    const ref = doc(db, "users", uid, "study_sets", setId);
    await setDoc(ref, {
      ...data,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    return true;
  },

  async updateConceptProgress(uid, setId, conceptId, data) {
    if (!uid || !setId || !conceptId) throw new Error("missing uid, setId, or conceptId");
    const ref = doc(db, "users", uid, "study_sets", setId, "concepts", conceptId);
    await setDoc(ref, {
      ...data,
      updatedAt: serverTimestamp(),
    }, { merge: true });
    return true;
  },

  async getConceptProgress(uid, setId, conceptId) {
    if (!uid || !setId || !conceptId) throw new Error("missing uid, setId, or conceptId");
    const snap = await getDoc(doc(db, "users", uid, "study_sets", setId, "concepts", conceptId));
    return snap?.exists() ? snap.data() : null;
  },

  async fetchAllConceptProgress(uid, setId) {
    if (!uid || !setId) throw new Error("missing uid or setId");
    const col = collection(db, "users", uid, "study_sets", setId, "concepts");
    const snap = await getDocs(col);
    const out = {};
    snap.forEach(d => {
      out[d.id] = d.data();
    });
    return out;
  },

  async getStudySetMetrics(setId) {
    const snap = await getDoc(doc(db, "study_sets", setId));
    return snap?.exists()
      ? { thumbsUp: 0, thumbsDown: 0, ...snap.data() }
      : { likes: 0, saves: 0, learners: 0, rating: 0, ratingCount: 0, thumbsUp: 0, thumbsDown: 0 };
  },

  async voteOnStudySet(uid, setId, vote) {
    if (!uid || !setId || !["up", "down"].includes(vote)) {
      throw new Error("Invalid course vote data");
    }
    const setRef = doc(db, "study_sets", setId);
    const voteRef = doc(db, "study_sets", setId, "ratings", uid);
    await this.__runTransaction(async (transaction) => {
      const setSnapshot = await transaction.get(setRef);
      const voteSnapshot = await transaction.get(voteRef);
      const metrics = setSnapshot.exists() ? setSnapshot.data() : {};
      const previousVote = voteSnapshot.exists() ? voteSnapshot.data().vote : null;
      const nextVote = previousVote === vote ? null : vote;
      const counts = {
        thumbsUp: Number(metrics.thumbsUp) || 0,
        thumbsDown: Number(metrics.thumbsDown) || 0,
      };
      if (previousVote === "up") counts.thumbsUp = Math.max(0, counts.thumbsUp - 1);
      if (previousVote === "down") counts.thumbsDown = Math.max(0, counts.thumbsDown - 1);
      if (nextVote === "up") counts.thumbsUp++;
      if (nextVote === "down") counts.thumbsDown++;

      transaction.set(setRef, counts, { merge: true });
      transaction.set(voteRef, { vote: nextVote, timestamp: serverTimestamp() }, { merge: true });
    });
    return true;
  },

  async getStudySetVote(uid, setId) {
    const snap = await getDoc(doc(db, "study_sets", setId, "ratings", uid));
    return snap.exists() ? snap.data().vote || null : null;
  },

  async submitRating(uid, setId, rating) {
    if (!uid || !setId || rating < 1 || rating > 5) throw new Error("Invalid rating data");
    const setRef = doc(db, "study_sets", setId);
    const ratingRef = doc(db, "study_sets", setId, "ratings", uid);

    await this.__runTransaction(async (transaction) => {
      const setDoc = await transaction.get(setRef);
      const userRatingDoc = await transaction.get(ratingRef);

      const currentRating = setDoc.exists() ? (setDoc.data().rating || 0) : 0;
      const currentCount = setDoc.exists() ? (setDoc.data().ratingCount || 0) : 0;
      
      let newCount = currentCount;
      let newRating = currentRating;

      if (userRatingDoc.exists()) {
        // User is updating their rating
        const oldRating = userRatingDoc.data().rating;
        newRating = ((currentRating * currentCount) - oldRating + rating) / currentCount;
      } else {
        // New rating
        newCount = currentCount + 1;
        newRating = ((currentRating * currentCount) + rating) / newCount;
      }

      transaction.set(setRef, { 
        rating: parseFloat(newRating.toFixed(1)), 
        ratingCount: newCount 
      }, { merge: true });
      transaction.set(ratingRef, { rating, timestamp: serverTimestamp() });
    });
    return true;
  },

  async isSetRated(uid, setId) {
    const snap = await getDoc(doc(db, "study_sets", setId, "ratings", uid));
    return snap.exists();
  },

  async toggleStudySetAction(uid, setId, action) {
    // action: 'like', 'save'
    const userRef = doc(db, "users", uid, action + "s", setId);
    const setRef = doc(db, "study_sets", setId);
    
    await this.__runTransaction(async (transaction) => {
      const userDoc = await transaction.get(userRef);
      const setDoc = await transaction.get(setRef);
      
      const isActive = userDoc.exists();
      const currentCount = setDoc.exists() ? (setDoc.data()[action + 's'] || 0) : 0;
      
      if (isActive) {
        transaction.delete(userRef);
        transaction.set(setRef, { [action + 's']: Math.max(0, currentCount - 1) }, { merge: true });
      } else {
        transaction.set(userRef, { timestamp: serverTimestamp() });
        transaction.set(setRef, { [action + 's']: currentCount + 1 }, { merge: true });
      }
    });
    return true;
  },

  async markSetUsed(uid, setId) {
    const userRef = doc(db, "users", uid, "used_sets", setId);
    const setRef = doc(db, "study_sets", setId);
    
    await this.__runTransaction(async (transaction) => {
      const userDoc = await transaction.get(userRef);
      const setDoc = await transaction.get(setRef); // READ FIRST
      
      if (!userDoc.exists()) {
        transaction.set(userRef, { timestamp: serverTimestamp() });
        const currentLearners = setDoc.exists() ? (setDoc.data().learners || 0) : 0;
        transaction.set(setRef, { learners: currentLearners + 1 }, { merge: true });
      }
    });
    return true;
  },

  async getUserSavedSets(uid) {
    const col = collection(db, "users", uid, "saves");
    const snap = await getDocs(col);
    return snap.docs.map(d => d.id);
  },

  async isSetLiked(uid, setId) {
    const snap = await getDoc(doc(db, "users", uid, "likes", setId));
    return snap.exists();
  },

  async isSetSaved(uid, setId) {
    const snap = await getDoc(doc(db, "users", uid, "saves", setId));
    return snap.exists();
  },

  async uploadAvatar(uid, file) {
    if (!uid || !file) throw new Error("missing uid or file");
    
    // Path: avatars/{uid}
    const storageRef = ref(storage, `avatars/${uid}`);
    await uploadBytes(storageRef, file);
    const url = await getDownloadURL(storageRef);
    return url;
  },

  async fetchChatSessions(uid) {

    if (!uid) throw new Error("missing uid");
    const col = collection(db, "users", uid, "ai_chats");
    const q = query(col, orderBy("timestamp", "desc"));
    const snap = await getDocs(q);
    const out = [];
    snap.forEach((d) => out.push({ id: d.id, ...d.data() }));
    return out;
  },

  async __runTransaction(callback) {
    return await runTransaction(db, callback);
  }
};
