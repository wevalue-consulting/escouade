// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1401) : l'inventaire avant traitement d'un lot de documents (#1059). Avant toute copie,
 * il dit, document par document, ce que le lot fera et pourquoi : « à traiter », avec son numéro de
 * dossier, ou « écarté », avec un motif en français. Il n'écrit rien, ne prépare aucune copie et ne
 * modifie aucun original : c'est la liste que la personne relit avant de valider le périmètre.
 *
 * CE QUE LE LOT REÇOIT : les documents, chacun lu par le connecteur de son service (`SourceLue`, les
 * droits et le contenu du même fichier, #1400) ; la table qui associe chaque document, par son nom,
 * à son numéro de dossier ; le libellé exact de la mention à ajouter.
 *
 * L'ORDRE DES VÉRIFICATIONS, quand un document en cumule plusieurs, est celui de la sûreté : le
 * premier motif rencontré est celui qui est dit.
 *  1. un doublon (les mêmes octets qu'un document déjà inventorié) : le premier seul compte, et le
 *     même document n'est jamais traité deux fois ;
 *  2. la porte des copies modifiées (`copie-modifiee.ts`) : les droits sur la source (#1381), un
 *     contenu illisible, un format dont la copie n'est pas prise en charge (seul le `.docx` l'est,
 *     #1077), la restriction de modification du document ;
 *  3. la mention déjà présente dans le texte lu, ou un texte lu en partie, où son absence ne se
 *     vérifie pas ;
 *  4. la table : un document qu'elle ne nomme pas (numéro manquant), ou qu'elle nomme avec deux
 *     numéros, ou dont le nom est porté par deux documents différents (numéro ambigu).
 *
 * Rien du contenu des documents ne passe dans les motifs : ils sont faits de codes, et le nom du
 * document, qui vient de la personne, s'écrit à côté. L'inventaire se recalcule à chaque passage, sur
 * des sources lues juste avant : il ne garde rien d'une fois sur l'autre.
 */
import { createHash } from "node:crypto";
import {
  type SourceLue,
  type VerificationCopieModifiee,
  verifierAvantCopieModifiee,
} from "./copie-modifiee";
import type { OfficeExtractor } from "./office-text";

/** Un document du lot : le nom que la table et le bilan lui donnent, et sa source lue. */
export type DocumentDuLot = { nom: string; source: SourceLue };

/** Une ligne de la table : le nom d'un document et son numéro de dossier. */
export type LigneDeTable = { document: string; numero: string };

export type DemandeDeLot = {
  documents: readonly DocumentDuLot[];
  table: readonly LigneDeTable[];
  /** Le libellé exact de la mention, tel que le service le fournit. */
  mention: string;
};

export const MOTIFS_ECART = [
  "doublon",
  "format-non-pris-en-charge",
  "copie-suspendue",
  "mention-deja-presente",
  "mention-non-verifiable",
  "numero-manquant",
  "numero-ambigu",
] as const;
export type MotifEcart = (typeof MOTIFS_ECART)[number];

export type DecisionInventaire =
  | { nom: string; fichier: string; statut: "a-traiter"; numero: string }
  | {
      nom: string;
      fichier: string;
      statut: "ecarte";
      motif: MotifEcart;
      /** La phrase du bilan, en français. */
      texte: string;
    };

export type Inventaire = {
  /** Une décision par document reçu, dans l'ordre reçu. */
  decisions: DecisionInventaire[];
  recapitulatif: {
    total: number;
    aTraiter: number;
    ecartes: number;
    parMotif: Record<MotifEcart, number>;
  };
};

/**
 * Un texte comparable : formes Unicode composées, espaces (insécables comprises) réduites à une
 * seule, apostrophes typographiques ramenées à l'apostrophe droite, que Word remplace en écrivant.
 */
export function texteComparable(texte: string): string {
  return texte
    .normalize("NFC")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

/** La phrase d'un écart qui ne vient pas de la porte des copies. */
function texteEcart(
  motif: Exclude<MotifEcart, "copie-suspendue" | "format-non-pris-en-charge">,
): string {
  switch (motif) {
    case "doublon":
      return "Écarté : ce document a le même contenu qu'un document déjà inventorié. Il n'est traité qu'une fois.";
    case "mention-deja-presente":
      return "Écarté : la mention figure déjà dans ce document. Rien n'y est ajouté.";
    case "mention-non-verifiable":
      return "Écarté : le texte de ce document n'a été lu qu'en partie, donc l'absence de la mention n'a pas pu être vérifiée.";
    case "numero-manquant":
      return "Écarté : la table ne donne pas de numéro de dossier pour ce document. Aucune référence n'est inventée.";
    case "numero-ambigu":
      return "Écarté : la table ne permet pas de savoir quel numéro de dossier va à ce document (deux numéros pour ce nom, ou deux documents de ce nom).";
  }
}

/** Un fichier qui n'est pas un document Word lisible : la copie modifiée n'est pas prise en charge. */
const FORMAT_NON_PRIS: Readonly<Record<"not-office" | "legacy", string>> = {
  "not-office":
    "Écarté : la copie modifiée n'est prise en charge que pour un document Word (.docx), et ce fichier n'en est pas un. Il n'est pas modifié.",
  legacy:
    "Écarté : la copie modifiée n'est prise en charge que pour un document Word (.docx), et ce fichier est dans un ancien format de Word ou d'Excel, ou protégé par un mot de passe. Il n'est pas modifié.",
};

/** Le numéro de chaque nom de document, ou `null` quand la table est ambiguë pour lui. */
function numerosParNom(
  table: readonly LigneDeTable[],
): Map<string, string | null> {
  const numeros = new Map<string, string | null>();
  for (const ligne of table) {
    const nom = ligne.document.trim();
    const numero = ligne.numero.trim();
    if (nom === "" || numero === "") continue;
    const deja = numeros.get(nom);
    numeros.set(nom, deja === undefined || deja === numero ? numero : null);
  }
  return numeros;
}

/**
 * L'inventaire du lot. Chaque document passe par la porte des copies modifiées
 * (`verifierAvantCopieModifiee`, une lecture isolée par document), dans l'ordre reçu. `extract` et
 * `reader` vont à cette porte : le lecteur du serveur, dans la voie de la personne.
 */
export async function inventaireAvantTraitement(
  demande: DemandeDeLot,
  options: { extract?: OfficeExtractor; reader?: string } = {},
): Promise<Inventaire> {
  const mention = texteComparable(demande.mention);
  // Une mention vide se trouverait dans tout document : la demande est incomplète.
  if (mention === "")
    throw new RangeError("Le libellé de la mention est vide.");
  const numeros = numerosParNom(demande.table);
  const nomsPortes = new Map<string, number>();
  for (const { nom } of demande.documents)
    nomsPortes.set(nom.trim(), (nomsPortes.get(nom.trim()) ?? 0) + 1);
  const empreintes = new Set<string>();
  const decisions: DecisionInventaire[] = [];

  for (const { nom, source } of demande.documents) {
    const fichier = source.fichier;
    const ecarte = (motif: MotifEcart, texte: string): DecisionInventaire => ({
      nom,
      fichier,
      statut: "ecarte",
      motif,
      texte,
    });

    // 1. Un doublon : les mêmes octets qu'un document déjà vu. Un contenu illisible n'a pas
    // d'empreinte ; la porte des copies l'écarte ensuite.
    if (source.contenu.ok) {
      const empreinte = createHash("sha256")
        .update(source.contenu.octets)
        .digest("hex");
      if (empreintes.has(empreinte)) {
        decisions.push(ecarte("doublon", texteEcart("doublon")));
        continue;
      }
      empreintes.add(empreinte);
    }

    // 2. La porte des copies modifiées : droits, lecture, format, restriction.
    const verification: VerificationCopieModifiee =
      await verifierAvantCopieModifiee(source, options);
    const { decision, lecture } = verification;
    if (decision.copie === "suspendue") {
      // Un fichier que le lecteur ne reconnaît pas, ou d'un ancien format : sa copie n'est pas
      // prise en charge, et le bilan le dit sans parler d'une protection qu'il n'a pas.
      const pasUnDocx =
        decision.cause === "lecture-impossible" &&
        !lecture.ok &&
        (lecture.reason === "not-office" || lecture.reason === "legacy")
          ? lecture.reason
          : null;
      if (pasUnDocx !== null)
        decisions.push(
          ecarte("format-non-pris-en-charge", FORMAT_NON_PRIS[pasUnDocx]),
        );
      else if (decision.cause === "format-non-verifie")
        decisions.push(
          ecarte("format-non-pris-en-charge", `Écarté. ${decision.motif}`),
        );
      else
        decisions.push(ecarte("copie-suspendue", `Écarté. ${decision.motif}`));
      continue;
    }
    // Une copie permise vient toujours d'une lecture réussie d'un document Word.
    if (!lecture.ok) {
      decisions.push(ecarte("copie-suspendue", `Écarté. ${decision.motif}`));
      continue;
    }

    // 3. La mention, dans le texte lu. Un texte lu en partie ne prouve pas son absence.
    if (texteComparable(lecture.value.text).includes(mention)) {
      decisions.push(
        ecarte("mention-deja-presente", texteEcart("mention-deja-presente")),
      );
      continue;
    }
    if (lecture.value.truncated) {
      decisions.push(
        ecarte("mention-non-verifiable", texteEcart("mention-non-verifiable")),
      );
      continue;
    }

    // 4. La table.
    const cle = nom.trim();
    const numero = numeros.get(cle);
    if (numero === undefined) {
      decisions.push(ecarte("numero-manquant", texteEcart("numero-manquant")));
      continue;
    }
    if (numero === null || (nomsPortes.get(cle) ?? 0) > 1) {
      decisions.push(ecarte("numero-ambigu", texteEcart("numero-ambigu")));
      continue;
    }
    decisions.push({ nom, fichier, statut: "a-traiter", numero });
  }

  const parMotif = Object.fromEntries(
    MOTIFS_ECART.map((motif) => [motif, 0]),
  ) as Record<MotifEcart, number>;
  for (const decision of decisions)
    if (decision.statut === "ecarte") parMotif[decision.motif] += 1;
  const aTraiter = decisions.filter((d) => d.statut === "a-traiter").length;
  return {
    decisions,
    recapitulatif: {
      total: decisions.length,
      aTraiter,
      ecartes: decisions.length - aTraiter,
      parMotif,
    },
  };
}

/** Le récapitulatif en français, une ligne par document, puis les comptes. */
export function recapitulatifTexte(inventaire: Inventaire): string {
  const lignes = inventaire.decisions.map((decision) =>
    decision.statut === "a-traiter"
      ? `- ${decision.nom} : à traiter, dossier ${decision.numero}.`
      : `- ${decision.nom} : ${decision.texte}`,
  );
  const { total, aTraiter, ecartes } = inventaire.recapitulatif;
  return [
    ...lignes,
    "",
    `${total} document${total > 1 ? "s" : ""} : ${aTraiter} à traiter, ${ecartes} écarté${ecartes > 1 ? "s" : ""}. Aucun document n'a été modifié.`,
  ].join("\n");
}
