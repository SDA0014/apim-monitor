import { randomUUID } from "node:crypto";
import { isIP, createConnection, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { HttpError } from "./errors.js";

export type SmtpSecurity = "starttls" | "tls" | "none";

export type SmtpConfig = {
  host: string;
  port: number;
  security: SmtpSecurity;
  user?: string | null;
  pass?: string | null;
  from: string;
  to: string[];
};

export type EmailMessage = {
  subject: string;
  text: string;
  html: string;
};

export type SendSmtpOptions = {
  timeoutMs?: number;
  allowLocalhost?: boolean;
};

const EMAIL_RE = /^[^\s<>@,;:"\\()\[\]]+@[^\s<>@,;:"\\()\[\]]+\.[^\s<>@,;:"\\()\[\]]+$/;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;

export function assertNoCrlf(value: string, field: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new HttpError(400, `Caractère interdit dans le champ ${field}`);
  }
  return value;
}

export function isValidEmailAddress(addr: string): boolean {
  if (!addr || addr.length > 254 || /[\r\n\0]/.test(addr)) return false;
  return EMAIL_RE.test(addr);
}

function isRestrictedSmtpIp(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  const ver = isIP(clean);
  if (ver === 4) {
    const [a, b] = clean.split(".").map(Number) as [number, number];
    if (a === 0 || a === 127) return true;
    if (a === 169 && b === 254) return true; // IMDS Azure / Link-local
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    if (clean === "::1" || clean === "::") return true;
    if (clean.startsWith("fe80")) return true;
    if (clean.startsWith("::ffff:")) {
      return isRestrictedSmtpIp(clean.slice(7));
    }
  }
  return false;
}

/** Valide l'hôte SMTP (bloque localhost, loopback et métadonnées cloud sauf allowLocalhost en test). */
export function assertSafeSmtpHost(rawHost: string, allowLocalhost = false): string {
  const host = assertNoCrlf(rawHost.trim(), "hôte SMTP");
  if (!host || host.length > 255) throw new HttpError(400, "Hôte SMTP invalide");
  const lower = host.replace(/^\[|\]$/g, "").toLowerCase();

  if (!allowLocalhost) {
    if (lower === "localhost" || lower.endsWith(".localhost")) {
      throw new HttpError(400, `Hôte SMTP local refusé (${host})`);
    }
    if (isRestrictedSmtpIp(lower)) {
      throw new HttpError(400, `Adresse IP SMTP réservée ou locale refusée (${host})`);
    }
  }

  if (!isIP(lower) && !HOST_RE.test(host)) {
    throw new HttpError(400, `Hôte SMTP invalide (${host})`);
  }
  return host;
}

export function validateSmtpConfig(cfg: SmtpConfig, allowLocalhost = false): SmtpConfig {
  const host = assertSafeSmtpHost(cfg.host, allowLocalhost);
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    throw new HttpError(400, "Port SMTP invalide (1–65535)");
  }
  const from = assertNoCrlf(cfg.from.trim(), "expéditeur");
  if (!isValidEmailAddress(from)) {
    throw new HttpError(400, `Adresse e-mail d'expéditeur invalide (${from})`);
  }
  const to = cfg.to.map((addr) => assertNoCrlf(addr.trim(), "destinataire")).filter(Boolean);
  if (!to.length || to.length > 20) {
    throw new HttpError(400, "Renseignez entre 1 et 20 destinataires");
  }
  for (const addr of to) {
    if (!isValidEmailAddress(addr)) {
      throw new HttpError(400, `Adresse e-mail destinataire invalide (${addr})`);
    }
  }
  const user = cfg.user ? assertNoCrlf(cfg.user.trim(), "utilisateur SMTP") : null;
  const pass = cfg.pass ? assertNoCrlf(cfg.pass, "mot de passe SMTP") : null;
  return { ...cfg, host, from, to, user, pass };
}

type SmtpReply = { code: number; lines: string[]; text: string };

class SmtpClient {
  private buffer = "";
  private waiters: { resolve: (r: SmtpReply) => void; reject: (e: Error) => void }[] = [];
  private closedError: Error | null = null;

