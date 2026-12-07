export const DOWNLOADED_COURSES_KEY = "thesis.downloadedCourses";

export const AI_COURSES = [
  { testName: "Engineering Design", tag: "Technology & Design", path: null },
  { testName: "Coding Fundamentals", tag: "Technology & Design", path: null },
  { testName: "Calculus", tag: "Mathematics", path: null },
  { testName: "General Chemistry", tag: "Science", path: null },
  { testName: "World History", tag: "Humanities", path: null },
  { testName: "Biology", tag: "Science", path: null },
];

export function getDownloadedCourseNames() {
  try {
    const saved = JSON.parse(localStorage.getItem(DOWNLOADED_COURSES_KEY) || "[]");
    return Array.isArray(saved)
      ? [...new Set(saved.filter((name) => typeof name === "string"))]
      : [];
  } catch (error) {
    console.error("Could not read downloaded courses:", error);
    return [];
  }
}

export function saveDownloadedCourseNames(names) {
  localStorage.setItem(DOWNLOADED_COURSES_KEY, JSON.stringify([...new Set(names)]));
  window.dispatchEvent(new CustomEvent("courses-updated"));
}

export function courseCategory(tag = "") {
  const normalized = (tag || "").toLowerCase();
  if (["fbla", "deca", "business", "leadership"].includes(normalized)) return "Business & Leadership";
  if (["tsa", "technology", "technology & design", "engineering", "coding"].includes(normalized)) return "Technology & Design";
  if (["math", "mathematics", "calculus"].includes(normalized)) return "Mathematics";
  if (["science", "chemistry", "biology"].includes(normalized)) return "Science";
  if (["history", "humanities"].includes(normalized)) return "Humanities";
  return tag || "General";
}
