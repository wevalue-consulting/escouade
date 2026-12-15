// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1045. Les jetons des appels au modèle que le produit ne compte pas. Le titre a sa ligne de
 * consommation, mais le routage, le choix des outils et la relecture automatique n'en ont pas
 * (`compteurs-chaine.ts` ne compte que leurs lignes au registre). Seul le fournisseur voit leurs
 * jetons. Ce relevé classe chaque requête reçue par le fournisseur du banc d'après sa consigne,
 * puis additionne les jetons par classe.
 *
 * L'entrée est un journal de requêtes, une ligne JSON par requête :
 * `{"chemin": "/v1/chat/completions", "corps": {…}, "usage": {"entree": 1200, "sortie": 40}}`.
 * `corps` est le corps JSON envoyé, tel quel. `usage` donne les jetons que le fournisseur a
 * rendus, ou `null` s'il n'en a rendu aucun. Le relevé ne restitue ni texte ni identifiant.
 */

export const CLASSES = [
  "tour",
  "titre",
  "routage",
  "choix_des_outils",
  "relecture_automatique",
  "vecteurs",
  "hors_demande",
  "inconnu",
] as const;
export type Classe = (typeof CLASSES)[number];

/*
 * Le routage, le choix des outils et la relecture passent par `createModelCompleter`
 * (`server/src/routing/model.ts`) : un seul message, de la personne, sans consigne système ni
 * outils, qui commence par la première ligne de leur consigne. Le test les éprouve sur les vraies
 * consignes : si l'une change de première ligne, il échoue.
 */
const SEUL_MESSAGE: readonly (readonly [string, Classe])[] = [
  [
    "You route a person's message to the one coworker best suited to it.\n",
    "routage",
  ],
  [
    "You choose which capabilities to load for the message below. You are not answering it.\n",
    "choix_des_outils",
  ],
  [
    "You review one action an AI assistant is about to take on a person's behalf, before it runs.\n",
    "relecture_automatique",
  ],
];

/*
 * Le titre (`channels/titler.ts`), l'analyse d'apprentissage (`apprentissage/modele.ts`) et le
 * résumé d'une session vocale (`voice/summary.ts`) : une consigne système, puis un seul message de la
 * personne, sans outils. Les deux derniers ne relèvent d'aucune demande.
 */
const AVEC_CONSIGNE: readonly (readonly [string, Classe])[] = [
  ["You name conversations, like a title in a sidebar. ", "titre"],
  [
    "Tu aides une personne à garder ses bonnes méthodes de travail sous forme de compétences réutilisables.\n",
    "hors_demande",
  ],
  [
    "Summarize this voice conversation in one or two concise sentences for its chat history. ",
    "hors_demande",
  ],
];

type Message = { role: string; texte: string | null };
type Forme = { consignes: string[]; messages: Message[]; outils: boolean };

