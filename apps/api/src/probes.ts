import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "./crypto.js";
import { HttpError } from "./errors.js";
import { pinnedFetch } from "./netGuard.js";
import { assertAllowedChannelUrl, assertResolvedHostPublic } from "./notify.js";

export type ProbeMethod = "GET" | "HEAD" | "POST";

export type SyntheticProbeDto = {
  id: string;
  connectionId: string;
  apiId: string;
  name: string;
  url: string;
  method: ProbeMethod;
  hasHeaders: boolean;
  headerKeys: string[];
  expectedStatus: number;
  maxLatencyMs: number;
  intervalSeconds: number;
  timeoutMs: number;
  enabled: boolean;
  lastCheckedAt: string | null;
  lastOk: boolean | null;
  lastStatus: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SyntheticProbeInput = {
  connectionId: string;
  apiId: string;
  name: string;
  url: string;
  method?: ProbeMethod;
  headers?: Record<string, string>;
  clearHeaders?: boolean;
  expectedStatus?: number;
  maxLatencyMs?: number;
  intervalSeconds?: number;
  timeoutMs?: number;
  enabled?: boolean;
};

export type ProbeResultDto = {
  id: number;
  probeId: string;
  checkedAt: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error: string | null;
};

type ProbeRow = {
  id: string;
  connection_id: string;
  api_id: string;
  name: string;
  url: string;
  method: ProbeMethod;
  headers_enc: string | null;
  expected_status: number;
  max_latency_ms: number;
  interval_seconds: number;
  timeout_ms: number;
  enabled: number;
  last_checked_at: string | null;
  last_ok: number | null;
  last_status: number | null;
  last_latency_ms: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

type ResultRow = {
  id: number;
  probe_id: string;
  checked_at: string;
  ok: number;
  status_code: number | null;
  latency_ms: number;
  error: string | null;
};

function parseHeaders(key: Buffer, blob: string | null): Record<string, string> {
  if (!blob) return {};
  try {
    const raw = JSON.parse(decrypt(key, blob)) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string" && k.trim()) out[k.trim()] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export class SyntheticProbeRepo {
  constructor(
    private db: DatabaseSync,
    private key: Buffer,
  ) {}

  private toDto = (r: ProbeRow): SyntheticProbeDto => {
    const hdrs = parseHeaders(this.key, r.headers_enc);
    const headerKeys = Object.keys(hdrs);
    return {
      id: r.id,
      connectionId: r.connection_id,
      apiId: r.api_id,
      name: r.name,
      url: r.url,
      method: r.method,
      hasHeaders: headerKeys.length > 0,
      headerKeys,
      expectedStatus: r.expected_status,
      maxLatencyMs: r.max_latency_ms,
      intervalSeconds: r.interval_seconds,
      timeoutMs: r.timeout_ms,
      enabled: Boolean(r.enabled),
      lastCheckedAt: r.last_checked_at,
      lastOk: r.last_ok === null ? null : Boolean(r.last_ok),
      lastStatus: r.last_status,
      lastLatencyMs: r.last_latency_ms,
      lastError: r.last_error,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  };

  list(connectionId: string): SyntheticProbeDto[] {
    const rows = this.db
      .prepare("SELECT * FROM synthetic_probes WHERE connection_id = ? ORDER BY api_id, name")
      .all(connectionId) as unknown as ProbeRow[];
    return rows.map(this.toDto);
  }

  listAllEnabled(): SyntheticProbeDto[] {
    const rows = this.db
      .prepare("SELECT * FROM synthetic_probes WHERE enabled = 1 ORDER BY connection_id, api_id")
      .all() as unknown as ProbeRow[];
    return rows.map(this.toDto);
  }

  listDue(nowMs = Date.now()): SyntheticProbeDto[] {
    return this.listAllEnabled().filter((p) => {
      if (!p.lastCheckedAt) return true;
      const last = Date.parse(p.lastCheckedAt);
      if (!Number.isFinite(last)) return true;
      return nowMs - last >= p.intervalSeconds * 1000;
    });
  }

  get(id: string): SyntheticProbeDto | undefined {
    const row = this.db.prepare("SELECT * FROM synthetic_probes WHERE id = ?").get(id) as unknown as ProbeRow | undefined;
    return row && this.toDto(row);
  }

  getDecryptedHeaders(id: string): Record<string, string> {
    const row = this.db
      .prepare("SELECT headers_enc FROM synthetic_probes WHERE id = ?")
      .get(id) as unknown as { headers_enc: string | null } | undefined;
    return row ? parseHeaders(this.key, row.headers_enc) : {};
  }

  create(input: SyntheticProbeInput): SyntheticProbeDto {
    assertAllowedChannelUrl(input.url, "webhook", []);
    const id = randomUUID();
    const now = new Date().toISOString();
    const headersEnc = input.headers && Object.keys(input.headers).length ? encrypt(this.key, JSON.stringify(input.headers)) : null;
    this.db
      .prepare(
        `INSERT INTO synthetic_probes
          (id, connection_id, api_id, name, url, method, headers_enc, expected_status, max_latency_ms, interval_seconds, timeout_ms, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.connectionId,
        input.apiId.trim(),
        input.name.trim(),
        input.url.trim(),
        input.method ?? "GET",
        headersEnc,
        input.expectedStatus ?? 200,
        input.maxLatencyMs ?? 3000,
        input.intervalSeconds ?? 60,
        input.timeoutMs ?? 5000,
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    return this.get(id)!;
  }

  update(id: string, input: Partial<SyntheticProbeInput>): SyntheticProbeDto | undefined {
    const existing = this.db.prepare("SELECT * FROM synthetic_probes WHERE id = ?").get(id) as unknown as ProbeRow | undefined;
    if (!existing) return undefined;
    const url = input.url ? input.url.trim() : existing.url;
    if (input.url) assertAllowedChannelUrl(url, "webhook", []);

    let headersEnc = existing.headers_enc;
    if (input.clearHeaders) {
      headersEnc = null;
    } else if (input.headers !== undefined) {
      headersEnc = Object.keys(input.headers).length ? encrypt(this.key, JSON.stringify(input.headers)) : null;
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE synthetic_probes
         SET api_id = ?, name = ?, url = ?, method = ?, headers_enc = ?, expected_status = ?, max_latency_ms = ?, interval_seconds = ?, timeout_ms = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.apiId?.trim() ?? existing.api_id,
        input.name?.trim() ?? existing.name,
        url,
        input.method ?? existing.method,
        headersEnc,
        input.expectedStatus ?? existing.expected_status,
        input.maxLatencyMs ?? existing.max_latency_ms,
        input.intervalSeconds ?? existing.interval_seconds,
        input.timeoutMs ?? existing.timeout_ms,
        input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled,
        now,
        id,
      );
    return this.get(id);
  }

  delete(id: string): boolean {
    const res = this.db.prepare("DELETE FROM synthetic_probes WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }

  recordResult(
    probeId: string,
    result: { checkedAt: string; ok: boolean; statusCode: number | null; latencyMs: number; error: string | null },
  ): ProbeResultDto {
    const info = this.db
      .prepare(
        "INSERT INTO probe_results (probe_id, checked_at, ok, status_code, latency_ms, error) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        probeId,
        result.checkedAt,
        result.ok ? 1 : 0,
        result.statusCode,
        Math.max(0, Math.round(result.latencyMs)),
        result.error ? result.error.slice(0, 300) : null,
      );

    this.db
      .prepare(
        `UPDATE synthetic_probes
         SET last_checked_at = ?, last_ok = ?, last_status = ?, last_latency_ms = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        result.checkedAt,
        result.ok ? 1 : 0,
        result.statusCode,
        Math.max(0, Math.round(result.latencyMs)),
        result.error ? result.error.slice(0, 300) : null,
        result.checkedAt,
        probeId,
      );

    // Conserve uniquement les 200 derniers résultats par sonde.
    this.db
      .prepare(
        `DELETE FROM probe_results
         WHERE probe_id = ? AND id NOT IN (
           SELECT id FROM probe_results WHERE probe_id = ? ORDER BY checked_at DESC, id DESC LIMIT 200
         )`,
      )
      .run(probeId, probeId);

    return {
      id: Number(info.lastInsertRowid),
      probeId,
      checkedAt: result.checkedAt,
      ok: result.ok,
      statusCode: result.statusCode,
      latencyMs: Math.max(0, Math.round(result.latencyMs)),
      error: result.error ? result.error.slice(0, 300) : null,
    };
  }

  listResults(probeId: string, limit = 30): ProbeResultDto[] {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = this.db
      .prepare("SELECT * FROM probe_results WHERE probe_id = ? ORDER BY checked_at DESC, id DESC LIMIT ?")
      .all(probeId, safeLimit) as unknown as ResultRow[];
    return rows.map((r) => ({
      id: r.id,
      probeId: r.probe_id,
      checkedAt: r.checked_at,
      ok: Boolean(r.ok),
      statusCode: r.status_code,
      latencyMs: r.latency_ms,
      error: r.error,
    }));
  }
}

export async function runSyntheticProbe(
  probe: Pick<SyntheticProbeDto, "url" | "method" | "expectedStatus" | "maxLatencyMs" | "timeoutMs">,
  headers: Record<string, string>,
  opts?: {
    fetchImpl?: typeof fetch;
    lookupImpl?: (host: string, options: { all: true }) => Promise<{ address: string }[]>;
  },
): Promise<{ checkedAt: string; ok: boolean; statusCode: number | null; latencyMs: number; error: string | null }> {
  const fetchImpl = opts?.fetchImpl ?? pinnedFetch;
  const checkedAt = new Date().toISOString();
  let target: URL;
  try {
    target = assertAllowedChannelUrl(probe.url, "webhook", []);
    if (opts?.lookupImpl || fetchImpl === pinnedFetch) {
      await assertResolvedHostPublic(target.hostname, opts?.lookupImpl);
    }
  } catch (e) {
    const msg = e instanceof HttpError || e instanceof Error ? e.message : String(e);
    return { checkedAt, ok: false, statusCode: null, latencyMs: 0, error: msg.slice(0, 300) };
  }

  const started = performance.now();
  try {
    const res = await fetchImpl(target.toString(), {
      method: probe.method,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(Math.max(500, probe.timeoutMs)),
    });
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    if (res.status !== probe.expectedStatus) {
      return {
        checkedAt,
        ok: false,
        statusCode: res.status,
        latencyMs,
        error: `HTTP ${res.status} (attendu ${probe.expectedStatus})`,
      };
    }
    if (latencyMs > probe.maxLatencyMs) {
      return {
        checkedAt,
        ok: false,
        statusCode: res.status,
        latencyMs,
        error: `Latence ${latencyMs} ms > seuil ${probe.maxLatencyMs} ms`,
      };
    }
    return { checkedAt, ok: true, statusCode: res.status, latencyMs, error: null };
  } catch (e) {
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    return {
      checkedAt,
      ok: false,
      statusCode: null,
      latencyMs,
      error: (e instanceof Error ? e.message : String(e)).slice(0, 300),
    };
  }
}
