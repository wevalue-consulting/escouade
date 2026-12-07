// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#587) : À LA LECTURE DU REGISTRE, LE TEXTE D'UN PARTAGE PRIVÉ QUE LA RÈGLE DE #560 NE
 * GARDE PAS EST RETIRÉ.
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
 * (`readAuditExportRows`) et l'écran, qui la lit. La règle, ligne par ligne :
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
 *   entre #560 et cette marque la perdent aussi, faute de pouvoir les distinguer des plus anciennes.
 *
 * Les champs retirés : la tâche (`task`, aussi la réponse relayée d'un groupe), la question
 * (`question`), son pourquoi (`why`), qui a été joint (`reached`) et ce que la route a levé
 * (`failure`). La ligne dit lesquels (`withheld`). Le reste ne change pas : le collègue IA, le run,
 * le destinataire, le motif d'un échec (`reason`). Une ligne qui ne porte aucun texte (`characters`
 * depuis #560) passe telle quelle, comme toute ligne d'un autre type.
 */
import { inArray } from "drizzle-orm";
import { botOfTheSamePerson } from "./agents/meme-personne";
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

/** Les champs à retirer de cette ligne si la règle ne garde pas son texte, ou rien à relire. */
function textOf(event: AuditEvent): readonly string[] | null {
  const payload = event.payload ?? {};
  if (payload[OWNER_ONLY] === true) return null;
  if (event.eventType === RELAY)
    return RELAY_TEXT.some((key) => key in payload) ? RELAY_TEXT : null;
  if (QUESTIONS.has(event.eventType))
    return QUESTION_TEXT.some((key) => key in payload)
      ? QUESTION_WITHHELD
      : null;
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

/**
 * Les lignes d'une page du registre, avec le texte des partages privés retiré là où la règle de #560
 * ne le garde pas. L'ordre et le nombre des lignes ne changent pas : la pagination du lecteur reste
 * juste. Une seule lecture des profils pour la page, et seulement s'il y a un relais à relire. Une
 * lecture qui échoue est un doute : le texte est retiré.
 */
export async function withoutPrivateShareText(
  database: Database,
  events: AuditEvent[],
): Promise<AuditEvent[]> {
  const toRead = events.filter((event) => textOf(event) !== null);
  if (toRead.length === 0) return events;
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
    const keys = textOf(event);
    if (!keys) return event;
    const target = deskRelayTarget(event);
    const profile = target ? profiles.get(target) : undefined;
    if (profile && botOfTheSamePerson(profile, event.actorUserId ?? ""))
      return event;
    return withheld(event, keys);
  });
}