  constructor(private socket: Socket | TLSSocket) {
    this.attach(socket);
  }

  private attach(sock: Socket | TLSSocket) {
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => this.onData(chunk));
    sock.on("error", (err: Error) => this.failAll(err));
    sock.on("close", () => this.failAll(new Error("Connexion SMTP fermée prématurément")));
  }

  replaceSocket(nextSock: TLSSocket) {
    this.socket.removeAllListeners("data");
    this.socket.removeAllListeners("error");
    this.socket.removeAllListeners("close");
    this.buffer = "";
    this.socket = nextSock;
    this.attach(nextSock);
  }

  private failAll(err: Error) {
    if (!this.closedError) this.closedError = err;
    while (this.waiters.length) {
      this.waiters.shift()!.reject(err);
    }
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    this.drainReplies();
  }

  private drainReplies() {
    while (this.waiters.length) {
      const lines = this.buffer.split(/\r?\n/);
      // La dernière entrée après split est soit "" (fin propre) soit une ligne incomplète.
      if (lines.length < 2) return;
      const completeCount = lines.length - 1;
      const collected: string[] = [];
      let endIdx = -1;
      for (let i = 0; i < completeCount; i++) {
        const line = lines[i]!;
        if (!line) continue;
        collected.push(line);
        // RFC 5321 : une réponse multi-lignes a '-' en 4e caractère, la dernière ligne a ' ' (ou fin de ligne après 3 chiffres).
        if (/^\d{3}(?: |$)/.test(line)) {
          endIdx = i;
          break;
        }
      }
      if (endIdx === -1) return;

      this.buffer = lines.slice(endIdx + 1).join("\n");
      const last = collected[collected.length - 1] ?? "";
      const code = Number.parseInt(last.slice(0, 3), 10);
      const waiter = this.waiters.shift()!;
      waiter.resolve({ code, lines: collected, text: collected.join(" | ") });
    }
  }

  readReply(): Promise<SmtpReply> {
    if (this.closedError) return Promise.reject(this.closedError);
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.drainReplies();
    });
  }

  async command(cmd: string, expectedCodes: number[]): Promise<SmtpReply> {
    await new Promise<void>((resolve, reject) => {
      this.socket.write(`${cmd}\r\n`, "utf8", (err) => (err ? reject(err) : resolve()));
    });
    const reply = await this.readReply();
    if (!expectedCodes.includes(reply.code)) {
      throw new Error(`SMTP ${reply.code}: ${reply.text}`);
    }
    return reply;
  }

  async writeRaw(payload: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.socket.write(payload, "utf8", (err) => (err ? reject(err) : resolve()));
    });
  }

  destroy() {
    this.socket.destroy();
  }
}

function wrapBase64(input: string): string {
  const b64 = Buffer.from(input, "utf8").toString("base64");
  const chunks: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    chunks.push(b64.slice(i, i + 76));
  }
  return chunks.join("\r\n");
}

