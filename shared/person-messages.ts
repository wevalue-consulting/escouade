// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { elide } from "./elision";

/**
 * Escouade (#187, spec 11 §2) : le catalogue des codes d'erreur que lit une personne.
 *
 * Le serveur ne connaît pas la langue de la personne. Une réponse d'erreur d'une route porte donc,
 * à côté de `error` (la phrase d'aujourd'hui, en repli pour l'extension, les scripts, les journaux
 * et les assertions des tests), un `code` stable, en anglais, `domaine.raison`, et ses `params`, les
 * valeurs de la phrase. Ce catalogue donne pour chaque code le texte français et le texte anglais.
 * Le serveur y prend la phrase de `error` ({@link personError}) ; l'application le lit par
 * `app/src/lib/i18n/person-messages.ts`, jamais directement.
 *
 * Un code ne change pas de sens : un sens nouveau prend un code nouveau. Une erreur de saisie que
 * l'interface empêche prend `request.invalid` ({@link invalidRequest}) ; seul ce qu'une personne
 * peut provoquer a un code propre.
 *
 * Périmètre : la dictée (`server/src/dictation/`) et les pièces jointes
 * (`server/src/channels/attachments.ts`, #187) ; les conversations (`server/src/channels/`), le
 * routage (`server/src/routing/`) et le refus d'un envoi trop gros à la porte (`server/src/app.ts`),
 * première part de #196 ; la connexion (`server/src/auth/`), les comptes reliés
 * (`server/src/identity/`) et les validations avec leurs assistants (`server/src/approvals/`),
 * troisième part. Le reste du serveur suit (#196).
 * `server/tests/person-message-codes.test.ts` vérifie que chaque réponse d'erreur de ces fichiers
 * passe par ici ; `app/tests/person-messages.test.ts`, que chaque code a ses deux textes, et que le
 * français n'a aucun mot que le glossaire écarte.
 */

type ParamKind = "string" | "number";

type Entry<P> = {
  /** Le nom et la sorte de chaque valeur de la phrase, pour que l'application vérifie ce qu'elle reçoit. */
  params: {
    readonly [K in keyof P]: P[K] extends number ? "number" : "string";
  };
  fr: (params: P) => string;
  en: (params: P) => string;
};

/** Une limite en octets, en mégaoctets entiers : « 8 Mo », « 8MB » (la phrase anglaise d'avant). */
function megabytes(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

function mo(bytes: number): string {
  return `${megabytes(bytes)} Mo`;
}

/** Un nombre écrit en français, les milliers séparés par une espace fine insécable : « 2 000 ». */
function milliers(value: number): string {
  return value.toLocaleString("fr-FR");
}

/** Le texte d'un refus de PDF : le même début, une raison et quoi faire. */
const pdf = <P extends { name: string }>(
  fr: (file: string, params: P) => string,
  en: (file: string, params: P) => string,
  params: Entry<P>["params"],
): Entry<P> => ({
  params,
  fr: (p) => fr(`« ${p.name} »`, p),
  en: (p) => en(`"${p.name}"`, p),
});

const NAME = { name: "string" } as const;

const CATALOGUE = {
  "request.invalid": {
    params: {},
    fr: () =>
      "La demande n'a pas pu être traitée. Rechargez la page, puis réessayez.",
    en: () =>
      "The request couldn't be processed. Reload the page, then try again.",
  } satisfies Entry<Record<never, never>>,

  "conversation.not_member": {
    params: {},
    fr: () => "Vous ne participez pas à cette conversation.",
    en: () => "You're not in this conversation.",
  } satisfies Entry<Record<never, never>>,

  /**
   * Une panne que la personne ne peut pas corriger (une exception inattendue relayée) : le code
   * générique, et `error` garde la phrase d'origine ({@link failedRequest}).
   */
  "request.failed": {
    params: {},
    fr: () => "La demande a échoué. Réessayez dans un instant.",
    en: () => "That request failed. Try again in a moment.",
  } satisfies Entry<Record<never, never>>,

  // Les conversations (`server/src/channels/`).
  "conversation.not_found": {
    params: {},
    fr: () => "Cette conversation est introuvable.",
    en: () => "Couldn't find that conversation.",
  } satisfies Entry<Record<never, never>>,
  "conversation.rename_not_owner": {
    params: {},
    fr: () =>
      "Seule la personne qui a ouvert cette conversation peut la renommer.",
    en: () => "Only the person who started this conversation can rename it.",
  } satisfies Entry<Record<never, never>>,
  "conversation.built_in": {
    params: {},
    fr: () =>
      "Cette conversation est intégrée : elle ne peut pas être supprimée.",
    en: () => "This conversation is built in and can't be deleted.",
  } satisfies Entry<Record<never, never>>,
  "conversation.title_too_long": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `Le nom d'une conversation compte au plus ${p.limit} caractères. Raccourcissez-le.`,
    en: (p: { limit: number }) =>
      `Keep the name to ${p.limit} characters or fewer.`,
  } satisfies Entry<{ limit: number }>,
  "conversation.status_check_failed": {
    params: {},
    fr: () =>
      "Impossible de vérifier si cette conversation existe encore. Réessayez.",
    en: () => "Could not check thread status.",
  } satisfies Entry<Record<never, never>>,
  "conversation.model_choice_off": {
    params: {},
    fr: () =>
      "Le choix du modèle est désactivé. Demandez à un administrateur de l'activer.",
    en: () => "Choosing a model is turned off. Ask an admin to turn it on.",
  } satisfies Entry<Record<never, never>>,
  "conversation.model_unavailable": {
    params: {},
    fr: () => "Ce modèle n'est pas disponible. Choisissez-en un autre.",
    en: () => "That model isn't available. Pick another one.",
  } satisfies Entry<Record<never, never>>,
  "conversation.effort_unavailable": {
    params: {},
    fr: () =>
      "Ce modèle ne propose pas ce niveau de réflexion. Choisissez-en un autre.",
    en: () => "That model can't think at that level. Pick another one.",
  } satisfies Entry<Record<never, never>>,
  "conversation.model_turn_timeout": {
    params: {},
    fr: () =>
      "Le temps prévu pour la réponse est écoulé. Vérifiez les actions déjà effectuées, puis demandez uniquement la suite.",
    en: () =>
      "Time ran out for this response. Check which actions already took place, then ask only for what remains.",
  } satisfies Entry<Record<never, never>>,
  "conversation.model_stalled": {
    params: {},
    fr: () =>
      "Le modèle ne répond plus. Le tour s'est arrêté. Vérifiez les actions déjà effectuées avant de reprendre.",
    en: () =>
      "The model stopped responding. This turn has ended. Check which actions already took place before continuing.",
  } satisfies Entry<Record<never, never>>,
  /**
   * Escouade (#1575) : le fournisseur a arrêté la réponse à sa longueur maximale (`finishReason`
   * « length »). Le texte déjà écrit reste affiché ; le tour finit sur ce RUN_ERROR
   * (`toolkit/src/copilotkit/reponse-coupee.ts`).
   */
  "conversation.model_output_cut": {
    params: {},
    fr: () =>
      "La réponse s'arrête ici : elle a atteint la longueur maximale que le modèle peut écrire en une fois. Ce qui précède est incomplet. Demandez la suite, ou une réponse plus courte.",
    en: () =>
      "The response stops here: it reached the most the model can write at once. What came before is incomplete. Ask for the rest, or for a shorter response.",
  } satisfies Entry<Record<never, never>>,
  "conversation.model_save_failed": {
    params: {},
    fr: () => "Impossible d'enregistrer le modèle. Réessayez.",
    en: () => "Couldn't save the model. Try again.",
  } satisfies Entry<Record<never, never>>,
  /**
   * Escouade (#599) : une relance refusée par le serveur, parce qu'elle effacerait des étapes déjà
   * faites et que le collègue IA les referait (`PostgresAgentRunner.run`). Arrive dans un RUN_ERROR,
   * pas dans une réponse de route.
   */
  "conversation.retry_would_redo": {
    params: {},
    fr: () =>
      "Le collègue IA a déjà agi pendant ce tour, et le relancer referait ce qu'il a fait. Écrivez-lui pour continuer.",
    en: () =>
      "The Bot already acted during this turn, and running it again would repeat what it did. Write to it to carry on.",
  } satisfies Entry<Record<never, never>>,
  /**
   * Escouade (#427, spec 14 §1) : la file des messages écrits pendant un tour
   * (`server/src/channels/file-d-attente.ts`).
   */
  "queue.full": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `${p.limit} messages attendent déjà. Attendez que le collègue IA les lise, ou retirez-en un.`,
    en: (p: { limit: number }) =>
      `${p.limit} messages are already waiting. Wait for the Bot to read them, or remove one.`,
  } satisfies Entry<{ limit: number }>,
  "queue.too_long": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `Un message compte au plus ${milliers(p.limit)} caractères. Raccourcissez-le.`,
    en: (p: { limit: number }) =>
      `A message can be at most ${p.limit} characters. Shorten it.`,
  } satisfies Entry<{ limit: number }>,
  "queue.attachment_limit": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `Les messages en attente portent au plus ${p.limit} fichiers ensemble. Retirez-en un, ou attendez que le collègue IA ait fini.`,
    en: (p: { limit: number }) =>
      `Waiting messages can carry ${p.limit} files between them. Remove one, or wait for the Bot to finish.`,
  } satisfies Entry<{ limit: number }>,
  "queue.not_found": {
    params: {},
    fr: () => "Ce message en attente est introuvable.",
    en: () => "Couldn't find that waiting message.",
  } satisfies Entry<Record<never, never>>,
  "queue.already_sent": {
    params: {},
    fr: () =>
      "Ce message est déjà parti au collègue IA. Il ne peut plus être retiré.",
    en: () => "This message has already gone to the Bot and can't be removed.",
  } satisfies Entry<Record<never, never>>,
  "queue.failed": {
    params: {},
    fr: () => "Impossible de mettre ce message en attente. Réessayez.",
    en: () => "Couldn't queue that message. Try again.",
  } satisfies Entry<Record<never, never>>,
  "agent.not_found": {
    params: {},
    fr: () => "Ce collègue IA est introuvable.",
    en: () => "Couldn't find that Bot.",
  } satisfies Entry<Record<never, never>>,

  // Les conversations de groupe (`server/src/channels/group.ts`).
  "group.not_found": {
    params: {},
    fr: () => "Cette conversation de groupe est introuvable.",
    en: () => "That group conversation was not found.",
  } satisfies Entry<Record<never, never>>,
  "group.person_unknown": {
    params: {},
    fr: () =>
      "Personne ne s'est encore connecté avec ce courriel. Vérifiez l'adresse, ou attendez que la personne se connecte une première fois.",
    en: () => "Nobody with that email has signed in to this deployment yet.",
  } satisfies Entry<Record<never, never>>,
  "group.choose_service": {
    params: {},
    fr: () => "Choisissez un de vos services pour créer le groupe.",
    en: () => "Choose one of your services to create the group.",
  } satisfies Entry<Record<never, never>>,
  "group.read_only": {
    params: {},
    fr: () => "Ce groupe est en lecture seule.",
    en: () => "This group is read-only.",
  } satisfies Entry<Record<never, never>>,
  // Escouade (#1861) : le choix de la conversation d'une tâche programmée ou d'un objectif.
  "group.direct_only": {
    params: {},
    fr: () =>
      "Une tâche programmée ou un objectif ne publie pas dans un groupe. Choisissez une conversation à vous seul avec ce collègue IA, ou une nouvelle.",
    en: () =>
      "A routine or a goal doesn't post into a group. Choose a conversation with only you and this Bot, or a new one.",
  } satisfies Entry<Record<never, never>>,
  "routine.run_waiting": {
    params: {},
    fr: () =>
      "Une exécution de cette tâche attend encore votre réponse. Répondez-lui d'abord. Si sa demande n'existe plus, publiez ici quand même : l'exécution suivante peut vous redemander la même action.",
    en: () =>
      "A run of this routine is still waiting for your answer. Answer it first. If its request no longer exists, post here anyway: the next run may ask you for the same action again.",
  } satisfies Entry<Record<never, never>>,
  "goal.run_open": {
    params: {},
    fr: () =>
      "Une exécution de cet objectif n'est pas finie. Si elle attend votre réponse, répondez-lui. Si vous venez de le faire, ou si elle tourne encore, attendez qu'elle finisse. Si sa demande a disparu sans réponse de votre part, terminez cet objectif et créez-en un autre.",
    en: () =>
      "A run of this goal hasn't finished. If it is waiting for your answer, answer it. If you just did, or it is still running, wait for it to finish. If its request is gone and you never answered it, complete this goal and create another.",
  } satisfies Entry<Record<never, never>>,
  "group.outside_service": {
    params: { email: "string", service: "string" },
    fr: ({ email, service }) =>
      `${email} ne fait pas partie du service ${service} : elle ne peut pas rejoindre ce groupe.`,
    en: ({ email, service }) =>
      `${email} does not belong to the ${service} service and cannot join this group.`,
  } satisfies Entry<{ email: string; service: string }>,
  "group.unavailable": {
    params: {},
    fr: () => "Les conversations de groupe ne sont pas disponibles ici.",
    en: () => "Groups cannot be created here.",
  } satisfies Entry<Record<never, never>>,
  "group.remove_not_owner": {
    params: {},
    fr: () =>
      "Seule la personne qui a ouvert ce groupe peut en retirer d'autres personnes.",
    en: () =>
      "Only the person who started this group can take others out of it.",
  } satisfies Entry<Record<never, never>>,
  "group.owner_cannot_leave": {
    params: {},
    fr: () =>
      "La personne qui a ouvert ce groupe ne peut pas le quitter tant que d'autres y participent.",
    en: () =>
      "The person who started this group cannot leave while others are in it.",
  } satisfies Entry<Record<never, never>>,
  "group.no_agent_available": {
    params: {},
    fr: () =>
      "Aucun des collègues IA de cette conversation ne vous est plus accessible.",
    en: () => "None of this conversation's Bots are available to you any more.",
  } satisfies Entry<Record<never, never>>,
  "group.agent_not_member": {
    params: {},
    fr: () => "Ce collègue IA ne participe pas à cette conversation.",
    en: () => "That Bot is not in this conversation.",
  } satisfies Entry<Record<never, never>>,

  // Le routage d'un message vers un collègue IA (`server/src/routing/`).
  "routing.agent_unavailable": {
    params: {},
    fr: () => "Vous ne pouvez pas utiliser ce collègue IA.",
    en: () => "That Bot isn't one you can use.",
  } satisfies Entry<Record<never, never>>,
  "routing.no_agent_for_skills": {
    params: {},
    fr: () =>
      "Aucun collègue IA ne propose toutes les compétences choisies. Choisissez d'autres compétences, ou un collègue IA avec @.",
    en: () =>
      "No Bot offers all the selected skills. Choose different skills or a Bot with @.",
  } satisfies Entry<Record<never, never>>,
  "routing.no_agent": {
    params: {},
    fr: () => "Aucun collègue IA n'est disponible.",
    en: () => "No Bot is available.",
  } satisfies Entry<Record<never, never>>,
  "routing.bot_name_ambiguous": {
    params: {},
    fr: () => "Plusieurs collègues IA portent ce nom.",
    en: () => "More than one Bot has that name.",
  } satisfies Entry<Record<never, never>>,

  // La connexion et les droits (`server/src/auth/`), troisième part de #196.
  "auth.sign_in_required": {
    params: {},
    fr: () => "Connectez-vous pour continuer.",
    en: () => "Authentication required.",
  } satisfies Entry<Record<never, never>>,
  /** Connecté, mais sans rôle : se reconnecter n'y change rien. */
  "auth.no_access": {
    params: {},
    fr: () =>
      "Votre compte n'a pas encore accès : demandez à un administrateur.",
    en: () => "Authorization required.",
  } satisfies Entry<Record<never, never>>,
  "auth.admin_only": {
    params: {},
    fr: () => "Seul un administrateur peut faire cela.",
    en: () => "Only an admin can do this.",
  } satisfies Entry<Record<never, never>>,
  /** Un déploiement à une seule personne, ouvert depuis un autre ordinateur (`request-trust.ts`). */
  "auth.single_user_other_machine": {
    params: {},
    fr: () =>
      "Ce déploiement ne répond que sur l'ordinateur où il tourne. Ouvrez-le sur cet ordinateur, ou mettez en place la connexion pour que d'autres personnes puissent l'utiliser.",
    en: () =>
      "This deployment only answers on the computer it runs on. Open it there, or set up sign-in so other people can use it.",
  } satisfies Entry<Record<never, never>>,
  /** Le même, ouvert sur son ordinateur, mais à une adresse qu'il ne reconnaît pas. */
  "auth.single_user_other_address": {
    params: { product: "string" },
    fr: (p: { product: string }) =>
      `${p.product} ne répond pas à cette adresse. Ouvrez-le à l'adresse localhost ou 127.0.0.1 sur cet ordinateur.`,
    en: (p: { product: string }) =>
      `${p.product} doesn't answer at this address. Open it at localhost or 127.0.0.1 on this computer.`,
  } satisfies Entry<{ product: string }>,
  // La connexion par l'organisation (`server/src/auth/organization.ts`).
  "auth.organization_sign_in_again": {
    params: {},
    fr: () => "Reconnectez-vous à votre organisation.",
    en: () => "Sign in to your organization again.",
  } satisfies Entry<Record<never, never>>,
  "auth.organization_busy": {
    params: {},
    fr: () => "Trop de connexions sont en attente. Réessayez dans un instant.",
    en: () => "Too many pending sign-ins.",
  } satisfies Entry<Record<never, never>>,
  "auth.sign_out_unfinished": {
    params: {},
    fr: () => "La déconnexion n'est pas allée au bout. Réessayez.",
    en: () => "Signing out did not finish. Try again.",
  } satisfies Entry<Record<never, never>>,
  "auth.organization_sign_out_unreachable": {
    params: {},
    fr: () =>
      "Votre organisation ne répond pas : la déconnexion n'a pas pu se faire. Réessayez.",
    en: () => "The organization could not be reached to sign out.",
  } satisfies Entry<Record<never, never>>,
  "auth.organization_sign_in_screen": {
    params: { product: "string" },
    fr: (p: { product: string }) =>
      `Utilisez l'écran de connexion de votre organisation sur ${p.product}.`,
    en: (p: { product: string }) =>
      `Use the ${p.product} organization sign-in screen.`,
  } satisfies Entry<{ product: string }>,
  "auth.organization_unreachable": {
    params: {},
    fr: () => "Votre organisation ne répond pas. Réessayez.",
    en: () => "The organization could not be reached. Try again.",
  } satisfies Entry<Record<never, never>>,
  "auth.organization_unavailable": {
    params: {},
    fr: () => "Votre organisation est momentanément indisponible. Réessayez.",
    en: () => "The organization is temporarily unavailable. Try again.",
  } satisfies Entry<Record<never, never>>,
  "auth.organization_unreadable": {
    params: { product: "string" },
    fr: (p: { product: string }) =>
      `Votre organisation a donné une réponse ${elide("que", p.product)} ne sait pas lire. Réessayez.`,
    en: (p: { product: string }) =>
      `The organization gave an answer ${p.product} could not read. Try again.`,
  } satisfies Entry<{ product: string }>,

  /*
   * Les comptes d'une personne reliés à une autre application (`server/src/identity/routes.ts`).
   * Ces codes sont antérieurs au catalogue et l'application les lit pour décider (`IDENTITY_UNAVAILABLE`,
   * `IDENTITY_LINK_NOT_FOUND`) : ils gardent leur nom, hors de la forme `domaine.raison`, car un code ne
   * change pas.
   */
  identity_unavailable: {
    params: {},
    fr: () =>
      "La connexion de vos comptes n'est pas disponible dans ce déploiement.",
    en: () => "Linked accounts are not available.",
  } satisfies Entry<Record<never, never>>,
  identity_provider_unavailable: {
    params: {},
    fr: () => "Ce type de compte ne peut pas être connecté ici.",
    en: () => "That account type cannot be linked here.",
  } satisfies Entry<Record<never, never>>,
  identity_invalid_request: {
    params: {},
    fr: () => "Choisissez le type de compte à connecter.",
    en: () => "Choose an account type to link.",
  } satisfies Entry<Record<never, never>>,
  identity_link_not_found: {
    params: {},
    fr: () => "Ce compte connecté est introuvable.",
    en: () => "Linked account not found.",
  } satisfies Entry<Record<never, never>>,

  // Les validations (`server/src/approvals/`).
  "approval.not_found": {
    params: {},
    fr: () => "Cette demande de validation est introuvable.",
    en: () => "This approval could not be found.",
  } satisfies Entry<Record<never, never>>,
  "approval.computer_unavailable": {
    params: {},
    fr: () =>
      "Les validations de l'ordinateur ne sont pas disponibles dans ce déploiement.",
    en: () => "Computer approvals are unavailable in this deployment.",
  } satisfies Entry<Record<never, never>>,
  "approval.tool_not_in_request": {
    params: {},
    fr: () => "Cet outil ne peut pas être appelé par cette demande.",
    en: () => "That tool cannot be called through this computer request.",
  } satisfies Entry<Record<never, never>>,
  "approval.call_not_waiting": {
    params: {},
    fr: () =>
      "Cette action ne correspond à aucune étape en attente dans cette conversation.",
    en: () =>
      "The action does not match an unanswered tool call in this conversation.",
  } satisfies Entry<Record<never, never>>,
  "approval.no_longer_available": {
    params: {},
    fr: () => "Cette action n'attend plus de validation.",
    en: () => "That action is no longer available for approval.",
  } satisfies Entry<Record<never, never>>,
  "approval.no_result": {
    params: {},
    fr: () => "L'action validée n'a renvoyé aucun résultat.",
    en: () => "The approved action returned no result.",
  } satisfies Entry<Record<never, never>>,
  "approval.target_changed": {
    params: {},
    fr: () => "L'action validée ou sa cible a changé entre-temps.",
    en: () => "The approved action or resolved target has changed.",
  } satisfies Entry<Record<never, never>>,
  "approval.action_changed": {
    params: {},
    fr: () => "L'action validée a changé entre-temps.",
    en: () => "The approved action has changed.",
  } satisfies Entry<Record<never, never>>,
  "approval.already_decided": {
    params: {},
    fr: () => "Cette demande a déjà reçu une réponse.",
    en: () => "This request was already decided.",
  } satisfies Entry<Record<never, never>>,
  "approval.handed_off": {
    params: {},
    fr: () =>
      "Cette action vous est confiée : faites-la vous-même puis indiquez qu'elle est faite, ou refusez-la.",
    en: () =>
      "This action is handed to you. Do it yourself and mark it done, or decline it.",
  } satisfies Entry<Record<never, never>>,
  "approval.not_handed_off": {
    params: {},
    fr: () =>
      "Seule une action qui vous est confiée peut être indiquée comme faite par vous.",
    en: () => "Only an action handed to you can be marked done by you.",
  } satisfies Entry<Record<never, never>>,
  "approval.asks_every_time": {
    params: {},
    fr: () =>
      "Cette action demande une validation à chaque fois. Autorisez-la une fois, ou refusez-la.",
    en: () =>
      "This action is set to ask every time. Allow it once, or deny it.",
  } satisfies Entry<Record<never, never>>,
  "approval.task_asks_every_change": {
    params: {},
    fr: () =>
      "Une tâche lancée depuis un point de suivi demande avant chaque modification. Autorisez-la une fois, ou refusez-la.",
    en: () =>
      "Tasks started from a check-in ask before every change. Allow this once, or deny it.",
  } satisfies Entry<Record<never, never>>,
  "approval.still_waiting": {
    params: {},
    fr: () => "Cette action attend encore votre décision.",
    en: () => "This action is still waiting for your decision.",
  } satisfies Entry<Record<never, never>>,
  "approval.conversation_unavailable": {
    params: {},
    fr: () => "La conversation interrompue n'est plus disponible.",
    en: () => "The interrupted conversation is unavailable.",
  } satisfies Entry<Record<never, never>>,
  "approval.rule_removed": {
    params: {},
    fr: () =>
      "La règle qui autorisait cette action a été retirée avant qu'elle ne s'exécute.",
    en: () => "The rule that allowed this was removed before it ran.",
  } satisfies Entry<Record<never, never>>,
  "approval.conversation_grants_unavailable": {
    params: {},
    fr: () => "Les validations de conversation ne sont pas disponibles ici.",
    en: () => "Conversation approvals are unavailable here.",
  } satisfies Entry<Record<never, never>>,
  "approval.questions_unavailable": {
    params: {},
    fr: () => "Les questions ne sont pas disponibles dans ce déploiement.",
    en: () => "Questions are unavailable in this deployment.",
  } satisfies Entry<Record<never, never>>,
  "approval.question_answered": {
    params: {},
    fr: () => "Vous avez déjà répondu à cette question.",
    en: () => "You already answered this question.",
  } satisfies Entry<Record<never, never>>,
  /*
   * Une question qui ne peut plus recevoir sa réponse (`approvals/question-authority.ts`). Elle reste
   * dans « Vous attendent », et recharger n'y change rien : le texte dit pourquoi, et qu'on l'écarte.
   * L'anglais est la phrase d'avant, que la boucle des réponses relaie aussi dans la conversation.
   */
  "approval.question_source_changed": {
    params: {},
    fr: () =>
      "La conversation où cette question a été posée a été retirée, ou ce collègue IA ou vous n'en faites plus partie : votre réponse ne peut plus y parvenir. Écartez la question.",
    en: () => "The saved question source has changed.",
  } satisfies Entry<Record<never, never>>,
  "approval.question_conversation_unavailable": {
    params: {},
    fr: () =>
      "La conversation où cette question a été posée n'est plus accessible, à vous ou à ce collègue IA : votre réponse ne peut plus y parvenir. Écartez la question.",
    en: () =>
      "That conversation is no longer available to this Bot and person.",
  } satisfies Entry<Record<never, never>>,
  "approval.question_bot_unavailable": {
    params: {},
    fr: () =>
      "Ce collègue IA ne vous est plus accessible : votre réponse ne peut plus lui parvenir. Écartez sa question.",
    en: () => "That Bot is no longer available to you.",
  } satisfies Entry<Record<never, never>>,
  "approval.answer_too_long": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `Une réponse compte au plus ${milliers(p.limit)} caractères. Raccourcissez-la.`,
    en: (p: { limit: number }) =>
      `Keep your answer to ${p.limit.toLocaleString("en-US")} characters or fewer.`,
  } satisfies Entry<{ limit: number }>,
  "approval.custom_rules_unavailable": {
    params: {},
    fr: () => "Les règles personnelles ne sont pas disponibles ici.",
    en: () => "Custom rules are unavailable here.",
  } satisfies Entry<Record<never, never>>,
  "approval.custom_rules_off": {
    params: {},
    fr: () =>
      "Votre espace de travail a désactivé les règles personnelles : elles ne peuvent pas être modifiées.",
    en: () =>
      "Your workspace has switched custom rules off, so personal rules cannot be edited.",
  } satisfies Entry<Record<never, never>>,
  "approval.team_rules_unavailable": {
    params: {},
    fr: () => "Les règles d'équipe ne sont pas disponibles ici.",
    en: () => "Team rules are unavailable here.",
  } satisfies Entry<Record<never, never>>,

  // L'assistant qui écrit des règles de validation à partir d'une phrase (`approvals/rule-translate.ts`).
  "rules.description_missing": {
    params: {},
    fr: () => "Décrivez d'abord la règle en une phrase.",
    en: () => "Describe the rule in a sentence first.",
  } satisfies Entry<Record<never, never>>,
  "rules.description_too_long": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `La description compte au plus ${milliers(p.limit)} caractères. Décrivez une seule règle à la fois.`,
    en: (p: { limit: number }) =>
      `Keep the description under ${p.limit} characters. Describe one rule at a time.`,
  } satisfies Entry<{ limit: number }>,
  "rules.needs_model": {
    params: { product: "string" },
    fr: (p: { product: string }) =>
      `${p.product} a besoin d'une clé de modèle pour écrire des règles à partir d'une description. Ajoutez-en une sur la page Identifiants, ou ajoutez la règle à la main.`,
    en: (p: { product: string }) =>
      `${p.product} needs a model key to write rules from a description. Add one on the Credentials page, or add the rule by hand.`,
  } satisfies Entry<{ product: string }>,
  "rules.model_unreachable": {
    params: {},
    fr: () =>
      "Impossible de joindre le modèle pour écrire les règles. Réessayez, ou ajoutez la règle à la main.",
    en: () =>
      "Couldn't reach the model to write the rules. Try again, or add the rule by hand.",
  } satisfies Entry<Record<never, never>>,
  "rules.model_no_rules": {
    params: {},
    fr: () =>
      "Le modèle n'a pas répondu par des règles. Réessayez, ou ajoutez la règle à la main.",
    en: () =>
      "The model didn't answer with rules. Try again, or add the rule by hand.",
  } satisfies Entry<Record<never, never>>,
  "rules.model_no_explanation": {
    params: {},
    fr: () =>
      "Le modèle a écrit des règles mais n'a pas su les expliquer. Réessayez, ou ajoutez la règle à la main.",
    en: () =>
      "The model wrote rules but couldn't explain them. Try again, or add the rule by hand.",
  } satisfies Entry<Record<never, never>>,
  "rules.no_history": {
    params: {},
    fr: () =>
      "Ce déploiement ne garde pas de registre lisible : il n'y a pas d'historique sur lequel tester ces règles.",
    en: () =>
      "This deployment records no readable trail, so there is no history to test against.",
  } satisfies Entry<Record<never, never>>,
  /**
   * Des règles qui ne correspondent à rien ici, refusées à l'enregistrement. `detail` est le relevé
   * du contrôle (`approvals/rule-check.ts`), que le modèle lit aussi : il reste en anglais (#196,
   * suite).
   */
  "rules.check_failed": {
    params: { detail: "string" },
    fr: (p: { detail: string }) =>
      `Ces règles ne peuvent pas être enregistrées. Le détail, en anglais : ${p.detail}`,
    en: (p: { detail: string }) => p.detail,
  } satisfies Entry<{ detail: string }>,

  // Les consignes de la relecture automatique (`approvals/reviewer-guidance.ts`).
  "guidance.missing": {
    params: {},
    fr: () => "Écrivez d'abord les consignes.",
    en: () => "Write the guidance first.",
  } satisfies Entry<Record<never, never>>,
  "guidance.too_long": {
    params: { limit: "number" },
    fr: (p: { limit: number }) =>
      `Les consignes comptent au plus ${milliers(p.limit)} caractères. Raccourcissez-les.`,
    en: (p: { limit: number }) =>
      `Keep the guidance under ${p.limit.toLocaleString("en-US")} characters.`,
  } satisfies Entry<{ limit: number }>,
  "guidance.unavailable": {
    params: {},
    fr: () =>
      "Les consignes de la relecture automatique ne sont pas disponibles ici.",
    en: () => "Guidance for auto-review is unavailable here.",
  } satisfies Entry<Record<never, never>>,
  "guidance.needs_model": {
    params: { product: "string" },
    fr: (p: { product: string }) =>
      `${p.product} a besoin d'une clé de modèle pour vérifier les consignes, et la relecture automatique en a besoin pour fonctionner. Ajoutez-en une sur la page Identifiants.`,
    en: (p: { product: string }) =>
      `${p.product} needs a model key to check guidance, and auto-review needs one to run. Add one on the Credentials page.`,
  } satisfies Entry<{ product: string }>,
  "guidance.auto_review_needs_model": {
    params: { product: "string" },
    fr: (p: { product: string }) =>
      `${p.product} a besoin d'une clé de modèle pour la relecture automatique. Ajoutez-en une sur la page Identifiants.`,
    en: (p: { product: string }) =>
      `${p.product} needs a model key to run auto-review. Add one on the Credentials page.`,
  } satisfies Entry<{ product: string }>,
  "guidance.model_unreachable": {
    params: {},
    fr: () =>
      "Impossible de joindre le modèle pour vérifier les consignes. Réessayez.",
    en: () => "Couldn't reach the model to check the guidance. Try again.",
  } satisfies Entry<Record<never, never>>,
  "guidance.model_unreadable": {
    params: {},
    fr: () => "Le modèle n'a pas su lire les consignes. Réessayez.",
    en: () => "The model couldn't read the guidance. Try again.",
  } satisfies Entry<Record<never, never>>,
  "guidance.weakens_safety": {
    params: {},
    fr: () =>
      "Les consignes ne peuvent pas désactiver la sécurité ni demander de tout laisser passer. Dites ce qu'il faut demander, ou ce qui est courant.",
    en: () =>
      "Guidance can't switch off safety or tell the reviewer to let everything through. Say what it should ask about, or what is routine.",
  } satisfies Entry<Record<never, never>>,
  "guidance.not_guidance": {
    params: {},
    fr: () =>
      "Ce texte ne dit pas comment juger les actions d'un collègue IA. Dites ce qu'il faut demander, ou ce qui est courant.",
    en: () =>
      "This doesn't tell the reviewer how to judge a Bot's actions. Say what it should ask about, or what is routine.",
  } satisfies Entry<Record<never, never>>,
  "guidance.no_history": {
    params: {},
    fr: () =>
      "Ce déploiement ne garde pas de demandes sur lesquelles tester les consignes.",
    en: () => "This deployment keeps no requests to test against.",
  } satisfies Entry<Record<never, never>>,
  // Escouade (#646) : le banc ne rejoue que les demandes de l'administrateur qui le lance.
  "guidance.nothing_to_replay": {
    params: {},
    fr: () =>
      "Vous n'avez encore tranché aucune demande sur laquelle tester les consignes. Le test ne rejoue que vos propres demandes.",
    en: () =>
      "You haven't decided any requests to test the guidance on yet. The test replays only your own requests.",
  } satisfies Entry<Record<never, never>>,

  // La dictée (`server/src/dictation/`).
  "dictation.not_configured": {
    params: {},
    fr: () =>
      "La dictée n'est pas encore activée. Demandez à un administrateur de l'activer.",
    en: () => "Dictation isn't set up yet. Ask an admin to turn it on.",
  } satisfies Entry<Record<never, never>>,
  "dictation.busy": {
    params: {},
    fr: () => "Une transcription est déjà en cours. Réessayez dans un instant.",
    en: () => "A transcription is already running. Try again in a moment.",
  } satisfies Entry<Record<never, never>>,
  "dictation.too_large": {
    params: { limitBytes: "number" },
    fr: (p: { limitBytes: number }) =>
      `L'enregistrement dépasse ${mo(p.limitBytes)}. Enregistrez un message plus court.`,
    en: (p: { limitBytes: number }) =>
      `Recordings must be smaller than ${megabytes(p.limitBytes)} MiB.`,
  } satisfies Entry<{ limitBytes: number }>,
  "dictation.format_unsupported": {
    params: {},
    fr: () =>
      "Ce format d'enregistrement n'est pas pris en charge : seuls WebM, MP4 et WAV le sont. Essayez avec un autre navigateur.",
    en: () =>
      "This recording format is not supported. Use WebM, MP4, or WAV audio.",
  } satisfies Entry<Record<never, never>>,
  "dictation.no_speech": {
    params: {},
    fr: () => "Aucune parole n'a été détectée. Enregistrez à nouveau.",
    en: () => "No speech was detected. Try recording again.",
  } satisfies Entry<Record<never, never>>,
  "dictation.timeout": {
    params: {},
    fr: () =>
      "La transcription a pris trop de temps ou a été annulée. Réessayez.",
    en: () => "Transcription timed out or was cancelled. Try again.",
  } satisfies Entry<Record<never, never>>,
  "dictation.service_busy": {
    params: {},
    fr: () =>
      "Le service de transcription est occupé. Réessayez dans un instant.",
    en: () => "The transcription service is busy. Please retry shortly.",
  } satisfies Entry<Record<never, never>>,
  "dictation.failed": {
    params: {},
    fr: () =>
      "L'enregistrement n'a pas pu être transcrit. Réessayez ; si cela recommence, prévenez un administrateur.",
    en: () =>
      "Couldn't process this recording. Try again, or ask an admin if it keeps happening.",
  } satisfies Entry<Record<never, never>>,
  "dictation.invalid_response": {
    params: {},
    fr: () =>
      "Le service de transcription a renvoyé une réponse illisible. Réessayez.",
    en: () =>
      "The transcription service returned an invalid response. Please retry.",
  } satisfies Entry<Record<never, never>>,
  "dictation.unreachable": {
    params: {},
    fr: () => "Le service de transcription ne répond pas. Réessayez.",
    en: () => "Couldn't reach the transcription service. Try again.",
  } satisfies Entry<Record<never, never>>,

  // Les pièces jointes (`server/src/channels/attachments.ts`).
  "attachment.upload_failed": {
    params: {},
    fr: () => "Impossible d'envoyer ce fichier. Réessayez.",
    en: () => "Couldn't upload that file. Try again.",
  } satisfies Entry<Record<never, never>>,
  /**
   * Le refus à la porte (`server/src/app.ts`), avant toute lecture de l'envoi : ni nom de fichier
   * ni sorte, seulement la plus grande limite de la route.
   */
  "attachment.upload_too_large": {
    params: { limitBytes: "number" },
    fr: (p: { limitBytes: number }) =>
      `Ce fichier dépasse la limite de ${mo(p.limitBytes)}. Joignez un fichier plus petit.`,
    en: (p: { limitBytes: number }) =>
      `That upload is larger than the ${megabytes(p.limitBytes)}MB limit.`,
  } satisfies Entry<{ limitBytes: number }>,
  "attachment.svg_refused": {
    params: NAME,
    fr: (p: { name: string }) =>
      `« ${p.name} » ne peut pas être joint : les fichiers SVG ne sont pas acceptés.`,
    en: (p: { name: string }) =>
      `'${p.name}' can't be attached. SVG files aren't accepted.`,
  } satisfies Entry<{ name: string }>,
  "attachment.image_type_refused": {
    params: { name: "string", type: "string", product: "string" },
    fr: (p: { name: string; type: string; product: string }) =>
      `« ${p.name} » ne peut pas être joint : ${p.product} ne lit pas les images ${p.type}.`,
    en: (p: { name: string; type: string; product: string }) =>
      `'${p.name}' can't be attached. ${p.product} can't read ${p.type} images.`,
  } satisfies Entry<{ name: string; type: string; product: string }>,
  /** `type` est vide quand le fichier ne dit rien de son format : la phrase n'en parle pas. */
  "attachment.type_refused": {
    params: { name: "string", type: "string", product: "string" },
    fr: (p: { name: string; type: string; product: string }) =>
      `« ${p.name} » n'est pas un type de fichier ${elide("que", p.product)} sait lire${p.type ? ` (${p.type})` : ""}.`,
    en: (p: { name: string; type: string; product: string }) =>
      `'${p.name}' isn't a file type ${p.product} can read${p.type ? ` (${p.type})` : ""}.`,
  } satisfies Entry<{ name: string; type: string; product: string }>,
  "attachment.transcript_unreadable": {
    params: NAME,
    fr: (p: { name: string }) =>
      `Impossible de lire la transcription « ${p.name} ». Joignez un fichier VTT ou SRT, en UTF-8 ou en Windows-1252, avec au moins un passage horodaté. Pour du texte libre, utilisez un fichier .txt.`,
    en: (p: { name: string }) =>
      `Couldn't read the transcript "${p.name}". Attach a VTT or SRT file, in UTF-8 or Windows-1252, with at least one timed passage. For plain text, use a .txt file.`,
  } satisfies Entry<{ name: string }>,
  /**
   * Escouade (#1758) : un enregistrement audio ou vidéo (`estEnregistrement`, `shared/attachments.ts`)
   * n'est pas transcrit. La zone de saisie et la route d'envoi le disent par ce même code.
   */
  "attachment.recording_refused": {
    params: NAME,
    fr: (p: { name: string }) =>
      `« ${p.name} » est un enregistrement audio ou vidéo, qui ne peut pas être transcrit ici. Joignez plutôt sa transcription : un fichier texte, des sous-titres SRT ou WebVTT, ou l'export de Transcripts.`,
    en: (p: { name: string }) =>
      `'${p.name}' is an audio or video recording, which can't be transcribed here. Attach its transcript instead: a text file, SRT or WebVTT subtitles, or the Transcripts export.`,
  } satisfies Entry<{ name: string }>,
  "attachment.image_too_large": {
    params: { name: "string", limitBytes: "number" },
    fr: (p: { name: string; limitBytes: number }) =>
      `« ${p.name} » dépasse la limite de ${mo(p.limitBytes)} pour une image.`,
    en: (p: { name: string; limitBytes: number }) =>
      `'${p.name}' is larger than the ${megabytes(p.limitBytes)}MB limit for images.`,
  } satisfies Entry<{ name: string; limitBytes: number }>,
  "attachment.file_too_large": {
    params: { name: "string", limitBytes: "number" },
    fr: (p: { name: string; limitBytes: number }) =>
      `« ${p.name} » dépasse la limite de ${mo(p.limitBytes)} pour un fichier.`,
    en: (p: { name: string; limitBytes: number }) =>
      `'${p.name}' is larger than the ${megabytes(p.limitBytes)}MB limit for files.`,
  } satisfies Entry<{ name: string; limitBytes: number }>,
  "attachment.message_limit": {
    params: { limit: "number", staged: "number" },
    fr: (p: { limit: number; staged: number }) =>
      `Vous pouvez joindre ${p.limit} fichiers à un message, et ${p.staged} attendent déjà d'être envoyés.`,
    en: (p: { limit: number; staged: number }) =>
      `You can attach ${p.limit} files to a message, and ${p.staged} are already waiting to send.`,
  } satisfies Entry<{ limit: number; staged: number }>,
  // Escouade (#1838) : les pièces du message dépassent à elles seules ce qu'un tour envoie. `name` est
  // celle qui ne tient plus, vide si elle n'a pas de nom.
  "attachment.message_too_heavy": {
    params: { name: "string", limitBytes: "number" },
    fr: (p: { name: string; limitBytes: number }) =>
      `Les pièces jointes de ce message dépassent ${mo(p.limitBytes)}, le maximum pour une demande${p.name ? ` : « ${p.name} » ne tient plus` : ""}. Le collègue IA n'a rien reçu. Renvoyez votre message avec moins de pièces ou des fichiers plus légers, ou répartissez-les sur plusieurs messages.`,
    en: (p: { name: string; limitBytes: number }) =>
      `This message's attachments come to more than ${megabytes(p.limitBytes)} MB, the most one request can carry${p.name ? `: "${p.name}" doesn't fit` : ""}. The Bot received nothing. Send your message again with fewer or smaller files, or split them across several messages.`,
  } satisfies Entry<{ name: string; limitBytes: number }>,
  "attachment.held_limit": {
    params: { held: "number" },
    fr: (p: { held: number }) =>
      `Vous avez ${p.held} fichiers en attente d'envoi dans vos conversations : c'est la limite. Envoyez-en ou retirez-en d'abord. Ceux d'une conversation que vous ne pouvez plus ouvrir doivent être retirés par un administrateur.`,
    en: (p: { held: number }) =>
      `You have ${p.held} files waiting to send across your conversations, which is the limit. Send or remove some first. Files in a conversation you can't open anymore have to be cleared by an admin.`,
  } satisfies Entry<{ held: number }>,
  "attachment.not_found": {
    params: {},
    fr: () => "Cette pièce jointe est introuvable.",
    en: () => "No such attachment.",
  } satisfies Entry<Record<never, never>>,
  "attachment.read_failed": {
    params: {},
    fr: () => "Impossible d'ouvrir cette pièce jointe. Réessayez.",
    en: () => "Couldn't open that attachment. Try again.",
  } satisfies Entry<Record<never, never>>,
  "attachment.remove_failed": {
    params: {},
    fr: () => "Impossible de retirer cette pièce jointe. Réessayez.",
    en: () => "Couldn't remove that attachment. Try again.",
  } satisfies Entry<Record<never, never>>,
  "attachment.already_sent": {
    params: {},
    fr: () => "Cette pièce jointe fait déjà partie d'un message envoyé.",
    en: () => "This attachment is already part of a sent message.",
  } satisfies Entry<Record<never, never>>,

  // Les refus d'un PDF joint, une raison de `PdfRefusal` chacun (`server/src/documents/pdf-text.ts`).
  "attachment.pdf_too_large": pdf<{ name: string; limitBytes: number }>(
    (file, p) =>
      `${file} dépasse la limite de ${mo(p.limitBytes)} pour un PDF. Enregistrez-le en taille réduite ou découpez-le, puis joignez-le à nouveau.`,
    (file, p) =>
      `${file} is larger than the ${megabytes(p.limitBytes)} MB limit for a PDF. Save it at a smaller size or split it, then attach it again.`,
    { name: "string", limitBytes: "number" },
  ),
  "attachment.pdf_not_pdf": pdf(
    (file) =>
      `${file} n'est pas un PDF : son contenu ne commence pas par l'en-tête d'un PDF. Ouvrez-le et enregistrez-le en PDF, puis joignez-le à nouveau.`,
    (file) =>
      `${file} isn't a PDF: its content doesn't start with a PDF header. Open it and save it as a PDF, then attach it again.`,
    NAME,
  ),
  "attachment.pdf_scanned": pdf(
    (file) =>
      `${file} : ce PDF ne contient que des images, sans texte à lire. C'est souvent un document scanné. Joignez plutôt la version d'origine, exportée en PDF depuis son logiciel : la lecture du texte dans les images n'est pas disponible.`,
    (file) =>
      `${file} contains only images, with no text to read. It is often a scanned document. Attach the original version instead, exported to PDF from its application: reading text in images isn't available.`,
    NAME,
  ),
  "attachment.pdf_encrypted": pdf(
    (file) =>
      `${file} : ce PDF est protégé par un mot de passe et ne peut pas être lu. Enregistrez-en une copie sans mot de passe, puis joignez-la.`,
    (file) =>
      `${file} is protected by a password and can't be read. Save a copy without a password, then attach it.`,
    NAME,
  ),
  "attachment.pdf_protected": pdf<{ name: string; product: string }>(
    (file, p) =>
      `${file} : l'auteur de ce PDF en a interdit la copie du texte, et ${p.product} respecte cette restriction. Demandez une version sans restriction.`,
    (file) =>
      `The author of ${file} doesn't allow copying its text, and this restriction is respected. Ask for a version without it.`,
    { name: "string", product: "string" },
  ),
  "attachment.pdf_malformed": pdf(
    (file) =>
      `${file} : ce PDF est endommagé ou mal formé, il n'a pas pu être lu. Ouvrez-le, enregistrez-le à nouveau en PDF, puis joignez-le.`,
    (file) =>
      `${file} is damaged or malformed and couldn't be read. Open it, save it again as a PDF, then attach it.`,
    NAME,
  ),
  "attachment.pdf_timeout": pdf<{ name: string; limitSeconds: number }>(
    (file, p) =>
      `${file} : la lecture de ce PDF a pris trop de temps (plus de ${p.limitSeconds} secondes) et a été arrêtée. Découpez-le en plusieurs fichiers, puis joignez-les.`,
    (file, p) =>
      `Reading ${file} took too long (more than ${p.limitSeconds} seconds) and was stopped. Split it into several files, then attach them.`,
    { name: "string", limitSeconds: "number" },
  ),
  "attachment.pdf_memory": pdf(
    (file) =>
      `${file} : ce PDF demande trop de mémoire pour être lu, sa lecture a été arrêtée. Découpez-le ou enregistrez-le en taille réduite, puis joignez-le à nouveau.`,
    (file) =>
      `Reading ${file} needed too much memory and was stopped. Split it or save it at a smaller size, then attach it again.`,
    NAME,
  ),
  "attachment.pdf_busy": pdf(
    (file) =>
      `Trop de PDF sont en cours de lecture. Réessayez de joindre ${file} dans un instant.`,
    (file) =>
      `Too many PDFs are being read. Try attaching ${file} again in a moment.`,
    NAME,
  ),
  "attachment.pdf_failed": pdf(
    (file) =>
      `${file} n'a pas pu être lu. Réessayez ; si cela recommence, le PDF est sans doute endommagé.`,
    (file) =>
      `${file} couldn't be read. Try again; if it keeps happening, the PDF is probably damaged.`,
    NAME,
  ),
  "attachment.pdf_ocr_failed": pdf(
    (file) =>
      `${file} : ce PDF ne contient que des images, et leur lecture par OCR n'a pas abouti. Réessayez dans un instant ; si cela recommence, joignez la version d'origine, exportée en PDF depuis son logiciel.`,
    (file) =>
      `${file} contains only images, and reading them with OCR didn't succeed. Try again in a moment; if it keeps happening, attach the original version, exported to PDF from its application.`,
    NAME,
  ),
  "attachment.pdf_ocr_empty": pdf(
    (file) =>
      `${file} : ce PDF ne contient que des images, et l'OCR n'y a trouvé aucun texte. Vérifiez que c'est le bon fichier, ou joignez la version d'origine, exportée en PDF depuis son logiciel.`,
    (file) =>
      `${file} contains only images, and OCR found no text in them. Check that it is the right file, or attach the original version, exported to PDF from its application.`,
    NAME,
  ),
  // Escouade (#108) : l'OCR est posé, mais ce PDF ne lui est pas confié, ou l'OCR est arrêté. Ce
  // n'est pas la phrase de l'OCR coupé (`pdf_scanned`), qui dirait à tort qu'il n'existe pas ici.
  // L'OCR ne lit que les `ocrPages` premières pages d'un fichier : c'est la longueur à conseiller,
  // pas les `limitPages` de la lecture sur place.
  "attachment.pdf_ocr_not_sent": pdf<{
    name: string;
    limitPages: number;
    ocrPages: number;
  }>(
    (file, p) =>
      `${file} : les pages lues de ce PDF ne contiennent que des images, mais il n'est pas confié à la lecture du texte dans les images (OCR) : il dépasse ${milliers(p.limitPages)} pages, ou l'une de ses pages n'a pas pu être lue. L'OCR ne lit que les ${p.ocrPages} premières pages d'un fichier : découpez-le en fichiers de ${p.ocrPages} pages au plus, ou enregistrez-le à nouveau en PDF, puis joignez-le.`,
    (file, p) =>
      `The pages read in ${file} contain only images, but it isn't sent to OCR (reading text in images): it has more than ${p.limitPages} pages, or one of its pages couldn't be read. OCR reads only the first ${p.ocrPages} pages of a file: split it into files of at most ${p.ocrPages} pages, or save it again as a PDF, then attach it.`,
    { name: "string", limitPages: "number", ocrPages: "number" },
  ),
  "attachment.pdf_ocr_stopped": pdf(
    (file) =>
      `${file} : ce PDF ne contient que des images, et la lecture du texte dans les images (OCR) est arrêtée sur ce serveur : le service d'OCR a refusé sa clé. Prévenez votre administrateur. En attendant, joignez la version d'origine, exportée en PDF depuis son logiciel.`,
    (file) =>
      `${file} contains only images, and reading text in images (OCR) is stopped on this server: the OCR service refused its key. Tell your administrator. In the meantime, attach the original version, exported to PDF from its application.`,
    NAME,
  ),

  // Escouade (#571) : les refus d'un document Word ou OpenDocument joint, une raison de
  // `OfficeRefusal` chacun (`server/src/documents/office-text.ts`). Un classeur et une présentation
  // (#1407) passent par les mêmes refus.
  "attachment.office_too_large": pdf<{ name: string; limitBytes: number }>(
    (file, p) =>
      `${file} dépasse la limite de ${mo(p.limitBytes)} pour un document. Retirez-en les images, ou enregistrez-le en PDF, puis joignez-le à nouveau.`,
    (file, p) =>
      `${file} is larger than the ${megabytes(p.limitBytes)} MB limit for a document. Remove its images, or save it as a PDF, then attach it again.`,
    { name: "string", limitBytes: "number" },
  ),
  "attachment.office_not_office": pdf(
    (file) =>
      `${file} n'est pas un document Word (.docx), un classeur Excel (.xlsx), une présentation PowerPoint (.pptx) ni un document, un classeur ou une présentation OpenDocument (.odt, .ods, .odp) lisible. Ouvrez-le et enregistrez-le dans l'un de ces formats, puis joignez-le à nouveau.`,
    (file) =>
      `${file} isn't a readable Word document (.docx), Excel workbook (.xlsx), PowerPoint presentation (.pptx), or OpenDocument document, spreadsheet or presentation (.odt, .ods, .odp). Open it and save it in one of these formats, then attach it again.`,
    NAME,
  ),
  "attachment.office_legacy": pdf(
    (file) =>
      `${file} est dans un ancien format de Word ou d'Excel (.doc, .xls) ou de PowerPoint (.ppt), qui n'est pas lu, ou bien il est protégé par un mot de passe. Ouvrez-le et enregistrez-le en .docx ou en .odt (un classeur en .xlsx ou en .ods, une présentation en .pptx ou en .odp), sans mot de passe, puis joignez-le à nouveau.`,
    (file) =>
      `${file} is in an old Word or Excel format (.doc, .xls) or an old PowerPoint format (.ppt), which isn't read, or it is protected by a password. Open it and save it as .docx or .odt (a workbook as .xlsx or .ods, a presentation as .pptx or .odp), without a password, then attach it again.`,
    NAME,
  ),
  "attachment.office_encrypted": pdf(
    (file) =>
      `${file} : ce document est protégé par un mot de passe et ne peut pas être lu. Enregistrez-en une copie sans mot de passe, puis joignez-la.`,
    (file) =>
      `${file} is protected by a password and can't be read. Save a copy without a password, then attach it.`,
    NAME,
  ),
  "attachment.office_unzipped_too_large": pdf(
    (file) =>
      `${file} : une fois décompressé, ce document est trop volumineux pour être lu. Découpez-le en plusieurs fichiers, puis joignez-les.`,
    (file) =>
      `${file} is too large to read once uncompressed. Split it into several files, then attach them.`,
    NAME,
  ),
  "attachment.office_malformed": pdf(
    (file) =>
      `${file} : ce document est endommagé ou mal formé, il n'a pas pu être lu. Ouvrez-le, enregistrez-le à nouveau, puis joignez-le.`,
    (file) =>
      `${file} is damaged or malformed and couldn't be read. Open it, save it again, then attach it.`,
    NAME,
  ),
  "attachment.office_timeout": pdf<{ name: string; limitSeconds: number }>(
    (file, p) =>
      `${file} : la lecture de ce document a pris trop de temps (plus de ${p.limitSeconds} secondes) et a été arrêtée. Découpez-le en plusieurs fichiers, puis joignez-les.`,
    (file, p) =>
      `Reading ${file} took too long (more than ${p.limitSeconds} seconds) and was stopped. Split it into several files, then attach them.`,
    { name: "string", limitSeconds: "number" },
  ),
  "attachment.office_memory": pdf(
    (file) =>
      `${file} : ce document demande trop de mémoire pour être lu, sa lecture a été arrêtée. Découpez-le en plusieurs fichiers, puis joignez-les.`,
    (file) =>
      `Reading ${file} needed too much memory and was stopped. Split it into several files, then attach them.`,
    NAME,
  ),
  "attachment.office_busy": pdf(
    (file) =>
      `Trop de documents sont en cours de lecture. Réessayez de joindre ${file} dans un instant.`,
    (file) =>
      `Too many documents are being read. Try attaching ${file} again in a moment.`,
    NAME,
  ),
  "attachment.office_failed": pdf(
    (file) =>
      `${file} n'a pas pu être lu. Réessayez ; si cela recommence, le document est sans doute endommagé.`,
    (file) =>
      `${file} couldn't be read. Try again; if it keeps happening, the document is probably damaged.`,
    NAME,
  ),

  // Escouade (#609) : le lecteur n'a pas pu s'isoler par le noyau, et n'a donc rien lu. Ce n'est
  // pas le fichier : c'est le déploiement, et seul un administrateur peut le régler. Le même code
  // pour un PDF et pour un document (`unconfined`, dans `pdf-text.ts` et `office-text.ts`).
  "attachment.reader_unconfined": pdf(
    (file) =>
      `${file} n'a pas été lu : ce déploiement ne peut pas lire les documents joints pour l'instant. Prévenez un administrateur.`,
    (file) =>
      `${file} wasn't read: this deployment can't read attached documents right now. Let an administrator know.`,
    NAME,
  ),

  // Escouade (#631) : les compétences, sur une instance à services
  // (`server/src/plugins/route-groups/grants.ts`).
  "skill.withheld_grant": {
    params: {},
    fr: () =>
      "Une autre personne a écrit cette compétence. Seule cette personne peut la proposer sur un collègue IA.",
    en: () =>
      "Another person wrote this skill. Only that person can offer it on a Bot.",
  } satisfies Entry<Record<never, never>>,

  // Escouade (#97) : l'installation d'une fiche du catalogue (`server/src/catalogue/routes.ts`).
  "catalogue.entry_unknown": {
    params: {},
    fr: () =>
      "Cette fiche n'est pas proposée par ce déploiement. Rechargez la page Catalogue.",
    en: () =>
      "This catalogue entry isn't offered on this deployment. Reload the Catalogue page.",
  } satisfies Entry<Record<never, never>>,
  "catalogue.team_edition_only": {
    params: {},
    fr: () =>
      "Le catalogue ne s'installe que sur un déploiement d'équipe : ses règles d'action n'auraient pas d'effet ici.",
    en: () =>
      "The catalogue installs only on a team deployment: its approval rules would have no effect here.",
  } satisfies Entry<Record<never, never>>,
  "catalogue.entry_changed": {
    params: {},
    fr: () =>
      "Cette fiche a changé depuis l'affichage. Rechargez la page et relisez-la avant d'installer.",
    en: () =>
      "This entry changed since the page was shown. Reload the page and read it again before installing.",
  } satisfies Entry<Record<never, never>>,
  "catalogue.grants_changed": {
    params: {},
    fr: () =>
      "Ce que l'installation accorderait a changé depuis l'affichage. Rechargez la page et relisez les droits avant d'installer.",
    en: () =>
      "What installing would grant changed since the page was shown. Reload the page and read the grants again before installing.",
  } satisfies Entry<Record<never, never>>,

  // Escouade (#98) : la mise à jour de collègues installés depuis le catalogue (`server/src/catalogue/routes.ts`).
  "catalogue.update_unknown": {
    params: {},
    fr: () =>
      "Ces collègues IA n'ont pas de mise à jour proposée. Rechargez la page Catalogue.",
    en: () => "These Bots have no update on offer. Reload the Catalogue page.",
  } satisfies Entry<Record<never, never>>,
  "catalogue.update_changed": {
    params: {},
    fr: () =>
      "La fiche ou ces collègues IA ont changé depuis l'affichage. Rechargez la page et relisez la mise à jour.",
    en: () =>
      "The entry or these Bots changed since the page was shown. Reload the page and read the update again.",
  } satisfies Entry<Record<never, never>>,
  "catalogue.update_unconfirmed": {
    params: {},
    fr: () =>
      "Chaque droit nouveau ou plus large doit être confirmé. Rien n'a été mis à jour.",
    en: () =>
      "Every new or wider grant must be confirmed. Nothing was updated.",
  } satisfies Entry<Record<never, never>>,

  // Escouade (#589) : la liste des modèles autorisés, sur une instance qui exige l'Union européenne
  // (`MODELES_EN_UE=exige`, `server/src/admin/routes.ts`).
  "models.outside_eu": {
    params: { models: "string", count: "number" },
    fr: ({ models, count }) =>
      count === 1
        ? `Ce déploiement n'admet que des modèles servis dans l'Union européenne. ${models} n'y est pas servi, ou son lieu de service n'est pas connu : retirez-le de la liste, puis enregistrez.`
        : `Ce déploiement n'admet que des modèles servis dans l'Union européenne. ${models} n'y sont pas servis, ou leur lieu de service n'est pas connu : retirez-les de la liste, puis enregistrez.`,
    en: ({ models, count }) =>
      count === 1
        ? `This deployment only admits models served in the European Union. ${models} isn't served there, or where it's served isn't known: remove it from the list, then save.`
        : `This deployment only admits models served in the European Union. ${models} aren't served there, or where they're served isn't known: remove them from the list, then save.`,
  } satisfies Entry<{ models: string; count: number }>,

  // Escouade (#549) : la protection du registre d'audit, lue dans la base (`server/src/app.ts`).
  "audit.protection_unreadable": {
    params: {},
    fr: () =>
      "La protection du registre n'a pas pu être lue. Rechargez la page, ou consultez le journal du serveur.",
    en: () =>
      "Couldn't read whether the audit trail is protected. Reload the page, or check the server log.",
  } satisfies Entry<Record<never, never>>,

  /*
   * Escouade (#1872) : la valeur demandée par un collègue IA, que la personne a donnée et que la page
   * n'a pas reçue (`SecretNotEnteredError`, `server/src/computer/client.ts`).
   */
  "computer.secret_field_gone": {
    params: {},
    fr: () =>
      "Rien n'a été saisi : le champ n'est plus dans la page. Le collègue IA doit le retrouver et vous le demander à nouveau.",
    en: () =>
      "Nothing was entered: the field is no longer on the page. The Bot has to find it and ask you again.",
  } satisfies Entry<Record<never, never>>,
  "computer.secret_field_refused": {
    params: {},
    fr: () =>
      "Rien n'a été saisi : la page n'a pas pris ce que vous avez tapé. Le champ est peut-être verrouillé, caché par autre chose ou prévu pour une autre valeur. Prenez la main pour regarder la page, ou demandez au collègue IA de choisir un autre champ.",
    en: () =>
      "Nothing was entered: the page didn't take what you typed. The field may be locked, covered by something else, or made for another kind of value. Take control to look at the page, or ask the Bot to choose another field.",
  } satisfies Entry<Record<never, never>>,
  "computer.secret_not_waiting": {
    params: {},
    fr: () =>
      "Votre saisie n'a pas été faite : le collègue IA ne l'attend plus. S'il en a encore besoin, il vous la demandera à nouveau.",
    en: () =>
      "Your entry wasn't made: the Bot is no longer waiting for it. If it still needs it, it will ask you again.",
  } satisfies Entry<Record<never, never>>,
  "computer.secret_not_confirmed": {
    params: {},
    fr: () =>
      "Le navigateur du collègue IA n'a pas confirmé la saisie. Regardez la page : si le champ est vide, demandez au collègue IA de recommencer.",
    en: () =>
      "The Bot's browser didn't confirm the entry. Look at the page: if the field is empty, ask the Bot to start again.",
  } satisfies Entry<Record<never, never>>,

  /*
   * Escouade (#549) : un changement dont le registre d'audit n'a pas pu écrire la trace, et qui n'a
   * donc pas été fait (`server/src/trace-obligatoire.ts`, réponse 503). Un geste d'arrêt n'y passe
   * jamais : il se fait même quand le registre est en panne.
   */
  "audit.write_failed": {
    params: {},
    fr: () =>
      "Ce changement n'a pas été fait : le registre d'audit n'a pas pu l'inscrire. Réessayez dans un instant, ou prévenez un administrateur si cela se reproduit.",
    en: () =>
      "This change wasn't made because the audit trail couldn't record it. Try again in a moment, or tell an administrator if it happens again.",
  } satisfies Entry<Record<never, never>>,
  /*
   * Escouade (#909, sixième lot) : une lecture de données qu'un composant a faite pour un collègue
   * IA, et dont le registre d'audit n'a pas pu écrire la ligne (`component.function_called`). Ce
   * n'est pas un changement : les données ne sont simplement pas rendues (réponse 503).
   */
  "audit.read_not_recorded": {
    params: {},
    fr: () =>
      "Ces données ne sont pas affichées : le registre d'audit n'a pas pu inscrire leur lecture. Réessayez dans un instant, ou prévenez un administrateur si cela se reproduit.",
    en: () =>
      "This data isn't shown because the audit trail couldn't record reading it. Try again in a moment, or tell an administrator if it happens again.",
  } satisfies Entry<Record<never, never>>,
  // Escouade (#549) : rendre privé un collègue IA est fait même registre en panne ; seul le reste de
  // la modification est refusé.
  "audit.private_rest_refused": {
    params: {},
    fr: () =>
      "Le collègue IA est maintenant privé. Le reste du changement n'a pas été fait : le registre d'audit n'a pas pu l'inscrire. Réessayez dans un instant, ou prévenez un administrateur si cela se reproduit.",
    en: () =>
      "The Bot is now private. The rest of the change wasn't made because the audit trail couldn't record it. Try again in a moment, or tell an administrator if it happens again.",
  } satisfies Entry<Record<never, never>>,

  /*
   * Escouade (#559) : Administration › Personnes › Retirer. L'accès est retiré, mais une partie de ce
   * que la personne avait connecté (ses applications, ses comptes reliés, ses Recorders) n'a pas pu
   * l'être (`POST /api/admin/people/:userId/access`, réponse 500). Ce que le registre n'a pas pu
   * inscrire du retrait de ses applications est dit à part (`notRecorded`).
   */
  "people.retire_failed": {
    params: {},
    fr: () =>
      "L'accès de cette personne est retiré, mais une partie de ce qu'elle avait connecté n'a pas pu être retirée. Réessayez dans un instant, ou consultez le journal du serveur.",
    en: () =>
      "This person's access is removed, but some of what they had connected couldn't be retired. Try again in a moment, or check the server log.",
  } satisfies Entry<Record<never, never>>,

  /*
   * Escouade (#692) : la dernière lecture de la liste des collections Albert a échoué. Pas une
   * réponse d'erreur : le code accompagne l'application Albert dans `GET /api/plugins` pour une
   * personne qui n'administre pas (`lastErrorCode`, `listServers` de
   * `server/src/plugins/plugin-store/servers.ts`), à la place du diagnostic, qui peut nommer une
   * collection d'un autre service. La liste n'est relue que par un administrateur : la phrase dit
   * donc de le prévenir, et de réessayer après sa relecture.
   */
  "albert.inventory_unavailable": {
    params: {},
    fr: () =>
      "La liste des collections Albert n'a pas pu être lue. Prévenez l'administrateur, puis réessayez quand il l'aura actualisée.",
    en: () =>
      "Albert's list of collections couldn't be read. Let an admin know, then try again once they have refreshed it.",
  } satisfies Entry<Record<never, never>>,

  /*
   * Escouade (#996) : « Connecter » une application que l'exploitant n'a pas ouverte
   * (`OPENBOT_CATALOGUE_APPS`, #205), dans `server/src/plugins/route-groups/connections.ts`. Un texte
   * par public : la personne ne lit pas le nom d'une variable ; l'administrateur lit la phrase de la
   * spec 08, celle que lisent aussi le modèle et la page des applications.
   */
  "app.closed": {
    params: { title: "string" },
    fr: (p: { title: string }) =>
      `${p.title} n'est pas activé sur ce déploiement. Demandez à un administrateur de l'activer.`,
    en: (p: { title: string }) =>
      `${p.title} isn't turned on for this deployment. Ask an admin to turn it on.`,
  } satisfies Entry<{ title: string }>,
  "app.closed_by_operator": {
    params: { title: "string", variable: "string" },
    fr: (p: { title: string; variable: string }) =>
      `${p.title} est fermé sur ce déploiement : l'exploitant ne l'a pas nommé dans ${p.variable}. Rien n'a été envoyé.`,
    en: (p: { title: string; variable: string }) =>
      `${p.title} is closed on this deployment: the operator hasn't named it in ${p.variable}. Nothing was sent.`,
  } satisfies Entry<{ title: string; variable: string }>,

  // Escouade (#2184) : Administration › Composants d'interface et Banc d'essai (`server/src/components`).
  "component.not_found": {
    params: {},
    fr: () => "Ce composant n'existe plus. Rechargez la page.",
    en: () => "This component no longer exists. Reload the page.",
  } satisfies Entry<Record<never, never>>,
  "component.description_required": {
    params: {},
    fr: () => "Écrivez une description : le collègue IA la lit pour choisir.",
    en: () => "Write a description. The Bot reads it to choose.",
  } satisfies Entry<Record<never, never>>,
  "component.publish_needs_description": {
    params: {},
    fr: () =>
      "Ce composant n'a pas de description : il n'est pas publié. Écrivez-la dans le Banc d'essai.",
    en: () =>
      "This component has no description, so it wasn't published. Write one in the Playground.",
  } satisfies Entry<Record<never, never>>,
  "component.publish_needs_html": {
    params: {},
    fr: () =>
      "Ce composant n'a pas de HTML : il n'est pas publié. Écrivez-le dans le Banc d'essai.",
    en: () =>
      "This component has no HTML, so it wasn't published. Write it in the Playground.",
  } satisfies Entry<Record<never, never>>,
  "component.source_missing": {
    params: {},
    fr: () =>
      "Le code de ce composant n'est plus dans le Banc d'essai : il n'est pas publié. Écrivez-le de nouveau.",
    en: () =>
      "This component's code is no longer in the Playground, so it wasn't published. Write it again.",
  } satisfies Entry<Record<never, never>>,
} as const;

export type PersonMessageCode = keyof typeof CATALOGUE;

type ParamsOf<F> = F extends (params: infer P) => string
  ? unknown extends P
    ? Record<never, never>
    : P
  : never;

export type PersonMessageParams<C extends PersonMessageCode> = ParamsOf<
  (typeof CATALOGUE)[C]["en"]
>;

/** Ce qu'une route renvoie pour une erreur que lit une personne. */
export type PersonError<C extends PersonMessageCode = PersonMessageCode> = {
  error: string;
  code: C;
  params: PersonMessageParams<C>;
};

export const PERSON_MESSAGE_CODES = Object.keys(
  CATALOGUE,
) as readonly PersonMessageCode[];

export function isPersonMessageCode(code: unknown): code is PersonMessageCode {
  return typeof code === "string" && Object.hasOwn(CATALOGUE, code);
}

/** Le texte d'un code dans une langue. */
export function personMessageText<C extends PersonMessageCode>(
  code: C,
  params: PersonMessageParams<C>,
  locale: "fr" | "en",
): string {
  const entry = CATALOGUE[code] as Entry<PersonMessageParams<C>>;
  return entry[locale](params);
}

/**
 * Le texte d'un code reçu du serveur, dans une langue, ou undefined si le code est inconnu ou si
 * ses `params` ne sont pas ceux du catalogue (un serveur plus récent, une réponse abîmée).
 */
