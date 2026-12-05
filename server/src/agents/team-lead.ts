// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#81) : le marqueur de chef d'équipe, tel que l'écran le lit et l'écrit.
 *
 * Le stockage est celui de #80 : la clé booléenne `teamLead` de `agents.configuration`, sans
 * migration, et `teamLeadFromPackage`, que seule la synchronisation du paquet écrit. Ce module ne
 * l'écrit jamais.
 *
 * LA RÈGLE « LE PAQUET L'EMPORTE SUR CE QU'IL DÉCLARE, L'ÉCRAN AJOUTE » (spec 01, §1), vue d'ici :
 *
 *  - `teamLeadFromPackage: true` : le marqueur est au nom du paquet. Il revient à chaque démarrage,
 *    donc l'écran n'a pas d'interrupteur (« Vient du paquet ») et l'écriture refuse de le retirer.
 *  - `teamLeadFromPackage: false` : un administrateur l'avait posé avant que le paquet le déclare
 *    (`declaredTeamLead` de `tenant-package.ts`), et le crédit lui reste. C'est un marqueur
 *    d'administrateur, traité comme un droit `bot` qu'il avait accordé avant le paquet (décision du
 *    pilotage, PR 146) : il garde son interrupteur. Retiré, le paquet le redonne au démarrage
 *    suivant, à son nom, comme il redonne ce droit. L'écran le dit (`alsoByAdmin`). La clé ne vit
 *    que tant que le paquet déclare le marqueur : `keptTeamLead` la retire d'un collègue que le paquet
 *    décrit encore, et l'`UPDATE` des collègues sortis du paquet (retirés ou renommés) des autres, en
 *    gardant le `teamLead` de l'administrateur.
 *  - Sans la clé, le marqueur est celui d'un administrateur : la synchronisation le garde, et l'écran
 *    le pose et le retire.
 *  - Seul un collègue INTÉGRÉ (`agents.type = 'built_in'`) est chef d'équipe. C'est le type de la
 *    ligne, pas le `builtIn` de la page d'un collègue (`endpoint === managedEndpoint`) : un collègue
 *    créé à l'écran quand un Bot géré existe est enregistré `remote_ag_ui` et ne peut pas être
 *    marqué. La lecture applique la même garde : un `teamLead` laissé sur une ligne distante (un
 *    collègue du paquet marqué à l'écran puis redéclaré distant sans adresse, que la synchronisation
 *    écarte sans réécrire sa ligne) ne fait pas un chef d'équipe.
 *
 * La consultation (#82) relit le marqueur par `teamLeadOf`, à chaque tour et à chaque appel
 * (`porteLeMarqueur`, `agents/equipe.ts`, depuis #150) : l'écran et la consultation lisent le même.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import { agentProfiles, agents, pluginGrants } from "../db/schema";
import { PACKAGE_GRANT } from "../tenant-package";
import { HANDOFF_GRANT } from "./handoff";

/** Ce que la page d'un collègue IA sait du marqueur. */
export type TeamLead = {
  /** Chef d'équipe : un collègue intégré dont la configuration porte `teamLead: true`. */
  on: boolean;
  /**
   * Au nom du paquet (`teamLeadFromPackage: true`) : il revient à chaque démarrage, et l'écran ne
   * peut pas le retirer. L'écran dit « Vient du paquet » et n'a pas d'interrupteur.
   */
  fromPackage: boolean;
  /**
   * Un administrateur l'avait marqué avant que le paquet le déclare (`teamLeadFromPackage: false`) :
   * le crédit lui reste, et l'interrupteur aussi. Le paquet le déclare pourtant : retiré à l'écran,
   * il revient au démarrage suivant, au nom du paquet. S'il cesse de le déclarer, le marqueur reste.
   */
  alsoByAdmin: boolean;
  /** Il peut être marqué : un collègue intégré. Un collègue distant ne l'est jamais en v1. */
  markable: boolean;
};

/** Ce qu'on dit d'un collègue dont on ne sait rien : ni marqué, ni marquable. */
export const NOT_TEAM_LEAD: TeamLead = {
  on: false,
  fromPackage: false,
  alsoByAdmin: false,
  markable: false,
};

/**
 * La configuration enregistrée, en objet. Un ancien bureau l'écrivait en chaîne JSON, que la
 * synchronisation de #80 lit aussi (`storedConfiguration` de `tenant-package.ts`).
 */
function configurationObject(value: unknown): Record<string, unknown> | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

/** Le marqueur d'une ligne de `agents`, d'après son type et sa configuration. */
export function teamLeadOf(type: string, configuration: unknown): TeamLead {
  const markable = type === "built_in";
  const stored = configurationObject(configuration);
  if (!markable || stored?.teamLead !== true) {
    return { ...NOT_TEAM_LEAD, markable };
  }
  return {
    on: true,
    fromPackage: stored.teamLeadFromPackage === true,
    alsoByAdmin: stored.teamLeadFromPackage === false,
    markable,
  };
}

export type TeamLeadRefusal = "remote" | "from_package";

/**
 * Les deux refus de l'écriture, lus par un administrateur sur la page du collègue IA.
 *
 * En anglais comme toutes les phrases du serveur : l'interface les dit en français
 * (`app/src/lib/i18n/server-words.ts`).
 */
export const TEAM_LEAD_REFUSALS: Readonly<Record<TeamLeadRefusal, string>> = {
  /*
   * Vrai pour les deux collègues que la règle écarte (#151) : celui qui est relié à sa propre adresse,
   * et celui qu'un déploiement à `MANAGED_AGENT_AG_UI_URL` enregistre à cette adresse quand on le crée
   * dans l'interface, et que sa page dit pourtant « Intégré ».
   */
  remote:
    "This Bot can't be a team lead: it is linked to an address, its own or the one this deployment gives Bots created in the app. Only a Bot this server runs itself can be one.",
  from_package:
    "The deployment package makes this Bot a team lead, so it would be one again at the next restart. Remove team_lead from it in the package instead.",
};

export class TeamLeadRefusedError extends Error {
  constructor(readonly reason: TeamLeadRefusal) {
    super(TEAM_LEAD_REFUSALS[reason]);
    this.name = "TeamLeadRefusedError";
  }
}

/**
 * La configuration après le geste de l'administrateur, ou un refus, ou rien à faire.
 *
 * Pure, pour que chaque règle se teste sans base. Ne touche jamais à `teamLeadFromPackage`.
 */
export function teamLeadChange(
  type: string,
  configuration: unknown,
  on: boolean,
):
  | { refused: TeamLeadRefusal }
  | { unchanged: true }
  | { configuration: Record<string, unknown> } {
  const current = teamLeadOf(type, configuration);
  if (!current.markable) return { refused: "remote" };
  if (current.on === on) return { unchanged: true };
  if (!on && current.fromPackage) return { refused: "from_package" };
  const next = { ...(configurationObject(configuration) ?? {}) };
  if (on) next.teamLead = true;
  else delete next.teamLead;
  return { configuration: next };
}

/** Ce que l'écriture rend : si elle a changé quelque chose, et le marqueur tel qu'il est. */
export type TeamLeadWrite = { changed: boolean; teamLead: TeamLead };

/**
 * Lire et écrire le marqueur, et dire quels droits `bot` viennent du paquet.
 *
 * Rangé dans le magasin des plugins (`createPluginStore`), qui tient déjà les droits `bot` : c'est
 * lui que la route de la page d'un collègue reçoit. Seul un administrateur y arrive : la route
 * vérifie le rôle avant d'appeler quoi que ce soit ici.
 */
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function teamLeadMethods(database: Database) {
  /** La ligne d'un collègue qui existe encore, avec son type et sa configuration. */
  const liveRow = (
    executor: Pick<Database, "select"> | Pick<Transaction, "select">,
    agentId: string,
  ) =>
    executor
      .select({ type: agents.type, configuration: agents.configuration })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(and(eq(agents.id, agentId), isNull(agentProfiles.deletedAt)))
      .limit(1);

  return {
    /** Le marqueur d'un collègue, ou `undefined` s'il n'existe pas (ou plus). */
    async teamLeadOf(agentId: string): Promise<TeamLead | undefined> {
      const [row] = await liveRow(database, agentId);
      return row ? teamLeadOf(row.type, row.configuration) : undefined;
    },

    /**
     * Marquer ou démarquer un collègue, sous verrou de sa ligne.
     *
     * `undefined` s'il n'existe pas. Lève `TeamLeadRefusedError` pour un collègue distant, et pour
     * un marqueur au nom du paquet qu'on voudrait retirer. Un geste qui ne change rien
     * n'écrit rien : la route n'inscrit alors rien au registre.
     */
    async setTeamLead(
      agentId: string,
      on: boolean,
    ): Promise<TeamLeadWrite | undefined> {
      return database.transaction(async (transaction) => {
        await transaction
          .select({ id: agents.id })
          .from(agents)
          .where(eq(agents.id, agentId))
          .for("update");
        const [row] = await liveRow(transaction, agentId);
        if (!row) return undefined;
        const change = teamLeadChange(row.type, row.configuration, on);
        if ("refused" in change) throw new TeamLeadRefusedError(change.refused);
        if ("unchanged" in change) {
          return {
            changed: false,
            teamLead: teamLeadOf(row.type, row.configuration),
          };
        }
        await transaction
          .update(agents)
          .set({ configuration: change.configuration, updatedAt: new Date() })
          .where(eq(agents.id, agentId));
        return {
          changed: true,
          teamLead: teamLeadOf(row.type, change.configuration),
        };
      });
    },

    /**
     * Les collègues que celui-ci peut solliciter PARCE QUE le paquet le déclare (`can_ask`).
     *
     * À part de `botsReachableFrom`, que la boucle d'exécution lit pour chaque relais : l'origine
     * d'un droit ne regarde que l'écran. Un droit qu'un administrateur avait posé avant que le paquet
     * le déclare garde son nom (#80) : il n'est pas ici, et garde son interrupteur.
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
