// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2069) : les phrases à trous que le serveur écrit en anglais et qu'une personne lit : le
 * refus d'une application, l'erreur de Docs, Fichiers ou Microsoft 365, la raison d'une exécution de tâche
 * programmée. `server-words.ts` tient celles qui n'ont pas de trou.
 *
 * Une phrase n'est reconnue qu'en entier. Ce qui la remplit (le nom d'une application, le détail qu'elle
 * a donné) est repris tel quel. Le collègue IA lit toujours l'anglais : la traduction laisse de côté les
 * consignes qui ne sont que pour lui.
 *
 * `app/tests/phrases-du-serveur-en-francais.test.tsx` cherche chaque morceau d'anglais dans le code du
 * serveur : une phrase qui change sans sa traduction le fait échouer.
 */
type Trous = Record<string, string>;
type Modele = readonly [anglais: string, francais: (trous: Trous) => string];

/** Le nom que l'interface donne à l'application (glossaire). */
const nom = (app: string) => (app === "Drive" ? "Fichiers" : app);
const precision = (detail: string | undefined) =>
  detail ? ` Précision donnée : ${detail}` : "";

const REFUS_DE_COMPTE: readonly Modele[] = [
  [
    "{titre} needs connecting again, so this can't be done. Reconnect it on Connections and ask again.",
    ({ titre }) =>
      `L'application ${titre} doit être reconnectée. Reconnectez-la dans Connexions, puis redemandez.`,
  ],
  [
    "{titre} needs connecting again, so this wasn't done. Reconnect it on Connections and ask again.",
    ({ titre }) =>
      `Rien n'a été fait : l'application ${titre} doit être reconnectée. Reconnectez-la dans Connexions, puis redemandez.`,
  ],
  [
    "{titre} needs connecting again. Reconnect it on Connections and ask again.",
    ({ titre }) =>
      `L'application ${titre} doit être reconnectée. Reconnectez-la dans Connexions, puis redemandez.`,
  ],
  [
    "{titre} isn't set up yet, so this can't be done. Ask an admin to finish setting it up.",
    ({ titre }) =>
      `L'application ${titre} n'est pas encore configurée. Demandez à un administrateur de terminer sa configuration.`,
  ],
  [
    "{titre} isn't set up correctly. Ask an admin to set it up again.",
    ({ titre }) =>
      `L'application ${titre} est mal configurée. Demandez à un administrateur de refaire sa configuration.`,
  ],
  [
    "{titre} is missing its key, so this can't be done. Ask an admin to add it again.",
    ({ titre }) =>
      `La clé de l'application ${titre} manque. Demandez à un administrateur de l'ajouter de nouveau.`,
  ],
  [
    "{titre} needs Microsoft sign-in, and it isn't set up. Ask an admin to set it up.",
    ({ titre }) =>
      `${titre} passe par la connexion Microsoft, qui n'est pas configurée. Demandez à un administrateur de la configurer.`,
  ],
  [
    "You no longer have access to {produit}, so {titre} wasn't used.",
    ({ produit, titre }) =>
      `Vous n'avez plus accès à ${produit} : l'application ${titre} n'a pas été utilisée.`,
  ],
  [
    "{titre} uses your Microsoft account, and {produit} doesn't have your Microsoft sign-in. Sign in to {p2} with Microsoft in the browser once, then ask again.",
    ({ titre, produit }) =>
      `${titre} utilise votre compte Microsoft, que ${produit} n'a pas encore. Connectez-vous une fois à ${produit} avec Microsoft dans le navigateur, puis redemandez.`,
  ],
  [
    "Your Microsoft sign-in has expired, so {titre} wasn't used. Sign in with Microsoft again and ask again.",
    ({ titre }) =>
      `Votre connexion Microsoft a expiré : l'application ${titre} n'a pas été utilisée. Connectez-vous de nouveau avec Microsoft, puis redemandez.`,
  ],
  [
    "An admin hasn't given {produit} access to {titre} in Microsoft Entra. Ask an admin to grant it.",
    ({ produit, titre }) =>
      `Aucun administrateur n'a donné à ${produit} l'accès à ${titre} dans Microsoft Entra. Demandez-le à un administrateur.`,
  ],
  [
    "{produit} doesn't have consent for its own API in Microsoft Entra, so it can't reach {titre} as you. Ask an admin to grant it.",
    ({ produit, titre }) =>
      `Il manque à ${produit} un consentement dans Microsoft Entra pour atteindre ${titre} en votre nom. Demandez-le à un administrateur.`,
  ],
  [
    "{produit} isn't set up in Microsoft Entra to reach {titre} as you. Ask an admin to expose {p2}'s API there.",
    ({ produit, titre }) =>
      `${produit} n'est pas configuré dans Microsoft Entra pour atteindre ${titre} en votre nom. Prévenez un administrateur.`,
  ],
  [
    "Microsoft's sign-in service is unavailable right now, so {titre} wasn't used. Your Microsoft sign-in is unchanged: ask again in a few minutes, or ask an admin if it keeps happening. Signing in again would not help.",
    ({ titre }) =>
      `Le service de connexion de Microsoft est indisponible : l'application ${titre} n'a pas été utilisée. Votre connexion n'a pas changé : redemandez dans quelques minutes, et prévenez un administrateur si cela se reproduit. Vous reconnecter n'y changerait rien.`,
  ],
  [
    "Microsoft wouldn't let {produit} reach {titre} as you. Try again, or ask an admin if it keeps happening.",
    ({ produit, titre }) =>
      `Microsoft a refusé que ${produit} atteigne ${titre} en votre nom. Réessayez, et prévenez un administrateur si cela se reproduit.`,
  ],
  [
    "{titre} only works with your own account, so nothing was done.",
    ({ titre }) =>
      `Rien n'a été fait : ${titre} ne fonctionne qu'avec votre propre compte.`,
  ],
  [
    "That {titre} account isn't yours, so nothing was done.",
    ({ titre }) => `Rien n'a été fait : ce compte ${titre} n'est pas le vôtre.`,
  ],
  [
    "{titre} is shared, and {produit} can't check who may use it, so it wasn't called.",
    ({ titre, produit }) =>
      `L'application ${titre} est partagée, et ${produit} ne peut pas vérifier qui y a droit : rien n'a été fait.`,
  ],
  [
    "{titre} changed how it is shared while this call was being checked, so it was not called. Ask again.",
    ({ titre }) =>
      `Le partage de l'application ${titre} a changé pendant la vérification : rien n'a été fait. Redemandez.`,
  ],
  [
    "This Bot has not been given the tool {outil}.",
    ({ outil }) => `Ce collègue IA n'a pas reçu l'outil ${outil}.`,
  ],
  [
    "The tool call was refused because its arguments contain a password or key.",
    () =>
      "Rien n'a été fait : la demande contenait un mot de passe ou une clé.",
  ],
  [
    "The tool call was refused because its arguments could not be inspected safely.",
    () =>
      "Rien n'a été fait : le contenu de la demande n'a pas pu être vérifié.",
  ],
];

