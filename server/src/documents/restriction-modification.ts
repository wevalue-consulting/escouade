// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1077) : ce qu'un document Word (`.docx`) dit de sa restriction de modification, en
 * quatre états, et comment chacun se dit.
 *
 * La lecture du fichier se fait dans le processus enfant du lecteur, avec les mêmes bornes que le reste
 * du document (`readWordRestriction` dans `office-markdown.ts`). Ce module ne lit rien : il nomme les
 * états, revérifie côté serveur ce que l'enfant en dit ({@link checkedRestriction}) et donne les
 * phrases. Il n'importe rien, pour que l'enfant comme le serveur puissent s'en servir.
 *
 * LES QUATRE ÉTATS. Le document les porte dans sa partie de paramètres (`word/settings.xml`, trouvée
 * par la relation `settings` de la partie principale), selon ECMA-376, partie 1 :
 *  - « none » : aucune protection n'y est déclarée (ni `w:documentProtection`, ni `w:writeProtection`),
 *    ou le document n'a pas de paramètres du tout. La norme : sans ces éléments, aucune protection ne
 *    s'applique ;
 *  - « inactive » : une protection est déclarée, et le fichier dit explicitement qu'elle ne s'applique
 *    pas (`w:enforcement` à 0, `false` ou `off` ; `w:edit="none"` sans restriction de mise en forme ;
 *    `w:writeProtection` dont `w:recommended` est faux, sans mot de passe) ;
 *  - « active » : une restriction s'applique, et `kinds` dit lesquelles ;
 *  - « unknown » : le fichier ne permet pas de trancher, et `doubt` dit pourquoi. Un doute ne vaut
 *    JAMAIS absence de restriction : il suspend une copie modifiée comme une restriction active.
 *
 * « MARQUÉ COMME FINAL » (#1719). Word ne l'écrit pas dans les paramètres, mais dans les propriétés
 * personnalisées du paquet (`_MarkAsFinal`, `docProps/custom.xml`) : lu à part, il donne les mêmes
 * quatre états, et se réunit à ceux des paramètres (une restriction active l'emporte, puis un doute).
 */

/** Ce qu'une restriction active interdit ou impose. */
export const RESTRICTION_KINDS = [
  /** `w:documentProtection w:edit="readOnly"` appliquée : lecture seule. */
  "read-only",
  /** `w:edit="comments"` : seuls les commentaires sont permis. */
  "comments",
  /** `w:edit="trackedChanges"` : toute modification est suivie. */
  "tracked-changes",
  /** `w:edit="forms"` : seuls les champs de formulaire se remplissent. */
  "forms",
  /** `w:formatting` vrai : la mise en forme est limitée aux styles permis. */
  "formatting",
  /**
   * `w:writeProtection` avec une empreinte de mot de passe, ou sans aucun attribut : la norme fait
   * alors demander un mot de passe pour sortir de la lecture seule.
   */
  "write-password",
  /** `w:writeProtection w:recommended` vrai : l'auteur recommande d'ouvrir le document en lecture seule. */
  "read-only-recommended",
  /**
   * Escouade (#1719) : « Marquer comme final » de Word, la propriété personnalisée `_MarkAsFinal`
   * vraie (`docProps/custom.xml`). Word ouvre alors le document en lecture seule, que la personne
   * peut quitter : comme la recommandation, c'est l'avis de l'auteur.
   */
  "marked-final",
] as const;

export type RestrictionKind = (typeof RESTRICTION_KINDS)[number];

/** Pourquoi la restriction n'a pas pu être tranchée. */
export const RESTRICTION_DOUBTS = [
  /** La relation `settings` désigne une partie absente de l'archive. */
  "settings-missing",
  /** L'archive contient des paramètres (`word/settings.xml`) que rien ne relie au document. */
  "settings-unlinked",
  /** Plusieurs relations `settings` : on ne sait pas laquelle un logiciel lirait. */
  "settings-duplicated",
  /**
   * La partie de paramètres n'a pas pu être lue : bornes de lecture atteintes, entrée chiffrée ou
   * abîmée, ou racine qui n'est pas `w:settings`.
   */
  "settings-unreadable",
  /** Deux `w:documentProtection`, ou deux `w:writeProtection`. */
  "protection-duplicated",
  /** `w:documentProtection` restreint quelque chose sans dire si la protection est appliquée. */
  "enforcement-missing",
  /** La protection est appliquée sans dire ce qu'elle restreint. */
  "edit-missing",
  /** Une valeur que la norme ne prévoit pas (`w:edit`, `w:enforcement`, `w:formatting`, `w:recommended`). */
  "value-unknown",
  /** Côté serveur : la réponse de l'enfant sur la restriction n'a pas pu être revérifiée. */
  "unverified",
  /**
   * Escouade (#1719) : les propriétés personnalisées du paquet, où Word écrit « Marqué comme final »,
   * sont annoncées deux fois, désignent une partie absente, ou ne se lisent pas.
   */
  "custom-properties-unreadable",
  /**
   * Escouade (#1719) : des propriétés personnalisées que rien ne relie au document (ou reliées
   * seulement en externe) portent un `_MarkAsFinal` qui n'est pas faux : Word ne les lit pas, un
   * autre outil pourrait les lire.
   */
  "custom-properties-unlinked",
] as const;

export type RestrictionDoubt = (typeof RESTRICTION_DOUBTS)[number];

export type WordEditRestriction =
  | { state: "none" }
  | { state: "inactive" }
  | { state: "active"; kinds: RestrictionKind[] }
  | { state: "unknown"; doubt: RestrictionDoubt };

const KINDS: ReadonlySet<string> = new Set(RESTRICTION_KINDS);
const DOUBTS: ReadonlySet<string> = new Set(RESTRICTION_DOUBTS);

/**
 * Ce que l'enfant dit de la restriction, revérifié : un état connu, des sortes connues, sans
 * doublon, dans l'ordre de {@link RESTRICTION_KINDS}, un doute connu. Rien d'autre n'est cru, et
 * rien du fichier n'y passe. Toute autre réponse, ou une réponse absente, devient « unknown » :
 * jamais « none ».
 */
export function checkedRestriction(value: unknown): WordEditRestriction {
  const unverified: WordEditRestriction = {
    state: "unknown",
    doubt: "unverified",
  };
  if (typeof value !== "object" || value === null) return unverified;
  const { state, kinds, doubt } = value as Record<string, unknown>;
  switch (state) {
    case "none":
    case "inactive":
      return { state };
    case "unknown":
      return typeof doubt === "string" && DOUBTS.has(doubt)
        ? { state, doubt: doubt as RestrictionDoubt }
        : unverified;
    case "active": {
      if (!Array.isArray(kinds) || kinds.length === 0) return unverified;
      if (!kinds.every((kind) => typeof kind === "string" && KINDS.has(kind)))
        return unverified;
      if (new Set(kinds).size !== kinds.length) return unverified;
      return {
        state,
        kinds: RESTRICTION_KINDS.filter((kind) => kinds.includes(kind)),
      };
    }
    default:
      return unverified;
  }
}

/** Ce que chaque restriction active interdit ou impose, dit à la personne et au modèle. */
export const RESTRICTION_KIND_TEXT: Readonly<Record<RestrictionKind, string>> =
  {
    "read-only": "lecture seule imposée",
    comments: "seuls les commentaires y sont permis",
    "tracked-changes": "toute modification doit y être suivie",
    forms: "seuls ses champs de formulaire peuvent être remplis",
    formatting: "sa mise en forme est limitée aux styles permis",
    "write-password": "un mot de passe est demandé pour le modifier",
    "read-only-recommended":
      "son auteur recommande de l'ouvrir en lecture seule",
    "marked-final": "son auteur l'a marqué comme final",
  };

/** Pourquoi la restriction n'a pas pu être vérifiée, dit à la personne. */
export const RESTRICTION_DOUBT_TEXT: Readonly<
  Record<RestrictionDoubt, string>
> = {
  "settings-missing": "ses paramètres sont annoncés, mais absents du fichier",
  "settings-unlinked":
    "il contient des paramètres que rien ne relie au document",
  "settings-duplicated": "il annonce plusieurs parties de paramètres",
  "settings-unreadable":
    "ses paramètres n'ont pas pu être lus dans les limites de lecture",
  "protection-duplicated": "il déclare deux fois la même protection",
  "enforcement-missing": "sa protection ne dit pas si elle est appliquée",
  "edit-missing": "sa protection est appliquée sans dire ce qu'elle restreint",
  "value-unknown": "sa protection porte une valeur que la norme ne prévoit pas",
  unverified: "la réponse du lecteur n'a pas pu être revérifiée",
  "custom-properties-unreadable":
    "ses propriétés personnalisées, où Word dit s'il est marqué comme final, n'ont pas pu être lues",
  "custom-properties-unlinked":
    "il contient une marque « final » que rien ne relie au document",
};

/** Les restrictions actives, en une liste lisible : « a, b et c ». */
export function restrictionKindsText(
  kinds: readonly RestrictionKind[],
): string {
  const texts = kinds.map((kind) => RESTRICTION_KIND_TEXT[kind]);
  if (texts.length <= 1) return texts.join("");
  return `${texts.slice(0, -1).join(", ")} et ${texts.at(-1)}`;
}

/**
 * La note qui suit le texte d'un document Word protégé, HORS de l'enveloppe des contenus non
 * fiables : elle vient de nous, et rien du fichier n'y passe (des codes revérifiés, changés en
 * phrases ici). Vide si aucune restriction n'est active : un doute ne se dit qu'au bilan d'une copie
 * modifiée (`copie-modifiee.ts`), pour ne pas charger chaque lecture d'une note.
 */
export function restrictionNote(restriction: WordEditRestriction): string {
  if (restriction.state !== "active") return "";
  return `[Ce document Word porte une restriction de modification : ${restrictionKindsText(restriction.kinds)}. Il peut être lu et cité. Une version modifiée doit respecter cette restriction : si une demande la dépasse, dites-le, et proposez d'en demander une version modifiable à son auteur. Sa protection n'est jamais retirée.]`;
}

/**
 * Escouade (#2136) : ce qu'il faut savoir d'un document Word copié sur l'ordinateur du collègue IA,
 * avant qu'il le modifie : sa restriction, et son suivi des modifications. Rien du fichier n'y passe.
 * Une restriction douteuse, ou une lecture qui a échoué (`null`), se dit aussi : le silence ne doit
 * valoir que pour un document vérifié. Vide pour un document sans restriction ni suivi.
 */
export function noteAvantModification(
  document: {
    restriction?: WordEditRestriction;
    tracksChanges?: true;
  } | null,
): string {
  const restriction = document?.restriction;
  const notes = [
    !restriction || restriction.state === "unknown"
      ? "[La protection de ce document Word contre la modification n'a pas pu être vérifiée. Il est peut-être protégé.]"
      : restrictionNote(restriction),
    document?.tracksChanges
      ? "[Le suivi des modifications est activé dans ce document Word. Dans une version modifiée, un ajout ou un retrait doit rester une modification suivie, à accepter ou à refuser.]"
      : "",
  ].filter((note) => note !== "");
  return notes.length === 0
    ? ""
    : [
        ...notes,
        "[Si la personne vous a demandé de modifier ce document, dites-lui ce qui précède, en nommant le document, avant de lui remettre une version modifiée.]",
      ].join("\n\n");
}
