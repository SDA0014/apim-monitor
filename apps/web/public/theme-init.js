(function () {
  try {
    var m = localStorage.getItem("apim-monitor.theme") || "light";
    var dark = m === "dark" || (m === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    if (dark) document.documentElement.classList.add("dark");
  } catch (e) {}
})();
