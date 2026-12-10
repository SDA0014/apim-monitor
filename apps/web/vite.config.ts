import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  // Regex "^/api/": un simple "/api" capturerait aussi la page /apis/:apiId (rechargement, liens directs).
  server: {
    port: 5173,
    allowedHosts: [".trycloudflare.com"],
    proxy: { "^/api/": "http://localhost:3000" },
  },
});
