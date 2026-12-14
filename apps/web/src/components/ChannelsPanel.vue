<script setup lang="ts">
import HelpLink from "./ui/HelpLink.vue";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, reactive, ref } from "vue";
import { admin, api } from "../lib/api";
import { connectionId } from "../lib/connection";
import type {
  AdminConnection,
  AlertSchedule,
  Channel,
  ChannelInput,
  ChannelKind,
  FreshserviceCustomization,
  FreshservicePreviewInput,
  FsPriorityMap,
  SmtpSecurity,
  TeamsChannelConfig,
} from "../types";
import AlertScheduleConfig from "./AlertScheduleConfig.vue";
import ViewToggle from "../components/table/ViewToggle.vue";
import { useViewMode } from "../composables/useViewMode";
import FreshservicePreview from "./FreshservicePreview.vue";
import TeamsCardPreview from "./TeamsCardPreview.vue";

const props = withDefaults(defineProps<{ connections?: AdminConnection[] }>(), { connections: () => [] });

const qc = useQueryClient();
const list = useQuery({ queryKey: ["admin-channels"], queryFn: admin.channels, retry: false });
const logFilter = ref<"all" | "ok" | "error">("all");
const logChannelFilter = ref("");
const logView = useViewMode("channel-logs");
const logsQ = useQuery({
  queryKey: ["admin-channel-logs", logChannelFilter, logFilter],
  queryFn: () =>
    admin.channelLogs({
      channelId: logChannelFilter.value || undefined,
      status: logFilter.value,
      limit: 50,
    }),
  retry: false,
});

const knownQ = useQuery({
  queryKey: ["overview", connectionId, "7d"],
  queryFn: () => api.overview(connectionId.value, "7d"),
  enabled: computed(() => Boolean(connectionId.value)),
  retry: false,
});
const knownApis = computed(() =>
  (knownQ.data.value ?? [])
    .map((a) => a.apiId)
    .filter((id) => id !== "_unresolved")
    .sort(),
);

const connNameMap = computed(() => new Map(props.connections.map((c) => [c.id, c.name])));

const invalidate = () => {
  qc.invalidateQueries({ queryKey: ["admin-channels"] });
  qc.invalidateQueries({ queryKey: ["admin-channel-logs"] });
  qc.invalidateQueries({ queryKey: ["channels-summary"] });
};

const KIND_META: Record<
  ChannelKind,
  { label: string; short: string; desc: string; badge: string }
> = {
  teams: {
    label: "Microsoft Teams",
    short: "Teams",
    desc: "Carte Adaptive via Workflows",
    badge: "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
  },
  slack: {
    label: "Slack",
    short: "Slack",
    desc: "Incoming Webhook enrichi",
    badge: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  },
  discord: {
    label: "Discord",
    short: "Discord",
    desc: "Embeds colorés par gravité",
    badge: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800",
  },
  email: {
    label: "E-mail (SMTP)",
    short: "E-mail",
    desc: "Envoi direct HTML/texte TLS",
    badge: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  },
  pagerduty: {
    label: "PagerDuty",
    short: "PagerDuty",
    desc: "Events API v2 + auto-résolution",
    badge: "bg-lime-50 text-lime-800 border-lime-200 dark:bg-lime-950/60 dark:text-lime-300 dark:border-lime-800",
  },
  freshservice: {
    label: "Freshservice",
    short: "Freshservice",
    desc: "Tickets v2 ou Workflow Automator",
    badge: "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/60 dark:text-teal-300 dark:border-teal-800",
  },
  webhook: {
    label: "Webhook JSON",
    short: "Webhook",
    desc: "HTTP POST + Auth & HMAC-SHA256",
    badge: "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  },
};

const ALL_KINDS: ChannelKind[] = ["teams", "slack", "discord", "email", "pagerduty", "freshservice", "webhook"];

// Correspondance par défaut gravité → priorité / urgence / impact (identique à l'API).
function defaultFsPriority(): FsPriorityMap {
  return {
    down: { priority: 4, urgency: 3, impact: 3 },
    degraded: { priority: 3, urgency: 2, impact: 2 },
    info: { priority: 2, urgency: 1, impact: 1 },
  };
}
const FS_LEVELS: { key: keyof FsPriorityMap; label: string }[] = [
  { key: "down", label: "En panne" },
  { key: "degraded", label: "Dégradée" },
  { key: "info", label: "Règle « info »" },
];
const FS_PRIORITY_OPTS = [
  { v: 1, l: "Basse" },
  { v: 2, l: "Moyenne" },
  { v: 3, l: "Haute" },
  { v: 4, l: "Urgente" },
] as const;
const FS_SCALE_OPTS = FS_PRIORITY_OPTS.slice(0, 3);

const editing = ref<Channel | "new" | null>(null);
const formError = ref("");
const form = reactive({
  name: "",
  kind: "teams" as ChannelKind,
  url: "",
  minSeverity: "degraded" as ChannelInput["minSeverity"],
  enabled: true,
  notifyIncidents: true,
  notifyRecovery: true,
  notifyChanges: false,
  connectionFilter: [] as string[],
  apiFilter: [] as string[],
  schedule: null as AlertSchedule | null,
  groupThreshold: 3,
  // E-mail SMTP
  smtpHost: "",
  smtpPort: 587,
  smtpSecurity: "starttls" as SmtpSecurity,
  smtpUser: "",
  smtpPass: "",
  clearSmtpPass: false,
  emailFrom: "",
  emailToText: "",
  // PagerDuty
  routingKey: "",
  // Freshservice
  fsMode: "tickets_v2" as "tickets_v2" | "webhook",
  fsDomain: "",
  fsApiKey: "",
  fsClearApiKey: false,
  fsRequesterEmail: "",
  fsGroupId: "" as string | number,
  fsAutoResolve: true,
  fsTagsText: "",
  // Webhook sécurisé
  authHeaderName: "Authorization",
  authHeaderValue: "",
  clearAuthHeader: false,
  hmacSecret: "",
  clearHmacSecret: false,
  customHeadersText: "",
  // Personnalisation des tickets Freshservice
  fsSubject: "",
  fsIntro: "",
  fsPrio: defaultFsPriority(),
  fsType: "" as "" | "Incident" | "Service Request",
  fsCategory: "",
  fsSubCategory: "",
  fsItemCategory: "",
  fsDepartmentId: "" as string | number,
  fsWorkspaceId: "" as string | number,
  fsResponderId: "" as string | number,
  fsCustomFieldsText: "",
  // Personnalisation Teams
  teamsTitle: "",
  teamsHeader: "",
  teamsFooter: "",
  teamsMentionsText: "",
  teamsMentionOnRecovery: false,
});

// Variables utilisables dans le titre, l'en-tête et le pied de la carte Teams.
const TEAMS_VARS: { name: string; desc: string }[] = [
  { name: "titre", desc: "titre par défaut" },
  { name: "connexion", desc: "nom de la connexion" },
  { name: "api", desc: "API concernée" },
  { name: "gravite", desc: "en panne / dégradée / rétablie" },
  { name: "cause", desc: "erreurs 5xx, latence…" },
  { name: "evenement", desc: "Ouverture, Rétablissement…" },
  { name: "debut", desc: "date de début" },
  { name: "regle", desc: "nom de la règle" },
  { name: "mesure", desc: "valeur mesurée (règle)" },
  { name: "ressource", desc: "ressource modifiée (changement)" },
];

const MENTION_RE = /^(?:.{1,100}?\s*<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>|[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)$/;
const mentionLines = computed(() =>
  form.teamsMentionsText
    .split(/\r?\n|;/)
    .map((s) => s.trim())
    .filter(Boolean),
);
const invalidMentions = computed(() => mentionLines.value.filter((m) => !MENTION_RE.test(m)));

const teamsConfig = computed<TeamsChannelConfig>(() => ({
  titleTemplate: form.teamsTitle.trim() || null,
  headerText: form.teamsHeader.trim() || null,
  footerText: form.teamsFooter.trim() || null,
  mentions: mentionLines.value.filter((m) => MENTION_RE.test(m)),
  mentionOnRecovery: form.teamsMentionOnRecovery,
}));

const titleInput = ref<HTMLInputElement | null>(null);
function insertVar(name: string) {
  const el = titleInput.value;
  const token = `{${name}}`;
  if (!el) {
    form.teamsTitle += token;
    return;
  }
  const start = el.selectionStart ?? form.teamsTitle.length;
  const end = el.selectionEnd ?? start;
  form.teamsTitle = form.teamsTitle.slice(0, start) + token + form.teamsTitle.slice(end);
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(start + token.length, start + token.length);
  });
}

