// Comparaison naturelle (nombres, puis texte insensible à la casse et aux accents).
export const cmp = (a: number | string, b: number | string): number =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "fr", { numeric: true, sensitivity: "base" });

// Recherche insensible à la casse et aux accents.
export const norm = (s: string): string => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

type Cell = string | number | null | undefined;

// CSV pour Excel en français: séparateur ";" et BOM UTF-8. Une cellule qui commence par = + - @ serait lue comme une
// formule: on la préfixe (injection de formule).
export function toCsv(headers: string[], rows: Cell[][]): string {
  const esc = (c: Cell) => {
    let s = c === null || c === undefined ? "" : String(c);
    if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [headers, ...rows].map((r) => r.map(esc).join(";")).join("\r\n");
}

export function downloadCsv(filename: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
