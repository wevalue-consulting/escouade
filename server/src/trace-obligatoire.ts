// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#549, décision de Yacine du 10 décembre 2026, option C de la PR 905) : un changement et
 * sa trace s'écrivent dans la même transaction.
 *
 * - **Un changement** (créer, modifier, reprendre, relier, planifier) écrit sa ligne au registre sur
 *   la transaction qui l'écrit, juste avant de la valider. Si le registre refuse la ligne, la
 *   transaction est défaite : le changement n'a pas lieu. La route répond 503 avec le code
 *   `audit.write_failed` ({@link refusSansTrace}), un outil lève l'erreur au collègue IA.
 * - **Un geste d'arrêt** (pause, arrêt, révocation, suppression d'un collègue IA, d'un accès ou d'une
 *   règle) se fait même quand le registre est en panne. Sa ligne est écrite après le geste, « au
 *   mieux », et une ligne manquée part au journal du serveur. Un registre en panne n'empêche jamais
 *   d'arrêter un collègue IA. Depuis #909, {@link auMieux} écrit ces lignes ; les plus anciennes
 *   ont encore la leur.
 *
 * L'inventaire, et le classement de chaque écriture, sont dans la PR de cette décision et dans
 * `docs/guide/rssi.md` (« Le registre d'audit »). Depuis #909, les réglages d'administration
 * (permissions, réglages, politique réseau) suivent la même règle : fermer une permission (« non »,
 * ou retirer l'accord d'un groupe) et rendre l'authentification unique obligatoire sont des gestes
 * d'arrêt, tout le reste des changements. Les personnes et l'identité aussi (deuxième lot) : nommer
 * administrateur, retirer ce rôle et rendre l'accès sont des changements ; retirer une personne,
 * avec ses comptes reliés, retirer un fournisseur d'identité et délier un compte relié sont des
 * gestes d'arrêt. Les Recorders aussi (troisième lot) : connecter un Recorder, avec la connexion
 * qu'il remplace, est un changement ; finir une connexion (la déconnecter, la fin de la connexion de
 * la personne, une connexion arrivée au bout de sa durée) est un geste d'arrêt. L'ordinateur aussi
 * (quatrième lot) : effacer un navigateur, arrêter un ordinateur, le remettre à zéro sont des gestes
 * d'arrêt, dont la réponse compte les lignes manquées (`notRecorded`). Le code des dossiers de
 * l'ordinateur d'une personne, qu'Escouade ne monte plus depuis #181, suit la même règle : retirer
 * un dossier ou arrêter leur accès sont des gestes d'arrêt, donner un dossier un changement, retiré
 * aussitôt si le registre refuse sa ligne. Les clés d'accès et les consignes aussi (cinquième lot) :
 * poser une clé, la remplacer, enregistrer ou effacer ses consignes sont des changements ; révoquer
 * une clé était déjà un geste d'arrêt (#522), et une rotation que le coffre refuse reste un refus.
 * Les composants aussi (sixième lot) : accorder un composant à un collègue IA, lui donner une
 * fonction de données, le publier, enregistrer son brouillon (dans le catalogue comme au Banc
 * d'essai), son arrivée par le catalogue, la description qui suit la version et les fonctions que
 * l'édition personnelle donne sont des changements ; le retirer à un collègue IA, lui retirer une
 * fonction, le dépublier ou supprimer un composant du Banc d'essai sont des gestes d'arrêt, comptés
 * dans `notRecorded`. Un emploi d'un composant n'est ni l'un ni l'autre : un refus reste un refus,
 * et une lecture de données ne rend pas ses données sans sa ligne. Le septième lot : les mots de
 * passe (une demande de connexion, enregistrer un identifiant, donner un accord sont des
 * changements ; supprimer un identifiant, retirer ou suspendre un accord, annuler une demande des
 * gestes d'arrêt ; une connexion faite, un code demandé, un échec sur l'ordinateur des constats, au
 * mieux), le catalogue (installer, mettre à jour : 503), le code de liaison d'une messagerie, dépensé
 * dans la transaction du lien, et la réinitialisation d'un collègue IA, dont les conversations sont
 * supprimées dans la transaction de sa trace. Le huitième lot : la prise en main de l'ordinateur d'un
 * collègue IA. Rendre la main et lui donner un secret sont des changements dont l'état vit sur
 * l'ordinateur : leur ligne s'écrit d'abord, sur une transaction du registre (`enTransaction`)
 * tenue pendant l'appel et validée seulement s'il a réussi. Demander de l'aide, l'annuler et
 * demander un secret sont des constats, au mieux. Le neuvième lot : prendre la main est un
 * changement de la même façon (arbitrage du pilote du 16/12, suite), car elle ouvre à la personne
 * le navigateur du collègue IA ; une fiche du catalogue qui pose ou change des règles d'équipe répond
 * 503 quand le registre refuse leur ligne, et supprimer un collègue IA qu'une fiche a installé
 * révoque ses règles même registre en panne, leur ligne au mieux. Le dixième lot : les validations
 * (`approvals/store.ts`). Relâcher un réglage, de la personne ou de l'équipe, poser une règle, la
 * modifier, révoquer une règle d'équipe qui retient une action sont des changements, un réglage qui
 * ferme et ouvre à la fois entier ou pas du tout ; un réglage qui ne fait que fermer, une règle
 * seulement resserrée, révoquer une règle d'équipe qui autorise, retirer un accord donné pour une
 * conversation sont des gestes d'arrêt, comptés dans `notRecorded`, et une demande qu'un
 * changement retire garde sa ligne au mieux. Le onzième lot : les réponses d'une personne à ses
 * demandes, et ses propres règles révoquées. Autoriser et « Je l'ai fait moi-même » sont des
 * changements (l'action part, ou le collègue IA continue comme si elle était faite), et la demande
 * attend toujours quand le registre les refuse. Refuser est un geste d'arrêt : un « Non » défait ne
 * retiendrait plus l'action. Une règle à soi révoquée suit celles de l'équipe. Une demande retirée
 * dès son ouverture arrête le collègue IA consulté même quand le registre refuse cette ligne ;
 * registre tout à fait en panne, la porte échoue avant (`approval.evaluated`), et rien ne s'ouvre.
 *
 * POURQUOI LA MÊME TRANSACTION, ET PAS « LA TRACE D'ABORD ». Une trace écrite avant le changement
 * dirait un changement qui peut encore échouer ; écrite après, elle peut manquer. Dans la même
 * transaction, l'un n'existe jamais sans l'autre, et rien ne reste à rattraper.
 *
 * LES SORTIES DU REGISTRE (OpenTelemetry, enregistrement des actions) n'entendent une ligne écrite
 * dans une transaction qu'une fois celle-ci validée, et jamais si elle est défaite
 * (`db/apres-validation.ts`, septième lot de #909). Avant, elles l'entendaient à son écriture : une
 * transaction défaite ensuite, par le refus d'une ligne suivante ou par l'échec de la validation,
 * laissait dehors une ligne que le registre n'a pas gardée.
 */
import { personError } from "@openbot/shared/person-messages";
import type { Context } from "hono";
import {
  type AuditEventInput,
  type AuditStore,
  type AuditTransaction,
  recordAuditEvent,
} from "./audit";
import { reasonWithoutStatement } from "./db/query-failure";

/** Le registre a refusé la trace d'un changement : la transaction du changement est défaite. */
export class TraceRefuseeError extends Error {
  readonly eventType: string;

  constructor(eventType: string, cause: unknown) {
    super(
      `The audit trail could not record ${eventType}, so the change was not made.`,
      { cause },
    );
    this.name = "TraceRefuseeError";
    this.eventType = eventType;
  }
}

/**
 * Escouade (#549) : un geste d'arrêt fait au milieu d'une modification, puis le reste refusé faute
 * de trace. Le message dit les deux : ce qui est fait (`fait`, une phrase), et que le reste ne l'est
 * pas. Un refus ordinaire dirait « rien n'a été fait », ce qui serait faux.
 */
export class ResteRefuseError extends TraceRefuseeError {
  readonly fait: string;

  constructor(fait: string, refus: TraceRefuseeError) {
    super(refus.eventType, refus.cause);
    this.name = "ResteRefuseError";
    this.fait = fait;
    this.message = `${fait} The rest of the change wasn't made, because the audit trail couldn't record it.`;
  }
}

/**
 * Ce qu'un changement écrit au registre, sur sa propre transaction, après ses autres écritures et
 * avant de la valider. `resultat` est ce que le changement a produit (le collègue IA créé, la
 * routine), pour que la ligne le nomme.
 */
export type Inscription<T = void> = (
  transaction: AuditTransaction,
  resultat: T,
) => Promise<void>;

/**
 * L'inscription stricte d'un changement : la ligne sur la transaction du changement, et un refus du
 * registre levé en {@link TraceRefuseeError}, qui défait la transaction.
 *
 * Sans registre (un déploiement de test qui n'en passe pas), rien à écrire : le changement se fait,
 * comme avant. Un registre sans `dans` (un registre de test en mémoire) reçoit la ligne tel quel.
 */
export function inscription<T = void>(
  auditStore: AuditStore | undefined,
  evenement: (resultat: T) => AuditEventInput,
): Inscription<T> {
  return async (transaction, resultat) => {
    if (!auditStore) return;
    const event = evenement(resultat);
    const registre = auditStore.dans
      ? auditStore.dans(transaction)
      : auditStore;
    try {
      await recordAuditEvent(registre, event);
    } catch (error) {
      throw new TraceRefuseeError(event.eventType, error);
    }
  };
}

/**
 * Escouade (#909) : plusieurs lignes pour un même changement, sur sa transaction, dans l'ordre. Un
 * refus de l'une défait le changement et toutes les autres. Pour un changement qui en entraîne
 * d'autres dans la même transaction : des interrupteurs enregistrés ensemble, et les accords qu'ils
 * suspendent.
 */
export function inscriptions<T = void>(
  auditStore: AuditStore | undefined,
  evenements: (resultat: T) => readonly AuditEventInput[],
): Inscription<T> {
  return async (transaction, resultat) => {
    if (!auditStore) return;
    for (const event of evenements(resultat))
      await inscription(auditStore, () => event)(transaction, undefined);
  };
}

/**
 * Escouade (#909) : la ligne d'un geste d'arrêt, écrite après lui, au mieux. Le geste est déjà fait :
 * un refus du registre ne le défait pas et ne fait pas échouer la réponse. La ligne manquée part au
 * journal du serveur sous `type`, avec la raison de la base, sans la requête ni ses valeurs.
 *
 * Rend `false` quand la ligne a manqué, pour l'appelant qui doit le dire à part : le retrait d'une
 * personne compte ses lignes manquées dans `notRecorded` (#522, « jamais en silence »).
 */
export async function auMieux(
  auditStore: AuditStore | undefined,
  type: string,
  event: AuditEventInput,
): Promise<boolean> {
  if (!auditStore) return true;
  try {
    await recordAuditEvent(auditStore, event);
  } catch (error) {
    console.error(
      JSON.stringify({
        type,
        eventType: event.eventType,
        ...(event.targetId ? { targetId: event.targetId } : {}),
        error: reasonWithoutStatement(error),
      }),
    );
    return false;
  }
  return true;
}

/** Si `error` est un refus du registre : la raison au journal, sans la requête. */
export function journaliserLeRefus(error: TraceRefuseeError): void {
  console.error(
    JSON.stringify({
      type: "changement-refuse-sans-trace",
      eventType: error.eventType,
      error: reasonWithoutStatement(error.cause),
    }),
  );
}

/**
 * La réponse d'une route dont le changement a été défait faute de trace : 503 et
 * `audit.write_failed`. `undefined` pour toute autre erreur, que la route traite comme avant.
 */
export function refusSansTrace(
  context: Context,
  error: unknown,
): Response | undefined {
  if (!(error instanceof TraceRefuseeError)) return undefined;
  journaliserLeRefus(error);
  return context.json(personError("audit.write_failed"), 503);
}

/**
 * Escouade (#909, troisième lot) : la même réponse, pour une route qui rend sa `Response` sans le
 * contexte de Hono (le navigateur d'une personne, celui d'un collègue IA). `undefined` pour toute
 * autre erreur.
 */
export function reponseSansTrace(error: unknown): Response | undefined {
  if (!(error instanceof TraceRefuseeError)) return undefined;
  journaliserLeRefus(error);
  return Response.json(personError("audit.write_failed"), { status: 503 });
}
