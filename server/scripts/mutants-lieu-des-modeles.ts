// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du lieu de service des modèles (#589) : où chaque modèle est servi, lu de l'adresse écrite
 * sans aucun appel, et le refus d'un modèle servi hors de l'Union européenne quand le déploiement
 * l'exige (`MODELES_EN_UE=exige`).
 *
 * - le choix du lieu (`server/src/lieu-des-modeles.ts`) : les hôtes que le produit connaît, au nom
 *   exact et sans point final ; une adresse locale ou privée, dont un domaine interne comparé sur une
 *   frontière d'étiquette (`.local`, pas `local`, et à la fin du nom, pas au milieu) ;
 * - un lieu inconnu, qui ne compte jamais comme l'Union européenne, pas plus qu'un nom sans
 *   fournisseur dans la liste des modèles autorisés ;
 * - la déclaration de l'exploitant (`MODELES_HOTES_UE`), qui ne contredit pas le produit ;
 * - l'exigence au démarrage (`loadConfig`) : chaque adresse lue, et une adresse locale ou privée
 *   admise seulement si l'exploitant la déclare, puisqu'elle peut relayer plus loin ;
 * - le refus à l'écran (409 `models.outside_eu`, `server/src/admin/routes.ts`), dès une entrée, et
 *   avec l'environnement du déploiement ; tenu par une suite d'intégration : il faut
 *   `TEST_DATABASE_URL` ;
 * - le contrôle d'administrateur sur les deux routes : `GET /api/models/lieux`
 *   (`server/src/model-catalogue.ts`) et l'enregistrement de la liste (le garde du routeur
 *   d'administration) ;
 * - les dates de retrait que donnent les fournisseurs (`retires_at`, `shutdown_date`), lues par le même
 *   catalogue (#1029).
 *
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-lieu-des-modeles.ts        # depuis la racine
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-lieu-des-modeles.ts 1 13   # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Sans
 * `TEST_DATABASE_URL`, les mutants que seule la suite d'intégration voit sont annoncés non mesurés,
 * et le script sort en erreur.
 *
 * Non couvert ici : l'écran (`app/src/components/admin/controls/lieu-des-modeles-section.tsx`), qui ne
 * décide rien et montre ce que le serveur répond (`app/tests/admin-providers.test.tsx`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const LIEU_TESTS = "server/tests/lieu-des-modeles.test.ts";
const CATALOGUE_TESTS = "server/tests/model-catalogue.test.ts";
const CONTROLES_TESTS = "server/tests/enterprise-controls.integration.test.ts";

/** Les suites qui ne tournent qu'avec une base de test. */
const NEEDS_DATABASE = new Set([CONTROLES_TESTS]);

// Les fichiers mutés.
const LIEU = "server/src/lieu-des-modeles.ts";
const CONFIG = "server/src/config.ts";
const ADMIN_ROUTES = "server/src/admin/routes.ts";
const CATALOGUE = "server/src/model-catalogue.ts";

const MUTANTS: Mutant[] = [
  // Le choix du lieu.
  {
    name: "un domaine interne au milieu du nom compte : api.local.exemple.com est servi sur l'instance",
    group: "lieu",
    file: LIEU,
    from: "  return DOMAINES_INTERNES.some((domaine) => nu.endsWith(domaine));",
    to: "  return DOMAINES_INTERNES.some((domaine) => nu.includes(domaine));",
    suites: [LIEU_TESTS],
  },
  {
    name: "un domaine interne se compare sans frontière d'étiquette : modeles.exemplelocal est servi sur l'instance",
    group: "lieu",
    file: LIEU,
    from: '  ".local",\n',
    to: '  "local",\n',
    suites: [LIEU_TESTS],
  },
  {
    name: "l'hôte garde son point final : api.openai.com. n'est plus reconnu hors de l'Union européenne",
    group: "lieu",
    file: LIEU,
    from: '    const hote = new URL(adresse).hostname.toLowerCase().replace(/\\.+$/, "");',
    to: "    const hote = new URL(adresse).hostname.toLowerCase();",
    suites: [LIEU_TESTS],
  },
  {
    name: "172.32/16, hors des plages privées, compte comme servi sur l'instance",
    group: "lieu",
    file: LIEU,
    from: "      a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)",
    to: "      a === 10 || (a === 172 && b >= 16) || (a === 192 && b === 168)",
    suites: [LIEU_TESTS],
  },
  {
    name: "une adresse IPv6 de lien local (fe80::/10) compte comme servie sur l'instance",
    group: "lieu",
    file: LIEU,
    from: '  if (nu.includes(":")) return /^f[cd][0-9a-f]{2}:/.test(nu);',
    to: '  if (nu.includes(":")) return /^f[0-9a-f]{3}:/.test(nu);',
    suites: [LIEU_TESTS],
  },
  {
    name: "une adresse locale ou privée n'est plus reconnue : elle devient de lieu inconnu",
    group: "lieu",
    file: LIEU,
    from: "  if (surLInstance(hote)) {",
    to: "  if (false && surLInstance(hote)) {",
    suites: [LIEU_TESTS],
  },
  {
    name: "l'adresse européenne de Mistral est dite hors de l'Union européenne",
    group: "lieu",
    file: LIEU,
    from: '  "api.eu.mistral.ai": { lieu: "ue", fournisseur: "Mistral" },',
    to: '  "api.eu.mistral.ai": { lieu: "hors-ue", fournisseur: "Mistral" },',
    suites: [LIEU_TESTS],
  },

  // Un lieu inconnu n'est jamais l'Union européenne.
  {
    name: "avec l'exigence, tout ce qui n'est pas connu hors de l'Union européenne est admis",
    group: "inconnu",
    file: LIEU,
    from: '  return !contexte.exige || lieu === "ue";',
    to: '  return !contexte.exige || lieu !== "hors-ue";',
    suites: [LIEU_TESTS],
  },
  {
    name: "un hôte de lieu inconnu est admis avec l'exigence",
    group: "inconnu",
    file: LIEU,
    from: '    hote,\n    origine: null,\n    admis: admisDans("inconnu", contexte),',
    to: "    hote,\n    origine: null,\n    admis: true,",
    suites: [LIEU_TESTS],
  },
  {
    name: "un hôte que l'exploitant n'a pas déclaré compte comme l'Union européenne",
    group: "inconnu",
    file: LIEU,
    from: '  if (contexte.hotesUe.has(hote))\n    return { lieu: "ue",',
    to: '  if (hote)\n    return { lieu: "ue",',
    suites: [LIEU_TESTS],
  },
  {
    name: "un modèle sans fournisseur prend le lieu de l'adresse d'OpenAI, au lieu d'un lieu inconnu",
    group: "inconnu",
    file: LIEU,
    from: "    : lieux.inconnu;",
    to: "    : lieux.parFournisseur.openai;",
    suites: [LIEU_TESTS],
  },

  // La déclaration de l'exploitant.
  {
    name: "un hôte que le produit sait servi hors de l'Union européenne se déclare dans MODELES_HOTES_UE",
    group: "déclaration",
    file: LIEU,
    from: '    if (connu?.lieu === "hors-ue")\n      throw new Error(',
    to: "    if (false)\n      throw new Error(",
    suites: [LIEU_TESTS],
  },

  // L'exigence au démarrage.
  {
    name: "avec l'exigence, une adresse locale ou privée non déclarée est admise (une passerelle qui relaie ailleurs passe)",
    group: "exigence",
    file: LIEU,
    from: "      admis: !contexte.exige || declaree,",
    to: "      admis: true,",
    suites: [LIEU_TESTS],
  },
  {
    name: "déclarer un hôte suffit à admettre toutes les adresses locales ou privées",
    group: "exigence",
    file: LIEU,
    from: "    const declaree = contexte.hotesUe.has(hote);",
    to: "    const declaree = contexte.hotesUe.size > 0;",
    suites: [LIEU_TESTS],
  },
  {
    name: "avec l'exigence, aucune adresse n'est refusée au démarrage",
    group: "exigence",
    file: LIEU,
    from: "  const refuses = usagesDesModeles(environment).filter((usage) => !usage.admis);",
    to: "  const refuses = usagesDesModeles(environment).filter(() => false);",
    suites: [LIEU_TESTS],
  },
  {
    name: "loadConfig démarre malgré le refus des modèles hors de l'Union européenne",
    group: "exigence",
    file: CONFIG,
    from: "  if (modelesHorsUe) throw new Error(modelesHorsUe);",
    to: "  if (false && modelesHorsUe) throw new Error(modelesHorsUe);",
    suites: [LIEU_TESTS],
  },
  {
    name: "MODELES_EN_UE=exige n'exige rien",
    group: "exigence",
    file: LIEU,
    from: "  if (valeur === VALEUR_EXIGE) return true;",
    to: "  if (valeur === VALEUR_EXIGE) return false;",
    suites: [LIEU_TESTS],
  },
  {
    name: "l'adresse de l'OCR n'est plus lue : une OCR hors de l'Union européenne passe l'exigence",
    group: "exigence",
    file: LIEU,
    from: '  ajouter("ocr", "OCR_BASE_URL", ecrite(environment, "OCR_BASE_URL"));\n',
    to: "",
    suites: [LIEU_TESTS],
  },
  {
    name: "le relais vers Google ou xAI est admis avec l'exigence",
    group: "exigence",
    file: LIEU,
    from: "      admis: admisDans(RELAIS.lieu, contexte),",
    to: "      admis: true,",
    suites: [LIEU_TESTS],
  },

  // Le refus à l'écran.
  {
    name: "une liste qui n'a qu'une entrée refusée s'enregistre",
    group: "409",
    file: ADMIN_ROUTES,
    from: "      if (refusees.length > 0)",
    to: "      if (refusees.length > 1)",
    suites: [CONTROLES_TESTS],
  },
  {
    name: "le refus à l'écran lit l'environnement du processus, pas celui du déploiement",
    group: "409",
    file: ADMIN_ROUTES,
    from: '        (parsed.data as EnterpriseSettings["modelAllowlist"]).models,\n        controls.deps.env ?? process.env,',
    to: '        (parsed.data as EnterpriseSettings["modelAllowlist"]).models,\n        process.env,',
    suites: [CONTROLES_TESTS],
  },
  {
    name: "l'écran enregistre une liste qui nomme un modèle hors de l'Union européenne",
    group: "409",
    file: ADMIN_ROUTES,
    from: '    if (key === "modelAllowlist") {\n      const refusees',
    to: '    if (key === "aucuneCle") {\n      const refusees',
    suites: [CONTROLES_TESTS],
  },

  // Le contrôle d'administrateur.
  {
    name: "GET /api/models/lieux répond à toute personne connectée : les hôtes sont nommés à tous",
    group: "administrateur",
    file: CATALOGUE,
    from: '  routes.get("/lieux", (context) => {\n    const denied = requireAdmin(context);\n    if (denied) return denied;\n',
    to: '  routes.get("/lieux", (context) => {\n',
    suites: [LIEU_TESTS],
  },
  {
    name: "le routeur d'administration laisse une personne qui n'est pas administrateur enregistrer la liste",
    group: "administrateur",
    file: ADMIN_ROUTES,
    from: '    if (new URL(context.req.url).pathname.endsWith("/me")) return next();\n    const denied = requireAdmin(context);\n    if (denied) return denied;\n',
    to: '    if (new URL(context.req.url).pathname.endsWith("/me")) return next();\n',
    suites: [CONTROLES_TESTS],
  },

  // Les dates de retrait que donnent les fournisseurs (#1029).
  {
    name: "la date de retrait d'Anthropic (retires_at) n'est plus lue",
    group: "retrait",
    file: CATALOGUE,
    from: "      pastDate(item.retires_at, now) ||\n",
    to: "",
    suites: [CATALOGUE_TESTS],
  },
  {
    name: "la date de retrait d'OpenAI (shutdown_date) n'est plus lue",
    group: "retrait",
    file: CATALOGUE,
    from: "pastDate(item.shutdown_date, now) ||",
    to: "false ||",
    suites: [CATALOGUE_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });
