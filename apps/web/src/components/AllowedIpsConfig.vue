<script setup lang="ts">
import { ref } from "vue";

const props = withDefaults(
  defineProps<{
    allowedIps: string[];
    disabled?: boolean;
  }>(),
  { disabled: false },
);

const emit = defineEmits<{
  "update:allowedIps": [string[]];
}>();

const input = ref("");
const inputErr = ref("");

const IPV4_PART = "(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_RE = new RegExp(`^${IPV4_PART}(\\.${IPV4_PART}){3}$`);
const IPV6_SIMPLE_RE = /^[0-9a-f:]+$/i;

function isValidIpv6(s: string): boolean {
  if (!s.includes(":") || !IPV6_SIMPLE_RE.test(s) || s.includes(":::")) return false;
  const doubleColons = s.split("::").length - 1;
  if (doubleColons > 1) return false;
  const groups = s.split(":").filter((g) => g.length > 0);
  if (doubleColons === 0 && groups.length !== 8) return false;
  if (doubleColons === 1 && groups.length > 7) return false;
  return groups.every((g) => g.length <= 4);
}

function normalizeIp(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  const parts = s.split("/");
  if (parts.length === 1) {
    return IPV4_RE.test(s) || isValidIpv6(s) ? s : null;
  }
  if (parts.length === 2) {
    const [addr, prefixStr] = parts;
    if (!addr || !prefixStr || !/^\d{1,3}$/.test(prefixStr)) return null;
    const prefix = Number(prefixStr);
    if (IPV4_RE.test(addr) && prefix >= 0 && prefix <= 32) return `${addr}/${prefix}`;
    if (isValidIpv6(addr) && prefix >= 0 && prefix <= 128) return `${addr}/${prefix}`;
    return null;
  }
  return null;
}

function addEntries() {
  if (props.disabled) return;
  const tokens = input.value
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (!tokens.length) return;

  const invalid: string[] = [];
  const next = [...props.allowedIps];
  for (const tok of tokens) {
    const norm = normalizeIp(tok);
    if (!norm) {
      invalid.push(tok);
    } else if (!next.includes(norm)) {
      next.push(norm);
    }
  }

  if (next.length !== props.allowedIps.length) {
    emit("update:allowedIps", next.slice(0, 50));
  }
  if (invalid.length) {
    inputErr.value = `Entrée(s) invalide(s) : ${invalid.join(", ")}. Format attendu : IP (ex. 203.0.113.10) ou CIDR (ex. 10.0.0.0/24).`;
    input.value = invalid.join(" ");
  } else {
    inputErr.value = "";
    input.value = "";
  }
}

function removeIp(ip: string) {
  if (props.disabled) return;
  inputErr.value = "";
  emit(
    "update:allowedIps",
    props.allowedIps.filter((x) => x !== ip),
  );
}

function clearAll() {
  if (props.disabled) return;
  inputErr.value = "";
  emit("update:allowedIps", []);
}
</script>

<template>
  <div class="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/50">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">
        Adresses IP autorisées
      </span>
      <span class="text-[11px] text-slate-400">
        {{ allowedIps.length ? `${allowedIps.length} filtre(s) actif(s)` : "Optionnel · vide = toutes les IP" }}
      </span>
    </div>

    <div v-if="allowedIps.length" class="mt-2 flex flex-wrap items-center gap-1.5">
      <button
        v-for="ip in allowedIps"
        :key="ip"
        type="button"
        :disabled="disabled"
        class="rounded-md border border-sky-300 bg-sky-50 px-2 py-1 font-mono text-xs font-medium text-sky-800 transition-colors hover:bg-sky-100 disabled:opacity-50 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300 dark:hover:bg-sky-900/60"
        title="Cliquer pour retirer"
        @click="removeIp(ip)"
      >
        {{ ip }} ×
      </button>
      <button
        v-if="!disabled"
        type="button"
        class="ml-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 hover:underline dark:text-slate-400 dark:hover:text-slate-200"
        @click="clearAll"
      >
        Tout vider
      </button>
    </div>
    <p v-else class="mt-2 text-xs text-slate-500 dark:text-slate-400">
      Aucune restriction (toutes les adresses IP sont incluses).
    </p>

    <div v-if="!disabled" class="mt-2.5 flex flex-wrap items-center gap-1.5">
      <input
        v-model="input"
        type="text"
        placeholder="IP ou CIDR (ex. 203.0.113.10, 10.0.0.0/24)"
        class="input-surface h-7 w-72 max-w-full px-2 font-mono text-xs"
        @keydown.enter.prevent="addEntries"
      />
      <button
        type="button"
        class="h-7 rounded-md border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-white dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        @click="addEntries"
      >
        Ajouter
      </button>
    </div>

    <p v-if="inputErr" class="mt-2 text-xs text-red-600 dark:text-red-400">{{ inputErr }}</p>
    <p class="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
      Seul le trafic provenant de ces adresses IP / plages CIDR est pris en compte dans les métriques, la santé, les alertes, les consommateurs et l'explorateur (les autres IP sont ignorées).
    </p>
  </div>
</template>
