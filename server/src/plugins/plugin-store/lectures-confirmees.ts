// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#887) : les confirmations de lecture en base. Ce qu'elles sont, et pourquoi elles
 * tiennent ou non : `../lecture-confirmee.ts`.
 *
 * - **Confirmer** est un changement : il élargit ce qui s'appelle sans carte. La ligne et sa trace
 *   s'écrivent dans la même transaction (`trace-obligatoire.ts`) ; un registre qui refuse la trace
 *   défait la confirmation.
 * - **Retirer** une confirmation, à la main ou parce que l'outil a changé, est un geste d'arrêt : il
 *   se fait même quand le registre est en panne, et sa ligne s'écrit après, au mieux.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AuditStore } from "../../audit";
import type { Database } from "../../db/client";
import { reasonWithoutStatement } from "../../db/query-failure";
import { enterpriseSettings, mcpServers, mcpTools } from "../../db/schema";
import { inscription } from "../../trace-obligatoire";
import { type CatalogueEntry, catalogueEntry } from "../catalogue";
import {
  type ConfirmationDeLecture,
  cleDeLectureConfirmee,
  empreinteDeLecture,
  type LectureConfirmeeEnregistree,
  lectureConfirmeeTient,
  lectureEnregistree,
  type OutilRelu,
  PREFIXE_LECTURE_CONFIRMEE,
  prefixeDesLecturesDe,
  type RefusDeConfirmation,
  refusDeConfirmation,
  type ServeurRelu,
} from "../lecture-confirmee";
import type { StoreContext } from "./context";
import { recordWithoutStopping } from "./record-without-stopping";

/** Les colonnes de `mcp_tools` que relit une confirmation. */
export const outilRelu = {
  name: mcpTools.name,
  description: mcpTools.description,
  inputSchema: mcpTools.inputSchema,
  effect: mcpTools.effect,
  destructive: mcpTools.destructive,
  unclassified: mcpTools.unclassified,
  declaredRead: mcpTools.declaredRead,
};

/** Une clé de confirmation, sans `LIKE` : `_` y serait un joker. */
const commencePar = (prefixe: string) =>
  sql`starts_with(${enterpriseSettings.key}, ${prefixe})`;

/**
 * Toutes les confirmations enregistrées, par ref `<serveur>/<outil>`. Une lecture pour toute une
 * liste : il n'y en a qu'une par outil confirmé.
 */
export async function lecturesEnregistrees(
  database: Database,
): Promise<Map<string, LectureConfirmeeEnregistree>> {
  const rows = await database
    .select({ key: enterpriseSettings.key, value: enterpriseSettings.value })
    .from(enterpriseSettings)
    .where(commencePar(PREFIXE_LECTURE_CONFIRMEE));
  const lues = new Map<string, LectureConfirmeeEnregistree>();
  for (const row of rows) {
    const lue = lectureEnregistree(row.value);
    if (lue) lues.set(row.key.slice(PREFIXE_LECTURE_CONFIRMEE.length), lue);
  }
  return lues;
}

/**
 * Les refs `<serveur>/<outil>` dont la confirmation tient, pour un lecteur qui classe tous les outils
 * de l'instance d'un coup (« Que se passerait-il si… », le vocabulaire des règles). Ne relit que les
 * outils des serveurs qui ont une confirmation : rien de plus qu'une lecture quand il n'y en a pas.
 */
export async function lecturesQuiTiennent(
  database: Database,
): Promise<Set<string>> {
  const enregistrees = await lecturesEnregistrees(database);
  if (enregistrees.size === 0) return new Set();
  const serverIds = [
    ...new Set([...enregistrees.keys()].map((ref) => ref.split("/")[0] ?? "")),
  ];
  const [serveurs, outils] = await Promise.all([
    database
      .select({
        id: mcpServers.id,
        url: mcpServers.url,
        provenance: mcpServers.provenance,
      })
      .from(mcpServers)
      .where(inArray(mcpServers.id, serverIds)),
    database
      .select({ serverId: mcpTools.serverId, ...outilRelu })
      .from(mcpTools)
      .where(inArray(mcpTools.serverId, serverIds)),
  ]);
  const parId = new Map(serveurs.map((serveur) => [serveur.id, serveur]));
  const tiennent = new Set<string>();
  for (const outil of outils) {
    const ref = `${outil.serverId}/${outil.name}`;
    const serveur = parId.get(outil.serverId);
    if (
      serveur &&
      lectureConfirmeeTient(
        enregistrees.get(ref),
        catalogueEntry(outil.serverId),
        serveur,
        outil,
      )
    )
      tiennent.add(ref);
  }
  return tiennent;
}

/**
 * Si un administrateur a confirmé cet outil en lecture, et que la confirmation tient pour l'outil
 * tel qu'il est enregistré. Rien n'est lu en base pour un outil qui ne peut pas être confirmé : une
 * application du catalogue ou d'un courtier ne paie pas cette lecture à chaque appel.
 */
