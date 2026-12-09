// Palette ECharts unifiée pour les modes clair et sombre.
export function chartColors(dark: boolean) {
  return {
    text: dark ? "#cbd5e1" : "#334155",
    muted: dark ? "#94a3b8" : "#64748b",
    gridLine: dark ? "rgba(148, 163, 184, 0.14)" : "rgba(148, 163, 184, 0.25)",
    axisLine: dark ? "#334155" : "#cbd5e1",
    tooltipBg: dark ? "#0f172a" : "#ffffff",
    tooltipBorder: dark ? "#334155" : "#e2e8f0",
    tooltipText: dark ? "#f8fafc" : "#0f172a",
    requests: dark ? "#38bdf8" : "#0284c7",
    requestsAreaStart: dark ? "rgba(56, 189, 248, 0.22)" : "rgba(2, 132, 199, 0.14)",
    requestsAreaEnd: dark ? "rgba(56, 189, 248, 0.01)" : "rgba(2, 132, 199, 0.0)",
    p95: dark ? "#a78bfa" : "#6366f1",
    backendP95: dark ? "#2dd4bf" : "#0d9488",
    err4xx: "#f59e0b",
    err5xx: "#ef4444",
    sliderBg: dark ? "#0f172a" : "#f8fafc",
    sliderBorder: dark ? "#334155" : "#cbd5e1",
    sliderFiller: dark ? "rgba(56, 189, 248, 0.18)" : "rgba(2, 132, 199, 0.14)",
  };
}
