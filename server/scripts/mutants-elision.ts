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
 * `mutants-compte-oauth.ts` (revue de la PR 541).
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
  site(
    "l'aperçu des permissions n'élide plus le titre sans activité",
    "app/src/components/admin/controls/describe-capabilities.tsx",
    `n'enregistre pas l'utilisation \${de(data.activity.unmapped.map((entry) => entry.title).join(", "))}`,
    [GESTION],
  ),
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
    `\`Voir le détail \${de(agent.name)}\``,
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
    `\`Les actions \${de(appTitle)} que \${botName} peut appeler.`,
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
];

/**
 * Escouade (#364) : le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne
 * fait que le contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
