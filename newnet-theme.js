(() => {
  const wanted = new URLSearchParams(location.search).get("theme");
  try {
    if (wanted === "dark" || wanted === "light") localStorage.setItem("nr-theme", wanted);
    const theme = localStorage.getItem("nr-theme") ||
      (/SamsungBrowser/i.test(navigator.userAgent) ? "dark" : "");
    if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
  } catch {
    if (wanted === "dark" || wanted === "light") document.documentElement.dataset.theme = wanted;
  }
  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.querySelector("[data-nr-theme]");
    if (!toggle) return;
    const current = () => document.documentElement.dataset.theme ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    function label() {
      toggle.textContent = current() === "dark" ? "Светлая тема" : "Тёмная тема";
    }
    label();
    toggle.addEventListener("click", () => {
      const theme = current() === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = theme;
      try { localStorage.setItem("nr-theme", theme); } catch {}
      label();
    });
  });
})();
