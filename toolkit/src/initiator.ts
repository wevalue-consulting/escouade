/**
 * What caused a turn, or a row on the audit trail, where `actorUserId` is only whose authority it
 * borrowed. Re-exported from audit.ts, which is where the rest of the server reads it.
 */
export type AuditInitiator =
  | { kind: "person" }
  | { kind: "deployment" }
  | { kind: "routine"; id: string }
  | { kind: "responsibility"; id: string }
  | { kind: "memory"; id: string }
  | { kind: "handoff"; id: string; origin?: AuditInitiator }
  /**
   * Escouade (#82) : un chef d'équipe qui consulte un collègue de son équipe (`run_subagent` avec
   * `colleague`). `id` est l'identifiant du tour du chef d'équipe, `origin` ce qui a lancé la
   * demande, toujours la racine, comme pour `handoff`. Le tour du spécialiste ne fait que lire :
   * `restrictToolsForRun` et la porte de chaque appel le lisent (`server/src/agents/consultation.ts`).
   */
  | { kind: "consultation"; id: string; origin?: AuditInitiator };
