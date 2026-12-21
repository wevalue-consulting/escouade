// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de Légifrance (#1785, spec 25 §1). Ce que le banc tient :
 *
 * - la porte : fermée tant qu'il manque une clé de PISTE ou le nom de la source, avec une phrase qui
 *   nomme ce qui manque ; une valeur de `PISTE_ENVIRONMENT` mal écrite arrête le démarrage ;
 * - les adresses : celles du code, sans redirection, et une réponse trop longue laissée de côté ;
 * - ce qui part : chaque champ dans sa forme, le nom d'un code pris dans la liste de Légifrance, aucune
 *   valeur refusée au registre ;
 * - le plafond : réservé avant la première requête, rendu ensuite ; un quota et un plafond définitifs,
 *   une panne passagère ;
 * - ce qui est rendu : la version à la date, jamais l'article voisin, jamais « en vigueur » dans le
 *   doute, jamais « introuvable » pour une réponse inattendue, « non consolidé » seulement quand LEGI
 *   n'a rien ;
 * - la source classée par service, et `search_texts` fermé pendant une consultation, à la porte comme
 *   dans la liste ;
 * - la partie structurée, lue seulement en dernière ligne et seulement des deux outils qui lisent.
 *
 *   bun server/scripts/mutants-legifrance.ts         # depuis la racine
 *   bun server/scripts/mutants-legifrance.ts 2 3     # seulement ces numéros
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-legifrance.ts   # avec l'intégration
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet le
 * fichier octet pour octet. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const UNIT = "server/tests/legifrance.test.ts";
const ETATS_TEST = "server/tests/legifrance-etats.test.ts";
const MAGASIN = "server/tests/legifrance.integration.test.ts";
const CONTRAT_TEST = "shared/textes-lus.test.ts";
const FIL = "app/tests/legifrance-fil.test.tsx";

// Les fichiers mutés.
const CATALOGUE = "server/src/plugins/catalogue.ts";
const CONFIG = "server/src/config.ts";
const CONFIG_PISTE = "server/src/plugins/legifrance-config.ts";
const ACCES = "server/src/plugins/legifrance-acces.ts";
const DEMANDE = "server/src/plugins/legifrance-demande.ts";
const OUTILS = "server/src/plugins/legifrance.ts";
const ETATS = "server/src/plugins/legifrance-etats.ts";
const SERVICE = "server/src/plugins/source-service.ts";
const CONSULTATION = "server/src/agents/consultation.ts";
const RELANCES = "server/src/plugins/transient.ts";
const CONTRAT = "shared/textes-lus.ts";
const ECRAN = "app/src/components/channels/chat-transcript.tsx";

