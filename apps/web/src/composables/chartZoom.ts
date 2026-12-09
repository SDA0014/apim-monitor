import type { ECharts } from "echarts";

// Zoom en pourcentage de l'axe du temps (0..100). Partagé entre plusieurs graphiques d'une page.
export type Zoom = { start: number; end: number };
export const FULL: Zoom = { start: 0, end: 100 };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// factor < 1: zoom avant (fenêtre plus étroite), factor > 1: zoom arrière. Centré sur la fenêtre courante.
export function zoomed(z: Zoom, factor: number): Zoom {
  const span = clamp((z.end - z.start) * factor, 1, 100);
  const start = clamp((z.start + z.end) / 2 - span / 2, 0, 100 - span);
  return { start, end: start + span };
}

export const isFull = (z: Zoom) => z.start <= 0.01 && z.end >= 99.99;
export const near = (a: Zoom, b: Zoom) => Math.abs(a.start - b.start) < 0.05 && Math.abs(a.end - b.end) < 0.05;

export function readZoom(chart: ECharts | undefined): Zoom | undefined {
  const dz = (chart?.getOption() as { dataZoom?: { start: number; end: number }[] } | undefined)?.dataZoom?.[0];
  return dz ? { start: dz.start, end: dz.end } : undefined;
}

// Molette = zoom, glisser = déplacement; curseur en bas pour les grands graphiques.
export function dataZoomOption(z: Zoom, slider: boolean) {
  return [
    { type: "inside", filterMode: "none", start: z.start, end: z.end, zoomOnMouseWheel: true, moveOnMouseMove: true },
    ...(slider ? [{ type: "slider", filterMode: "none", start: z.start, end: z.end, height: 18, bottom: 6 }] : []),
  ];
}
