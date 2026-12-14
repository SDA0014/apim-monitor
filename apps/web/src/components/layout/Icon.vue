<script setup lang="ts">
export type IconName =
  | "grid"
  | "list"
  | "alert"
  | "changes"
  | "settings"
  | "search"
  | "refresh"
  | "menu"
  | "close"
  | "chevron"
  | "server"
  | "activity"
  | "topology"
  | "terminal"
  | "sun"
  | "moon"
  | "monitor"
  | "pause"
  | "play"
  | "copy"
  | "check"
  | "external"
  | "deploy"
  | "sliders"
  | "swap"
  | "power"
  | "api"
  | "clock"
  | "shield"
  | "database"
  | "zap"
  | "arrowUpRight"
  | "download"
  | "sparkles";

defineProps<{ name: IconName }>();

const PATHS: Record<IconName, string> = {
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  alert: "M12 3 2 20h20L12 3zM12 10v4M12 17.5v.01",
  changes: "M12 3v6M12 15v6M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM5 12H3M21 12h-2",
  settings: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.5-4.5",
  refresh: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "M6 6l12 12M18 6 6 18",
  chevron: "M9 6l6 6-6 6",
  server: "M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01",
  activity: "M3 12h4l3-7 4 14 3-7h4",
  topology: "M5 5h4v4H5zM15 5h4v4h-4zM10 15h4v4h-4zM9 7h6M7 9v3l5 3M17 9v3l-5 3",
  terminal: "M4 17l6-5-6-5M12 19h8",
  sun: "M12 4v2M12 18v2M4 12h2M18 12h2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M17.7 6.3l-1.4 1.4M7.7 16.3l-1.4 1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z",
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
  pause: "M6 5h4v14H6zM14 5h4v14h-4z",
  play: "M6 4l14 8-14 8V4z",
  copy: "M9 9h11v11H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  check: "M5 12l5 5L20 7",
  external: "M14 4h6v6M10 14 20 4M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6",
  deploy: "M12 3v12M7 8l5-5 5 5M5 21h14",
  sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  swap: "M16 3l4 4-4 4M20 7H4M8 21l-4-4 4-4M4 17h16",
  power: "M12 2v10M18.4 6.6a9 9 0 1 1-12.8 0",
  api: "M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16",
  clock: "M12 6v6l4 2M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z",
  shield: "M12 3l8 3v6c0 5-3.5 8.5-8 9-4.5-.5-8-4-8-9V6l8-3z",
  database: "M4 6c0 1.7 3.6 3 8 3s8-1.3 8-3-3.6-3-8-3-8 1.3-8 3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  zap: "M13 2L4 14h7l-1 8 9-12h-7l1-8z",
  arrowUpRight: "M7 17L17 7M8 7h9v9",
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  sparkles: "M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3zM5 17l.8 2.2L8 20l-2.2.8L5 23l-.8-2.2L2 20l2.2-.8L5 17z",
};
</script>

<template>
  <svg
    class="h-4 w-4 shrink-0"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="PATHS[name]" />
  </svg>
</template>
