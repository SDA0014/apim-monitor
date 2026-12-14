<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { HELP_DOCS, helpDoc, renderDoc, searchHelp } from "../lib/help";

// Centre d'aide : affiche les guides de docs/ (embarqués au build), avec sommaire et recherche.
const route = useRoute();
const router = useRouter();

const docId = computed(() => String(route.params.docId || "guide"));
const doc = computed(() => helpDoc(docId.value) ?? HELP_DOCS[0]!);
const rendered = computed(() => renderDoc(doc.value));
const toc = computed(() => rendered.value.headings.filter((h) => h.depth === 2 && !/^sommaire$/i.test(h.text)));

const query = ref("");
const hits = computed(() => searchHelp(query.value));
const searching = computed(() => query.value.trim().length >= 2);

const contentEl = ref<HTMLElement | null>(null);

// Défile jusqu'à la section demandée (#ancre), ou en haut du document.
async function scrollToHash() {
  await nextTick();
  const id = decodeURIComponent(route.hash.replace(/^#/, ""));
  const target = id ? document.getElementById(id) : null;
  if (target) target.scrollIntoView({ block: "start" });
  else if (!id) window.scrollTo({ top: 0 });
}
watch(() => [route.params.docId, route.hash], scrollToHash, { immediate: true });

// Les liens entre guides restent dans l'application (navigation sans rechargement).
function onContentClick(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a[data-help-link]");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  router.push(a.getAttribute("href")!);
}

function openHit(h: { docId: string; anchor: string }) {
  query.value = "";
  router.push({ name: "help", params: { docId: h.docId }, hash: h.anchor ? `#${h.anchor}` : "" });
}
</script>

<template>
  <div class="mb-5">
    <h1 class="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">Aide</h1>
    <p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
      Documentation complète de l'application : utilisation, administration, alertes, sécurité.
    </p>
  </div>

  <div class="grid gap-6 lg:grid-cols-[260px_1fr]">
    <!-- Navigation -->
    <aside class="space-y-4 lg:sticky lg:top-36 lg:max-h-[calc(100vh-10rem)] lg:self-start lg:overflow-y-auto lg:pr-1 lg:[scrollbar-width:thin]">
      <label class="block">
        <span class="sr-only">Rechercher dans l'aide</span>
        <input
          v-model="query"
          type="search"
          placeholder="Rechercher dans l'aide…"
          class="input-surface w-full px-3 py-2 text-sm"
        />
      </label>

      <nav aria-label="Guides">
        <ul class="space-y-0.5">
          <li v-for="d in HELP_DOCS" :key="d.id">
            <RouterLink
              :to="{ name: 'help', params: { docId: d.id } }"
              class="block rounded-lg px-3 py-2 text-sm transition-colors"
              :class="
                d.id === doc.id && !searching
                  ? 'bg-sky-50 font-semibold text-sky-800 dark:bg-sky-950/50 dark:text-sky-300'
                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              "
              :aria-current="d.id === doc.id ? 'page' : undefined"
              @click="query = ''"
            >
              {{ d.title }}
              <span class="block text-[11px] font-normal text-slate-500 dark:text-slate-400">{{ d.summary }}</span>
            </RouterLink>
          </li>
        </ul>
      </nav>

      <nav v-if="!searching && toc.length" aria-label="Sections du guide" class="border-t border-slate-200 pt-3 dark:border-slate-800">
        <div class="mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Dans ce guide</div>
        <ul class="space-y-0.5">
          <li v-for="h in toc" :key="h.id">
            <RouterLink
              :to="{ name: 'help', params: { docId: doc.id }, hash: `#${h.id}` }"
              class="block rounded px-3 py-1 text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
            >
              {{ h.text }}
            </RouterLink>
          </li>
        </ul>
      </nav>
    </aside>

    <!-- Résultats de recherche -->
    <section v-if="searching" class="card-surface p-5" aria-live="polite">
      <h2 class="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
        {{ hits.length ? `${hits.length} résultat${hits.length > 1 ? "s" : ""}` : "Aucun résultat" }} pour « {{ query.trim() }} »
      </h2>
      <ul class="divide-y divide-slate-100 dark:divide-slate-800">
        <li v-for="h in hits" :key="`${h.docId}#${h.anchor}`">
          <button type="button" class="block w-full px-1 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/50" @click="openHit(h)">
            <div class="text-sm font-medium text-sky-700 dark:text-sky-400">{{ h.section }}</div>
            <div class="text-[11px] text-slate-500 dark:text-slate-400">{{ h.docTitle }}</div>
            <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">{{ h.snippet }}</p>
          </button>
        </li>
      </ul>
      <p v-if="!hits.length" class="text-xs text-slate-500 dark:text-slate-400">Essayez un autre mot (ex. « regroupement », « Teams », « seuil »).</p>
    </section>

    <!-- Guide -->
    <!-- eslint-disable-next-line vue/no-v-html -- contenu des guides du dépôt, HTML brut échappé au rendu -->
    <article v-else ref="contentEl" class="help-content card-surface min-w-0 p-6" @click="onContentClick" v-html="rendered.html" />
  </div>
</template>
