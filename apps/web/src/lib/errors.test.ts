import { afterEach, describe, expect, it, vi } from "vitest";
import { appErrors, dismissError, errorMessage, isChunkLoadError, reloadForNewVersion, reportError } from "./errors";

afterEach(() => {
  appErrors.value = [];
  sessionStorage.clear();
});

describe("errorMessage", () => {
  it("extrait un message lisible quel que soit le type d'erreur", () => {
    expect(errorMessage(new TypeError("T.trim is not a function"))).toBe("T.trim is not a function");
    expect(errorMessage("texte")).toBe("texte");
    expect(errorMessage({ code: 42 })).toBe('{"code":42}');
  });
});

describe("reportError", () => {
  it("ajoute une notification, sans doublon, et en garde 3 au plus", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    reportError(new Error("A"));
    reportError(new Error("A"));
    expect(appErrors.value.map((e) => e.message)).toEqual(["A"]);

    for (const m of ["B", "C", "D"]) reportError(new Error(m));
    expect(appErrors.value.map((e) => e.message)).toEqual(["B", "C", "D"]);
    expect(appErrors.value[0]!.detail).toContain("Page :");

    dismissError(appErrors.value[0]!.id);
    expect(appErrors.value.map((e) => e.message)).toEqual(["C", "D"]);
  });
});

describe("rechargement après redéploiement", () => {
  it("reconnaît les erreurs de chargement de module", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: /assets/AdminView-XUfRlRjS.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("T.trim is not a function"))).toBe(false);
  });

  it("ne recharge qu'une seule fois pour éviter une boucle", () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ ...window.location, assign } as Location);
    expect(reloadForNewVersion("/admin")).toBe(true);
    expect(reloadForNewVersion("/admin")).toBe(false);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/admin");
  });
});
