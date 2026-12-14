import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { DOMWrapper, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, ChannelInput } from "../types";
import ChannelsPanel from "./ChannelsPanel.vue";

// L'API est simulée : aucun appel réseau, on inspecte ce que le formulaire enverrait.
const mocks = vi.hoisted(() => ({
  overview: vi.fn(),
  channels: vi.fn(),
  channelLogs: vi.fn(),
  createChannel: vi.fn(),
  updateChannel: vi.fn(),
  removeChannel: vi.fn(),
  setChannelEnabled: vi.fn(),
  testChannel: vi.fn(),
  teamsPreview: vi.fn(),
  freshservicePreview: vi.fn(),
}));

vi.mock("../lib/api", () => {
  const { overview, ...admin } = mocks;
  return { api: { overview }, admin };
});

const channel = (over: Partial<Channel> = {}): Channel => ({
  id: "ch1",
  name: "couget teams",
  kind: "teams",
  host: "x.logic.azure.com",
  minSeverity: "degraded",
  enabled: true,
  notifyIncidents: true,
  notifyRecovery: true,
  notifyChanges: false,
  connectionFilter: [],
  apiFilter: [],
  schedule: null,
  groupThreshold: 3,
  hasUrl: true,
  hasSecret: false,
  createdAt: "2026-12-10T10:00:00.000Z",
  lastStatus: null,
  ...over,
});

async function mountPanel(list: Channel[] = []) {
  mocks.channels.mockResolvedValue(list);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Les liens d'aide (RouterLink) sont neutralisés : ce test porte sur le formulaire, pas sur la navigation.
  const wrapper = mount(ChannelsPanel, { global: { plugins: [[VueQueryPlugin, { queryClient }]], stubs: { HelpLink: true } } });
  await flushPromises();
  return wrapper;
}

const button = (w: VueWrapper, text: string) => {
  const b = w.findAll("button").find((x) => x.text().includes(text));
  if (!b) throw new Error(`Bouton « ${text} » introuvable`);
  return b;
};

/** Champ (input / textarea / select) contenu dans le <label> dont le texte contient `text`. */
const field = (w: VueWrapper, text: string): DOMWrapper<HTMLInputElement> => {
  const label = w.findAll("label").find((l) => l.text().includes(text));
  if (!label) throw new Error(`Champ « ${text} » introuvable`);
  return label.find("input, textarea, select") as DOMWrapper<HTMLInputElement>;
};

async function openNew(w: VueWrapper, kindLabel: string) {
  await button(w, "Ajouter un canal").trigger("click");
  await button(w, kindLabel).trigger("click");
  await field(w, "Nom du canal").setValue("Canal de test");
}

const sentInput = (): ChannelInput => mocks.createChannel.mock.calls[0]![0] as ChannelInput;

beforeEach(() => {
  // Réponses par défaut de l'API simulée (réinitialisées avant chaque test).
  mocks.overview.mockResolvedValue([]);
  mocks.channels.mockResolvedValue([]);
  mocks.channelLogs.mockResolvedValue({ items: [], total: 0 });
  mocks.testChannel.mockResolvedValue({ ok: true, message: "ok" });
  mocks.teamsPreview.mockResolvedValue({ attachments: [{ content: { body: [] } }] });
  mocks.freshservicePreview.mockResolvedValue({ mode: "tickets_v2", target: "POST", payload: { subject: "s" } });
  mocks.createChannel.mockImplementation(async (input: ChannelInput) => channel({ id: "new", name: input.name, kind: input.kind }));
});

