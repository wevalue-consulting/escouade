import {
  APPROVAL_CARD_DEPTH,
  APPROVAL_CARD_ENTRIES,
} from "./approval-card-limits";
import {
  CONTENU_NON_MONTRE,
  CREATION_SANS_CONTENU,
  CREATION_SANS_IDENTIFIANT,
  encadree,
  encadreeNombre,
  PARENT_ILLISIBLE,
  PARENT_INVALIDE,
  PARTAGE_PARENT_CHANGE,
  SOUS_PARENT_INTERDIT,
} from "./lasuite-docs";
import {
  CONNEXION_FICHIERS_REFUSEE,
  CONTENU_DU_DOSSIER_ILLISIBLE,
  DOSSIER_ILLISIBLE,
  DOSSIER_NON_MONTRE,
  MAX_DEPOT_OCTETS,
  PANNE_PASSAGERE_DE_FICHIERS,
  REFUS_DEPOT_AVANT_CARTE,
} from "./lasuite-drive";
import { policyRefusalForPerson } from "./policy-refusal";

/**
 * What a Bot is told when a step it asked for was not carried out by it, and what the person sees
 * for the same step.
 *
 * The sentences below are written to the model: they say who decided, and what to do next, so the
 * Bot reports it truthfully and does not go looking for another way round. The same text came back
 * as the step's result and was drawn as it stood, in the transcript beside "Ran a command" and in
 * the Computer panel's Activity, so a person read "Do not try this action ... again" about their own
 * decision. They live here, beside {@link outcomeForPerson}, so the app can translate exactly the
 * sentences the server sends, and a change to one cannot leave the other behind.
 *
 * EVERY SENTENCE THE SERVER ANSWERS A STEP WITH IS EXPORTED FROM HERE, the fixed ones as constants
 * and the ones that carry a reason as functions. `server/tests/approval-outcomes-for-person.test.ts`
 * walks these exports and the approval service's, and fails on any that a person would still read in
 * the words written for the Bot, so a sentence added later cannot leak by being forgotten here.
 */

/**
 * What the Bot is told when the person says no. Plain, and distinct from a policy or boundary
 * refusal, so the model reports it truthfully and does not go looking for another way round it.
 */
export const DECLINED_BY_PERSON =
  "The person declined this action when you asked for their approval, so it was not done. This was their decision, not a policy or a boundary. Do not try this action, or anything equivalent, again in this conversation unless the person asks you to in words; tell them you did not do it because they declined.";
/** What a Bot retrying an action that is still waiting is told, instead of opening a second request. */
export const ALREADY_WAITING =
  "An identical request is already waiting for the person's decision on the Bot's page, so this was not done and no second request was made. Do not repeat it; wait for their answer.";
/**
 * Escouade (#24) : la même phrase telle qu'elle était écrite avant que le produit ne soit plus nommé
 * OpenBot. Les conversations déjà enregistrées la gardent comme résultat d'une étape : elle reste
 * traduite pour la personne, et n'est plus jamais envoyée.
 */
const ALREADY_WAITING_BEFORE_24 =
  "An identical request is already waiting for the person's decision on the Bot's page in OpenBot, so this was not done and no second request was made. Do not repeat it; wait for their answer.";
/**
 * ONE VOICE FOR EVERY STEP THAT DID NOT RUN: what happened, then the same two ways on.
 *
 * Three of these used to point three ways: "Do not assume it succeeded", "Run it again if it is
 * still needed" and "Carry on without it". A Bot told only not to assume did nothing with the gap,
 * and one told to carry on left it out of its answer without a word. Every "not run" answer now says
 * what happened and then the same thing: run it again if it is still needed, or say in the answer
 * that it could not be had. `why` is one sentence, with its full stop.
 */
export function notRun(why: string): string {
  return `Not run: ${why} Run it again if you still need it, or say in your answer that you could not get it.`;
}

/*
 * Escouade (#516) : ces deux phrases sont reconnues EN TOUTES LETTRES (`withdrawnBeforeRunning`,
 * `resultRank`). Reformuler l'une d'elles fait retomber les retraits déjà écrits en base au rang 1,
 * comme avant #516 : un « peut-être exécuté » écrit pendant l'attente ne leur céderait plus. Pour en
 * changer le texte, garder l'ancienne phrase dans `withdrawnBeforeRunning`, comme `MAYBE_RUN_HEAD`
 * garde sa marque.
 */
export const WITHDRAWN_APPROVALS_OFF = notRun(
  "this request was withdrawn because the person switched off asking before changes.",
);
export const WITHDRAWN_RULE_ALLOWS = notRun(
  "this request was withdrawn because a rule the person saved now allows it without asking.",
);
/**
 * Escouade (#516) : la réponse d'une demande retirée pendant qu'elle attendait la personne.
 *
 * Le retrait ne prend qu'une demande encore en attente, dans la transaction qui change son état
 * (`withdrawPending`, `server/src/approvals/store.ts`), puis la conversation reprend avec cette
 * phrase pour résultat, sans rien exécuter : l'action n'a pas eu lieu. Ce n'est pas une supposition,
 * comme le « non exécuté » qu'on donne à un appel resté sans réponse, mais ce qui s'est passé. La
 * réponse vaut donc un vrai résultat (`resultRank`, `server/src/runtime/postgres-agent-runner.ts`),
 * et remplace un « peut-être exécuté » qu'un autre tour a écrit entre-temps pour le même appel.
 */
export function withdrawnBeforeRunning(text: string): boolean {
  return text === WITHDRAWN_APPROVALS_OFF || text === WITHDRAWN_RULE_ALLOWS;
}
/**
 * What a hand-off answers the Bot with once the person has done it themselves.
 *
 * Not a refusal, and the one sentence here that is not "not done": the thing was done, by the
 * person. See {@link doneByPerson}.
 */
export const HANDLED_BY_PERSON =
  "The person did this themselves. Do not repeat it; continue from what they have done.";
/**
 * An approved step that started, on a process that stopped before saving what happened. Repeating it
 * could do it twice, so it is not repeated, and the Bot is told to find out.
 */
export const OUTCOME_UNKNOWN =
  "This action was started but its outcome is unknown. It was not repeated. Check whether it happened before asking the person again.";
