<script setup lang="ts">
import { computed } from "vue";
import { RouterView, useRoute } from "vue-router";
import AlertBanner from "./components/AlertBanner.vue";
import AppHeader from "./components/layout/AppHeader.vue";
import CommandPalette from "./components/layout/CommandPalette.vue";
import ErrorToasts from "./components/layout/ErrorToasts.vue";
import ErrorBoundary from "./components/ui/ErrorBoundary.vue";
import { tvFullscreen } from "./lib/shell";

const route = useRoute();
const isStandaloneRoute = computed(() => route.name === "login" || route.name === "public-status");
</script>

<template>
  <template v-if="isStandaloneRoute">
    <ErrorBoundary>
      <RouterView />
    </ErrorBoundary>
  </template>

  <template v-else>
    <a
      href="#main"
      class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-lg dark:focus:bg-slate-900 dark:focus:text-white"
    >
      Aller au contenu
    </a>

    <div v-if="!tvFullscreen" class="sticky top-0 z-20">
      <AlertBanner />
      <AppHeader />
    </div>
    <main id="main" tabindex="-1" class="mx-auto max-w-7xl px-4 py-6 focus:outline-none sm:px-6 lg:px-8">
      <ErrorBoundary>
        <RouterView />
      </ErrorBoundary>
    </main>

    <CommandPalette />
  </template>

  <ErrorToasts />
</template>