describe("Formulaire Freshservice", () => {
  // Régression : sur Azure, saisir un ID faisait planter la page (« T.trim is not a function »).
  it("saisir des ID numériques ne fait pas planter le formulaire", async () => {
    const errors: unknown[] = [];
    const w = await mountPanel();
    w.vm.$.appContext.config.errorHandler = (e) => errors.push(e);
    await openNew(w, "Freshservice");

    await field(w, "ID du groupe").setValue("2400012345");
    await field(w, "ID département").setValue("12");
    await field(w, "ID agent assigné").setValue("77");
    await field(w, "ID espace de travail").setValue("3");
    await flushPromises();

    expect(errors).toEqual([]);
    expect(w.find("form").exists()).toBe(true);
  });

  it("envoie les ID sous forme de nombres", async () => {
    const w = await mountPanel();
    await openNew(w, "Freshservice");
    await field(w, "Domaine Freshservice").setValue("acme.freshservice.com");
    await field(w, "Clé API Freshservice").setValue("cle-api");
    await field(w, "E-mail du demandeur").setValue("ops@acme.com");
    await field(w, "ID du groupe").setValue("2400012345");
    await field(w, "ID département").setValue("12");
    await field(w, "Objet du ticket").setValue("[{gravite}] {api}");
    await field(w, "Champs personnalisés").setValue("environnement = prod\nsla = 30");

    await w.get("form").trigger("submit");
    await flushPromises();

    const fs = sentInput().freshservice!;
    expect(fs.groupId).toBe(2400012345);
    expect(fs.departmentId).toBe(12);
    expect(fs.responderId).toBeNull();
    expect(fs.subjectTemplate).toBe("[{gravite}] {api}");
    expect(fs.customFields).toEqual({ environnement: "prod", sla: "30" });
  });

  it("refuse un champ personnalisé mal formé", async () => {
    const w = await mountPanel();
    await openNew(w, "Freshservice");
    await field(w, "Champs personnalisés").setValue("pas de signe égal");
    expect(w.text()).toContain("Ligne invalide");

    await w.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.createChannel).not.toHaveBeenCalled();
    expect(w.text()).toContain("Champ personnalisé invalide");
  });
});

describe("Formulaire Teams", () => {
  it("envoie la personnalisation et les mentions valides", async () => {
    const w = await mountPanel();
    await openNew(w, "Microsoft Teams");
    await field(w, "URL du webhook").setValue("https://x.logic.azure.com/workflows/1");
    await field(w, "Titre").setValue("[{connexion}] {titre}");
    await field(w, "Mentions @").setValue("alice@contoso.com\nBob Martin <bob@contoso.com>");

    await w.get("form").trigger("submit");
    await flushPromises();

    expect(sentInput().teams).toEqual({
      titleTemplate: "[{connexion}] {titre}",
      headerText: null,
      footerText: null,
      mentions: ["alice@contoso.com", "Bob Martin <bob@contoso.com>"],
      mentionOnRecovery: false,
    });
  });

  it("bloque l'enregistrement si une mention est invalide", async () => {
    const w = await mountPanel();
    await openNew(w, "Microsoft Teams");
    await field(w, "URL du webhook").setValue("https://x.logic.azure.com/workflows/1");
    await field(w, "Mentions @").setValue("pas-un-mail");
    expect(w.text()).toContain("Format invalide");

    await w.get("form").trigger("submit");
    await flushPromises();
    expect(mocks.createChannel).not.toHaveBeenCalled();
  });

  it("envoie le seuil de regroupement choisi", async () => {
    const w = await mountPanel();
    await openNew(w, "Microsoft Teams");
    await field(w, "URL du webhook").setValue("https://x.logic.azure.com/workflows/1");
    await field(w, "Regroupement des alertes").setValue("5");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(sentInput().groupThreshold).toBe(5);
  });

  it("le bouton de variable insère {api} dans le titre", async () => {
    const w = await mountPanel();
    await openNew(w, "Microsoft Teams");
    await button(w, "{api}").trigger("click");
    expect(field(w, "Titre").element.value).toBe("{api}");
  });
});

describe("Suspension d'un canal", () => {
  it("« Suspendre » appelle l'API et un canal suspendu propose « Réactiver »", async () => {
    mocks.setChannelEnabled.mockResolvedValue(channel({ enabled: false }));
    const w = await mountPanel([channel(), channel({ id: "ch2", name: "fresh", enabled: false })]);

    expect(w.text()).toContain("Suspendu");
    expect(button(w, "Réactiver").exists()).toBe(true);

    await button(w, "Suspendre").trigger("click");
    await flushPromises();
    expect(mocks.setChannelEnabled).toHaveBeenCalledWith("ch1", false);
  });
});
