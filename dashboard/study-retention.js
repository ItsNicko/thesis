const DAY_MS = 24 * 60 * 60 * 1000;

export function getDueConcepts(concepts = {}, now = Date.now()) {
  return Object.entries(concepts)
    .filter(([, progress]) => {
      if (!progress || !isStudied(progress)) return false;
      const dueAt = Date.parse(progress.nextReviewAt || "");
      if (Number.isFinite(dueAt)) return dueAt <= now;
      const lastReviewed = Date.parse(progress.lastReviewed || "");
      return Number.isFinite(lastReviewed) && now - lastReviewed >= DAY_MS;
    })
    .sort(([, a], [, b]) =>
      Date.parse(a.nextReviewAt || a.lastReviewed || "") -
      Date.parse(b.nextReviewAt || b.lastReviewed || ""))
    .map(([concept]) => concept);
}

export function updateConceptRetention(previous = {}, correctCount, attemptCount, now = Date.now()) {
  const priorAttempts = Number(previous.attempts) || (Number(previous.mastery) > 0 ? 1 : 0);
  const priorCorrect = Number.isFinite(Number(previous.correctCount))
    ? Number(previous.correctCount)
    : Math.round((Number(previous.mastery) || 0) * priorAttempts / 100);
  const attempts = priorAttempts + attemptCount;
  const totalCorrect = priorCorrect + correctCount;
  const accuracy = correctCount / attemptCount;
  const stabilityDays = accuracy >= 0.8
    ? Math.max(1, (Number(previous.stabilityDays) || 1) * 2.5)
    : Math.max(1, (Number(previous.stabilityDays) || 1) * 0.5);
  const lastReviewed = new Date(now).toISOString();

  return {
    ...previous,
    attempts,
    correctCount: totalCorrect,
    mastery: Math.round(totalCorrect / attempts * 100),
    stabilityDays,
    lastReviewed,
    nextReviewAt: new Date(now + stabilityDays * DAY_MS).toISOString(),
  };
}

export function summarizeRetention(concepts = {}, conceptIds = [], now = Date.now()) {
  const ids = [...new Set(conceptIds.length ? conceptIds : Object.keys(concepts))];
  const studied = ids.map((id) => concepts[id]).filter(isStudied);
  const retention = studied.length
    ? studied.reduce((total, progress) => {
        const lastReviewed = Date.parse(progress.lastReviewed || "");
        const elapsedDays = Number.isFinite(lastReviewed)
          ? Math.max(0, (now - lastReviewed) / DAY_MS)
          : 0;
        const stability = Math.max(1, Number(progress.stabilityDays) || 1);
        return total + 100 * Math.pow(0.9, elapsedDays / stability);
      }, 0) / studied.length
    : 0;
  const mastery = ids.length
    ? ids.reduce((total, id) => total + (Number(concepts[id]?.mastery) || 0), 0) / ids.length
    : 0;
  const weakConcepts = ids
    .filter((id) => (Number(concepts[id]?.mastery) || 0) < 60)
    .sort((a, b) => (Number(concepts[a]?.mastery) || 0) - (Number(concepts[b]?.mastery) || 0))
    .slice(0, 5);

  return {
    mastery: Math.round(mastery),
    retention: Math.round(retention),
    reviewsDue: getDueConcepts(concepts, now).length,
    weakConcepts,
  };
}

function isStudied(progress) {
  return Boolean(progress && (
    Number(progress.attempts) > 0 ||
    Number(progress.mastery) > 0 ||
    progress.lastReviewed
  ));
}
