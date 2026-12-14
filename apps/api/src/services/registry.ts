import { ClientSecretCredential, DefaultAzureCredential } from "@azure/identity";
import type { ConnectionRepo } from "../connections.js";
import { HttpError } from "../errors.js";
import type { ThresholdRepo } from "../thresholds.js";
import type { MetricsService } from "../types.js";
import { LogAnalyticsService } from "./logs.service.js";
import { MockService } from "./mock.service.js";

// Un service de métriques par connexion, créé à la demande et gardé en cache.
// Toute modification ou suppression d'une connexion doit appeler invalidate().
export class MetricsRegistry {
  private cache = new Map<string, MetricsService>();

  constructor(
    private repo: ConnectionRepo,
    private includeActor = false, // exposer l'auteur des changements (donnée personnelle): non par défaut
    private thresholds?: ThresholdRepo,
  ) {}

  // Pour les requêtes courantes: uniquement les connexions actives.
  get(id: string): MetricsService | undefined {
    const conn = this.repo.get(id);
    if (!conn?.enabled) return undefined;
    let svc = this.cache.get(id);
    if (!svc) {
      svc = this.build(id);
      if (svc) this.cache.set(id, svc);
    }
    return svc;
  }

  // Pour le test de connexion: construit un service neuf, même si la connexion est désactivée.
  build(id: string): MetricsService | undefined {
    const conn = this.repo.get(id);
    if (!conn) return undefined;
    const getThresholds = this.thresholds
      ? (apiId?: string) => (apiId ? this.thresholds!.getForApi(id, apiId) : this.thresholds!.get(id))
      : undefined;
    const listApiIpOverrides = this.thresholds
      ? () => this.thresholds!.listApiOverrides(id).map((o) => ({ apiId: o.apiId, allowedIps: o.thresholds.allowedIps }))
      : () => [];
    const hasDynamicBaseline = this.thresholds
      ? () => this.thresholds!.get(id).dynamicBaseline || this.thresholds!.listApiOverrides(id).some((o) => o.thresholds.dynamicBaseline)
      : () => false;
    if (conn.kind === "mock") return new MockService(this.includeActor, getThresholds, listApiIpOverrides);

    const creds = this.repo.credentials(id);
    if (conn.auth === "service_principal" && !creds) {
      throw new HttpError(409, "Connexion incomplète: tenant, client ou secret manquant");
    }
    const credential = creds
      ? new ClientSecretCredential(creds.tenantId, creds.clientId, creds.clientSecret)
      : new DefaultAzureCredential();
    return new LogAnalyticsService(
      conn.workspaceId!,
      credential,
      this.includeActor,
      conn.activityWorkspaceId,
      getThresholds,
      listApiIpOverrides,
      hasDynamicBaseline,
    );
  }

  invalidate(id: string) {
    this.cache.delete(id);
  }
}
