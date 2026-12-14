import { lookup as dnsLookup } from "node:dns";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // Multicast + réservé + broadcast
  return false;
}

/** Développe une adresse IPv6 (y compris la forme « ::» et la queue IPv4) en 8 mots de 16 bits. */
function expandIpv6(h: string): number[] | null {
  let addr = h;
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (isIP(tail) === 4) {
    const o = tail.split(".").map(Number) as [number, number, number, number];
    addr = `${addr.slice(0, lastColon + 1)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const words = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest].map((w) => Number.parseInt(w || "0", 16));
  return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff) ? words : null;
}

/** Vérifie si une adresse IP (IPv4, IPv6 ou IPv6 embarquant une IPv4) est privée, locale ou réservée. */
export function isPrivateIp(rawIp: string): boolean {
  const h = rawIp.replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  const v = isIP(h);
  if (v === 4) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return isPrivateIpv4Octets(a, b);
  }
  if (v !== 6) return false;

  const w = expandIpv6(h);
  if (!w) return true; // forme illisible : on refuse par prudence
  const hi = (n: number) => (n >> 8) & 0xff;
  const lo = (n: number) => n & 0xff;
  const first6Zero = w.slice(0, 6).every((x) => x === 0);

  if (first6Zero) return true; // ::, ::1 et IPv4-compatible (::a.b.c.d)
  if (w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff) return isPrivateIpv4Octets(hi(w[6]!), lo(w[6]!)); // IPv4-mappée
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return isPrivateIpv4Octets(hi(w[6]!), lo(w[6]!)); // NAT64 64:ff9b::/96
  if (w[0] === 0x2002) return isPrivateIpv4Octets(hi(w[1]!), lo(w[1]!)); // 6to4 : IPv4 embarquée
  if (w[0] === 0x2001 && w[1] === 0) return true; // Teredo
  if ((w[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
  if ((w[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 (lien local)
  if ((w[0]! & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** Vrai pour une adresse de bouclage (127.0.0.0/8, ::1 ou ::ffff:127.x). */
export function isLoopbackIp(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const h = raw.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "::1" || h.startsWith("127.") || h.startsWith("::ffff:127.");
}

export type ResolvedAddress = { address: string; family: number };
export type HostResolver = (host: string) => Promise<ResolvedAddress[]>;

const defaultResolver: HostResolver = (host) =>
  new Promise((resolve, reject) =>
    dnsLookup(host, { all: true }, (err, records) => (err ? reject(err) : resolve(records as ResolvedAddress[]))),
  );

type LookupCallback = (err: Error | null, address: string | ResolvedAddress[], family?: number) => void;

/**
 * Fonction `lookup` pour `https.request` : la résolution DNS qui sert à ouvrir la connexion est celle qui est validée.
 * Il n'y a donc pas de seconde résolution (« DNS rebinding ») entre le contrôle et la connexion.
 */
export function createGuardedLookup(resolver: HostResolver = defaultResolver) {
  return (hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback): void => {
    const wantAll = typeof options === "object" && options !== null && options.all === true;
    resolver(hostname).then(
      (records) => {
        if (!records.length || records.some((r) => isPrivateIp(r.address))) {
          const err = Object.assign(new Error("Adresse IP privée ou interne refusée pour cet hôte"), { code: "EPRIVATEHOST" });
          return wantAll ? callback(err, []) : callback(err, "", 0);
        }
        return wantAll ? callback(null, records) : callback(null, records[0]!.address, records[0]!.family);
      },
      (err: Error) => (wantAll ? callback(err, []) : callback(err, "", 0)),
    );
  };
}

/**
 * `fetch` réservé aux appels sortants configurables (webhooks, sondes) : HTTPS uniquement, pas de redirection suivie,
 * corps de réponse ignoré, et connexion refusée vers toute adresse privée, quelle que soit la résolution DNS.
 */
export function createPinnedFetch(resolver?: HostResolver): typeof fetch {
  const guardedLookup = createGuardedLookup(resolver);
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.protocol !== "https:") throw new Error("HTTPS requis pour les appels sortants");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && isPrivateIp(host)) throw new Error("Adresse IP privée ou interne refusée pour cet hôte");

    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => (headers[key] = value));

    return new Promise<Response>((resolve, reject) => {
      const req = httpsRequest(
        url,
        { method: init.method ?? "GET", headers, lookup: guardedLookup as never, signal: init.signal ?? undefined },
        (res) => {
          res.on("error", reject);
          res.on("end", () => {
            try {
              resolve(new Response(null, { status: res.statusCode ?? 502 }));
            } catch (e) {
              reject(e);
            }
          });
          res.resume();
        },
      );
      req.on("error", reject);
      if (init.body !== undefined && init.body !== null) req.write(String(init.body));
      req.end();
    });
  }) as typeof fetch;
}

export const pinnedFetch = createPinnedFetch();
