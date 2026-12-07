// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";

/**
 * Escouade (#409) : pourquoi le partage privé a retenu un envoi qui n'est pas un passage de relais,
 * tel que la colonne « Décision » du registre le dit sous « Refusé ».
 *
 * Deux lignes portent ces codes :
 * - `mcp.call_rejected`, dans `refusal` : un envoi par une application connectée que le partage
 *   privé a retenu (`server/src/plugins/plugin-store/calls.ts`). La colonne ne lisait que
 *   `person_declined` et `approval`, et disait « Refusé » seul pour celles-ci ;
 * - `agent.escalation_refused`, dans `reason` : une question `ask_person` que d'autres personnes
 *   que le propriétaire auraient lue (une conversation de groupe, un canal partagé), retenue par le
 *   partage privé (`server/src/agents/handoff-tool.ts`).
 *
 * Un passage de relais a ses propres phrases (`relais.ts`), qui nomment le collègue IA d'une autre
 * personne. Ici, le public est d'autres personnes, sans plus de précision : la ligne ne le garde pas.
 * Les phrases sont construites à l'appel, pour suivre la langue de l'interface.
 */
const MOTIFS: Readonly<Record<string, () => string>> = {
  // Le propriétaire, à la carte du partage.
  private_share_denied: () =>
    t(
      "L'agent a refusé de partager une information privée avec d'autres personnes.",
      "A person declined to share private information with other people.",
    ),
  // Avant toute carte : elle ne l'aurait pas montré en entier (#217).
  private_share_not_shown_whole: () =>
    t(
      "Refusé avant d'être demandé à l'agent : la carte de validation n'aurait pas montré en entier ce qui serait parti.",
      "Refused before asking a person: the approval card would not have shown in full what would have been shared.",
    ),
  /*
   * Un envoi par application dont le partage attendait encore la réponse du propriétaire : rien
   * n'est parti, et personne n'a rien refusé. La phrase ne lui prête pas de refus.
   */
  private_share_pending: () =>
    t(
      "Non envoyé : le partage d'une information privée attendait encore l'accord de l'agent.",
      "Not sent: sharing private information was still waiting for a person's permission.",
    ),
  /*
   * Escouade (#511, point 5) : le même envoi rejoué après l'accord de l'agent, avant sa reprise. Il
   * avait répondu : rien n'attendait plus son accord, l'envoi part à la reprise, pas de cet appel.
   */
  private_share_awaiting_resume: () =>
    t(
      "Non envoyé d'ici : l'agent avait déjà autorisé ce partage d'une information privée, qui part à la reprise de son accord.",
      "Not sent from here: a person had already allowed sharing this private information, which goes out when that permission is carried out.",
    ),
  /*
   * Escouade (#441) : trois autres cas où personne n'a refusé, que la colonne disait « L'agent a
   * refusé… » (`private_share_denied`). Aucun échange où lui demander ; la demande retirée avant sa
   * réponse ; son accord donné, mais qui n'a pas pu servir (#458).
   */
  private_share_no_run: () =>
    t(
      "Non envoyé : le partage d'une information privée demande l'accord de l'agent, et cet envoi ne venait d'aucun échange où le lui demander.",
      "Not sent: sharing private information needs a person's permission, and this send was not part of a run that could ask for it.",
    ),
  private_share_withdrawn: () =>
    t(
      "Non envoyé : la demande de partage d'une information privée a été retirée avant que l'agent y réponde.",
      "Not sent: the request to share private information was withdrawn before a person answered it.",
    ),
  private_share_not_carried_out: () =>
    t(
      "Non envoyé : l'agent avait autorisé ce partage d'une information privée, mais son accord n'a pas pu servir.",
      "Not sent: a person allowed sharing this private information, but the permission could not be used.",
    ),
};

/** Les motifs que la colonne sait dire, pour les tests. */
export const MOTIFS_DU_PARTAGE_PRIVE: readonly string[] = Object.keys(MOTIFS);

/** Le motif d'un envoi retenu par le partage privé, en phrase, ou rien pour un autre code. */
export function motifDuPartagePrive(code: unknown): string | undefined {
  if (typeof code !== "string" || !Object.hasOwn(MOTIFS, code))
    return undefined;
  return MOTIFS[code]?.();
}
