import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import ErrorBoundary from "./ErrorBoundary.vue";

// Composant qui plante au rendu tant que `broken` vaut true (même cas que le .trim() sur un nombre).
const broken = ref(true);
const Fragile = defineComponent({
  setup() {
    return () => {
      if (broken.value) (42 as unknown as string).trim();
      return h("p", { class: "ok" }, "Contenu affiché");
    };
  },
});

async function mountBoundary() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { render: () => null } },
      { path: "/autre", component: { render: () => null } },
    ],
  });
  await router.push("/");
  const wrapper = mount(ErrorBoundary, { slots: { default: () => h(Fragile) }, global: { plugins: [router] } });
  await flushPromises();
  return { wrapper, router };
}

describe("ErrorBoundary", () => {
  it("affiche un message d'erreur au lieu d'une page blanche", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    broken.value = true;
    const { wrapper } = await mountBoundary();

    expect(wrapper.get('[role="alert"]').text()).toContain("Cette page a rencontré une erreur");
    expect(wrapper.text()).toContain("trim is not a function");
    expect(wrapper.find(".ok").exists()).toBe(false);
  });

  it("« Réessayer » réaffiche le contenu une fois le problème corrigé", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    broken.value = true;
    const { wrapper } = await mountBoundary();

    broken.value = false;
    await wrapper.get("button").trigger("click");
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    expect(wrapper.get(".ok").text()).toBe("Contenu affiché");
  });

  it("changer de page efface l'erreur", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    broken.value = true;
    const { wrapper, router } = await mountBoundary();

    broken.value = false;
    await router.push("/autre");
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  });
});
