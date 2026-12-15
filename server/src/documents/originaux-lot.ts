// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1520) : l'état des originaux d'un lot de documents (#1059). La preuve du besoin demande
 * des « originaux intacts » ; ce module permet au produit de le dire, en lecture seule.
 *
 *  - {@link releverOriginaux} prend l'empreinte (SHA-256) et la taille de chaque original, sur les
 *    octets que son connecteur a lus et gardés (`contenuGarde`, #1528) : la copie que lit la porte
 *    des copies modifiées, jamais `source.contenu`, que l'appelant a pu réécrire en place.
 *    L'inventaire avant traitement (`inventaire-lot.ts`) rend ce relevé : c'est l'état des originaux
 *    au moment où la personne relit le périmètre. Un même fichier reçu deux fois dans le lot y est un
 *    seul original, comme à l'inventaire.
 *  - {@link verifierOriginaux} compare ce relevé aux mêmes fichiers relus plus tard, par leur
 *    connecteur : chaque original est **intact**, **modifié** ou **non vérifié**.
 *
 * DU CÔTÉ SÛR : seul un original relu, lisible, aux mêmes empreinte et taille que celles du relevé,
 * est intact. Un original absent de la relecture, illisible à la relecture (refus du service, droits
 * retirés, fichier trop gros…), ou qui n'avait pas d'empreinte au relevé (illisible dès l'inventaire,
 * ou reçu deux fois avec deux contenus) est « non vérifié » : son état n'est pas prouvé, et il ne
 * compte jamais comme intact. Un même fichier relu deux fois doit l'être deux fois à l'identique.
 * Une source qui n'a pas été fabriquée par son connecteur (`sourceLue`), au relevé ou à la relecture,
 * ne prouve rien de ce qui a été lu : l'original est « non vérifié », comme la porte des copies
 * modifiées suspend la copie d'une telle source.
 *
 * Un original se retrouve par son service et son identifiant dans ce service (`SourceLue.fichier`),
 * jamais par son nom : deux documents de même nom restent deux originaux, et un original renommé
 * entre-temps reste le même. Le module n'écrit rien, ne garde rien d'une fois sur l'autre et ne lit
 * rien lui-même : les sources et les relectures viennent de l'appelant, par le connecteur du service. Rien du contenu
 * des documents ne passe dans les phrases : le nom, qui vient de la personne, s'écrit à côté.
 */
import { createHash } from "node:crypto";
import { contenuGarde, type SourceLue } from "./copie-modifiee";

/** Un original du lot : le nom que lui donnent la table et le bilan, et sa source lue. */
export type OriginalLu = { nom: string; source: SourceLue };

/** L'empreinte d'un contenu : SHA-256 en hexadécimal minuscule, et taille en octets. */
export type Empreinte = { sha256: string; taille: number };

/**
 * Un original au relevé. `empreinte` est `null` quand son contenu n'a pas pu être relevé (illisible,
 * reçu deux fois avec deux contenus, ou lu hors de son connecteur). `sourceLiee` est faux quand une
 * de ses sources n'a pas été fabriquée par son connecteur.
 */
export type OriginalReleve = {
  nom: string;
  service: SourceLue["service"];
  fichier: string;
  empreinte: Empreinte | null;
  sourceLiee: boolean;
};

export const ETATS_ORIGINAL = ["intact", "modifie", "non-verifie"] as const;
export type EtatOriginal = (typeof ETATS_ORIGINAL)[number];

export const RAISONS_NON_VERIFIE = [
  "source-non-liee",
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

/** Ce qu'une source a gardé à sa lecture : une empreinte, `null` si illisible, ou non liée. */
type Lue = Empreinte | null | "non-liee";

const lueDe = (source: SourceLue): Lue => {
  const contenu = contenuGarde(source);
  if (contenu === null) return "non-liee";
  return contenu.ok ? empreinteDe(contenu.octets) : null;
};

const lisible = (lue: Lue): lue is Empreinte =>
  lue !== null && lue !== "non-liee";

/**
 * Le relevé des originaux, dans l'ordre reçu, sur les octets que leur connecteur a lus et gardés. Un
 * même fichier (même service, même identifiant) reçu plusieurs fois est un seul original, à la place
 * du premier exemplaire, sous son nom ; il n'a d'empreinte que si chaque exemplaire a été lu par son
 * connecteur, lisible, avec le même contenu.
 */
export function releverOriginaux(
  documents: readonly OriginalLu[],
): OriginalReleve[] {
  const parCle = new Map<
    string,
    { nom: string; service: SourceLue["service"]; fichier: string; lues: Lue[] }
  >();
  for (const { nom, source } of documents) {
    const cle = cleDe(source.service, source.fichier);
    const deja = parCle.get(cle);
    if (deja !== undefined) deja.lues.push(lueDe(source));
    else
      parCle.set(cle, {
        nom,
        service: source.service,
        fichier: source.fichier,
        lues: [lueDe(source)],
      });
  }
  return [...parCle.values()].map(({ nom, service, fichier, lues }) => {
    const [premiere] = lues;
    const empreinte =
      premiere !== undefined &&
      lisible(premiere) &&
      lues.every((lue) => lisible(lue) && lue.sha256 === premiere.sha256)
        ? premiere
        : null;
    return {
      nom,
      service,
      fichier,
      empreinte,
      sourceLiee: lues.every((lue) => lue !== "non-liee"),
    };
  });
}

const TEXTE: Readonly<Record<"intact" | "modifie" | RaisonNonVerifie, string>> =
  {
    intact: "intact : relu, il a le même contenu qu'au relevé.",
    modifie: "modifié : relu, son contenu n'est plus celui du relevé.",
    "source-non-liee":
      "non vérifié : il n'a pas été lu par le connecteur de son service, donc rien ne prouve son contenu.",
    "sans-empreinte":
      "non vérifié : son contenu n'avait pas pu être relevé, donc rien ne dit quel il était.",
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
    if (!original.sourceLiee) return nonVerifie("source-non-liee");
    if (empreinte === null) return nonVerifie("sans-empreinte");
    const sources =
      relusParCle.get(cleDe(original.service, original.fichier)) ?? [];
    if (sources.length === 0) return nonVerifie("non-relu");
    // Les octets gardés par le connecteur à la relecture, jamais `source.contenu`.
    const lues = sources.map(lueDe);
    // Le SHA-256 tranche seul : la taille, relevée pour le bilan, en découle.
    const pareille = (lue: Lue) =>
      lisible(lue) && lue.sha256 === empreinte.sha256;
    // Une relecture lisible qui diffère suffit à dire l'original modifié, même si une autre est
    // illisible ; sinon, une relecture illisible ou hors connecteur laisse son état non prouvé.
    if (lues.some((lue) => lisible(lue) && !pareille(lue)))
      return { ...original, etat: "modifie", texte: TEXTE.modifie };
    if (lues.includes("non-liee")) return nonVerifie("source-non-liee");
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
