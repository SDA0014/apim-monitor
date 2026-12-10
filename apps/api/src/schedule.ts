import { HttpError } from "./errors.js";

export type AlertSchedule = {
  enabled: boolean;
  timezone: string; // ex: "Europe/Paris"
  days: number[]; // ISO weekday 1 (Lundi) .. 7 (Dimanche)
  startTime: string; // "HH:MM"
  endTime: string; // "HH:MM"
  bypassOnDown?: boolean; // laisser passer les pannes critiques hors plage
};

export const DEFAULT_SCHEDULE: AlertSchedule = {
  enabled: false,
  timezone: "Europe/Paris",
  days: [1, 2, 3, 4, 5],
  startTime: "08:00",
  endTime: "20:00",
  bypassOnDown: true,
};

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

function parseMinutes(hhmm: string): number {
  const m = TIME_RE.exec(hhmm);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function validateAlertSchedule(s: AlertSchedule): AlertSchedule {
  const timezone = s.timezone.trim() || "Europe/Paris";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone });
  } catch {
    throw new HttpError(400, `Fuseau horaire invalide (${timezone})`);
  }
  if (!TIME_RE.test(s.startTime) || !TIME_RE.test(s.endTime)) {
    throw new HttpError(400, "Format horaire attendu : HH:MM (00:00 à 23:59)");
  }
  const days = Array.from(new Set(s.days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))).sort((a, b) => a - b);
  if (s.enabled && !days.length) {
    throw new HttpError(400, "Sélectionnez au moins un jour pour la plage horaire");
  }
  return {
    enabled: Boolean(s.enabled),
    timezone,
    days: days.length ? days : [1, 2, 3, 4, 5],
    startTime: s.startTime,
    endTime: s.endTime,
    bypassOnDown: Boolean(s.bypassOnDown),
  };
}

/**
 * Indique si `now` tombe dans la plage horaire configurée.
 * Retourne toujours `true` si la plage est désactivée, ou si `bypassOnDown` est actif et `severity === "down"`.
 */
export function isWithinSchedule(
  schedule: AlertSchedule | null | undefined,
  now = new Date(),
  severity?: "info" | "degraded" | "down",
): boolean {
  if (!schedule || !schedule.enabled) return true;
  if (schedule.bypassOnDown && severity === "down") return true;
  if (!schedule.days.length) return false;

  let day = 1;
  let curMin = 0;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: schedule.timezone || "Europe/Paris",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const wd = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
    const hh = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
    const mm = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
    day = WEEKDAY_MAP[wd] ?? 1;
    curMin = hh * 60 + mm;
  } catch {
    return true;
  }

  const start = parseMinutes(schedule.startTime);
  const end = parseMinutes(schedule.endTime);
  if (start < 0 || end < 0) return true;
  if (start === end) return schedule.days.includes(day);

  if (start < end) {
    return schedule.days.includes(day) && curMin >= start && curMin < end;
  }
  // Plage nocturne traversant minuit (ex: 20:00 -> 08:00)
  const prevDay = day === 1 ? 7 : day - 1;
  return (schedule.days.includes(day) && curMin >= start) || (schedule.days.includes(prevDay) && curMin < end);
}
