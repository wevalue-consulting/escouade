// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message, ToolCall } from "@ag-ui/client";
import { GRIST_ADD } from "@openbot/shared/grist-update";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { approvalRequests } from "../db/schema/approvals";
import { routineRuns } from "../db/schema/coworker";
import { groupMessages } from "../db/schema/group";
import { responsibilityRuns } from "../db/schema/responsibilities";
import { workItems } from "../db/schema/work";
import { PluginRefusedError } from "../plugins/plugin-store/model";
import { DEFAULT_MAX_ATTEMPTS } from "../work/queue";
import { type GristOrganizationsOf, gristAccess } from "./grist-update";
import {
  ApprovalNotFoundError,
  type ApprovalRecord,
  type ApprovalTransaction,
} from "./types";

/*
 * Escouade (#1845) : UN MESSAGE DU MODÈLE, UNE SEULE REPRISE.
 *
 * Un collègue IA peut demander plusieurs actions dans un même message. Chacune ouvre sa carte, et la
 * réponse de chaque carte met sa propre reprise en file. Chaque reprise relançait un tour depuis le
 * même point : la première lisait « Maybe run » pour l'action dont la carte attendait encore, et la
 * seconde ne savait rien de ce que la première avait fait. Les actions demandées ensuite étaient
 * faites deux fois, et la personne recevait deux réponses.
 *
 * Chaque action validée s'exécute toujours dès sa réponse. Seule la suite attend : la dernière carte
 * répondue relance le tour, une fois, avec les résultats de toutes.
 *
 * LE GROUPE EST LE RUN, PAS LE MESSAGE. Un run s'arrête à sa première attente, une fois ses appels en
 * cours réglés (`suspend`, `toolkit/src/native-approval.ts`) : toutes les cartes qu'il laisse
 * viennent du même pas. Les appels d'un même pas peuvent porter des messages parents différents.
 */

/**
 * Une demande qui retient encore le tour : sa carte attend, ou sa réponse n'est pas encore traitée.
 *
 * Pas « toute demande qui n'est pas close » : une demande retirée sans reprise (une consultation), ou
 * un accord exécuté pendant le run lui-même, n'a pas de reprise en file et peut ne jamais se clore.
 * Attendue, elle bloquerait la conversation pour toujours. Le nombre d'essais est celui de la boucle
 * (`TO_CARRY_ON`, ./resume-sweep.ts) : une reprise que rien ne reprendra ne retient personne.
 *
 * Le partage privé d'un relais (#409) naît pendant l'exécution de l'accord du relais, sous le même
 * run : personne ne l'attend, le relais répond « en attente du partage » et la conversation continue.
 */
function retient(
  demande: ApprovalRecord,
  aReprendre: ReadonlySet<string>,
): boolean {
  if (demande.action.actionRetenue) return false;
  return (
    demande.status === "pending" ||
    (demande.status !== "completed" && aReprendre.has(demande.id))
  );
}

/** Les reprises de ces demandes que la boucle prendra encore. */
export async function reprisesDues(
  base: Database | ApprovalTransaction,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (!ids.length) return new Set();
  const lignes = await base
    .select({ key: workItems.key })
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(workItems.key, [...ids]),
        isNull(workItems.finishedAt),
        sql`(${workItems.attempts} < ${DEFAULT_MAX_ATTEMPTS} or ${workItems.claimedBy} is not null)`,
      ),
    );
  return new Set(lignes.map(({ key }) => key));
}

/**
 * Les cartes en attente auxquelles la personne ne peut plus répondre : sa conversation a perdu l'accès
 * à l'organisation Grist, la boîte ne les montre plus et `decide` les refuse. Attendues, elles
 * tiendraient le tour sans que personne puisse le relancer. Même règle que `decide` (./service.ts).
 *
 * Un accès qu'on n'a pas pu lire n'est pas un accès perdu : l'erreur est levée, et la reprise réessaie.
 * Un refus, lui, en est un : dans un groupe en lecture seule, la lecture des accès refuse au lieu de
 * rendre une liste vide (`sourceGroup`, ../plugins/group-source.ts).
 */