const ERREURS: readonly Modele[] = [
  [
    "{app} did not accept this person's sign-in. If they have never opened {a2}, they must sign in to {a3} once; otherwise they reconnect {a4} on Connections.",
    ({ app = "" }) =>
      `${nom(app)} n'a pas reconnu votre connexion. Si vous n'avez jamais ouvert ${nom(app)}, connectez-vous-y une fois. Sinon, reconnectez votre compte dans Connexions.`,
  ],
  [
    "{app} refused this request (403): {detail}. Either the person cannot do this on this {objet}, or the {a2} instance does not open this action to its external API (EXTERNAL_API).",
    ({ app = "", detail }) =>
      `${nom(app)} a refusé cette action (403). Soit vous n'en avez pas le droit sur cet élément, soit votre instance ne l'ouvre pas aux autres applications.${precision(detail)}`,
  ],
  [
    "{app} refused this request (403). Either the person cannot do this on this {objet}, or the {a2} instance does not open this action to its external API (EXTERNAL_API).",
    ({ app = "" }) =>
      `${nom(app)} a refusé cette action (403). Soit vous n'en avez pas le droit sur cet élément, soit votre instance ne l'ouvre pas aux autres applications.`,
  ],
  [
    "Docs has no document with this id that the person can open.",
    () => "Docs n'a aucun document que vous puissiez ouvrir à cette adresse.",
  ],
  [
    "Drive has no item with this id that the person can open.",
    () =>
      "Fichiers n'a aucun élément que vous puissiez ouvrir à cette adresse.",
  ],
  [
    "{app} is limiting requests right now (429).",
    ({ app = "" }) => `${nom(app)} limite les demandes pour le moment (429).`,
  ],
  [
    "{app} is unavailable right now ({statut}), so this read did not go through.",
    ({ app = "", statut }) =>
      `${nom(app)} est indisponible pour le moment (${statut}) : la lecture n'a pas eu lieu.`,
  ],
  [
    "{app} is unavailable right now ({statut}), so this read did not go through. The connection itself is unchanged: ask again in a few minutes, or ask an admin if it keeps happening. Reconnecting would not help. {a2} said: {detail}.",
    ({ app = "", statut, detail }) =>
      `${nom(app)} est indisponible pour le moment (${statut}) : la lecture n'a pas eu lieu. Redemandez dans quelques minutes, sans reconnecter votre compte.${precision(detail)}`,
  ],
  [
    "This document is in the Docs trash (deleted on {jour}): Docs lets nobody read it there, not even its owner. Tell the person: they can restore it from the trash in Docs if they want it read. Do not look for another copy and do not recreate it.",
    ({ jour }) =>
      `Ce document est à la corbeille de Docs depuis le ${jour} : personne ne peut l'y lire. Vous pouvez le restaurer dans Docs.`,
  ],
  [
    "This document is in the Docs trash: Docs lets nobody read it there, not even its owner. Tell the person: they can restore it from the trash in Docs if they want it read. Do not look for another copy and do not recreate it.",
    () =>
      "Ce document est à la corbeille de Docs : personne ne peut l'y lire. Vous pouvez le restaurer dans Docs.",
  ],
  [
    "{app} is not set up on this deployment, so nothing was sent to it.",
    ({ app = "" }) =>
      `Rien n'a été envoyé : ${nom(app)} n'est pas configuré dans ce déploiement.`,
  ],
  [
    "This connection does not point at this deployment's {app}, so nothing was sent.",
    ({ app = "" }) =>
      `Rien n'a été envoyé : cette connexion ne mène pas à l'instance de ${nom(app)} de ce déploiement.`,
  ],
  [
    "No credential was available for this call.",
    () => "Aucun accès n'était disponible pour cette action.",
  ],
  [
    "{app} did not answer in time.",
    ({ app = "" }) => `${nom(app)} n'a pas répondu à temps.`,
  ],
  [
    "{app} did not finish its answer in time.",
    ({ app = "" }) => `${nom(app)} n'a pas fini de répondre à temps.`,
  ],
  [
    "The connection to {app} was lost while reading its answer.",
    ({ app = "" }) =>
      `La connexion à ${nom(app)} a été coupée pendant sa réponse.`,
  ],
  [
    "Microsoft 365 could not be reached, or the connection was lost before its answer.",
    () =>
      "Microsoft 365 est injoignable, ou la connexion a été coupée avant sa réponse.",
  ],
  [
    "{app} could not be reached.",
    ({ app = "" }) => `${nom(app)} est injoignable.`,
  ],
  [
    "{app} could not be reached: {detail}",
    ({ app = "", detail }) =>
      `${nom(app)} est injoignable.${precision(detail)}`,
  ],
  [
    "{app} answered with a redirect ({statut}), which was not followed.",
    ({ app = "", statut }) =>
      `${nom(app)} a renvoyé vers une autre adresse (${statut}), qui n'a pas été suivie.`,
  ],
  [
    "{app} answered with something other than JSON.",
    ({ app = "" }) => `La réponse de ${nom(app)} est illisible.`,
  ],
  [
    "{app} answered with more than {taille} characters, which this deployment does not read.",
    ({ app = "" }) =>
      `La réponse de ${nom(app)} est trop longue pour être lue.`,
  ],
  [
    "{app} refused this request ({statut}).",
    ({ app = "", statut }) => `${nom(app)} a refusé cette demande (${statut}).`,
  ],
  [
    "{app} refused this request ({statut}): {detail}",
    ({ app = "", statut, detail }) =>
      `${nom(app)} a refusé cette demande (${statut}).${precision(detail)}`,
  ],
  ["That tool could not be called.", () => "Cet outil n'a pas pu être appelé."],
  [
    "That tool could not be called: {detail}",
    ({ detail = "" }) => {
      const dit = modeleDuServeur(detail);
      return `Cet outil n'a pas pu être appelé.${dit ? ` ${dit}` : precision(detail)}`;
    },
  ],
  [
    "SearXNG's answer could not be read.",
    () => "La réponse de SearXNG est illisible.",
  ],
  [
    "Drive could not continue the list. {detail} Do not assume a file is absent.",
    ({ detail = "" }) =>
      `Fichiers n'a pas pu donner la suite de la liste. ${modeleDuServeur(detail) ?? detail}`,
  ],
  [
    "The connection to Drive was lost while reading the file.",
    () => "La connexion à Fichiers a été coupée pendant la lecture du fichier.",
  ],
  [
    "Microsoft 365 answered with something other than a message.",
    () => "La réponse de Microsoft 365 est illisible.",
  ],
  [
    "The vendor's sign-in service did not answer in time, so this access was not renewed.",
    () =>
      "Le service de connexion de l'application n'a pas répondu à temps : votre accès n'a pas été renouvelé.",
  ],
  [
    "The vendor's sign-in service could not be reached, so this access was not renewed.",
    () =>
      "Le service de connexion de l'application est injoignable : votre accès n'a pas été renouvelé.",
  ],
  [
    "The vendor's sign-in service is limiting requests right now ({statut}), so this access was not renewed.",
    ({ statut }) =>
      `Le service de connexion de l'application limite les demandes pour le moment (${statut}) : votre accès n'a pas été renouvelé.`,
  ],
  [
    "The vendor's sign-in service is unavailable right now ({statut}), so this access was not renewed.",
    ({ statut }) =>
      `Le service de connexion de l'application est indisponible pour le moment (${statut}) : votre accès n'a pas été renouvelé.`,
  ],
  [
    "The vendor would not renew this access ({statut}).",
    ({ statut }) =>
      `L'application a refusé de renouveler votre accès (${statut}).`,
  ],
  [
    "The vendor would not renew this access ({statut}). ({code})",
    ({ statut, code }) =>
      `L'application a refusé de renouveler votre accès (${statut}, ${code}).`,
  ],
];