/**
 * Escouade (#458, #471) : un partage privé déjà parti, une fois, sur l'accord du propriétaire, que le
 * rejeu ne refait pas (`server/src/proactive/private-share.ts`). Dit seulement quand le départ est
 * sûr : la reprise de l'accord a fait partir le relais elle-même (#409).
 */
export const PRIVATE_SHARE_ALREADY_SENT =
  "This was already shared once, with the owner's permission. It was not sent again, and is not to be sent again.";
/**
 * Escouade (#471) : un partage privé peut-être parti. L'accord à usage unique a servi à un appel, dont
 * on ne sait pas si l'envoi a abouti ; rien ne repart sur cet accord.
 */
export const PRIVATE_SHARE_MAYBE_SENT =
  "This may already have been shared: the owner's permission for it was already used once, and whether that send went out is not known here (it may have gone out, or failed on the way). It was not sent again, and is not to be sent again. Tell the person it may or may not have reached them, so they can check.";
/**
 * Escouade (#511, point 6) : si la réponse d'une étape est l'une de ces deux phrases. Rien n'est
 * parti de cette étape : le fil la dessine « non exécutée », avec la phrase de la personne, et non
 * comme un résultat d'outil ordinaire.
 */
export function notSentAgain(text: string): boolean {
  const said = text.trim();
  return (
    said === PRIVATE_SHARE_ALREADY_SENT || said === PRIVATE_SHARE_MAYBE_SENT
  );
}
/**
 * Escouade (#232, point 2 ; #482) : un envoi que la porte des validations reconnaît, refusé avant sa
 * carte parce qu'elle en masquerait un secret, par application connectée
 * (`server/src/plugins/plugin-store/calls.ts`) ou par l'ordinateur des collègues IA
 * (`server/src/computer/gateway.ts`). La ligne de l'ordinateur la garde pour raison au registre ;
 * la personne lit la sienne (`FOR_PERSON`), là comme dans la colonne « Décision ».
 */
export const SECRET_HIDDEN_ON_CARD =
  "Refused before asking the person: this sends something to other people or changes a sign-in detail, and its approval card would hide part of it because it looks like a password, a key or a token (such as password=…, token: …, api_key=…, Bearer …, or a field named like a password, a secret or a token). Allow once would then send it in clear without the person having read it. Nothing was sent and no card was shown. Leave such values out and try again; if the person wants to share a secret or change it, tell them to do it themselves.";
/**
 * Escouade (#485, suite de #232) : un envoi que la porte des validations reconnaît, refusé avant sa
 * carte parce qu'elle n'en montrerait pas tout. La carte d'un envoi reconnu montre ses textes en
 * entier, mais au plus {@link APPROVAL_CARD_ENTRIES} éléments par liste et autant de champs, et
 * {@link APPROVAL_CARD_DEPTH} niveaux d'imbrication (`./approval-card-limits.ts`) : un 21e
 * destinataire n'y figurerait pas, et « Autoriser une fois » l'enverrait quand même. Refusé par
 * application connectée (`server/src/plugins/plugin-store/calls.ts`) ou par l'ordinateur des
 * collègues IA (`server/src/computer/gateway.ts`), comme {@link SECRET_HIDDEN_ON_CARD}. Les limites
 * que dit la phrase sont celles de la carte, lues à la même source ; la personne lit la sienne
 * (`FOR_PERSON`), là comme dans la colonne « Décision » du registre.
 */
export const CUT_ON_CARD = `Refused before asking the person: this sends something to other people or changes a sign-in detail, and its approval card would not show all of it. The card shows at most ${APPROVAL_CARD_ENTRIES} entries in a list (such as ${APPROVAL_CARD_ENTRIES} recipients), at most ${APPROVAL_CARD_ENTRIES} fields and at most ${APPROVAL_CARD_DEPTH} levels of nesting; anything beyond that is left out. Allow once would then send what the person could not read. Nothing was sent and no card was shown. Tell the person why. They can send it themselves, or ask you to send it in smaller parts that each fit on the card: at most ${APPROVAL_CARD_ENTRIES} entries in each list, at most ${APPROVAL_CARD_ENTRIES} fields, and nothing nested more than ${APPROVAL_CARD_DEPTH} levels deep (rich formatting written as plain text).`;
/**
 * Escouade (#454) : la marque de toute réponse « peut-être exécuté ». NE JAMAIS LA CHANGER.
 *
 * Le serveur reconnaît une réponse provisoire à son début, pas à sa phrase entière (`resultRank`,
 * `server/src/runtime/postgres-agent-runner.ts`) : une suite du serveur qui apporte le vrai résultat
 * la remplace. Les « Maybe run » déjà écrits en base, dont ceux de la v0.2.12 (#423), commencent
 * par cette marque. La phrase qui la suit peut être réécrite ; la marque, non : changée, elle ferait
 * de chaque « peut-être exécuté » gardé un vrai résultat, que plus rien ne remplace.
 */
export const MAYBE_RUN_HEAD = "Maybe run: ";

/**
 * Escouade (#454) : une réponse « peut-être exécuté », dans la voix de `notRun` : ce qu'on sait,
 * puis la même suite, vérifier avant de refaire. `why` est une phrase, avec son point.
 */
export function maybeRun(why: string): string {
  return `${MAYBE_RUN_HEAD}${why} Check whether it happened before running it again, or say in your answer that you do not know whether it was done.`;
}

/** Escouade (#454) : si une réponse dit « peut-être exécuté », à sa marque. */
export function isMaybeRun(text: string): boolean {
  return text.trimStart().startsWith(MAYBE_RUN_HEAD);
}