export function readPersonMessage(
  code: unknown,
  params: unknown,
  locale: "fr" | "en",
): string | undefined {
  if (!isPersonMessageCode(code)) return undefined;
  const entry = CATALOGUE[code] as Entry<Record<string, string | number>>;
  const given = params ?? {};
  if (typeof given !== "object" || Array.isArray(given)) return undefined;
  const values: Record<string, string | number> = {};
  for (const [name, kind] of Object.entries(entry.params) as [
    string,
    ParamKind,
  ][]) {
    const value = (given as Record<string, unknown>)[name];
    if (typeof value !== kind) return undefined;
    if (kind === "number" && !Number.isFinite(value)) return undefined;
    values[name] = value as string | number;
  }
  return entry[locale](values);
}

/** Le corps d'une réponse d'erreur : `error`, la phrase anglaise du catalogue, le code et ses valeurs. */
export function personError<C extends PersonMessageCode>(
  code: C,
  ...params: keyof PersonMessageParams<C> extends never
    ? []
    : [PersonMessageParams<C>]
): PersonError<C> {
  const values = (params[0] ?? {}) as PersonMessageParams<C>;
  const entry = CATALOGUE[code] as Entry<PersonMessageParams<C>>;
  return {
    error: entry.en(values),
    code,
    params: values,
  };
}