const results = ref<Record<string, { ok: boolean; message: string } | "running">>({});

function onSecurityChange() {
  if (form.smtpSecurity === "tls" && (form.smtpPort === 587 || form.smtpPort === 25)) form.smtpPort = 465;
  else if (form.smtpSecurity === "starttls" && (form.smtpPort === 465 || form.smtpPort === 25)) form.smtpPort = 587;
  else if (form.smtpSecurity === "none" && (form.smtpPort === 587 || form.smtpPort === 465)) form.smtpPort = 25;
}

function startEdit(c: Channel | "new") {
  editing.value = c;
  formError.value = "";
  if (c === "new") {
    Object.assign(form, {
      name: "",
      kind: "teams" as ChannelKind,
      url: "",
      minSeverity: "degraded" as ChannelInput["minSeverity"],
      enabled: true,
      notifyIncidents: true,
      notifyRecovery: true,
      notifyChanges: false,
      connectionFilter: [],
      apiFilter: [],
      schedule: null,
      groupThreshold: 3,
      smtpHost: "",
      smtpPort: 587,
      smtpSecurity: "starttls" as SmtpSecurity,
      smtpUser: "",
      smtpPass: "",
      clearSmtpPass: false,
      emailFrom: "",
      emailToText: "",
      routingKey: "",
      fsMode: "tickets_v2",
      fsDomain: "",
      fsApiKey: "",
      fsClearApiKey: false,
      fsRequesterEmail: "",
      fsGroupId: "",
      fsAutoResolve: true,
      fsTagsText: "",
      authHeaderName: "Authorization",
      authHeaderValue: "",
      clearAuthHeader: false,
      hmacSecret: "",
      clearHmacSecret: false,
      customHeadersText: "",
      teamsTitle: "",
      teamsHeader: "",
      teamsFooter: "",
      teamsMentionsText: "",
      teamsMentionOnRecovery: false,
      fsSubject: "",
      fsIntro: "",
      fsPrio: defaultFsPriority(),
      fsType: "",
      fsCategory: "",
      fsSubCategory: "",
      fsItemCategory: "",
      fsDepartmentId: "",
      fsWorkspaceId: "",
      fsResponderId: "",
      fsCustomFieldsText: "",
    });
  } else {
    const tc = c.teamsConfig;
    const ec = c.emailConfig;
    const fc = c.freshserviceConfig;
    const wc = c.webhookConfig;
    Object.assign(form, {
      name: c.name,
      kind: c.kind,
      url: "",
      minSeverity: c.minSeverity,
      enabled: c.enabled,
      notifyIncidents: c.notifyIncidents,
      notifyRecovery: c.notifyRecovery,
      notifyChanges: c.notifyChanges,
      connectionFilter: [...(c.connectionFilter ?? [])],
      apiFilter: [...(c.apiFilter ?? [])],
      schedule: c.schedule ? { ...c.schedule, days: [...c.schedule.days] } : null,
      groupThreshold: c.groupThreshold ?? 3,
      smtpHost: ec?.smtpHost ?? "",
      smtpPort: ec?.smtpPort ?? 587,
      smtpSecurity: ec?.smtpSecurity ?? "starttls",
      smtpUser: ec?.smtpUser ?? "",
      smtpPass: "",
      clearSmtpPass: false,
      emailFrom: ec?.from ?? "",
      emailToText: (ec?.to ?? []).join(", "),
      routingKey: "",
      fsMode: fc?.mode ?? "tickets_v2",
      fsDomain: fc?.domain ?? "",
      fsApiKey: "",
      fsClearApiKey: false,
      fsRequesterEmail: fc?.requesterEmail ?? "",
      fsGroupId: fc?.groupId ? String(fc.groupId) : "",
      fsAutoResolve: fc?.autoResolve ?? true,
      fsTagsText: (fc?.tags ?? []).join(", "),
      authHeaderName: wc?.authHeaderName ?? "Authorization",
      authHeaderValue: "",
      clearAuthHeader: false,
      hmacSecret: "",
      clearHmacSecret: false,
      customHeadersText: wc?.customHeaders
        ? Object.entries(wc.customHeaders)
            .map(([k, v]) => `${k}: ${v}`)
            .join("\n")
        : "",
      teamsTitle: tc?.titleTemplate ?? "",
      teamsHeader: tc?.headerText ?? "",
      teamsFooter: tc?.footerText ?? "",
      teamsMentionsText: (tc?.mentions ?? []).join("\n"),
      teamsMentionOnRecovery: tc?.mentionOnRecovery ?? false,
      fsSubject: fc?.subjectTemplate ?? "",
      fsIntro: fc?.descriptionIntro ?? "",
      fsPrio: fc?.priorityMap ? JSON.parse(JSON.stringify(fc.priorityMap)) : defaultFsPriority(),
      fsType: fc?.ticketType ?? "",
      fsCategory: fc?.category ?? "",
      fsSubCategory: fc?.subCategory ?? "",
      fsItemCategory: fc?.itemCategory ?? "",
      fsDepartmentId: fc?.departmentId ? String(fc.departmentId) : "",
      fsWorkspaceId: fc?.workspaceId ? String(fc.workspaceId) : "",
      fsResponderId: fc?.responderId ? String(fc.responderId) : "",
      fsCustomFieldsText: Object.entries(fc?.customFields ?? {})
        .map(([k, v]) => `${k} = ${v}`)
        .join("\n"),
    });
  }
}

function parseCustomHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) {
      throw new Error(`En-tête personnalisé invalide (« ${trimmed} »). Format attendu : Cle: Valeur`);
    }
    const k = trimmed.slice(0, idx).trim();
    const v = trimmed.slice(idx + 1).trim();
    if (!k || !v) throw new Error(`En-tête personnalisé incomplet (« ${trimmed} »)`);
    out[k] = v;
  }
  return out;
}