/**
 * Escouade (#423) : ce que lit le collègue IA d'un appel resté sans réponse qui a pu écrire : un
 * appel d'application, ou un outil hors application qui écrit (#454, `shared/unanswered-calls.ts`).
 * L'app le donne à la place de « Not run » (`repairUnansweredToolCalls`), le serveur aussi dans un
 * tour sans navigateur (`sanitizeSeededHistory`), et les harnais (`NO_ANSWER_CAME`).
 *
 * Après un Stop, une écriture déjà partie (une invitation, un brouillon, un dépôt) va à son terme,
 * mais sa réponse n'arrive pas dans le fil (PR 417). Dite « Not run: … Run it again », elle était
 * refaite : deux invitations chez le fournisseur. Le navigateur ne sait pas pourquoi un appel est
 * resté sans réponse (Stop, page rechargée, validation encore en attente) : il dit donc ce qu'il
 * sait, que l'action a pu avoir lieu, et demande de vérifier avant de la refaire.
 *
 * Provisoire comme « Not run » : un vrai résultat qu'une suite du serveur apporte la remplace
 * (`resultRank`, `server/src/runtime/postgres-agent-runner.ts`), reconnu à sa marque
 * (`MAYBE_RUN_HEAD`).
 */
export const MAYBE_RUN = maybeRun(
  "no result came back for this call, but it may have been carried out, for instance if the turn was stopped after the call was sent.",
);

/**
 * Escouade (#1845) : ce que lit le collègue IA d'une action dont la carte attend encore la personne,
 * quand un autre tour commence dans la conversation. Elle lisait `MAYBE_RUN`, « peut-être fait », et
 * la redemandait. Rien n'a eu lieu : la réponse le dit, et n'invite pas à refaire, au contraire de
 * `notRun`. Elle commence comme lui, donc un vrai résultat la remplace (`resultRank`).
 */
export const WAITING_FOR_DECISION =
  "Not run: this action is waiting for the person's decision on its card, so nothing has been done yet. Do not run it again and do not ask for it again: if they allow it, it is carried out then. If it matters to your answer, tell them it still needs their decision.";

/**
 * Escouade (#1845) : la même, une fois la carte autorisée, tant que son résultat n'est pas
 * enregistré. Ni « pas fait », ni « peut-être fait » : elle est en cours, et la refaire la ferait
 * deux fois. Provisoire elle aussi (`isProvisionalOutcome`).
 */
export const APPROVED_IN_PROGRESS =
  "In progress: the person already allowed this action and it is being carried out now. Do not run it again and do not ask for it again: its result will come back in this conversation.";

/**
 * Escouade (#1845) : une action dont la carte attend, mais que la personne ne voit plus : sa
 * conversation a perdu l'accès à ce que l'action modifie. Dire « sa carte vous attend » serait faux.
 * Provisoire comme `WAITING_FOR_DECISION` : l'accès peut revenir, et la carte avec lui.
 */
export const CARD_UNAVAILABLE =
  "Not run: the person can no longer see or answer the card for this action, because this conversation lost access to what it would change, so nothing has been done. Do not run it again and do not ask for it again: say so in your answer, and that their administrator can check the access.";

/** Le début de chaque réponse « non exécuté » ({@link notRun}). */
const NOT_RUN_HEAD = notRun("\u0000").split("\u0000")[0] ?? "Not run: ";

/**
 * Escouade (#1845) : si une réponse d'outil ne dit pas encore ce qu'est devenue l'action. Un vrai
 * résultat la remplace. Une demande retirée commence comme `notRun`, et elle est définitive.
 */
export function isProvisionalOutcome(text: string): boolean {
  if (withdrawnBeforeRunning(text)) return false;
  return (
    text.startsWith(NOT_RUN_HEAD) ||
    isMaybeRun(text) ||
    text === APPROVED_IN_PROGRESS
  );
}

/**
 * Escouade (#454) : ce que lit le collègue IA d'une action d'ordinateur arrêtée en route par le Stop.
 * La demande était partie vers l'ordinateur : l'action a pu avoir lieu (un clic, une saisie, un
 * fichier écrit), et « Stopped. » laissait croire qu'elle n'avait rien fait. Voir `callComputer`.
 */
export const COMPUTER_MAYBE_RUN = maybeRun(
  "the turn was stopped while this action was on its way to the computer, so it may have been done.",
);

/**
 * Escouade (#454) : ce que lit le collègue IA, dans un tour sans navigateur, d'une action d'ordinateur
 * restée sans réponse : peut-être faite, ou encore en cours. Le serveur l'exécutait quand le tour
 * d'avant s'est arrêté (son délai, un Stop), ou c'est le navigateur qui l'exécute encore, dans une
 * conversation qu'il partage avec une routine. Dans ce second cas, vérifier ne voit pas encore son
 * effet, et « vérifie avant de la refaire » (`maybeRun`) la faisait refaire : deux exécutions.
 *
 * Une action dont on ne sait pas si elle a eu lieu n'est jamais relancée d'office : la règle de #457
 * et #471. Pas de « vérifier avant de refaire » ici : la consigne est de ne pas la refaire dans ce
 * tour, et de dire qu'on ne sait pas. CE N'EST QU'UNE CONSIGNE, LUE PAR LE MODÈLE : rien dans le code
 * ne refuse un nouvel appel identique, là où les files de reprise tiennent la même règle par le code
 * (`OUTCOME_UNKNOWN`). Ne pas écrire, ici ni à l'écran, que l'action « n'est pas refaite ». D'où une
 * phrase à part, hors de `maybeRun`, qui garde sa marque (`MAYBE_RUN_HEAD`) : le serveur la tient
 * pour provisoire (`resultRank`), l'écran pour « peut-être fait ».
 */
export const COMPUTER_MAYBE_IN_FLIGHT = `${MAYBE_RUN_HEAD}this computer action got no result back, so it may have been done or may still be in progress. Do not run it again in this turn; say in your answer that you do not know whether it happened.`;

/**
 * Escouade (#516) : la même consigne, dans un tour sans navigateur, pour un relais (`message_bot`)
 * ou un sous-agent (`run_subagent`) resté sans réponse (`MAY_STILL_RUN`, `shared/unanswered-calls.ts`).
 * Leur travail peut continuer après l'arrêt du tour qui les a demandés : le relais peut partir même
 * si le tour s'arrête pendant l'appel, et l'autre collègue IA répond plus tard ; l'appel que le tour
 * d'un sous-agent avait en cours peut aller à son terme après lui. Vérifier ne voit pas encore leur
 * effet.
 *
 * Une phrase à elle, et non celle de l'ordinateur : « this computer action » serait faux d'un relais.
 * Même marque, même consigne, et comme pour l'ordinateur CE N'EST QU'UNE CONSIGNE, LUE PAR LE
 * MODÈLE : rien dans le code ne refuse un nouvel appel identique.
 */
