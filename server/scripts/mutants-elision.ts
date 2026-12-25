// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'élision devant un nom (#557) : la règle de `shared/elision.ts`, puis chaque texte
 * français qui recopie un nom après « de ». Un mutant de site remet « de ${nom} » à la place de
 * `de(nom)` : le test de l'écran qui montre ce texte doit rougir, car il attend « d'Anne ».
 *
 *   bun server/scripts/mutants-elision.ts          # depuis la racine
 *   bun server/scripts/mutants-elision.ts 3 12     # seulement ces numéros
 *
 * Aucune suite d'intégration : le banc n'a pas besoin de `TEST_DATABASE_URL`. L'élision devant le
 * nom de la personne, dans la confirmation de « Révoquer », a déjà son mutant dans
 * `mutants-compte-oauth.ts` (revue de la PR 541) ; celle de `horsDu`, dans `mutants-consultation.ts`.
 *
 * Escouade (#760) : « que » devant un nom (`elide("que", nom)`) ; un mutant de site remet
 * « que ${nom} ». Puis les dernières copies de la règle (`ofProduct`), « de » dans les textes du
 * serveur (le refus hors de l'équipe, le catalogue, le lieu des modèles, la visibilité de La Suite),
 * et le retrait des accents d'un y, dans la règle. Deux textes de `catalogue/fiches.ts` (le
 * fournisseur et le titre d'une application) n'ont pas de mutant : aucune entrée du catalogue des
 * applications qu'une fiche peut demander ne commence par une voyelle, et aucun test ne verrait la
 * différence.
 *
 * Sur le modèle de `mutants-chef-equipe.ts`.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const REGLE = "shared/elision.test.ts";
const GESTION = "app/tests/elision-ecrans-gestion.test.tsx";
const PLACE_RESERVEE = "app/tests/place-reservee.test.tsx";
const CARTE_ACCES = "app/tests/app-access-card.test.tsx";
const CARTE_CONNEXION = "app/tests/connect-app-card.test.tsx";
const QUESTION_DE_GROUPE = "app/tests/group-question.test.tsx";
const SOUS_TACHE = "app/tests/subtask-step.test.tsx";
const ORDINATEUR = "app/tests/computer-calm-start.test.tsx";
const ORDINATEURS = "app/tests/ordinateurs-sans-mise-a-jour.test.tsx";
const PAGE_APPLICATION = "app/tests/personal-app-page.test.tsx";
const DEMANDES_D_ACCES = "app/tests/access-requests.test.tsx";
const ACTION_D_ACCES = "app/tests/app-access-action.test.tsx";
const AJOUT_D_APPLICATION = "app/tests/add-app-starts-sign-in.test.tsx";
const COMPTE_PAR_CLE = "app/tests/brokered-account-row.test.tsx";
const APPRENTISSAGE = "app/tests/apprentissage-pages.test.tsx";
const CONNEXIONS = "app/tests/personal-connections.test.tsx";
const POINT_DE_SUIVI = "app/tests/check-in-offer-card.test.tsx";
const ACTIVITE = "app/tests/activite-validation-en-francais.test.tsx";
const PERSONNES = "app/tests/personnes-retrait-registre.test.tsx";
const CONNEXION = "app/tests/refus-de-connexion-suites.test.tsx";
const MESSAGES = "app/tests/person-messages.test.ts";
const REFUS_DE_POLITIQUE = "server/tests/policy-refusal-french.test.ts";
const GRIST = "server/tests/grist.test.ts";
// Escouade (#760)
const VOS_APPLICATIONS = "app/tests/bot-access-your-apps.test.tsx";
const GERER = "app/tests/bot-manage.test.tsx";
const REACTIONS = "app/tests/reactions.test.tsx";
const EQUIPE = "server/tests/equipe.test.ts";
const CATALOGUE = "server/tests/catalogue-fiches.test.ts";
const LIEU_DES_MODELES = "server/tests/lieu-des-modeles.test.ts";
const VISIBILITE = "server/tests/visibilite-la-suite.test.ts";

/**
 * Le même texte, « de ${nom} » à la place de `${de(nom)}` : l'élision retirée de ce seul site. Le
 * nom peut contenir des parenthèses, sur deux niveaux (`de(liste.map((x) => x.titre).join(", "))`).
 */
function sansElision(texte: string): string {
  const mute = texte.replace(
    /\$\{de\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)\}/,
    (_, nom: string) => `de \${${nom}}`,
  );
  if (mute === texte) throw new Error(`Aucun \${de(…)} dans : ${texte}`);
  return mute;
}

/** Un mutant de site : le texte donné perd son élision, et `suites` doit rougir. */
function site(
  name: string,
  file: string,
  from: string,
  suites: string[],
): Mutant {
  return { name, group: "écran", file, from, to: sansElision(from), suites };
}

/**
 * Escouade (#760) : le même texte, « que ${nom} » à la place de `${elide("que", nom)}`. Le nom peut
 * contenir un niveau de parenthèses.
 */
function sansElisionQue(texte: string): string {
  const mute = texte.replace(
    /\$\{elide\("que", ((?:[^()]|\([^()]*\))*)\)\}/,
    (_, nom: string) => `que \${${nom}}`,
  );
  if (mute === texte)
    throw new Error(`Aucun \${elide("que", …)} dans : ${texte}`);
  return mute;
}

/** Un mutant de site pour « que » : le texte donné perd son élision, et `suites` doit rougir. */
function siteQue(
  name: string,
  file: string,
  from: string,
  suites: string[],
): Mutant {
  return { name, group: "écran", file, from, to: sansElisionQue(from), suites };
}

const ELISION = "shared/elision.ts";

const MUTANTS: Mutant[] = [
  // La règle.
  {
    name: "« de » ne s'élide plus devant une voyelle",
    group: "règle",
    file: ELISION,
    from: "  return ELIDE.test(debut);",
    to: "  return false;",
    suites: [REGLE],
  },
  {
    name: "« de » s'élide devant un h",
    group: "règle",
    file: ELISION,
    from: "[aeiouæœ]|y",
    to: "[aeiouhæœ]|y",
    suites: [REGLE],
  },
  {
    name: "« de » s'élide devant un y suivi d'une voyelle",
    group: "règle",
    file: ELISION,
    from: "|y[^aeiouyæœ])/iu",
    to: "|y)/iu",
    suites: [REGLE],
  },
  {
    name: "une majuscule empêche l'élision",
    group: "règle",
    file: ELISION,
    from: "/iu;",
    to: "/u;",
    suites: [REGLE],
  },
  {
    name: "un accent empêche l'élision",
    group: "règle",
    file: ELISION,
    from: '    .normalize("NFD")\n',
    to: "",
    suites: [REGLE],
  },
  // Escouade (#760, revue de la PR 752) : les accents retirés, un « Ÿ » se lit comme un « Y ».
  {
    name: "un y accentué suivi d'une voyelle élide",
    group: "règle",
    file: ELISION,
    from: '    .replace(/\\p{M}/gu, "");\n',
    to: ";\n",
    suites: [REGLE],
  },
  {
    name: "des guillemets empêchent l'élision",
    group: "règle",
    file: ELISION,
    from: '    .replace(OUVERTURE, "")\n',
    to: "",
    suites: [REGLE],
  },
  {
    name: "un nom vide laisse une espace après « de »",
    group: "règle",
    file: ELISION,
    from: "  if (!texte) return mot;\n",
    to: "",
    suites: [REGLE],
  },

  // Les écrans de gestion.
  // #2240 : la phrase liste les noms après deux-points, il n'y a plus d'élision à perdre.
  {
    name: "l'aperçu des autorisations ne nomme plus celles sans activité",
    group: "écran",
    file: "app/src/components/admin/controls/describe-capabilities.tsx",
    from: `l'utilisation de ces autorisations : \${data.activity.unmapped.map((entry) => entry.title).join(", ")}.`,
    to: "l'utilisation de ces autorisations.",
    suites: [GESTION],
  },
  site(
    "la relecture des droits n'élide plus le nom du collègue IA",
    "app/src/components/manage/describe-grants.tsx",
    `\`Sur l'activité récente \${de(botName)}\``,
    [GESTION],
  ),
  {
    name: "un déclencheur GitHub n'élide plus le dépôt",
    group: "écran",
    file: "app/src/components/responsibilities/triggers.tsx",
    from: "parts.push(t(de(config.repository), ",
    to: `parts.push(t(\`de \${config.repository}\`, `,
    suites: [GESTION],
  },
  site(
    "un déclencheur par courriel n'élide plus le premier expéditeur",
    "app/src/components/responsibilities/triggers.tsx",
    `\`\${de(config.allowedSenders.join(", "))} (authentifiés)\``,
    [GESTION],
  ),
  site(
    "la simulation n'élide plus le groupe",
    "app/src/components/what-if/action-chips.tsx",
    `\`Tout membre \${de(action.group)}\``,
    [GESTION],
  ),
  site(
    "une compétence n'élide plus son titre",
    "app/src/components/skills/edit-skill.tsx",
    `prochaine utilisation \${de(skill.title)}`,
    [APPRENTISSAGE],
  ),
  site(
    "la page Personnes n'élide plus l'adresse dans le nom du formulaire",
    "app/src/routes/_authed/admin/people.tsx",
    `\`Services \${de(person.email)}\``,
    [PERSONNES],
  ),

  // Les collègues IA et leurs conversations.
  site(
    "la carte d'un collègue IA n'élide plus son nom",
    "app/src/components/agents/agent-card.tsx",
    `\`Voir le détail \${de(libelle)}\``,
    [PLACE_RESERVEE],
  ),
  site(
    "une question de groupe n'élide plus le nom de qui a répondu",
    "app/src/components/channels/group-chat.tsx",
    `\` · réponse \${de(answeredBy)}\``,
    [QUESTION_DE_GROUPE],
  ),
  site(
    "une consultation n'élide plus le nom du collègue consulté",
    "app/src/components/channels/subtask-step.tsx",
    `\`Réponse \${de(nom)}\``,
    [SOUS_TACHE],
  ),
  {
    name: "la carte du point de suivi n'élide plus le nom du collègue IA",
    group: "écran",
    file: "app/src/lib/copilot/check-in-offer-tool.tsx",
    from: "const deQui = bot ? de(bot) : ",
    to: `const deQui = bot ? \`de \${bot}\` : `,
    suites: [POINT_DE_SUIVI],
  },
  site(
    "le titre d'une exécution n'élide plus le nom de la routine",
    "app/src/lib/i18n/server-words.ts",
    `\`Exécution \${de(title.slice(7))}\``,
    [ACTIVITE],
  ),

  // Les ordinateurs.
  site(
    "l'ordinateur d'un collègue IA n'élide plus son nom",
    "app/src/components/computer/computer-view.tsx",
    `\`l'ordinateur \${de(name)}\``,
    [ORDINATEUR],
  ),
  site(
    "le navigateur d'une personne n'élide plus son nom",
    "app/src/components/manage/computers-page.tsx",
    `\`Le navigateur \${PRODUCT} \${de(owner)}\``,
    [ORDINATEURS],
  ),
  site(
    "l'ordinateur d'une personne n'élide plus son nom",
    "app/src/components/manage/computers-page.tsx",
    `\`L'ordinateur \${de(person)}\``,
    [ORDINATEURS],
  ),
  site(
    "la réinitialisation n'élide plus le nom du collègue IA",
    "app/src/components/manage/computers-page.tsx",
    `\`Réinitialiser le navigateur \${de(nameFor(confirming.botId))} ?\``,
    [ORDINATEURS],
  ),

  // Les applications.
  site(
    "la carte d'accès n'élide plus le nom de l'application",
    "app/src/components/channels/app-access-card.tsx",
    `\`L'état \${de(name)} n'a pas pu être chargé.`,
    [CARTE_ACCES],
  ),
  site(
    "l'usage d'une application n'élide plus son nom",
    "app/src/lib/app-access/queries.ts",
    `\`L'usage \${de(app)} pour ce collègue IA`,
    [CARTE_ACCES],
  ),
  site(
    "la carte de connexion n'élide plus le lien vers la page de l'application",
    "app/src/components/channels/connect-app-card.tsx",
    `\`Saisissez-la sur la page \${de(title)}\``,
    [CARTE_CONNEXION],
  ),
  site(
    "la carte de connexion n'élide plus l'attente",
    "app/src/components/channels/connect-app-card.tsx",
    `\`En attente \${de(title)}…\``,
    [CARTE_CONNEXION],
  ),
  site(
    "la page d'une application pour un collègue IA n'élide plus sa description",
    "app/src/components/manage/plugin-bot-page.tsx",
    `\`Les actions \${de(appTitle)} \${elide("que", botName)} peut appeler.`,
    [PAGE_APPLICATION],
  ),
  siteQue(
    "la page d'une application pour un collègue IA n'élide plus « que » devant son nom",
    "app/src/components/manage/plugin-bot-page.tsx",
    `\`Les actions \${de(appTitle)} \${elide("que", botName)} peut appeler.`,
    [PAGE_APPLICATION],
  ),
  site(
    "la recherche des actions n'élide plus le nom de l'application",
    "app/src/components/manage/plugin-bot-page.tsx",
    `\`Rechercher dans les actions \${de(appTitle)}\``,
    [PAGE_APPLICATION],
  ),
  site(
    "une demande d'accès n'élide plus le nom de l'application",
    "app/src/components/plugins/access-requests.tsx",
    `en lecture seule \${de(request.appTitle)}. Choisissez`,
    [DEMANDES_D_ACCES],
  ),
  site(
    "l'administrateur ne lit plus l'élision des actions en lecture seule",
    "app/src/components/plugins/app-access-action.tsx",
    `en lecture seule \${de(name)}. Choisissez`,
    [ACTION_D_ACCES],
  ),
  site(
    "l'autorisation par le propriétaire n'élide plus l'attente",
    "app/src/components/plugins/app-access-action.tsx",
    `\n            ? t(\`En attente \${de(name)}…\``,
    [ACTION_D_ACCES],
  ),
  site(
    "la connexion personnelle n'élide plus l'attente",
    "app/src/components/plugins/app-access-action.tsx",
    `\n          ? t(\`En attente \${de(name)}…\``,
    [ACTION_D_ACCES],
  ),
  site(
    "la connexion depuis la carte n'élide plus l'attente",
    "app/src/components/plugins/app-access-action.tsx",
    `\`En attente \${de(access.displayName)}…\``,
    [ACTION_D_ACCES],
  ),
  site(
    "l'annuaire n'élide plus l'attente",
    "app/src/components/plugins/broker-directory.tsx",
    `\`En attente \${de(name)}…\``,
    [AJOUT_D_APPLICATION],
  ),
  site(
    "une clé refusée n'élide plus le nom de l'application",
    "app/src/components/plugins/brokered-account-row.tsx",
    `la vérification auprès \${de(title)}.`,
    [COMPTE_PAR_CLE],
  ),
  site(
    "une clé refusée n'élide plus le nom de l'application, en cause",
    "app/src/components/plugins/brokered-account-row.tsx",
    `de la clé ou \${de(title)} lui-même.`,
    [COMPTE_PAR_CLE],
  ),
  site(
    "une clé que l'application ne sait pas vérifier n'élide plus son nom",
    "app/src/components/plugins/brokered-account-row.tsx",
    `vérifiée auprès \${de(title)}. À ce moment-là`,
    [COMPTE_PAR_CLE],
  ),
  site(
    "une clé non vérifiée n'élide plus le nom de l'application",
    "app/src/components/plugins/brokered-account-row.tsx",
    `vérifiée auprès \${de(title)}.\`,`,
    [COMPTE_PAR_CLE],
  ),
  site(
    "une clé demandée n'élide plus le nom de l'application",
    "app/src/components/plugins/brokered-account-row.tsx",
    `\`Nécessite une clé \${de(title)}.`,
    [COMPTE_PAR_CLE],
  ),
  site(
    "le lien vers la clé n'élide plus le nom de l'application",
    "app/src/components/plugins/brokered-account-row.tsx",
    `\`Obtenir une clé \${de(title)}\``,
    [COMPTE_PAR_CLE],
  ),
  site(
    "la liste des connexions n'élide plus la clé demandée",
    "app/src/lib/connections/rows.ts",
    `\`Demande une clé \${de(server.title)}\``,
    [CONNEXIONS],
  ),
  site(
    "l'ajout d'une application n'élide plus la clé demandée",
    "app/src/lib/plugins/enablement-notes.ts",
    `\`Demande une clé \${de(app.name)}\``,
    [AJOUT_D_APPLICATION],
  ),
  site(
    "l'écran de connexion n'élide plus le fournisseur d'identité",
    "app/src/routes/sign.tsx",
    `\`Ouverture \${de(providerName(provider))}…\``,
    [CONNEXION],
  ),

  // Les textes partagés et ceux du serveur.
  site(
    "un refus de la politique n'élide plus le nom de l'application",
    "shared/policy-refusal.ts",
    `\`\${start}l'outil \${subject.tool} \${de(subject.server)} est bloqué`,
    [REFUS_DE_POLITIQUE],
  ),
  {
    name: "un type de fichier refusé n'élide plus le nom du produit",
    group: "écran",
    file: "shared/person-messages.ts",
    from: `\${elide("que", p.product)} sait lire`,
    to: `que \${p.product} sait lire`,
    suites: [MESSAGES],
  },
  site(
    "une valeur Grist refusée n'élide plus le nom de la colonne",
    "server/src/plugins/grist.ts",
    `\`La valeur \${de(column)} n'est pas un nombre fini.`,
    [GRIST],
  ),
  site(
    "une valeur Grist d'un autre type n'élide plus le nom de la colonne",
    "server/src/plugins/grist.ts",
    `\`La valeur \${de(column)} doit être un texte,`,
    [GRIST],
  ),

  // Escouade (#760) : « que » devant un nom, dans les écrans.
  siteQue(
    "Vos applications n'élide plus « que » devant le nom du collègue IA",
    "app/src/components/bot-profile/access.tsx",
    `\`Activez une application pour \${elide("que", agent.name)} puisse l'utiliser.`,
    [VOS_APPLICATIONS],
  ),
  siteQue(
    "la réinitialisation, dans l'édition personnelle, n'élide plus « que »",
    "app/src/components/bot-profile/manage.tsx",
    `\`Cela supprime ce \${elide("que", agent.name)} a en commun avec vous. Cette action`,
    [GERER],
  ),
  siteQue(
    "la réinitialisation, dans l'édition d'équipe, n'élide plus « que »",
    "app/src/components/bot-profile/manage.tsx",
    `\`Cela supprime ce \${elide("que", agent.name)} a en commun avec vous. Les conversations`,
    [GERER],
  ),
  siteQue(
    "les étapes d'une consultation n'élident plus « que » devant le collègue consulté",
    "app/src/components/channels/subtask-step.tsx",
    `\`Ce \${elide("que", consultation.nom ?? consultation.id)} a fait\``,
    [SOUS_TACHE],
  ),
  siteQue(
    "l'aide de la description des droits n'élide plus « que »",
    "app/src/components/manage/describe-grants.tsx",
    `\`Dites en une phrase ce \${elide("que", botName)} peut faire dans`,
    [GESTION],
  ),
  siteQue(
    "le libellé de la description des droits n'élide plus « que »",
    "app/src/components/manage/describe-grants.tsx",
    `\`Décrire ce \${elide("que", botName)} peut faire\``,
    [GESTION],
  ),
  siteQue(
    "le compte d'équipe n'élide plus « en tant que »",
    "app/src/components/manage/plugin-page.tsx",
    `\` en tant \${elide("que", sharedConnection.displayName)}\``,
    [PAGE_APPLICATION],
  ),
  siteQue(
    "le compte connecté n'élide plus « en tant que »",
    "app/src/components/plugins/brokered-account-row.tsx",
    `\` en tant \${elide("que", identity)}\``,
    [COMPTE_PAR_CLE],
  ),
  siteQue(
    "une réponse illisible de l'organisation n'élide plus « que » devant le nom du produit",
    "shared/person-messages.ts",
    `une réponse \${elide("que", p.product)} ne sait pas lire`,
    [MESSAGES],
  ),

  // Escouade (#760) : « de » devant un nom, dans les écrans.
  site(
    "le libellé d'une réaction n'élide plus le nom du collègue IA",
    "app/src/components/channels/message-reactions.tsx",
    `\`\${words}, réaction \${de(by)}\``,
    [REACTIONS],
  ),
  {
    name: "le navigateur d'une personne au nom vide ne prend plus son adresse",
    group: "écran",
    file: "app/src/components/manage/computers-page.tsx",
    from: "computer.person?.name?.trim() || computer.person?.email?.trim();",
    to: "computer.person?.name ?? computer.person?.email;",
    suites: [ORDINATEURS],
  },

  // Escouade (#760) : les textes du serveur, et la dernière copie de la règle.
  siteQue(
    "le refus hors de l'équipe n'élide plus « que » devant le collègue qui consulte",
    "server/src/agents/equipe.ts",
    `ceux \${elide("que", chef)} peut consulter.`,
    [EQUIPE],
  ),
  {
    name: "l'espace Grist garde sa propre règle d'élision devant le nom du produit",
    group: "serveur",
    file: "server/src/plugins/grist-config.ts",
    from: "  return de(productName());",
    to: `  return /^[aeiouyhàâäéèêëîïôöùûü]/i.test(productName()) ? \`d'\${productName()}\` : \`de \${productName()}\`;`,
    suites: [GRIST],
  },
  site(
    "une fiche écartée n'élide plus le fichier qui a déjà l'identifiant",
    "server/src/catalogue/fiches.ts",
    `est déjà celui \${de(deja)}.`,
    [CATALOGUE],
  ),
  siteQue(
    "le lieu des modèles n'élide plus « que » devant le nom du produit",
    "server/src/lieu-des-modeles.ts",
    `\${elide("que", productName())} sait servi hors`,
    [LIEU_DES_MODELES],
  ),
  site(
    "la visibilité d'un parent dans Docs n'élide plus « de » devant « accès »",
    "server/src/plugins/lasuite-docs.ts",
    `const visible = \`Visible \${de(named)}\`;`,
    [VISIBILITE],
  ),
  site(
    "la visibilité d'un dossier dans Fichiers n'élide plus « de » devant « accès »",
    "server/src/plugins/lasuite-drive.ts",
    `const visible = \`Visible \${de(named)}\`;`,
    [VISIBILITE],
  ),
];

/**
 * Escouade (#364) : le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne
 * fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
