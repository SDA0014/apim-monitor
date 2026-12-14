import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HELP_DOCS, helpDoc, renderDoc, resolveHref, searchHelp, slugify } from "./help";

const anchorsOf = (docId: string) => new Set(renderDoc(helpDoc(docId)!).headings.map((h) => h.id));

describe("Centre d'aide", () => {
  it("calcule les ancres comme GitHub", () => {
    expect(slugify("3. Seuils & SLO")).toBe("3-seuils--slo");
    expect(slugify("1. Connexions : brancher une APIM")).toBe("1-connexions--brancher-une-apim");
    expect(slugify("4. Règles d'alerte")).toBe("4-règles-dalerte");
  });

  it("tous les liens entre guides mènent à un guide et une section qui existent", () => {
    const broken: string[] = [];
    for (const doc of HELP_DOCS) {
      for (const [, href] of doc.raw.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = resolveHref(href!, doc.id);
        if (target.kind !== "internal") continue;
        if (!helpDoc(target.docId)) broken.push(`${doc.file} → ${href} (guide inconnu)`);
        else if (target.anchor && !anchorsOf(target.docId).has(target.anchor)) broken.push(`${doc.file} → ${href}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it("chaque lien « ? » des écrans pointe vers une section existante", () => {
    const root = join(__dirname, "..");
    const files = ["components", "views"].flatMap((dir) =>
      readdirSync(join(root, dir))
        .filter((f) => f.endsWith(".vue"))
        .map((f) => join(root, dir, f)),
    );
    const links = files.flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/<HelpLink doc="([^"]+)"(?: anchor="([^"]+)")?/g)].map((m) => ({ f, doc: m[1]!, anchor: m[2] })),
    );
    expect(links.length).toBeGreaterThan(5);
    const broken = links.filter((l) => !helpDoc(l.doc) || (l.anchor && !anchorsOf(l.doc).has(l.anchor)));
    expect(broken.map((l) => `${l.doc}#${l.anchor}`)).toEqual([]);
  });

  it("réécrit les liens : internes vers /aide, externes dans un nouvel onglet, fichiers sources en texte", () => {
    expect(resolveHref("./ADMINISTRATION.md#9-export--import-de-la-configuration", "guide")).toEqual({
      kind: "internal",
      docId: "administration",
      anchor: "9-export--import-de-la-configuration",
    });
    expect(resolveHref("#sommaire", "alertes")).toEqual({ kind: "internal", docId: "alertes", anchor: "sommaire" });
    expect(resolveHref("../apps/api/src/config.ts", "configuration")).toEqual({ kind: "text" });
    expect(resolveHref("https://learn.microsoft.com", "guide").kind).toBe("external");

    const { html } = renderDoc(helpDoc("guide")!);
    expect(html).toContain('href="/aide/administration#');
    expect(html).toContain("data-help-link");
  });

  it("échappe le HTML brut éventuel d'un guide", () => {
    const { html } = renderDoc({ id: "x", file: "X.md", title: "X", summary: "", raw: "# Titre\n\n<script>alert(1)</script>\n" });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("recherche sans tenir compte des accents et classe les titres en premier", () => {
    const hits = searchHelp("regroupement");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.section).toMatch(/Regroupement/);

    const regles = searchHelp("regles alerte");
    expect(regles.some((h) => h.anchor === "4-règles-dalerte")).toBe(true);
    expect(searchHelp("x")).toEqual([]);
  });
});