const TACHES: readonly Modele[] = [
  ["the routine is paused", () => "La tâche est désactivée."],
  ["the channel is gone", () => "La conversation n'existe plus."],
  [
    "The Bot is paused, so it did not run.",
    () => "Le collègue IA est en pause : la tâche ne s'est pas exécutée.",
  ],
  [
    "The turn was stopped, so the routine did not finish.",
    () => "La tâche a été arrêtée avant la fin.",
  ],
  [
    "The turn reached its time limit and was stopped, so the routine did not finish.",
    () =>
      "La tâche a atteint sa durée maximale : elle a été arrêtée avant la fin.",
  ],
  [
    "The turn finished without saying anything.",
    () => "Le collègue IA a terminé sans rien répondre.",
  ],
  [
    "Its owner's access was removed, so {passage} did not run.",
    () =>
      "L'accès de la personne a été retiré : la tâche ne s'est pas exécutée.",
  ],
  [
    "Its owner has no role on this deployment any more, so {passage} did not run.",
    () =>
      "La personne n'a plus de rôle dans ce déploiement : la tâche ne s'est pas exécutée.",
  ],
  [
    "Its owner's access could not be checked, so {passage} did not run.",
    () =>
      "L'accès de la personne n'a pas pu être vérifié : la tâche ne s'est pas exécutée.",
  ],
  [
    "This action is waiting for your approval.",
    () => "Cette action attend votre validation.",
  ],
  [
    "This action requires approval.",
    () => "Cette action attend une validation.",
  ],
  [
    "This needs you: {raison} Do it yourself, then mark it done on the Bot's page in {produit}.",
    // La raison est en anglais. La carte de l'action la dit déjà en français.
    ({ produit }) =>
      `Cette action vous revient. Faites-la vous-même, puis marquez-la comme faite sur la page du collègue IA dans ${produit}.`,
  ],
  [
    "Waiting for the person to sign in to {site} in a private form.",
    ({ site }) =>
      `J'attends que vous vous connectiez à ${site} dans le formulaire privé.`,
  ],
  [
    "This routine has failed ten times in a row, so I have switched it off. Ask me to turn it back on when whatever it needs is working.",
    () =>
      "Cette tâche a échoué dix fois de suite : je l'ai désactivée. Demandez-moi de la réactiver quand ce qui lui manque fonctionnera.",
  ],
];

