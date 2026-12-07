// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#81, spec 16) : l'origine des droits `bot` d'un collègue IA, pour sa page.
 *
 * Un droit que le paquet déclare (`can_ask`) revient à chaque démarrage : l'écran le dit « Vient du
 * paquet », sans interrupteur. Un droit qu'un administrateur avait posé avant que le paquet le
 * déclare garde son nom (#80) : il n'est pas ici, et garde son interrupteur.
 *
 * Venu de `team-lead.ts`, retiré avec le marqueur de chef d'équipe par la spec 16 : cette lecture ne
 * dépendait pas du marqueur.
 */
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { pluginGrants } from "../db/schema";
import { PACKAGE_GRANT } from "../tenant-package";
import { HANDOFF_GRANT } from "./handoff";

/**
 * Rangé dans le magasin des plugins (`createPluginStore`), qui tient déjà les droits `bot` : c'est
 * lui que la route de la page d'un collègue reçoit.
 */
export function droitsDuPaquetMethods(database: Database) {
  return {
    /**
     * Les collègues que celui-ci peut solliciter PARCE QUE le paquet le déclare (`can_ask`).
     *
     * À part de `botsReachableFrom`, que la boucle d'exécution lit pour chaque relais : l'origine
     * d'un droit ne regarde que l'écran.
     */
    async packageBotGrants(agentId: string): Promise<string[]> {
      const rows = await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, HANDOFF_GRANT),
            eq(pluginGrants.agentId, agentId),
            eq(pluginGrants.grantedBy, PACKAGE_GRANT),
          ),
        );
      return rows.map(({ ref }) => ref);
    },
  };
}
