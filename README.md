# Thesis

Lightweight client-side flashcards and quiz app with Firebase leaderboards, downloadable courses, and an AI-assisted study dashboard.

## Features

- **Instant Quizzes**: Run tests from local JSON banks.
- **Study Dashboard**: Downloadable courses, flashcards, analytics, and progress tracking.
- **Long-term retention**: Per-concept review intervals adapt to recall accuracy; due reviews and estimated recall are recalculated from saved study history.
- **AI-Powered Learning**: AI Tutor and generated questions across business, math, science, and technology courses.
- **Secure Exam Mode**: Dedicated environment for focused testing.
- **Student Casino**: Blackjack, roulette, slots, and dice use fictional credits with a separate persistent $2,000 starting wallet for each downloaded course. Course leaderboards include wallet reset counts.
- **Competitive Edge**: Firebase-backed leaderboards and public profiles.
- **Theming**: Clean UI with light/dark mode support.
- **Backend Utilities**: Server-side scripts for content fetching.

## Structure

- `index.html` — Landing page
- `auth.html` — Authentication and login
- `exam.html` — Exam interface
- `dashboard/` — User dashboard (stats, courses, flashcards, AI tutor, games, etc.)
- `dashboard/study-retention.js` — UI-independent per-concept recall and review scheduling logic, suitable for reuse by other clients.
- `questions/` — JSON test question banks
- `AI-Context/` — Subject-specific context for AI features
- `server/` — Backend utility scripts (e.g., YouTube fetcher)
- `firebase-config.js` — Firebase configuration
- `style.css` — Global styles and themes
- `privacy.html` / `terms.html` — Legal documentation
- `learn.md` — Educational resources

## Firebase

- **Auth**: User authentication.
- **Firestore**:
  - `leaderboards/{testId}` — Public scores.
  - `users/{uid}` — Private user data and progress.
  - `usernames/{username}` — Profile lookups.
  - `reports/` & `logs/` — Feedback and telemetry.

## Editing Tests

- Add a JSON file in `questions/`.
- The app pulls available tests dynamically or via `dashboard/tests.json`.

## Notes

- Use HTTPS or localhost for Firebase Auth to work.
- Review Firestore rules in `firebase.rules` before production.
- PRs welcome.

## Want to learn more?

[here you go](./learn.md)