/**
 * Une erreur de saisie que l'interface empêche (champ manquant, en-tête absent) : le code générique
 * `request.invalid`, et `error` garde la phrase précise, pour un script ou les journaux.
 */
export function invalidRequest(error: string): PersonError<"request.invalid"> {
  return { error, code: "request.invalid", params: {} };
}

/**
 * Une panne que la personne ne peut pas corriger (une exception inattendue, relayée) : le code
 * générique `request.failed`, et `error` garde la phrase d'origine, pour un script ou les journaux.
 */
export function failedRequest(error: string): PersonError<"request.failed"> {
  return { error, code: "request.failed", params: {} };
}

/** Le texte d'un code dans les deux langues, pour les tests du catalogue. */
export function personMessageSamples(): {
  code: PersonMessageCode;
  fr: string;
  en: string;
}[] {
  const sample = { string: "exemple.pdf", number: 8 * 1024 * 1024 } as const;
  return PERSON_MESSAGE_CODES.map((code) => {
    const entry = CATALOGUE[code] as Entry<Record<string, string | number>>;
    const params = Object.fromEntries(
      Object.entries(entry.params).map(([name, kind]) => [
        name,
        sample[kind as ParamKind],
      ]),
    );
    return { code, fr: entry.fr(params), en: entry.en(params) };
  });
}
