// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1520) : l'état des originaux d'un lot de documents (#1059). La preuve du besoin demande
 * des « originaux intacts » ; ce module permet au produit de le dire, en lecture seule.
 *
 *  - {@link releverOriginaux} prend l'empreinte (SHA-256) et la taille de chaque original, sur les
 *    octets que son connecteur a lus (`SourceLue`). L'inventaire avant traitement
 *    (`inventaire-lot.ts`) rend ce relevé, pris sur les mêmes sources que ses décisions : c'est
 *    l'état des originaux au moment où la personne relit le périmètre.
 *  - {@link verifierOriginaux} compare ce relevé aux mêmes fichiers relus plus tard, par leur
 *    connecteur : chaque original est **intact**, **modifié** ou **non vérifié**.
 *
 * DU CÔTÉ SÛR : seul un original relu, lisible, aux mêmes empreinte et taille que celles du relevé,
 * est intact. Un original absent de la relecture, illisible à la relecture (refus du service, droits
 * retirés, fichier trop gros…), ou qui n'avait pas d'empreinte au relevé (illisible dès l'inventaire)
 * est « non vérifié » : son état n'est pas prouvé, et il ne compte jamais comme intact. Un même
 * fichier relu deux fois doit l'être deux fois à l'identique.
 *
 * Un original se retrouve par son service et son identifiant dans ce service (`SourceLue.fichier`),
 * jamais par son nom : deux documents de même nom restent deux originaux, et un original renommé
 * entre-temps reste le même. Le module n'écrit rien, ne garde rien d'une fois sur l'autre et ne lit
 * rien lui-même : les relectures viennent de l'appelant, par le connecteur du service. Rien du contenu
 * des documents ne passe dans les phrases : le nom, qui vient de la personne, s'écrit à côté.
 */
import { createHash } from "node:crypto";
import type { SourceLue } from "./copie-modifiee";

/** Un original du lot : le nom que lui donnent la table et le bilan, et sa source lue. */
export type OriginalLu = { nom: string; source: SourceLue };

/** L'empreinte d'un contenu : SHA-256 en hexadécimal minuscule, et taille en octets. */
export type Empreinte = { sha256: string; taille: number };

/** Un original au relevé. `empreinte` est `null` quand son contenu n'a pas pu être lu. */
export type OriginalReleve = {
  nom: string;
  service: SourceLue["service"];
  fichier: string;
  empreinte: Empreinte | null;
};

export const ETATS_ORIGINAL = ["intact", "modifie", "non-verifie"] as const;
export type EtatOriginal = (typeof ETATS_ORIGINAL)[number];

export const RAISONS_NON_VERIFIE = [
  "sans-empreinte",
  "non-relu",
  "illisible",
] as const;
export type RaisonNonVerifie = (typeof RAISONS_NON_VERIFIE)[number];

export type VerificationOriginal =
  | (OriginalReleve & { etat: "intact" | "modifie"; texte: string })
  | (OriginalReleve & {
      etat: "non-verifie";
      raison: RaisonNonVerifie;
      texte: string;
    });

export type VerificationOriginaux = {
  /** Un résultat par original du relevé, dans l'ordre du relevé. */
  originaux: VerificationOriginal[];
  recapitulatif: {
    total: number;
    intacts: number;
    modifies: number;
    nonVerifies: number;
  };
  /** Vrai seulement si le relevé n'est pas vide et que chaque original est intact. */
  tousIntacts: boolean;
};

/** L'empreinte des octets d'un contenu. */
export function empreinteDe(octets: Uint8Array): Empreinte {
  return {
    sha256: createHash("sha256").update(octets).digest("hex"),
    taille: octets.byteLength,
  };
}

/** La clé d'un original : son service et son identifiant dans ce service. */
const cleDe = (service: string, fichier: string) =>
  JSON.stringify([service, fichier]);

/** Le relevé des originaux, dans l'ordre reçu, sur les octets que leur connecteur a lus. */
export function releverOriginaux(
  documents: readonly OriginalLu[],
): OriginalReleve[] {
  return documents.map(({ nom, source }) => ({
    nom,
    service: source.service,
    fichier: source.fichier,
    empreinte: source.contenu.ok ? empreinteDe(source.contenu.octets) : null,
  }));
}

const TEXTE: Readonly<Record<"intact" | "modifie" | RaisonNonVerifie, string>> =
  {
    intact: "intact : relu, il a le même contenu qu'au relevé.",
    modifie: "modifié : relu, son contenu n'est plus celui du relevé.",
    "sans-empreinte":
      "non vérifié : il n'avait pas pu être lu au relevé, donc rien ne dit quel était son contenu.",
    "non-relu":
      "non vérifié : il n'a pas été relu, donc son contenu n'a pas pu être comparé.",
    illisible:
      "non vérifié : il n'a pas pu être relu, donc son contenu n'a pas pu être comparé.",
  };

/**
 * Revérifie chaque original du relevé sur les sources relues par leur connecteur. Une source relue
 * qui ne répond à aucun original du relevé est ignorée.
 */
export function verifierOriginaux(
  releve: readonly OriginalReleve[],
  relus: readonly SourceLue[],
): VerificationOriginaux {
  const relusParCle = new Map<string, SourceLue[]>();
  for (const source of relus) {
    const cle = cleDe(source.service, source.fichier);
    relusParCle.set(cle, [...(relusParCle.get(cle) ?? []), source]);
  }

  const originaux = releve.map((original): VerificationOriginal => {
    const nonVerifie = (raison: RaisonNonVerifie): VerificationOriginal => ({
      ...original,
      etat: "non-verifie",
      raison,
      texte: TEXTE[raison],
    });
    const { empreinte } = original;
    if (empreinte === null) return nonVerifie("sans-empreinte");
    const sources =
      relusParCle.get(cleDe(original.service, original.fichier)) ?? [];
    if (sources.length === 0) return nonVerifie("non-relu");
    const lues = sources.map((source) =>
      source.contenu.ok ? empreinteDe(source.contenu.octets) : null,
    );
    // Le SHA-256 tranche seul : la taille, relevée pour le bilan, en découle.
    const pareille = (lue: Empreinte | null) =>
      lue !== null && lue.sha256 === empreinte.sha256;
    // Une relecture lisible qui diffère suffit à dire l'original modifié, même si une autre est
    // illisible ; sinon, une relecture illisible laisse son état non prouvé.
    if (lues.some((lue) => lue !== null && !pareille(lue)))
      return { ...original, etat: "modifie", texte: TEXTE.modifie };
    if (!lues.every(pareille)) return nonVerifie("illisible");
    return { ...original, etat: "intact", texte: TEXTE.intact };
  });

  const compte = (etat: EtatOriginal) =>
    originaux.filter((o) => o.etat === etat).length;
  const intacts = compte("intact");
  return {
    originaux,
    recapitulatif: {
      total: originaux.length,
      intacts,
      modifies: compte("modifie"),
      nonVerifies: compte("non-verifie"),
    },
    tousIntacts: originaux.length > 0 && intacts === originaux.length,
  };
}

/**
 * Un nom tel qu'il s'écrit sur une ligne du bilan : sans saut de ligne ni caractère de contrôle. La
 * même règle que `nomAffiche` de `inventaire-lot.ts`, qui importe ce module.
 */
const nomAffiche = (nom: string) =>
  nom
    .normalize("NFC")
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .trim();

/** Le bilan en français : une ligne par original, puis les comptes. */
export function verificationOriginauxTexte(
  verification: VerificationOriginaux,
): string {
  const { total, intacts, modifies, nonVerifies } = verification.recapitulatif;
  const s = (n: number) => (n > 1 ? "s" : "");
  return [
    ...verification.originaux.map((o) => `- ${nomAffiche(o.nom)} : ${o.texte}`),
    "",
    `${total} ${total > 1 ? "originaux" : "original"} : ${intacts} intact${s(intacts)}, ${modifies} modifié${s(modifies)}, ${nonVerifies} non vérifié${s(nonVerifies)}.`,
  ].join("\n");
}
