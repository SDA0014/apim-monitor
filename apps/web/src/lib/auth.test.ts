import { QueryClient, useQuery, VueQueryPlugin } from "@tanstack/vue-query";
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import type { AuthMe } from "../types";
import { useAuth } from "./auth";

const mocks = vi.hoisted(() => ({ me: vi.fn(), logout: vi.fn(), demoLogin: vi.fn() }));
vi.mock("./api", () => ({ auth: mocks }));

const me = (authenticated: boolean): AuthMe => ({
  authenticated,
  user: authenticated
    ? { id: "u1", email: "a@b.c", displayName: "Admin", role: "admin", permissions: [], allowedConnections: [], authMode: "demo" }
    : null,
  authMode: authenticated ? "demo" : null,
  authRequired: true,
  microsoftConfigured: false,
  demoLoginEnabled: true,
  redirectUri: "",
});

beforeEach(() => {
  mocks.me.mockResolvedValue(me(true));
  mocks.logout.mockResolvedValue({ ok: true });
});

async function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: { render: () => null } },
      { path: "/login", component: { render: () => null } },
    ],
  });
  await router.push("/");
  const queryClient = new QueryClient();
  // Une requête de page qui ne répond jamais : la déconnexion ne doit pas l'attendre.
  const pageQuery = vi.fn(() => new Promise(() => {}));
  let exposed!: ReturnType<typeof useAuth>;
  const Host = defineComponent({
    setup() {
      exposed = useAuth();
      useQuery({ queryKey: ["overview"], queryFn: pageQuery });
      return () => h("div");
    },
  });
  mount(Host, { global: { plugins: [router, [VueQueryPlugin, { queryClient }]] } });
  await flushPromises();
  return { router, queryClient, auth: () => exposed };
}

describe("Déconnexion", () => {
  it("redirige immédiatement vers /login sans attendre les données de la page", async () => {
    const { router, queryClient, auth } = await setup();
    expect(auth().authenticated.value).toBe(true);
    mocks.me.mockResolvedValue(me(false));

    await auth().logout(); // ne doit pas rester bloqué sur la requête « overview » sans réponse

    expect(mocks.logout).toHaveBeenCalledOnce();
    expect(router.currentRoute.value.path).toBe("/login");
    expect(auth().authenticated.value).toBe(false);
    expect(queryClient.getQueryData(["overview"])).toBeUndefined();
  });

  it("termine la session côté navigateur même si l'appel au serveur échoue", async () => {
    const { router, auth } = await setup();
    mocks.logout.mockRejectedValue(new Error("réseau indisponible"));

    await auth().logout();

    expect(router.currentRoute.value.path).toBe("/login");
    expect(auth().authenticated.value).toBe(false);
  });
});
