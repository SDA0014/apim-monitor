<script setup lang="ts">
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    errorCodes: string[];
    ignoredCodes: number[];
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  "update:errorCodes": [string[]];
  "update:ignoredCodes": [number[]];
}>();

const ERROR_PRESETS = ["5xx", "429", "401", "403", "422", "400", "404"];
const IGNORED_PRESETS = [404, 400, 401, 403, 422, 429];
const TOKEN_RE = /^([1-5]xx|[1-5]\d{2})$/;

const customErrorInput = ref("");
const customIgnoredInput = ref("");
const inputErr = ref("");

const extraErrorTokens = computed(() => props.errorCodes.filter((t) => !ERROR_PRESETS.includes(t)));
const extraIgnoredCodes = computed(() => props.ignoredCodes.filter((c) => !IGNORED_PRESETS.includes(c)));

function toggleErrorToken(token: string) {
  if (props.disabled) return;
  inputErr.value = "";
  const exists = props.errorCodes.includes(token);
  const next = exists ? props.errorCodes.filter((t) => t !== token) : [...props.errorCodes, token];
  emit("update:errorCodes", next);
  if (!exists && /^\d{3}$/.test(token)) {
    const num = Number(token);
    if (props.ignoredCodes.includes(num)) {
      emit(
        "update:ignoredCodes",
        props.ignoredCodes.filter((c) => c !== num),
      );
    }
  }
}

function addCustomError() {
  if (props.disabled) return;
  const tok = customErrorInput.value.trim().toLowerCase();
  if (!tok) return;
  if (!TOKEN_RE.test(tok)) {
    inputErr.value = "Format attendu : code 3 chiffres (ex. 502) ou famille (ex. 5xx).";
    return;
  }
  inputErr.value = "";
  if (!props.errorCodes.includes(tok)) {
    emit("update:errorCodes", [...props.errorCodes, tok]);
  }
  if (/^\d{3}$/.test(tok)) {
    const num = Number(tok);
    if (props.ignoredCodes.includes(num)) {
      emit(
        "update:ignoredCodes",
        props.ignoredCodes.filter((c) => c !== num),
      );
    }
  }
  customErrorInput.value = "";
}

function toggleIgnoredCode(code: number) {
  if (props.disabled) return;
  inputErr.value = "";
  const exists = props.ignoredCodes.includes(code);
  const next = exists ? props.ignoredCodes.filter((c) => c !== code) : [...props.ignoredCodes, code].sort((a, b) => a - b);
  emit("update:ignoredCodes", next);
  if (!exists && props.errorCodes.includes(String(code))) {
    emit(
      "update:errorCodes",
      props.errorCodes.filter((t) => t !== String(code)),
    );
  }
}

function addCustomIgnored() {
  if (props.disabled) return;
  const raw = customIgnoredInput.value.trim();
  if (!raw) return;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 100 || n > 599) {
    inputErr.value = "Saisis un code HTTP compris entre 100 et 599 (ex. 404).";
    return;
  }
  inputErr.value = "";
  if (!props.ignoredCodes.includes(n)) {
    emit("update:ignoredCodes", [...props.ignoredCodes, n].sort((a, b) => a - b));
  }
  if (props.errorCodes.includes(String(n))) {
    emit(
      "update:errorCodes",
      props.errorCodes.filter((t) => t !== String(n)),
    );
  }
  customIgnoredInput.value = "";
}

const chipCls = (active: boolean, tone: "danger" | "neutral") => {
  if (!active) {
    return "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800";
  }
  return tone === "danger"
    ? "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300"
    : "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300";
};
</script>

<template>
  <div class="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/50">
    <div class="grid gap-4 lg:grid-cols-2">
      <!-- Codes comptés comme erreurs (santé / disponibilité / alertes) -->
      <div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">Codes considérés comme erreurs</span>
          <span class="text-[11px] text-slate-400">Impactent dispo &amp; alertes</span>
        </div>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="tok in ERROR_PRESETS"
            :key="tok"
            type="button"
            :disabled="disabled"
            class="rounded-md border px-2 py-1 font-mono text-xs font-medium transition-colors disabled:opacity-50"
            :class="chipCls(errorCodes.includes(tok), 'danger')"
            @click="toggleErrorToken(tok)"
          >
            {{ tok }}
          </button>
          <button
            v-for="tok in extraErrorTokens"
            :key="tok"
            type="button"
            :disabled="disabled"
            class="rounded-md border px-2 py-1 font-mono text-xs font-medium transition-colors disabled:opacity-50"
            :class="chipCls(true, 'danger')"
            title="Cliquer pour retirer"
            @click="toggleErrorToken(tok)"
          >
            {{ tok }} ×
          </button>
        </div>
        <div v-if="!disabled" class="mt-2 flex items-center gap-1.5">
          <input
            v-model="customErrorInput"
            type="text"
            placeholder="Autre code (ex. 502 ou 4xx)"
            class="input-surface h-7 w-48 px-2 font-mono text-xs"
            @keydown.enter.prevent="addCustomError"
          />
          <button
            type="button"
            class="h-7 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="addCustomError"
          >
            Ajouter
          </button>
        </div>
      </div>

      <!-- Codes ignorés (ex. 404 métier non bloquant) -->
      <div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">Codes ignorés (ex. 404 attendu)</span>
          <span class="text-[11px] text-slate-400">Exclus des erreurs &amp; alertes</span>
        </div>
        <div class="mt-2 flex flex-wrap gap-1.5">
          <button
            v-for="code in IGNORED_PRESETS"
            :key="code"
            type="button"
            :disabled="disabled"
            class="rounded-md border px-2 py-1 font-mono text-xs font-medium transition-colors disabled:opacity-50"
            :class="chipCls(ignoredCodes.includes(code), 'neutral')"
            @click="toggleIgnoredCode(code)"
          >
            {{ code }}
          </button>
          <button
            v-for="code in extraIgnoredCodes"
            :key="code"
            type="button"
            :disabled="disabled"
            class="rounded-md border px-2 py-1 font-mono text-xs font-medium transition-colors disabled:opacity-50"
            :class="chipCls(true, 'neutral')"
            title="Cliquer pour retirer"
            @click="toggleIgnoredCode(code)"
          >
            {{ code }} ×
          </button>
        </div>
        <div v-if="!disabled" class="mt-2 flex items-center gap-1.5">
          <input
            v-model="customIgnoredInput"
            type="number"
            min="100"
            max="599"
            placeholder="Code à ignorer (ex. 409)"
            class="input-surface h-7 w-48 px-2 font-mono text-xs"
            @keydown.enter.prevent="addCustomIgnored"
          />
          <button
            type="button"
            class="h-7 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="addCustomIgnored"
          >
            Ignorer
          </button>
        </div>
      </div>
    </div>

    <p v-if="inputErr" class="mt-2 text-xs text-red-600 dark:text-red-400">{{ inputErr }}</p>
    <p class="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
      Les codes ignorés n'affectent ni le taux d'erreur, ni le SLO, ni le filtre « Erreurs » de l'explorateur (ils restent visibles dans « Toutes » et la répartition HTTP).
    </p>
  </div>
</template>
