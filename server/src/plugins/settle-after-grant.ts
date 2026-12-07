// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { DEPLOYMENT_INITIATOR } from "../audit";
import type { SettleCause } from "./plugin-store/app-access";
import type { PluginStore } from "./store";

/**
 * Escouade (#597) : après un don d'application à ce collègue IA, ferme `satisfied` les demandes en
 * attente qu'il rend sans objet (`settleAppAccessRequests`), et rend leurs identifiants. Les quatre
 * routes qui donnent une application l'appellent : la validation d'une demande, une action donnée
 * seule, les actions enregistrées ensemble, le don du propriétaire. Et, depuis #657, les dons
 * d'office (`personal-defaults.ts`) : Routines à chaque collègue IA, et dans l'édition personnelle
 * chaque application à chaque collègue IA.
 *
 * ICI, À PART DES ROUTES (#657). Les dons d'office ne passent par aucune route, et
 * `route-groups/grants.ts` lit déjà `personal-defaults.ts` : ce module ne dépend que du registre et
 * des types, et chacun des deux chemins l'appelle, sans copie.
 *
 * APRÈS LE DON, ET À PART. Le don est écrit, et inscrit au registre, avant cet appel. Une clôture
 * qui échoue ne le défait pas et ne change pas la réponse : avant, elle répondait 500 pour un don
 * déjà fait, l'enregistrement groupé perdait sa ligne `plugin.grants_changed`, et l'administrateur
 * qui validait de nouveau une demande déjà validée recevait un 409. L'échec s'inscrit au registre
 * (`app_access.satisfy_failed`), et les demandes qu'elle n'a pas closes restent en attente : le
 * prochain don ou la prochaine validation sur ce collègue IA les reprend. Tout ce que la clôture lit
 * l'est avant de fermer une demande ; seule l'inscription qui suit une fermeture peut encore échouer
 * après elle (voir `settleAppAccessRequests`).
 *
 * LE NOM DE L'ERREUR SEUL, au registre comme au journal, jamais son message : celui d'une erreur de
 * la base peut porter des lignes. Une inscription qui échoue à son tour ne laisse qu'une ligne au
 * journal ; la réponse reste celle du don.
 */
export async function settleAfterGrant(
  store: Pick<PluginStore, "settleAppAccessRequests" | "recordAppAccessEvent">,
  input: { agentId: string; after: SettleCause; composioConfigured: boolean },
): Promise<string[]> {
  try {
    return (await store.settleAppAccessRequests(input)).map(
      (settled) => settled.id,
    );
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    console.warn(
      JSON.stringify({ type: "demandes-satisfaites-en-echec", erreur: name }),
    );
    try {
      await store.recordAppAccessEvent({
        eventType: "app_access.satisfy_failed",
        targetId: input.after.app,
        initiator: DEPLOYMENT_INITIATOR,
        payload: { bot: input.agentId, after: input.after, error: name },
      });
    } catch (again) {
      console.warn(
        JSON.stringify({
          type: "demandes-satisfaites-en-echec-non-inscrit",
          erreur: again instanceof Error ? again.name : typeof again,
        }),
      );
    }
    return [];
  }
}
