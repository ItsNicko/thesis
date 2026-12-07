const sidebar = document.getElementById("sidebar");
const mainContent = document.querySelector(".main-content");
const mobileNavToggle = document.getElementById("sidebarMobileToggle");
const sidebarBackdrop = document.getElementById("sidebarBackdrop");
const isMobileViewport = () => window.matchMedia("(max-width: 768px)").matches;
const viewAnimationCleanups = new WeakMap();

window.animateDashboardView = (view) => {
  viewAnimationCleanups.get(view)?.();
  view.classList.remove("motion-enter");
  const handleAnimationEnd = (event) => {
    if (event.target !== view || event.animationName !== "view-arrive") return;
    view.classList.remove("motion-enter");
    viewAnimationCleanups.get(view)?.();
    viewAnimationCleanups.delete(view);
  };
  view.addEventListener("animationend", handleAnimationEnd);
  viewAnimationCleanups.set(view, () =>
    view.removeEventListener("animationend", handleAnimationEnd),
  );
  void view.offsetWidth;
  view.classList.add("motion-enter");
};

function setMobileNavOpen(isOpen) {
  document.body.classList.toggle("mobile-nav-open", isOpen);
  sidebar?.classList.toggle("mobile-open", isOpen);
  mobileNavToggle?.setAttribute("aria-expanded", String(isOpen));
  mobileNavToggle?.setAttribute(
    "aria-label",
    isOpen ? "Close navigation" : "Open navigation",
  );
}

function switchView(viewId) {
  document.querySelectorAll(".view").forEach((view) => {
    view.style.display = "none";
  });

  const target = document.getElementById(viewId);
  if (target) {
    target.style.display = "block";
    window.animateDashboardView(target);
  }

  document.querySelectorAll(".nav-item[data-view]").forEach((navItem) => {
    navItem.classList.toggle(
      "active",
      navItem.getAttribute("data-view") === viewId,
    );
  });
  window.handleDashboardViewChange?.(viewId);
}

document.querySelector(".sidebar-nav")?.addEventListener("click", (event) => {
  const item = event.target.closest(".nav-item[data-view]");
  if (!item) return;

  event.preventDefault();
  const viewId = item.getAttribute("data-view");
  if (!viewId) return;

  switchView(viewId);
  if (isMobileViewport()) setMobileNavOpen(false);
});

document.getElementById("accountBtn")?.addEventListener("click", () => {
  switchView("account-view");
  if (isMobileViewport()) setMobileNavOpen(false);
});

document.getElementById("sidebarCollapse")?.addEventListener("click", () => {
  sidebar?.classList.add("collapsed");
  mainContent?.classList.add("expanded");
  document.getElementById("sidebarCollapse")?.setAttribute("aria-expanded", "false");
  document.getElementById("sidebarExpand")?.setAttribute("aria-expanded", "false");
});

document.getElementById("sidebarExpand")?.addEventListener("click", () => {
  sidebar?.classList.remove("collapsed");
  mainContent?.classList.remove("expanded");
  document.getElementById("sidebarCollapse")?.setAttribute("aria-expanded", "true");
  document.getElementById("sidebarExpand")?.setAttribute("aria-expanded", "true");
});

mobileNavToggle?.addEventListener("click", () => {
  setMobileNavOpen(!document.body.classList.contains("mobile-nav-open"));
});

sidebarBackdrop?.addEventListener("click", () => setMobileNavOpen(false));
document
  .getElementById("sidebarMobileClose")
  ?.addEventListener("click", () => setMobileNavOpen(false));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setMobileNavOpen(false);
});

window
  .matchMedia("(min-width: 769px)")
  .addEventListener("change", () => setMobileNavOpen(false));

document.querySelector(".tutor-mode-picker")?.addEventListener("click", (event) => {
  const button = event.target.closest(".mode-btn[data-mode]");
  if (!button) return;

  document.documentElement.dataset.tutorMode = button.dataset.mode;
  document.querySelectorAll(".mode-btn[data-mode]").forEach((modeButton) => {
    const isActive = modeButton.dataset.mode === button.dataset.mode;
    modeButton.classList.toggle("active", isActive);
    modeButton.setAttribute("aria-pressed", String(isActive));
  });
});

const themeToggle = document.getElementById("settingsDarkToggle");
const currentTheme = localStorage.getItem("theme") || "light";
document.documentElement.classList.toggle("dark", currentTheme === "dark");
if (themeToggle) themeToggle.checked = currentTheme === "dark";

themeToggle?.addEventListener("change", () => {
  const isDark = themeToggle.checked;
  document.documentElement.classList.toggle("dark", isDark);
  localStorage.setItem("theme", isDark ? "dark" : "light");
});