// Champs personnalisés Freshservice : une ligne « nom = valeur ».
const FS_FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const fsCustomFields = computed(() => {
  const fields: Record<string, string> = {};
  const errors: string[] = [];
  for (const line of form.fsCustomFieldsText.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const idx = t.indexOf("=");
    const k = idx > 0 ? t.slice(0, idx).trim() : "";
    if (!FS_FIELD_KEY_RE.test(k)) {
      errors.push(t);
      continue;
    }
    fields[k] = t.slice(idx + 1).trim();
  }
  if (Object.keys(fields).length > 30) errors.push("30 champs maximum");
  return { fields, errors };
});

// Les champs <input type="number"> renvoient un nombre via v-model (ou "" s'ils sont vides) :
// on accepte les deux pour ne jamais appeler .trim() sur un nombre (plantage du rendu → page blanche).
const optNum = (v: string | number | null | undefined) => {
  const s = String(v ?? "").trim();
  const n = Number(s);
  return s && Number.isSafeInteger(n) && n > 0 ? n : null;
};

const fsCustomization = computed<FreshserviceCustomization>(() => ({
  subjectTemplate: form.fsSubject.trim() || null,
  descriptionIntro: form.fsIntro.trim() || null,
  priorityMap: form.fsPrio,
  ticketType: form.fsType || null,
  category: form.fsCategory.trim() || null,
  subCategory: form.fsSubCategory.trim() || null,
  itemCategory: form.fsItemCategory.trim() || null,
  departmentId: optNum(form.fsDepartmentId),
  workspaceId: optNum(form.fsWorkspaceId),
  responderId: optNum(form.fsResponderId),
  customFields: fsCustomFields.value.fields,
}));

const fsPreviewInput = computed<FreshservicePreviewInput>(() => ({
  mode: form.fsMode,
  domain: form.fsDomain.trim() || null,
  requesterEmail: form.fsRequesterEmail.trim() || null,
  groupId: optNum(form.fsGroupId),
  tags: form.fsTagsText
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean),
  ...fsCustomization.value,
}));

const fsSubjectInput = ref<HTMLInputElement | null>(null);
function insertFsVar(name: string) {
  const el = fsSubjectInput.value;
  const token = `{${name}}`;
  const start = el?.selectionStart ?? form.fsSubject.length;
  const end = el?.selectionEnd ?? start;
  form.fsSubject = form.fsSubject.slice(0, start) + token + form.fsSubject.slice(end);
  requestAnimationFrame(() => {
    el?.focus();
    el?.setSelectionRange(start + token.length, start + token.length);
  });
}

const save = useMutation({
  mutationFn: () => {
    const input: ChannelInput = {
      name: form.name.trim(),
      kind: form.kind,
      minSeverity: form.minSeverity,
      enabled: form.enabled,
      notifyIncidents: form.notifyIncidents,
      notifyRecovery: form.notifyRecovery,
      notifyChanges: form.kind === "pagerduty" || form.kind === "freshservice" ? false : form.notifyChanges,
      connectionFilter: form.connectionFilter,
      apiFilter: form.apiFilter,
      schedule: form.schedule?.enabled ? form.schedule : null,
      groupThreshold: Number(form.groupThreshold),
    };

    if (form.kind === "email") {
      const to = form.emailToText
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      input.email = {
        smtpHost: form.smtpHost.trim(),
        smtpPort: Number(form.smtpPort),
        smtpSecurity: form.smtpSecurity,
        smtpUser: form.smtpUser.trim() || null,
        smtpPass: form.smtpPass || undefined,
        clearSmtpPass: form.clearSmtpPass,
        from: form.emailFrom.trim(),
        to,
      };
    } else if (form.kind === "pagerduty") {
      input.pagerduty = {
        routingKey: form.routingKey.trim() || undefined,
      };
    } else if (form.kind === "freshservice") {
      if (form.fsMode === "webhook" && form.url.trim()) {
        input.url = form.url.trim();
      }
      const tags = form.fsTagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const gid = optNum(form.fsGroupId);
      if (fsCustomFields.value.errors.length) {
        throw new Error(`Champ personnalisé invalide : « ${fsCustomFields.value.errors[0]} » (format : nom = valeur)`);
      }
      input.freshservice = {
        ...fsCustomization.value,
        mode: form.fsMode,
        domain: form.fsDomain.trim() || null,
        apiKey: form.fsApiKey.trim() || undefined,
        clearApiKey: form.fsClearApiKey,
        requesterEmail: form.fsRequesterEmail.trim() || null,
        groupId: gid && Number.isFinite(gid) ? gid : null,
        autoResolve: form.fsAutoResolve,
        tags,
      };
    } else {
      if (form.url.trim()) input.url = form.url.trim();
      if (form.kind === "teams") {
        if (invalidMentions.value.length) {
          throw new Error(`Mention invalide : « ${invalidMentions.value[0]} » (attendu : e-mail ou « Nom <e-mail> »)`);
        }
        input.teams = teamsConfig.value;
      }
      if (form.kind === "webhook") {
        input.webhook = {
          authHeaderName: form.authHeaderName.trim() || null,
          authHeaderValue: form.authHeaderValue.trim() || undefined,
          clearAuthHeader: form.clearAuthHeader,
          hmacSecret: form.hmacSecret.trim() || undefined,
          clearHmacSecret: form.clearHmacSecret,
          customHeaders: parseCustomHeaders(form.customHeadersText),
        };
      }
    }

    return editing.value && editing.value !== "new"
      ? admin.updateChannel(editing.value.id, input)
      : admin.createChannel(input);
  },
  onSuccess: async (saved) => {
    editing.value = null;
    formError.value = "";
    await invalidate();
    await test(saved.id);
  },
  onError: (e) => (formError.value = e.message),
});

// Suspendre / réactiver sans perdre la configuration.
const toggling = ref<string | null>(null);
async function toggleEnabled(c: Channel) {
  toggling.value = c.id;
  try {
    await admin.setChannelEnabled(c.id, !c.enabled);
    await invalidate();
  } catch (e) {
    alert((e as Error).message);
  } finally {
    toggling.value = null;
  }
}

const remove = useMutation({ mutationFn: (id: string) => admin.removeChannel(id), onSuccess: invalidate });
function confirmRemove(c: Channel) {
  if (confirm(`Supprimer le canal « ${c.name} » ?`)) remove.mutate(c.id);
}

async function test(id: string) {
  results.value[id] = "running";
  try {
    results.value[id] = await admin.testChannel(id);
  } catch (e) {
    results.value[id] = { ok: false, message: (e as Error).message };
  }
  invalidate();
}

function done(id: string) {
  const r = results.value[id];
  return r && r !== "running" ? r : undefined;
}

// Regroupement des alertes : Teams, Slack, Discord, e-mail et Freshservice (API Tickets).
// PagerDuty regroupe déjà de son côté ; un webhook générique attend un événement par incident.
const supportsGrouping = computed(
  () =>
    form.kind === "teams" ||
    form.kind === "slack" ||
    form.kind === "discord" ||
    form.kind === "email" ||
    (form.kind === "freshservice" && form.fsMode === "tickets_v2"),
);
const channelGroups = (c: Channel) =>
  c.groupThreshold >= 2 &&
  (["teams", "slack", "discord", "email"].includes(c.kind) || (c.kind === "freshservice" && c.freshserviceConfig?.mode === "tickets_v2"));