export async function cartesInaccessibles(
  ownerUserId: string,
  demandes: readonly Pick<ApprovalRecord, "id" | "action" | "status">[],
  organisationsDe?: GristOrganizationsOf,
): Promise<ReadonlySet<string>> {
  let panne: { erreur: unknown } | undefined;
  const voit = gristAccess(
    ownerUserId,
    organisationsDe &&
      ((personne, fil) =>
        organisationsDe(personne, fil).catch((erreur) => {
          if (!(erreur instanceof PluginRefusedError)) panne = { erreur };
          return [];
        })),
  );
  const perdues = new Set<string>();
  for (const { id, action, status } of demandes)
    if (
      status === "pending" &&
      (organisationsDe || action.toolRef === GRIST_ADD) &&
      !(await voit(action, status))
    )
      perdues.add(id);
  if (panne) throw panne.erreur;
  return perdues;
}

/** Autorisée, et partie ou peut-être partie. */
export const aPuAgir = ({ status, decision, result }: ApprovalRecord) =>
  decision !== null &&
  decision !== "deny" &&
  decision !== "handled" &&
  (status === "consumed" || result !== null);

/** Les demandes de la personne pour ce run, la sienne comprise, dans un ordre stable. */
function duRun(demande: ApprovalRecord) {
  return and(
    eq(approvalRequests.ownerUserId, demande.ownerUserId),
    eq(approvalRequests.runId, demande.action.runId),
    sql`${approvalRequests.action}->>'threadId' = ${demande.action.threadId}`,
  );
}

/**
 * Ce qui attendait l'une de ces demandes attend désormais celle-ci : la ligne d'un groupe, le passage
 * d'une routine, le run d'un objectif. Un tour n'enregistre qu'une attente, celle de sa première
 * carte, qui n'est pas toujours la dernière répondue.
 */
async function deplacerLesAttentes(
  tx: ApprovalTransaction,
  de: readonly string[],
  vers: string,
) {
  if (!de.length) return;
  const cle = (colonne: unknown) =>
    sql`jsonb_set(jsonb_set(${colonne}, '{approvalId}', to_jsonb(${vers}::text)), '{requestId}', to_jsonb(${vers}::text))`;
  await tx
    .update(routineRuns)
    .set({ waiting: cle(routineRuns.waiting) })
    .where(
      and(
        eq(routineRuns.status, "waiting"),
        inArray(sql`${routineRuns.waiting}->>'approvalId'`, [...de]),
      ),
    );
  await tx
    .update(responsibilityRuns)
    .set({ waiting: cle(responsibilityRuns.waiting) })
    .where(
      and(
        eq(responsibilityRuns.status, "waiting"),
        inArray(sql`${responsibilityRuns.waiting}->>'approvalId'`, [...de]),
      ),
    );
  await tx
    .update(groupMessages)
    .set({ details: cle(groupMessages.details) })
    .where(
      and(
        eq(groupMessages.status, "waiting"),
        inArray(sql`${groupMessages.details}->>'approvalId'`, [...de]),
      ),
    );
}

export type SuiteDuTour =
  /** Une autre carte du même message attend encore : cette demande est close, rien n'est relancé. */
  | { suite: "attend" }
  /** La dernière : elle seule relance le tour, avec les résultats des autres. */
  | { suite: "reprend"; voisines: ApprovalRecord[] };

