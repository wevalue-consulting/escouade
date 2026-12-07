// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type AuditEventInput,
  type AuditStore,
  recordAuditEvent,
  redactAuditPayload,
} from "../../audit";
import { reasonWithoutStatement } from "../../db/query-failure";

/**
 * Escouade (#522) : inscrit au registre ce qu'un retrait vient de faire, sans que l'échec du registre
 * n'arrête le retrait.
 *
 * Le retrait d'une personne (`retireConnectionsFor`) et celui d'un connecteur (`removeServer`)
 * révoquent un jeton après l'autre, chez le fournisseur puis au coffre, et inscrivent chacun au
 * registre. Un registre qui échouait au milieu levait : la boucle s'arrêtait, et les jetons suivants
 * restaient valables, chez le fournisseur comme au coffre, alors que l'administrateur avait demandé
 * le retrait. Recommencer finissait le travail, mais rien ne le lui disait.
 *
 * LA RÉVOCATION FAITE RESTE FAITE, ET SE DIT COMME FAITE : l'échec du registre est rattrapé ici, la
 * boucle va au bout, et l'appelant compte ce qui n'a pas été inscrit pour le dire à l'administrateur
 * (`notRecorded`). Rien n'est relancé : une révocation dont le registre a échoué a eu lieu, et la
 * redemander au fournisseur ne dirait rien de plus.
 *
 * LE JOURNAL DU SERVEUR GARDE CE QUE LE REGISTRE N'A PAS PU GARDER : une ligne par inscription
 * manquée, avec le genre de l'événement, sa cible et son contenu tel que le registre l'aurait écrit,
 * moins les clés que l'appelant écarte (`leaveOut`), passé par {@link redactAuditPayload}, le même
 * filtre que le registre, et la raison de l'échec sans la requête ni ses valeurs
 * ({@link reasonWithoutStatement}).
 *
 * C'EST L'APPELANT QUI GARANTIT QUE CE CONTENU NE PORTE QU'IDENTIFIANTS ET MOTS D'UNE LISTE FERMÉE,
 * jamais un jeton ni une adresse : le registre, lui, peut garder une adresse que le journal ne doit
 * pas garder, et il l'écarte alors ici. Le retrait d'un connecteur nomme son administrateur par son
 * adresse (`actor`, revue de la PR 541) : il écarte `actor`, le registre garde l'adresse comme
 * avant, et le journal ne l'écrit pas. Les clés écartées le sont au premier niveau du contenu.
 *
 * Seul le registre est rattrapé. Une panne du coffre ou de sa transaction remonte comme avant : la
 * dire faite serait affirmer révoqué un jeton qui peut être encore valable.
 *
 * Rend `true` si la ligne est inscrite, `false` sinon.
 */
export async function recordWithoutStopping(
  auditStore: AuditStore,
  event: AuditEventInput,
  log: { type: string; note: string; leaveOut?: readonly string[] },
): Promise<boolean> {
  try {
    await recordAuditEvent(auditStore, event);
    return true;
  } catch (error) {
    const leaveOut = new Set(log.leaveOut ?? []);
    const logged = Object.fromEntries(
      Object.entries(event.payload).filter(([key]) => !leaveOut.has(key)),
    );
    console.error(
      JSON.stringify({
        type: log.type,
        event: event.eventType,
        target: event.targetId,
        payload: redactAuditPayload(logged),
        note: log.note,
        error: reasonWithoutStatement(error),
      }),
    );
    return false;
  }
}
