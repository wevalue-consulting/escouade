// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#818, suite de #794, #800 et #803) : À LA LECTURE DU REGISTRE, CE QUE LA CARTE DE
 * VALIDATION MASQUE EST MASQUÉ AUSSI DANS LES LIGNES ÉCRITES AVANT.
 *
 * Depuis #794, #800 et #803, les lignes d'une action gardent masqué ce que sa carte masque : une
 * valeur qui ressemble à un mot de passe, une clé ou un jeton (`password=…`, `token: …`,
 * `api_key=…`, `Bearer …`), remplacée par `[private value]` (`maskSecretsInText`,
 * `approvals/types.ts`). Les lignes écrites avant gardent le secret en base, et le registre est en
 * ajout seul : rien n'est réécrit ni effacé, comme pour les partages privés de #587
 * (`audit-partage-prive.ts`). Elles sont donc masquées à la lecture, par le lecteur du registre
 * (`createAuditReader` dans ./audit.ts), qui sert l'écran, l'API (`GET /api/admin/audit-events`),
 * son export CSV (`auditExportStream`) et les rejeux qui le lisent (l'essai d'une règle d'équipe,
 * « Ce qui se passerait » sur l'historique, l'aperçu d'une liste réseau sur les pages récemment
 * visitées, qui saute une page dont on ne peut plus savoir à quel site elle appartient, #827,
 * `admin/network-replay.ts`), et
 * par la lecture d'une seule ligne que fait « Ce qui se passerait » (`readAuditEvent`, what-if.ts).
 * Le rapport des refus d'un composant (`recentRefusals`, `components/functions.ts`) lit la table
 * lui-même, et masque la raison de chacun des quatre types de refus qu'il lit, plus que ce lecteur
 * (#827).
 *
 * Les champs masqués, ligne par ligne :
 *
 * - **la décision de la porte et la réponse de la personne** (`approval.evaluated`,
 *   `approval.person_decided`) : la page, le fichier, la commande et le dossier (`targetSubject`,
 *   #803), et la portée (`scope`), qui est pour un fichier le dossier de son chemin (#818) ;
 * - **une action d'un ordinateur** (`computer.action_*`), sur l'ordinateur du collègue IA comme dans
 *   un dossier de l'ordinateur de l'agent (`targetType: "host_access"`) : la page, la commande, le
 *   fichier, le dossier et le nom de l'élément (#794, #800, #803), et le message d'erreur
 *   (`failure`) et la raison d'un refus (`reason`), qui peuvent citer une adresse ou une commande
 *   (#818). Une phrase du produit y reste telle quelle (`messageAuRegistre`) : elle ne cite rien de
 *   l'action, et `SECRET_HIDDEN_ON_CARD` nomme en exemple `password=…` ;
 * - **le retrait d'un accord donné pour la conversation** (`approval.rule_changed` avec
 *   `layer: "conversation"`) : sa portée (`rule.scope`), celle de l'action sur la carte de laquelle
 *   il a été donné (#818) ;
 * - **« Ce qui se passerait » sur une ligne du registre** (`what_if.checked` avec
 *   `from: "audit_row"`) : le nom de l'élément, la commande et le fichier de l'action qu'il a tirée
 *   d'une ligne et recopiée dans la sienne (`action.label`, `action.command`, `action.file`). Depuis
 *   #818, il lit la ligne masquée ; avant, il recopiait en clair ceux d'une ligne d'avant #794 et
 *   #803. Une question tapée par l'administrateur (`from: "question"`) reste telle qu'il l'a tapée.
 *
 * Le masque est celui de la carte, et il est idempotent : une ligne déjà masquée à l'écriture se lit
 * telle quelle. Sans secret, rien ne change, et la ligne est rendue telle qu'elle est en base. Une
 * ligne d'un autre type passe telle quelle, même avec un champ du même nom : la raison d'une demande
 * d'aide, le texte d'une question (retiré par #587), une règle écrite par une personne ou par
 * l'administrateur (`approval.rule_changed` d'une règle), dont la portée est la clé telle qu'elle l'a
 * tapée (la révocation d'une règle personnelle, elle, est masquée à son écriture : #909). L'ordre
 * et le nombre des lignes ne changent pas : la pagination du lecteur reste juste.
 */
import { maskSecretsInText, messageAuRegistre } from "./approvals/types";
import type { AuditEvent } from "./audit";

/** Les lignes de la porte qui nomment une action : sa décision, et la réponse de la personne. */
const LIGNES_DE_LA_PORTE = new Set([
  "approval.evaluated",
  "approval.person_decided",
]);
const CHAMPS_DE_LA_PORTE = ["page", "file", "command", "folder", "scope"];
/** Les lignes d'une action d'un ordinateur, celui du collègue IA ou celui de l'agent. */
const LIGNE_D_UNE_ACTION = "computer.action_";
const CHAMPS_D_UNE_ACTION = ["page", "file", "command", "folder"];
/**
 * Le message d'erreur et la raison d'un refus : masqués de même, sauf une phrase du produit
 * (`messageAuRegistre`), comme `SECRET_HIDDEN_ON_CARD` que l'écran traduit mot pour mot.
 */
const MESSAGES_D_UNE_ACTION = ["failure", "reason"];

function estUnObjet(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** L'objet, ses champs nommés masqués, ou le même objet si aucun ne portait de secret. */
function masquerChamps(
  objet: Record<string, unknown>,
  champs: readonly string[],
  masquer: (texte: string) => string = maskSecretsInText,
): Record<string, unknown> {
  let masque: Record<string, unknown> | undefined;
  for (const champ of champs) {
    const texte = objet[champ];
    if (typeof texte !== "string") continue;
    const apres = masquer(texte);
    if (apres !== texte) {
      masque ??= { ...objet };
      masque[champ] = apres;
    }
  }
  return masque ?? objet;
}

/** Le contenu d'une ligne de ce type, ce que la carte masque masqué ; le même objet sinon. */
function contenuMasque(
  eventType: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (LIGNES_DE_LA_PORTE.has(eventType))
    return masquerChamps(payload, CHAMPS_DE_LA_PORTE);
  if (eventType.startsWith(LIGNE_D_UNE_ACTION)) {
    const masque = masquerChamps(
      masquerChamps(payload, CHAMPS_D_UNE_ACTION),
      MESSAGES_D_UNE_ACTION,
      messageAuRegistre,
    );
    const element = payload.element;
    if (!estUnObjet(element)) return masque;
    const nomme = masquerChamps(element, ["name"]);
    return nomme === element ? masque : { ...masque, element: nomme };
  }
  if (
    eventType === "approval.rule_changed" &&
    payload.layer === "conversation" &&
    estUnObjet(payload.rule)
  ) {
    const regle = masquerChamps(payload.rule, ["scope"]);
    return regle === payload.rule ? payload : { ...payload, rule: regle };
  }
  if (
    eventType === "what_if.checked" &&
    payload.from === "audit_row" &&
    estUnObjet(payload.action)
  ) {
    const action = masquerChamps(payload.action, ["label", "command", "file"]);
    return action === payload.action ? payload : { ...payload, action };
  }
  return payload;
}

/**
 * La ligne telle que le registre la rend : ce que la carte de l'action masque, masqué, quelle que
 * soit la date de la ligne. La même ligne quand rien n'est à masquer.
 */
export function sansSecretEnClair(event: AuditEvent): AuditEvent {
  const avant = event.payload ?? {};
  const apres = contenuMasque(event.eventType, avant);
  return apres === avant ? event : { ...event, payload: apres };
}