const MUTANTS: Mutant[] = [
  // --- La porte ---
  {
    name: "Légifrance s'ouvre par son nom seul, sans les clés de PISTE",
    group: "porte",
    file: CATALOGUE,
    from: '  if (entry.transport === "legifrance")\n    return legifranceManque(environment).length === 0;\n',
    to: "",
    suites: [UNIT, MAGASIN],
  },
  {
    name: "les clés de PISTE suffisent, sans nommer la source",
    group: "porte",
    file: CATALOGUE,
    from: '    ...(publicSourceNamed(environment, "legifrance")\n',
    to: "    ...(true\n",
    suites: [UNIT, MAGASIN],
  },
  {
    name: "une clé faite d'espaces compte comme posée",
    group: "porte",
    file: CONFIG_PISTE,
    from: "  const valeur = environment[variable]?.trim();\n",
    to: "  const valeur = environment[variable];\n",
    suites: [UNIT],
  },
  {
    name: "une valeur de PISTE_ENVIRONMENT mal écrite ne ferme pas l'application",
    group: "porte",
    file: CONFIG_PISTE,
    from: "    ...(environnementPisteProbleme(environment)\n",
    to: "    ...(false\n",
    suites: [UNIT],
  },
  {
    name: "une valeur de PISTE_ENVIRONMENT mal écrite n'arrête pas le démarrage",
    group: "porte",
    file: CONFIG,
    from: "  if (pisteProblem) throw new Error(pisteProblem);\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "le bac d'essai demandé appelle la production",
    group: "porte",
    file: CONFIG_PISTE,
    from: "    ? BAC_D_ESSAI\n",
    to: "    ? PRODUCTION\n",
    suites: [UNIT],
  },
  // --- Le réseau ---
  {
    name: "une redirection est suivie",
    group: "reseau",
    file: ACCES,
    from: '      redirect: "manual",\n',
    to: '      redirect: "follow",\n',
    suites: [UNIT],
  },
  {
    name: "une redirection est lue comme une réponse",
    group: "reseau",
    file: ACCES,
    from: "      (response.status >= 300 && response.status < 400)\n",
    to: "      false\n",
    suites: [UNIT],
  },
  {
    name: "une réponse trop longue est lue jusqu'au bout",
    group: "reseau",
    file: ACCES,
    from: "    if (taille > MAX_OCTETS) {\n",
    to: "    if (false) {\n",
    suites: [UNIT],
  },
  {
    name: "un jeton sert à une autre clé que la sienne",
    group: "reseau",
    file: ACCES,
    from: "    jetonGarde.pour === pour &&\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "un jeton est gardé jusqu'à sa dernière seconde",
    group: "reseau",
    file: ACCES,
    from: "const MARGE_MS = 60_000;\n",
    to: "const MARGE_MS = 0;\n",
    suites: [UNIT],
  },
  {
    name: "un jeton révoqué n'est pas redemandé",
    group: "reseau",
    file: ACCES,
    from: "    jetonGarde = null;\n    reponse = await envoyer();\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "toute erreur 400 se lit « ce texte n'existe pas »",
    group: "reseau",
    file: ACCES,
    from: "    if (erreur?.message === TEXTE_ABSENT) return null;\n",
    to: "    if (erreur) return null;\n",
    suites: [UNIT],
  },
  {
    name: "un article absent par une erreur 400 se lit « introuvable »",
    group: "reseau",
    file: ACCES,
    from: '  if (lu === null) throw new RefusLegifrance("reponse-inattendue");\n',
    to: "  if (lu === null) return { article: null, listArticle: [] };\n",
    suites: [UNIT],
  },
  // --- Le plafond et les relances ---
  {
    name: "la place n'est pas réservée avant la première requête",
    group: "plafond",
    file: ACCES,
    from: "  reservees += cout;\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "un appel qui ne tient pas dans le plafond part quand même",
    group: "plafond",
    file: ACCES,
    from: '  if (cout > placesLibres(maintenant)) throw new RefusLegifrance("plafond");\n',
    to: "",
    suites: [UNIT, MAGASIN],
  },
  {
    name: "la place réservée et non employée ne revient pas",
    group: "plafond",
    file: ACCES,
    from: "    reservees -= appel.reste;\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "les requêtes parties ne comptent pas",
    group: "plafond",
    file: ACCES,
    from: "  parties.push(maintenant);\n",
    to: "",
    suites: [UNIT, MAGASIN],
  },
  {
    name: "une référence réserve moins qu'elle ne peut coûter",
    group: "plafond",
    file: OUTILS,
    from: "  return demandes.length * REQUETES_PAR_REFERENCE + codes;\n",
    to: "  return demandes.length + codes;\n",
    suites: [UNIT],
  },
  {
    name: "un quota atteint est dit comme une panne, et relancé",
    group: "plafond",
    file: ACCES,
    from: "    if (response.status === 429) {\n",
    to: "    if (false) {\n",
    suites: [UNIT, MAGASIN],
  },
  {
    name: "un refus définitif n'est pas marqué tel",
    group: "plafond",
    file: OUTILS,
    from: "      : { definitive: true as const }),\n",
    to: "      : {}),\n",
    suites: [UNIT],
  },
  {
    name: "une panne n'est pas relancée",
    group: "plafond",
    file: RELANCES,
    from: "  if (answer.transient === true) return answer.isError;\n",
    to: "",
    suites: [MAGASIN],
  },
  // --- Ce qui part ---
  {
    name: "une phrase passe pour un numéro d'article",
    group: "envoi",
    file: DEMANDE,
    from: "  if (numero.length > NUMERO_MAX || !NUMERO_D_ARTICLE.test(numero))\n",
    to: "  if (numero.length > NUMERO_MAX)\n",
    suites: [UNIT],
  },
  {
    name: "un numéro d'article n'a pas de longueur",
    group: "envoi",
    file: DEMANDE,
    from: "  if (numero.length > NUMERO_MAX || !NUMERO_D_ARTICLE.test(numero))\n",
    to: "  if (!NUMERO_D_ARTICLE.test(numero))\n",
    suites: [UNIT],
  },
  {
    name: "une phrase passe pour un identifiant",
    group: "envoi",
    file: DEMANDE,
    from: "  if (!IDENTIFIANT_D_ARTICLE.test(brut))\n",
    to: "  if (false)\n",
    suites: [UNIT],
  },
  {
    name: "une phrase passe pour un numéro de texte",
    group: "envoi",
    file: DEMANDE,
    from: "    if (!NUMERO_DE_TEXTE.test(propre))\n",
    to: "    if (!propre)\n",
    suites: [UNIT],
  },
  {
    name: "une nature héritée d'un objet passe la liste fermée",
    group: "envoi",
    file: DEMANDE,
    from: "    if (!nature || !Object.hasOwn(NATURES, nature))\n",
    to: "    if (!nature || !(nature in NATURES))\n",
    suites: [UNIT],
  },
  {
    name: "deux désignations à la fois sont départagées au lieu d'être refusées",
    group: "envoi",
    file: DEMANDE,
    from: "  if (facons !== 1 || (articleId && article))\n",
    to: "  if (facons < 1)\n",
    suites: [UNIT],
  },
  {
    name: "une date qui n'existe pas part",
    group: "envoi",
    file: DEMANDE,
    from: '  if (!jourReel(brut)) throw refus(champ, "AAAA-MM-JJ");\n',
    to: "",
    suites: [UNIT],
  },
  {
    name: "les mots d'une recherche partent sans nettoyage",
    group: "envoi",
    file: OUTILS,
    from: '  const mots = typeof args.query === "string" ? plainQuery(args.query) : "";\n',
    to: '  const mots = typeof args.query === "string" ? args.query : "";\n',
    suites: [UNIT],
  },
  {
    name: "les mots d'une recherche n'ont pas de borne",
    group: "envoi",
    file: OUTILS,
    from: "  if (!mots || mots.length > MOTS_MAX)\n",
    to: "  if (!mots)\n",
    suites: [UNIT],
  },
  {
    name: "les natures nominatives du Journal officiel se cherchent",
    group: "envoi",
    file: OUTILS,
    from: '  "CIRCULAIRE",\n',
    to: '  "CIRCULAIRE",\n  "DELEGATION",\n',
    suites: [UNIT],
  },
  // --- Ce qui est rendu ---
  {
    name: "un article d'un numéro voisin est pris pour celui demandé",
    group: "rendu",
    file: DEMANDE,
    from: "cle(article.num) !== cle(numero)",
    to: "cle(article.num) === undefined",
    suites: [UNIT],
  },
  {
    name: "un article d'un autre code est pris pour celui demandé",
    group: "rendu",
    file: OUTILS,
    from: "    liste(titles).some(({ cid }) => cid === code.cid),\n",
    to: "    liste(titles).some(({ cid }) => cid),\n",
    suites: [UNIT],
  },
  {
    name: "un autre article que celui demandé est rendu sous son nom",
    group: "rendu",
    file: OUTILS,
    from: "  if (!estObjet(article) || article.id !== id) throw inattendue();\n",
    to: "  if (!estObjet(article)) throw inattendue();\n",
    suites: [UNIT],
  },
  {
    name: "l'identifiant d'une version rend cette version, même remplacée depuis",
    group: "rendu",
    file: OUTILS,
    from: "    if (version.id === lu.id) return articleConsolide(lu, position, date);\n",
    to: "    if (version.id) return articleConsolide(lu, position, date);\n",
    suites: [UNIT],
  },
  {
    name: "la réponse ne dit pas que la version rendue est une autre",
    group: "rendu",
    file: OUTILS,
    from: "        ...(autreVersion\n",
    to: "        ...(autreVersion && false\n",
    suites: [UNIT],
  },
  {
    name: "un article de loi consolidée désigné par son CID est dit non consolidé",
    group: "rendu",
    file: OUTILS,
    from: "  const consolidees = rendues.filter(estDeLegi).map((article) => ({\n",
    to: "  const consolidees = rendues.filter(() => false).map((article) => ({\n",
    suites: [UNIT],
  },
  {
    name: "un texte que LEGI consolide, sans version à la date, est dit non consolidé",
    group: "rendu",
    file: OUTILS,
    from: "  return publie.hasLoda === true\n",
    to: "  return false\n",
    suites: [UNIT],
  },
  {
    name: "un article d'une autre base passe pour un article du Journal officiel",
    group: "rendu",
    file: OUTILS,
    from: "  if (!estDuJorf(publie)) throw inattendue();\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "aucune référence vérifiée, et l'appel est dit réussi",
    group: "rendu",
    file: OUTILS,
    from: "      throw dernierRefus;\n",
    to: "      registre.length = 0;\n",
    suites: [UNIT],
  },
  {
    name: "un article à astérisque n'est cherché que tel qu'il est écrit",
    group: "rendu",
    file: DEMANDE,
    from: "      .filter((autres) => autres !== etoiles)\n",
    to: "      .filter(() => false)\n",
    suites: [UNIT],
  },
  {
    name: "un article à astérisque, rendu par l'API, est écarté comme un autre",
    group: "rendu",
    file: DEMANDE,
    from: '.replace(/[ *]/g, "")',
    to: '.replace(/[ ]/g, "")',
    suites: [UNIT],
  },
  {
    name: "un nom propre passe dans un numéro d'article",
    group: "envoi",
    file: DEMANDE,
    from: 'const LETTRES = "[A-Z]{1,3}',
    to: 'const LETTRES = "[A-Za-z]{1,9}',
    suites: [UNIT],
  },
  {
    name: "le nota qui limite une vigueur est passé sous silence",
    group: "rendu",
    file: OUTILS,
    from: "      ...(nota ? { nota: true as const } : {}),\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "une panne sur une référence efface les autres",
    group: "rendu",
    file: OUTILS,
    from: '  "reponse-trop-longue",\n  "indisponible",\n',
    to: '  "reponse-trop-longue",\n',
    suites: [UNIT],
  },
  {
    name: "les pannes de suite n'arrêtent pas l'appel",
    group: "rendu",
    file: OUTILS,
    from: "(error.passager && panneAvant)",
    to: "false",
    suites: [UNIT],
  },
  {
    name: "« LOI n° » s'écrit « lOI n° »",
    group: "rendu",
    file: OUTILS,
    from: "titre.replace(/^\\p{L}+/u,",
    to: "titre.replace(/^\\p{L}/u,",
    suites: [UNIT],
  },
  {
    name: "« 11 » rend l'article 1.1",
    group: "rendu",
    file: DEMANDE,
    from: '.replace(/[ *]/g, "")',
    to: '.replace(/[ *.]/g, "")',
    suites: [UNIT],
  },
  {
    name: "deux articles que l'astérisque distingue sont pris pour un seul",
    group: "rendu",
    file: DEMANDE,
    from: "    const etoiles = etoilesDe(article.num);\n",
    to: "    const etoiles = etoilesDe(numero);\n",
    suites: [UNIT],
  },
  {
    name: "un astérisque peut-être omis ne fait pas de doute",
    group: "rendu",
    file: DEMANDE,
    from: "  if (parEcriture.size > 1) {\n",
    to: "  if (parEcriture.size > 9) {\n",
    suites: [UNIT],
  },
  {
    name: "un astérisque que Légifrance n'écrit pas ne fait pas de doute",
    group: "rendu",
    file: DEMANDE,
    from: "  return exacte || etoilesDe(numero) === 0\n",
    to: "  return numero\n",
    suites: [UNIT],
  },
  {
    name: "le doute sur l'article ne change pas le résultat",
    group: "rendu",
    file: OUTILS,
    from: "  if (doute) return aVerifier(trouvee, doute);\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "un identifiant de texte tronqué part vers Légifrance",
    group: "envoi",
    file: DEMANDE,
    from: "TEXT\\d{12}$/",
    to: "TEXT\\d{1,12}$/",
    suites: [UNIT],
  },
  {
    name: "la date d'une version part avec l'identifiant de son texte",
    group: "envoi",
    file: DEMANDE,
    from: "  const id = sansDate(brut);\n",
    to: "  const id = brut;\n",
    suites: [UNIT],
  },
  {
    name: "le texte rendu n'est pas comparé à celui demandé",
    group: "rendu",
    file: OUTILS,
    from: "sansDate(r) === id)",
    to: "r.length > 0)",
    suites: [UNIT],
  },
  {
    name: "l'article rendu n'est pas comparé à celui demandé",
    group: "rendu",
    file: OUTILS,
    from: "  if (lu && lu.id !== id && lu.cid !== id) throw inattendue();\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "les versions rendues ne sont pas comparées au CID demandé",
    group: "rendu",
    file: OUTILS,
    from: "  if (rendues.some((article) => article.cid !== cid)) throw inattendue();\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "deux articles d'un même numéro passent l'un pour l'autre",
    group: "rendu",
    file: OUTILS,
    from: "  return versions.every(({ id }) => siennes.has(id))\n",
    to: "  return siennes.size > 0\n",
    suites: [UNIT],
  },
  {
    name: "un article publié d'un texte consolidé est dit non consolidé",
    group: "rendu",
    file: OUTILS,
    from: "  if (journal?.lu.hasLoda === false) return trouvee;\n",
    to: "  if (journal) return trouvee;\n",
    suites: [UNIT],
  },
  {
    name: "un code abrogé est pris pour celui qui porte son nom aujourd'hui",
    group: "rendu",
    file: OUTILS,
    from: "  const choix = versionPour(codes, date);\n  if (\n",
    to: "  const choix = versionPour([seul], date);\n  if (\n",
    suites: [UNIT],
  },
  {
    name: "deux codes du même nom à la même date ne font pas de doute",
    group: "rendu",
    file: OUTILS,
    from: '    choix.position === "plusieurs" ||\n',
    to: "",
    suites: [UNIT],
  },
  {
    name: "un code « (ancien) » passe pour celui qu'on demande",
    group: "rendu",
    file: OUTILS,
    from: "    return plie(seul.titre) === plie(nom)\n",
    to: "    return seul\n",
    suites: [UNIT],
  },
  {
    name: "une recherche coupée est lue comme complète",
    group: "rendu",
    file: OUTILS,
    from: "Number(reponse.totalArticleResultNumber) > rendus",
    to: "false",
    suites: [UNIT],
  },
  {
    name: "la marque d'une recherche coupée n'est pas lue",
    group: "rendu",
    file: OUTILS,
    from: "resultats.some(({ moreArticle }) => moreArticle === true)",
    to: "false",
    suites: [UNIT],
  },
  {
    name: "de deux textes du même numéro, le premier est pris",
    group: "rendu",
    file: OUTILS,
    from: "  if (trouves.length === 0 || seul(trouves)) return trouves;\n",
    to: "  if (trouves.length > 0 || seul(trouves)) return trouves;\n",
    suites: [UNIT],
  },
  {
    name: "une date qui contredit le titre trouvé ne se voit pas",
    group: "rendu",
    file: OUTILS,
    from: "  return date !== undefined && lue !== null && lue !== date;\n",
    to: "  return false;\n",
    suites: [UNIT],
  },
  {
    name: "un texte qui existe est dit introuvable avant son existence",
    group: "rendu",
    file: OUTILS,
    from: '    ? { absente: "sans-version" }\n',
    to: '    ? { absente: "introuvable" }\n',
    suites: [UNIT],
  },
  {
    name: "une liste de codes incomplète dit « introuvable » d'un code qui existe",
    group: "rendu",
    file: OUTILS,
    from: "  if (parCid.size === 0 || parCid.size < total) throw inattendue();\n",
    to: "",
    suites: [UNIT],
  },
  {
    name: "une réponse sans la liste attendue se lit « aucun résultat »",
    group: "rendu",
    file: OUTILS,
    from: "  if (reponse.article !== null && !estObjet(reponse.article))\n",
    to: "  if (false)\n",
    suites: [UNIT],
  },
  {
    name: "un code inconnu garde au registre le nom que le modèle a écrit",
    group: "rendu",
    file: OUTILS,
    from: '      return code(cible.code) ?? "code non reconnu";\n',
    to: "      return code(cible.code) ?? cible.code;\n",
    suites: [UNIT],
  },
  // --- Les états ---
  {
    name: "le jour de fin d'une version compte encore pour elle",
    group: "etats",
    file: ETATS,
    from: "  return fin.jour === null || date < fin.jour;\n",
    to: "  return fin.jour === null || date <= fin.jour;\n",
    suites: [ETATS_TEST, UNIT],
  },
  {
    name: "un état inconnu, absent ou transféré se lit d'après ses seules dates",
    group: "etats",
    file: ETATS,
    from: "  if (etat === null || !ETATS_DATES.has(etat))\n",
    to: "  if (etat === null)\n",
    suites: [ETATS_TEST],
  },
  {
    name: "une version abrogée ou modifiée sans date de fin est dite en vigueur",
    group: "etats",
    file: ETATS,
    from: "    if (!fin.jour)\n",
    to: '    if (!fin.jour) return { resultat: "en-vigueur" };\n    if (!fin.jour)\n',
    suites: [ETATS_TEST, UNIT],
  },
  {
    name: "plusieurs versions à la même date ne font pas de doute",
    group: "etats",
    file: ETATS,
    from: '      position: enCours.length > 1 ? "plusieurs" : "couvre",\n',
    to: '      position: "couvre",\n',
    suites: [ETATS_TEST],
  },
  {
    name: "une version mort-née est prise pour celle qui vaut",
    group: "etats",
    file: ETATS,
    from: "  const vraies = versions.filter((version) => !jamaisValu(version));\n",
    to: "  const vraies = [...versions];\n",
    suites: [ETATS_TEST],
  },
  {
    name: "« sans fin » est lue comme une date",
    group: "etats",
    file: ETATS,
    from: '  if (jour === "2999-01-01") return { jour: null, borne: "sans-fin" };\n',
    to: "",
    suites: [ETATS_TEST, UNIT],
  },
  {
    name: "une version dont l'API contredit la liste garde le résultat de la liste",
    group: "etats",
    file: OUTILS,
    from: '  return relue === position ? position : "sans-date";\n',
    to: "  return position;\n",
    suites: [UNIT],
  },
  {
    name: "le jour est celui de l'heure universelle, pas de Paris",
    group: "etats",
    file: ETATS,
    from: '  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(\n',
    to: '  return new Intl.DateTimeFormat("sv-SE", { timeZone: "UTC" }).format(\n',
    suites: [ETATS_TEST, UNIT],
  },
  // --- Le service, la consultation ---
  {
    name: "Légifrance s'ouvre à tous les services sans être classée",
    group: "service",
    file: SERVICE,
    from: '  if (access.transport === "legifrance") return { toolName: null };\n',
    to: "",
    suites: [MAGASIN],
  },
  {
    name: "la recherche par mots passe la porte d'une consultation",
    group: "consultation",
    file: CONSULTATION,
    // Un « $ » suivi d'une accolade ferait croire au lint à un gabarit oublié : le passage est plus court.
    from:
      "/$" +
      "{toolName}`)) return false;\n  return !rechercheSurLeWeb(serverId)",
    to:
      "/$" +
      "{toolName}`) && false) return false;\n  return !rechercheSurLeWeb(serverId)",
    suites: [UNIT],
  },
  {
    name: "la recherche par mots est dans la liste d'un collègue consulté",
    group: "consultation",
    file: CONSULTATION,
    from: "        if (motsLibresVersLExterieur(tool.ref)) continue;\n",
    to: "",
    suites: [UNIT],
  },
  // --- La partie structurée ---
  {
    name: "une partie structurée qui n'est pas en dernière ligne est lue",
    group: "contrat",
    file: CONTRAT,
    from: '  const derniere = contenu.slice(contenu.lastIndexOf("\\n") + 1);\n',
    to: '  const derniere = contenu.slice(contenu.indexOf(MARQUE_SOURCES_LUES)).split("\\n")[0] ?? "";\n',
    suites: [CONTRAT_TEST, UNIT],
  },
  {
    name: "un lien vers un autre site entre dans la partie structurée",
    group: "contrat",
    file: CONTRAT,
    from: "  if (!lien || new URL(lien).origin !== SITE_LEGIFRANCE) return null;\n",
    to: "  if (!lien) return null;\n",
    suites: [CONTRAT_TEST],
  },
  {
    name: "une référence seulement vérifiée passe pour lue",
    group: "contrat",
    file: CONTRAT,
    from: "      if (texte.lecture !== lecture) continue;\n",
    to: "",
    suites: [CONTRAT_TEST],
  },
  {
    name: "la partie structurée s'affiche à la personne",
    group: "contrat",
    file: ECRAN,
    from: "          name.startsWith(OUTILS_LEGIFRANCE_PREFIXE) ||\n",
    to: "",
    suites: [FIL],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([MAGASIN]) });