function encodeSubject(subject: string): string {
  const clean = assertNoCrlf(subject, "sujet");
  if (/^[\x20-\x7E]+$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

function buildMimeMessage(from: string, to: string[], msg: EmailMessage): string {
  const boundary = `----=_Part_${randomUUID().replace(/-/g, "")}`;
  const domain = from.split("@")[1] ?? "apim-monitor.local";
  const headers = [
    `From: APIM Monitor <${from}>`,
    `To: ${to.join(", ")}`,
    `Subject: ${encodeSubject(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];

  const body = [
    `--${boundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(msg.text),
    `--${boundary}`,
    `Content-Type: text/html; charset=utf-8`,
    `Content-Transfer-Encoding: base64`,
    ``,
    wrapBase64(msg.html),
    `--${boundary}--`,
    ``,
  ];

  return `${headers.join("\r\n")}\r\n\r\n${body.join("\r\n")}\r\n.\r\n`;
}

function connectRawSocket(host: string, port: number, security: SmtpSecurity, timeoutMs: number): Promise<Socket | TLSSocket> {
  return new Promise((resolve, reject) => {
    const sock =
      security === "tls"
        ? tlsConnect({ host, port, servername: host, rejectUnauthorized: true })
        : createConnection({ host, port });

    const onErr = (err: Error) => {
      sock.destroy();
      reject(err);
    };
    const readyEvent = security === "tls" ? "secureConnect" : "connect";
    sock.once("error", onErr);
    sock.setTimeout(timeoutMs, () => {
      sock.destroy(new Error(`Timeout connexion SMTP (${timeoutMs} ms)`));
    });
    sock.once(readyEvent, () => {
      sock.removeListener("error", onErr);
      resolve(sock);
    });
  });
}

function upgradeStartTls(socket: Socket, host: string, timeoutMs: number): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const tlsSock = tlsConnect({ socket, servername: host, rejectUnauthorized: true });
    const onErr = (err: Error) => {
      tlsSock.destroy();
      reject(err);
    };
    tlsSock.once("error", onErr);
    tlsSock.setTimeout(timeoutMs, () => {
      tlsSock.destroy(new Error(`Timeout STARTTLS (${timeoutMs} ms)`));
    });
    tlsSock.once("secureConnect", () => {
      tlsSock.removeListener("error", onErr);
      resolve(tlsSock);
    });
  });
}

/** Envoie un e-mail via SMTP (STARTTLS, TLS implicite ou texte clair) sans dépendance externe. */
export async function sendSmtpEmail(
  rawCfg: SmtpConfig,
  message: EmailMessage,
  opts: SendSmtpOptions = {},
): Promise<void> {
  const cfg = validateSmtpConfig(rawCfg, opts.allowLocalhost ?? false);
  const timeoutMs = opts.timeoutMs ?? 15_000;

  const sock = await connectRawSocket(cfg.host, cfg.port, cfg.security, timeoutMs);
  const client = new SmtpClient(sock);
  let activeSock: Socket | TLSSocket = sock;

  const timer = setTimeout(() => {
    activeSock.destroy(new Error(`Timeout envoi SMTP (${timeoutMs} ms)`));
  }, timeoutMs);
  timer.unref?.();

  try {
    const greeting = await client.readReply();
    if (greeting.code !== 220) throw new Error(`SMTP greeting ${greeting.code}: ${greeting.text}`);

    let ehlo = await client.command("EHLO apim-monitor.local", [250]);

    if (cfg.security === "starttls") {
      await client.command("STARTTLS", [220]);
      const tlsSock = await upgradeStartTls(activeSock as Socket, cfg.host, timeoutMs);
      activeSock = tlsSock;
      client.replaceSocket(tlsSock);
      ehlo = await client.command("EHLO apim-monitor.local", [250]);
    }

    if (cfg.user) {
      const pass = cfg.pass ?? "";
      const caps = ehlo.text.toUpperCase();
      if (caps.includes("PLAIN")) {
        const token = Buffer.from(`\0${cfg.user}\0${pass}`, "utf8").toString("base64");
        await client.command(`AUTH PLAIN ${token}`, [235]);
      } else {
        await client.command("AUTH LOGIN", [334]);
        await client.command(Buffer.from(cfg.user, "utf8").toString("base64"), [334]);
        await client.command(Buffer.from(pass, "utf8").toString("base64"), [235]);
      }
    }

    await client.command(`MAIL FROM:<${cfg.from}>`, [250]);
    for (const rcpt of cfg.to) {
      await client.command(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await client.command("DATA", [354]);
    await client.writeRaw(buildMimeMessage(cfg.from, cfg.to, message));
    const dataReply = await client.readReply();
    if (dataReply.code !== 250) {
      throw new Error(`SMTP DATA ${dataReply.code}: ${dataReply.text}`);
    }
    try {
      await client.command("QUIT", [221, 250]);
    } catch {
      // Certains serveurs ferment immédiatement après QUIT ou DATA
    }
  } finally {
    clearTimeout(timer);
    client.destroy();
    activeSock.destroy();
  }
}
