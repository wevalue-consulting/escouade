// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la trace obligatoire (#549, décision du 10 décembre 2026) : un changement et sa trace
 * s'écrivent dans la même transaction, et les gestes d'arrêt se font même quand le registre est en
 * panne. Un mutant au moins par classement :
 *
 * - **changement** : l'inscription sur la transaction du changement, le refus du registre qui la
 *   défait, la réponse 503 `audit.write_failed`, et la trace d'un changement par magasin (créer un
 *   collègue IA, le reprendre, le réinitialiser, rendre l'accès par l'annuaire) ;
 * - **geste d'arrêt** : la pause, la suppression d'un collègue IA, la désactivation d'une routine
 *   (aussi par une modification, l'outil `update_routine`) et le retrait de l'accès des autres à un
 *   collègue IA public (le rendre privé) se font sans attendre le registre ;
 * - **refus** : un refus reste un refus quand sa ligne ne s'écrit pas ;
 * - **évènement extérieur** : un évènement qui lance le travail d'un collègue IA est rangé avec sa
 *   trace, ou pas du tout ;
 * - **relais** : le passage du travail d'un collègue IA à un autre (`agent.handoff_offered`, question
 *   6 tranchée par Yacine) est mis en file avec sa trace, ou pas du tout ;
 * - **journal** : une ligne d'échec d'écriture au registre ne recopie ni la requête ni ses valeurs,
 *   ni par son texte, ni en recevant l'erreur brute ;
 * - **refus partiel** : un arrêt fait puis le reste refusé se dit tel quel, et l'écran le montre ;
 * - **administration** (#909) : ouvrir une permission, retirer l'interrupteur d'un rôle, un lot
 *   qui ouvre, un réglage, une politique réseau posée ou retirée sont des changements, écrits avec
 *   leur trace ; fermer une permission, retirer l'accord d'un groupe, un lot qui ne fait que
 *   fermer, rendre l'authentification unique obligatoire sont des gestes d'arrêt ;
 * - **journal, lecture** (#909) : la lecture du code voit une erreur brute qui suit une écriture
 *   dans la transaction d'un changement (`inscrire`, `inscription(`), son refus
 *   (`journaliserLeRefus(`), et une erreur brute sous le nom que son `catch` lui donne.
 * - **journal, en entier** (#984) : dans l'administration, l'authentification, l'identité et les
 *   personnes, aucune ligne du journal ne recopie la requête ni ses valeurs, qu'elle suive une
 *   écriture au registre ou non : le retrait par l'annuaire (`offboard-retire-failed`), l'arrêt de
 *   ses ordinateurs, la lecture des réglages, la porte des permissions, la date d'une connexion.
 * - **personnes et identité** (#909, deuxième lot) : nommer une personne administratrice, lui
 *   retirer ce rôle et lui rendre l'accès sont des changements, écrits avec leur trace, après eux ;
 *   la retirer avec ses comptes reliés, retirer un fournisseur d'identité (par l'écran comme par la
 *   bibliothèque) et délier son propre compte sont des gestes d'arrêt ; les lignes manquées du
 *   retrait d'une personne sont comptées à l'administrateur (`notRecorded`).
 * - **Recorders** (#909, troisième lot) : connecter un Recorder, avec la connexion qu'il remplace,
 *   est un changement, écrit avec sa trace sur la transaction de la connexion, et un refus répond
 *   503 ; finir une connexion (la déconnecter, la fin de la connexion de la personne à OpenBot, le
 *   balayage des connexions arrivées au bout) est un geste d'arrêt, ses lignes manquées comptées
 *   jusqu'au retrait de la personne (`notRecorded`). Le refus de la connexion du navigateur d'une
 *   personne (`browser/routes.ts`) est tenu, depuis le quatrième lot, par la suite de l'ordinateur.
 * - **ordinateur** (#909, quatrième lot) : effacer son navigateur ou celui d'un collègue IA, arrêter
 *   un ordinateur, le remettre à zéro (par la personne ou depuis la liste), retirer un dossier et
 *   arrêter l'accès aux dossiers sont des gestes d'arrêt : faits même registre en panne, ils finissent
 *   la connexion du Recorder du navigateur effacé et effacent les captures des pages, et chaque
 *   réponse compte ses lignes manquées (`notRecorded`). Donner un dossier à un collègue IA est un
 *   changement : refusé par le registre, il est retiré, et la route répond 503. Les routes des
 *   dossiers ne sont plus montées depuis #181 : leurs mutants tiennent leur code, qui reste jusqu'au
 *   retrait du bureau.
 * - **clés d'accès et consignes** (#909, cinquième lot) : poser une clé d'accès, la remplacer (par
 *   la route qui la pose ou par sa rotation), enregistrer ou effacer ses consignes sont des
 *   changements, écrits avec leur trace sur leur transaction, après eux, et un refus du registre
 *   répond 503 ; une rotation que le coffre refuse reste un refus (404, 409) quand sa ligne ne
 *   s'écrit pas, et un refus du registre ne s'inscrit pas comme une rotation refusée par le coffre.
 * - **composants** (#909, sixième lot) : accorder un composant à un collègue IA, lui donner une
 *   fonction de données, le publier, enregistrer son brouillon, son arrivée par le catalogue, la
 *   description qui suit la version, les fonctions que l'édition personnelle donne, enregistrer et
 *   publier un composant du Banc d'essai sont des changements, écrits avec leur trace sur leur
 *   transaction, après eux, et un refus du registre répond 503 ; le retirer à un collègue IA, lui
 *   retirer une fonction, le dépublier, supprimer un composant du Banc d'essai sont des gestes
 *   d'arrêt, leur ligne manquée comptée (`notRecorded`) ; un emploi (choix du pilotage) : un refus
 *   reste un refus, dans un tour sans navigateur aussi, une lecture échouée reste un 502, une lecture
 *   réussie ne rend pas ses données sans sa ligne, et ce refus du registre ne s'inscrit pas comme une
 *   lecture échouée.
 * - **mots de passe** (#909, septième lot) : une demande de connexion, enregistrer un identifiant et
 *   donner un accord sont des changements, écrits avec leur trace sur leur transaction ; un refus du
 *   registre rend la réservation de l'accord et répond 503 (la connexion faite, la phrase le dit) ;
 *   retirer un accord, supprimer un identifiant, annuler une demande, suspendre un accord sont des
 *   gestes d'arrêt, leurs lignes manquées comptées ; une connexion faite et un échec sur l'ordinateur
 *   sont des constats, au mieux.
 * - **catalogue, liaison, réinitialisation, sorties** (#909, septième lot) : installer ou mettre à
 *   jour une fiche, refusé par le registre, répond 503 ; les arrivées s'écrivent sur la transaction
 *   de l'installation. Le code de liaison d'une messagerie, et la vérification par SMS, se dépensent
 *   dans la transaction du lien, et un refus du registre les laisse valables (un autre refus dépense
 *   le code, comme avant). La réinitialisation supprime les conversations dans la transaction de sa
 *   trace, sauf celles en lecture seule, ne compte que celles-là, puis purge leurs sous-fils. Les
 *   sorties du registre n'entendent une ligne d'une transaction qu'après sa validation, jamais si
 *   elle (ou son point de sauvegarde) est défaite. Une lecture échouée d'un composant ne laisse au
 *   registre que sa classe et son code, et le Banc d'essai répond 409 à une publication refusée.
 * - **prise en main** (#909, huitième lot, arbitrage du pilote du 16/12) : rendre la main au
 *   collègue IA et lui donner un secret sont des changements, leur ligne écrite d'abord sur une
 *   transaction validée seulement si l'ordinateur l'a fait (sur un registre sans base aussi, avant
 *   l'appel), et un refus du registre répond 503 sans appeler l'ordinateur ; la ligne d'un secret
 *   n'en dit que la longueur. Demander de l'aide, l'annuler et demander un secret sont des constats,
 *   au mieux.
 * - **prise en main, règles d'équipe** (#909, neuvième lot, arbitrage du pilote du 16/12, suite) :
 *   prendre la main est un changement de la même façon, sa ligne écrite avant l'appel avec la raison
 *   de la demande, lue d'abord (une lecture qui échoue laisse la prise se faire). Une fiche du
 *   catalogue qui pose des règles d'équipe, ou une mise à jour qui en révoque, refusée par le
 *   registre, répond 503 ; supprimer un collègue IA installé par une fiche révoque ses règles même
 *   registre en panne, leur ligne au mieux sur un point de sauvegarde.
 * - **validations** (#909, dixième lot) : relâcher un réglage de la personne ou de l'équipe (un
 *   champ qui ouvre suffit, avec ce qu'il ferme en même temps ; rendre comme couper les règles
 *   personnelles des membres ouvre), poser une règle, la modifier, révoquer une règle d'équipe qui
 *   demande, laisse la main ou n'autorise que ce qui est demandé sont des changements, écrits avec
 *   leur trace sur leur transaction, et un refus du registre répond 503, l'interrupteur de la
 *   vigilance compris ; ne faire que fermer un réglage, resserrer une règle sans changer ce qu'elle
 *   vise, révoquer une règle d'équipe qui autorise et retirer un accord donné pour une conversation
 *   sont des gestes d'arrêt, leur ligne manquée comptée ; une demande retirée garde sa ligne au
 *   mieux ; les règles d'équipe depuis une phrase et les consignes de la relecture répondent 503.
 * - **décisions** (#909, onzième lot) : autoriser une demande et dire « Je l'ai fait moi-même » sont
 *   des changements, écrits avec leur trace sur leur transaction, et un refus du registre répond 503,
 *   la demande encore en attente ; l'écran le dit sans retirer la carte, la messagerie aussi. Refuser
 *   est un geste d'arrêt, ses deux lignes manquées comptées. Révoquer une de ses règles suit la même
 *   coupure que celles de l'équipe, sa portée masquée. Une demande retirée dès son ouverture arrête
 *   le collègue IA consulté même quand le registre refuse sa ligne ; une carte Grist remplacée l'est
 *   avec la sienne, ou pas du tout.
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-trace-obligatoire.ts        # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-trace-obligatoire.ts 1 4    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Sans
 * `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non mesurés,
 * et le script sort en erreur.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const INTEGRATION = "server/tests/trace-obligatoire.integration.test.ts";
const UNITAIRE = "server/tests/trace-obligatoire.test.ts";
const COLLEGUES = "server/tests/bot-lifecycle-audit.test.ts";
const CYCLE = "server/tests/bot-lifecycle-routes.test.ts";
const DECLENCHEURS = "server/tests/responsibility-triggers.test.ts";
const JOURNAL = "server/tests/journal-sans-requete.test.ts";
const GROUPES = "server/tests/group-conversations.integration.test.ts";
const ECRAN_DU_COLLEGUE = "app/tests/bot-rename-conversations.test.ts";
const ADMINISTRATION =
  "server/tests/trace-obligatoire-administration.integration.test.ts";
const PERSONNES =
  "server/tests/trace-obligatoire-personnes.integration.test.ts";
const RETRAIT_DES_LIENS = "server/tests/identity-retire.integration.test.ts";
const FOURNISSEURS = "server/tests/identity-provider-audit.test.ts";
const RECORDERS =
  "server/tests/trace-obligatoire-recorders.integration.test.ts";
const NAVIGATEUR_DU_COLLEGUE_TESTS =
  "server/tests/bot-browser-routes.integration.test.ts";
const ORDINATEUR =
  "server/tests/trace-obligatoire-ordinateur.integration.test.ts";
const CLES = "server/tests/trace-obligatoire-cles.integration.test.ts";
const COFFRE_TESTS = "server/tests/credentials.test.ts";
const CONSIGNES_ROUTES = "server/tests/settings-instructions-routes.test.ts";
const COMPOSANTS =
  "server/tests/trace-obligatoire-composants.integration.test.ts";
const MOTS_DE_PASSE =
  "server/tests/trace-obligatoire-mots-de-passe.integration.test.ts";
const CAS_NOMMES =
  "server/tests/trace-obligatoire-cas-nommes.integration.test.ts";
const PRISE_EN_MAIN =
  "server/tests/trace-obligatoire-prise-en-main.integration.test.ts";
const VALIDATIONS_TESTS =
  "server/tests/trace-obligatoire-validations.integration.test.ts";
const DECISIONS_TESTS =
  "server/tests/trace-obligatoire-decisions.integration.test.ts";
const LIVRAISON = "server/tests/delivery-routes.test.ts";
const CARTE_SANS_TRACE = "app/tests/decision-refusee-sans-trace.test.tsx";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([
  INTEGRATION,
  GROUPES,
  ADMINISTRATION,
  PERSONNES,
  RETRAIT_DES_LIENS,
  RECORDERS,
  NAVIGATEUR_DU_COLLEGUE_TESTS,
  ORDINATEUR,
  CLES,
  COFFRE_TESTS,
  COMPOSANTS,
  MOTS_DE_PASSE,
  CAS_NOMMES,
  PRISE_EN_MAIN,
  VALIDATIONS_TESTS,
  DECISIONS_TESTS,
]);

// Les fichiers mutés.
const TRACE = "server/src/trace-obligatoire.ts";
const PROFILS = "server/src/agents/profile-store.ts";
const CYCLE_DE_VIE = "server/src/agents/lifecycle.ts";
const REINITIALISER = "server/src/agents/lifecycle-reset.ts";
const ROUTES_CYCLE = "server/src/agents/lifecycle-routes.ts";
const ROUTES_COLLEGUES = "server/src/agents/routes.ts";
const CONTROLES = "server/src/admin/controls.ts";
const SCIM = "server/src/auth/scim.ts";
const DECLENCHEMENT = "server/src/responsibilities/trigger-routes.ts";
const EVENEMENTS = "server/src/responsibilities/store.ts";
const BUREAU_DES_RELAIS = "server/src/agents/handoff.ts";
const OUTIL_DE_RELAIS = "server/src/agents/handoff-tool.ts";
const FILE = "server/src/work/queue.ts";
const GROUPE = "server/src/channels/group.ts";
const CONNEXION = "server/src/auth/index.ts";
const TOUR_ARRETE = "server/src/agents/tour-arrete.ts";
const OPENTAG = "server/src/delivery/opentag-agent.ts";
const DEMARRAGE = "server/src/index.ts";
const COLLEGUES_EXTERNES = "server/src/agents/runtime-agents.ts";
const MUTATIONS_DU_COLLEGUE = "app/src/lib/agents/mutations.ts";
const REGLAGES = "server/src/admin/settings-store.ts";
const ROUTES_ADMIN = "server/src/admin/routes.ts";
const LOT_DE_PERMISSIONS = "server/src/admin/capability-translate.ts";
const CAPACITES = "server/src/admin/capabilities.ts";
const ROUTINES_ROUTES = "server/src/routines/routes.ts";
const PORTE = "server/src/admin/gate.ts";
const ENTRA = "server/src/auth/entra.ts";
const ROLES = "server/src/auth/roles.ts";
const MAGASIN_DES_PERSONNES = "server/src/people/store.ts";
const APP = "server/src/app.ts";
const LIENS = "server/src/identity/routes.ts";
const RETRAIT_DES_LIENS_SOURCE = "server/src/identity/retire.ts";
const CONNEXIONS_DU_RECORDER = "server/src/recorder/connections.ts";
const SORTIE_DES_RECORDERS = "server/src/recorder/sign-out.ts";
const ROUTES_DU_RECORDER = "server/src/recorder/routes.ts";
const NAVIGATEUR_DU_COLLEGUE = "server/src/browser/bot-browser.ts";
const NAVIGATEUR_DE_LA_PERSONNE = "server/src/browser/routes.ts";
const PASSERELLE = "server/src/computer/gateway.ts";
const DOSSIERS_DE_L_ORDINATEUR = "server/src/host-access/routes.ts";
const COFFRE = "server/src/credentials.ts";
const CONSIGNES = "server/src/user-instructions.ts";
const MAGASIN_DES_COMPOSANTS = "server/src/components/store.ts";
const ROUTES_DES_COMPOSANTS = "server/src/components/routes.ts";
const BANC_D_ESSAI = "server/src/components/sandboxed.ts";
const ROUTES_DU_BANC_D_ESSAI = "server/src/components/sandboxed-routes.ts";
const SANS_NAVIGATEUR = "server/src/components/headless.ts";
const MAGASIN_DES_MOTS_DE_PASSE = "server/src/passwords/store.ts";
const MOTS_DE_PASSE_SERVICE = "server/src/passwords/service.ts";
const ROUTES_DES_MOTS_DE_PASSE = "server/src/passwords/routes.ts";
const ROUTES_DU_CATALOGUE = "server/src/catalogue/routes.ts";
const INSTALLATION = "server/src/catalogue/installation.ts";
const MISE_A_JOUR = "server/src/catalogue/mise-a-jour.ts";
const LIENS_DE_MESSAGERIE = "server/src/delivery/store.ts";
const ROUTES_DES_LIENS = "server/src/delivery/routes.ts";
const REGISTRE = "server/src/audit.ts";
const APRES_VALIDATION = "server/src/db/apres-validation.ts";
const ECHECS_DE_REQUETE = "server/src/db/query-failure.ts";
const ROUTES_DES_CONVERSATIONS = "server/src/channels/routes.ts";
const ROUTES_DES_ORDINATEURS = "server/src/computer/routes.ts";
const VALIDATIONS = "server/src/approvals/store.ts";
const SERVICE_DES_VALIDATIONS = "server/src/approvals/service.ts";
const ROUTES_DES_VALIDATIONS = "server/src/approvals/routes.ts";
const REGLES_EN_PHRASE = "server/src/approvals/rule-translate.ts";
const CONSIGNES_DU_RELECTEUR = "server/src/approvals/reviewer-guidance.ts";
const RETRAIT_DU_CATALOGUE = "server/src/catalogue/retrait.ts";
const VALIDATIONS_A_L_ECRAN = "app/src/lib/approvals.ts";
const CARTE_DE_LA_CONVERSATION =
  "app/src/components/approvals/inline-approval.tsx";
const CLIENT_DE_L_ECRAN = "app/src/lib/client.ts";

/** Le passage qui écrit au journal une ligne manquée, dans les deux fichiers de routes. */
const AU_MIEUX =
  '    } catch (error) {\n      console.error(\n        JSON.stringify({\n          type: "bot-audit-write-failed",';
const AU_MIEUX_ATTEND =
  '    } catch (error) {\n      if (error) throw error;\n      console.error(\n        JSON.stringify({\n          type: "bot-audit-write-failed",';

const MUTANTS: Mutant[] = [
  // Changement : l'inscription.
  {
    name: "la trace s'écrit à côté de la transaction du changement, pas dedans",
    group: "changement",
    file: TRACE,
    from: "    const registre = auditStore.dans\n      ? auditStore.dans(transaction)\n      : auditStore;",
    to: "    const registre = auditStore;",
    suites: [UNITAIRE, INTEGRATION],
  },
  {
    name: "un refus du registre est avalé, et le changement se fait sans trace",
    group: "changement",
    file: TRACE,
    from: "      throw new TraceRefuseeError(event.eventType, error);",
    to: "      void error;",
    suites: [UNITAIRE, INTEGRATION],
  },
  {
    name: "un changement refusé faute de trace répond 500, sans code",
    group: "changement",
    file: TRACE,
    from: '  return context.json(personError("audit.write_failed"), 503);',
    to: '  return context.json({ error: "Internal error" }, 500);',
    suites: [UNITAIRE, COLLEGUES],
  },
  // Changement : chaque magasin écrit la trace dans sa transaction.
  {
    name: "créer un collègue IA n'écrit pas sa trace",
    group: "changement",
    file: PROFILS,
    from: "        await inscrire?.(transaction, profile);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "reprendre un collègue IA s'écrit hors de la transaction de sa trace",
    group: "changement",
    file: CYCLE_DE_VIE,
    from: "        await upsert(ownerUserId, agentId, { pausedAt: null }, transaction);",
    to: "        await upsert(ownerUserId, agentId, { pausedAt: null });",
    suites: [INTEGRATION],
  },
  {
    name: "réinitialiser un collègue IA n'écrit pas sa trace",
    group: "changement",
    file: REINITIALISER,
    from: "        await inscrire?.(transaction, plan);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "l'annuaire rend l'accès hors de la transaction de sa trace",
    group: "changement",
    file: SCIM,
    from: "      await transaction\n        .delete(revokedAccess)",
    to: "      await deps.database\n        .delete(revokedAccess)",
    suites: [INTEGRATION],
  },
  // Geste d'arrêt.
  {
    name: "la pause attend le registre : un registre en panne empêche d'arrêter un collègue IA",
    group: "geste d'arrêt",
    file: ROUTES_CYCLE,
    from: AU_MIEUX,
    to: AU_MIEUX_ATTEND,
    suites: [CYCLE, INTEGRATION],
  },
  {
    name: "supprimer un collègue IA, et un refus, attendent le registre",
    group: "geste d'arrêt",
    file: ROUTES_COLLEGUES,
    from: AU_MIEUX,
    to: AU_MIEUX_ATTEND,
    suites: [COLLEGUES, INTEGRATION],
  },
  {
    name: "désactiver une routine attend le registre",
    group: "geste d'arrêt",
    file: CONTROLES,
    from: "    await setEnabled(ownerUserId, id, false);\n    await stop(event);",
    to: "    await setEnabled(\n      ownerUserId,\n      id,\n      false,\n      inscription(auditStore, () => event),\n    );",
    suites: [INTEGRATION],
  },
  // Geste d'arrêt dans une modification générique (#549, revue de la PR 908).
  {
    name: "désactiver une routine par l'outil update_routine attend le registre",
    group: "geste d'arrêt",
    file: CONTROLES,
    from: "    if (patch.enabled !== false) return modifier(ownerUserId, id, patch);",
    to: "    return modifier(ownerUserId, id, patch);",
    suites: [INTEGRATION],
  },
  {
    name: "désactiver et modifier dans le même appel : le reste est perdu sans rien dire",
    group: "changement",
    file: CONTROLES,
    from: "    if (Object.keys(reste).length === 0) return desactivee;\n    try {",
    to: "    if (Object.keys(reste).length >= 0) return desactivee;\n    try {",
    suites: [INTEGRATION],
  },
  {
    name: "rendre privé un collègue IA public attend le registre",
    group: "geste d'arrêt",
    file: ROUTES_COLLEGUES,
    from: '      if (parsed.value.visibility === "private") {',
    to: '      if (parsed.value.visibility === ("never" as string)) {',
    suites: [INTEGRATION],
  },
  {
    name: "rendre privé et changer autre chose : le reste passe sans sa trace",
    group: "changement",
    file: ROUTES_COLLEGUES,
    from: "          if (seulementRenduPrive(parsed.value, before))",
    to: "          if (seulementRenduPrive(parsed.value, before) || before)",
    suites: [INTEGRATION],
  },
  // Refus.
  {
    name: "un refus dont la ligne ne s'écrit pas devient une panne du serveur",
    group: "refus",
    file: ROUTES_COLLEGUES,
    from: '    await record(context, "bot.isolation_refused", agentId, {',
    to: '    await inscription(auditStore, () =>\n      ligne(context, "bot.isolation_refused", agentId),\n    )({} as never, undefined);\n    await record(context, "bot.isolation_refused", agentId, {',
    suites: [COLLEGUES],
  },
  // Évènement extérieur.
  {
    name: "un évènement extérieur est rangé et lancé sans sa trace",
    group: "évènement extérieur",
    file: DECLENCHEMENT,
    from: "    inscription<ResponsibilityEventResult>(deps.auditStore, (ingested) => ({",
    to: "    inscription<ResponsibilityEventResult>(undefined, (ingested) => ({",
    suites: [DECLENCHEURS],
  },
  {
    name: "le magasin range l'évènement sans écrire sa trace",
    group: "évènement extérieur",
    file: EVENEMENTS,
    from: "        await inscrire?.(transaction, result);\n",
    to: "",
    suites: [INTEGRATION],
  },
  // Relais (question 6).
  {
    name: "le relais est mis en file sans sa trace",
    group: "relais",
    file: BUREAU_DES_RELAIS,
    from: "        inscrire: inscription(auditStore, offeredRow),",
    to: "        inscrire: inscription(undefined, offeredRow),",
    suites: [INTEGRATION],
  },
  {
    name: "la file met le travail en file sans écrire sa trace",
    group: "relais",
    file: FILE,
    from: "          await inscrire?.(transaction, undefined);\n",
    to: "",
    suites: [INTEGRATION],
  },
  {
    name: "un relais refusé faute de trace fait tomber le tour du collègue IA",
    group: "relais",
    file: OUTIL_DE_RELAIS,
    from: "          if (sansTrace)\n            return",
    to: "          if (sansTrace && !sansTrace)\n            return",
    suites: [INTEGRATION],
  },
  {
    name: "le relais d'un groupe est mis en file sans sa trace",
    group: "relais",
    file: GROUPE,
    from: "          inscrire: inscription(deps.auditStore, () => ({",
    to: "          inscrire: inscription(undefined, () => ({",
    suites: [GROUPES],
  },
  // Journal.
  {
    name: "le retrait par l'annuaire recopie la requête au journal (l'adresse retirée)",
    group: "journal",
    file: SCIM,
    from: '            type: "scim-offboard-failed",\n            // Escouade (#549) : la raison, sans la requête ni ses valeurs (l\'adresse retirée).\n            error: reasonWithoutStatement(error),',
    to: '            type: "scim-offboard-failed",\n            error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la connexion recopie la requête au journal",
    group: "journal",
    file: CONNEXION,
    from: "        // Escouade (#549) : la raison, sans la requête ni ses valeurs (l'adresse de la personne).\n        error: reasonWithoutStatement(error),",
    to: "        error: String(error),",
    suites: [JOURNAL],
  },
  {
    name: "le tour arrêté recopie le message de l'erreur au journal",
    group: "journal",
    file: TOUR_ARRETE,
    from: "        error: reasonWithoutStatement(failure),",
    to: "        error: failure instanceof Error ? failure.message : String(failure),",
    suites: [JOURNAL],
  },
  {
    name: "un évènement Slack refusé recopie la requête au journal",
    group: "journal",
    file: OPENTAG,
    from: "            ? reasonWithoutStatement(error).slice(0, 200)",
    to: "            ? error.message.slice(0, 200)",
    suites: [JOURNAL],
  },
  {
    name: "un appel refusé vers un agent externe passe l'erreur brute au journal",
    group: "journal",
    file: DEMARRAGE,
    from: '        "Could not record a refused agent dial.",\n        reasonWithoutStatement(error),',
    to: '        "Could not record a refused agent dial.",\n        error,',
    suites: [JOURNAL],
  },
  {
    name: "un collègue IA externe refusé passe l'erreur brute au journal",
    group: "journal",
    file: COLLEGUES_EXTERNES,
    from: '        "Could not record a refused external Bot run.",\n        reasonWithoutStatement(error),',
    to: '        "Could not record a refused external Bot run.",\n        error,',
    suites: [JOURNAL],
  },
  {
    name: "le journal des actions recopie la requête au journal",
    group: "journal",
    file: CONTROLES,
    from: '              type: "action-record-failed",\n              error: reasonWithoutStatement(error),',
    to: '              type: "action-record-failed",\n              error: String(error),',
    suites: [JOURNAL],
  },
  // Refus partiel : ce qui est fait, et ce qui ne l'est pas.
  {
    name: "une routine désactivée, le reste refusé, répond que rien n'a été fait",
    group: "refus partiel",
    file: CONTROLES,
    from: "      if (error instanceof TraceRefuseeError)\n        throw new ResteRefuseError(",
    to: "      if (error instanceof TraceRefuseeError && !error)\n        throw new ResteRefuseError(",
    suites: [INTEGRATION],
  },
  {
    name: "un collègue IA rendu privé, le reste refusé, répond que rien n'a été fait",
    group: "refus partiel",
    file: ROUTES_COLLEGUES,
    from: "      if (renduPrive && error instanceof TraceRefuseeError) {",
    to: "      if (!renduPrive && error instanceof TraceRefuseeError) {",
    suites: [INTEGRATION],
  },
  {
    name: "après un refus, l'écran garde le collègue IA tel qu'il était",
    group: "refus partiel",
    file: MUTATIONS_DU_COLLEGUE,
    from: "    onError: () => invalidateAgents(queryClient),\n",
    to: "",
    suites: [ECRAN_DU_COLLEGUE],
  },
  {
    name: "un relais de groupe refusé n'est dit à personne",
    group: "relais",
    file: GROUPE,
    from: "        if (threadId)\n          await deps.store",
    to: "        if (threadId && !threadId)\n          await deps.store",
    suites: [GROUPES],
  },
  // Administration (#909) : chaque réglage écrit sa trace dans sa transaction.
  {
    name: "ouvrir une permission n'écrit pas sa trace",
    group: "administration",
    file: REGLAGES,
    from: "        const suspended = await suspendGrantsIfClosed(tx, [row]);\n        await announce(tx);\n        await inscrire?.(tx, suspended);\n",
    to: "        const suspended = await suspendGrantsIfClosed(tx, [row]);\n        await announce(tx);\n",
    suites: [ADMINISTRATION],
  },
  {
    name: "un lot de permissions n'écrit pas ses traces",
    group: "administration",
    file: REGLAGES,
    from: "        const suspended = await suspendGrantsIfClosed(tx, rows);\n        await announce(tx);\n        await inscrire?.(tx, suspended);\n",
    to: "        const suspended = await suspendGrantsIfClosed(tx, rows);\n        await announce(tx);\n",
    suites: [ADMINISTRATION],
  },
  {
    name: "un réglage n'écrit pas sa trace",
    group: "administration",
    file: REGLAGES,
    from: "            set: { value: { value }, updatedBy: by, updatedAt: new Date() },\n          });\n        await announce(tx);\n        await inscrire?.(tx, undefined);\n",
    to: "            set: { value: { value }, updatedBy: by, updatedAt: new Date() },\n          });\n        await announce(tx);\n",
    suites: [ADMINISTRATION],
  },
  {
    name: "une politique réseau posée n'écrit pas sa trace",
    group: "administration",
    file: REGLAGES,
    from: "            set: values,\n          });\n        await announce(tx);\n        await inscrire?.(tx, undefined);\n",
    to: "            set: values,\n          });\n        await announce(tx);\n",
    suites: [ADMINISTRATION],
  },
  {
    name: "une politique réseau retirée n'écrit pas sa trace",
    group: "administration",
    file: REGLAGES,
    from: "        await inscrire?.(tx, removed.length > 0);\n",
    to: "",
    suites: [ADMINISTRATION],
  },
  {
    name: "fermer une permission attend le registre",
    group: "administration",
    file: ROUTES_ADMIN,
    from: "    if (neFaitQueFermer(input)) {",
    to: "    if (neFaitQueFermer({ ...input, allowed: true })) {",
    suites: [ADMINISTRATION],
  },
  {
    name: "retirer l'interrupteur d'un rôle passe pour un arrêt, sans sa trace",
    group: "administration",
    file: CAPACITES,
    from: '    change.allowed === false ||\n    (change.scopeKind === "group" && change.allowed === null)',
    to: "    change.allowed !== true",
    suites: [ADMINISTRATION],
  },
  {
    name: "retirer l'accord d'un groupe attend le registre",
    group: "administration",
    file: CAPACITES,
    from: '    change.allowed === false ||\n    (change.scopeKind === "group" && change.allowed === null)',
    to: "    change.allowed === false",
    suites: [ADMINISTRATION],
  },
  {
    name: "la fin des sessions, quand l'authentification unique devient obligatoire, attend le registre",
    group: "administration",
    file: ROUTES_ADMIN,
    from: '      await auMieux(controls.deps.auditStore, "admin-audit-write-failed", {\n        eventType: "auth.sessions_revoked",',
    to: '      await controls.deps.auditStore.insert({\n        eventType: "auth.sessions_revoked",',
    suites: [ADMINISTRATION],
  },
  {
    name: "rendre l'authentification unique obligatoire attend le registre",
    group: "administration",
    file: ROUTES_ADMIN,
    from: '    const arret = key === "ssoRequired" && parsed.data === true;',
    to: "    const arret = false;",
    suites: [ADMINISTRATION],
  },
  {
    name: "rendre l'authentification unique facultative passe pour un arrêt, sans sa trace",
    group: "administration",
    file: ROUTES_ADMIN,
    from: '    const arret = key === "ssoRequired" && parsed.data === true;',
    to: '    const arret = key === "ssoRequired";',
    suites: [ADMINISTRATION],
  },
  {
    name: "un lot qui ne fait que fermer attend le registre",
    group: "administration",
    file: LOT_DE_PERMISSIONS,
    from: "    if (parsed.changes.every(neFaitQueFermer)) {",
    to: "    if (parsed.changes.every(() => false)) {",
    suites: [ADMINISTRATION],
  },
  {
    name: "un lot qui retire l'accord d'un groupe attend le registre",
    group: "administration",
    file: LOT_DE_PERMISSIONS,
    from: "    if (parsed.changes.every(neFaitQueFermer)) {",
    to: "    if (parsed.changes.every((change) => change.allowed === false)) {",
    suites: [ADMINISTRATION],
  },
  {
    name: "un lot qui ouvre et ferme passe pour un arrêt, sans ses traces",
    group: "administration",
    file: LOT_DE_PERMISSIONS,
    from: "    if (parsed.changes.every(neFaitQueFermer)) {",
    to: "    if (parsed.changes.some(neFaitQueFermer)) {",
    suites: [ADMINISTRATION],
  },
  {
    name: "plusieurs lignes d'un changement : seule la première s'écrit",
    group: "administration",
    file: TRACE,
    from: "    for (const event of evenements(resultat))",
    to: "    for (const event of evenements(resultat).slice(0, 1))",
    suites: [UNITAIRE],
  },
  {
    name: "la ligne d'un geste d'arrêt au mieux attend le registre",
    group: "administration",
    file: TRACE,
    from: "    await recordAuditEvent(auditStore, event);\n  } catch (error) {\n    console.error(",
    to: "    await recordAuditEvent(auditStore, event);\n  } catch (error) {\n    if (error) throw error;\n    console.error(",
    suites: [UNITAIRE, ADMINISTRATION],
  },
  {
    name: "la ligne manquée d'un geste d'arrêt recopie la requête au journal",
    group: "journal",
    file: TRACE,
    from: "        ...(event.targetId ? { targetId: event.targetId } : {}),\n        error: reasonWithoutStatement(error),",
    to: "        ...(event.targetId ? { targetId: event.targetId } : {}),\n        error: String(error),",
    suites: [UNITAIRE, JOURNAL],
  },
  // Journal, lecture du code (#909, revue de la PR 908).
  {
    name: "une erreur brute qui suit une écriture dans la transaction d'un changement (inscription) n'est pas lue",
    group: "journal, lecture",
    file: ROUTINES_ROUTES,
    from: "        return context.json({ accepted: true, runId }, 202);\n      } catch (error) {\n        return mapStoreError(context, error);",
    to: '        return context.json({ accepted: true, runId }, 202);\n      } catch (error) {\n        console.error("Could not start the run.", error);\n        return mapStoreError(context, error);',
    suites: [JOURNAL],
  },
  {
    name: "une erreur brute qui suit une inscription (inscrire) n'est pas lue",
    group: "journal, lecture",
    file: ROUTES_CYCLE,
    from: "      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n      throw error;",
    to: '      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n      console.error("Could not change the Bot.", error);\n      throw error;',
    suites: [JOURNAL],
  },
  {
    name: "une erreur brute qui suit le refus d'une trace (journaliserLeRefus) n'est pas lue",
    group: "journal, lecture",
    file: OPENTAG,
    from: "        journaliserLeRefus(error);\n        return {\n          text: `Nothing was linked, because the audit trail couldn't record it. Send the same code again in a moment.`,",
    to: '        journaliserLeRefus(error);\n        console.error("Slack link refused.", error);\n        return {\n          text: `Nothing was linked, because the audit trail couldn\'t record it. Send the same code again in a moment.`,',
    suites: [JOURNAL],
  },
  {
    name: "une erreur brute sous un autre nom n'est pas lue",
    group: "journal, lecture",
    file: CONTROLES,
    from: '    recordAuditEvent(deps.auditStore, input).catch((error) =>\n      console.error(\n        JSON.stringify({\n          type: "enterprise-audit-failed",\n          eventType: input.eventType,\n          error: reasonWithoutStatement(error),\n        }),\n      ),\n    );',
    to: '    recordAuditEvent(deps.auditStore, input).catch((raison) =>\n      console.error(\n        JSON.stringify({\n          type: "enterprise-audit-failed",\n          eventType: input.eventType,\n        }),\n        raison,\n      ),\n    );',
    suites: [JOURNAL],
  },
  // Journal, en entier (#984) : chaque ligne de ces dossiers, qu'elle suive une écriture ou non.
  {
    name: "le retrait par l'annuaire recopie la requête au journal (offboard-retire-failed)",
    group: "journal, en entier",
    file: CONTROLES,
    from: '        type: "offboard-retire-failed",\n        userId,\n        error: reasonWithoutStatement(error),',
    to: '        type: "offboard-retire-failed",\n        userId,\n        error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "l'arrêt des ordinateurs d'une personne retirée recopie la requête au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: '        type: "offboard-computers-failed",\n        userId,\n        error: reasonWithoutStatement(error),',
    to: '        type: "offboard-computers-failed",\n        userId,\n        error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la lecture des réglages d'administration recopie la requête au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: "          // Escouade (#984) : la raison, sans la requête ni ses valeurs.\n          error: reasonWithoutStatement(error),\n          cause:",
    to: "          error: String(error),\n          cause:",
    suites: [JOURNAL],
  },
  {
    name: "un ordinateur inactif qui ne s'arrête pas recopie l'erreur au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: '              type: "inactive-computer-stop-failed",\n              computer: computer.computer,\n              error: reasonWithoutStatement(error),',
    to: '              type: "inactive-computer-stop-failed",\n              computer: computer.computer,\n              error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "l'écoute des changements d'administration recopie l'erreur au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: '          note: "Changes made on another server reach this one within a minute instead of at once.",\n          error: reasonWithoutStatement(error),',
    to: '          note: "Changes made on another server reach this one within a minute instead of at once.",\n          error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la recherche des ordinateurs inactifs recopie la requête au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: '            type: "inactive-computer-sweep-failed",\n            error: reasonWithoutStatement(error),',
    to: '            type: "inactive-computer-sweep-failed",\n            error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la lecture de l'interrupteur des relances recopie le message de la requête au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: '            type: "proactive-capability-read-failed",\n            userId: ownerUserId,\n            error: reasonWithoutStatement(error),',
    to: '            type: "proactive-capability-read-failed",\n            userId: ownerUserId,\n            error: error instanceof Error ? error.message : String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la lecture du nombre de relances recopie le message de la requête au journal",
    group: "journal, en entier",
    file: CONTROLES,
    from: '            type: "proactive-daily-runs-read-failed",\n            error: reasonWithoutStatement(error),',
    to: '            type: "proactive-daily-runs-read-failed",\n            error: error instanceof Error ? error.message : String(error),',
    suites: [JOURNAL],
  },
  {
    name: "une reprise illisible recopie la requête au journal",
    group: "journal, en entier",
    file: PORTE,
    from: '          type: "chaine-reprise-illisible",\n          // Escouade (#984) : la raison, sans la requête ni ses valeurs.\n          error: reasonWithoutStatement(error),',
    to: '          type: "chaine-reprise-illisible",\n          error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la porte des permissions recopie la requête au journal",
    group: "journal, en entier",
    file: PORTE,
    from: '            type: "capability-check-failed",\n            path,\n            // Escouade (#984) : la raison, sans la requête ni ses valeurs.\n            error: reasonWithoutStatement(error),',
    to: '            type: "capability-check-failed",\n            path,\n            error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "la date d'une connexion recopie la requête au journal",
    group: "journal, en entier",
    file: CONNEXION,
    from: '        type: "sign-in-stamp-write-failed",\n        userId,\n        // Escouade (#984) : la raison, sans la requête ni ses valeurs.\n        error: reasonWithoutStatement(error),',
    to: '        type: "sign-in-stamp-write-failed",\n        userId,\n        error: String(error),',
    suites: [JOURNAL],
  },
  {
    name: "une connexion par un jeton Entra refusée recopie le message de la requête au journal",
    group: "journal, en entier",
    file: ENTRA,
    from: "            // Escouade (#984) : le refus garde ses mots, un échec de la base perd sa requête et ses valeurs.\n            error: reasonWithoutStatement(error),",
    to: "            error: error instanceof Error ? error.message : String(error),",
    suites: [JOURNAL],
  },
  // Personnes et identité (#909, deuxième lot).
  {
    name: "nommer une personne administratrice n'écrit pas sa trace",
    group: "personnes et identité",
    file: ROLES,
    from: "    await inscrire?.(tx, undefined);\n  });\n\n  return role;",
    to: "  });\n\n  return role;",
    suites: [PERSONNES],
  },
  {
    name: "la trace du rôle s'écrit avant le rôle",
    group: "personnes et identité",
    file: ROLES,
    from: "    await tx\n      .delete(userRoles)\n      .where(and(eq(userRoles.userId, userId), ne(userRoles.role, role)));\n    await tx.insert(userRoles).values({ userId, role }).onConflictDoNothing();\n    await inscrire?.(tx, undefined);",
    to: "    await inscrire?.(tx, undefined);\n    await tx\n      .delete(userRoles)\n      .where(and(eq(userRoles.userId, userId), ne(userRoles.role, role)));\n    await tx.insert(userRoles).values({ userId, role }).onConflictDoNothing();",
    suites: [PERSONNES],
  },
  {
    name: "rendre l'accès n'écrit pas sa trace",
    group: "personnes et identité",
    file: MAGASIN_DES_PERSONNES,
    from: "          .where(eq(revokedAccess.email, normalize(user.email)));\n        await inscrire?.(tx, undefined);",
    to: "          .where(eq(revokedAccess.email, normalize(user.email)));",
    suites: [PERSONNES],
  },
  {
    name: "la trace de l'accès rendu s'écrit avant la levée du retrait",
    group: "personnes et identité",
    file: MAGASIN_DES_PERSONNES,
    from: "        await tx\n          .delete(revokedAccess)\n          .where(eq(revokedAccess.email, normalize(user.email)));\n        await inscrire?.(tx, undefined);",
    to: "        await inscrire?.(tx, undefined);\n        await tx\n          .delete(revokedAccess)\n          .where(eq(revokedAccess.email, normalize(user.email)));",
    suites: [PERSONNES],
  },
  {
    name: "retirer le rôle d'administrateur passe pour un arrêt, sans sa trace",
    group: "personnes et identité",
    file: APP,
    from: "          inscription(auditStore, () => ligne),",
    to: '          role === "user" ? undefined : inscription(auditStore, () => ligne),',
    suites: [PERSONNES],
  },
  {
    name: "nommer une personne administratrice passe pour un arrêt, sans sa trace",
    group: "personnes et identité",
    file: APP,
    from: "          inscription(auditStore, () => ligne),",
    to: '          role === "admin" ? undefined : inscription(auditStore, () => ligne),',
    suites: [PERSONNES],
  },
  {
    name: "retirer une personne attend le registre, et ses comptes reliés restent",
    group: "personnes et identité",
    file: APP,
    from: '        const ecrite = await auMieux(\n          auditStore,\n          "admin-audit-write-failed",\n          personEvent(context, "person.access_revoked", person, payload),\n        );',
    to: '        const ecrite = true;\n        await auditStore?.insert(\n          personEvent(context, "person.access_revoked", person, payload),\n        );',
    suites: [PERSONNES],
  },
  {
    name: "les comptes reliés d'une personne retirée attendent le registre",
    group: "personnes et identité",
    file: RETRAIT_DES_LIENS_SOURCE,
    from: '    if (!(await auMieux(auditStore, "identity-audit-write-failed", row)))\n      notRecorded += 1;',
    to: "    await auditStore.insert(row);",
    suites: [PERSONNES, RETRAIT_DES_LIENS],
  },
  {
    name: "retirer un fournisseur d'identité depuis l'écran attend le registre",
    group: "personnes et identité",
    file: APP,
    from: '      await auMieux(auditStore, "admin-audit-write-failed", {\n        eventType: "identity_provider.removed",',
    to: '      await auditStore?.insert({\n        eventType: "identity_provider.removed",',
    suites: [PERSONNES],
  },
  {
    name: "retirer un fournisseur d'identité par la bibliothèque attend le registre",
    group: "personnes et identité",
    file: APP,
    from: '      if (eventType === "identity_provider.removed")\n        await auMieux(',
    to: '      if (eventType === "identity_provider.removed" && !eventType)\n        await auMieux(',
    suites: [FOURNISSEURS],
  },
  {
    name: "délier son propre compte attend le registre",
    group: "personnes et identité",
    file: LIENS,
    from: '    await auMieux(auditStore, "identity-audit-write-failed", {\n      eventType: "identity.unlinked",',
    to: '    await auditStore?.insert({\n      eventType: "identity.unlinked",',
    suites: [PERSONNES],
  },
  // Revue de la PR 1645 : un registre en échec se dit à part, jamais en silence (#522).
  {
    name: "la ligne manquée du retrait d'une personne n'est pas comptée à l'administrateur",
    group: "personnes et identité",
    file: APP,
    from: "        if (!ecrite) ligneManquee = 1;",
    to: "        void ecrite;",
    suites: [PERSONNES],
  },
  {
    name: "les lignes manquées de ses comptes reliés ne sont pas comptées",
    group: "personnes et identité",
    file: RETRAIT_DES_LIENS_SOURCE,
    from: '    if (!(await auMieux(auditStore, "identity-audit-write-failed", row)))\n      notRecorded += 1;',
    to: '    await auMieux(auditStore, "identity-audit-write-failed", row);',
    suites: [PERSONNES, RETRAIT_DES_LIENS],
  },
  {
    name: "le retrait d'une personne perd le compte des lignes manquées de ses comptes reliés",
    group: "personnes et identité",
    file: RETRAIT_DES_LIENS_SOURCE,
    from: "    notRecorded += identities.notRecorded ?? 0;\n",
    to: "",
    suites: [PERSONNES, RETRAIT_DES_LIENS],
  },
  {
    name: "un retrait de personne qui échoue en partie tait sa propre ligne manquée",
    group: "personnes et identité",
    file: APP,
    from: "            : 0) + ligneManquee;\n",
    to: "            : 0);\n",
    suites: [PERSONNES],
  },
  // Recorders (#909, troisième lot).
  {
    name: "déconnecter un Recorder attend le registre",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: "      .returning(ended);\n    const notRecorded = await auditRevoked(revoked, reason, ending);\n    return {\n      revoked: revoked.length > 0,",
    to: "      .returning(ended);\n    for (const connection of revoked)\n      await auditFor?.(database).insert(revokedRow(connection, reason, ending));\n    const notRecorded = 0;\n    return {\n      revoked: revoked.length > 0,",
    suites: [RECORDERS],
  },
  {
    name: "la fin de la connexion d'une personne à OpenBot attend le registre pour finir ses Recorders",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: "      const notRecorded = await auditRevoked(revoked, reason, ending);",
    to: "      for (const connection of revoked)\n        await auditFor?.(database).insert(revokedRow(connection, reason, ending));\n      const notRecorded = 0;",
    suites: [RECORDERS],
  },
  {
    name: "le balayage des connexions arrivées au bout attend le registre",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: '      await auditRevoked(expired, "expired");',
    to: '      for (const connection of expired)\n        await auditFor?.(database).insert(revokedRow(connection, "expired"));',
    suites: [RECORDERS],
  },
  {
    name: "les lignes manquées de la fin d'un Recorder ne sont pas comptées",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: "        notRecorded += 1;\n    return notRecorded;",
    to: "        void notRecorded;\n    return notRecorded;",
    suites: [RECORDERS],
  },
  {
    name: "la fin des Recorders d'une personne perd le compte de leurs lignes manquées",
    group: "Recorders",
    file: SORTIE_DES_RECORDERS,
    from: "        return notRecorded ? { notRecorded } : {};",
    to: "        return {};",
    suites: [RECORDERS],
  },
  {
    name: "le retrait d'une personne perd le compte des lignes manquées de ses Recorders",
    group: "Recorders",
    file: RETRAIT_DES_LIENS_SOURCE,
    from: "      notRecorded += recorders.notRecorded ?? 0;\n",
    to: "      void recorders;\n",
    suites: [RECORDERS],
  },
  {
    name: "connecter un Recorder n'écrit pas sa trace",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: "        await inscriptions(registre, () => [",
    to: "        await inscriptions(undefined, () => [",
    suites: [RECORDERS],
  },
  {
    name: "la trace d'une connexion s'écrit hors de sa transaction",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: "        const registre = auditFor?.(transaction as unknown as Database);",
    to: "        const horsTransaction = auditFor?.(database);\n        const registre = horsTransaction && { insert: (event: AuditEventInput) => horsTransaction.insert(event) };",
    suites: [RECORDERS],
  },
  {
    name: "une connexion se fait sans attendre sa trace",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: "        ])(transaction, undefined);\n        return {",
    to: "        ])(transaction, undefined).catch(() => {});\n        return {",
    suites: [RECORDERS],
  },
  {
    name: "la connexion remplacée par la même copie passe pour un arrêt, sans sa trace",
    group: "Recorders",
    file: CONNEXIONS_DU_RECORDER,
    from: '          ...replaced.map((older) => revokedRow(older, "replaced")),\n        ])(transaction, undefined);',
    to: '        ])(transaction, undefined);\n        await auditRevoked(replaced, "replaced");',
    suites: [RECORDERS],
  },
  {
    name: "un refus du registre à la connexion du Recorder répond 500",
    group: "Recorders",
    file: ROUTES_DU_RECORDER,
    from: '      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n      console.error(\n        JSON.stringify({\n          type: "recorder-connect-failed",',
    to: '      console.error(\n        JSON.stringify({\n          type: "recorder-connect-failed",',
    suites: [RECORDERS],
  },
  {
    name: "un refus du registre à la connexion du navigateur d'un collègue IA répond 500",
    group: "Recorders",
    file: NAVIGATEUR_DU_COLLEGUE,
    from: '      const refus = reponseSansTrace(error);\n      if (refus) return refus;\n      console.error(\n        JSON.stringify({\n          type: "bot-browser-connect-failed",',
    to: '      console.error(\n        JSON.stringify({\n          type: "bot-browser-connect-failed",',
    suites: [NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  // L'ordinateur (#909, quatrième lot).
  {
    name: "effacer son navigateur attend le registre",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: '    let notRecorded = (await auMieux(\n      deps.auditStore,\n      "computer-audit-write-failed",',
    to: '    let notRecorded = (await (async (store, _type, event) => {\n      await store?.insert(event);\n      return true;\n    })(\n      deps.auditStore,\n      "computer-audit-write-failed",',
    suites: [ORDINATEUR],
  },
  {
    name: "effacer son navigateur ne compte pas sa ligne manquée",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: "      ? 0\n      : 1;\n    /** What each answer below carries",
    to: "      ? 0\n      : 0;\n    /** What each answer below carries",
    suites: [ORDINATEUR],
  },
  {
    name: "effacer son navigateur, registre en panne, laisse sa connexion du Recorder",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: "    try {\n      const installId = personBrowserInstallId(computerId);\n      for (const connection",
    to: '    try {\n      if (notRecorded > 0) throw new Error("registre en panne");\n      const installId = personBrowserInstallId(computerId);\n      for (const connection',
    suites: [ORDINATEUR],
  },
  {
    name: "effacer son navigateur ne compte pas la ligne manquée de la connexion qu'il finit",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: "          notRecorded +=\n            (\n              await deps.recorder.connections.revokeCounted(",
    to: "          void (\n              await deps.recorder.connections.revokeCounted(",
    suites: [ORDINATEUR],
  },
  {
    name: "un navigateur effacé fermé tait ses lignes manquées",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: "    if (!wasOpen)\n      return context.json({ ...(await currentState(actor.id)), ...counted() });",
    to: "    if (!wasOpen) return context.json(await currentState(actor.id));",
    suites: [ORDINATEUR],
  },
  {
    name: "un navigateur effacé qui ne s'ouvre pas de nouveau tait ses lignes manquées",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: "      return context.json({ ...(await currentState(actor.id)), ...counted() });\n    }",
    to: "      return context.json(await currentState(actor.id));\n    }",
    suites: [ORDINATEUR],
  },
  // La revue de la PR 1650 : ce refus n'était tenu que par une suite que le banc ne lance pas.
  {
    name: "un refus du registre à l'ouverture du navigateur d'une personne répond 500",
    group: "ordinateur",
    file: NAVIGATEUR_DE_LA_PERSONNE,
    from: "      const refus = reponseSansTrace(error);\n      if (refus) return { ok: false, response: refus };\n",
    to: "",
    suites: [ORDINATEUR],
  },
  {
    name: "arrêter un ordinateur, le remettre à zéro, effacer le navigateur d'un collègue IA attendent le registre",
    group: "ordinateur",
    file: PASSERELLE,
    from: '  return (await auMieux(\n    auditStore,\n    "computer-audit-write-failed",\n    controlEvent(eventType, entry),\n  ))',
    to: "  return (await recordAuditEvent(\n    auditStore,\n    controlEvent(eventType, entry),\n  ).then(() => true))",
    suites: [ORDINATEUR, NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  {
    name: "la ligne manquée d'un geste sur un ordinateur n'est pas comptée",
    group: "ordinateur",
    file: PASSERELLE,
    from: "    : { notRecorded: 1 };",
    to: "    : {};",
    suites: [ORDINATEUR, NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  {
    name: "arrêter l'ordinateur d'un collègue IA tait sa ligne manquée",
    group: "ordinateur",
    file: PASSERELLE,
    from: "      const result = await stopSeat(seat);\n      return {\n        ...result,\n        ...(await writeStopGesture(",
    to: "      const result = await stopSeat(seat);\n      return {\n        ...result,\n        ...void (await writeStopGesture(",
    suites: [ORDINATEUR],
  },
  {
    name: "arrêter un ordinateur depuis la liste tait sa ligne manquée",
    group: "ordinateur",
    file: PASSERELLE,
    from: "      const result = await provider.stop(target);\n      return {\n        ...result,\n        ...(await writeStopGesture(",
    to: "      const result = await provider.stop(target);\n      return {\n        ...result,\n        ...void (await writeStopGesture(",
    suites: [ORDINATEUR],
  },
  {
    name: "remettre à zéro l'ordinateur d'un collègue IA, registre en panne, laisse les captures de ses pages",
    group: "ordinateur",
    file: PASSERELLE,
    from: "      await forget(seatText(seat));\n      // And what was filed under the Bot alone",
    to: "      if (notRecorded.notRecorded) return { ...result, ...notRecorded };\n      await forget(seatText(seat));\n      // And what was filed under the Bot alone",
    suites: [ORDINATEUR],
  },
  {
    name: "remettre à zéro l'ordinateur d'un collègue IA tait sa ligne manquée",
    group: "ordinateur",
    file: PASSERELLE,
    from: "      await forget(seat.botId);\n      return { ...result, ...notRecorded };",
    to: "      await forget(seat.botId);\n      return result;",
    suites: [ORDINATEUR],
  },
  {
    name: "remettre à zéro un ordinateur depuis la liste, registre en panne, laisse les captures de ses pages",
    group: "ordinateur",
    file: PASSERELLE,
    from: "      });\n      await forget(\n        target.botId\n",
    to: "      });\n      if (notRecorded.notRecorded) return { ...result, ...notRecorded };\n      await forget(\n        target.botId\n",
    suites: [ORDINATEUR],
  },
  {
    name: "effacer le navigateur d'un collègue IA, registre en panne, laisse les captures de ses pages",
    group: "ordinateur",
    file: PASSERELLE,
    from: "      await forget(seatText(seat));\n      await forget(seat.botId);\n      return notRecorded;",
    to: "      if (notRecorded.notRecorded) return notRecorded;\n      await forget(seatText(seat));\n      await forget(seat.botId);\n      return notRecorded;",
    suites: [ORDINATEUR],
  },
  {
    name: "effacer le navigateur d'un collègue IA tait sa ligne manquée",
    group: "ordinateur",
    file: NAVIGATEUR_DU_COLLEGUE,
    from: "      notRecorded +=\n        (await deps.gateway.browserCleared(seat, actorOf(actor))).notRecorded ??\n        0;",
    to: "      await deps.gateway.browserCleared(seat, actorOf(actor));",
    suites: [NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  {
    name: "effacer le navigateur d'un collègue IA tait la ligne manquée de la connexion qu'il finit",
    group: "ordinateur",
    file: NAVIGATEUR_DU_COLLEGUE,
    from: '    for (const connection of held)\n      notRecorded += await revoke(connection, "ended");',
    to: '    for (const connection of held) await revoke(connection, "ended");',
    suites: [NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  {
    name: "la fin d'une connexion tait sa ligne manquée",
    group: "ordinateur",
    file: CONNEXIONS_DU_RECORDER,
    from: "      revoked: revoked.length > 0,\n      ...(notRecorded > 0 ? { notRecorded } : {}),",
    to: "      revoked: revoked.length > 0,",
    suites: [ORDINATEUR, NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  {
    name: "un effacement inachevé du navigateur d'un collègue IA laisse la connexion de l'enregistrement",
    group: "ordinateur",
    file: NAVIGATEUR_DU_COLLEGUE,
    from: "    } catch (error) {\n      unfinished = error;\n    }",
    to: "    } catch (error) {\n      unfinished = error;\n      return Response.json(\n        { error: SENTENCES.clearedNotFinished },\n        { status: 500 },\n      );\n    }",
    suites: [NAVIGATEUR_DU_COLLEGUE_TESTS],
  },
  {
    name: "donner un dossier à un collègue IA n'écrit pas sa trace",
    group: "ordinateur",
    file: DOSSIERS_DE_L_ORDINATEUR,
    from: "        await recordAuditEvent(auditStore, event);\n      } catch (error) {",
    to: "        void event;\n      } catch (error) {",
    suites: [ORDINATEUR],
  },
  {
    name: "un dossier refusé par le registre reste donné",
    group: "ordinateur",
    file: DOSSIERS_DE_L_ORDINATEUR,
    from: "        broker.revokeGrant(grant.id, actor.id);\n",
    to: "",
    suites: [ORDINATEUR],
  },
  {
    name: "un dossier refusé par le registre répond 500",
    group: "ordinateur",
    file: DOSSIERS_DE_L_ORDINATEUR,
    from: '        return (\n          refusSansTrace(\n            context,\n            new TraceRefuseeError(event.eventType, error),\n          ) ?? context.json({ error: "The folder was not granted." }, 500)\n        );',
    to: '        return context.json({ error: "The folder was not granted." }, 500);',
    suites: [ORDINATEUR],
  },
  {
    name: "retirer un dossier, ou arrêter l'accès aux dossiers, attend le registre",
    group: "ordinateur",
    file: DOSSIERS_DE_L_ORDINATEUR,
    from: '  return (await auMieux(auditStore, "host-access-audit-write-failed", event))',
    to: "  return ((await auditStore?.insert(event).then(() => true)) ?? true)",
    suites: [ORDINATEUR],
  },
  {
    name: "la ligne manquée d'un dossier retiré n'est pas comptée",
    group: "ordinateur",
    file: DOSSIERS_DE_L_ORDINATEUR,
    from: "    : { notRecorded: 1 };",
    to: "    : {};",
    suites: [ORDINATEUR],
  },
  {
    name: "poser une clé d'accès n'écrit pas sa trace",
    group: "clés et consignes",
    file: COFFRE,
    from: "    undefined,\n    inscrire,\n  );",
    to: "    undefined,\n    undefined,\n  );",
    suites: [CLES, COFFRE_TESTS],
  },
  {
    name: "la trace d'une clé posée s'écrit hors de sa transaction, après elle",
    group: "clés et consignes",
    file: COFFRE,
    from: "      return database.transaction(async (transaction) => {\n        const credential = await write(transaction);\n        await inscrire(transaction, credential);\n        return credential;\n      });",
    to: "      const credential = await write(database);\n      await inscrire(database as never, credential);\n      return credential;",
    suites: [CLES],
  },
  {
    name: "la trace d'une clé posée s'écrit avant la clé",
    group: "clés et consignes",
    file: COFFRE,
    from: "      return database.transaction(async (transaction) => {\n        const credential = await write(transaction);\n        await inscrire(transaction, credential);\n        return credential;\n      });",
    to: '      return database.transaction(async (transaction) => {\n        await inscrire(transaction, { id: value.id ?? "", revokedAt: null });\n        return write(transaction);\n      });',
    suites: [CLES],
  },
  {
    name: "une clé défaite faute de trace répond 500",
    group: "clés et consignes",
    file: APP,
    from: "      // Escouade (#909) : la clé défaite faute de trace, 503 `audit.write_failed`.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "la trace d'un remplacement de clé s'écrit hors de sa transaction, après lui",
    group: "clés et consignes",
    file: COFFRE,
    from: "      return database.transaction(async (transaction) => {\n        const inserted = await write(transaction);\n        await inscrire(transaction, inserted);\n        return inserted;\n      });",
    to: "      const inserted = await database.transaction(write);\n      await inscrire(database as never, inserted);\n      return inserted;",
    suites: [CLES],
  },
  {
    name: "remplacer une clé d'accès n'écrit pas sa trace",
    group: "clés et consignes",
    file: COFFRE,
    from: "      undefined,\n      inscription(service.auditStore, (rotated) => ({",
    to: "      undefined,\n      void inscription(service.auditStore, (rotated) => ({",
    suites: [CLES, COFFRE_TESTS],
  },
  {
    name: "un remplacement de clé défait faute de trace répond 500",
    group: "clés et consignes",
    file: APP,
    from: "        // Escouade (#909) : le remplacement défait faute de trace, l'ancienne clé vivante.\n        const refus = refusSansTrace(context, error);\n        if (refus) return refus;\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "un refus du registre s'inscrit comme une rotation refusée par le coffre",
    group: "clés et consignes",
    file: COFFRE,
    from: "    if (error instanceof TraceRefuseeError) throw error;\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "une rotation refusée par le coffre répond 500 quand sa ligne ne s'écrit pas",
    group: "clés et consignes",
    file: COFFRE,
    from: '    await auMieux(service.auditStore, "credential-audit-write-failed", {\n      eventType: "credential.rotation_refused",',
    to: '    await recordAuditEvent(service.auditStore, {\n      eventType: "credential.rotation_refused",',
    suites: [CLES],
  },
  {
    name: "la trace des consignes s'écrit hors de leur transaction, après elles",
    group: "clés et consignes",
    file: CONSIGNES,
    from: "        // Escouade (#909) : la ligne en dernier, sur la même transaction.\n        await inscrire?.(transaction, instructions);\n        return instructions;\n      });",
    to: "        return instructions;\n      }).then(async (saved) => {\n        await inscrire?.(database as never, saved);\n        return saved;\n      });",
    suites: [CLES],
  },
  {
    name: "enregistrer ses consignes n'écrit pas sa trace",
    group: "clés et consignes",
    file: APP,
    from: "        inscription(auditStore, (stored: string) => ({",
    to: "        void inscription(auditStore, (stored: string) => ({",
    suites: [CLES, CONSIGNES_ROUTES],
  },
  {
    name: "des consignes défaites faute de trace répondent 500",
    group: "clés et consignes",
    file: APP,
    from: "      // Escouade (#909) : les consignes défaites faute de trace, 503 `audit.write_failed`.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "effacer ses consignes se fait hors de la transaction de sa trace",
    group: "clés et consignes",
    file: CONSIGNES,
    from: "        if (instructions.length === 0) {\n          await transaction\n            .delete(userInstructions)",
    to: "        if (instructions.length === 0) {\n          await database\n            .delete(userInstructions)",
    suites: [CLES],
  },
  {
    name: "la trace des consignes s'écrit avant elles",
    group: "clés et consignes",
    file: CONSIGNES,
    from: "      return database.transaction(async (transaction) => {\n        /*\n         * Emptying the box",
    to: "      return database.transaction(async (transaction) => {\n        await inscrire?.(transaction, instructions);\n        /*\n         * Emptying the box",
    suites: [CLES],
  },
  {
    name: "accorder un composant à un collègue IA se fait hors de la transaction de sa trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "        await transaction\n          .delete(componentExclusions)",
    to: "        await database\n          .delete(componentExclusions)",
    suites: [COMPOSANTS],
  },
  {
    name: "accorder un composant à un collègue IA n'écrit pas sa trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '        inscription(auditStore, () =>\n          evenement(context, "component.granted", name, { bot: agentId }),\n        ),',
    to: "        undefined,",
    suites: [COMPOSANTS],
  },
  {
    name: "un accord défait faute de trace répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "      // Escouade (#909) : l'accord défait faute de trace, le collègue IA reste retenu.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "donner une fonction de données se fait hors de la transaction de sa trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "        await transaction\n          .insert(componentFunctions)\n          .values({ componentName: name, functionName, grantedBy: by })",
    to: "        await database\n          .insert(componentFunctions)\n          .values({ componentName: name, functionName, grantedBy: by })",
    suites: [COMPOSANTS],
  },
  {
    name: "donner une fonction de données n'écrit pas sa trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '        inscription(auditStore, () =>\n          evenement(context, "component.function_granted", name, {\n            function: functionName,\n          }),\n        ),',
    to: "        undefined,",
    suites: [COMPOSANTS],
  },
  {
    name: "une fonction défaite faute de trace répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "      // Escouade (#909) : la fonction défaite faute de trace, 503 `audit.write_failed`.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "publier un composant se fait hors de la transaction de sa trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "        await transaction\n          .update(components)\n          .set({\n            // Promotes the draft",
    to: "        await database\n          .update(components)\n          .set({\n            // Promotes the draft",
    suites: [COMPOSANTS],
  },
  {
    name: "publier un composant n'écrit pas sa trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '          inscription(auditStore, () =>\n            evenement(context, "component.published", name, {}),\n          ),',
    to: "          undefined,",
    suites: [COMPOSANTS],
  },
  {
    name: "une publication défaite faute de trace répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "        // Escouade (#909) : la publication défaite faute de trace, 503 `audit.write_failed`.\n        const refus = refusSansTrace(context, error);\n        if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "enregistrer le brouillon d'une description se fait hors de la transaction de sa trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "        await transaction\n          .update(components)\n          .set({\n            draftDescription: description,",
    to: "        await database\n          .update(components)\n          .set({\n            draftDescription: description,",
    suites: [COMPOSANTS],
  },
  {
    name: "enregistrer le brouillon d'une description n'écrit pas sa trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '        inscription(auditStore, () =>\n          evenement(context, "component.draft_saved", name, {}),\n        ),',
    to: "        undefined,",
    suites: [COMPOSANTS],
  },
  {
    name: "un brouillon défait faute de trace répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "      // Escouade (#909) : le brouillon défait faute de trace, 503 `audit.write_failed`.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "un composant arrivé par le catalogue est publié hors de la transaction de sa trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "        const inserted = await transaction",
    to: "        const inserted = await database",
    suites: [COMPOSANTS],
  },
  {
    name: "un composant arrivé par le catalogue n'écrit pas sa trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "        valid,\n        inscriptions(auditStore, (arrivals: string[]) =>",
    to: "        valid,\n        void inscriptions(auditStore, (arrivals: string[]) =>",
    suites: [COMPOSANTS],
  },
  {
    name: "la description qui suit la version change hors de la transaction de sa trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "          const changed = await transaction",
    to: "          const changed = await database",
    suites: [COMPOSANTS],
  },
  {
    name: "la description qui suit la version n'écrit pas sa trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "        inscriptions(auditStore, (followed: string[]) =>",
    to: "        void inscriptions(auditStore, (followed: string[]) =>",
    suites: [COMPOSANTS],
  },
  {
    name: "les fonctions que l'édition personnelle donne se donnent hors de la transaction de leur trace",
    group: "composants",
    file: MAGASIN_DES_COMPOSANTS,
    from: "        const given = await transaction",
    to: "        const given = await database",
    suites: [COMPOSANTS],
  },
  {
    name: "les fonctions que l'édition personnelle donne n'écrivent pas leur trace",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "            inscription(auditStore, (given: string[]) =>",
    to: "            void inscription(auditStore, (given: string[]) =>",
    suites: [COMPOSANTS],
  },
  {
    name: "un changement du catalogue défait faute de trace répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "    } catch (error) {\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n      throw error;\n    }\n  });",
    to: "    } catch (error) {\n      throw error;\n    }\n  });",
    suites: [COMPOSANTS],
  },
  {
    name: "enregistrer un composant du Banc d'essai se fait hors de la transaction de sa trace",
    group: "composants",
    file: BANC_D_ESSAI,
    from: "        await transaction\n          .insert(sandboxedComponents)",
    to: "        await database\n          .insert(sandboxedComponents)",
    suites: [COMPOSANTS],
  },
  {
    name: "enregistrer un composant du Banc d'essai n'écrit pas sa trace",
    group: "composants",
    file: BANC_D_ESSAI,
    from: '          payload: { actor: input.by, kind: "sandboxed" },\n        }))(transaction, undefined);',
    to: '          payload: { actor: input.by, kind: "sandboxed" },\n        }));',
    suites: [COMPOSANTS],
  },
  {
    name: "un composant du Banc d'essai défait faute de trace répond 500",
    group: "composants",
    file: ROUTES_DU_BANC_D_ESSAI,
    from: "      // Escouade (#909) : le brouillon défait faute de trace, 503 `audit.write_failed`.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "la trace d'un composant du Banc d'essai publié s'écrit hors de sa transaction",
    group: "composants",
    file: BANC_D_ESSAI,
    from: '          payload: { actor: by, kind: "sandboxed", revision },\n        }))(transaction, undefined);',
    to: '          payload: { actor: by, kind: "sandboxed", revision },\n        }))(database as never, undefined);',
    suites: [COMPOSANTS],
  },
  {
    name: "publier un composant du Banc d'essai n'écrit pas sa trace",
    group: "composants",
    file: BANC_D_ESSAI,
    from: '          payload: { actor: by, kind: "sandboxed", revision },\n        }))(transaction, undefined);',
    to: '          payload: { actor: by, kind: "sandboxed", revision },\n        }));',
    suites: [COMPOSANTS],
  },
  {
    name: "une publication du Banc d'essai défaite faute de trace répond 500",
    group: "composants",
    file: ROUTES_DU_BANC_D_ESSAI,
    from: "      // Escouade (#909) : la publication défaite faute de trace, les deux moitiés comprises.\n      const refus = refusSansTrace(context, error);\n      if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "par l'interrupteur commun, une publication du Banc d'essai défaite faute de trace répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "          // Escouade (#909) : la publication défaite faute de trace, les deux moitiés comprises.\n          const refus = refusSansTrace(context, sourceError);\n          if (refus) return refus;\n",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "retirer un composant à un collègue IA attend le registre",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '    const inscrite = await auMieuxPour(context, "component.revoked", name, {\n      bot: agentId,\n    });',
    to: '    const inscrite = await recordAuditEvent(\n      auditStore as AuditStore,\n      evenement(context, "component.revoked", name, { bot: agentId }),\n    ).then(() => true);',
    suites: [COMPOSANTS],
  },
  {
    name: "retirer une fonction de données attend le registre",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '    const inscrite = await auMieuxPour(\n      context,\n      "component.function_revoked",\n      name,\n      { function: functionName },\n    );',
    to: '    const inscrite = await recordAuditEvent(\n      auditStore as AuditStore,\n      evenement(context, "component.function_revoked", name, {\n        function: functionName,\n      }),\n    ).then(() => true);',
    suites: [COMPOSANTS],
  },
  {
    name: "dépublier un composant attend le registre",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '    const inscrite = await auMieuxPour(\n      context,\n      "component.unpublished",\n      name,\n      {},\n    );',
    to: '    const inscrite = await recordAuditEvent(\n      auditStore as AuditStore,\n      evenement(context, "component.unpublished", name, {}),\n    ).then(() => true);',
    suites: [COMPOSANTS],
  },
  {
    name: "la ligne manquée d'un geste d'arrêt sur un composant n'est pas comptée",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "    inscrite ? {} : { notRecorded: 1 as const };",
    to: "    inscrite ? {} : {};",
    suites: [COMPOSANTS],
  },
  {
    name: "dépublier un composant du Banc d'essai attend le registre",
    group: "composants",
    file: BANC_D_ESSAI,
    from: '        recorded: await auMieux(auditStore, "component-audit-write-failed", {\n          eventType: "component.unpublished",\n          targetType: "component",\n          targetId: name,\n          payload: { actor: by, kind: "sandboxed" },\n        }),',
    to: '        recorded: await auditStore\n          .insert({\n            eventType: "component.unpublished",\n            targetType: "component",\n            targetId: name,\n            payload: { actor: by, kind: "sandboxed" },\n          })\n          .then(() => true),',
    suites: [COMPOSANTS],
  },
  {
    name: "la ligne manquée d'une dépublication du Banc d'essai n'est pas comptée",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "            notRecorded = !recorded;",
    to: "            notRecorded = false;",
    suites: [COMPOSANTS],
  },
  {
    name: "supprimer un composant du Banc d'essai attend le registre",
    group: "composants",
    file: BANC_D_ESSAI,
    from: '        recorded: await auMieux(auditStore, "component-audit-write-failed", {\n          eventType: "component.unpublished",\n          targetType: "component",\n          targetId: name,\n          payload: { actor: by, kind: "sandboxed", change: "deleted" },\n        }),',
    to: '        recorded: await auditStore\n          .insert({\n            eventType: "component.unpublished",\n            targetType: "component",\n            targetId: name,\n            payload: { actor: by, kind: "sandboxed", change: "deleted" },\n          })\n          .then(() => true),',
    suites: [COMPOSANTS],
  },
  {
    name: "la ligne manquée d'une suppression au Banc d'essai n'est pas comptée",
    group: "composants",
    file: ROUTES_DU_BANC_D_ESSAI,
    from: "        ...(recorded ? {} : { notRecorded: 1 }),",
    to: "        ...(recorded ? {} : {}),",
    suites: [COMPOSANTS],
  },
  {
    name: "un composant refusé répond 500 registre en panne",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '      await auMieuxPour(context, "component.refused", name, {\n        bot: agentId,\n        reason: decision.reason,\n      });',
    to: '      await recordAuditEvent(\n        auditStore as AuditStore,\n        evenement(context, "component.refused", name, {\n          bot: agentId,\n          reason: decision.reason,\n        }),\n      );',
    suites: [COMPOSANTS],
  },
  {
    name: "une fonction refusée à la décision répond 500 registre en panne",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '      const reason = functionRefusal(name, functionName);\n      await auMieuxPour(context, "component.function_refused", name, {',
    to: '      const reason = functionRefusal(name, functionName);\n      await (async (...args: Parameters<typeof evenement>) =>\n        recordAuditEvent(auditStore as AuditStore, evenement(...args)))(context, "component.function_refused", name, {',
    suites: [COMPOSANTS],
  },
  {
    name: "une lecture refusée répond 500 registre en panne",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '    const refuse = async (reason: string) => {\n      // Escouade (#909) : un refus reste un refus, registre en panne ; sa ligne au mieux.\n      await auMieuxPour(context, "component.function_refused", name, {',
    to: '    const refuse = async (reason: string) => {\n      await (async (...args: Parameters<typeof evenement>) =>\n        recordAuditEvent(auditStore as AuditStore, evenement(...args)))(context, "component.function_refused", name, {',
    suites: [COMPOSANTS],
  },
  {
    name: "une lecture échouée répond 500 registre en panne",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '      await auMieuxPour(context, "component.function_failed", name, {',
    to: '      await (async (...args: Parameters<typeof evenement>) =>\n        recordAuditEvent(auditStore as AuditStore, evenement(...args)))(context, "component.function_failed", name, {',
    suites: [COMPOSANTS],
  },
  {
    name: "une lecture réussie rend ses données sans sa ligne",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "    if (auditStore) {\n      try {\n        await recordAuditEvent(",
    to: "    if (!auditStore) {\n      try {\n        await recordAuditEvent(",
    suites: [COMPOSANTS],
  },
  {
    name: "une lecture réussie refusée par le registre répond 500",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '        journaliserLeRefus(\n          new TraceRefuseeError("component.function_called", error),\n        );',
    to: "        throw error;",
    suites: [COMPOSANTS],
  },
  {
    name: "un refus du registre s'inscrit comme une lecture échouée",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: "        joignables ? await joignables(context.var.actor) : undefined,\n      );\n    } catch (error) {",
    to: '        joignables ? await joignables(context.var.actor) : undefined,\n      );\n      await recordAuditEvent(\n        auditStore as AuditStore,\n        evenement(context, "component.function_called", name, {\n          bot: agentId,\n          function: functionName,\n          reads: fn.reads,\n        }),\n      );\n    } catch (error) {',
    suites: [COMPOSANTS],
  },
  {
    name: "dans un tour sans navigateur, un composant refusé répond une erreur d'outil registre en panne",
    group: "composants",
    file: SANS_NAVIGATEUR,
    from: "        .catch((error: unknown) => {\n          console.error(",
    to: "        .catch((error: unknown) => {\n          throw error;\n          console.error(",
    suites: [COMPOSANTS],
  },
  {
    name: "dans un tour sans navigateur, la ligne manquée d'un refus recopie la requête au journal",
    group: "composants",
    file: SANS_NAVIGATEUR,
    from: "              targetId: spec.name,\n              error: reasonWithoutStatement(error),",
    to: "              targetId: spec.name,\n              error: String(error),",
    suites: [COMPOSANTS],
  },
  {
    name: "une demande de connexion n'écrit pas sa trace",
    group: "mots de passe",
    file: MAGASIN_DES_MOTS_DE_PASSE,
    from: "        // Escouade (#909) : la ligne en dernier, sur la transaction de la demande.\n        await inscrire?.(transaction, record);\n",
    to: "",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "enregistrer un identifiant n'écrit pas sa trace",
    group: "mots de passe",
    file: MAGASIN_DES_MOTS_DE_PASSE,
    from: "        // Escouade (#909) : la ligne en dernier, sur la transaction de l'enregistrement.\n        await inscrire?.(transaction, row);\n",
    to: "",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "donner un accord n'écrit pas sa trace",
    group: "mots de passe",
    file: MAGASIN_DES_MOTS_DE_PASSE,
    from: "        // Escouade (#909) : la ligne en dernier, sur la transaction de l'accord.\n        await inscrire?.(transaction, confirmed);\n",
    to: "",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "une demande refusée par le registre garde la réservation de l'accord",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '        if (decision && "use" in decision)\n          await store.releaseGrant(input.ownerUserId, decision.use.id);\n        throw error;',
    to: "        throw error;",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "un accord refusé par le registre répond 409, comme une autre erreur",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: "      if (error instanceof TraceRefuseeError) {\n        journaliserLeRefus(error);\n        throw new SignInRefusedError(\n          \"You are signed in, but the Bot wasn't",
    to: "      if (error instanceof RangeError) {\n        journaliserLeRefus(error);\n        throw new SignInRefusedError(\n          \"You are signed in, but the Bot wasn't",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "un identifiant refusé par le registre répond 409, comme une autre erreur",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: "        throw new SignInRefusedError(whenFailed.unrecorded, 503);",
    to: "        throw new SignInRefusedError(whenFailed.failed, 409);",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "une demande refusée par le registre répond 500",
    group: "mots de passe",
    file: ROUTES_DES_MOTS_DE_PASSE,
    from: "    const sansTrace = refusSansTrace(context, error);\n    if (sansTrace) return sansTrace;\n",
    to: "",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "retirer un accord attend le registre",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '      const recorded = await audit(\n        "password.grant_removed",',
    to: '      const recorded = await (async (...a: Parameters<typeof evenement>) => {\n        await auditStore?.insert(evenement(...a));\n        return true;\n      })(\n        "password.grant_removed",',
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "la ligne manquée d'un accord retiré n'est pas comptée",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: "      return { deleted: true, ...(recorded ? {} : { notRecorded: 1 }) };",
    to: "      return { deleted: true };",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "supprimer un identifiant attend le registre",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '        !(await audit("password.deleted", actor, "password", id, {',
    to: '        !(await (async (...a: Parameters<typeof evenement>) => {\n          await auditStore?.insert(evenement(...a));\n          return true;\n        })("password.deleted", actor, "password", id, {',
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "les lignes manquées d'un identifiant supprimé ne sont pas comptées",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: "      return { deleted: true, ...(notRecorded > 0 ? { notRecorded } : {}) };",
    to: "      return { deleted: true };",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "annuler une demande attend le registre",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '      const recorded = await audit(\n        "computer.sign_in_cancelled",',
    to: '      const recorded = await (async (...a: Parameters<typeof evenement>) => {\n        await auditStore?.insert(evenement(...a));\n        return true;\n      })(\n        "computer.sign_in_cancelled",',
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "la ligne manquée d'une annulation n'est pas comptée",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: "      return { ...(await view(done)), ...(recorded ? {} : { notRecorded: 1 }) };",
    to: "      return view(done);",
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "suspendre un accord attend le registre",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '    await audit("password.grant_suspended", actor, "password", grant.id, {',
    to: '    await (async (...a: Parameters<typeof evenement>) => {\n      await auditStore?.insert(evenement(...a));\n      return true;\n    })("password.grant_suspended", actor, "password", grant.id, {',
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "une connexion faite attend le registre",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '    await audit("computer.sign_in_completed", actor, "computer", done.botId, {\n      bot: done.botId,\n      request: id,\n      site: done.origin,\n      method,\n',
    to: '    await (async (...a: Parameters<typeof evenement>) => {\n      await auditStore?.insert(evenement(...a));\n      return true;\n    })("computer.sign_in_completed", actor, "computer", done.botId, {\n      bot: done.botId,\n      request: id,\n      site: done.origin,\n      method,\n',
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "un identifiant que le site ne prend pas répond 500 registre en panne",
    group: "mots de passe",
    file: MOTS_DE_PASSE_SERVICE,
    from: '      await audit("computer.sign_in_failed", actor, "computer", claimed.botId, {\n        bot: claimed.botId,\n        request: id,\n        site: claimed.origin,\n        method,\n        step: "login",',
    to: '      await (async (...a: Parameters<typeof evenement>) => {\n        await auditStore?.insert(evenement(...a));\n        return true;\n      })("computer.sign_in_failed", actor, "computer", claimed.botId, {\n        bot: claimed.botId,\n        request: id,\n        site: claimed.origin,\n        method,\n        step: "login",',
    suites: [MOTS_DE_PASSE],
  },
  {
    name: "installer ou mettre à jour une fiche, refusé par le registre, répond 500",
    group: "catalogue",
    file: ROUTES_DU_CATALOGUE,
    from: "  const sansTrace = refusSansTrace(context, error);\n  if (sansTrace) return sansTrace;\n",
    to: "",
    suites: [CAS_NOMMES],
  },
  {
    name: "les arrivées du catalogue s'écrivent hors de la transaction de l'installation",
    group: "catalogue",
    file: INSTALLATION,
    from: "    await inscriptions(\n      createAuditStore(transaction as unknown as Database),\n",
    to: "    await inscriptions(\n      { insert: (event) => createAuditStore(database).insert(event) },\n",
    suites: [CAS_NOMMES],
  },
  {
    name: "la mise à jour d'une fiche n'écrit pas sa trace",
    group: "catalogue",
    file: MISE_A_JOUR,
    from: "        [...journal].map(([agentId, note]) => {",
    to: "        [...journal].slice(0, 0).map(([agentId, note]) => {",
    suites: [CAS_NOMMES],
  },
  {
    name: "le lien ne dépense pas son code",
    group: "liaison",
    file: LIENS_DE_MESSAGERIE,
    from: "        if (code) {\n          const [depense] = await tx",
    to: "        if (code && false) {\n          const [depense] = await tx",
    suites: [CAS_NOMMES],
  },
  {
    name: "le code d'une messagerie se dépense avant le lien, et un refus le perd",
    group: "liaison",
    file: OPENTAG,
    from: "    await deps.store.bind(\n      {\n        ...scope,\n        transport: sender.transport,",
    to: "    await deps.store.consumeChallenge(code, challenge.ownerUserId);\n    await deps.store.bind(\n      {\n        ...scope,\n        transport: sender.transport,",
    suites: [CAS_NOMMES],
  },
  {
    name: "un lien refusé par le registre dit de créer un nouveau code",
    group: "liaison",
    file: OPENTAG,
    from: "Your link code still works: send it again in a moment.",
    to: "Create a new link code and try again later.",
    suites: [CAS_NOMMES],
  },
  {
    name: "la vérification par SMS se dépense avant le lien",
    group: "liaison",
    file: ROUTES_DES_LIENS,
    from: "     * ne le reprend pas : la personne recommence la vérification depuis le début.\n     */\n    return c.json(",
    to: "     * ne le reprend pas : la personne recommence la vérification depuis le début.\n     */\n    await deps.store.consumeChallenge(challenge.id, c.var.actor.id);\n    return c.json(",
    suites: [CAS_NOMMES],
  },
  {
    name: "la réinitialisation compte des conversations qu'elle ne supprime pas",
    group: "réinitialisation",
    file: REINITIALISER,
    from: "          if (await softDeleteChannel(transaction, actor, channelId))\n            removed.push(channelId);",
    to: "          removed.push(channelId);",
    suites: [CAS_NOMMES],
  },
  {
    name: "la réinitialisation ne purge pas les sous-fils de ses conversations",
    group: "réinitialisation",
    file: REINITIALISER,
    from: "        await afterDeleted?.(channelId).catch((error: unknown) =>",
    to: "        await Promise.resolve().catch((error: unknown) =>",
    suites: [CAS_NOMMES],
  },
  {
    name: "une ligne d'une transaction est entendue à son écriture",
    group: "sorties du registre",
    file: REGISTRE,
    from: "      if (!apresValidation(database, () => diffuser(entendue)))\n        diffuser(entendue);",
    to: "      diffuser(entendue);",
    suites: [CAS_NOMMES],
  },
  {
    name: "une transaction défaite fait entendre ses lignes",
    group: "sorties du registre",
    file: APRES_VALIDATION,
    from: "      suivre(transaction, file);\n      return fn(transaction);",
    to: "      suivre(transaction, file);\n      return fn(transaction).finally(() => vider(file.splice(0)));",
    suites: [CAS_NOMMES],
  },
  {
    name: "un point de sauvegarde défait fait entendre ses lignes",
    group: "sorties du registre",
    file: APRES_VALIDATION,
    from: "      suivre(imbriquee, sienne);",
    to: "      suivre(imbriquee, file);",
    suites: [CAS_NOMMES],
  },
  {
    name: "un point de sauvegarde n'est pas suivi",
    group: "sorties du registre",
    file: APRES_VALIDATION,
    from: "  const ouvrir = tx.transaction?.bind(tx);\n  if (!ouvrir) return;",
    to: "  const ouvrir = tx.transaction?.bind(tx);\n  if (ouvrir) return;",
    suites: [CAS_NOMMES],
  },
  {
    name: "une lecture échouée recopie le texte de l'erreur au registre",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '        failure: "The read failed.",\n        ...classeDeLEchec(error),',
    to: '        failure: error instanceof Error ? error.message : "The read failed.",\n        ...classeDeLEchec(error),',
    suites: [COMPOSANTS],
  },
  {
    name: "une lecture échouée recopie la plainte de la base au registre",
    group: "composants",
    file: ROUTES_DES_COMPOSANTS,
    from: '        failure: "The read failed.",\n        ...classeDeLEchec(error),',
    to: '        failure: (await import("../db/query-failure")).reasonWithoutStatement(error),\n        ...classeDeLEchec(error),',
    suites: [COMPOSANTS],
  },
  {
    name: "un échec de requête n'est pas reconnu comme tel",
    group: "composants",
    file: ECHECS_DE_REQUETE,
    from: "  if (isQueryFailure(error)) {\n    const errno",
    to: "  if (false) {\n    const errno",
    suites: [COMPOSANTS],
  },
  {
    name: "le Banc d'essai répond 500 à une publication que le magasin refuse",
    group: "composants",
    file: ROUTES_DU_BANC_D_ESSAI,
    from: "      if (error instanceof SandboxedPublicationRefusedError) {\n        return context.json(\n          { ...personError(error.code), error: error.message },\n          409,\n        );\n      }",
    to: "",
    suites: [COMPOSANTS],
  },
  {
    name: "la réinitialisation compte toutes les conversations trouvées, supprimées ou non",
    group: "réinitialisation",
    file: REINITIALISER,
    from: "          if (await softDeleteChannel(transaction, actor, channelId))\n            removed.push(channelId);",
    to: "          await softDeleteChannel(transaction, actor, channelId);\n          removed.push(channelId);",
    suites: [CAS_NOMMES],
  },
  {
    name: "une conversation en lecture seule fait échouer la réinitialisation",
    group: "réinitialisation",
    file: ROUTES_DES_CONVERSATIONS,
    from: "    if (error instanceof GroupRefusedError) return false;\n    throw error;",
    to: "    throw error;",
    suites: [CAS_NOMMES],
  },
  {
    name: "un lien refusé pour une autre raison que le registre ne dépense pas le code",
    group: "liaison",
    file: OPENTAG,
    from: "      await deps.store.consumeChallenge(code, challenge.ownerUserId);\n      return { text: error.message };",
    to: "      return { text: error.message };",
    suites: [CAS_NOMMES],
  },
  {
    name: "le code d'une conversation qui a changé est dépensé",
    group: "liaison",
    file: OPENTAG,
    from: "  if (!scope || scope.threadId !== challenge.threadId)\n    return {\n      text: `That conversation changed.",
    to: "  if (!scope || scope.threadId !== challenge.threadId)\n    return (await deps.store.consumeChallenge(code, challenge.ownerUserId)) && {\n      text: `That conversation changed.",
    suites: [CAS_NOMMES],
  },
  // Prise en main (#909, huitième lot) : 211 et suivants.
  {
    name: "rendre la main ou donner un secret appelle l'ordinateur avant d'écrire sa ligne",
    group: "prise en main",
    file: PASSERELLE,
    from: "    await inscription(auditStore, () => event)(transaction, undefined);\n    return effet();",
    to: "    const fait = await effet();\n    await inscription(auditStore, () => event)(transaction, undefined);\n    return fait;",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "la ligne d'un changement de la prise en main est validée avant l'appel à l'ordinateur",
    group: "prise en main",
    file: PASSERELLE,
    from: "  return auditStore.enTransaction(async (transaction) => {\n    await inscription(auditStore, () => event)(transaction, undefined);\n    return effet();\n  });",
    to: "  await auditStore.enTransaction(async (transaction) => {\n    await inscription(auditStore, () => event)(transaction, undefined);\n  });\n  return effet();",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "le registre de la base n'ouvre pas de transaction pour un changement sans autre écriture",
    group: "prise en main",
    file: REGISTRE,
    from: "    enTransaction: (travail) => database.transaction(travail),\n",
    to: "",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "un refus du registre sur la prise en main répond 500",
    group: "prise en main",
    file: ROUTES_DES_ORDINATEURS,
    from: "  const sansTrace = refusSansTrace(context, error);\n  if (sansTrace) return sansTrace;\n",
    to: "",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "sur un registre sans base, l'ordinateur est appelé avant la ligne",
    group: "prise en main",
    file: PASSERELLE,
    from: "    try {\n      await recordAuditEvent(auditStore, event);\n    } catch (error) {\n      throw new TraceRefuseeError(eventType, error);\n    }\n    return effet();",
    to: "    const fait = await effet();\n    try {\n      await recordAuditEvent(auditStore, event);\n    } catch (error) {\n      throw new TraceRefuseeError(eventType, error);\n    }\n    return fait;",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "le secret tapé est recopié au registre",
    group: "prise en main",
    file: PASSERELLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "          reason: `${text.length} characters`,",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "          reason: `${text}`,",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "un changement de la prise en main se fait sans sa ligne",
    group: "prise en main",
    file: PASSERELLE,
    from: "    await inscription(auditStore, () => event)(transaction, undefined);\n    return effet();\n  });",
    to: "    return effet();\n  });",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "demander de l'aide écrit encore sa ligne en strict, après la demande",
    group: "prise en main",
    file: PASSERELLE,
    from: '      await writeControlNotice(auditStore, "computer.help_requested", {\n        seat,\n        actor,\n        reason,\n      });',
    to: '      await recordAuditEvent(\n        auditStore,\n        controlEvent("computer.help_requested", { seat, actor, reason }),\n      );',
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "annuler la demande d'aide écrit encore sa ligne en strict, après l'annulation",
    group: "prise en main",
    file: PASSERELLE,
    from: '      await writeControlNotice(auditStore, "computer.help_cancelled", {\n        seat,\n        actor,\n      });',
    to: '      await recordAuditEvent(\n        auditStore,\n        controlEvent("computer.help_cancelled", { seat, actor }),\n      );',
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "demander un secret écrit encore sa ligne en strict, après la demande",
    group: "prise en main",
    file: PASSERELLE,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: '      await writeControlNotice(auditStore, "computer.secret_requested", {\n        seat,\n        actor,\n        reason: `${input.label} (into ${input.ref})`,\n      });',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: '      await recordAuditEvent(\n        auditStore,\n        controlEvent("computer.secret_requested", {\n          seat,\n          actor,\n          reason: `${input.label} (into ${input.ref})`,\n        }),\n      );',
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "un constat de la prise en main n'écrit plus sa ligne",
    group: "prise en main",
    file: PASSERELLE,
    from: '): Promise<void> {\n  await auMieux(\n    auditStore,\n    "computer-audit-write-failed",\n    controlEvent(eventType, entry),\n  );\n}',
    to: "): Promise<void> {\n  return;\n}",
    suites: [PRISE_EN_MAIN],
  },
  // Prise en main et règles d'équipe (#909, neuvième lot) : 222 et suivants.
  {
    name: "prendre la main donne la main avant d'écrire sa ligne, en strict après elle",
    group: "prise en main",
    file: PASSERELLE,
    from: '      return controlChange(\n        auditStore,\n        "computer.control_taken",\n        { seat, actor, reason },\n        prendre,\n      );',
    to: '      const state = await prendre();\n      await recordAuditEvent(\n        auditStore,\n        controlEvent("computer.control_taken", { seat, actor, reason }),\n      );\n      return state;',
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "prendre la main est un constat : faite, sa ligne au mieux",
    group: "prise en main",
    file: PASSERELLE,
    from: '      return controlChange(\n        auditStore,\n        "computer.control_taken",\n        { seat, actor, reason },\n        prendre,\n      );',
    to: '      const state = await prendre();\n      await writeControlNotice(auditStore, "computer.control_taken" as never, {\n        seat,\n        actor,\n        reason,\n      });\n      return state;',
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "la ligne de la prise ne dit plus la raison de la demande",
    group: "prise en main",
    file: PASSERELLE,
    from: "        { seat, actor, reason },\n        prendre,",
    to: "        { seat, actor },\n        prendre,",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "une lecture de l'état qui échoue fait échouer la prise",
    group: "prise en main",
    file: PASSERELLE,
    from: "        (state) => state.request?.reason,\n        () => undefined,\n      );",
    to: "        (state) => state.request?.reason,\n      );",
    suites: [PRISE_EN_MAIN],
  },
  {
    name: "la ligne stricte des règles d'équipe lève l'erreur brute de la base (500)",
    group: "règles d'équipe",
    file: VALIDATIONS,
    from: '  if (trace === "stricte") await inscrire(tx, event);',
    to: '  if (trace === "stricte")\n    await recordAuditEvent(createAuditStore(tx as unknown as Database), event);',
    suites: [CAS_NOMMES],
  },
  {
    name: "poser des règles d'équipe écrit sa ligne au mieux",
    group: "règles d'équipe",
    file: VALIDATIONS,
    from: '        ...(authoring ? { authoring } : {}),\n      },\n    },\n    "stricte",',
    to: '        ...(authoring ? { authoring } : {}),\n      },\n    },\n    "au mieux",',
    suites: [CAS_NOMMES],
  },
  {
    name: "une mise à jour d'une fiche révoque ses règles au mieux",
    group: "règles d'équipe",
    file: VALIDATIONS,
    from: '  trace: "stricte" | "au mieux" = "stricte",',
    to: '  trace: "stricte" | "au mieux" = "au mieux",',
    suites: [CAS_NOMMES],
  },
  {
    name: "supprimer un collègue IA du catalogue révoque ses règles en strict, et échoue registre en panne",
    group: "règles d'équipe",
    file: RETRAIT_DU_CATALOGUE,
    from: '    },\n    "au mieux",\n  );',
    to: "    },\n  );",
    suites: [CAS_NOMMES],
  },
  {
    name: "la ligne au mieux des règles s'écrit sans point de sauvegarde",
    group: "règles d'équipe",
    file: VALIDATIONS,
    from: "    insert: (ligne) =>\n      tx.transaction((point) =>\n        createAuditStore(point as unknown as Database).insert(ligne),\n      ),",
    to: "    insert: (ligne) =>\n      createAuditStore(tx as unknown as Database).insert(ligne),",
    suites: [CAS_NOMMES],
  },
  // Les réglages et les règles des validations (#909, dixième lot) : 231 et suivants.
  {
    name: "relâcher ses réglages s'écrit sans sa ligne",
    group: "validations",
    file: VALIDATIONS,
    from: "        const ouvre = preferencesOuvrent(current, next);\n        if (ouvre) await inscrire(tx, event);",
    to: "        const ouvre = preferencesOuvrent(current, next);",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "ne faire que fermer ses réglages s'écrit en strict, et échoue registre en panne",
    group: "validations",
    file: VALIDATIONS,
    from: "        const ouvre = preferencesOuvrent(current, next);\n        if (ouvre) await inscrire(tx, event);",
    to: "        const ouvre = preferencesOuvrent(current, next);\n        await inscrire(tx, event);",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "relâcher la vigilance n'ouvre plus rien",
    group: "validations",
    file: VALIDATIONS,
    from: "    (avant.enabled && !apres.enabled) ||\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "couper la relecture automatique n'ouvre plus rien",
    group: "validations",
    file: VALIDATIONS,
    from: "    (avant.autoReview && !apres.autoReview) ||\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "les commandes de l'ordinateur se comparent à l'envers",
    group: "validations",
    file: VALIDATIONS,
    from: "    RANG_DES_COMMANDES[apres.hostCommands] <\n",
    to: "    RANG_DES_COMMANDES[apres.hostCommands] >\n",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "l'interrupteur de la vigilance s'écrit à part, avant les réglages et leur ligne",
    group: "validations",
    file: SERVICE_DES_VALIDATIONS,
    from: "      const saved = await store.policy.setPreferences(ownerUserId, input);",
    to: "      if (input.enabled !== undefined)\n        await store.setEnabled(ownerUserId, input.enabled);\n      const saved = await store.policy.setPreferences(ownerUserId, input);",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "un geste d'arrêt des validations ne compte plus sa ligne manquée",
    group: "validations",
    file: VALIDATIONS,
    from: "    ? {}\n    : { notRecorded: 1 };",
    to: "    ? {}\n    : {};",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "rouvrir un réglage de l'équipe s'écrit sans sa ligne",
    group: "validations",
    file: VALIDATIONS,
    from: "        const ouvre = reglagesDEquipeOuvrent(current, next);\n        if (ouvre) await inscrire(tx, event);",
    to: "        const ouvre = reglagesDEquipeOuvrent(current, next);",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "rendre aux membres leurs règles personnelles n'ouvre plus rien",
    group: "validations",
    file: VALIDATIONS,
    from: "    avant.customRulesEnabled !== apres.customRulesEnabled ||",
    to: "    (avant.customRulesEnabled && !apres.customRulesEnabled) ||",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "ne plus imposer la relecture automatique n'ouvre plus rien",
    group: "validations",
    file: VALIDATIONS,
    from: "    (avant.enforceAutoReview && !apres.enforceAutoReview) ||\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "relever le plafond des commandes n'ouvre plus rien",
    group: "validations",
    file: VALIDATIONS,
    from: "    RANG_DES_COMMANDES[apres.hostCommandsCap] <\n      RANG_DES_COMMANDES[avant.hostCommandsCap] ||\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "rouvrir une catégorie n'ouvre plus rien",
    group: "validations",
    file: VALIDATIONS,
    from: " ||\n    [...categories].some((kind) => !(rang(apres, kind) >= rang(avant, kind)))",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une catégorie que l'administrateur n'a pas réglée vaut « ouverte »",
    group: "validations",
    file: VALIDATIONS,
    from: "      ] ?? DEFAULT_ACTION_KIND_POLICY\n",
    to: '      ] ?? "open"\n',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "poser une règle personnelle écrit sa ligne au mieux",
    group: "validations",
    file: VALIDATIONS,
    from: "          .values({ id: crypto.randomUUID(), ownerUserId: owner, ...input })\n          .returning();\n        if (!row) throw new ApprovalNotFoundError();\n        await inscrire(tx, {",
    to: '          .values({ id: crypto.randomUUID(), ownerUserId: owner, ...input })\n          .returning();\n        if (!row) throw new ApprovalNotFoundError();\n        await auMieux(audit, "approval-audit-write-failed", {',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "poser une règle d'équipe écrit sa ligne au mieux",
    group: "validations",
    file: VALIDATIONS,
    from: "          .values({ id: crypto.randomUUID(), createdBy: by, ...input })\n          .returning();\n        if (!row) throw new ApprovalNotFoundError();\n        await inscrire(tx, {",
    to: '          .values({ id: crypto.randomUUID(), createdBy: by, ...input })\n          .returning();\n        if (!row) throw new ApprovalNotFoundError();\n        await auMieux(audit, "approval-audit-write-failed", {',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une règle resserrée qui change de collègue IA reste un arrêt",
    group: "validations",
    file: VALIDATIONS,
    from: "    avant.botId === apres.botId &&\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une règle resserrée qui change d'outil reste un arrêt",
    group: "validations",
    file: VALIDATIONS,
    from: "    avant.toolRef === apres.toolRef &&\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une règle resserrée qui change d'effet reste un arrêt",
    group: "validations",
    file: VALIDATIONS,
    from: "    avant.effect === apres.effect &&\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une règle resserrée qui change de cible reste un arrêt",
    group: "validations",
    file: VALIDATIONS,
    from: "    avant.scope === apres.scope &&\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une règle se resserre à l'envers",
    group: "validations",
    file: VALIDATIONS,
    from: "    RANG_DES_REGLES[apres.behaviour] > RANG_DES_REGLES[avant.behaviour]",
    to: "    RANG_DES_REGLES[apres.behaviour] < RANG_DES_REGLES[avant.behaviour]",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "resserrer une règle personnelle s'écrit en strict, et échoue registre en panne",
    group: "validations",
    file: VALIDATIONS,
    from: '          payload: { change: "updated", layer: "personal", changed: input },\n        };\n        const arret = regleResserree(current, row);\n        if (!arret) await inscrire(tx, event);',
    to: '          payload: { change: "updated", layer: "personal", changed: input },\n        };\n        const arret = regleResserree(current, row);\n        await inscrire(tx, event);',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "modifier une règle d'équipe s'écrit sans sa ligne",
    group: "validations",
    file: VALIDATIONS,
    from: "            after: await teamRuleRows(executor),\n          },\n        };\n        const arret = regleResserree(current, row);\n        if (!arret) await inscrire(tx, event);",
    to: "            after: await teamRuleRows(executor),\n          },\n        };\n        const arret = regleResserree(current, row);",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "révoquer toute règle d'équipe est un arrêt, même celle qui demande",
    group: "validations",
    file: VALIDATIONS,
    from: '        const arret = row.behaviour === "allow";',
    to: "        const arret = true;",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "révoquer une règle d'équipe qui autorise s'écrit en strict, et échoue registre en panne",
    group: "validations",
    file: VALIDATIONS,
    from: '        const arret = row.behaviour === "allow";',
    to: "        const arret = false;",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "retirer un accord donné pour une conversation écrit encore sa ligne en strict, après lui",
    group: "validations",
    file: VALIDATIONS,
    from: '      return arretInscrit(audit, {\n        eventType: "approval.rule_changed",',
    to: '      return recordAuditEvent(audit, {\n        eventType: "approval.rule_changed",',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "une demande retirée écrit encore sa ligne en strict, après son retrait",
    group: "validations",
    file: VALIDATIONS,
    from: '        await auMieux(audit, "approval-audit-write-failed", {\n          eventType: "approval.withdrawn",',
    to: '        await recordAuditEvent(audit, {\n          eventType: "approval.withdrawn",',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "les consignes de la relecture écrivent leur ligne brute (500)",
    group: "validations",
    file: VALIDATIONS,
    from: '        await inscrire(tx, {\n          eventType: "approval.guidance_changed",',
    to: '        await recordAuditEvent(createAuditStore(tx as unknown as Database), {\n          eventType: "approval.guidance_changed",',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "les routes des validations répondent 500 à un refus du registre",
    group: "validations",
    file: ROUTES_DES_VALIDATIONS,
    from: "      refusSansTrace(context, error) ??\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "les règles d'équipe depuis une phrase répondent 500 à un refus du registre",
    group: "validations",
    file: REGLES_EN_PHRASE,
    from: "      refusSansTrace(context, error) ??\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "les consignes de la relecture répondent 500 à un refus du registre",
    group: "validations",
    file: CONSIGNES_DU_RELECTEUR,
    from: "      refusSansTrace(context, error) ??\n",
    to: "",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "révoquer une règle d'équipe ne dit plus la ligne manquée",
    group: "validations",
    file: ROUTES_DES_VALIDATIONS,
    from: '    const fait = await service.revokeTeamRule(\n      context.var.actor.id,\n      context.req.param("id"),\n    );\n    return context.json({ revoked: true, ...fait });',
    to: '    await service.revokeTeamRule(\n      context.var.actor.id,\n      context.req.param("id"),\n    );\n    return context.json({ revoked: true });',
    suites: [VALIDATIONS_TESTS],
  },
  // Suites de la revue de la PR 1734 : 262 et suivants.
  {
    name: "couper les règles personnelles des membres n'ouvre plus rien, leurs retenues tombent sans ligne",
    group: "validations",
    file: VALIDATIONS,
    from: "    avant.customRulesEnabled !== apres.customRulesEnabled ||",
    to: "    (!avant.customRulesEnabled && apres.customRulesEnabled) ||",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "ne faire que fermer les réglages de l'équipe s'écrit en strict, et échoue registre en panne",
    group: "validations",
    file: VALIDATIONS,
    from: "        const ouvre = reglagesDEquipeOuvrent(current, next);\n        if (ouvre) await inscrire(tx, event);",
    to: "        const ouvre = reglagesDEquipeOuvrent(current, next);\n        await inscrire(tx, event);",
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "modifier une règle personnelle s'écrit sans sa ligne",
    group: "validations",
    file: VALIDATIONS,
    from: '          payload: { change: "updated", layer: "personal", changed: input },\n        };\n        const arret = regleResserree(current, row);\n        if (!arret) await inscrire(tx, event);',
    to: '          payload: { change: "updated", layer: "personal", changed: input },\n        };\n        const arret = regleResserree(current, row);',
    suites: [VALIDATIONS_TESTS],
  },
  {
    name: "resserrer une règle d'équipe s'écrit en strict, et échoue registre en panne",
    group: "validations",
    file: VALIDATIONS,
    from: "            after: await teamRuleRows(executor),\n          },\n        };\n        const arret = regleResserree(current, row);\n        if (!arret) await inscrire(tx, event);",
    to: "            after: await teamRuleRows(executor),\n          },\n        };\n        const arret = regleResserree(current, row);\n        await inscrire(tx, event);",
    suites: [VALIDATIONS_TESTS],
  },
  // Les décisions et les règles personnelles révoquées (#909, onzième lot) : 266 et suivants.
  {
    name: "autoriser une demande lève l'erreur brute de la base (500)",
    group: "décisions",
    file: VALIDATIONS,
    from: "        } else await inscrire(tx, decidee);",
    to: "        } else\n          await recordAuditEvent(\n            createAuditStore(tx as unknown as Database),\n            decidee,\n          );",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "autoriser une demande se fait registre en panne, sa ligne au mieux",
    group: "décisions",
    file: VALIDATIONS,
    from: "        } else await inscrire(tx, decidee);",
    to: "        } else await inscrireAuMieux(tx, decidee);",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "« Je l'ai fait moi-même » passe pour un arrêt",
    group: "décisions",
    file: VALIDATIONS,
    from: '        if (decision === "deny") {\n          manquees +=',
    to: '        if (decision === "deny" || decision === "handled") {\n          manquees +=',
    suites: [DECISIONS_TESTS],
  },
  {
    name: "refuser une demande s'écrit en strict, et échoue registre en panne",
    group: "décisions",
    file: VALIDATIONS,
    from: "          manquees += (await inscrireAuMieux(tx, decidee)).notRecorded ?? 0;",
    to: "          await inscrire(tx, decidee);",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "la ligne d'une décision refusée par le registre ne se compte plus",
    group: "décisions",
    file: VALIDATIONS,
    from: "          manquees += (await inscrireAuMieux(tx, decidee)).notRecorded ?? 0;",
    to: "          await inscrireAuMieux(tx, decidee);",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "la ligne de l'action refusée s'écrit en strict, et défait le refus",
    group: "décisions",
    file: VALIDATIONS,
    from: "                await inscrireAuMieux(tx, {\n                  ...request.action.declined,",
    to: "                await (async (t, ligne): Promise<LigneManquee> => {\n                  await inscrire(t, ligne);\n                  return {};\n                })(tx, {\n                  ...request.action.declined,",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "la ligne de l'action refusée ne se compte plus",
    group: "décisions",
    file: VALIDATIONS,
    from: "          if (request.action.declined)\n            manquees +=",
    to: "          if (request.action.declined)\n            void",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "le magasin ne rend plus les lignes manquées d'un refus",
    group: "décisions",
    file: VALIDATIONS,
    from: "        return { ...updated, ...(manquees ? { notRecorded: manquees } : {}) };",
    to: "        return updated;",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "la réponse d'une décision ne dit plus la ligne manquée",
    group: "décisions",
    file: ROUTES_DES_VALIDATIONS,
    from: "      status,\n      ...(notRecorded ? { notRecorded } : {}),\n",
    to: "      status,\n",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "révoquer toute règle à soi est un arrêt, même celle qui retient",
    group: "décisions",
    file: VALIDATIONS,
    from: '        const autorisait = row.behaviour === "allow";',
    to: "        const autorisait = true;",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "révoquer une règle à soi qui autorise s'écrit en strict, et échoue registre en panne",
    group: "décisions",
    file: VALIDATIONS,
    from: '        const autorisait = row.behaviour === "allow";',
    to: "        const autorisait = false;",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "révoquer une règle à soi qui retient s'écrit sans sa ligne",
    group: "décisions",
    file: VALIDATIONS,
    from: "        if (!autorisait) await inscrire(tx, event);\n",
    to: "",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "la ligne d'une règle à soi révoquée montre sa portée en clair",
    group: "décisions",
    file: VALIDATIONS,
    from: "              scope: maskSecretsInText(row.scope),\n              behaviour: row.behaviour,",
    to: "              scope: row.scope,\n              behaviour: row.behaviour,",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "révoquer une règle à soi ne dit plus la ligne manquée",
    group: "décisions",
    file: ROUTES_DES_VALIDATIONS,
    from: '    const fait = await service.revoke(\n      context.var.actor.id,\n      context.req.param("id"),\n    );\n    return context.json({ revoked: true, ...fait });',
    to: '    await service.revoke(context.var.actor.id, context.req.param("id"));\n    return context.json({ revoked: true });',
    suites: [DECISIONS_TESTS],
  },
  {
    name: "une demande retirée dès son ouverture s'écrit en strict : le collègue IA consulté ne s'arrête plus",
    group: "décisions",
    file: VALIDATIONS,
    from: '          await inscrireAuMieux(tx, {\n            eventType: "approval.withdrawn",',
    to: '          await inscrire(tx, {\n            eventType: "approval.withdrawn",',
    suites: [DECISIONS_TESTS],
  },
  {
    name: "une demande retirée dès son ouverture n'écrit plus sa ligne",
    group: "décisions",
    file: VALIDATIONS,
    from: "        if (opened && retrait)\n",
    to: "        if (opened && retrait && false)\n",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "remplacer une carte Grist lève l'erreur brute de la base",
    group: "décisions",
    file: VALIDATIONS,
    from: '  await inscrire(tx, {\n    eventType: "approval.withdrawn",',
    to: '  await recordAuditEvent(createAuditStore(tx as unknown as Database), {\n    eventType: "approval.withdrawn",',
    suites: [DECISIONS_TESTS],
  },
  {
    name: "remplacer une carte Grist se fait registre en panne, sa ligne au mieux",
    group: "décisions",
    file: VALIDATIONS,
    from: '  await inscrire(tx, {\n    eventType: "approval.withdrawn",',
    to: '  await inscrireAuMieux(tx, {\n    eventType: "approval.withdrawn",',
    suites: [DECISIONS_TESTS],
  },
  {
    name: "une carte Grist que le registre n'a pas laissé remplacer ne se dit plus au journal",
    group: "décisions",
    file: SERVICE_DES_VALIDATIONS,
    from: "          if (error instanceof TraceRefuseeError) journaliserLeRefus(error);\n",
    to: "",
    suites: [DECISIONS_TESTS],
  },
  {
    name: "autoriser depuis une messagerie, refusé par le registre, finit le tour en erreur",
    group: "décisions",
    file: OPENTAG,
    from: "    if (!(error instanceof TraceRefuseeError)) throw error;\n    journaliserLeRefus(error);\n    return {\n      text: `Rien n'a été décidé",
    to: "    throw error;\n    return {\n      text: `Rien n'a été décidé",
    suites: [LIVRAISON],
  },
  {
    name: "autoriser depuis une messagerie dit « registre » pour toute autre panne",
    group: "décisions",
    file: OPENTAG,
    from: "    if (!(error instanceof TraceRefuseeError)) throw error;\n    journaliserLeRefus(error);\n    return {\n      text: `Rien n'a été décidé",
    to: "    journaliserLeRefus(error as TraceRefuseeError);\n    return {\n      text: `Rien n'a été décidé",
    suites: [LIVRAISON],
  },
  {
    name: "autoriser depuis une messagerie, refusé par le registre, ne se dit plus au journal",
    group: "décisions",
    file: OPENTAG,
    from: "    if (!(error instanceof TraceRefuseeError)) throw error;\n    journaliserLeRefus(error);\n    return {\n      text: `Rien n'a été décidé",
    to: "    if (!(error instanceof TraceRefuseeError)) throw error;\n    return {\n      text: `Rien n'a été décidé",
    suites: [LIVRAISON],
  },
  {
    name: "l'écran retire la carte Grist que le registre n'a pas laissé décider, et son message avec elle",
    group: "décisions",
    file: VALIDATIONS_A_L_ECRAN,
    from: '  if (failureCode(error) !== "audit.write_failed")\n',
    to: "",
    suites: [CARTE_SANS_TRACE],
  },
  {
    name: "l'écran garde la carte Grist après tout refus, même celui qui vient de l'accès",
    group: "décisions",
    file: VALIDATIONS_A_L_ECRAN,
    from: '  if (failureCode(error) !== "audit.write_failed")\n',
    to: "  if (failureCode(error) === undefined)\n",
    suites: [CARTE_SANS_TRACE],
  },
  {
    name: "la liste d'attente ne transmet plus la raison du refus d'une décision",
    group: "décisions",
    file: VALIDATIONS_A_L_ECRAN,
    from: "    onError: (error, { id }) => recheckGristApproval(queryClient, id, error),",
    to: "    onError: (_, { id }) => recheckGristApproval(queryClient, id),",
    suites: [CARTE_SANS_TRACE],
  },
  {
    name: "la carte d'une conversation ne transmet plus la raison du refus d'une décision",
    group: "décisions",
    file: CARTE_DE_LA_CONVERSATION,
    from: "      onError: (error, { id }) => recheckGristApproval(cache, id, error),",
    to: "      onError: (_, { id }) => recheckGristApproval(cache, id),",
    suites: [CARTE_SANS_TRACE],
  },
  {
    name: "l'écran perd le code d'un refus du serveur",
    group: "décisions",
    file: CLIENT_DE_L_ECRAN,
    from: '    ...(typeof code === "string" ? { code } : {}),\n',
    to: "",
    suites: [CARTE_SANS_TRACE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