export const MAYBE_STILL_RUNNING = `${MAYBE_RUN_HEAD}no result came back for this call, and its work may have been done or may still be in progress: a handoff or a subagent can go on after the turn that asked for it stopped. Do not run it again in this turn; say in your answer that you do not know whether it happened.`;

/**
 * What a call nothing answered is answered with, in the voice of every "not run" result (see
 * `notRun`), when it cannot have written anything: a read, or a step the browser runs itself.
 *
 * Escouade (#454) : écrite ici, et plus dans `app/src/lib/copilot/repair-history.ts`, pour que la
 * personne la lise en français (`WHY_FR`) et que le test des phrases pour la personne la parcoure.
 */
export const UNANSWERED = notRun(
  "no result came back for this call before the conversation moved on.",
);
/** An approved step that was turned away by the check just before it ran, with no reason of its own. */
export const NOT_DONE = "Not done.";
/**
 * A step asked for in the same breath as one that waited for the person, which the turn stopped
 * before running. The turn picks up again with an answer for every step it asked for, so a Bot that
 * waits for all of them before it goes on (the Claude Agent SDK's does) is not left waiting for ever.
 *
 * Escouade (#535) : seulement pour une étape qui n'a pas pu agir. Une étape qui a pu écrire reçoit la
 * réponse que la conversation garde pour elle, sinon « peut-être exécuté » (`notRunBeside`, dans
 * `toolkit/src/run-turn.ts`).
 */
export const NOT_RUN_WHILE_WAITING = notRun(
  "the turn stopped before this step to wait for the person on another step asked for at the same time.",
);

/**
 * Escouade (#603) : une étape demandée dans le même pas qu'une autre, que le tour n'a pas lancée
 * parce qu'une personne l'a arrêté (son Stop) pendant que l'autre s'exécutait. Un constat : le
 * middleware des outils du tour ne l'a jamais commencée (`HeadlessToolsMiddleware`).
 *
 * PAS LA VOIX COMMUNE DES « NOT RUN ». Celle-ci finit par « Run it again if you still need it » : au
 * tour suivant, le modèle refaisait l'étape que la personne avait arrêtée. Il ne la refait que si la
 * personne la redemande.
 */
export const NOT_RUN_AFTER_STOP =
  "Not run: the person stopped the turn before this step ran. Run it only if they ask for it again.";

/**
 * Escouade (#603) : la même étape, quand le tour s'est arrêté lui-même : son délai, une pause, un
 * verrou perdu. Personne n'a demandé l'arrêt : la voix commune des « Not run ».
 */
export const NOT_RUN_AFTER_TURN_STOPPED = notRun(
  "the turn was stopped before this step ran.",
);

/**
 * A computer action asked for in the same step as one that failed before it, which was not run. The
 * page is no longer the one the Bot planned the rest of the step on, so it looks again first. See
 * `shared/tool-steps.ts`.
 */
export const NOT_RUN_AFTER_FAILURE =
  "Not run: an earlier browser action in this step failed. Look at the page again before trying it.";

/**
 * Escouade (#835, revue de la PR 833) : ce que l'ordinateur répond, en 409, à une touche sans ref
 * que le serveur a jugée sur l'élément qui avait le focus au dernier instantané, quand cet élément ne
 * l'a plus : la touche n'est pas pressée. Mot pour mot `FOCUS_MOVED`
 * (`agent-computer/src/focused-key.ts`), que l'ordinateur écrit pour le collègue IA ; recopiée ici,
 * car l'image de l'ordinateur n'emporte pas ce module, et `server/tests/refus-focus-835.test.ts`
 * vérifie que les deux phrases restent les mêmes.
 *
 * La personne peut la lire après une carte : la carte nomme la zone « Message » qui avait le focus à
 * l'instantané, elle l'autorise, et l'ordinateur répond que le focus a bougé depuis (un clic dans un
 * autre champ, que l'instantané gardé ne suit pas). Elle la lit alors dans ses mots
 * ({@link outcomeForPerson}), sur la ligne de l'étape et dans l'activité de l'ordinateur.
 */
export const COMPUTER_FOCUS_MOVED =
  "The focus has moved since the last snapshot, so this key was not pressed. Take a new snapshot and press it again, or pass the ref of the element to press.";

/**
 * An approved step that the check just before it ran turned away. `why` is one sentence, with its
 * full stop, written for whoever reads it ("The rule that allowed this was removed before it ran.").
 */
export function notDoneOnRecheck(why: string): string {
  return `Not done: ${why} Ask the person again if it is still needed.`;
}

/** An approved step whose work ran out of tries, with what stopped it. */
export function notCarriedOut(reason: string): string {
  return `Not done: this action could not be carried out (${reason.slice(0, 300)}). Check whether it happened before asking the person again.`;
}

/**
 * Escouade : la langue dans laquelle une personne lit l'issue d'une étape. L'anglais reste celui
 * d'origine, mot pour mot ; le français est celui de l'interface (`app/src/lib/i18n`). Le collègue
 * IA, lui, reçoit toujours les phrases anglaises ci-dessus.
 */
export type OutcomeLanguage = "en" | "fr";