/** Ce que le magasin sait d'un tour que plusieurs cartes ont arrêté. */
export type TourPartage = {
  /**
   * À appeler une fois le résultat de la demande enregistré, avant de relancer le tour. Rejouable :
   * la dernière demande, rendue parce que la conversation est occupée, obtient la même réponse.
   */
  suite(ownerUserId: string, id: string): Promise<SuiteDuTour>;
  /** Si une autre demande du même run retient encore le tour. Lecture seule. */
  retenu(ownerUserId: string, id: string): Promise<boolean>;
  /** Si une autre carte du même run attend encore la réponse de la personne. Lecture seule. */
  autreCarteEnAttente(ownerUserId: string, id: string): Promise<boolean>;
  /** Ramène à cette demande ce qui attendait une autre du même run, avant de le clore. */
  ramenerLesAttentes(ownerUserId: string, id: string): Promise<void>;
  /** Décidée, sans résultat enregistré, et que sa reprise va encore traiter. */
  enCours(demande: ApprovalRecord): Promise<boolean>;
};

export function createTourPartage(
  database: Database,
  organisationsDe?: GristOrganizationsOf,
): TourPartage {
  const lire = async (
    base: Database | ApprovalTransaction,
    ownerUserId: string,
    id: string,
  ) => {
    const [demande] = await base
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, ownerUserId),
          eq(approvalRequests.id, id),
        ),
      )
      .limit(1);
    if (!demande) throw new ApprovalNotFoundError();
    return demande;
  };
  const lesAutres = async (ownerUserId: string, id: string) => {
    const demande = await lire(database, ownerUserId, id);
    return database
      .select()
      .from(approvalRequests)
      .where(and(duRun(demande), ne(approvalRequests.id, id)));
  };
  /** Les autres demandes du run, sans les cartes auxquelles la personne ne peut plus répondre. */
  const lesAutresAccessibles = async (ownerUserId: string, id: string) => {
    const autres = await lesAutres(ownerUserId, id);
    const perdues = await cartesInaccessibles(
      ownerUserId,
      autres,
      organisationsDe,
    );
    return autres.filter((autre) => !perdues.has(autre.id));
  };
  return {
    async suite(ownerUserId, id) {
      // Lues avant la transaction, qui tient déjà une connexion.
      const perdues = await cartesInaccessibles(
        ownerUserId,
        await lesAutres(ownerUserId, id),
        organisationsDe,
      );
      return database.transaction(async (tx) => {
        const demande = await lire(tx, ownerUserId, id);
        /*
         * TOUT LE RUN SOUS VERROU, dans l'ordre des identifiants. Deux réponses au même instant, sur
         * deux serveurs, passent ici l'une après l'autre : la première voit l'autre encore à traiter
         * et se clôt, la seconde la voit close et relance le tour. Sans le verrou, chacune peut voir
         * l'autre encore à traiter, et aucune ne relance.
         */
        const run = await tx
          .select()
          .from(approvalRequests)
          .where(duRun(demande))
          .orderBy(asc(approvalRequests.id))
          .for("update");
        const autres = run.filter((autre) => autre.id !== id);
        if (!autres.length) return { suite: "reprend", voisines: [] };
        const dues = await reprisesDues(
          tx,
          autres.map((autre) => autre.id),
        );
        const restantes = autres.filter(
          (autre) =>
            retient(autre, dues) &&
            !(autre.status === "pending" && perdues.has(autre.id)),
        );
        const suivante =
          restantes.find(({ status }) => status === "pending") ?? restantes[0];
        if (!suivante) {
          await deplacerLesAttentes(
            tx,
            autres
              .filter(({ action }) => !action.actionRetenue)
              .map((autre) => autre.id),
            id,
          );
          return { suite: "reprend", voisines: autres };
        }
        await deplacerLesAttentes(tx, [id], suivante.id);
        await tx
          .update(approvalRequests)
          .set({ status: "completed", completedAt: sql`now()` })
          .where(eq(approvalRequests.id, id));
        return { suite: "attend" };
      });
    },
    async autreCarteEnAttente(ownerUserId, id) {
      return (await lesAutresAccessibles(ownerUserId, id)).some(
        ({ action, status }) => status === "pending" && !action.actionRetenue,
      );
    },
    async retenu(ownerUserId, id) {
      const autres = await lesAutresAccessibles(ownerUserId, id);
      const dues = await reprisesDues(
        database,
        autres.map((autre) => autre.id),
      );
      return autres.some((autre) => retient(autre, dues));
    },
    async ramenerLesAttentes(ownerUserId, id) {
      await database.transaction(async (tx) => {
        const demande = await lire(tx, ownerUserId, id);
        const autres = await tx
          .select({ id: approvalRequests.id })
          .from(approvalRequests)
          .where(and(duRun(demande), ne(approvalRequests.id, id)));
        await deplacerLesAttentes(
          tx,
          autres.map((autre) => autre.id),
          id,
        );
      });
    },
    async enCours(demande) {
      if (
        demande.result ||
        (demande.status !== "approved" && demande.status !== "consumed")
      )
        return false;
      return (await reprisesDues(database, [demande.id])).size > 0;
    },
  };
}

