import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

// Tests de l'interface : composants Vue montés dans un DOM simulé (jsdom).
// Config séparée de vite.config.ts pour ne pas charger Tailwind ni le proxy de dev.
export default defineConfig({
  plugins: [vue()],
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts"],
    setupFiles: ["src/test-setup.ts"],
    restoreMocks: true,
  },
});