const FOR_PERSON = new Map<string, Readonly<Record<OutcomeLanguage, string>>>([
  [DECLINED_BY_PERSON, { en: "You declined it.", fr: "Vous l'avez refusé." }],
  [
    ALREADY_WAITING,
    {
      en: "It's already waiting for your answer.",
      fr: "Cette demande attend déjà votre réponse.",
    },
  ],
  // Escouade (#1845)
  [
    WAITING_FOR_DECISION,
    {
      en: "It's waiting for your answer.",
      fr: "Cette action attend votre réponse.",
    },
  ],
  [
    CARD_UNAVAILABLE,
    {
      en: "Not done. This conversation lost access to its card.",
      fr: "Pas fait. Cette conversation n'a plus accès à sa carte.",
    },
  ],
  [
    APPROVED_IN_PROGRESS,
    {
      // Vrai pendant l'action et après : le fil garde cette réponse jusqu'au vrai résultat.
      en: "You allowed it. Its result will show in this conversation.",
      fr: "Vous l'avez autorisée. Son résultat s'affichera dans la conversation.",
    },
  ],
  [
    ALREADY_WAITING_BEFORE_24,
    {
      en: "It's already waiting for your answer.",
      fr: "Cette demande attend déjà votre réponse.",
    },
  ],
  [
    WITHDRAWN_APPROVALS_OFF,
    {
      en: "Withdrawn. You turned off asking before changes.",
      fr: "Retiré. Vous avez désactivé la validation avant les modifications.",
    },
  ],
  [
    WITHDRAWN_RULE_ALLOWS,
    {
      en: "Withdrawn. A rule you saved now allows it.",
      fr: "Retiré. Une règle que vous avez enregistrée l'autorise désormais.",
    },
  ],
  [
    HANDLED_BY_PERSON,
    { en: "You did it yourself.", fr: "Vous l'avez fait vous-même." },
  ],
  [
    NOT_RUN_WHILE_WAITING,
    {
      en: "Not done. The Bot stopped to wait for you on another step.",
      fr: "Non fait. Le collègue IA s'est arrêté pour attendre votre réponse sur une autre étape.",
    },
  ],
  [
    NOT_RUN_AFTER_STOP,
    {
      en: "Not done. The turn was stopped before this step.",
      fr: "Non fait. Le tour a été arrêté avant cette étape.",
    },
  ],
  [
    NOT_RUN_AFTER_TURN_STOPPED,
    {
      en: "Not done. The turn was stopped before this step.",
      fr: "Non fait. Le tour a été arrêté avant cette étape.",
    },
  ],
  [
    NOT_RUN_AFTER_FAILURE,
    {
      en: "Not done. A step before it didn't work.",
      fr: "Non fait. Une étape précédente n'a pas fonctionné.",
    },
  ],
  [
    OUTCOME_UNKNOWN,
    {
      en: "It started, but there's no telling whether it finished. It wasn't run again.",
      fr: "L'action a commencé, mais on ne sait pas si elle a abouti. Elle n'a pas été relancée.",
    },
  ],
  [
    MAYBE_RUN,
    {
      en: "Maybe done. No result came back, but it may have happened: check before doing it again.",
      fr: "Peut-être exécuté. Aucun résultat n'est revenu, mais l'action a pu avoir lieu : vérifiez avant de la refaire.",
    },
  ],
  [
    COMPUTER_MAYBE_RUN,
    {
      en: "Maybe done. The turn was stopped while this action was on its way to the computer: check before doing it again.",
      fr: "Peut-être exécuté. Le tour a été arrêté pendant que l'action partait vers l'ordinateur : vérifiez avant de la refaire.",
    },
  ],
  [
    COMPUTER_MAYBE_IN_FLIGHT,
    {
      en: "Maybe done, or still in progress. No result came back for this computer action: the Bot is told not to run it again.",
      fr: "Peut-être exécuté, ou encore en cours. Aucun résultat n'est revenu pour cette action d'ordinateur : le collègue IA a pour consigne de ne pas la refaire.",
    },
  ],
  [
    MAYBE_STILL_RUNNING,
    {
      en: "Maybe done, or still in progress. No result came back, and a handoff or a subagent can go on after the turn stopped: the Bot is told not to run it again.",
      fr: "Peut-être exécuté, ou encore en cours. Aucun résultat n'est revenu, et un relais ou un sous-agent peut continuer après l'arrêt du tour : le collègue IA a pour consigne de ne pas le refaire.",
    },
  ],
  // Escouade (#511, point 6) : rien n'est parti de cette étape, et la personne lit pourquoi.
  [
    PRIVATE_SHARE_ALREADY_SENT,
    {
      en: "Not sent again: this was already shared once, with your permission. Nothing went out this time.",
      fr: "Non renvoyé : ce contenu a déjà été partagé une fois, avec votre accord. Rien n'est parti cette fois-ci.",
    },
  ],
  [
    PRIVATE_SHARE_MAYBE_SENT,
    {
      en: "Not sent again: this may already have been shared on your permission, and whether that send arrived is not known. Nothing went out this time: check with the people it was for.",
      fr: "Non renvoyé : ce contenu a peut-être déjà été partagé sur votre accord, sans que l'on sache si cet envoi est arrivé. Rien n'est parti cette fois-ci : vérifiez auprès de ses destinataires.",
    },
  ],
  // Escouade (#482) : un envoi refusé avant sa carte, qui en aurait masqué un secret.
  [
    SECRET_HIDDEN_ON_CARD,
    {
      en: "Refused without an approval card: it would have hidden something that looks like a password or a key. Nothing was sent.",
      fr: "Refusé sans carte de validation : elle aurait masqué ce qui ressemble à un mot de passe ou à une clé. Rien n'a été envoyé.",
    },
  ],
  // Escouade (#485) : un envoi refusé avant sa carte, qui n'en aurait pas tout montré.
  [
    CUT_ON_CARD,
    {
      en: `Refused without an approval card: it had too many items, or too much formatting, for the card to show all of it. The card shows at most ${APPROVAL_CARD_ENTRIES} items per list, ${APPROVAL_CARD_ENTRIES} recipients for example. Nothing was sent. Send it yourself, or ask the Bot to send it in several parts.`,
      fr: `Refusé sans carte de validation : l'envoi avait trop d'éléments, ou une mise en forme trop riche, pour qu'elle le montre en entier. Elle montre au plus ${APPROVAL_CARD_ENTRIES} éléments par liste, ${APPROVAL_CARD_ENTRIES} destinataires par exemple. Rien n'a été envoyé. Envoyez-le vous-même, ou demandez au collègue IA de l'envoyer en plusieurs fois.`,
    },
  ],
  // Escouade (#835) : une touche jugée au focus que l'ordinateur n'a pas pressée, après sa carte ou non.
  [
    COMPUTER_FOCUS_MOVED,
    {
      en: "Not done: the element the key was meant for no longer had the focus. Nothing was pressed.",
      fr: "Non fait : l'élément où la touche devait être pressée n'avait plus le focus. Rien n'a été pressé.",
    },
  ],
  [NOT_DONE, { en: NOT_DONE, fr: "Non fait." }],
  // Escouade (#1414) : une création Docs arrêtée avant sa carte, dite à la personne.
  [
    PARENT_INVALIDE,
    {
      en: "The parent document was not recognised: nothing was asked or created. Find it in Docs, or ask the Bot to look for it.",
      fr: "Le document parent n'est pas reconnu : rien n'a été demandé ni créé. Retrouvez-le dans Docs, ou demandez au collègue IA de le chercher.",
    },
  ],
  [
    SOUS_PARENT_INTERDIT,
    {
      en: "You can open the parent document but cannot create documents under it: nothing was asked or created. Choose another place, or ask for access in Docs.",
      fr: "Vous pouvez ouvrir le document parent, mais pas créer de document sous lui : rien n'a été demandé ni créé. Choisissez un autre emplacement, ou demandez l'accès dans Docs.",
    },
  ],
  // Escouade (#1439) : deux échecs de la création Docs que le connecteur écrit lui-même.
  [
    CREATION_SANS_CONTENU,
    {
      en: "This Docs instance does not accept content when a document is created. No document was created. Tell whoever runs Docs, or tell the Bot how to proceed.",
      fr: "Cette instance de Docs n'accepte pas de contenu à la création d'un document. Aucun document créé. Prévenez la personne qui administre Docs, ou dites au collègue IA comment procéder.",
    },
  ],
  [
    CREATION_SANS_IDENTIFIANT,
    {
      en: "Docs did not return the new document's id: it may have been created. Check in Docs before asking again.",
      fr: "Docs n'a pas rendu l'identifiant du nouveau document : il a peut-être été créé. Vérifiez dans Docs avant de redemander la création.",
    },
  ],
  // Escouade (#1606) : un dépôt dans Fichiers arrêté avant sa carte, dit à la personne.
  [
    REFUS_DEPOT_AVANT_CARTE.ferme,
    {
      en: "Uploading files to Drive is not open on this deployment. No file was uploaded. Ask an administrator to open it.",
      fr: "Le dépôt dans Fichiers n'est pas ouvert sur ce déploiement. Aucun fichier déposé. Demandez à un administrateur de l'ouvrir.",
    },
  ],
  [
    REFUS_DEPOT_AVANT_CARTE.nom,
    {
      en: "Drive only takes a text file here: a name ending in .md, .txt or .csv, of at most 255 characters. No file was uploaded. Ask the Bot for a .md, .txt or .csv file.",
      fr: "Fichiers ne reçoit ici qu'un fichier texte : un nom en .md, .txt ou .csv, de 255 caractères au plus. Aucun fichier déposé. Demandez au collègue IA un fichier .md, .txt ou .csv.",
    },
  ],
  [
    REFUS_DEPOT_AVANT_CARTE.vide,
    {
      en: "The content was empty, and Drive does not keep an empty file. No file was uploaded. Tell the Bot what the file should contain.",
      fr: "Le contenu était vide, et Fichiers ne garde pas de fichier vide. Aucun fichier déposé. Dites au collègue IA ce que le fichier doit contenir.",
    },
  ],
  // Escouade (#1416) : à la reprise, le partage du parent n'est plus celui que la carte a montré.
  [
    notDoneOnRecheck(PARTAGE_PARENT_CHANGE),
    {
      en: "Not done: who can read the parent document has changed since the card. No document was created. Check the parent document's sharing in Docs, then ask again if the document is still needed.",
      fr: "Non fait : qui peut lire le document parent a changé depuis la carte. Aucun document créé. Relisez le partage du document parent dans Docs, puis redemandez la création si elle est toujours voulue.",
    },
  ],
]);