/** Le résultat d'une autre carte du même message, à donner au modèle avec celui de la dernière. */
export type ResultatVoisin = {
  approvalId: string;
  toolCallId: string;
  /** Les messages de sa propre demande, où son appel est toujours. */
  messages: readonly Message[];
  content: string;
  error?: string;
};

type Appelant = Message & { toolCalls?: ToolCall[] };
const appelle = (message: Message, toolCallId: string) =>
  message.role === "assistant" &&
  message.toolCalls?.some((appel) => appel.id === toolCallId) === true;

/**
 * Les messages de la reprise, avec la réponse de chaque carte du même message juste après l'appel
 * qu'elle a validé : le modèle lit ce qui a été fait, refusé ou retiré, au lieu de « Maybe run ».
 *
 * L'instantané de la dernière carte peut ne pas avoir l'appel d'une voisine, fini plus tard sous un
 * autre message (`includeCompletedCall`). Il est repris de l'instantané de la voisine : sans lui, son
 * résultat ne répondrait à rien, et le modèle ne saurait pas que l'action est faite. Un appel déjà
 * répondu garde sa réponse.
 */
export function avecLesVoisines(
  messages: readonly Message[],
  toolCallId: string,
  voisines: readonly ResultatVoisin[],
): Message[] {
  const suite = [...messages];
  /** Après ce message et les réponses qui le suivent déjà. */
  const apres = (index: number) => {
    let place = index + 1;
    while (suite[place]?.role === "tool") place += 1;
    return place;
  };
  for (const voisine of voisines) {
    const id = voisine.toolCallId;
    if (
      id === toolCallId ||
      suite.some(
        (message) => message.role === "tool" && message.toolCallId === id,
      )
    )
      continue;
    let demande = suite.findIndex((message) => appelle(message, id));
    if (demande === -1) {
      const source = voisine.messages.find((message) => appelle(message, id)) as
        | Appelant
        | undefined;
      const appel = source?.toolCalls?.find((un) => un.id === id);
      if (!source || !appel) continue;
      const meme = suite.findIndex((message) => message.id === source.id);
      const porteur = suite[meme] as Appelant | undefined;
      if (porteur?.role === "assistant") {
        suite[meme] = {
          ...porteur,
          toolCalls: [...(porteur.toolCalls ?? []), appel],
        } as Message;
        demande = meme;
      } else {
        const la = suite.findIndex((message) => appelle(message, toolCallId));
        demande = la === -1 ? suite.length : apres(la);
        suite.splice(demande, 0, {
          id: source.id,
          role: "assistant",
          toolCalls: [appel],
        } as Message);
      }
    }
    suite.splice(apres(demande), 0, {
      id: `approval:${voisine.approvalId}`,
      role: "tool",
      toolCallId: id,
      content: voisine.content,
      ...(voisine.error !== undefined ? { error: voisine.error } : {}),
    });
  }
  return suite;
}
