// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la porte des fonctions d'OpenBot non retenues (#206, spec 09 §1) : une clé de
 * `OPENBOT_UPSTREAM_FEATURES` ne rouvre que ses variables, aucune ne rouvre le bureau ni le mobile,
 * une clé inconnue refuse le démarrage ; chaque règle de la table retire ce qu'elle doit, et une
 * variable partagée seulement quand sa valeur nomme la fonction ; `sovereign-defaults.ts` applique la
 * porte à `process.env`, avant tout autre module, et le démarrage nomme ce qu'elle retire ;
 * `/api/capabilities` annonce les clés rouvertes ; et le relevé des lectures voit une variable que la
 * porte ne couvre pas, lue directement, par un nom calculé ou hors des fichiers de la fonction.
 *
 * Escouade (#983), joués en dernier : une image rendue par un outil ne se télécharge du stockage de
 * Composio que si un courtier Composio est construit, la clé `composio` de la porte comprise.
 *
 *   bun server/scripts/mutants-fonctions-non-retenues.ts         # depuis la racine
 *   bun server/scripts/mutants-fonctions-non-retenues.ts 1 4     # seulement ces numéros
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-fonctions-non-retenues.ts   # avec le serveur complet
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ses suites échoue. Sans
 * `TEST_DATABASE_URL`, ceux qui n'ont que la suite du serveur complet sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const SOUVERAIN = "server/tests/sovereign-defaults.test.ts";
const LECTURES = "server/tests/fonctions-non-retenues-lectures.test.ts";
const SANTE = "server/tests/health.test.ts";
const SERVEUR = "server/tests/egress-non-retenu.integration.test.ts";
const COURTIER = "server/tests/images-d-outils-courtier.test.ts";

// Les fichiers mutés.
const PORTE = "server/src/fonctions-non-retenues.ts";
const DEFAUTS = "server/src/sovereign-defaults.ts";
const APP = "server/src/app.ts";
const CONFIG = "server/src/config.ts";
const VOIX = "server/src/voice/config.ts";
const LIVRAISONS = "server/src/delivery/routes.ts";
const INDEX = "server/src/index.ts";
const IMAGES = "server/src/tool-images.ts";

const LA_PORTE_AU_DEMARRAGE =
  "for (const avertissement of avertissementsDeLaFermeture(\n  fermerLesFonctionsNonRetenues(process.env),\n))\n  console.warn(JSON.stringify(avertissement));\n";
const VALEUR_PARTAGEE = "valeur?.trim() === quandElleVaut[nom]";

const MUTANTS: Mutant[] = [
  // --- Une clé qui rouvre trop.
  {
    name: "une clé rouvre toutes les fonctions",
    group: "clé",
    file: PORTE,
    from: "if (cle === undefined || rouvertes.includes(cle)) continue;",
    to: "if (cle === undefined || rouvertes.length > 0) continue;",
    suites: [SOUVERAIN],
  },
  {
    name: "une clé rouvre aussi le bureau et le mobile",
    group: "clé",
    file: PORTE,
    from: "    if (VARIABLES_DU_BUREAU_ET_DU_MOBILE.includes(nom)) {",
    to: "    if (rouvertes.length === 0 && VARIABLES_DU_BUREAU_ET_DU_MOBILE.includes(nom)) {",
    suites: [SOUVERAIN],
  },
  // --- Une variable du bureau ou du mobile qui passe.
  {
    name: "bureau et mobile : OPENBOT_EXPO_PUSH n'est plus retirée, et le push part chez Expo",
    group: "bureau",
    file: PORTE,
    from: '  "OPENBOT_EXPO_PUSH",\n];',
    to: "];",
    suites: [SOUVERAIN],
  },
  {
    name: "bureau et mobile : le relais OAuth des modèles n'est plus retiré",
    group: "bureau",
    file: PORTE,
    from: '  "OPENBOT_MODEL_OAUTH_FILE",\n',
    to: "",
    suites: [SOUVERAIN, LECTURES],
  },
  // --- Une clé inconnue acceptée.
  {
    name: "clé inconnue : elle est acceptée en silence",
    group: "clé inconnue",
    file: PORTE,
    from: "    if (!estUneCle(cle))\n",
    to: "    if (false)\n",
    suites: [SOUVERAIN],
  },
  {
    name: "clé inconnue : « toString » ou « constructor » passent pour une clé",
    group: "clé inconnue",
    file: PORTE,
    from: "return (CLES_DES_FONCTIONS_NON_RETENUES as readonly string[]).includes(cle);",
    to: "return cle in FONCTIONS_NON_RETENUES;",
    suites: [SOUVERAIN],
  },
  {
    name: "clé inconnue : la casse est ignorée, et « COMPOSIO » rouvre Composio",
    group: "clé inconnue",
    file: PORTE,
    from: '.filter((cle) => cle !== "");',
    to: '.filter((cle) => cle !== "").map((cle) => cle.toLowerCase());',
    suites: [SOUVERAIN],
  },
  // --- La table.
  {
    name: "table : un préfixe ne retire plus que le nom exact, et COMPOSIO_API_KEY passe",
    group: "table",
    file: PORTE,
    from: 'variable.endsWith("_") ? nom.startsWith(variable) : nom === variable,',
    to: "nom === variable,",
    suites: [SOUVERAIN],
  },
  {
    name: "table : une variable partagée est retirée quelle que soit sa valeur, OPENBOT_EDITION=team compris",
    group: "table",
    file: PORTE,
    from: VALEUR_PARTAGEE,
    to: "true",
    suites: [SOUVERAIN],
  },
  {
    name: "table : une variable partagée entourée d'espaces n'est plus retirée",
    group: "table",
    file: PORTE,
    from: VALEUR_PARTAGEE,
    to: "valeur === quandElleVaut[nom]",
    suites: [SOUVERAIN],
  },
  {
    name: "table : OPENBOT_BROKER_PROVIDER=composio reste, et refuse le démarrage sans sa clé",
    group: "table",
    file: PORTE,
    from: '    quandElleVaut: { OPENBOT_BROKER_PROVIDER: "composio" },\n',
    to: "",
    suites: [SOUVERAIN],
  },
  {
    name: "table : DELIVERY_PUBLIC_URL, que seul le SMS lit, n'est plus retirée",
    group: "table",
    file: PORTE,
    from: 'variables: ["TWILIO_", "DELIVERY_PUBLIC_URL"],',
    to: 'variables: ["TWILIO_"],',
    suites: [SOUVERAIN, LECTURES],
  },
  {
    name: "table : l'ancien Slack direct reste, et refuse le démarrage",
    group: "table",
    file: PORTE,
    from: '      "SLACK_BOT_TOKEN",\n',
    to: "",
    suites: [SOUVERAIN, LECTURES],
  },
  {
    name: "table : une variable vide est nommée au démarrage",
    group: "table",
    file: PORTE,
    from: "const posee = Boolean(valeur?.trim());",
    to: "const posee = valeur !== undefined;",
    suites: [SOUVERAIN],
  },
  // --- Le démarrage.
  {
    name: "démarrage : les variables du bureau et du mobile ne sont plus nommées",
    group: "démarrage",
    file: PORTE,
    from: "if (fermeture.variablesDuBureauEtDuMobile.length > 0)",
    to: "if (false)",
    suites: [SOUVERAIN],
  },
  {
    name: "démarrage : sovereign-defaults.ts n'applique plus la porte (suite des défauts)",
    group: "démarrage",
    file: DEFAUTS,
    from: LA_PORTE_AU_DEMARRAGE,
    to: "",
    suites: [SOUVERAIN],
  },
  {
    name: "démarrage : sovereign-defaults.ts n'applique plus la porte (serveur complet)",
    group: "démarrage",
    file: DEFAUTS,
    from: LA_PORTE_AU_DEMARRAGE,
    to: "",
    suites: [SERVEUR],
  },
  {
    name: "démarrage : la porte nomme les variables sans les retirer de process.env",
    group: "démarrage",
    file: DEFAUTS,
    from: "  fermerLesFonctionsNonRetenues(process.env),\n",
    to: "  fermerLesFonctionsNonRetenues({ ...process.env }),\n",
    suites: [SERVEUR],
  },
  {
    name: "démarrage : la porte retire sans rien nommer",
    group: "démarrage",
    file: DEFAUTS,
    from: "  console.warn(JSON.stringify(avertissement));\n",
    to: "  void avertissement;\n",
    suites: [SOUVERAIN, SERVEUR],
  },
  // --- Ce que le navigateur lit.
  {
    name: "capacités : /api/capabilities n'annonce plus les clés rouvertes",
    group: "capacités",
    file: APP,
    from: "      upstreamFeatures: config.upstreamFeatures,\n",
    to: "",
    suites: [SOUVERAIN, SANTE],
  },
  {
    name: "capacités : la configuration ne lit plus les clés rouvertes",
    group: "capacités",
    file: CONFIG,
    from: "    upstreamFeatures: clesRouvertes(environment),",
    to: "    upstreamFeatures: [],",
    suites: [SOUVERAIN],
  },
  // --- Le relevé des lectures.
  {
    name: "lectures : la voix lit une variable que la porte ne retire pas",
    group: "lectures",
    file: VOIX,
    from: "const provider = environment.VOICE_PROVIDER?.trim();",
    to: "const provider = (environment.VOICE_PROVIDER ?? environment.VOIX_FOURNISSEUR)?.trim();",
    suites: [LECTURES],
  },
  {
    name: "lectures : le SMS lit par un nom calculé une variable que la porte ne retire pas",
    group: "lectures",
    file: LIVRAISONS,
    from: '    "TWILIO_FROM_NUMBER",\n',
    to: '    "SMS_FROM_NUMBER",\n',
    suites: [LECTURES],
  },
  {
    name: "lectures : index.ts lit une variable non retenue sans que la liste des lectures partagées le sache",
    group: "lectures",
    file: INDEX,
    from: "const inboundEmail = inboundEmailConfigFromEnv(process.env);",
    to: "const inboundEmail = process.env.OPENBOT_INBOUND_EMAIL_DOMAIN ? inboundEmailConfigFromEnv(process.env) : null;",
    suites: [LECTURES],
  },
];

/**
 * Escouade (#983) : les images d'outils, après les mutants de la porte, dont les numéros ne changent
 * pas. Le téléchargeur par défaut ne se mute que sous le serveur complet, dont le relevé refuse la
 * sortie : sous la suite sans base, il partirait vraiment vers Composio.
 */
const POSE_SOUS_GARDE =
  "  telechargeurPose = courtierComposioConstruit(config) ? download : null;";

const MUTANTS_IMAGES_D_OUTILS: Mutant[] = [
  {
    name: "images d'outils : garde retirée, le téléchargeur est posé sans courtier (chemin de copilot.ts)",
    group: "images d'outils",
    file: IMAGES,
    from: POSE_SOUS_GARDE,
    to: "  telechargeurPose = download;",
    suites: [COURTIER],
  },
  {
    name: "images d'outils : garde retirée, le téléchargeur est posé sans courtier (serveur complet)",
    group: "images d'outils",
    file: IMAGES,
    from: POSE_SOUS_GARDE,
    to: "  telechargeurPose = download;",
    suites: [SERVEUR],
  },
  {
    name: "images d'outils : garde retirée, sans téléchargeur posé le téléchargeur par défaut part (serveur complet)",
    group: "images d'outils",
    file: IMAGES,
    from: "  const fetcher = download ?? telechargeurPose;",
    to: "  const fetcher = download ?? telechargeurPose ?? defaultDownload;",
    suites: [SERVEUR],
  },
  {
    name: "images d'outils : la garde lit le courtier actif quel qu'il soit, et un courtier Arcade ouvre les téléchargements",
    group: "images d'outils",
    file: IMAGES,
    from: 'activeProvider(config) === "composio"',
    to: "activeProvider(config) !== null",
    suites: [COURTIER],
  },
  {
    name: "images d'outils : la garde lit la clé arcade de la porte au lieu de la clé composio",
    group: "images d'outils",
    file: IMAGES,
    from: 'config.upstreamFeatures.includes("composio")',
    to: 'config.upstreamFeatures.includes("arcade")',
    suites: [COURTIER],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants([...MUTANTS, ...MUTANTS_IMAGES_D_OUTILS], {
  needsDatabase: new Set([SERVEUR]),
});
