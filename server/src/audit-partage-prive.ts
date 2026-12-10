// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#587, #620) : À LA LECTURE DU REGISTRE, LE TEXTE D'UN PARTAGE PRIVÉ QUE LA RÈGLE DE #560
 * NE GARDE PAS EST RETIRÉ, COMME LA RAISON LIBRE DU RELECTEUR.
 *
 * Depuis #560, la ligne d'un relais ou d'une question ne garde le texte confié que s'il reste à une
 * seule personne : un relais vers un collègue IA privé de la même personne, une question que seule
 * la personne de la conversation lit, un relais de groupe quand elle est seule dans le groupe avec
 * ses collègues IA. Les lignes écrites avant gardent ce texte, et le registre est en ajout seul :
 * rien n'est réécrit ni effacé en base, ce qui compte pour l'homologation. Une purge serait une
 * décision de rétention, réservée au responsable du produit, et n'est pas faite ici.
 *
 * Le texte est donc retiré à la lecture, par le lecteur du registre (`createAuditReader` dans
 * ./audit.ts), qui sert la liste de l'API (`GET /api/admin/audit-events`), son export CSV
 * (`auditExportStream`) et l'écran, qui la lit. La règle, ligne par ligne :
 *
 * - **un relais par le bureau** (`agent.handoff_offered` sans `group`) : la tâche reste quand le
 *   collègue IA qui l'a reçue (`to`) est, aujourd'hui, privé et à la personne de la ligne
 *   (`botOfTheSamePerson`, la règle de #560). Sinon, ou quand son profil ne se lit pas, elle est
 *   retirée ;
 * - **un relais de groupe** (`agent.handoff_offered` avec `group`) et **une question**
 *   (`agent.escalated`, `agent.escalation_failed`) : le texte ne reste que si la ligne porte la
 *   marque de #560, `ownerOnly`, posée par celui qui l'a écrite (`channels/group.ts`,
 *   `agents/escalation.ts`). Qui était dans le groupe, ou lisait la conversation, ce jour-là ne se
 *   retrouve pas après coup : une personne partie depuis est justement le doute. Les lignes écrites
 *   entre #560 et cette marque la perdent aussi, faute de pouvoir les distinguer des plus anciennes ;
 * - **la décision de la porte sur un relais** (`approval.evaluated` de `bot/message_bot`) : depuis
 *   #586, la porte n'y garde la raison libre du relecteur que pour un relais vers un collègue IA
 *   privé de la même personne, et la ligne porte alors la marque `ownerOnly`. Une ligne sans la
 *   marque, écrite avant, garde une raison qui peut citer la tâche. Le destinataire ne se relit pas
 *   après coup : la ligne n'a que le nom que le modèle a écrit (`scope`), et l'annuaire de la
 *   personne ce jour-là ne se retrouve pas. C'est le doute : la décision est rebâtie à la lecture
 *   comme la porte la rebâtit à l'écriture (`outcomeAuRegistre`). Seules restent les phrases fixes
 *   que la porte écrit elle-même sans rien lire des arguments (`RAISON_NON_GARDEE`, et
 *   `DECLINED_BY_PERSON` pour un relais que la personne avait déjà refusé) ;
 * - **la décision de la porte sur toute autre action relue** (#620 : un courriel, une page, un
 *   message ; `approval.evaluated` dont la décision porte `review`) : la ligne d'un appel
 *   d'application ne garde aucun argument, et la raison libre du relecteur était la seule copie du
 *   contenu de l'envoi. Depuis #620, la porte ne l'écrit plus. Les lignes d'avant se lisent comme la
 *   porte les écrit depuis (`outcomeRelueAuRegistre`) : champs codés, `RAISON_ACTION_NON_GARDEE` à
 *   la place de la phrase du relecteur. Le motif d'une règle ou d'une catégorie, une phrase fixe de
 *   la porte, reste. Une action que personne n'a relue garde sa raison, une phrase de la porte ou
 *   d'une règle.
 *
 * Les champs retirés : la tâche (`task`, aussi la réponse relayée d'un groupe), la question
 * (`question`), son pourquoi (`why`), qui a été joint (`reached`) et ce que la route a levé
 * (`failure`) ; pour une décision de la porte, ses phrases libres (`outcome.reason` d'un relais ou
 * du relecteur, `outcome.reasonMore`, `outcome.review.reason`) et tout champ hors de la liste
 * fermée. La ligne dit lesquels (`withheld`). Le reste ne change pas : le collègue IA, le run, le
 * destinataire, le motif d'un échec (`reason`), la décision et ses champs codés. Une ligne qui ne
 * porte aucun texte (`characters` depuis #560, une décision déjà rebâtie) passe telle quelle, comme
 * toute ligne d'un autre type.
 *
 * Escouade (#631) : SUR UNE INSTANCE À SERVICES, LE TEXTE D'UN RELAIS EST RETIRÉ QUELLE QUE SOIT LA
 * LIGNE. L'administrateur y garde le registre, mais ne lit plus ce qu'une personne confie à ses
 * propres collègues IA (`texteDuRelaisAuRegistre`, spec 17, question 12) :
 *
 * - **un relais par le bureau** perd sa tâche, même vers un collègue IA privé de la personne de la
 *   ligne. Le profil d'aujourd'hui n'y change rien, pas même un collègue IA repassé en privé par un
 *   administrateur ;
 * - **un relais de groupe** perd la réponse relayée, même avec la marque `ownerOnly` ;
 * - **la décision de la porte sur un relais** est rebâtie, même avec la marque `ownerOnly`.
 *
 * Escouade (#771) : LA MÊME RÈGLE POUR UNE QUESTION (`agent.escalated`, `agent.escalation_failed`).
 * Sur une instance à services, une question perd son texte, qui a été joint et ce que la route a
 * levé, même avec la marque `ownerOnly` (`texteDeLaQuestionAuRegistre`). Sans services, elle suit
 * toujours la règle de #560.
 */
import { isDeepStrictEqual } from "node:util";
import { DECLINED_BY_PERSON } from "@openbot/shared/approval-outcomes";
import { inArray } from "drizzle-orm";
import {
  texteDeLaQuestionAuRegistre,
  texteDuRelaisAuRegistre,
} from "./agents/meme-personne";
import {
  outcomeAuRegistre,
  outcomeRelueAuRegistre,
  RAISON_ACTION_NON_GARDEE,
  RAISON_NON_GARDEE,
} from "./approvals/raison-au-registre";
import type { ApprovalPolicyOutcome } from "./approvals/types";
import type { AuditEvent } from "./audit";
import type { Database } from "./db/client";
import { agentProfiles } from "./db/schema";

/** La marque d'une ligne dont la règle de #560 a gardé le texte. */
export const OWNER_ONLY = "ownerOnly";

const RELAY = "agent.handoff_offered";
const QUESTIONS = new Set(["agent.escalated", "agent.escalation_failed"]);

/** Ce qui, dans la ligne, est le texte confié : sa présence fait relire la ligne. */
const RELAY_TEXT = ["task"] as const;
const QUESTION_TEXT = ["question", "why", "failure"] as const;
/** Ce qui est retiré d'une question relue, dans cet ordre : le texte, et qui a été joint. */
const QUESTION_WITHHELD = ["question", "why", "reached", "failure"] as const;

/**
 * Les champs à retirer de cette ligne si la règle ne garde pas son texte, ou rien à relire. Sur une
 * instance à services, la marque ne garde pas le texte d'un relais (#631), ni celui d'une question
 * (#771).
 */
function textOf(
  event: AuditEvent,
  servicesEnabled: boolean,
): readonly string[] | null {
  const payload = event.payload ?? {};
  /*
   * Escouade (#771) : une question se relit par la règle de son écriture
   * (`texteDeLaQuestionAuRegistre`). La marque dit que seule la personne de la conversation la
   * lisait ; sur une instance à services, cela ne suffit plus.
   */
  if (QUESTIONS.has(event.eventType)) {
    const seuleLaPersonneLaLisait = payload[OWNER_ONLY] === true;
    if (texteDeLaQuestionAuRegistre(seuleLaPersonneLaLisait, servicesEnabled))
      return null;
    return QUESTION_TEXT.some((key) => key in payload)
      ? QUESTION_WITHHELD
      : null;
  }
  if (
    payload[OWNER_ONLY] === true &&
    !(servicesEnabled && event.eventType === RELAY)
  )
    return null;
  if (event.eventType === RELAY)
    return RELAY_TEXT.some((key) => key in payload) ? RELAY_TEXT : null;
  return null;
}

/** Un relais du bureau, hors d'un groupe : le seul que la règle peut relire après coup. */
function deskRelayTarget(event: AuditEvent): string | undefined {
  const payload = event.payload ?? {};
  if (event.eventType !== RELAY || typeof payload.group === "string")
    return undefined;
  const to = typeof payload.to === "string" ? payload.to : event.targetId;
  return to ?? undefined;
}

/** La ligne sans les champs nommés, et qui dit lesquels elle a perdus. */
function withheld(event: AuditEvent, keys: readonly string[]): AuditEvent {
  const payload = { ...event.payload };
  const removed = keys.filter((key) => key in payload);
  for (const key of removed) delete payload[key];
  return { ...event, payload: { ...payload, withheld: removed } };
}

/** La décision de la porte : sur un relais (#586), et sur toute action relue (#620). */
const GATE = "approval.evaluated";
const RELAY_TOOL = "bot/message_bot";
/** Les phrases que la porte écrit d'elle-même, sans rien lire des arguments : elles restent. */
const FIXED = new Set([
  RAISON_NON_GARDEE,
  RAISON_ACTION_NON_GARDEE,
  DECLINED_BY_PERSON,
]);

/**
 * La décision d'une ligne de la porte, sans phrase libre, et les champs qu'elle a perdus ; rien si
 * la ligne porte la marque, si personne n'a relu une action qui n'est pas un relais, ou si elle n'a
 * déjà plus rien à retirer. Sur une instance à services, la marque ne garde pas la raison d'un
 * relais (#631).
 */
function gateWithoutText(
  event: AuditEvent,
  servicesEnabled: boolean,
): { outcome: ApprovalPolicyOutcome; withheld: string[] } | null {
  const payload = event.payload ?? {};
  if (event.eventType !== GATE) return null;
  if (
    payload[OWNER_ONLY] === true &&
    !(servicesEnabled && payload.tool === RELAY_TOOL)
  )
    return null;
  const was = payload.outcome;
  if (!was || typeof was !== "object") return null;
  const before = was as ApprovalPolicyOutcome;
  const reviewBefore =
    before.review && typeof before.review === "object"
      ? (before.review as unknown as Record<string, unknown>)
      : undefined;
  // Un relais, relu ou non (#586) ; toute autre action, quand le relecteur l'a lue (#620), sans
  // sa phrase, mais avec le motif d'une règle ou d'une catégorie.
  const relay = payload.tool === RELAY_TOOL;
  if (!relay && !reviewBefore) return null;
  const after = relay
    ? outcomeAuRegistre(before, RAISON_NON_GARDEE)
    : outcomeRelueAuRegistre(before);
  if (FIXED.has(before.reason)) after.reason = before.reason;
  if (
    after.review &&
    typeof reviewBefore?.reason === "string" &&
    FIXED.has(reviewBefore.reason)
  )
    after.review.reason = reviewBefore.reason;
  const removed: string[] = [];
  for (const [key, value] of Object.entries(before)) {
    if (key === "review" && reviewBefore && after.review) {
      const reviewAfter = after.review as unknown as Record<string, unknown>;
      for (const [field, kept] of Object.entries(reviewBefore))
        if (!isDeepStrictEqual(kept, reviewAfter[field]))
          removed.push(`outcome.review.${field}`);
      continue;
    }
    if (!isDeepStrictEqual(value, (after as Record<string, unknown>)[key]))
      removed.push(`outcome.${key}`);
  }
  return removed.length > 0 ? { outcome: after, withheld: removed } : null;
}

/**
 * Les lignes d'une page du registre, avec le texte des partages privés retiré là où la règle de #560
 * ne le garde pas. L'ordre et le nombre des lignes ne changent pas : la pagination du lecteur reste
 * juste. Une seule lecture des profils pour la page, et seulement s'il y a un relais à relire. Une
 * lecture qui échoue est un doute : le texte est retiré.
 *
 * Escouade (#631) : `servicesEnabled`, une instance à services. Aucun texte de relais n'y reste, ni
 * de question (#771). Absent : l'instance n'a pas de services.
 */
export async function withoutPrivateShareText(
  database: Database,
  events: AuditEvent[],
  options: { servicesEnabled?: boolean } = {},
): Promise<AuditEvent[]> {
  const servicesEnabled = options.servicesEnabled === true;
  const gate = new Map<
    AuditEvent,
    NonNullable<ReturnType<typeof gateWithoutText>>
  >();
  for (const event of events) {
    const masked = gateWithoutText(event, servicesEnabled);
    if (masked) gate.set(event, masked);
  }
  const toRead = events.filter(
    (event) => textOf(event, servicesEnabled) !== null,
  );
  if (toRead.length === 0 && gate.size === 0) return events;
  const targets = [
    ...new Set(
      toRead.flatMap((event) => {
        const target = deskRelayTarget(event);
        return target ? [target] : [];
      }),
    ),
  ];
  const profiles = new Map<
    string,
    { ownerUserId: string | null; visibility: string }
  >();
  if (targets.length > 0) {
    try {
      const rows = await database
        .select({
          agentId: agentProfiles.agentId,
          ownerUserId: agentProfiles.ownerUserId,
          visibility: agentProfiles.visibility,
        })
        .from(agentProfiles)
        .where(inArray(agentProfiles.agentId, targets));
      for (const row of rows) profiles.set(row.agentId, row);
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "audit-private-share-profiles-error",
          error: error instanceof Error ? error.name : typeof error,
        }),
      );
    }
  }
  return events.map((event) => {
    const masked = gate.get(event);
    if (masked)
      return {
        ...event,
        payload: {
          ...event.payload,
          outcome: masked.outcome,
          withheld: masked.withheld,
        },
      };
    const keys = textOf(event, servicesEnabled);
    if (!keys) return event;
    const target = deskRelayTarget(event);
    const profile = target ? profiles.get(target) : undefined;
    if (
      profile &&
      texteDuRelaisAuRegistre(profile, event.actorUserId ?? "", servicesEnabled)
    )
      return event;
    return withheld(event, keys);
  });
}