export async function lectureConfirmeePour(
  database: Database,
  serverId: string,
  entry: CatalogueEntry | null,
  serveur: ServeurRelu,
  outil: OutilRelu,
): Promise<boolean> {
  if (refusDeConfirmation(entry, serveur, outil) !== null) return false;
  const [row] = await database
    .select({ value: enterpriseSettings.value })
    .from(enterpriseSettings)
    .where(
      eq(enterpriseSettings.key, cleDeLectureConfirmee(serverId, outil.name)),
    )
    .limit(1);
  return lectureConfirmeeTient(
    lectureEnregistree(row?.value),
    entry,
    serveur,
    outil,
  );
}

/**
 * La confirmation d'un outil telle que la page la montre, ou undefined pour un outil qu'aucune
 * confirmation ne concerne (une application du catalogue, d'un courtier).
 */
export function confirmationDeLecture(
  entry: CatalogueEntry | null,
  serveur: ServeurRelu,
  outil: OutilRelu,
  enregistree: LectureConfirmeeEnregistree | undefined,
): ConfirmationDeLecture | undefined {
  const refus = refusDeConfirmation(entry, serveur, outil);
  if (refus === "catalogue" || refus === "not_custom") return undefined;
  const empreinte = empreinteDeLecture(serveur, outil);
  if (refus === "not_declared_read") return { etat: "non_declaree", empreinte };
  if (refus !== null) return { etat: "destructive", empreinte };
  return enregistree &&
    lectureConfirmeeTient(enregistree, entry, serveur, outil)
    ? { etat: "confirmee", empreinte, par: enregistree.par, le: enregistree.le }
    : { etat: "possible", empreinte };
}

/** Pourquoi la confirmation n'a pas été posée. */
export type RefusDeLecture =
  | RefusDeConfirmation
  | "no_server"
  | "no_tool"
  /** L'outil a changé depuis que l'administrateur l'a relu : son empreinte n'est plus la même. */
  | "changed";

/**
 * Retire les confirmations d'un serveur qui ne tiennent plus, et le dit au registre, au mieux.
 *
 * Ce n'est pas ce qui les rend sans effet : une confirmation qui ne tient plus est déjà sans effet
 * au moment de décider (`lectureConfirmeeTient`). C'est ce qui la retire de la base, et qui dit au
 * registre qu'elle est défaite et pourquoi. Lancé après chaque relecture des outils, et après qu'un
 * serveur a changé d'adresse. Une confirmation posée entre la lecture et la suppression n'est pas
 * effacée : la suppression ne vise que la valeur relue.
 *
 * NE LÈVE JAMAIS. Il passe après une relecture déjà validée, ou un ajout déjà inscrit : une panne
 * ici ne doit pas faire passer pour manqué ce qui a eu lieu. Elle part au journal du serveur
 * (`read-confirmation-sweep-failed`), sans la requête ; la confirmation restée en base reste sans
 * effet, et la relecture suivante la retire.
 */
export async function balayerLecturesConfirmees(
  database: Database,
  auditStore: AuditStore,
  serverId: string,
  par: string,
): Promise<void> {
  try {
    await balayer(database, auditStore, serverId, par);
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "read-confirmation-sweep-failed",
        server: serverId,
        note: "Read confirmations that may no longer apply were not checked; they have no effect anyway, since every decision compares them with the tool as recorded.",
        error: reasonWithoutStatement(error),
      }),
    );
  }
}

async function balayer(
  database: Database,
  auditStore: AuditStore,
  serverId: string,
  par: string,
): Promise<void> {
  const enregistrees = await database
    .select({ key: enterpriseSettings.key, value: enterpriseSettings.value })
    .from(enterpriseSettings)
    .where(commencePar(prefixeDesLecturesDe(serverId)));
  if (enregistrees.length === 0) return;
  const [serveur] = await database
    .select({ url: mcpServers.url, provenance: mcpServers.provenance })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId))
    .limit(1);
  const outils = new Map(
    (
      await database
        .select(outilRelu)
        .from(mcpTools)
        .where(eq(mcpTools.serverId, serverId))
    ).map((outil) => [outil.name, outil]),
  );
  const entry = catalogueEntry(serverId);
  for (const ligne of enregistrees) {
    const toolName = ligne.key.slice(prefixeDesLecturesDe(serverId).length);
    const lue = lectureEnregistree(ligne.value);
    const outil = outils.get(toolName);
    if (serveur && outil && lectureConfirmeeTient(lue, entry, serveur, outil))
      continue;
    const raison = !serveur
      ? "server_removed"
      : !outil
        ? "tool_withdrawn"
        : (refusDeConfirmation(entry, serveur, outil) ?? "changed");
    const retirees = await database
      .delete(enterpriseSettings)
      .where(
        and(
          eq(enterpriseSettings.key, ligne.key),
          // L'empreinte relue, comparée en texte : une confirmation posée entre-temps reste.
          sql`coalesce(${enterpriseSettings.value}->'value'->>'empreinte', '') = ${lue?.empreinte ?? ""}`,
        ),
      )
      .returning({ key: enterpriseSettings.key });
    if (retirees.length === 0) continue;
    await recordWithoutStopping(
      auditStore,
      {
        eventType: "configuration.changed",
        targetType: "mcp_tool",
        targetId: `${serverId}/${toolName}`,
        payload: {
          actor: par,
          change: "mcp_tool_read_confirmation_undone",
          server: serverId,
          tool: toolName,
          reason: raison,
          // L'empreinte de la confirmation défaite : celle de la ligne `mcp_tool_read_confirmed`.
          ...(lue ? { fingerprint: lue.empreinte } : {}),
        },
      },
      {
        type: "read-confirmation-undone-not-recorded",
        note: "The read confirmation no longer applied to this tool and was removed; the audit trail could not record it.",
        leaveOut: ["actor"],
      },
    );
  }
}

