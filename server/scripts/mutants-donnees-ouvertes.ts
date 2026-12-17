// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des données ouvertes de l'État (#873, spec 29 §7) : la porte des sources publiques, fermée
 * tant que l'exploitant ne nomme pas `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES`. Ni offerte ni
 * ajoutable (`catalogueOffered`) ; une ligne déjà en base n'appelle pas data.gouv.fr, et
 * l'administrateur comme le modèle lisent la phrase qui nomme la source (`closedEntryRefusal`,
 * `publicSourceRefusal`). Depuis #879, l'entrée du serveur MCP officiel est retirée : une ligne de ce
 * serveur restée en base est refusée sans rien envoyer (`requireServer`).
 *
 * Puis l'application « Données ouvertes » (#874, spec 29 §1 à §3), derrière le même interrupteur :
 * elle n'appelle que les origines écrites dans le code, ne suit pas une redirection, ne lit pas plus
 * de 2 Mo, dit un 429 avec son délai, ne laisse entrer dans une adresse ni une colonne ni une valeur
 * que l'API tabulaire couperait autrement, écrit ses agrégateurs sans `=`, compte les lignes d'un
 * groupe et non ses valeurs non vides, ne laisse pas rejouer un 429, et cherche chez les producteurs
 * « service public » par défaut.
 *
 * Puis une réponse de data.gouv.fr d'une autre forme (#1560) : sans la liste, le total ou le champ
 * calculé qu'un outil lit, elle est dite telle, jamais lue comme « aucun jeu », « aucune ligne » ou
 * un chiffre « ? » cité avec sa source ; une liste vide ou un champ calculé nul restent un résultat.
 * Un calcul partiel de count_table dit sa vraie cause (#1602) : les bornes, une page suivante d'une
 * autre forme, ou une page suivante que data.gouv.fr n'a pas rendue, avec son code ; une place que le
 * limiteur refuse avant la fin des 50 s est la borne de durée, une page de plus de 2 Mo la borne de
 * lecture, dite à part.
 *
 * Puis les fichiers hors tableau (#877) : read_file ne lit que sur l'hôte des fichiers, sous
 * `/resources/`, sans la requête de la fiche, un fichier hébergé et annoncé à 2 Mo au plus. Un
 * classeur protégé par un mot de passe y est dit protégé, pas d'un ancien format (#1555).
 *
 * Puis les API ouvertes de l'État (#876, spec 29 §5) : call_open_api n'appelle qu'une API ouverte
 * sans clé d'un producteur « service public » ou « collectivité territoriale », à une adresse publique
 * vérifiée où il se connecte (le nom ne sert qu'au certificat), sans suivre de redirection, sous un
 * chemin qui ne sort pas de l'API, et sous la limite publiée de l'API.
 *
 * Puis les API à clé gratuite (#878, spec 29 question 7) : une variable par API, fermée quand elle
 * manque ou n'a que des espaces ; la clé jointe dans l'en-tête de l'API, seulement vers l'origine
 * écrite pour elle ; l'adresse d'une API de Météo-France lue seulement dans la description de son
 * portail, à l'adresse exacte du portail, et retenue seulement sous l'origine de la clé ; une réponse
 * qui reprendrait la clé la rend masquée.
 *
 * Puis les exemples de `describe_table` (#1633) : pour une colonne de catégories que le profil laisse
 * sans valeur, et pour elle seule, jusqu'à cinq valeurs distinctes lues en un appel, la phrase qui dit
 * que ce sont des exemples, et la description sans eux si la lecture échoue.
 *
 * Puis la période des données dans la recherche (#1720) : chaque jeu de search_datasets dit la
 * période que couvrent ses données, à côté de la date de sa fiche, et l'outil dit que cette date est
 * celle de la fiche, pas celle des données.
 *
 * Puis le format d'un fichier (#1721) : un type MIME connu se dit par son nom usuel (xlsx, docx,
 * ods…), quelle que soit sa casse ; un format inconnu se montre en entier, borné à 100 caractères,
 * dans get_dataset comme dans la fiche d'un fichier que lisent query_table et read_file.
 *
 * Puis la fiche d'un jeu (#1727) : get_dataset dit un jeu à accès restreint, son motif, qui peut y
 * accéder et l'adresse vérifiée de la demande ; il écrit la période comme la recherche, en ne lisant
 * qu'un jour `AAAA-MM-JJ` qui se relit tel quel ; un fichier hébergé de plus de 2 Mo y est dit
 * illisible, un tableau garde l'API tabulaire quelle que soit sa taille. Un public sous conditions y
 * est cité à part des publics admis, un public refusé ou inconnu ne l'est pas, et le motif « cours de
 * la justice » est dit (#1733).
 *
 * Puis les nombres écrits en texte (#1738) : `less`, `greater` et leurs formes strictes à un nombre,
 * sur une colonne que le profil range en texte sans format reconnu, sont refusés avant tout appel des
 * lignes, par query_table comme par count_table ; une colonne d'un format reconnu ou de nombres, un
 * texte comparé à un texte et un profil illisible partent comme avant ; un tri sur des nombres écrits
 * en texte le dit, un tri sur des noms non, et le profil n'est lu que pour une comparaison ou un tri.
 * Le minimum et le maximum de count_table sur des nombres écrits en texte sont calculés par Escouade,
 * sur les valeurs lues comme des nombres, et le résultat le dit (#1739) ; une colonne de noms et un
 * profil illisible gardent le calcul de data.gouv.fr, et compter ne lit pas le profil.
 *
 * Puis les bornes des comparaisons (#1742) : le schéma des filtres dit que `less` et `greater`
 * comprennent la borne et que les formes strictes l'excluent ; chaque résultat de query_table et de
 * count_table redit ses comparaisons avec leur signe (≤, ≥, <, >), la borne comprise pour les seules
 * formes larges, et rien sans comparaison ; une seule ligne « répond » aux filtres.
 *
 * Puis une longue réponse d'API (#1753) : call_open_api dit, avant le texte coupé, la taille de la
 * réponse entière, le nombre d'éléments d'une liste, et pour un objet ses champs simples de premier
 * niveau (même écrits à la fin, comme `total_results`) et la taille de ses listes ; sans texte long
 * ni objet imbriqué ni caractère invisible, et la clé de l'exploitant masquée comme dans le texte.
 * La clé que la réponse écrit en échappements JSON (`\uXXXX`, chiffres en minuscules ou en
 * majuscules, ou un échappement court) est masquée dans le texte comme en clair, et jamais un texte
 * d'une autre casse. Chaque ligne du résumé est masquée à son tour : une clé coupée par un invisible
 * échappé n'est pas entière dans le texte, et le redevient quand le résumé retire l'invisible.
 *
 * Puis la mention « Lu à la source » (#874, spec 29 §4) : l'écran ne lit la partie structurée qu'en
 * dernière ligne d'un résultat, collée à la fermeture de son enveloppe, seulement pour les outils de
 * l'application intégrée, et seulement pour un lien sur un site de l'application.
 *
 *   bun server/scripts/mutants-donnees-ouvertes.ts         # depuis la racine
 *   bun server/scripts/mutants-donnees-ouvertes.ts 2 3     # seulement ces numéros
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-donnees-ouvertes.ts   # avec l'intégration
 *
 * Chaque mutant modifie un passage d'un fichier, lance les suites qui doivent le tenir, puis remet
 * le fichier octet pour octet. Un mutant est tué quand au moins un test de ces suites échoue. Sans
 * `TEST_DATABASE_URL`, la suite d'intégration est sautée, et un mutant qui n'a qu'elle est annoncé
 * non mesuré. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const UNIT = "server/tests/donnees-ouvertes-serveur-mcp.test.ts";
const LIGNES = "server/tests/donnees-ouvertes-serveur-mcp.integration.test.ts";
const RECHERCHE = "server/tests/web-research-closed.test.ts";
const APPLICATION = "server/tests/donnees-ouvertes.test.ts";
const API = "server/tests/donnees-ouvertes-api.test.ts";
const CLES = "server/tests/donnees-ouvertes-cles.test.ts";
const PARTIE_STRUCTUREE = "shared/sources-lues.test.ts";
const ECRAN = "app/tests/lu-a-la-source.test.tsx";

// Les fichiers mutés.
const CATALOGUE = "server/src/plugins/catalogue.ts";
const STORE_CONTEXT = "server/src/plugins/plugin-store/context.ts";
const ACCES = "server/src/plugins/donnees-ouvertes-acces.ts";
const OUTILS = "server/src/plugins/donnees-ouvertes.ts";
const SORTIE_API = "server/src/plugins/donnees-ouvertes-api.ts";
const SORTIE_CLES = "server/src/plugins/donnees-ouvertes-cles.ts";
const SOURCES_LUES = "shared/sources-lues.ts";
const TRANSCRIPT = "app/src/components/channels/chat-transcript.tsx";

const MUTANTS: Mutant[] = [
  {
    name: "fermé : la source publique est offerte sans OPENBOT_PUBLIC_SOURCES (défaut ouvert)",
    group: "catalogue",
    file: CATALOGUE,
    from: "  if (publicSource !== undefined)\n    return publicSourceNamed(environment, publicSource);\n",
    to: "",
    suites: [UNIT, RECHERCHE, LIGNES],
  },
  {
    name: "la variable d'une autre porte ouvre la source publique",
    group: "catalogue",
    file: CATALOGUE,
    from: '  return (environment[PUBLIC_SOURCES_VARIABLE] ?? "")\n',
    to: '  return (environment[CATALOGUE_APPS_VARIABLE] ?? "")\n',
    suites: [UNIT],
  },
  {
    name: "une ligne déjà en base fermée est refusée avec la phrase de la recherche web, pas celle de la source",
    group: "refus",
    file: CATALOGUE,
    from: "  const closedSource = publicSourceRefusal(entry, environment);\n  if (closedSource) return closedSource;\n",
    to: "",
    suites: [UNIT, LIGNES],
  },
  {
    // #879 : à la place du mutant de la liste relue du serveur MCP officiel, dont l'entrée est retirée.
    name: "une ligne du serveur MCP retiré, restée en base, appelle encore son adresse",
    group: "outils",
    file: STORE_CONTEXT,
    from: '    if (row.provenance === "first-party" && !entry) {\n',
    to: '    if (false && row.provenance === "first-party" && !entry) {\n',
    suites: [LIGNES],
  },
  {
    name: "l'application est offerte sans OPENBOT_PUBLIC_SOURCES (défaut ouvert)",
    group: "application",
    file: CATALOGUE,
    from: '  ["donnees-ouvertes", "donnees-ouvertes"],\n',
    to: "",
    suites: [APPLICATION, RECHERCHE],
  },
  {
    name: "une origine qui n'est pas écrite dans le code est appelée",
    group: "application",
    file: ACCES,
    from: "    !ORIGINES_DONNEES_OUVERTES.includes(adresse.origin) ||\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une redirection est suivie",
    group: "application",
    file: ACCES,
    from: '      redirect: "manual",\n',
    to: '      redirect: "follow",\n',
    suites: [APPLICATION],
  },
  {
    name: "une réponse de plus de 2 Mo est lue en entier",
    group: "application",
    file: ACCES,
    from: "    if (taille > MAX_OCTETS) {\n",
    to: "    if (false) {\n",
    suites: [APPLICATION],
  },
  {
    name: "un 429 est dit comme une erreur quelconque, sans le délai à attendre",
    group: "application",
    file: ACCES,
    from: "  if (response.status === 429) {\n",
    to: "  if (false) {\n",
    suites: [APPLICATION],
  },
  {
    name: "une colonne qui porte `__`, une virgule, un guillemet, `&` ou `=` entre dans l'adresse",
    group: "application",
    file: OUTILS,
    from: '  if (/__|[,"&=]/.test(nom)) return null;\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une valeur qui porte `&` ou `=` entre dans l'adresse",
    group: "application",
    file: OUTILS,
    from: "  return texte.length > VALEUR_MAX || /[&=]/.test(texte) ? null : texte;\n",
    to: "  return texte.length > VALEUR_MAX ? null : texte;\n",
    suites: [APPLICATION],
  },
  {
    name: "un agrégateur s'écrit avec `=`, que l'API tabulaire lirait comme un filtre",
    group: "application",
    file: OUTILS,
    from: "        ? encodeURIComponent(cle)\n",
    to: '        ? encodeURIComponent(cle) + "="\n',
    suites: [APPLICATION],
  },
  {
    name: "la recherche porte sur tout le catalogue par défaut",
    group: "application",
    file: OUTILS,
    from: '  const producteurs = args.producers ?? "public-service";\n',
    to: '  const producteurs = args.producers ?? "all";\n',
    suites: [APPLICATION],
  },
  {
    name: "un compte par groupe ne compte que les valeurs non vides de la colonne du groupe",
    group: "application",
    file: OUTILS,
    from: '  const nomCalcule = calcul === "count" ? "__id__count" : `',
    // Écrit en deux morceaux : un « $ » suivi d'une accolade, dans une chaîne, ferait croire au lint
    // à un gabarit oublié.
    to: '  const nomCalcule = calcul === "count" ? `$' + "{groupe}__count` : `",
    suites: [APPLICATION],
  },
  {
    name: "un 429 peut être rejoué par les relances du magasin",
    group: "application",
    file: OUTILS,
    from: "    ...(lu.statut === 429 ? { definitive: true as const } : {}),\n",
    to: "",
    suites: [APPLICATION],
  },
  // #1560 : une réponse d'une autre forme est dite telle, jamais lue comme une réponse vide.
  {
    name: "une recherche de jeux sans liste se lit « Aucun jeu trouvé »",
    group: "forme",
    file: OUTILS,
    from: '  const trouves = listeAttendue(corps.data);\n  if (trouves === null)\n    return formeInattendue("pas de liste « data » des jeux");\n',
    to: "  const trouves = liste(corps.data);\n",
    suites: [APPLICATION],
  },
  {
    name: "une recherche de jeux dont aucun ne se lit se dit « Aucun jeu trouvé »",
    group: "forme",
    file: OUTILS,
    from: "  if (lignes.length === 0 && trouves.length > 0)\n    return formeInattendue(\"aucun jeu de la liste n'a d'identifiant lisible\");\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une liste de jeux vide est dite d'une autre forme",
    group: "forme",
    file: OUTILS,
    from: '  if (lignes.length === 0 && trouves.length > 0)\n    return formeInattendue("aucun jeu',
    to: '  if (lignes.length === 0 && trouves.length >= 0)\n    return formeInattendue("aucun jeu',
    suites: [APPLICATION],
  },
  {
    name: "une recherche de producteurs sans liste se lit « Aucun producteur trouvé »",
    group: "forme",
    file: OUTILS,
    from: '  const trouves = listeAttendue(corps.data);\n  if (trouves === null)\n    return formeInattendue("pas de liste « data » des producteurs");\n',
    to: "  const trouves = liste(corps.data);\n",
    suites: [APPLICATION],
  },
  {
    name: "une recherche d'API sans liste se lit « Aucune API trouvée »",
    group: "forme",
    file: OUTILS,
    from: '  const trouves = listeAttendue(corps.data);\n  if (trouves === null) return formeInattendue("pas de liste « data » des API");\n',
    to: "  const trouves = liste(corps.data);\n",
    suites: [APPLICATION],
  },
  {
    name: "une fiche de jeu sans liste de fichiers se lit « Aucun fichier »",
    group: "forme",
    file: OUTILS,
    from: '  const fichiers = listeAttendue(ressources.data);\n  if (fichiers === null)\n    return formeInattendue("pas de liste « data » des fichiers du jeu", {\n      dataset: jeu.id,\n    });\n',
    to: "  const fichiers = liste(ressources.data);\n",
    suites: [APPLICATION],
  },
  {
    name: "la fiche d'un fichier sans « resource » se lit « pas un tableau »",
    group: "forme",
    file: OUTILS,
    from: '  if (typeof ressource.id !== "string")\n    return { ok: false, raison: phraseDeForme("pas de fiche « resource »") };\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "des lignes sans liste se lisent « Aucune ligne »",
    group: "forme",
    file: OUTILS,
    from: "  const lues = listeAttendue(corps.data);\n  if (lues === null)\n",
    to: "  const lues = liste(corps.data);\n  if (lues === null)\n",
    suites: [APPLICATION],
  },
  {
    name: "un profil sans colonnes se lit « 0 colonne »",
    group: "forme",
    file: OUTILS,
    from: '  if (noms.length === 0)\n    return formeInattendue("ni « header » ni « columns » dans le profil", {\n',
    to: '  if (noms.length < 0)\n    return formeInattendue("ni « header » ni « columns » dans le profil", {\n',
    suites: [APPLICATION],
  },
  {
    name: "un compte sans total se cite « ? » avec sa source",
    group: "forme",
    file: OUTILS,
    from: '    if (typeof total !== "number" || !Number.isFinite(total))\n      return formeInattendue("pas de nombre « meta.total »", {\n',
    to: '    if (total === undefined)\n      return formeInattendue("pas de nombre « meta.total »", {\n',
    suites: [APPLICATION],
  },
  {
    name: "un calcul de data.gouv.fr sans liste se lit « aucune valeur »",
    group: "forme",
    file: OUTILS,
    from: "    const calculees = listeAttendue(corps.data);\n",
    to: "    const calculees = liste(corps.data);\n",
    suites: [APPLICATION],
  },
  {
    name: "un calcul de data.gouv.fr sans le champ calculé se lit « 0 groupe »",
    group: "forme",
    file: OUTILS,
    from: "        !calculees.some((brut) => Object.hasOwn(objet(brut), nomCalcule)))\n",
    to: "        false)\n",
    suites: [APPLICATION],
  },
  {
    name: "un champ calculé nul est dit d'une autre forme",
    group: "forme",
    file: OUTILS,
    from: "        !calculees.some((brut) => Object.hasOwn(objet(brut), nomCalcule)))\n",
    to: "        !calculees.some((brut) => enNombre(objet(brut)[nomCalcule]) !== null))\n",
    suites: [APPLICATION],
  },
  {
    name: "une page suivante d'une autre forme fait échouer tout le calcul",
    group: "forme",
    file: OUTILS,
    from: "      if (numero === 1)\n        return formeInattendue(`pas de champ",
    to: "      if (numero >= 1)\n        return formeInattendue(`pas de champ",
    suites: [APPLICATION],
  },
  {
    name: "un calcul d'Escouade sans liste de lignes se lit « aucune valeur »",
    group: "forme",
    file: OUTILS,
    from: "      const lignes = listeAttendue(corps.data);\n      if (lignes === null) {\n",
    to: "      const lignes = liste(corps.data);\n      if (lignes === null) {\n",
    suites: [APPLICATION],
  },
  {
    name: "la ligne des sources est lue où qu'elle soit, contrefaite par une description comprise",
    group: "mention",
    file: SOURCES_LUES,
    from: '  if (!fin.endsWith(FERMETURE)) return [];\n  const contenu = fin.slice(0, -FERMETURE.length);\n  const debutDeLigne = contenu.lastIndexOf("\\n") + 1;\n  const derniere = contenu.slice(debutDeLigne);\n',
    to: '  const debutDeLigne = Math.max(fin.indexOf(MARQUE_SOURCES_LUES), 0);\n  const derniere = fin.slice(debutDeLigne).split("\\n")[0] ?? "";\n',
    suites: [PARTIE_STRUCTUREE, APPLICATION],
  },
  {
    name: "un outil d'un autre serveur, du même nom, donne la mention",
    group: "mention",
    file: SOURCES_LUES,
    // Escouade (#1521) : le nom choisit désormais où lire les sources (outil ou consultation).
    from: "    const sources = nom.startsWith(OUTILS_DONNEES_OUVERTES_PREFIXE)\n",
    to: '    const sources = nom.startsWith("mcp__")\n',
    suites: [PARTIE_STRUCTUREE, APPLICATION, ECRAN],
  },
  {
    name: "les sources d'une consultation ne sont pas lues (#1521)",
    group: "mention",
    file: SOURCES_LUES,
    from: "      : nom === SUBAGENT_TOOL\n",
    to: "      : false\n",
    suites: [PARTIE_STRUCTUREE, ECRAN],
  },
  {
    name: "le résultat d'un sous-agent, qui ne nomme aucun collègue, donne la mention (#1521)",
    group: "mention",
    file: SOURCES_LUES,
    from: '  if (!lu?.colleague || !("answer" in lu)) return [];\n',
    to: '  if (!lu || !("answer" in lu)) return [];\n',
    suites: [PARTIE_STRUCTUREE, ECRAN],
  },
  {
    name: "une ligne de la marque écrite par le collègue consulté, sans source lue, est relue (#1521)",
    group: "mention",
    file: SOURCES_LUES,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "    ? `${corps}\\n`\n",
    to: "    ? corps\n",
    suites: [PARTIE_STRUCTUREE],
  },
  {
    name: "un lien hors des sites de l'application peut porter la mention",
    group: "mention",
    file: SOURCES_LUES,
    from: "    if (!SITES_DONNEES_OUVERTES.includes(new URL(lien).origin)) continue;\n",
    to: "",
    suites: [PARTIE_STRUCTUREE],
  },
  {
    name: "la page d'une conversation rend la réponse sans la mention",
    group: "mention",
    file: TRANSCRIPT,
    from: "                    components={replyMarkdownComponents}\n",
    to: "                    components={markdownComponents}\n",
    suites: [ECRAN],
  },
  {
    name: "un fichier se lit sur un autre hôte que celui des fichiers",
    group: "fichiers",
    file: OUTILS,
    from: "    lue.origin !== hotes.fichiers ||\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "un fichier se lit hors de /resources/",
    group: "fichiers",
    file: OUTILS,
    from: '    !lue.pathname.startsWith("/resources/")\n',
    to: "    false\n",
    suites: [APPLICATION],
  },
  {
    name: "la requête et le fragment de l'adresse d'une fiche partent",
    group: "fichiers",
    file: OUTILS,
    from: "  return new URL(lue.pathname, hotes.fichiers);\n",
    to: "  return lue;\n",
    suites: [APPLICATION],
  },
  {
    name: "un lien vers un autre site est suivi comme un fichier hébergé",
    group: "fichiers",
    file: OUTILS,
    from: '  if (f.hebergement !== "file")\n',
    to: "  if (false)\n",
    suites: [APPLICATION],
  },
  {
    name: "un fichier annoncé au-delà de 2 Mo est téléchargé",
    group: "fichiers",
    file: OUTILS,
    from: "  if (f.taille !== undefined && f.taille > MAX_OCTETS)\n",
    to: "  if (false)\n",
    suites: [APPLICATION],
  },
  {
    name: "la lecture des octets accepte une autre origine",
    group: "fichiers",
    file: ACCES,
    from: "    !ORIGINES_DES_FICHIERS.includes(adresse.origin) ||\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "un nom qui rend une adresse privée parmi des publiques est appelé",
    group: "api",
    file: SORTIE_API,
    from: "  if (trouvees.some(({ address }) => !estPublique(address)))\n",
    to: "  if (trouvees.every(({ address }) => !estPublique(address)))\n",
    suites: [API],
  },
  {
    name: "l'IPv4 privée portée par une adresse IPv6 passe pour publique",
    group: "api",
    file: SORTIE_API,
    from: '  if (portee) return internetPublic().check(portee, "ipv4");\n',
    to: "  if (portee) return true;\n",
    suites: [API],
  },
  {
    name: "la connexion se fait au nom, résolu une seconde fois, et non à l'adresse vérifiée",
    group: "api",
    file: SORTIE_API,
    from: `  cible.hostname =\n    verifiee.famille === 6 ? \`[\${verifiee.adresse}]\` : verifiee.adresse;\n`,
    to: "  cible.hostname = nom;\n",
    suites: [API],
  },
  {
    name: "le certificat n'est pas vérifié contre le nom de l'API",
    group: "api",
    file: SORTIE_API,
    from: "      tls: { serverName: nom },\n",
    to: "",
    suites: [API],
  },
  {
    name: "une redirection de l'API est suivie",
    group: "api",
    file: SORTIE_API,
    from: '      redirect: "manual",\n',
    to: '      redirect: "follow",\n',
    suites: [API],
  },
  {
    name: "un chemin avec .. est accepté",
    group: "api",
    file: SORTIE_API,
    from: '  if (brut.split("/").some((segment) => segment === "." || segment === ".."))\n',
    to: "  if (false)\n",
    suites: [API],
  },
  {
    name: "un point ou une barre encodés sont acceptés dans le chemin",
    group: "api",
    file: SORTIE_API,
    from: "  if (/%(?:2e|2f|5c|00|3b|25)/i.test(brut) || /%(?![0-9A-Fa-f]{2})/.test(brut))\n",
    to: "  if (/%(?![0-9A-Fa-f]{2})/.test(brut))\n",
    suites: [API],
  },
  {
    name: "un point-virgule est accepté dans le chemin (`/..;/` remonte chez Tomcat ou Spring)",
    group: "api",
    file: SORTIE_API,
    from: "const CHEMIN = /^(?:\\/[A-Za-z0-9._~!$&'()*+,=:@%-]*)*$/;\n",
    to: "const CHEMIN = /^(?:\\/[A-Za-z0-9._~!$&'()*+,;=:@%-]*)*$/;\n",
    suites: [API],
  },
  {
    name: "l'adresse composée n'est pas revérifiée sous le chemin de la base",
    group: "api",
    file: SORTIE_API,
    from: `    !adresse.pathname.startsWith(\`\${prefixe}/\`)\n`,
    to: "    false\n",
    suites: [API],
  },
  {
    name: "la limite publiée de l'API n'est pas tenue",
    group: "api",
    file: SORTIE_API,
    from: "  if (limite && limite.nombre <= HISTOIRE_MAX) fenetres.push(limite);\n",
    to: "",
    suites: [API],
  },
  {
    name: "une API d'un producteur qui n'est ni service public ni collectivité est appelée",
    group: "api",
    file: OUTILS,
    from: "  if (!badgesDe(a).some((badge) => BADGES_APPELABLES.has(badge)))\n",
    to: "  if (false)\n",
    suites: [API],
  },
  {
    name: "une API à clé est appelée comme une API ouverte",
    group: "api",
    file: OUTILS,
    from: '  if (a.access_type !== "open") {\n',
    to: '  if (a.access_type === "restricted") {\n',
    suites: [API, CLES],
  },
  {
    name: "la clé part vers un autre hôte que celui écrit pour elle",
    group: "cles",
    file: SORTIE_CLES,
    from: "    adresse.origin === api.origine &&\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "une variable faite d'espaces ouvre l'API",
    group: "cles",
    file: SORTIE_CLES,
    from: "  const cle = environnement[api.variable]?.trim();\n",
    to: "  const cle = environnement[api.variable];\n",
    suites: [CLES],
  },
  {
    name: "la clé n'est pas jointe à l'appel",
    group: "cles",
    file: SORTIE_API,
    from: "      headers: { ...cle?.entetes, accept, host: adresse.host },\n",
    to: "      headers: { accept, host: adresse.host },\n",
    suites: [CLES],
  },
  {
    name: "la description de Météo-France se lit à toute adresse",
    group: "cles",
    file: SORTIE_CLES,
    from: "  return api.portail.documentation.test(brute) ? new URL(brute) : null;\n",
    to: "  return new URL(brute);\n",
    suites: [CLES],
  },
  {
    name: "l'adresse lue dans la description de Météo-France n'est pas tenue sous l'origine de la clé",
    group: "cles",
    file: OUTILS,
    from: "    if (spec && lue.ok && sousLaCle(cle, lue.adresse))\n",
    to: "    if (spec && lue.ok)\n",
    suites: [CLES],
  },
  {
    name: "une réponse qui reprend la clé la rend au modèle",
    group: "cles",
    file: OUTILS,
    from: "  const texte = cle ? sansLesCles(brut, cle.entetes) : brut;\n",
    to: "  const texte = brut;\n",
    suites: [CLES],
  },
  // #1555 : rangé en fin de liste, pour que son numéro ne croise pas ceux qu'une autre PR insère.
  {
    name: "un classeur protégé par un mot de passe est dit dans un ancien format (#1555)",
    group: "fichiers",
    file: OUTILS,
    from: "      raison: officeFileRefusal(compoundFileRefusal(octets), nom),\n",
    to: '      raison: officeFileRefusal("legacy", nom),\n',
    suites: [APPLICATION],
  },
  // #1577 : les noms de OPENBOT_PUBLIC_SOURCES, séparés aussi par des espaces, et l'avertissement du
  // démarrage pour un nom inconnu.
  {
    name: "des noms séparés par une espace n'ouvrent plus la source",
    group: "catalogue",
    file: CATALOGUE,
    from: '  return (environment[PUBLIC_SOURCES_VARIABLE] ?? "")\n    .split(/[\\s,]+/)\n',
    to: '  return (environment[PUBLIC_SOURCES_VARIABLE] ?? "")\n    .split(",")\n',
    suites: [UNIT],
  },
  {
    name: "un nom inconnu dans OPENBOT_PUBLIC_SOURCES n'est pas dit au démarrage",
    group: "catalogue",
    file: CATALOGUE,
    from: "    if (admitted.includes(folded) || seen.has(folded)) continue;\n",
    to: "    continue;\n",
    suites: [UNIT],
  },
  {
    name: "le nom admis est dit inconnu",
    group: "catalogue",
    file: CATALOGUE,
    from: "    if (admitted.includes(folded) || seen.has(folded)) continue;\n",
    to: "    if (seen.has(folded)) continue;\n",
    suites: [UNIT],
  },
  // #1633 : des exemples pour une colonne de texte que le profil laisse sans valeur.
  {
    name: "une colonne de catégories sans valeur n'a pas d'exemples",
    group: "application",
    file: OUTILS,
    from: "          categorielles.has(nom) &&\n",
    to: "          false &&\n",
    suites: [APPLICATION],
  },
  {
    name: "une colonne qui a ses valeurs fréquentes est lue aussi",
    group: "application",
    file: OUTILS,
    from: "          frequentes.get(nom)?.length === 0 &&\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une même valeur est donnée deux fois",
    group: "application",
    file: OUTILS,
    from: "        vues.includes(valeur) ||\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "plus de cinq exemples par colonne",
    group: "application",
    file: OUTILS,
    from: "        vues.length >= EXEMPLES_PAR_COLONNE\n",
    to: "        false\n",
    suites: [APPLICATION],
  },
  {
    name: "les exemples sans la phrase qui dit que ce n'en sont que",
    group: "application",
    file: OUTILS,
    from: "  if (exemples.size > 0)\n    lignes.push(\n",
    to: "  if (exemples.size < 0)\n    lignes.push(\n",
    suites: [APPLICATION],
  },
  {
    name: "un échec de la lecture des exemples fait échouer la description",
    group: "application",
    file: OUTILS,
    from: "  if (!lu.ok) return exemples;\n",
    to: '  if (!lu.ok) throw new Error("exemples");\n',
    suites: [APPLICATION],
  },
  // #1602 : rangés en fin de liste, pour que leurs numéros ne croisent pas ceux qu'une autre PR insère.
  {
    name: "par data.gouv.fr, une page suivante d'une autre forme est dite « bornes atteintes » (#1602)",
    group: "forme",
    file: OUTILS,
    from: '      arretDuCalcul = {\n        cause: "forme",\n        page: numero,\n',
    to: '      arretDuCalcul = {\n        cause: "bornes",\n        page: numero,\n',
    suites: [APPLICATION],
  },
  {
    name: "par data.gouv.fr, une page suivante en erreur est dite « bornes atteintes » (#1602)",
    group: "forme",
    file: OUTILS,
    from: "      pages--;\n      arretDuCalcul = arretSurEchec(lu, numero, limite);\n",
    to: '      pages--;\n      arretDuCalcul = { cause: "bornes" };\n',
    suites: [APPLICATION],
  },
  {
    name: "par Escouade, une page suivante d'une autre forme est dite « bornes atteintes » (#1602)",
    group: "forme",
    file: OUTILS,
    from: '        arretDuCalcul = {\n          cause: "forme",\n          page: numero,\n          quoi: "pas de liste « data » des lignes",\n        };\n',
    to: '        arretDuCalcul = { cause: "bornes" };\n',
    suites: [APPLICATION],
  },
  {
    name: "par Escouade, une page suivante en erreur est dite « bornes atteintes » (#1602)",
    group: "forme",
    file: OUTILS,
    from: "        arretDuCalcul = arretSurEchec(lu, numero, limite);\n",
    to: '        arretDuCalcul = { cause: "bornes" };\n',
    suites: [APPLICATION],
  },
  {
    name: "l'erreur d'une page suivante est dite sans son code (#1602)",
    group: "forme",
    file: OUTILS,
    from: 'arret.lu.statut === undefined ? "" :',
    to: 'true ? "" :',
    suites: [APPLICATION],
  },
  {
    name: "une page suivante coupée par la fin des 50 s est mise sur le compte de data.gouv.fr (#1602)",
    group: "forme",
    file: OUTILS,
    from: '  if (lu.statut === undefined && Date.now() >= limite)\n    return { cause: "bornes" };\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une place refusée dans la dernière seconde des 50 s est mise sur le compte de data.gouv.fr (#1602)",
    group: "forme",
    file: OUTILS,
    from: '  if (lu.sansPlace) return { cause: "bornes" };\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "le limiteur ne marque pas la place refusée (#1602)",
    group: "forme",
    file: ACCES,
    from: "          sansPlace: true,\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une page suivante de plus de 2 Mo dit « un filtre » et « un filtre n'y change rien » (#1602)",
    group: "forme",
    file: OUTILS,
    from: '  if (lu.tropGrosse) return { cause: "taille", page };\n',
    to: "",
    suites: [APPLICATION],
  },
  // #1678 : rangés en fin de liste, pour que leurs numéros ne croisent pas ceux qu'une autre PR insère.
  {
    name: "un maximum de dates calculé par data.gouv.fr se lit « aucune valeur » (#1678)",
    group: "forme",
    file: OUTILS,
    from: "        if (cellule(texte))\n          groupes.set(cle, { cle, n: 0, somme: 0, texte: cellule(texte) });\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "une somme prend un texte pour un résultat (#1678)",
    group: "forme",
    file: OUTILS,
    from: 'const texte = calcul === "min" || calcul === "max" ? l[nomCalcule] : null;',
    to: "const texte = l[nomCalcule];",
    suites: [APPLICATION],
  },
  {
    name: "les dates d'un calcul par groupe ne se rangent pas, la plus récente d'abord (#1678)",
    group: "forme",
    file: OUTILS,
    from: "  return a < b ? 1 : a > b ? -1 : 0;\n",
    to: "  return 0;\n",
    suites: [APPLICATION],
  },
  {
    name: "un maximum de texte garde sa barre verticale, qui casse le tableau (#1678)",
    group: "forme",
    file: OUTILS,
    from: "texte: cellule(texte) });",
    to: "texte });",
    suites: [APPLICATION],
  },
  {
    name: "un minimum de texte qui ressemble à un nombre (« 01003 ») se lit comme un nombre (#1678)",
    group: "forme",
    file: OUTILS,
    from: '      if (typeof texte === "string") {\n',
    to: '      if (typeof texte === "string" && enNombre(texte) === null) {\n',
    suites: [APPLICATION],
  },
  // #1679 : rangés en fin de liste, pour que leurs numéros ne croisent pas ceux qu'une autre PR insère.
  {
    name: "un calcul que le type d'une colonne refuse se lit « pas un tableau » (#1679)",
    group: "forme",
    file: OUTILS,
    from: "  if (lu.typeRefuse) return echec(phraseDuTypeRefuse(demande), ids);\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "le corps d'un 404 n'est pas lu (#1679)",
    group: "forme",
    file: ACCES,
    from: "    if (response.status === 403 || response.status === 404)\n",
    to: "    if (response.status === 403)\n",
    suites: [APPLICATION],
  },
  {
    name: "toute erreur de la base de l'API tabulaire passe pour un type refusé (#1679)",
    group: "forme",
    file: ACCES,
    from: 'erreur?.title === "Database error" && erreur.detail?.code === "42883"',
    to: 'erreur?.title === "Database error"',
    suites: [APPLICATION],
  },
  {
    name: "la phrase d'un type refusé ne nomme pas la colonne du calcul (#1679)",
    group: "forme",
    file: OUTILS,
    from: '  if (cible && calcul && calcul !== "count")\n',
    to: "  if (false)\n",
    suites: [APPLICATION],
  },
  {
    name: "la phrase d'un type refusé ne nomme pas le filtre contains (#1679)",
    group: "forme",
    file: OUTILS,
    from: '        .filter((f) => f.op === "contains")\n',
    to: "        .filter(() => false)\n",
    suites: [APPLICATION],
  },
  {
    name: "query_table ne dit pas ses filtres au refus d'un type (#1679)",
    group: "forme",
    file: OUTILS,
    from: "refusTabulaire(lu, f, { filtres: lus });",
    to: "refusTabulaire(lu, f);",
    suites: [APPLICATION],
  },
  {
    name: "compter sans groupe ne dit pas ses filtres au refus d'un type (#1679)",
    group: "forme",
    file: OUTILS,
    from: "    if (!lu.ok) return refusTabulaire(lu, f, demande);\n",
    to: "    if (!lu.ok) return refusTabulaire(lu, f);\n",
    suites: [APPLICATION],
  },
  {
    name: "le calcul par data.gouv.fr ne dit pas sa colonne au refus d'un type (#1679)",
    group: "forme",
    file: OUTILS,
    from: "      }\n      if (lu.arretee || numero === 1) return refusTabulaire(lu, f, demande);\n      pages--;\n",
    to: "      }\n      if (lu.arretee || numero === 1) return refusTabulaire(lu, f);\n      pages--;\n",
    suites: [APPLICATION],
  },
  {
    name: "la recherche ne dit pas la période des données d'un jeu (#1720)",
    group: "application",
    file: OUTILS,
    from: "const periode = periodeCouverte(objet(brut).temporal_coverage);",
    to: "const periode = undefined;",
    suites: [APPLICATION],
  },
  {
    name: "une période d'un seul jour se dit « du … au … » le même jour (#1720)",
    group: "application",
    file: OUTILS,
    from: "return debut === fin ? debut : `",
    to: "return `",
    suites: [APPLICATION],
  },
  {
    name: "une période sans fin passe pour non précisée (#1720)",
    group: "application",
    file: OUTILS,
    from: "  if (debut) return",
    to: "  if (false) return",
    suites: [APPLICATION],
  },
  {
    name: "une période sans début passe pour non précisée (#1720)",
    group: "application",
    file: OUTILS,
    from: "  if (fin) return",
    to: "  if (false) return",
    suites: [APPLICATION],
  },
  {
    name: "la recherche ne dit pas que la date est celle de la fiche (#1720)",
    group: "application",
    file: OUTILS,
    from: " La date de mise à jour est celle de la fiche, pas celle des données : choisir un jeu d'après la période de ses données.",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "la description de search_datasets ne dit pas que la date est celle de la fiche (#1720)",
    group: "application",
    file: OUTILS,
    from: " The last update is the record's, not the data's: a dataset updated yesterday can hold figures from years ago, so choose by the period covered.",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "get_dataset coupe le format à 20 caractères (#1721)",
    group: "application",
    file: OUTILS,
    from: 'nomDuFormat(r.format) ?? "format non précisé"',
    to: 'ligne(r.format, 20) ?? "format non précisé"',
    suites: [APPLICATION],
  },
  {
    name: "la fiche d'un fichier coupe son format à 20 caractères (#1721)",
    group: "application",
    file: OUTILS,
    from: "const format = nomDuFormat(ressource.format);",
    to: "const format = ligne(ressource.format, 20);",
    suites: [APPLICATION],
  },
  {
    name: "un type MIME connu ne se dit pas par son nom usuel (#1721)",
    group: "application",
    file: OUTILS,
    from: "return Object.hasOwn(FORMATS_MIME, cle) ? FORMATS_MIME[cle] : lu;",
    to: "return lu;",
    suites: [APPLICATION],
  },
  {
    name: "un type MIME en capitales n'est pas reconnu (#1721)",
    group: "application",
    file: OUTILS,
    from: "const cle = lu.toLowerCase();",
    to: "const cle = lu;",
    suites: [APPLICATION],
  },
  {
    name: "un nom hérité d'Object passe pour un format connu (#1721)",
    group: "application",
    file: OUTILS,
    from: "Object.hasOwn(FORMATS_MIME, cle)",
    to: "cle in FORMATS_MIME",
    suites: [APPLICATION],
  },
  {
    name: "un format inconnu reste coupé à 20 caractères (#1721)",
    group: "application",
    file: OUTILS,
    from: "export const FORMAT_MAX = 100;",
    to: "export const FORMAT_MAX = 20;",
    suites: [APPLICATION],
  },
  {
    name: "un docx n'a plus son nom usuel (#1721)",
    group: "application",
    file: OUTILS,
    from: '  "vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "un ods n'a plus son nom usuel (#1721)",
    group: "application",
    file: OUTILS,
    from: '  "vnd.oasis.opendocument.spreadsheet": "ods",\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "get_dataset ne dit pas qu'un jeu est à accès restreint (#1727)",
    group: "application",
    file: OUTILS,
    from: "  if (acces) lignes.push(acces);\n",
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "un jeu restreint ne dit pas son motif (#1727)",
    group: "application",
    file: OUTILS,
    from: "? MOTIFS_DE_RESTRICTION[categorie]",
    to: "? undefined",
    suites: [APPLICATION],
  },
  {
    name: "un public refusé passe pour un public admis (#1727)",
    group: "application",
    file: OUTILS,
    from: '    if (condition === "yes") admis.push',
    to: '    if (condition !== "under_condition") admis.push',
    suites: [APPLICATION],
  },
  {
    name: "un nom hérité d'Object passe pour un public (#1727)",
    group: "application",
    file: OUTILS,
    from: "Object.hasOwn(PUBLICS, role)",
    to: "role in PUBLICS",
    suites: [APPLICATION],
  },
  {
    name: "un jeu restreint ne dit pas l'adresse de sa demande d'accès (#1727)",
    group: "application",
    file: OUTILS,
    from: "  if (demande) lignes.push(`Demande d'accès : ",
    to: "  if (false) lignes.push(`Demande d'accès : ",
    suites: [APPLICATION],
  },
  {
    name: "l'adresse de la demande d'accès n'est pas vérifiée (#1727)",
    group: "application",
    file: OUTILS,
    from: "const demande = adresseAffichee(fiche.authorization_request_url);",
    to: 'const demande = typeof fiche.authorization_request_url === "string" ? fiche.authorization_request_url : undefined;',
    suites: [APPLICATION],
  },
  {
    name: "get_dataset ne dit pas la période des données (#1727)",
    group: "application",
    file: OUTILS,
    from: "  if (periode) lignes.push(`Période couverte : ",
    to: "  if (false) lignes.push(`Période couverte : ",
    suites: [APPLICATION],
  },
  {
    name: "la période se relit par Date.parse (#1727)",
    group: "application",
    file: OUTILS,
    from: "const debut = jourEnFrancais(couverture.start);",
    to: "const debut = dateEnFrancais(couverture.start);",
    suites: [APPLICATION],
  },
  {
    name: "un jour de la période n'a pas à être lu en entier (#1727)",
    group: "application",
    file: OUTILS,
    from: "/^(\\d{4})-(\\d{2})-(\\d{2})$/",
    to: "/(\\d{4})-(\\d{2})-(\\d{2})/",
    suites: [APPLICATION],
  },
  {
    name: "un jour qui n'existe pas passe au jour suivant (#1727)",
    group: "application",
    file: OUTILS,
    from: "    return undefined;\n  return JOUR.format(date);",
    to: "    ;\n  return JOUR.format(date);",
    suites: [APPLICATION],
  },
  {
    name: "un jour de la période s'écrit dans un fuseau qui le décale (#1727)",
    group: "application",
    file: OUTILS,
    from: 'timeZone: "UTC",',
    to: 'timeZone: "Pacific/Pago_Pago",',
    suites: [APPLICATION],
  },
  {
    name: "un fichier de 2 Mo tout juste passe pour trop grand (#1727)",
    group: "application",
    file: OUTILS,
    from: "return octets > MAX_OCTETS",
    to: "return octets >= MAX_OCTETS",
    suites: [APPLICATION],
  },
  {
    name: "un fichier de plus de 2 Mo s'annonce lisible par read_file (#1727)",
    group: "application",
    file: OUTILS,
    from: "return octets > MAX_OCTETS",
    to: "return false",
    suites: [APPLICATION],
  },
  {
    name: "un fichier sans taille s'annonce lisible sans condition (#1727)",
    group: "application",
    file: OUTILS,
    from: '  if (typeof octets !== "number" || !Number.isFinite(octets) || octets < 0)\n',
    to: "  if (false)\n",
    suites: [APPLICATION],
  },
  {
    name: "un tableau hébergé de plus de 2 Mo perd l'API tabulaire (#1727)",
    group: "application",
    file: OUTILS,
    from: "      estUnTableau(r)\n",
    to: '      estUnTableau(r) && r.filetype !== "file"\n',
    suites: [APPLICATION],
  },
  {
    name: "un public sous conditions n'est pas cité (#1733)",
    group: "application",
    file: OUTILS,
    from: '    else if (condition === "under_condition")\n      sousConditions.push(PUBLICS[role]);\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "un public sous conditions passe pour un public admis (#1733)",
    group: "application",
    file: OUTILS,
    from: '    if (condition === "yes") admis.push',
    to: '    if (condition === "yes" || condition === "under_condition") admis.push',
    suites: [APPLICATION],
  },
  {
    name: "un public refusé passe pour un public sous conditions (#1733)",
    group: "application",
    file: OUTILS,
    from: '    else if (condition === "under_condition")\n',
    to: "    else\n",
    suites: [APPLICATION],
  },
  {
    name: "un rôle inconnu passe pour un public (#1733)",
    group: "application",
    file: OUTILS,
    from: '    if (typeof role !== "string" || !Object.hasOwn(PUBLICS, role)) continue;\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "le motif « cours de la justice » n'est pas dit (#1733)",
    group: "application",
    file: OUTILS,
    from: '  course_of_justice_or_fair_trial: "cours de la justice",\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "greater sur un montant écrit en texte part sans refus (#1738)",
    group: "application",
    file: OUTILS,
    from: 'const COMPARAISONS: ReadonlySet<Operateur> = new Set([\n  "less",\n  "greater",\n',
    to: 'const COMPARAISONS: ReadonlySet<Operateur> = new Set([\n  "less",\n',
    suites: [APPLICATION],
  },
  {
    name: "une colonne d'un format reconnu ou de nombres passe pour du texte (#1738)",
    group: "application",
    file: OUTILS,
    from: '    if (type.format !== "string") continue;\n',
    to: "",
    suites: [APPLICATION],
  },
  {
    name: "un texte comparé à un texte est refusé (#1738)",
    group: "application",
    file: OUTILS,
    from: "    (l) => COMPARAISONS.has(l.op) && enNombre(l.valeur) !== null,\n",
    to: "    (l) => COMPARAISONS.has(l.op),\n",
    suites: [APPLICATION],
  },
  {
    name: "query_table laisse partir la comparaison lettre à lettre (#1738)",
    group: "application",
    file: OUTILS,
    from: "  if (refus) return refus;\n  const triEnTexte",
    to: "  const triEnTexte",
    suites: [APPLICATION],
  },
  {
    name: "count_table compte avec la comparaison lettre à lettre (#1738)",
    group: "application",
    file: OUTILS,
    from: "  if (refus) return refus;\n  // Escouade (#1739)",
    to: "  // Escouade (#1739)",
    suites: [APPLICATION],
  },
  {
    name: "un profil illisible fait refuser le filtre (#1738)",
    group: "application",
    file: OUTILS,
    from: "  if (!profil) return null;\n  const fautif",
    to: '  if (!profil) return echec("profil");\n  const fautif',
    suites: [APPLICATION],
  },
  {
    name: "un tri sur des noms se dit dans l'ordre des caractères (#1738)",
    group: "application",
    file: OUTILS,
    from: "      nombres: tops.length > 0 && tops.every((v) => enNombre(v) !== null),\n",
    to: "      nombres: true,\n",
    suites: [APPLICATION],
  },
  {
    name: "un tri sur des montants écrits en texte ne dit rien (#1738)",
    group: "application",
    file: OUTILS,
    from: "    tri || comparaisonsAUnNombre(lus).length\n",
    to: "    comparaisonsAUnNombre(lus).length\n",
    suites: [APPLICATION],
  },
  {
    name: "le profil est lu sans comparaison ni tri (#1738)",
    group: "application",
    file: OUTILS,
    from: "    tri || comparaisonsAUnNombre(lus).length\n",
    to: "    true\n",
    suites: [APPLICATION],
  },
  {
    name: "le maximum d'un montant écrit en texte reste celui des caractères (#1739)",
    group: "application",
    file: OUTILS,
    from: "  let parDataGouv = !nombresEnTexte;\n",
    to: "  let parDataGouv = true;\n",
    suites: [APPLICATION],
  },
  {
    name: "le profil n'est pas lu pour un minimum ou un maximum (#1739)",
    group: "application",
    file: OUTILS,
    from: "    comparaisonsAUnNombre(lus).length || extreme\n",
    to: "    comparaisonsAUnNombre(lus).length\n",
    suites: [APPLICATION],
  },
  {
    name: "le profil est lu pour compter (#1739)",
    group: "application",
    file: OUTILS,
    from: "    comparaisonsAUnNombre(lus).length || extreme\n",
    to: "    true\n",
    suites: [APPLICATION],
  },
  {
    name: "le minimum d'un montant écrit en texte reste celui des caractères (#1739)",
    group: "application",
    file: OUTILS,
    from: '  const extreme = (calcul === "min" || calcul === "max") && Boolean(cible);\n',
    to: '  const extreme = calcul === "max" && Boolean(cible);\n',
    suites: [APPLICATION],
  },
  {
    name: "une colonne de noms perd le maximum de data.gouv.fr (#1739)",
    group: "application",
    file: OUTILS,
    from: "    profil?.texte.get(cible)?.nombres === true;\n",
    to: "    profil?.texte.has(cible) === true;\n",
    suites: [APPLICATION],
  },
  {
    name: "un maximum lu comme des nombres ne dit pas pourquoi (#1739)",
    group: "application",
    file: OUTILS,
    from: ' Escouade les a lues comme des nombres.` : ""}',
    to: '` : ""}',
    suites: [APPLICATION],
  },
  {
    name: "less sur un montant écrit en texte part sans refus (#1738)",
    group: "application",
    file: OUTILS,
    from: 'const COMPARAISONS: ReadonlySet<Operateur> = new Set([\n  "less",\n',
    to: "const COMPARAISONS: ReadonlySet<Operateur> = new Set([\n",
    suites: [APPLICATION],
  },
  {
    name: "l'exemple du refus passe sans être nettoyé (#1738)",
    group: "application",
    file: OUTILS,
    from: "  const exemple = ligne(profil.texte.get(fautif.colonne)?.exemple, 60);\n",
    to: "  const exemple = profil.texte.get(fautif.colonne)?.exemple;\n",
    suites: [APPLICATION],
  },
  {
    name: "le refus propose in pour une valeur à virgule (#1738)",
    group: "application",
    file: OUTILS,
    from: "exact sur une valeur écrite comme dans le tableau, virgule comprise (in ne prend que des valeurs sans virgule).",
    to: "exact ou in sur des valeurs écrites comme dans le tableau.",
    suites: [APPLICATION],
  },
  {
    name: "le schéma ne dit pas que less et greater comprennent la borne (#1742)",
    group: "application",
    file: OUTILS,
    from: '        "`less` and `greater` include the value itself (≤, ≥): for more than or less than, use `strictly_greater` or `strictly_less` (>, <). `in` takes a list of values without commas.",\n',
    to: '        "The comparison.",\n',
    suites: [APPLICATION],
  },
  {
    name: "greater se dit > au lieu de ≥ (#1742)",
    group: "application",
    file: OUTILS,
    from: '  greater: "≥",\n',
    to: '  greater: ">",\n',
    suites: [APPLICATION],
  },
  {
    name: "less se dit < au lieu de ≤ (#1742)",
    group: "application",
    file: OUTILS,
    from: '  less: "≤",\n',
    to: '  less: "<",\n',
    suites: [APPLICATION],
  },
  {
    name: "strictly_greater dit la borne comprise (#1742)",
    group: "application",
    file: OUTILS,
    from: '    (l) => l.op === "less" || l.op === "greater",\n',
    to: "    (l) => COMPARAISONS.has(l.op),\n",
    suites: [APPLICATION],
  },
  {
    name: "less ne dit pas la borne comprise (#1742)",
    group: "application",
    file: OUTILS,
    from: '    (l) => l.op === "less" || l.op === "greater",\n',
    to: '    (l) => l.op === "greater",\n',
    suites: [APPLICATION],
  },
  {
    name: "un filtre exact se dit comme une comparaison (#1742)",
    group: "application",
    file: OUTILS,
    from: "  const comparaisons = lus.filter((l) => COMPARAISONS.has(l.op));\n  if (comparaisons.length === 0) return [];\n",
    to: "  const comparaisons = lus;\n  if (comparaisons.length === 0) return [];\n",
    suites: [APPLICATION],
  },
  {
    name: "query_table, aucune ligne : la comparaison n'est pas dite (#1742)",
    group: "application",
    file: OUTILS,
    from: " au total).`,\n          ...phraseDesComparaisons(lus),\n",
    to: " au total).`,\n",
    suites: [APPLICATION],
  },
  {
    name: "query_table, des lignes : la comparaison n'est pas dite (#1742)",
    group: "application",
    file: OUTILS,
    from: "          ...phraseDesComparaisons(lus),\n          ...(tri && triEnTexte\n",
    to: "          ...(tri && triEnTexte\n",
    suites: [APPLICATION],
  },
  {
    name: "count_table, compter : la comparaison n'est pas dite (#1742)",
    group: "application",
    file: OUTILS,
    from: "        ...phraseDesComparaisons(lus),\n      ],\n",
    to: "      ],\n",
    suites: [APPLICATION],
  },
  {
    name: "count_table, un maximum : la comparaison n'est pas dite (#1742)",
    group: "application",
    file: OUTILS,
    from: "        ...phraseDesComparaisons(lus),\n        comment,\n",
    to: "        comment,\n",
    suites: [APPLICATION],
  },
  {
    name: "count_table, par groupe : la comparaison n'est pas dite (#1742)",
    group: "application",
    file: OUTILS,
    from: "      ...phraseDesComparaisons(lus),\n      comment,\n",
    to: "      comment,\n",
    suites: [APPLICATION],
  },
  {
    name: "une seule ligne « répondent » aux filtres (#1742)",
    group: "application",
    file: OUTILS,
    from: '(total === 1 ? "répond aux filtres" : "répondent aux filtres")',
    to: '"répondent aux filtres"',
    suites: [APPLICATION],
  },
  {
    name: "une longue réponse d'API ne dit pas ce qui est coupé (#1753)",
    group: "api",
    file: OUTILS,
    from: "          ...ceQuiEstCoupe(texte).map((l) =>\n            cle ? sansLesCles(l, cle.entetes) : l,\n          ),\n",
    to: "",
    suites: [API],
  },
  {
    name: "une liste coupée ne dit pas son nombre d'éléments (#1753)",
    group: "api",
    file: OUTILS,
    from: "  if (Array.isArray(lue)) {\n    lignes.push(\n",
    to: "  if (Array.isArray(lue)) {\n    lignes.concat(\n",
    suites: [API],
  },
  {
    name: "le résumé de ce qui est coupé se lit avant le masquage, et ses lignes ne sont pas masquées (#1753)",
    group: "api",
    file: OUTILS,
    from: "          ...ceQuiEstCoupe(texte).map((l) =>\n            cle ? sansLesCles(l, cle.entetes) : l,\n          ),\n",
    to: "          ...ceQuiEstCoupe(brut),\n",
    suites: [CLES],
  },
  {
    name: "un long texte de champ entre dans le résumé de ce qui est coupé (#1753)",
    group: "api",
    file: OUTILS,
    from: "    if (ecrite.length > VALEUR_DU_RESUME_MAX) continue;\n",
    to: "",
    suites: [API],
  },
  {
    name: "un objet imbriqué entre dans le résumé de ce qui est coupé (#1753)",
    group: "api",
    file: OUTILS,
    from: '      typeof valeur !== "string"\n    )\n      continue;\n',
    to: '      typeof valeur !== "string"\n    ) {\n    }\n',
    suites: [API],
  },
  {
    name: "un texte de champ garde ses caractères invisibles dans le résumé (#1753)",
    group: "api",
    file: OUTILS,
    from: '        ? (ligne(valeur, Number.MAX_SAFE_INTEGER) ?? "")\n',
    to: "        ? valeur\n",
    suites: [API],
  },
  {
    name: "une clé renvoyée en échappements uXXXX reste en clair dans la réponse (#1753)",
    group: "cles",
    file: SORTIE_CLES,
    from: "      sortie = sortie.replace(cleSousToutesSesFormes(valeur), CLE_MASQUEE);\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "une clé échappée en chiffres hexadécimaux majuscules n'est pas masquée (#1753)",
    group: "cles",
    file: SORTIE_CLES,
    from: "        .map((c) => (/[a-f]/.test(c) ? ",
    to: "        .map((c) => (/[^\\s\\S]/.test(c) ? ",
    suites: [CLES],
  },
  {
    name: "une clé écrite par un échappement court (barre, guillemet, barre inverse) n'est pas masquée (#1753)",
    group: "cles",
    file: SORTIE_CLES,
    from: "    if (courte) formes.push(courte);\n",
    to: "",
    suites: [CLES],
  },
  {
    name: "le masquage de la clé prend aussi un texte d'une autre casse (#1753)",
    group: "cles",
    file: SORTIE_CLES,
    from: '  return new RegExp(motif, "g");\n',
    to: '  return new RegExp(motif, "gi");\n',
    suites: [CLES],
  },
  {
    name: "les lignes du résumé ne sont pas masquées : une clé coupée par un invisible y sort entière (#1753)",
    group: "api",
    file: OUTILS,
    from: "          ...ceQuiEstCoupe(texte).map((l) =>\n            cle ? sansLesCles(l, cle.entetes) : l,\n          ),\n",
    to: "          ...ceQuiEstCoupe(texte),\n",
    suites: [CLES],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([LIGNES]) });