/**
 * Escouade (#1414) : le parent d'une création Docs n'a pas pu être lu. La phrase du serveur porte
 * le message de Docs, que la personne ne lit pas : elle n'est donc pas une phrase fixe de la table
 * (`isFixedOutcome`), et seuls son début et sa fin sont reconnus.
 */
const PARENT_ILLISIBLE_POUR_PERSONNE: Readonly<
  Record<OutcomeLanguage, string>
> = {
  en: "The parent document could not be opened with your account: nothing was asked or created. Check it in Docs, or choose another place.",
  fr: "Le document parent n'a pas pu être ouvert avec votre compte : rien n'a été demandé ni créé. Vérifiez-le dans Docs, ou choisissez un autre emplacement.",
};

/**
 * Escouade (#1993) : le dossier d'un dépôt, ou ce qu'il contient, n'a pas pu être lu avant la carte ou
 * juste avant l'exécution. La phrase du serveur finit par le message de Fichiers, que la personne ne lit
 * pas : seul son début est reconnu. Une connexion refusée se répare, une panne s'attend ; pour tout le
 * reste (un droit, un réglage de l'instance), attendre ne sert à rien, et la phrase ne le conseille pas.
 */
const DOSSIER_ILLISIBLE_POUR_PERSONNE = {
  panne: {
    en: "Files did not let the folder be checked with your account. No file was uploaded. Wait a few minutes, then ask again.",
    fr: "Fichiers n'a pas permis de vérifier le dossier avec votre compte. Aucun fichier déposé. Attendez quelques minutes, puis redemandez.",
  },
  refus: {
    en: "Files did not let the folder be checked with your account. No file was uploaded. Check in Files that you can open this folder; if you can, tell your administrator.",
    fr: "Fichiers n'a pas permis de vérifier le dossier avec votre compte. Aucun fichier déposé. Vérifiez dans Fichiers que vous pouvez ouvrir ce dossier ; si c'est le cas, prévenez l'administrateur.",
  },
  connexion: {
    en: "Files did not accept your sign-in, so the folder could not be checked. No file was uploaded. Open Files once if you never have; otherwise reconnect it in Connections.",
    fr: "Fichiers n'a pas accepté votre connexion : le dossier n'a pas pu être vérifié. Aucun fichier déposé. Si vous n'avez jamais ouvert Fichiers, ouvrez-le une fois ; sinon, reconnectez-le dans Connexions.",
  },
} as const satisfies Record<string, Readonly<Record<OutcomeLanguage, string>>>;

