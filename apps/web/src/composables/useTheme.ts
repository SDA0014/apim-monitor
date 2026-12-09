import { computed, ref, watchEffect } from "vue";

export type ThemeMode = "light" | "dark" | "system";

const KEY = "apim-monitor.theme";
const saved = (typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null) as ThemeMode | null;
export const themeMode = ref<ThemeMode>(saved === "dark" || saved === "system" || saved === "light" ? saved : "light");

const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const systemDark = ref(Boolean(media?.matches));
media?.addEventListener?.("change", (e) => {
  systemDark.value = e.matches;
});

export const isDark = computed(() => themeMode.value === "dark" || (themeMode.value === "system" && systemDark.value));

watchEffect(() => {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", isDark.value);
  try {
    localStorage.setItem(KEY, themeMode.value);
  } catch {
    // ignore storage quota errors
  }
});

export function setTheme(mode: ThemeMode) {
  themeMode.value = mode;
}

export function cycleTheme() {
  const order: ThemeMode[] = ["light", "dark", "system"];
  themeMode.value = order[(order.indexOf(themeMode.value) + 1) % order.length]!;
}
