// Centre d'aide : les guides Markdown de docs/ sont embarqués au build et affichés dans l'application.
// Une seule source pour GitHub et pour l'application : la documentation ne peut pas diverger.
import { Marked, type Tokens } from "marked";
import admin from "../../../../docs/ADMINISTRATION.md?raw";
import alertes from "../../../../docs/ALERTES_ET_NOTIFICATIONS.md?raw";
import apiRest from "../../../../docs/API_REST.md?raw";
import securite from "../../../../docs/AUTHENTIFICATION_ET_SECURITE.md?raw";
import configuration from "../../../../docs/CONFIGURATION.md?raw";
import developpement from "../../../../docs/DEVELOPPEMENT.md?raw";
import guide from "../../../../docs/GUIDE_UTILISATEUR.md?raw";

export type HelpDoc = { id: string; file: string; title: string; summary: string; raw: string };

export const HELP_DOCS: HelpDoc[] = [
  { id: "guide", file: "GUIDE_UTILISATEUR.md", title: "Guide utilisateur", summary: "Les écrans, la navigation, le mode TV", raw: guide },
  { id: "administration", file: "ADMINISTRATION.md", title: "Administration", summary: "Connexions, seuils, règles, canaux, utilisateurs, export / import", raw: admin },
  { id: "alertes", file: "ALERTES_ET_NOTIFICATIONS.md", title: "Alertes et notifications", summary: "Détection, incidents, regroupement, formats par canal", raw: alertes },
  { id: "securite", file: "AUTHENTIFICATION_ET_SECURITE.md", title: "Authentification et sécurité", summary: "SSO, rôles et permissions, protections", raw: securite },
  { id: "configuration", file: "CONFIGURATION.md", title: "Configuration", summary: "Variables d'environnement", raw: configuration },
  { id: "api", file: "API_REST.md", title: "API REST", summary: "Routes et droits requis", raw: apiRest },
  { id: "developpement", file: "DEVELOPPEMENT.md", title: "Développement", summary: "Architecture, code, tests", raw: developpement },
];

const byFile = new Map(HELP_DOCS.map((d) => [d.file, d]));
export const helpDoc = (id: string) => HELP_DOCS.find((d) => d.id === id);

/** Ancre d'un titre, calculée comme GitHub (les liens des guides fonctionnent sur GitHub et ici). */
export function slugify(text: string): string {
  return [...text.trim().toLowerCase()]
    .filter((ch) => ch === " " || ch === "-" || ch === "_" || /[\p{L}\p{N}]/u.test(ch))
    .map((ch) => (ch === " " ? "-" : ch))
    .join("");
}

// Texte brut d'un titre Markdown (sans `code`, **gras**, liens).
const plain = (md: string) => md.replace(/`([^`]*)`/g, "$1").replace(/\*\*([^*]*)\*\*/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");

export type HelpLinkTarget = { kind: "internal"; docId: string; anchor: string } | { kind: "external"; href: string } | { kind: "text" };

/** Lien d'un guide → page d'aide, site externe, ou simple texte (fichier source, guide non embarqué). */
export function resolveHref(href: string, currentDocId: string): HelpLinkTarget {
  if (/^https?:\/\//i.test(href) || href.startsWith("mailto:")) return { kind: "external", href };
  const [path = "", anchor = ""] = href.split("#");
  if (!path) return { kind: "internal", docId: currentDocId, anchor };
  const file = path.replace(/^\.\//, "").replace(/^docs\//, "");
  const doc = byFile.get(file);
  return doc ? { kind: "internal", docId: doc.id, anchor } : { kind: "text" };
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type HelpHeading = { depth: number; text: string; id: string };

/** Rendu HTML d'un guide + ses titres (pour le sommaire). Le HTML brut éventuel est échappé. */
export function renderDoc(doc: HelpDoc): { html: string; headings: HelpHeading[] } {
  const headings: HelpHeading[] = [];
  const md = new Marked({ gfm: true });
  md.use({
    renderer: {
      heading(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, token: Tokens.Heading) {
        const text = plain(token.text);
        const id = slugify(text);
        headings.push({ depth: token.depth, text, id });
        return `<h${token.depth} id="${escapeHtml(id)}">${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;
      },
      link(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, token: Tokens.Link) {
        const inner = this.parser.parseInline(token.tokens);
        const target = resolveHref(token.href, doc.id);
        if (target.kind === "external") return `<a href="${escapeHtml(target.href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
        if (target.kind === "text") return `<span>${inner}</span>`;
        const url = `/aide/${target.docId}${target.anchor ? `#${target.anchor}` : ""}`;
        return `<a href="${escapeHtml(url)}" data-help-link>${inner}</a>`;
      },
      html(token: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(token.text);
      },
    },
  });
  const html = md.parse(doc.raw, { async: false }) as string;
  return { html, headings };
}

// --- Recherche plein texte (par section, sans tenir compte des accents ni de la casse) ---

export type HelpHit = { docId: string; docTitle: string; section: string; anchor: string; snippet: string; score: number };

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

type Section = { docId: string; docTitle: string; section: string; anchor: string; text: string };

let sectionsCache: Section[] | null = null;
function sections(): Section[] {
  if (sectionsCache) return sectionsCache;
  const out: Section[] = [];
  for (const doc of HELP_DOCS) {
    let current: Section = { docId: doc.id, docTitle: doc.title, section: doc.title, anchor: "", text: "" };
    let inCode = false;
    for (const line of doc.raw.split(/\r?\n/)) {
      if (line.startsWith("```")) inCode = !inCode;
      const m = !inCode && /^(#{2,4})\s+(.*)$/.exec(line);
      if (m) {
        out.push(current);
        const text = plain(m[2]!);
        current = { docId: doc.id, docTitle: doc.title, section: text, anchor: slugify(text), text: "" };
      } else {
        current.text += `${line}\n`;
      }
    }
    out.push(current);
  }
  sectionsCache = out.filter((s) => s.text.trim() || s.anchor);
  return sectionsCache;
}

const cleanSnippet = (s: string) =>
  s
    .replace(/[|*`#>]/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/** Sections contenant tous les mots recherchés ; un mot trouvé dans le titre compte davantage. */
export function searchHelp(query: string, limit = 20): HelpHit[] {
  const terms = fold(query).split(/\s+/).filter((t) => t.length >= 2);
  if (!terms.length) return [];
  const hits: HelpHit[] = [];
  for (const s of sections()) {
    const title = fold(s.section);
    const body = fold(s.text);
    if (!terms.every((t) => title.includes(t) || body.includes(t))) continue;
    const score = terms.reduce((n, t) => n + (title.includes(t) ? 5 : 0) + Math.min(5, body.split(t).length - 1), 0);
    const text = cleanSnippet(s.text);
    const at = fold(text).indexOf(terms[0]!);
    const start = Math.max(0, at - 60);
    const snippet = (start > 0 ? "…" : "") + text.slice(start, start + 180) + (start + 180 < text.length ? "…" : "");
    hits.push({ docId: s.docId, docTitle: s.docTitle, section: s.section, anchor: s.anchor, snippet, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