/**
 * Ce que le serveur ajoute à la panne d'un service de connexion, et à elle seule : après une autre
 * phrase, « Cause: » ou « Code: » vient de l'application, et se lit tel quel.
 */
const SUITES_DU_SERVICE: readonly Modele[] = [
  ["Cause: {detail}", ({ detail }) => precision(detail).trim()],
  ["Code: {code}.", ({ code }) => `Code : ${code}.`],
];
const PANNE_DU_SERVICE =
  "The vendor's sign-in service [^\\n]*?Reconnecting would not help\\.";

/** Une phrase ajoutée à la fin d'une autre, pour dire la suite. */
const SUITES: readonly Modele[] = [
  [
    "The connection itself is unchanged: ask again in a few minutes, or ask an admin if it keeps happening. Reconnecting would not help.",
    () =>
      "Redemandez dans quelques minutes, sans reconnecter votre compte. Prévenez un administrateur si cela se reproduit.",
  ],
  [
    "Wait about a minute before trying again; nothing was retried.",
    () => "Attendez une minute environ avant de redemander.",
  ],
  [
    "Wait {secondes} s before trying again; nothing was retried.",
    ({ secondes }) => `Attendez ${secondes} s avant de redemander.`,
  ],
  [
    "The draft may have been saved all the same. Do not create it again: ask the person to check their Outlook Drafts folder first.",
    () =>
      "Le brouillon a peut-être été enregistré quand même : vérifiez d'abord vos brouillons dans Outlook.",
  ],
  [
    "The event may have been created all the same, and Outlook may already have sent the invitation to its attendees. Do not create it again: read the calendar over this time with list_events, and tell the person, before any new attempt.",
    () =>
      "L'événement a peut-être été créé quand même, et l'invitation envoyée : vérifiez d'abord votre agenda Outlook.",
  ],
];

