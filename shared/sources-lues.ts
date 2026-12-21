// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#874, spec 29 §4) : la partie structurée des résultats de l'application « Données
 * ouvertes », et la mention « Lu à la source » qu'en tire l'écran.
 *
 * CE QUE C'EST. À la fin de chaque résultat réussi, après sa référence, l'application écrit une ligne
 * fixe : la marque, puis un objet JSON qui nomme chaque jeu ou API rendu (son lien, son titre, son
 * producteur, sa licence, sa date). Le lien est composé par l'application sur l'hôte du site, jamais
 * lu dans une réponse ; le titre et le producteur, eux, sont écrits par le producteur.
 *
 * POURQUOI DANS LE TEXTE, DANS L'ENVELOPPE. Le résultat d'un outil voyage comme un seul texte, que lit
 * le modèle et que garde le fil (`server/src/plugins/tools.ts`, `vendorAnswer`). Un titre est du
 * contenu extérieur : la ligne reste donc dans l'enveloppe des contenus extérieurs, comme le reste.
 *
 * POURQUOI ELLE NE SE CONTREFAIT PAS. Une cellule ou une description peut recopier la marque. Mais la
 * vraie ligne est la DERNIÈRE de l'enveloppe, et l'enveloppe se ferme juste après : un contenu ne
 * peut pas fermer l'enveloppe (`markUntrusted` neutralise sa balise fermante), et l'application écrit
 * sa ligne après tout contenu. {@link sourcesLuesDuResultat} ne lit donc que la ligne collée à la
 * fermeture qui termine le texte. Un texte coupé en route n'a plus cette fin : rien n'est lu, et
 * aucun lien ne porte de mention.
 *
 * CE QUE L'ÉCRAN EN FAIT. Il compare l'adresse de chaque lien de la réponse, après
 * {@link lienNormalise} (casse de l'hôte, barre finale), aux liens de ces lignes, dans les résultats
 * des outils de l'application du même fil. Il ne lit aucun identifiant dans l'adresse et ne déduit
 * rien de sa forme. Ce n'est pas un contrôle de sécurité : une aide à la relecture.
 *
 * Escouade (#1521) : APRÈS UNE CONSULTATION. Quand un collègue IA en consulte un autre (Veille,
 * Documentation), les appels de l'application se font dans le fil du collègue consulté, pas dans
 * celui de la personne. Le serveur recopie alors leur partie structurée en dernière ligne de la
 * réponse consultée, dans son enveloppe ({@link avecLigneDesSources}), et {@link sourcesLuesDuFil}
 * la lit dans le résultat de la consultation, comme dans celui d'un outil de l'application.
 */

import { readSubagentResult, SUBAGENT_TOOL } from "./subagent";

/** Le début de la ligne, tel que l'écrit le serveur et que le cherche l'écran. */
export const MARQUE_SOURCES_LUES =
  "Partie structurée, pour l'écran (ne pas recopier) :";

/** Le préfixe des outils de l'application intégrée, tel que les nomme le fil. */
export const OUTILS_DONNEES_OUVERTES_PREFIXE = "mcp__donnees-ouvertes__";

/** Les sites dont un lien peut porter la mention : ceux que l'application compose. */
export const SITES_DONNEES_OUVERTES: readonly string[] = Object.freeze([
  "https://www.data.gouv.fr",
  "https://demo.data.gouv.fr",
]);

/** Un jeu ou une API qu'un résultat a rendu, tel que sa fiche le nomme. */
export type SourceLue = {
  lien: string;
  titre: string;
  producteur?: string;
  licence?: string;
  /** La dernière mise à jour, en français (« 3 décembre 2026 »). */
  date?: string;
  /** Le fichier lu, quand l'outil en a lu un. */
  fichier?: string;
};

/** Au plus, par résultat : une page de recherche en rend dix. */
const SOURCES_MAX = 50;
const TEXTE_MAX = 300;

/** La ligne à écrire à la fin d'un résultat, ou rien s'il n'a rendu aucun jeu ni aucune API. */
export function ligneDesSourcesLues(sources: readonly SourceLue[]): string {
  if (sources.length === 0) return "";
  return `${MARQUE_SOURCES_LUES} ${JSON.stringify({ sources: sources.slice(0, SOURCES_MAX) })}`;
}

/**
 * Une adresse comparable : https seulement, hôte en minuscules (ce que fait déjà `URL`), sans la ou
 * les barres finales du chemin. Rien d'autre ne change : ni la requête, ni le fragment. `null` pour ce
 * qui n'est pas une adresse https.
 */
export function lienNormalise(adresse: unknown): string | null {
  if (typeof adresse !== "string") return null;
  let url: URL;
  try {
    url = new URL(adresse);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const chemin = url.pathname.replace(/\/+$/, "");
  return `https://${url.host}${chemin}${url.search}${url.hash}`;
}

function texte(valeur: unknown): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const propre = valeur.replace(/\s+/g, " ").trim();
  return propre ? propre.slice(0, TEXTE_MAX) : undefined;
}

const FERMETURE = "\n</untrusted_data>";

/**
 * Les sources d'un résultat de l'application, lues dans sa dernière ligne seulement, et seulement si
 * cette ligne est collée à la fermeture de l'enveloppe qui termine le texte. Toute autre forme : rien.
 *
 * `resultat` est le texte tel que le fil le garde, déjà décodé s'il arrivait en chaîne JSON
 * (`asText`). Un lien qui n'est pas sur un site de l'application est laissé de côté.
 */
export function sourcesLuesDuResultat(resultat: unknown): SourceLue[] {
  if (typeof resultat !== "string") return [];
  const fin = resultat.trimEnd();
  if (!fin.endsWith(FERMETURE)) return [];
  const contenu = fin.slice(0, -FERMETURE.length);
  const debutDeLigne = contenu.lastIndexOf("\n") + 1;
  const derniere = contenu.slice(debutDeLigne);
  if (!derniere.startsWith(`${MARQUE_SOURCES_LUES} `)) return [];
  let corps: unknown;
  try {
    corps = JSON.parse(derniere.slice(MARQUE_SOURCES_LUES.length + 1));
  } catch {
    return [];
  }
  const liste =
    corps && typeof corps === "object" && !Array.isArray(corps)
      ? (corps as { sources?: unknown }).sources
      : undefined;
  if (!Array.isArray(liste)) return [];
  const sources: SourceLue[] = [];
  for (const brut of liste.slice(0, SOURCES_MAX)) {
    if (!brut || typeof brut !== "object") continue;
    const s = brut as Record<string, unknown>;
    const lien = lienNormalise(s.lien);
    const titre = texte(s.titre);
    if (!lien || !titre) continue;
    if (!SITES_DONNEES_OUVERTES.includes(new URL(lien).origin)) continue;
    const producteur = texte(s.producteur);
    const licence = texte(s.licence);
    const date = texte(s.date);
    const fichier = texte(s.fichier);
    sources.push({
      lien,
      titre,
      ...(producteur ? { producteur } : {}),
      ...(licence ? { licence } : {}),
      ...(date ? { date } : {}),
      ...(fichier ? { fichier } : {}),
    });
  }
  return sources;
}

/**
 * Le résultat sans sa ligne de sources, pour l'afficher à la personne : dans son enveloppe ou déjà
 * déballé. Inchangé si sa dernière ligne n'est pas celle des sources. Ne sert qu'à l'affichage : une
 * dernière ligne contrefaite disparaît de l'écran, elle ne donne aucune mention.
 */
export function sansLigneDesSources(resultat: string): string {
  const fin = resultat.trimEnd();
  const enveloppe = fin.endsWith(FERMETURE);
  const contenu = enveloppe ? fin.slice(0, -FERMETURE.length) : fin;
  const debutDeLigne = contenu.lastIndexOf("\n") + 1;
  if (!contenu.slice(debutDeLigne).startsWith(`${MARQUE_SOURCES_LUES} `))
    return resultat;
  const avant = contenu.slice(0, debutDeLigne).replace(/\n+$/, "");
  return enveloppe ? `${avant}${FERMETURE}` : avant;
}

/**
 * Escouade (#1521) : la réponse d'un collègue consulté, avec en dernière ligne la partie structurée
 * de ce qu'il a lu dans l'application. Le serveur l'écrit avant de mettre la réponse dans son
 * enveloppe : la ligne est donc collée à la fermeture, comme celle d'un résultat de l'application.
 *
 * Sans source lue, la réponse reste telle quelle, sauf si sa dernière ligne commence par la marque :
 * le collègue consulté l'aurait écrite lui-même (recopiée d'un résultat, ou dictée par un contenu
 * lu). Une ligne vide la suit alors, et l'écran ne la lit pas.
 */
export function avecLigneDesSources(
  reponse: string,
  sources: readonly SourceLue[],
): string {
  const corps = reponse.trimEnd();
  const ligne = ligneDesSourcesLues(sources);
  if (ligne) return `${corps}\n${ligne}`;
  const derniere = corps.slice(corps.lastIndexOf("\n") + 1);
  return derniere.startsWith(`${MARQUE_SOURCES_LUES} `)
    ? `${corps}\n`
    : reponse;
}

/**
 * Escouade (#1521) : les sources que porte le résultat d'une consultation (`run_subagent` qui nomme
 * un `colleague`), lues dans la dernière ligne de sa réponse. Rien pour un sous-agent, un échec ou un
 * arrêt avant une validation : le serveur n'écrit la ligne que dans la réponse d'une consultation.
 */
function sourcesDeLaConsultation(resultat: unknown): SourceLue[] {
  if (typeof resultat !== "string") return [];
  const lu = readSubagentResult(resultat);
  if (!lu?.colleague || !("answer" in lu)) return [];
  return sourcesLuesDuResultat(lu.answer);
}

/**
 * Ce qu'un fil a lu : chaque lien normalisé, avec la source qui le nomme (la dernière lecture gagne).
 * `appels` : chaque appel d'outil du fil, avec son nom et son résultat s'il en a un. Seuls ceux de
 * l'application intégrée comptent : un outil du même nom chez un autre serveur ne compte pas.
 * Escouade (#1521) : et la consultation d'un collègue, pour ce qu'il a lu avec l'application.
 */
export function sourcesLuesDuFil(
  appels: Iterable<{ nom: string; resultat?: unknown }>,
): Map<string, SourceLue> {
  const lues = new Map<string, SourceLue>();
  for (const { nom, resultat } of appels) {
    const sources = nom.startsWith(OUTILS_DONNEES_OUVERTES_PREFIXE)
      ? sourcesLuesDuResultat(resultat)
      : nom === SUBAGENT_TOOL
        ? sourcesDeLaConsultation(resultat)
        : [];
    for (const source of sources) lues.set(source.lien, source);
  }
  return lues;
}

/** Un message d'un fil AG-UI, réduit à ce que lisent les mentions. */
type MessageDuFil = {
  role: string;
  content?: unknown;
  toolCallId?: string | undefined;
  toolCalls?: readonly { id: string; function: { name: string } }[] | undefined;
};

/** Le texte d'un résultat, décodé s'il arrive en chaîne JSON, comme le fil le garde. */
export function decodeUneFois(texte: string): string {
  const net = texte.trim();
  if (!net.startsWith('"')) return texte;
  try {
    const lu: unknown = JSON.parse(net);
    return typeof lu === "string" ? lu : texte;
  } catch {
    return texte;
  }
}

/**
 * Les appels d'outil d'un fil de messages, chacun avec le résultat décodé que porte le message d'outil
 * du même identifiant, s'il en a un : ce que lisent {@link sourcesLuesDuFil} et `textesLusDuFil`.
 */
export function appelsDuFil(
  messages: Iterable<MessageDuFil>,
): { nom: string; resultat?: string }[] {
  const tous = [...messages];
  const resultats = new Map<string, string>();
  for (const { role, content, toolCallId } of tous)
    if (role === "tool" && toolCallId && typeof content === "string")
      resultats.set(toolCallId, decodeUneFois(content));
  return tous.flatMap(({ role, toolCalls }) =>
    role === "assistant"
      ? (toolCalls ?? []).map((appel) => {
          const resultat = resultats.get(appel.id);
          return {
            nom: appel.function.name,
            ...(resultat === undefined ? {} : { resultat }),
          };
        })
      : [],
  );
}
