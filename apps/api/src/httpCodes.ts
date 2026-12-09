// Classification configurable des codes HTTP (erreurs comptées vs codes ignorés).

export const ERROR_CODE_TOKEN_RE = /^([1-5]xx|[1-5]\d{2})$/;

export type HttpCodeRules = {
  errorCodes?: string[];
  ignoredCodes?: number[];
};

/** Vérifie si un code HTTP correspond à un jeton ("5xx", "429", "401", etc.). */
export function matchesCodeToken(code: number, token: string): boolean {
  if (!ERROR_CODE_TOKEN_RE.test(token)) return false;
  if (token.endsWith("xx")) {
    return Math.floor(code / 100) === Number(token[0]);
  }
  return code === Number(token);
}

/** Indique si un code HTTP est explicitement ignoré dans les calculs d'erreur et de santé. */
export function isIgnoredCode(code: number, rules?: HttpCodeRules): boolean {
  return Boolean(rules?.ignoredCodes?.includes(code));
}

/** Indique si un code HTTP compte comme une erreur selon la configuration active. */
export function isErrorCode(code: number, rules?: HttpCodeRules): boolean {
  if (isIgnoredCode(code, rules)) return false;
  const tokens = rules?.errorCodes ?? ["5xx"];
  return tokens.some((token) => matchesCodeToken(code, token));
}

/** Indique si un code HTTP est une erreur client 4xx non ignorée et non promue en erreur critique. */
export function isClient4xxCode(code: number, rules?: HttpCodeRules): boolean {
  if (code < 400 || code >= 500) return false;
  if (isIgnoredCode(code, rules)) return false;
  return !isErrorCode(code, rules);
}

function tokenToKql(token: string): string {
  if (!ERROR_CODE_TOKEN_RE.test(token)) {
    throw new Error(`Jeton de code HTTP invalide : ${token}`);
  }
  if (token.endsWith("xx")) {
    const century = Number(token[0]) * 100;
    return `(ResponseCode >= ${century} and ResponseCode < ${century + 100})`;
  }
  return `ResponseCode == ${Number(token)}`;
}

function sanitizeIgnored(ignoredCodes?: number[]): number[] {
  return (ignoredCodes ?? []).filter((c) => Number.isInteger(c) && c >= 100 && c <= 599);
}

/** Expression booléenne KQL correspondant aux codes comptés en erreur. */
export function kqlErrorCondition(rules?: HttpCodeRules): string {
  const tokens = (rules?.errorCodes ?? ["5xx"]).filter((t) => ERROR_CODE_TOKEN_RE.test(t));
  if (tokens.length === 0) return "false";
  const errExpr = tokens.map(tokenToKql).join(" or ");
  const ignored = sanitizeIgnored(rules?.ignoredCodes);
  if (ignored.length === 0) return `(${errExpr})`;
  return `((${errExpr}) and ResponseCode !in (${ignored.join(", ")}))`;
}

/** Expression booléenne KQL correspondant aux codes 4xx non ignorés et non inclus dans errorCodes. */
export function kqlClient4xxCondition(rules?: HttpCodeRules): string {
  const errCond = kqlErrorCondition(rules);
  const ignored = sanitizeIgnored(rules?.ignoredCodes);
  const notIgnored = ignored.length > 0 ? ` and ResponseCode !in (${ignored.join(", ")})` : "";
  return `(ResponseCode >= 400 and ResponseCode < 500 and not (${errCond})${notIgnored})`;
}
