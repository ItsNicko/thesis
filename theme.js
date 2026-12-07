(() => {
  let theme = "light";
  try {
    theme = localStorage.getItem("theme") || "light";
  } catch (error) {
    // Keep the default light theme when browser storage is unavailable.
  }
  document.documentElement.classList.toggle("dark", theme === "dark");
})();
