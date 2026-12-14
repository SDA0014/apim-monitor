// Les journaux d'accès ne doivent contenir ni jeton de partage public ni code OAuth : ce sont des identifiants
// qui donnent un accès tant qu'ils sont valides.
const PUBLIC_STATUS_PATH = /(\/(?:api\/)?public\/status\/)[^/?#]+/;
const SENSITIVE_QUERY = /([?&](?:code|state|id_token|access_token|token|session_state)=)[^&#]*/gi;

export function redactUrl(url: string): string {
  return url.replace(PUBLIC_STATUS_PATH, "$1[masqué]").replace(SENSITIVE_QUERY, "$1[masqué]");
}
