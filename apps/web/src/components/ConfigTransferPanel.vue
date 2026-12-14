<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref } from "vue";
import { admin } from "../lib/api";
import type { AdminConnection, ConfigExportFile, ConfigImportReport, ConfigSection } from "../types";

// Export / import de la configuration (sans secrets) : copie DEV → PROD ou sauvegarde.
const props = withDefaults(defineProps<{ connections?: AdminConnection[] }>(), { connections: () => [] });
const qc = useQueryClient();

const SECTIONS: { id: ConfigSection; label: string; hint: string }[] = [
  { id: "channels", label: "Canaux de notification", hint: "sans URL ni secret : créés suspendus" },
  { id: "thresholds", label: "Seuils & SLO", hint: "par connexion et par API" },
  { id: "rules", label: "Règles d'alerte", hint: "liées aux canaux par leur nom" },
  { id: "functionApps", label: "Function Apps", hint: "" },
  { id: "probes", label: "Sondes synthétiques", hint: "sans en-têtes (à ressaisir)" },
  { id: "maintenances", label: "Maintenances", hint: "seulement en cours ou à venir" },
  { id: "users", label: "Utilisateurs & rôles", hint: "écrase les rôles des comptes existants" },
];

// --- Export ---
const exporting = ref(false);
const exportError = ref("");
async function exportConfig() {
  exporting.value = true;
  exportError.value = "";
  try {
    const data = await admin.exportConfig();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `apim-monitor-config-${data.exportedAt.slice(0, 16).replace(/[:T]/g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {
    exportError.value = (e as Error).message;
  } finally {
    exporting.value = false;
  }
}

// --- Import ---
const file = ref<ConfigExportFile | null>(null);
const fileName = ref("");
const fileError = ref("");
const sections = reactive(new Set<ConfigSection>());
const connectionMap = reactive<Record<string, string>>({});
const preview = ref<ConfigImportReport | null>(null);
const result = ref<ConfigImportReport | null>(null);
const busy = ref<"preview" | "import" | null>(null);
const importError = ref("");

const counts = computed<Record<ConfigSection, number>>(() => {
  const f = file.value;
  return {
    channels: f?.channels?.length ?? 0,
    thresholds: (f?.thresholds ?? []).reduce((n, t) => n + (t.connection ? 1 : 0) + t.apis.length, 0),
    rules: f?.rules?.length ?? 0,
    functionApps: f?.functionApps?.length ?? 0,
    probes: f?.probes?.length ?? 0,
    maintenances: f?.maintenances?.length ?? 0,
    users: f?.users?.length ?? 0,
  };
});

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  reset();
  if (!f) return;
  fileName.value = f.name;
  try {
    const data = JSON.parse(await f.text()) as ConfigExportFile;
    if (data?.format !== "apim-monitor-config") throw new Error("Ce fichier n'est pas un export de configuration APIM Monitor.");
    file.value = data;
    // Par défaut : tout sauf les utilisateurs (écraser des rôles doit rester un choix explicite).
    for (const s of SECTIONS) if (s.id !== "users" && counts.value[s.id] > 0) sections.add(s.id);
    // Association par défaut : même identifiant, sinon même nom.
    for (const c of data.connections) {
      const same = props.connections.find((x) => x.id === c.id) ?? props.connections.find((x) => x.name === c.name);
      connectionMap[c.id] = same?.id ?? "";
    }
  } catch (err) {
    fileError.value = err instanceof SyntaxError ? "Fichier JSON illisible." : (err as Error).message;
  }
  input.value = "";
}

function reset() {
  file.value = null;
  fileName.value = "";
  fileError.value = "";
  sections.clear();
  for (const k of Object.keys(connectionMap)) delete connectionMap[k];
  preview.value = null;
  result.value = null;
  importError.value = "";
}

function toggle(id: ConfigSection) {
  if (sections.has(id)) sections.delete(id);
  else sections.add(id);
  preview.value = null; // l'aperçu ne correspond plus aux choix
}

async function run(dryRun: boolean) {
  if (!file.value) return;
  busy.value = dryRun ? "preview" : "import";
  importError.value = "";
  try {
    const report = await admin.importConfig({ config: file.value, sections: [...sections], connectionMap: { ...connectionMap }, dryRun });
    if (dryRun) {
      preview.value = report;
    } else {
      result.value = report;
      preview.value = null;
      await qc.invalidateQueries();
    }
  } catch (e) {
    importError.value = (e as Error).message;
  } finally {
    busy.value = null;
  }
}

const reportRows = (r: ConfigImportReport) =>
  SECTIONS.filter((s) => r.sections[s.id]).map((s) => ({ label: s.label, ...r.sections[s.id]! }));
</script>

<template>
  <section class="space-y-6">
    <div>
      <h2 class="flex items-center gap-2 text-base font-semibold text-slate-900 dark:text-white">
        Export / import de la configuration
        <HelpLink doc="administration" anchor="9-export--import-de-la-configuration" label="export / import" />
      </h2>
      <p class="text-xs text-slate-500 dark:text-slate-400">
        Copier la configuration d'un environnement à un autre (DEV → PROD) ou en garder une sauvegarde. Aucun secret n'est exporté.
      </p>
    </div>

    <!-- Export -->
    <div class="card-surface flex flex-wrap items-center justify-between gap-3 p-5">
      <div class="text-sm text-slate-700 dark:text-slate-300">
        <div class="font-semibold text-slate-900 dark:text-white">Exporter</div>
        Seuils, règles, canaux, Function Apps, sondes, maintenances à venir et utilisateurs, dans un fichier JSON.
        <div class="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Exclus : URL des webhooks, mots de passe, clés API, en-têtes d'authentification, en-têtes et paramètres d'URL des sondes, comptes démo.
        </div>
      </div>
      <button
        type="button"
        class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        :disabled="exporting"
        @click="exportConfig"
      >
        {{ exporting ? "Export…" : "Télécharger la configuration" }}
      </button>
      <p v-if="exportError" class="w-full text-xs text-red-600 dark:text-red-400">{{ exportError }}</p>
    </div>

    <!-- Import -->
    <div class="card-surface space-y-5 p-5">
      <div>
        <div class="text-sm font-semibold text-slate-900 dark:text-white">Importer</div>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Les éléments existants sont mis à jour (par nom, ou par e-mail pour les utilisateurs) : un même fichier peut être importé plusieurs fois.
        </p>
      </div>

      <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
        Fichier d'export (.json)
        <input type="file" accept="application/json,.json" class="mt-1 block w-full text-xs" @change="onFile" />
      </label>
      <p v-if="fileError" class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ fileError }}</p>

      <template v-if="file">
        <p class="text-xs text-slate-500 dark:text-slate-400">
          {{ fileName }} · exporté le {{ new Date(file.exportedAt).toLocaleString("fr-FR") }}
        </p>

        <fieldset>
          <legend class="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-200">Sections à importer</legend>
          <div class="grid gap-2 sm:grid-cols-2">
            <label
              v-for="s in SECTIONS"
              :key="s.id"
              class="flex items-start gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-800"
              :class="counts[s.id] ? '' : 'opacity-50'"
            >
              <input type="checkbox" :checked="sections.has(s.id)" :disabled="!counts[s.id]" class="mt-0.5" @change="toggle(s.id)" />
              <span>
                <span class="font-medium text-slate-800 dark:text-slate-200">{{ s.label }}</span>
                <span class="text-slate-500"> ({{ counts[s.id] }})</span>
                <span v-if="s.hint" class="block text-[11px] text-slate-500 dark:text-slate-400">{{ s.hint }}</span>
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset v-if="file.connections.length">
          <legend class="mb-2 text-xs font-semibold text-slate-800 dark:text-slate-200">Associer les connexions</legend>
          <div class="space-y-2">
            <label v-for="c in file.connections" :key="c.id" class="grid items-center gap-2 text-xs sm:grid-cols-[1fr_auto_1fr]">
              <span class="text-slate-700 dark:text-slate-300">{{ c.name }} <span class="text-slate-400">(fichier)</span></span>
              <span class="hidden text-slate-400 sm:block">→</span>
              <select v-model="connectionMap[c.id]" class="input-surface px-2 py-1.5 text-xs" @change="preview = null">
                <option value="">Ne pas importer</option>
                <option v-for="t in connections" :key="t.id" :value="t.id">{{ t.name }}</option>
              </select>
            </label>
          </div>
        </fieldset>

        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            :disabled="!sections.size || busy !== null"
            @click="run(true)"
          >
            {{ busy === "preview" ? "Analyse…" : "Aperçu (sans rien modifier)" }}
          </button>
          <button
            type="button"
            class="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            :disabled="!preview || busy !== null"
            :title="preview ? '' : 'Lancez d\'abord un aperçu'"
            @click="run(false)"
          >
            {{ busy === "import" ? "Import…" : "Importer" }}
          </button>
        </div>
        <p v-if="importError" class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ importError }}</p>
      </template>

      <div v-for="r in [result ?? preview].filter(Boolean) as ConfigImportReport[]" :key="String(r.dryRun)" class="space-y-3">
        <div
          class="rounded-lg px-3 py-2 text-xs font-medium"
          :class="r.dryRun ? 'bg-sky-50 text-sky-800 dark:bg-sky-950/50 dark:text-sky-300' : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'"
          role="status"
        >
          {{ r.dryRun ? "Aperçu : voici ce que ferait l'import (rien n'a été modifié)." : "Import terminé." }}
        </div>
        <table class="w-full text-left text-xs">
          <thead class="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <tr>
              <th class="py-1 font-medium">Section</th>
              <th class="py-1 text-right font-medium">Créés</th>
              <th class="py-1 text-right font-medium">Mis à jour</th>
              <th class="py-1 text-right font-medium">Ignorés</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr v-for="row in reportRows(r)" :key="row.label">
              <td class="py-1.5 text-slate-800 dark:text-slate-200">{{ row.label }}</td>
              <td class="py-1.5 text-right tabular-nums">{{ row.created }}</td>
              <td class="py-1.5 text-right tabular-nums">{{ row.updated }}</td>
              <td class="py-1.5 text-right tabular-nums" :class="row.skipped ? 'text-amber-700 dark:text-amber-400' : ''">{{ row.skipped }}</td>
            </tr>
          </tbody>
        </table>
        <ul v-if="r.warnings.length" class="list-disc space-y-0.5 pl-5 text-[11px] text-amber-800 dark:text-amber-300">
          <li v-for="(w, i) in r.warnings" :key="i">{{ w }}</li>
        </ul>
      </div>
    </div>
  </section>
</template>