const isWebhookUrlKind = computed(() =>
  form.kind === "teams" ||
  form.kind === "slack" ||
  form.kind === "discord" ||
  form.kind === "webhook" ||
  (form.kind === "freshservice" && form.fsMode === "webhook"),
);
const urlRequired = computed(() => {
  if (!isWebhookUrlKind.value) return false;
  if (editing.value === "new") return true;
  return editing.value ? !editing.value.hasUrl : true;
});
const urlPlaceholder = computed(() => {
  if (!urlRequired.value) return "•••••••• (inchangée si vide)";
  if (form.kind === "slack") return "https://hooks.slack.com/services/…";
  if (form.kind === "discord") return "https://discord.com/api/webhooks/…";
  if (form.kind === "freshservice") return "https://entreprise.freshservice.com/…";
  if (form.kind === "webhook") return "https://api.exemple.com/webhooks/apim";
  return "https://…logic.azure.com/workflows/…";
});

const fmtDate = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const field = "input-surface mt-1 w-full px-2.5 py-1.5 text-sm";
</script>

<template>
  <section class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="text-base font-semibold text-slate-900 dark:text-white">
          Canaux de notification (Teams, Slack, Discord, E-mail, PagerDuty, Webhook)
          <HelpLink doc="administration" anchor="6-canaux-de-notification" label="canaux de notification" />
        </h2>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          Routage multi-canaux par connexion, API, gravité et type d'événement (incident, rétablissement, changement).
        </p>
      </div>
      <button
        v-if="!editing"
        type="button"
        class="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-sky-500"
        @click="startEdit('new')"
      >
        Ajouter un canal
      </button>
    </div>

    <!-- Formulaire création / édition -->
    <form v-if="editing" class="card-surface space-y-5 p-5" @submit.prevent="save.mutate()">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold text-slate-900 dark:text-white">
          {{ editing === "new" ? "Nouveau canal de notification" : `Modifier « ${editing.name} »` }}
        </h3>
      </div>

      <!-- Sélecteur visuel de type -->
      <div>
        <div class="mb-2 text-xs font-medium text-slate-700 dark:text-slate-300">Type de canal</div>
        <div class="grid gap-2 sm:grid-cols-3 lg:grid-cols-7">
          <button
            v-for="k in ALL_KINDS"
            :key="k"
            type="button"
            class="rounded-xl border p-2.5 text-left transition-all"
            :class="
              form.kind === k
                ? 'border-sky-500 bg-sky-50/70 ring-1 ring-sky-500 dark:border-sky-400 dark:bg-sky-950/40'
                : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
            "
            @click="form.kind = k"
          >
            <div class="text-xs font-semibold text-slate-900 dark:text-white">{{ KIND_META[k].label }}</div>
            <div class="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{{ KIND_META[k].desc }}</div>
          </button>
        </div>
      </div>

      <div class="grid gap-4" :class="supportsGrouping ? 'sm:grid-cols-3' : 'sm:grid-cols-2'">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Nom du canal
          <input v-model="form.name" required maxlength="60" placeholder="Ex : Astreinte API Prod" :class="field" />
        </label>
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Gravité minimale
          <select v-model="form.minSeverity" :class="field">
            <option value="degraded">Dégradée (tout incident)</option>
            <option value="down">En panne uniquement</option>
          </select>
        </label>
        <label v-if="supportsGrouping" class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          Regroupement des alertes
          <HelpLink doc="alertes" anchor="5-regroupement-des-alertes-anti-tempête" label="regroupement des alertes" />
          <select v-model.number="form.groupThreshold" :class="field">
            <option :value="0">Désactivé (un message par API)</option>
            <option :value="2">À partir de 2 API simultanées</option>
            <option :value="3">À partir de 3 API simultanées</option>
            <option :value="5">À partir de 5 API simultanées</option>
            <option :value="10">À partir de 10 API simultanées</option>
          </select>
          <span class="mt-1 block text-[11px] font-normal text-slate-500 dark:text-slate-400">
            {{
              form.kind === "freshservice"
                ? "Un seul ticket pour les API touchées en même temps, résolu au rétablissement de la dernière."
                : "Un seul message quand plusieurs API tombent en même temps (backend commun, réseau…)."
            }}
          </span>
        </label>
      </div>

      <!-- Champs Webhook (Teams / Slack / Discord / Webhook) -->
      <template v-if="isWebhookUrlKind">
        <label class="block text-sm font-medium text-slate-700 dark:text-slate-300">
          URL du webhook
          <input
            v-model="form.url"
            type="password"
            autocomplete="off"
            :required="urlRequired"
            :placeholder="urlPlaceholder"
            :class="[field, 'font-mono']"
          />
        </label>
        <p class="text-xs text-slate-500 dark:text-slate-400">
          <template v-if="form.kind === 'teams'">
            Dans Teams : canal → <strong>Workflows</strong> → « Publier dans un canal lorsqu'une demande de webhook est reçue ». Domaines Microsoft HTTPS uniquement.
          </template>
          <template v-else-if="form.kind === 'slack'">
            Slack Incoming Webhook HTTPS (<code>hooks.slack.com</code>). Envoie le résumé + attachments colorés.
          </template>
          <template v-else-if="form.kind === 'discord'">
            Paramètres du salon Discord → Intégrations → Webhooks (<code>https://discord.com/api/webhooks/…</code>). Envoie un Embed riche.
          </template>
          <template v-else-if="form.kind === 'freshservice'">
            Webhook Workflow Automator ou Alert Management Freshservice : reçoit un JSON plat (<code>subject</code>, <code>priority_num</code>, <code>dedup_key</code>, <code>runbook_url</code>) prêt à mapper.
          </template>
          <template v-else>
            Endpoint HTTPS public (protection anti-SSRF active : IP privées et hôtes locaux refusés). Reçoit un payload JSON structuré.
          </template>
        </p>

        <!-- Personnalisation de la carte Teams + aperçu -->
        <div v-if="form.kind === 'teams'" class="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div class="mb-3">
            <div class="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
              Personnalisation du message
              <HelpLink doc="administration" anchor="teams--personnalisation-du-message" label="personnalisation Teams" />
            </div>
            <p class="text-[11px] text-slate-500 dark:text-slate-400">Laissez vide pour garder le message par défaut. S'applique aux incidents, règles, changements et tests.</p>
          </div>
          <div class="grid gap-5 lg:grid-cols-2">
            <div class="space-y-3">
              <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Titre
                <input
                  ref="titleInput"
                  v-model="form.teamsTitle"
                  maxlength="200"
                  placeholder="Ex : [{connexion}] {titre}"
                  :class="[field, 'text-xs']"
                />
              </label>
              <div>
                <div class="mb-1 text-[11px] text-slate-500 dark:text-slate-400">Variables (cliquer pour insérer dans le titre) :</div>
                <div class="flex flex-wrap gap-1">
                  <button
                    v-for="v in TEAMS_VARS"
                    :key="v.name"
                    type="button"
                    class="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:border-sky-400 hover:text-sky-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-sky-300"
                    :title="v.desc"
                    @click="insertVar(v.name)"
                  >
                    {{ "{" + v.name + "}" }}
                  </button>
                </div>
              </div>
              <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Texte d'en-tête <span class="font-normal text-slate-400">(sous le titre, variables acceptées)</span>
                <textarea v-model="form.teamsHeader" rows="2" maxlength="1000" placeholder="Ex : Merci de prendre en charge sous 15 min." :class="[field, 'text-xs']" />
              </label>
              <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Texte de pied <span class="font-normal text-slate-400">(en bas, en petit)</span>
                <textarea v-model="form.teamsFooter" rows="2" maxlength="1000" placeholder="Ex : Astreinte : 01 23 45 67 89" :class="[field, 'text-xs']" />
              </label>
              <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Mentions @ <span class="font-normal text-slate-400">(1 par ligne : e-mail ou « Nom &lt;e-mail&gt; », 20 max)</span>
                <textarea
                  v-model="form.teamsMentionsText"
                  rows="2"
                  placeholder="alice@contoso.com&#10;Bob Martin <bob@contoso.com>"
                  :class="[field, 'font-mono text-xs']"
                  :aria-invalid="invalidMentions.length > 0"
                />
                <span v-if="invalidMentions.length" class="mt-1 block text-[11px] font-normal text-red-600 dark:text-red-400">
                  Format invalide : {{ invalidMentions.join(", ") }}
                </span>
                <span v-else class="mt-1 block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                  Les personnes mentionnées reçoivent une notification Teams. Elles doivent être membres du canal.
                </span>
              </label>
              <label class="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                <input v-model="form.teamsMentionOnRecovery" type="checkbox" />
                Mentionner aussi sur les rétablissements et changements
              </label>
            </div>
            <TeamsCardPreview :config="teamsConfig" />
          </div>
        </div>

        <!-- Options complémentaires Freshservice en mode Webhook -->
        <div v-if="form.kind === 'freshservice'" class="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">Mode d'intégration Freshservice</span>
            <div class="inline-flex overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700">
              <button
                type="button"
                class="px-2.5 py-1 text-xs font-medium"
                :class="form.fsMode === 'tickets_v2' ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'"
                @click="form.fsMode = 'tickets_v2'"
              >
                API Tickets v2 (recommandé)
              </button>
              <button
                type="button"
                class="px-2.5 py-1 text-xs font-medium"
                :class="form.fsMode === 'webhook' ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'"
                @click="form.fsMode = 'webhook'"
              >
                Webhook Workflow Automator
              </button>
            </div>
          </div>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Clé API Freshservice (optionnel pour Basic Auth)
            <input
              v-model="form.fsApiKey"
              type="password"
              autocomplete="off"
              :placeholder="editing !== 'new' && editing?.hasSecret ? '•••••••• (enregistrée)' : 'Clé API agent Freshservice'"
              :class="[field, 'font-mono text-xs']"
            />
          </label>
        </div>

        <!-- Sécurité & En-têtes pour Webhook générique -->
        <div v-if="form.kind === 'webhook'" class="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div class="text-xs font-semibold text-slate-800 dark:text-slate-200">Sécurité & en-têtes HTTP (optionnel)</div>
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Nom de l'en-tête d'authentification
              <input v-model="form.authHeaderName" placeholder="Authorization" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Valeur du jeton / clé API
              <input
                v-model="form.authHeaderValue"
                type="password"
                autocomplete="off"
                :placeholder="editing !== 'new' && editing?.webhookConfig?.hasAuthHeader ? '•••••••• (enregistrée)' : 'Bearer … ou clé secrète'"
                :class="[field, 'font-mono text-xs']"
              />
              <label v-if="editing !== 'new' && editing?.webhookConfig?.hasAuthHeader" class="mt-1 flex items-center gap-1.5 text-[11px] font-normal text-slate-500">
                <input v-model="form.clearAuthHeader" type="checkbox" /> Effacer l'en-tête d'authentification enregistré
              </label>
            </label>
          </div>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Secret de signature HMAC-SHA256
            <input
              v-model="form.hmacSecret"
              type="password"
              autocomplete="off"
              :placeholder="editing !== 'new' && editing?.webhookConfig?.hasHmacSecret ? '•••••••• (enregistré)' : 'Clé secrète pour signer X-APIM-Monitor-Signature'"
              :class="[field, 'font-mono text-xs']"
            />
            <span class="mt-1 block text-[11px] font-normal text-slate-500 dark:text-slate-400">
              Envoie <code>X-APIM-Monitor-Timestamp</code> et <code>X-APIM-Monitor-Signature: sha256=&lt;hmac("${ts}.${body}")&gt;</code>.
            </span>
            <label v-if="editing !== 'new' && editing?.webhookConfig?.hasHmacSecret" class="mt-1 flex items-center gap-1.5 text-[11px] font-normal text-slate-500">
              <input v-model="form.clearHmacSecret" type="checkbox" /> Effacer le secret HMAC enregistré
            </label>
          </label>
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            En-têtes HTTP personnalisés <span class="font-normal text-slate-400">(1 par ligne : Clé: Valeur)</span>
            <textarea
              v-model="form.customHeadersText"
              rows="2"
              placeholder="X-Source: apim-monitor&#10;X-Environment: prod"
              :class="[field, 'font-mono text-xs']"
            />
          </label>
        </div>
      </template>

      <!-- Champs E-mail SMTP -->
      <template v-else-if="form.kind === 'email'">
        <div class="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div class="grid gap-3 sm:grid-cols-4">
            <label class="block text-xs font-medium text-slate-700 sm:col-span-2 dark:text-slate-300">
              Serveur SMTP
              <input v-model="form.smtpHost" required placeholder="smtp.office365.com" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Sécurité
              <select v-model="form.smtpSecurity" :class="[field, 'text-xs']" @change="onSecurityChange">
                <option value="starttls">STARTTLS (587)</option>
                <option value="tls">TLS implicite (465)</option>
                <option value="none">Sans chiffrement (25)</option>
              </select>
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Port
              <input v-model.number="form.smtpPort" type="number" min="1" max="65535" required :class="[field, 'font-mono text-xs']" />
            </label>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Adresse expéditeur (From)
              <input v-model="form.emailFrom" type="email" required placeholder="apim-alerts@entreprise.fr" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Destinataires (séparés par virgule ou retour à la ligne)
              <input v-model="form.emailToText" required placeholder="astreinte@entreprise.fr, ops@entreprise.fr" :class="[field, 'font-mono text-xs']" />
            </label>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Utilisateur SMTP <span class="font-normal text-slate-400">(optionnel)</span>
              <input v-model="form.smtpUser" autocomplete="off" placeholder="noreply@entreprise.fr" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Mot de passe SMTP <span class="font-normal text-slate-400">(chiffré AES-256)</span>
              <input
                v-model="form.smtpPass"
                type="password"
                autocomplete="off"
                :placeholder="editing !== 'new' && editing?.hasSecret ? '•••••••• (enregistré)' : 'Mot de passe ou app password'"
                :class="[field, 'font-mono text-xs']"
              />
              <label v-if="editing !== 'new' && editing?.hasSecret" class="mt-1 flex items-center gap-1.5 text-[11px] font-normal text-slate-500">
                <input v-model="form.clearSmtpPass" type="checkbox" /> Effacer le mot de passe SMTP enregistré
              </label>
            </label>
          </div>
        </div>
      </template>

      <!-- Champs PagerDuty -->
      <template v-else-if="form.kind === 'pagerduty'">
        <div class="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
            Clé d'intégration PagerDuty (Events API v2 Routing Key)
            <input
              v-model="form.routingKey"
              type="password"
              autocomplete="off"
              :required="editing === 'new' || !editing?.hasSecret"
              :placeholder="editing !== 'new' && editing?.hasSecret ? '•••••••• (enregistrée)' : '32 caractères hexadécimaux (Service → Integrations → Events API v2)'"
              :class="[field, 'font-mono text-xs']"
            />
          </label>
          <p class="text-[11px] text-slate-500 dark:text-slate-400">
            Utilise une <code>dedup_key</code> par API/règle : les incidents ouverts déclenchent une alerte PagerDuty et leur rétablissement la résout automatiquement.
          </p>
        </div>
      </template>

      <!-- Champs Freshservice API Tickets v2 -->
      <template v-else-if="form.kind === 'freshservice'">
        <div class="space-y-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs font-semibold text-slate-800 dark:text-slate-200">Mode d'intégration Freshservice</span>
            <div class="inline-flex overflow-hidden rounded-lg border border-slate-300 dark:border-slate-700">
              <button
                type="button"
                class="px-2.5 py-1 text-xs font-medium"
                :class="form.fsMode === 'tickets_v2' ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'"
                @click="form.fsMode = 'tickets_v2'"
              >
                API Tickets v2 (recommandé)
              </button>
              <button
                type="button"
                class="px-2.5 py-1 text-xs font-medium"
                :class="form.fsMode === 'webhook' ? 'bg-sky-600 text-white' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'"
                @click="form.fsMode = 'webhook'"
              >
                Webhook Workflow Automator
              </button>
            </div>
          </div>

          <div class="grid gap-3 sm:grid-cols-2">
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Domaine Freshservice
              <input v-model="form.fsDomain" required placeholder="entreprise.freshservice.com" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Clé API Freshservice (chiffrée AES-256)
              <input
                v-model="form.fsApiKey"
                type="password"
                autocomplete="off"
                :required="editing === 'new' || !editing?.hasSecret"
                :placeholder="editing !== 'new' && editing?.hasSecret ? '•••••••• (enregistrée)' : 'Profil Freshservice → Clé API'"
                :class="[field, 'font-mono text-xs']"
              />
            </label>
          </div>

          <div class="grid gap-3 sm:grid-cols-3">
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              E-mail du demandeur (Requester)
              <input v-model="form.fsRequesterEmail" type="email" required placeholder="apim-monitor@entreprise.fr" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              ID du groupe (optionnel)
              <input v-model="form.fsGroupId" type="number" min="1" placeholder="Ex : 2400012345" :class="[field, 'font-mono text-xs']" />
            </label>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Tags (séparés par virgule)
              <input v-model="form.fsTagsText" placeholder="api, prod, azure" :class="[field, 'font-mono text-xs']" />
            </label>
          </div>

          <label class="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input v-model="form.fsAutoResolve" type="checkbox" />
            Ajouter une note et passer automatiquement le ticket en statut <strong>Résolu (4)</strong> au rétablissement
          </label>
        </div>
      </template>

      <!-- Personnalisation des tickets Freshservice + aperçu (les deux modes) -->
      <div v-if="form.kind === 'freshservice'" class="rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
        <div class="mb-3">
          <div class="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-200">
            Personnalisation du ticket
            <HelpLink doc="administration" anchor="freshservice--personnalisation-du-ticket" label="personnalisation Freshservice" />
          </div>
          <p class="text-[11px] text-slate-500 dark:text-slate-400">Laissez vide pour garder les valeurs par défaut. S'applique aux incidents et aux règles.</p>
        </div>
        <div class="grid gap-5 lg:grid-cols-2">
          <div class="space-y-4">
            <!-- 1. Objet & description -->
            <div class="space-y-2">
              <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Objet du ticket
                <input ref="fsSubjectInput" v-model="form.fsSubject" maxlength="250" placeholder="Ex : [{gravite}] {api} — {cause}" :class="[field, 'text-xs']" />
              </label>
              <div class="flex flex-wrap gap-1">
                <button
                  v-for="v in TEAMS_VARS"
                  :key="v.name"
                  type="button"
                  class="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:border-sky-400 hover:text-sky-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-sky-300"
                  :title="v.desc"
                  @click="insertFsVar(v.name)"
                >
                  {{ "{" + v.name + "}" }}
                </button>
              </div>
              <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Introduction de la description <span class="font-normal text-slate-400">(en tête du ticket, variables acceptées)</span>
                <textarea v-model="form.fsIntro" rows="2" maxlength="2000" placeholder="Ex : Ticket créé automatiquement. Prise en charge N2 sous 30 min." :class="[field, 'text-xs']" />
              </label>
            </div>

            <!-- 2. Priorités -->
            <fieldset>
              <legend class="mb-1 text-xs font-medium text-slate-700 dark:text-slate-300">Priorité selon la gravité</legend>
              <table class="w-full text-xs">
                <thead class="text-[11px] text-slate-500 dark:text-slate-400">
                  <tr>
                    <th class="py-1 text-left font-medium">Gravité</th>
                    <th class="py-1 text-left font-medium">Priorité</th>
                    <th class="py-1 text-left font-medium">Urgence</th>
                    <th class="py-1 text-left font-medium">Impact</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="lv in FS_LEVELS" :key="lv.key">
                    <td class="py-1 pr-2 text-slate-700 dark:text-slate-300">{{ lv.label }}</td>
                    <td class="py-1 pr-1">
                      <select v-model.number="form.fsPrio[lv.key].priority" :aria-label="`Priorité ${lv.label}`" class="input-surface w-full px-1.5 py-1 text-xs">
                        <option v-for="o in FS_PRIORITY_OPTS" :key="o.v" :value="o.v">{{ o.l }}</option>
                      </select>
                    </td>
                    <td class="py-1 pr-1">
                      <select v-model.number="form.fsPrio[lv.key].urgency" :aria-label="`Urgence ${lv.label}`" class="input-surface w-full px-1.5 py-1 text-xs">
                        <option v-for="o in FS_SCALE_OPTS" :key="o.v" :value="o.v">{{ o.l }}</option>
                      </select>
                    </td>
                    <td class="py-1">
                      <select v-model.number="form.fsPrio[lv.key].impact" :aria-label="`Impact ${lv.label}`" class="input-surface w-full px-1.5 py-1 text-xs">
                        <option v-for="o in FS_SCALE_OPTS" :key="o.v" :value="o.v">{{ o.l }}</option>
                      </select>
                    </td>
                  </tr>
                </tbody>
              </table>
              <p class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Les tickets de test restent en priorité basse.</p>
            </fieldset>

            <!-- 3. Classification -->
            <fieldset class="space-y-2">
              <legend class="mb-1 text-xs font-medium text-slate-700 dark:text-slate-300">Classification</legend>
              <div class="grid gap-2 sm:grid-cols-2">
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  Type
                  <select v-model="form.fsType" :class="[field, 'text-xs']">
                    <option value="">Par défaut (Freshservice)</option>
                    <option value="Incident">Incident</option>
                    <option value="Service Request">Service Request</option>
                  </select>
                </label>
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  Catégorie
                  <input v-model="form.fsCategory" maxlength="255" placeholder="Ex : Applications" :class="[field, 'text-xs']" />
                </label>
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  Sous-catégorie
                  <input v-model="form.fsSubCategory" maxlength="255" :class="[field, 'text-xs']" />
                </label>
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  Élément
                  <input v-model="form.fsItemCategory" maxlength="255" :class="[field, 'text-xs']" />
                </label>
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  ID département
                  <input v-model="form.fsDepartmentId" type="number" min="1" :class="[field, 'font-mono text-xs']" />
                </label>
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  ID agent assigné
                  <input v-model="form.fsResponderId" type="number" min="1" :class="[field, 'font-mono text-xs']" />
                </label>
                <label class="block text-[11px] text-slate-600 dark:text-slate-400">
                  ID espace de travail <span class="text-slate-400">(multi-espaces uniquement)</span>
                  <input v-model="form.fsWorkspaceId" type="number" min="1" :class="[field, 'font-mono text-xs']" />
                </label>
              </div>
              <p class="text-[11px] text-slate-500 dark:text-slate-400">Les catégories doivent correspondre exactement aux valeurs définies dans Freshservice.</p>
            </fieldset>

            <!-- 4. Champs personnalisés -->
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Champs personnalisés <span class="font-normal text-slate-400">(1 par ligne : nom = valeur)</span>
              <textarea
                v-model="form.fsCustomFieldsText"
                rows="3"
                placeholder="environnement = production&#10;sla_minutes = 30&#10;api_concernee = {api}"
                :class="[field, 'font-mono text-xs']"
                :aria-invalid="fsCustomFields.errors.length > 0"
              />
              <span v-if="fsCustomFields.errors.length" class="mt-1 block text-[11px] font-normal text-red-600 dark:text-red-400">
                Ligne invalide : {{ fsCustomFields.errors.join(" · ") }}
              </span>
              <span v-else class="mt-1 block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                Nom interne du champ (Admin Freshservice → Champs). <code>30</code> → nombre, <code>true</code>/<code>false</code> → case à cocher,
                <code>"30"</code> → texte forcé. Variables acceptées.
              </span>
            </label>
          </div>

          <FreshservicePreview :config="fsPreviewInput" />
        </div>
      </div>

      <!-- Événements & Routage -->
      <div class="grid gap-4 border-t border-slate-200 pt-4 sm:grid-cols-2 dark:border-slate-800">
        <div class="space-y-2 text-sm">
          <div class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Événements envoyés</div>
          <label class="flex items-center gap-2 text-xs">
            <input v-model="form.notifyIncidents" type="checkbox" /> Incidents & règles déclenchées
          </label>
          <label class="flex items-center gap-2 text-xs">
            <input v-model="form.notifyRecovery" type="checkbox" /> Notifications de rétablissement (résolu / OK)
          </label>
          <label v-if="form.kind !== 'pagerduty' && form.kind !== 'freshservice'" class="flex items-center gap-2 text-xs">
            <input v-model="form.notifyChanges" type="checkbox" /> Changements Azure &amp; règles de niveau Info
          </label>
          <label class="flex items-center gap-2 pt-1 text-xs font-medium">
            <input v-model="form.enabled" type="checkbox" /> Canal actif
          </label>
          <AlertScheduleConfig v-model="form.schedule" />
        </div>

        <div class="space-y-3">
          <fieldset v-if="connections.length">
            <legend class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Connexions <span class="font-normal normal-case text-slate-400">(aucune = toutes)</span>
            </legend>
            <div class="mt-1.5 flex flex-wrap gap-1.5">
              <label
                v-for="conn in connections"
                :key="conn.id"
                class="flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 text-xs dark:border-slate-700"
              >
                <input v-model="form.connectionFilter" type="checkbox" :value="conn.id" /> {{ conn.name }}
              </label>
            </div>
          </fieldset>

          <fieldset v-if="knownApis.length">
            <legend class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              APIs ciblées <span class="font-normal normal-case text-slate-400">(aucune = toutes)</span>
            </legend>
            <div class="mt-1.5 flex flex-wrap gap-1.5">
              <label
                v-for="id in knownApis"
                :key="id"
                class="flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 font-mono text-xs dark:border-slate-700"
              >
                <input v-model="form.apiFilter" type="checkbox" :value="id" /> {{ id }}
              </label>
            </div>
          </fieldset>
        </div>
      </div>

      <p v-if="formError" class="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950/60 dark:text-red-300">{{ formError }}</p>

      <div class="flex gap-2">
        <button
          type="submit"
          :disabled="save.isPending.value"
          class="rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {{ save.isPending.value ? "Enregistrement…" : "Enregistrer et envoyer un test" }}
        </button>
        <button
          type="button"
          class="rounded-lg border border-slate-300 px-3.5 py-1.5 text-xs font-medium dark:border-slate-700 dark:text-slate-300"
          @click="editing = null"
        >
          Annuler
        </button>
      </div>
    </form>

    <!-- Liste des canaux -->
    <p v-if="list.error.value" class="text-sm text-red-600">Erreur: {{ list.error.value.message }}</p>
    <p v-else-if="list.data.value && !list.data.value.length && !editing" class="card-surface p-5 text-sm text-slate-600 dark:text-slate-400">
      Aucun canal actif sur cette connexion : personne n'est prévenu automatiquement. L'historique ci-dessous conserve les envois passés, y compris ceux de canaux supprimés.
    </p>

    <ul v-else class="space-y-3">
      <li v-for="c in list.data.value" :key="c.id" class="card-surface p-4" :class="c.enabled ? '' : 'border-dashed bg-slate-50/60 dark:bg-slate-950/40'">
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-sm text-slate-900 dark:text-white">{{ c.name }}</strong>
          <span class="rounded-md border px-2 py-0.5 text-[11px] font-medium" :class="KIND_META[c.kind]?.badge">
            {{ KIND_META[c.kind]?.label ?? c.kind }}
          </span>
          <span class="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {{ c.minSeverity === "down" ? "En panne uniquement" : "Tout incident" }}
          </span>
          <span v-if="!c.notifyIncidents" class="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            Sans incidents
          </span>
          <span v-if="c.notifyRecovery" class="rounded bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
            + rétablissement
          </span>
          <span v-if="c.notifyChanges" class="rounded bg-sky-50 px-2 py-0.5 text-[11px] text-sky-700 dark:bg-sky-950/60 dark:text-sky-300">
            + changements
          </span>
          <span v-if="c.webhookConfig?.hasHmacSecret" class="rounded bg-amber-50 px-2 py-0.5 font-mono text-[11px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            HMAC
          </span>
          <span v-if="c.webhookConfig?.hasAuthHeader" class="rounded bg-amber-50 px-2 py-0.5 font-mono text-[11px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            Auth
          </span>
          <span v-if="c.emailConfig" class="rounded bg-sky-50 px-2 py-0.5 font-mono text-[11px] text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
            SMTP {{ c.emailConfig.smtpSecurity.toUpperCase() }}
          </span>
          <span v-if="c.freshserviceConfig" class="rounded bg-teal-50 px-2 py-0.5 font-mono text-[11px] text-teal-800 dark:bg-teal-950/60 dark:text-teal-300">
            {{ c.freshserviceConfig.mode === "tickets_v2" ? "Tickets v2" : "Webhook" }}
          </span>
          <span
            v-if="channelGroups(c)"
            class="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
            :title="`Alertes regroupées à partir de ${c.groupThreshold} API simultanées`"
          >
            Regroupement ≥ {{ c.groupThreshold }}
          </span>
          <span v-if="c.schedule?.enabled" class="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
            Plage {{ c.schedule.startTime }}–{{ c.schedule.endTime }}
          </span>
          <span
            v-for="cid in c.connectionFilter"
            :key="`conn-${cid}`"
            class="rounded bg-purple-50 px-1.5 py-0.5 text-[11px] text-purple-700 dark:bg-purple-950/60 dark:text-purple-300"
          >
            {{ connNameMap.get(cid) ?? cid }}
          </span>
          <span
            v-for="aid in c.apiFilter"
            :key="`api-${aid}`"
            class="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[11px] text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
          >
            {{ aid }}
          </span>
          <span v-if="!c.enabled" class="rounded bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
            ⏸ Suspendu
          </span>

          <div class="ml-auto flex gap-1.5 text-xs">
            <button
              type="button"
              class="rounded-lg border border-slate-300 px-2.5 py-1 disabled:opacity-50 dark:border-slate-700"
              :disabled="results[c.id] === 'running'"
              @click="test(c.id)"
            >
              {{ results[c.id] === "running" ? "Envoi…" : "Envoyer un test" }}
            </button>
            <button
              type="button"
              class="rounded-lg border px-2.5 py-1 disabled:opacity-50"
              :class="
                c.enabled
                  ? 'border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40'
                  : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-300 dark:hover:bg-emerald-950/40'
              "
              :disabled="toggling === c.id"
              :title="c.enabled ? 'Arrêter les envois automatiques sans supprimer le canal' : 'Reprendre les envois automatiques'"
              @click="toggleEnabled(c)"
            >
              {{ toggling === c.id ? "…" : c.enabled ? "Suspendre" : "Réactiver" }}
            </button>
            <button type="button" class="rounded-lg border border-slate-300 px-2.5 py-1 dark:border-slate-700" @click="startEdit(c)">
              Modifier
            </button>
            <button
              type="button"
              class="rounded-lg border border-red-300 px-2.5 py-1 text-red-700 dark:border-red-900 dark:text-red-400"
              @click="confirmRemove(c)"
            >
              Supprimer
            </button>
          </div>
        </div>

        <p class="mt-1 font-mono text-xs text-slate-400">
          {{ c.host }}
          <template v-if="c.emailConfig"> · {{ c.emailConfig.to.join(", ") }}</template>
        </p>

        <p
          v-if="done(c.id)"
          class="mt-1 text-sm"
          :class="done(c.id)!.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'"
        >
          {{ done(c.id)!.ok ? "✓" : "✗" }} {{ done(c.id)!.message }}
        </p>
        <p
          v-else-if="c.lastStatus"
          class="mt-1 text-xs"
          :class="c.lastStatus.ok ? 'text-slate-500 dark:text-slate-400' : 'text-red-700 dark:text-red-400'"
        >
          Dernier envoi ({{ fmtDate(c.lastStatus.at) }}) : {{ c.lastStatus.ok ? "✓" : "✗" }} {{ c.lastStatus.message }}
        </p>
      </li>
    </ul>

    <!-- Journal des notifications récentes -->
    <section class="card-surface space-y-3 p-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 class="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Historique des envois récents
          </h3>
          <p class="text-xs text-slate-500 dark:text-slate-400">50 dernières tentatives d'envoi (incidents, règles, changements, tests).</p>
        </div>
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <select v-model="logChannelFilter" aria-label="Filtrer par canal" class="input-surface h-7 px-2 text-xs">
            <option value="">Tous les canaux</option>
            <option v-for="c in list.data.value ?? []" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
          <div class="inline-flex overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
            <button
              v-for="opt in (['all', 'ok', 'error'] as const)"
              :key="opt"
              type="button"
              class="px-2.5 py-1 text-xs font-medium"
              :class="
                logFilter === opt
                  ? 'bg-sky-600 text-white'
                  : 'bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300'
              "
              @click="logFilter = opt"
            >
              {{ opt === "all" ? "Tous" : opt === "ok" ? "Succès" : "Échecs" }}
            </button>
          </div>
          <ViewToggle v-model="logView" />
          <button
            type="button"
            class="h-7 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            @click="logsQ.refetch()"
          >
            Actualiser
          </button>
        </div>
      </div>

      <p v-if="logsQ.isPending.value" class="text-xs text-slate-500">Chargement…</p>
      <p v-else-if="!(logsQ.data.value ?? []).length" class="text-xs text-slate-500 dark:text-slate-400">
        Aucun envoi enregistré pour le moment.
      </p>
      <div v-else-if="logView === 'table'" class="overflow-x-auto">
        <table class="w-full text-left text-xs">
          <thead class="border-b border-slate-200 text-[11px] uppercase text-slate-500 dark:border-slate-800 dark:text-slate-400">
            <tr>
              <th class="py-1.5 pr-3">Date</th>
              <th class="py-1.5 pr-3">Canal</th>
              <th class="py-1.5 pr-3">Événement</th>
              <th class="py-1.5 pr-3">Résumé</th>
              <th class="py-1.5">Statut</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 dark:divide-slate-800">
            <tr v-for="l in logsQ.data.value" :key="l.id">
              <td class="whitespace-nowrap py-1.5 pr-3 tabular-nums text-slate-500 dark:text-slate-400">{{ fmtDate(l.sentAt) }}</td>
              <td class="whitespace-nowrap py-1.5 pr-3 font-medium text-slate-800 dark:text-slate-200">
                {{ l.channelName }}
                <span class="ml-1 text-[10px] uppercase text-slate-400">{{ l.channelKind }}</span>
              </td>
              <td class="whitespace-nowrap py-1.5 pr-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">{{ l.eventType }}</td>
              <td class="py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                {{ l.summary }}
                <span v-if="l.errorMessage" class="block font-mono text-[11px] text-red-600 dark:text-red-400">{{ l.errorMessage }}</span>
              </td>
              <td class="whitespace-nowrap py-1.5">
                <span
                  class="rounded-full px-2 py-0.5 text-[10px] font-semibold"
                  :class="l.ok ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300' : 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'"
                >
                  {{ l.ok ? "Envoyé" : "Échec" }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul v-else class="grid gap-2 sm:grid-cols-2" aria-label="Historique des envois">
        <li v-for="l in logsQ.data.value" :key="l.id" class="flex flex-col gap-1 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-medium text-slate-800 dark:text-slate-200">{{ l.channelName }} <span class="text-[10px] uppercase text-slate-400">{{ l.channelKind }}</span></span>
            <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold" :class="l.ok ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300' : 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'">{{ l.ok ? "Envoyé" : "Échec" }}</span>
          </div>
          <p class="text-slate-700 dark:text-slate-300">{{ l.summary }}</p>
          <p v-if="l.errorMessage" class="font-mono text-[11px] text-red-600 dark:text-red-400">{{ l.errorMessage }}</p>
          <p class="font-mono text-[11px] text-slate-500 dark:text-slate-400"><span class="tabular-nums">{{ fmtDate(l.sentAt) }}</span> · {{ l.eventType }}</p>
        </li>
      </ul>
    </section>
  </section>
</template>