function dossierIllisible(
  text: string,
): keyof typeof DOSSIER_ILLISIBLE_POUR_PERSONNE | undefined {
  const motif = text.startsWith("Not done: ")
    ? text.slice("Not done: ".length)
    : text;
  const debut = [DOSSIER_ILLISIBLE, CONTENU_DU_DOSSIER_ILLISIBLE].find(
    (phrase) => motif.startsWith(phrase),
  );
  if (debut === undefined) return undefined;
  const suite = motif.slice(debut.length).trimStart();
  if (suite.startsWith(CONNEXION_FICHIERS_REFUSEE)) return "connexion";
  return suite.startsWith(PANNE_PASSAGERE_DE_FICHIERS) ? "panne" : "refus";
}

/**
 * Escouade (#1439) : les refus d'avant la carte d'une création Docs sous un parent, ou d'un dépôt
 * dans un dossier de Fichiers, que la carte ne montrerait pas en entier. La phrase du serveur porte
 * une limite du produit (un nombre) : seuls son début et sa fin sont reconnus, avec un nombre seul
 * entre les deux (`encadreeNombre`).
 */
const NON_MONTRE_POUR_PERSONNE: ReadonlyArray<
  readonly [
    { readonly debut: string; readonly fin: string },
    Readonly<Record<OutcomeLanguage, string>>,
  ]
> = [
  [
    CONTENU_NON_MONTRE,
    {
      en: "Under a parent document, the card must show all of the content, uncut and unmasked: everyone who can open the parent reads it at once. This content did not allow it (too long, with hidden characters, or with a value that looks like a password, a key or a token). Nothing was asked or created. Tell the Bot whether to choose another place, shorten or split the text.",
      fr: "Sous un document parent, la carte doit montrer tout le contenu, sans coupure ni masque : toutes les personnes qui ouvrent le parent le liront aussitôt. Ce contenu ne le permettait pas (trop long, avec des caractères cachés, ou avec une valeur qui ressemble à un mot de passe, une clé ou un jeton). Rien n'a été demandé ni créé. Dites au collègue IA s'il faut choisir un autre emplacement, raccourcir ou découper le texte.",
    },
  ],
  [
    DOSSIER_NON_MONTRE,
    {
      en: "In a folder, the file is readable by other people at once: the card must show all of it, and this upload did not allow it (text too long, too many items, or a value that looks like a secret). No file was uploaded. Tell the Bot how to proceed before changing the folder or the content.",
      fr: "Dans un dossier, le fichier est aussitôt lisible par d'autres personnes : la carte doit le montrer en entier, et ce dépôt ne le permettait pas (texte trop long, trop d'éléments, ou une valeur qui ressemble à un secret). Aucun fichier déposé. Dites au collègue IA comment procéder avant de changer de dossier ou de contenu.",
    },
  ],
  // Escouade (#1606) : un contenu plus gros que ce qu'un dépôt accepte ; entre les deux, sa taille.
  [
    REFUS_DEPOT_AVANT_CARTE.tropLong,
    {
      en: `The content is larger than one uploaded file can be (at most ${MAX_DEPOT_OCTETS / 1_000_000} MB). No file was uploaded. Ask the Bot to shorten it or split it into several files.`,
      fr: `Le contenu dépasse la taille d'un fichier déposé (${MAX_DEPOT_OCTETS / 1_000_000} Mo au plus). Aucun fichier déposé. Demandez au collègue IA de le raccourcir ou de le découper en plusieurs fichiers.`,
    },
  ],
];

/**
 * Escouade : les raisons connues d'un « Not done: <why> » ou « Not run: <why> », en français. Celles
 * du contrôle juste avant l'exécution (`server/src/approvals/service.ts`, `permanentReason` compris)
 * et celle d'une étape restée sans réponse (`NO_ANSWER_CAME`, `shared/bot-prompt.ts`).
 *
 * Une raison inconnue est gardée telle quelle, après « Non fait : » : elle vient souvent de l'outil
 * lui-même, et la taire laisserait la personne sans aucune explication là où l'anglais en donne une.
 */
const WHY_FR = new Map<string, string>([
  [
    "The rule that allowed this was removed before it ran.",
    "la règle qui l'autorisait a été retirée avant l'exécution.",
  ],
  [
    "The approved action or resolved target has changed.",
    "l'action validée ou sa cible a changé entre-temps.",
  ],
  [
    "no result came back, because the person did not answer this and the run it belonged to has ended.",
    "aucun résultat n'est revenu : la personne n'a pas répondu et l'exécution est terminée.",
  ],
  [
    "it is waiting for another decision first.",
    "elle attend d'abord une autre décision.",
  ],
  [
    "the saved request no longer has a valid shape.",
    "la demande enregistrée n'a plus une forme valide.",
  ],
  [
    "the app it needs is no longer available.",
    "l'application dont elle a besoin n'est plus disponible.",
  ],
  // Escouade (#454) : un appel resté sans réponse (`UNANSWERED`).
  [
    "no result came back for this call before the conversation moved on.",
    "aucun résultat n'est revenu pour cet appel avant que la conversation ne continue.",
  ],
  // Escouade (#454, #516) : les raisons d'un « Maybe run: <why> » (`MAYBE_RUN`, `COMPUTER_MAYBE_RUN`,
  // `COMPUTER_MAYBE_IN_FLIGHT`, `MAYBE_STILL_RUNNING`).
  [
    "no result came back for this call, but it may have been carried out, for instance if the turn was stopped after the call was sent.",
    "aucun résultat n'est revenu pour cet appel, mais l'action a pu avoir lieu, par exemple si le tour a été arrêté après son envoi.",
  ],
  [
    "the turn was stopped while this action was on its way to the computer, so it may have been done.",
    "le tour a été arrêté pendant que l'action partait vers l'ordinateur : elle a pu avoir lieu.",
  ],
  [
    "this computer action got no result back, so it may have been done or may still be in progress.",
    "cette action d'ordinateur n'a rendu aucun résultat : elle a peut-être eu lieu, ou elle est peut-être encore en cours.",
  ],
  [
    "no result came back for this call, and its work may have been done or may still be in progress: a handoff or a subagent can go on after the turn that asked for it stopped.",
    "aucun résultat n'est revenu pour cet appel, et son travail a peut-être eu lieu, ou est peut-être encore en cours : un relais ou un sous-agent peut continuer après l'arrêt du tour qui l'a demandé.",
  ],
]);

