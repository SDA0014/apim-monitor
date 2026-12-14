import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ViewToggle from "../components/table/ViewToggle.vue";
import { defaultViewMode, useViewMode, type ViewMode } from "./useViewMode";

function mockScreen(mobile: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: mobile && query.includes("767px"), media: query }));
}

describe("useViewMode", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("propose les vignettes sur petit écran et le tableau sur grand écran", () => {
    mockScreen(true);
    expect(defaultViewMode()).toBe("cards");
    expect(useViewMode("overview").value).toBe("cards");
    mockScreen(false);
    expect(defaultViewMode()).toBe("table");
    expect(useViewMode("overview").value).toBe("table");
  });

  it("n'enregistre rien tant que l'utilisateur ne choisit pas, puis mémorise son choix par écran", async () => {
    mockScreen(false);
    const overview = useViewMode("overview");
    await nextTick();
    expect(localStorage.getItem("apim.view.overview")).toBeNull();

    overview.value = "cards";
    await nextTick();
    expect(localStorage.getItem("apim.view.overview")).toBe("cards");
    expect(useViewMode("overview").value).toBe("cards");
    expect(useViewMode("incidents").value).toBe("table"); // un autre écran n'est pas affecté
  });

  it("le choix enregistré prime sur la taille de l'écran", () => {
    localStorage.setItem("apim.view.overview", "table");
    mockScreen(true);
    expect(useViewMode("overview").value).toBe("table");
  });

  it("ignore une valeur enregistrée invalide", () => {
    localStorage.setItem("apim.view.overview", "grille");
    mockScreen(false);
    expect(useViewMode("overview").value).toBe("table");
  });
});

describe("ViewToggle", () => {
  it("indique le mode actif et émet le nouveau mode au clic", async () => {
    const wrapper = mount(ViewToggle, { props: { modelValue: "table" as ViewMode,"onUpdate:modelValue": (v: ViewMode) => wrapper.setProps({ modelValue: v }) } });
    const [table, cards] = wrapper.findAll("button");
    expect(table!.attributes("aria-pressed")).toBe("true");
    expect(cards!.attributes("aria-pressed")).toBe("false");

    await cards!.trigger("click");
    expect(wrapper.findAll("button")[1]!.attributes("aria-pressed")).toBe("true");
    expect(wrapper.text()).toContain("Vignettes");
  });
});