function objet(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Le texte d'un contenu, chaîne ou blocs de texte. Un bloc sans texte (image, fichier) : null. */
function texte(contenu: unknown): string | null {
  if (typeof contenu === "string") return contenu;
  if (!Array.isArray(contenu)) return null;
  const morceaux: string[] = [];
  for (const bloc of contenu) {
    if (!objet(bloc) || typeof bloc.text !== "string") return null;
    morceaux.push(bloc.text);
  }
  return morceaux.join("");
}

/**
 * Consignes, messages et outils d'une requête, selon l'API de son chemin : Chat Completions,
 * Messages d'Anthropic ou Responses. Une autre route, ou un corps qui n'a pas cette forme : null.
 */
function lireForme(chemin: string, corps: unknown): Forme | null {
  if (!objet(corps)) return null;
  const outils = Array.isArray(corps.tools) && corps.tools.length > 0;
  const consignes: string[] = [];
  const messages: Message[] = [];
  const lireMessages = (liste: unknown) => {
    if (!Array.isArray(liste)) return false;
    for (const m of liste) {
      if (!objet(m)) return false;
      // Responses : un appel d'outil ou son résultat n'a pas de rôle. C'est un pas du tour.
      const role = typeof m.role === "string" ? m.role : String(m.type);
      if (role === "system" || role === "developer")
        consignes.push(texte(m.content) ?? "");
      else messages.push({ role, texte: texte(m.content) });
    }
    return true;
  };
  if (chemin.endsWith("/chat/completions")) {
    if (!lireMessages(corps.messages)) return null;
  } else if (chemin.endsWith("/messages")) {
    if (corps.system !== undefined) consignes.push(texte(corps.system) ?? "");
    if (!lireMessages(corps.messages)) return null;
  } else if (chemin.endsWith("/responses")) {
    if (typeof corps.instructions === "string")
      consignes.push(corps.instructions);
    if (typeof corps.input === "string")
      messages.push({ role: "user", texte: corps.input });
    else if (!lireMessages(corps.input)) return null;
  } else return null;
  return { consignes, messages, outils };
}

function cheminDe(adresse: string) {
  try {
    return new URL(adresse, "http://banc.invalid").pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/**
 * La classe d'une requête. La forme décide avant le texte : la demande d'une personne peut citer
 * la première ligne d'une consigne, mais un tour porte toujours la consigne de son collègue. Une
 * requête sans consigne connue ni consigne système reste `inconnu`, par exemple un appel de
 * l'administration, l'OCR ou la dictée.
 */
export function classer(adresse: string, corps: unknown): Classe {
  const chemin = cheminDe(adresse);
  if (chemin.endsWith("/embeddings")) return "vecteurs";
  const forme = lireForme(chemin, corps);
  if (!forme) return "inconnu";
  const { consignes, messages, outils } = forme;
  const seul = messages.length === 1 && messages[0]?.role === "user";
  if (!outils && seul && consignes.length === 0) {
    const t = messages[0]?.texte ?? "";
    return (
      SEUL_MESSAGE.find(([debut]) => t.startsWith(debut))?.[1] ?? "inconnu"
    );
  }
  if (!outils && seul && consignes.length === 1) {
    const c = consignes[0] ?? "";
    const trouvee = AVEC_CONSIGNE.find(([debut]) => c.startsWith(debut));
    if (trouvee) return trouvee[1];
  }
  return consignes.some((c) => c.trim() !== "") ? "tour" : "inconnu";
}

function jetons(n: unknown) {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function lireLigne(x: unknown) {
  if (
    !objet(x) ||
    !Object.keys(x).every((k) => ["chemin", "corps", "usage"].includes(k))
  )
    return null;
  const { chemin, corps, usage } = x;
  if (
    typeof chemin !== "string" ||
    chemin.trim() === "" ||
    chemin.length > 2048
  )
    return null;
  if (usage === undefined || usage === null)
    return { chemin, corps, usage: null };
  if (
    !objet(usage) ||
    Object.keys(usage).length !== 2 ||
    !jetons(usage.entree) ||
    !jetons(usage.sortie)
  )
    return null;
  return {
    chemin,
    corps,
    usage: { entree: usage.entree as number, sortie: usage.sortie as number },
  };
}

/**
 * Le bilan d'un journal. Chaque classe donne ses requêtes, celles sans compteur du fournisseur, et
 * ses jetons. Une seule requête sans compteur rend les deux sommes de sa classe inconnues (`null`),
 * jamais zéro.
 */
export function bilan(
  lignes: readonly unknown[],
  // Le numéro de chaque ligne dans le fichier, lignes vides comprises, pour le message d'erreur.
  numeros: readonly number[] = lignes.map((_, i) => i + 1),
) {
  const comptes = new Map(
    CLASSES.map((c) => [
      c,
      { requetes: 0, sans_mesure: 0, entree: 0, sortie: 0 },
    ]),
  );
  lignes.forEach((brute, i) => {
    const ligne = lireLigne(brute);
    const compte = ligne && comptes.get(classer(ligne.chemin, ligne.corps));
    if (!ligne || !compte) throw new Error(`Ligne ${numeros[i]} invalide.`);
    compte.requetes += 1;
    if (!ligne.usage) compte.sans_mesure += 1;
    else {
      compte.entree += ligne.usage.entree;
      compte.sortie += ligne.usage.sortie;
    }
  });
  return {
    requetes: lignes.length,
    classes: Object.fromEntries(
      [...comptes].map(([classe, c]) => [
        classe,
        {
          requetes: c.requetes,
          sans_mesure: c.sans_mesure,
          entree: c.sans_mesure ? null : c.entree,
          sortie: c.sans_mesure ? null : c.sortie,
        },
      ]),
    ) as Record<
      Classe,
      {
        requetes: number;
        sans_mesure: number;
        entree: number | null;
        sortie: number | null;
      }
    >,
  };
}

if (import.meta.main) {
  try {
    const nonVides = (await Bun.stdin.text())
      .split("\n")
      .map((ligne, i) => ({ ligne: ligne.trim(), numero: i + 1 }))
      .filter(({ ligne }) => ligne !== "");
    const lignes = nonVides.map(({ ligne, numero }) => {
      try {
        return JSON.parse(ligne) as unknown;
      } catch {
        throw new Error(`Ligne ${numero} illisible.`);
      }
    });
    const numeros = nonVides.map(({ numero }) => numero);
    console.log(JSON.stringify(bilan(lignes, numeros), null, 2));
  } catch (erreur) {
    // Seul le numéro de la ligne sort, jamais son contenu.
    const message = erreur instanceof Error ? erreur.message : "";
    console.error(
      /^Ligne \d+ (illisible|invalide)\.$/.test(message)
        ? `Journal refusé. ${message}`
        : "Journal refusé.",
    );
    process.exitCode = 1;
  }
}
