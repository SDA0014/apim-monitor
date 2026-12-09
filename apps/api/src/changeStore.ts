import type { DatabaseSync } from "node:sqlite";

// Mémorise les changements déjà notifiés (par connexion) pour ne jamais les renvoyer.
export class ChangeSeenRepo {
  constructor(private db: DatabaseSync) {
    const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
    db.prepare("DELETE FROM changes_seen WHERE seen_at < ?").run(cutoff);
  }

  count(connectionId: string): number {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM changes_seen WHERE connection_id = ?").get(connectionId) as unknown as { n: number };
    return r.n;
  }

  // true si l'événement est nouveau.
  markSeen(connectionId: string, eventId: string): boolean {
    return (
      this.db
        .prepare("INSERT OR IGNORE INTO changes_seen (connection_id, event_id, seen_at) VALUES (?, ?, ?)")
        .run(connectionId, eventId, new Date().toISOString()).changes > 0
    );
  }
}