/** Ce que le collègue IA écrit au premier échec d'une tâche, suivi de la raison. */
export const ECHEC_DE_TACHE = "This routine failed: ";

/** Ce que peut contenir un trou. Un nom, un statut ou une adresse tiennent sur une ligne. */
const FORMES: Record<string, string> = {
  app: "(Docs|Drive|Microsoft 365|Google Drive|Albert|SearXNG)",
  statut: "(\\d{3}(?:, \\w{1,63})?)",
  secondes: "(\\d+)",
  taille: "(\\d+)",
  jour: "(\\d{4}-\\d{2}-\\d{2})",
  objet: "(document|item)",
  passage: "(the routine)",
};
const echapper = (texte: string) =>
  texte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `debut` : ce qui peut précéder la phrase. Sans lui, elle est seule. */
function compiler([anglais, francais]: Modele, debut?: string) {
  const trous: string[] = [];
  const motif = anglais
    .split(/\{(\w+)\}/)
    .map((morceau, index) => {
      if (index % 2 === 0) return echapper(morceau);
      trous.push(morceau);
      return FORMES[morceau] ?? "([^\\n]{1,1000}?)";
    })
    .join("");
  return {
    trous,
    francais,
    forme: new RegExp(debut ? `^(${debut}) ${motif}$` : `^${motif}$`),
  };
}
const PHRASES = [...REFUS_DE_COMPTE, ...ERREURS, ...TACHES].map((modele) =>
  compiler(modele),
);
const FINS = [
  ...SUITES_DU_SERVICE.map((modele) => compiler(modele, PANNE_DU_SERVICE)),
  ...SUITES.map((modele) => compiler(modele, "[^\\n]*\\S")),
];

const remplir = (trous: readonly string[], valeurs: readonly string[]) =>
  Object.fromEntries(trous.map((trou, i) => [trou, valeurs[i] ?? ""]));

/** La phrase en français, ou undefined quand une partie n'en est pas reconnue. */
export function modeleDuServeur(texte: string): string | undefined {
  const lu = texte.trim();
  // Les suites d'abord : le détail d'une erreur les avalerait.
  for (const { forme, trous, francais } of FINS) {
    const trouve = forme.exec(lu);
    const debut = trouve?.[1] && modeleDuServeur(trouve[1]);
    if (trouve && debut)
      return `${debut} ${francais(remplir(trous, trouve.slice(2)))}`;
  }
  for (const { forme, trous, francais } of PHRASES) {
    const trouve = forme.exec(lu);
    if (trouve) return francais(remplir(trous, trouve.slice(1)));
  }
  return undefined;
}

/** Chaque phrase anglaise, pour l'essai qui la cherche dans le code du serveur. */
export const PHRASES_ANGLAISES: readonly string[] = [
  ...[
    ...REFUS_DE_COMPTE,
    ...ERREURS,
    ...TACHES,
    ...SUITES_DU_SERVICE,
    ...SUITES,
  ].map(([anglais]) => anglais),
  ECHEC_DE_TACHE,
];