export function lectureConfirmeeMethods({
  database,
  auditStore,
}: StoreContext) {
  return {
    /**
     * Confirme qu'un outil d'un serveur ajouté par adresse ne fait que lire.
     *
     * `empreinte` est celle que la page a montrée à l'administrateur : un outil qui a changé depuis
     * est refusé (`changed`), pour ne jamais confirmer ce que personne n'a relu. La ligne et sa trace
     * s'écrivent dans la même transaction : un registre qui refuse la trace lève
     * `TraceRefuseeError`, et rien n'est confirmé.
     */
    async confirmerLecture(input: {
      serverId: string;
      toolName: string;
      empreinte: string;
      par: string;
    }): Promise<
      { confirmee: LectureConfirmeeEnregistree } | { refus: RefusDeLecture }
    > {
      return database.transaction(async (transaction) => {
        const [serveur] = await transaction
          .select({ url: mcpServers.url, provenance: mcpServers.provenance })
          .from(mcpServers)
          .where(eq(mcpServers.id, input.serverId))
          .limit(1);
        if (!serveur) return { refus: "no_server" as const };
        const [outil] = await transaction
          .select(outilRelu)
          .from(mcpTools)
          .where(
            and(
              eq(mcpTools.serverId, input.serverId),
              eq(mcpTools.name, input.toolName),
            ),
          )
          .limit(1);
        if (!outil) return { refus: "no_tool" as const };
        const refus = refusDeConfirmation(
          catalogueEntry(input.serverId),
          serveur,
          outil,
        );
        if (refus) return { refus };
        const empreinte = empreinteDeLecture(serveur, outil);
        if (empreinte !== input.empreinte) return { refus: "changed" as const };
        const confirmee: LectureConfirmeeEnregistree = {
          empreinte,
          par: input.par,
          le: new Date().toISOString(),
        };
        const valeur = { value: confirmee };
        await transaction
          .insert(enterpriseSettings)
          .values({
            key: cleDeLectureConfirmee(input.serverId, input.toolName),
            value: valeur,
            updatedBy: input.par,
          })
          .onConflictDoUpdate({
            target: enterpriseSettings.key,
            set: { value: valeur, updatedBy: input.par, updatedAt: new Date() },
          });
        await inscription(auditStore, () => ({
          eventType: "configuration.changed",
          targetType: "mcp_tool",
          targetId: `${input.serverId}/${input.toolName}`,
          payload: {
            actor: input.par,
            change: "mcp_tool_read_confirmed",
            server: input.serverId,
            tool: input.toolName,
            url: serveur.url,
            // L'empreinte de l'outil relu : quelle version de l'outil a été confirmée.
            fingerprint: empreinte,
          },
        }))(transaction, undefined);
        return { confirmee };
      });
    },

    /**
     * Retire la confirmation d'un outil : il redevient une écriture dès l'appel suivant. Un geste
     * d'arrêt, fait même quand le registre est en panne ; `nonInscrite` le dit alors.
     */
    async retirerLectureConfirmee(input: {
      serverId: string;
      toolName: string;
      par: string;
    }): Promise<{ retiree: boolean; nonInscrite?: true }> {
      const retirees = await database
        .delete(enterpriseSettings)
        .where(
          eq(
            enterpriseSettings.key,
            cleDeLectureConfirmee(input.serverId, input.toolName),
          ),
        )
        .returning({ key: enterpriseSettings.key });
      if (retirees.length === 0) return { retiree: false };
      const inscrite = await recordWithoutStopping(
        auditStore,
        {
          eventType: "configuration.changed",
          targetType: "mcp_tool",
          targetId: `${input.serverId}/${input.toolName}`,
          payload: {
            actor: input.par,
            change: "mcp_tool_read_confirmation_withdrawn",
            server: input.serverId,
            tool: input.toolName,
          },
        },
        {
          type: "read-confirmation-withdrawal-not-recorded",
          note: "The read confirmation was withdrawn; the audit trail could not record it.",
          leaveOut: ["actor"],
        },
      );
      return inscrite
        ? { retiree: true }
        : { retiree: true, nonInscrite: true };
    },
  };
}

/** Les confirmations d'un serveur, retirées avec lui, dans la transaction qui le retire. */
export async function retirerLecturesDuServeur(
  transaction: Pick<Database, "delete">,
  serverId: string,
): Promise<void> {
  await transaction
    .delete(enterpriseSettings)
    .where(commencePar(prefixeDesLecturesDe(serverId)));
}