/**
 * Escouade (#454) : la première phrase d'un « Maybe run: <why> », pour la personne, reconnue à sa
 * marque (`MAYBE_RUN_HEAD`) : une phrase réécrite depuis, ou gardée en base d'une version
 * antérieure, se lit encore « Peut-être exécuté », jamais telle qu'écrite pour le collègue IA. Ce
 * qui suit la première phrase (vérifier avant de refaire) est la suite du collègue IA, retirée.
 */
function maybeRunForPerson(text: string, language: OutcomeLanguage): string {
  const end = firstSentenceEnd(text);
  const first = end === -1 ? text : text.slice(0, end + 1);
  const why = first.slice(MAYBE_RUN_HEAD.length).trim();
  if (language === "fr")
    return why === ""
      ? "Peut-être exécuté."
      : `Peut-être exécuté : ${WHY_FR.get(why) ?? why}`;
  return why === "" ? "Maybe done." : `Maybe done: ${why}`;
}

/** Escouade : la première phrase d'un « Not done: » ou « Not run: », en français. */
function notDoneForPerson(first: string): string {
  const run = first.startsWith("Not run:");
  const label = run ? "Non exécuté" : "Non fait";
  const why = first.slice(run ? "Not run:".length : "Not done:".length).trim();
  const carried = why.match(
    /^this action could not be carried out \(([\s\S]*)\)\.$/,
  )?.[1];
  if (carried !== undefined)
    return `${label} : cette action n'a pas pu être menée à bien (${carried}).`;
  if (why === "") return `${label}.`;
  return `${label} : ${WHY_FR.get(why) ?? why}`;
}

/**
 * The sentence a person reads for a step the Bot did not carry out. A known sentence is replaced
 * whole. Any other "Not done: <why>." or "Not run: <why>." keeps its first sentence and loses what follows it, which is
 * the Bot's next step ("Ask the person again if it is still needed."). Anything else is a boundary
 * or the computer speaking, already written for a person, and is returned as it is.
 *
 * Escouade : en français (`language: "fr"`), un refus par la politique du déploiement est redit en
 * français (`shared/policy-refusal.ts`), et un « Not done: » ou « Not run: » aussi, raison comprise
 * quand elle est connue.
 */
export function outcomeForPerson(
  text: string,
  language: OutcomeLanguage = "en",
): string {
  const known = FOR_PERSON.get(text.trim());
  if (known) return known[language];
  if (encadree(text.trim(), PARENT_ILLISIBLE))
    return PARENT_ILLISIBLE_POUR_PERSONNE[language];
  const dossier = dossierIllisible(text.trim());
  if (dossier) return DOSSIER_ILLISIBLE_POUR_PERSONNE[dossier][language];
  for (const [forme, dit] of NON_MONTRE_POUR_PERSONNE)
    if (encadreeNombre(text.trim(), forme)) return dit[language];
  // Escouade (#454) : un « peut-être exécuté » que la table ne connaît pas mot pour mot.
  if (isMaybeRun(text)) return maybeRunForPerson(text.trim(), language);
  // Escouade (#835) : en anglais aussi, pour la précision d'un refus jugé au focus.
  const policy = policyRefusalForPerson(text, language);
  if (policy) return policy;
  if (!text.startsWith("Not done:") && !text.startsWith("Not run:"))
    return text;
  const end = firstSentenceEnd(text);
  const first = end === -1 ? text : text.slice(0, end + 1);
  return language === "fr" ? notDoneForPerson(first) : first;
}

/**
 * Escouade (#818) : vrai pour une phrase que le produit écrit lui-même, mot pour mot, et que la
 * personne lit dans sa langue ({@link outcomeForPerson}), ou pour son début : la ligne d'un dossier
 * de l'ordinateur de l'agent coupe sa raison à 240 caractères (`host-access/tools.ts`). Une telle
 * phrase ne cite rien de l'action. Le registre la garde donc sans masque, même quand elle nomme en
 * exemple la forme d'un secret ({@link SECRET_HIDDEN_ON_CARD} : `password=…`, `token: …`) : masquée,
 * elle ne serait plus la phrase que l'écran traduit.
 */
export function isFixedOutcome(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  for (const phrase of FOR_PERSON.keys())
    if (phrase.startsWith(trimmed)) return true;
  return false;
}

/**
 * Whether a step's answer says the person did it themselves. That step was done, by them, and is
 * drawn as done, not as refused: nothing was turned away.
 */
export function doneByPerson(text: string): boolean {
  return text.trim() === HANDLED_BY_PERSON;
}

/**
 * Whether a step's answer says the person declined it. Refused like a boundary's no, but the
 * person's own decision, so it is said as theirs.
 */
export function declinedByPerson(text: string): boolean {
  return text.trim() === DECLINED_BY_PERSON;
}

/**
 * Escouade (#722) : les refus de la porte des validations, pour une action de l'ordinateur des
 * collègues IA, qu'une personne lit dans ses mots (`FOR_PERSON`). La personne a déjà refusé une
 * action équivalente, la même attend déjà sa réponse, ou la carte en masquerait un secret ou n'en
 * montrerait pas tout. Rien n'a été fait. Seulement des phrases fixes : une raison qui citerait
 * l'action ne s'y trouve jamais.
 */
const GATE_REFUSALS: ReadonlySet<string> = new Set([
  DECLINED_BY_PERSON,
  ALREADY_WAITING,
  SECRET_HIDDEN_ON_CARD,
  CUT_ON_CARD,
]);

/**
 * Escouade (#722) : vrai pour la réponse d'un refus de la porte des validations
 * ({@link GATE_REFUSALS}), reconnue à sa phrase entière. La route des validations de l'ordinateur
 * (`/api/approvals/computer/:botId`) la rend en 400, la route directe de l'ordinateur en 403 :
 * l'application la dessine comme un refus quel que soit le code (`failedComputerCall`).
 */
export function refusedByGate(text: string): boolean {
  return GATE_REFUSALS.has(text.trim());
}

/** Where the first sentence ends: a full stop followed by a space, outside any parentheses. */
function firstSentenceEnd(text: string): number {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth = Math.max(0, depth - 1);
    else if (character === "." && depth === 0 && text[index + 1] === " ")
      return index;
  }
  return -1;
}
