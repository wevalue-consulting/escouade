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
 *  1. un doublon : les mêmes octets qu'un document déjà retenu pour le traitement. Un même contenu
 *     n'est jamais traité deux fois. Un exemplaire écarté pour une raison qui ne tient qu'à lui (les
 *     droits sur ce fichier, son nom absent de la table) ne retient pas le contenu : l'exemplaire
 *     suivant est examiné à son tour ;
 *  2. la porte des copies modifiées (`copie-modifiee.ts`) : les droits sur la source (#1381), un
 *     contenu illisible, un format dont la copie n'est pas prise en charge (seul le `.docx` l'est,
 *     #1077), la restriction de modification du document ;
 *  3. la mention déjà présente dans le texte lu, ou un texte lu en partie, où son absence ne se
 *     vérifie pas ;
 *  4. la table : un document qu'elle ne nomme pas (numéro manquant), ou qu'elle nomme avec deux
 *     numéros, ou dont le nom est porté par deux documents de contenus différents (numéro ambigu).
 *     Les noms sont comparés sous la même forme Unicode (NFC) et sans les espaces autour : un nom
 *     venu d'un Mac (NFD) retrouve sa ligne ;
 *  5. passé la table, le document est à traiter ; une image ou un objet dans un en-tête ou un pied
 *     de page lui ajoute un avertissement, sans l'écarter (plus bas, #1444).
 *
 * OÙ LA MENTION EST CHERCHÉE (#1434) : dans le texte rendu au modèle, et dans le texte de recherche
 * que le lecteur isolé rend, dans la même lecture des mêmes octets (`OfficeText.searchText`) : le
 * corps, tous les en-têtes et pieds de page, les commentaires et les notes, texte masqué compris,
 * sans marque de commentaire, de note ou de modification. Une mention ajoutée en plusieurs morceaux,
 * ou coupée par une marque, s'y lit d'un tenant. Il a deux vues : les modifications suivies
 * acceptées, et les mêmes refusées ; une mention trouvée dans l'une ou l'autre écarte le document,
 * du côté sûr (une mention qu'une révision retire compte comme présente). Un texte de recherche
 * absent, incomplet (trop long, une partie annoncée qui manque) ne prouve pas l'absence.
 *
 * UNE IMAGE EN EN-TÊTE OU EN PIED DE PAGE (#1444) : le texte d'une image ou d'un objet ne se lit pas
 * (pas de reconnaissance de caractères), et l'emblème d'un financeur y est souvent collé avec sa
 * mention. Un document qui en porte un dans un en-tête ou un pied de page, et dont la mention n'est
 * pas trouvée en texte, reste « à traiter » (arbitrage du 15/12 sur #1444 : beaucoup de documents
 * administratifs ont un logo en en-tête, et les écarter pourrait vider le lot), avec un
 * avertissement que le récapitulatif répète à part : la personne tranche à la relecture du
 * périmètre, avant toute copie. Une image dans le corps, un commentaire ou une note n'en donne pas.
 *
 * L'ÉTAT DES ORIGINAUX (#1520) : l'inventaire rend aussi le relevé de l'empreinte et de la taille de
 * chaque original (`originaux-lot.ts`). Il est pris, comme la porte des copies modifiées, sur la
 * copie des octets que le connecteur a gardée à la lecture (#1528), jamais sur `source.contenu`, que
 * l'appelant a pu réécrire en place ; une source qui ne vient pas de son connecteur y est « non
 * vérifiée ». Le repérage des doublons, lui, lit `source.contenu`. Un même fichier reçu deux fois y
 * compte un original. Revérifié plus tard sur les mêmes fichiers relus, le relevé dit si chaque
 * original est resté intact.
 *
 * Rien du contenu des documents ne passe dans les motifs : ils sont faits de codes, et le nom du
 * document, qui vient de la personne, s'écrit à côté. L'inventaire se recalcule à chaque passage, sur
 * des sources lues juste avant : il ne garde rien d'une fois sur l'autre.
 */
import { createHash } from "node:crypto";
import {
  type CopieModifieeCause,
  type SourceLue,
  type VerificationCopieModifiee,
  verifierAvantCopieModifiee,
} from "./copie-modifiee";
import {
  OFFICE_SEARCH_PARTS,
  type OfficeExtractor,
  type OfficeSearchPart,
} from "./office-text";
import { type OriginalReleve, releverOriginaux } from "./originaux-lot";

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

/**
 * Escouade (#1444) : les parties où une image peut porter la mention sans qu'elle se lise, et le lieu
 * que le bilan leur donne.
 */
const PARTIES_IMAGE = { header: "en-tete", footer: "pied-de-page" } as const;
export type LieuImage = (typeof PARTIES_IMAGE)[keyof typeof PARTIES_IMAGE];

export const MOTIFS_AVERTISSEMENT = ["image-en-tete-ou-pied"] as const;
export type MotifAvertissement = (typeof MOTIFS_AVERTISSEMENT)[number];

/** Ce qu'un document à traiter demande de vérifier avant de valider le périmètre (#1444). */
export type Avertissement = {
  motif: MotifAvertissement;
  /** Où sont les images ou objets : dans un en-tête, un pied de page, ou les deux. */
  lieux: LieuImage[];
  /** La phrase du bilan, en français. */
  texte: string;
};

export type DecisionInventaire =
  | {
      nom: string;
      fichier: string;
      statut: "a-traiter";
      numero: string;
      /** Présent seulement quand quelque chose est à vérifier avant de valider (#1444). */
      avertissement?: Avertissement;
    }
  | {
      nom: string;
      fichier: string;
      statut: "ecarte";
      motif: MotifEcart;
      /** La phrase du bilan, en français. */
      texte: string;
      /** Pour un écart venu de la porte des copies : sa cause exacte (`copie-modifiee.ts`). */
      cause?: CopieModifieeCause;
      /** Pour un doublon : le nom du document dont il répète le contenu. */
      doublonDe?: string;
      /** Pour une mention déjà présente : où elle a été trouvée (#1434). */
      lieu?: LieuMention;
      /**
       * Pour une mention déjà présente : `true` quand elle n'y est plus que dans une modification
       * suivie qui la retire, pas encore acceptée. Le document est écarté, du côté sûr.
       */
      retiree?: true;
    };

/**
 * Où une mention déjà présente a été trouvée (#1434) : la première partie, dans l'ordre du corps,
 * des en-têtes, des pieds de page, des commentaires et des notes.
 */
export const LIEUX_MENTION = [
  "corps",
  "en-tete",
  "pied-de-page",
  "commentaire",
  "note",
] as const;
export type LieuMention = (typeof LIEUX_MENTION)[number];

const LIEU_DE_PARTIE: Readonly<Record<OfficeSearchPart, LieuMention>> = {
  body: "corps",
  header: "en-tete",
  footer: "pied-de-page",
  comments: "commentaire",
  notes: "note",
};

const DANS: Readonly<Record<LieuMention, string>> = {
  corps: "dans son texte",
  "en-tete": "dans un en-tête",
  "pied-de-page": "dans un pied de page",
  commentaire: "dans un commentaire",
  note: "dans une note",
};

export type Inventaire = {
  /** Une décision par document reçu, dans l'ordre reçu. */
  decisions: DecisionInventaire[];
  recapitulatif: {
    total: number;
    aTraiter: number;
    ecartes: number;
    /** Parmi les documents à traiter, ceux qui portent un avertissement (#1444). */
    aVerifier: number;
    parMotif: Record<MotifEcart, number>;
  };
  /**
   * L'empreinte et la taille de chaque original, dans l'ordre reçu, un même fichier une fois, prises
   * sur les octets que son connecteur a gardés à la lecture (#1520, #1528) : à revérifier par
   * `verifierOriginaux` sur les fichiers relus.
   */
  originaux: OriginalReleve[];
};

/**
 * Un texte comparable : formes Unicode composées, espaces (insécables comprises) réduites à une
 * seule, et les signes que Word remplace de lui-même en écrivant ramenés à ceux qu'on tape :
 * apostrophes typographiques, guillemets (« » avec leurs espaces intérieures, ou “ ”), tirets
 * demi-cadratin et cadratin, points de suspension.
 */
export function texteComparable(texte: string): string {
  return texte
    .normalize("NFC")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/«\s*|\s*»|[“”„]/gu, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Un nom tel qu'il s'écrit sur une ligne du bilan : sans saut de ligne ni caractère de contrôle. */
export function nomAffiche(nom: string): string {
  return nom
    .normalize("NFC")
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .trim();
}

/** La clé d'un nom, pour la table : même forme Unicode, sans les espaces autour. */
const cleDeNom = (nom: string) => nom.normalize("NFC").trim();

/** La phrase d'un écart qui ne vient pas de la porte des copies, ni d'un doublon, ni de la mention. */
function texteEcart(
  motif: Exclude<
    MotifEcart,
    | "copie-suspendue"
    | "format-non-pris-en-charge"
    | "doublon"
    | "mention-deja-presente"
  >,
): string {
  switch (motif) {
    case "mention-non-verifiable":
      return "Écarté : le texte de ce document n'a été lu qu'en partie (il est trop long, ou une de ses parties, en-tête, pied de page ou notes, manque ou ne se lit pas), donc l'absence de la mention n'a pas pu être vérifiée.";
    case "numero-manquant":
      return "Écarté : la table ne donne pas de numéro de dossier pour ce document. Aucune référence n'est inventée.";
    case "numero-ambigu":
      return "Écarté : la table ne permet pas de savoir quel numéro de dossier va à ce document (deux numéros pour ce nom, ou deux documents de ce nom).";
  }
}

/** L'avertissement d'une image ou d'un objet dans un en-tête ou un pied de page (#1444). */
function avertissementImage(lieux: LieuImage[]): Avertissement {
  const ou =
    lieux.length > 1
      ? "dans un en-tête et dans un pied de page"
      : lieux[0] === "en-tete"
        ? "dans un en-tête"
        : "dans un pied de page";
  return {
    motif: "image-en-tete-ou-pied",
    lieux,
    texte: `Une image ou un objet, ${ou} de ce document, peut porter la mention, et son texte n'est pas lu.`,
  };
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
    const nom = cleDeNom(ligne.document);
    const numero = ligne.numero.normalize("NFC").trim();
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
  // L'empreinte de chaque document lisible ; un contenu illisible n'en a pas.
  const empreintesLues = demande.documents.map(({ source }) =>
    source.contenu.ok
      ? createHash("sha256").update(source.contenu.octets).digest("hex")
      : null,
  );
  // Pour chaque nom, les contenus différents qui le portent : le même document reçu deux fois n'en
  // compte qu'un, et reste traité une fois ; deux contenus sous un même nom rendent la table ambiguë.
  const contenusParNom = new Map<string, Set<string>>();
  demande.documents.forEach(({ nom }, i) => {
    const cle = cleDeNom(nom);
    const contenus = contenusParNom.get(cle) ?? new Set<string>();
    contenus.add(empreintesLues[i] ?? `illisible-${i}`);
    contenusParNom.set(cle, contenus);
  });
  // Les contenus déjà retenus pour le traitement, et le nom du document qui les porte.
  const retenus = new Map<string, string>();
  const decisions: DecisionInventaire[] = [];

  for (const [i, { nom, source }] of demande.documents.entries()) {
    const fichier = source.fichier;
    const ecarte = (
      motif: MotifEcart,
      texte: string,
      precision: {
        cause?: CopieModifieeCause;
        doublonDe?: string;
        lieu?: LieuMention;
        retiree?: true;
      } = {},
    ): DecisionInventaire => ({
      nom,
      fichier,
      statut: "ecarte",
      motif,
      texte,
      ...precision,
    });

    // 1. Un doublon : les mêmes octets qu'un document déjà retenu. Un contenu illisible n'a pas
    // d'empreinte ; la porte des copies l'écarte ensuite.
    const empreinte = empreintesLues[i] ?? null;
    const retenu = empreinte === null ? undefined : retenus.get(empreinte);
    if (retenu !== undefined) {
      decisions.push(
        ecarte(
          "doublon",
          `Écarté : ce document a le même contenu que « ${nomAffiche(retenu)} », déjà retenu pour le traitement. Il n'est traité qu'une fois.`,
          { doublonDe: retenu },
        ),
      );
      continue;
    }

    // 2. La porte des copies modifiées : droits, lecture, format, restriction.
    const verification: VerificationCopieModifiee =
      await verifierAvantCopieModifiee(source, {
        ...options,
        texteDeRecherche: true,
      });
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
      const cause = { cause: decision.cause };
      if (pasUnDocx !== null)
        decisions.push(
          ecarte(
            "format-non-pris-en-charge",
            FORMAT_NON_PRIS[pasUnDocx],
            cause,
          ),
        );
      else if (decision.cause === "format-non-verifie")
        decisions.push(
          ecarte(
            "format-non-pris-en-charge",
            `Écarté. ${decision.motif}`,
            cause,
          ),
        );
      else
        decisions.push(
          ecarte("copie-suspendue", `Écarté. ${decision.motif}`, cause),
        );
      continue;
    }
    // Une copie permise vient toujours d'une lecture réussie d'un document Word.
    if (!lecture.ok) {
      decisions.push(
        ecarte("copie-suspendue", `Écarté. ${decision.motif}`, {
          cause: decision.cause,
        }),
      );
      continue;
    }

    // 3. La mention, d'abord dans la vue acceptée de chaque partie du texte de recherche, puis dans
    // sa vue d'origine (une mention qu'une modification suivie retire compte encore), puis dans le
    // texte lu. Un texte lu en partie, ou un texte de recherche absent ou incomplet, ne prouve pas
    // son absence.
    const recherche = lecture.value.searchText;
    const contient = (texte: string) =>
      texteComparable(texte).includes(mention);
    const dansLaVue = (vue: "accepted" | "original") =>
      recherche === undefined
        ? undefined
        : OFFICE_SEARCH_PARTS.find((p) => contient(recherche.parts[p][vue]));
    const acceptee = dansLaVue("accepted");
    const retiree = acceptee === undefined ? dansLaVue("original") : undefined;
    const partie = acceptee ?? retiree;
    // Trouvée dans le texte lu seulement (un texte de recherche absent ou coupé) : dans son texte.
    const lieu: LieuMention | null =
      partie !== undefined
        ? LIEU_DE_PARTIE[partie]
        : contient(lecture.value.text)
          ? "corps"
          : null;
    if (lieu !== null) {
      const ou =
        retiree === undefined
          ? DANS[lieu]
          : `${DANS[lieu]}, mais dans une modification suivie qui la retire, pas encore acceptée`;
      decisions.push(
        ecarte(
          "mention-deja-presente",
          `Écarté : la mention figure déjà dans ce document (${ou}). Rien n'y est ajouté.`,
          retiree === undefined ? { lieu } : { lieu, retiree: true },
        ),
      );
      continue;
    }
    if (
      lecture.value.truncated ||
      recherche === undefined ||
      !recherche.complete
    ) {
      decisions.push(
        ecarte("mention-non-verifiable", texteEcart("mention-non-verifiable")),
      );
      continue;
    }

    // 4. La table.
    const cle = cleDeNom(nom);
    const numero = numeros.get(cle);
    if (numero === undefined) {
      decisions.push(ecarte("numero-manquant", texteEcart("numero-manquant")));
      continue;
    }
    if (numero === null || (contenusParNom.get(cle)?.size ?? 0) > 1) {
      decisions.push(ecarte("numero-ambigu", texteEcart("numero-ambigu")));
      continue;
    }
    // Le contenu est retenu : un autre exemplaire, plus loin, sera un doublon.
    if (empreinte !== null) retenus.set(empreinte, nom);

    // 5. Une image ou un objet dans un en-tête ou un pied de page peut porter la mention sans qu'elle
    // se lise (#1444) : le document reste à traiter, avec un avertissement.
    const lieux = (Object.keys(PARTIES_IMAGE) as (keyof typeof PARTIES_IMAGE)[])
      .filter((partie) => recherche.images[partie])
      .map((partie) => PARTIES_IMAGE[partie]);
    decisions.push(
      lieux.length > 0
        ? {
            nom,
            fichier,
            statut: "a-traiter",
            numero,
            avertissement: avertissementImage(lieux),
          }
        : { nom, fichier, statut: "a-traiter", numero },
    );
  }

  const parMotif = Object.fromEntries(
    MOTIFS_ECART.map((motif) => [motif, 0]),
  ) as Record<MotifEcart, number>;
  for (const decision of decisions)
    if (decision.statut === "ecarte") parMotif[decision.motif] += 1;
  const aTraiter = decisions.filter((d) => d.statut === "a-traiter").length;
  const aVerifier = decisions.filter(
    (d) => d.statut === "a-traiter" && d.avertissement !== undefined,
  ).length;
  return {
    decisions,
    recapitulatif: {
      total: decisions.length,
      aTraiter,
      ecartes: decisions.length - aTraiter,
      aVerifier,
      parMotif,
    },
    originaux: releverOriginaux(demande.documents),
  };
}

/**
 * Le récapitulatif en français : une ligne par document, puis, à part, ce qui est à vérifier avant de
 * valider (#1444), puis les comptes.
 */
export function recapitulatifTexte(inventaire: Inventaire): string {
  const lignes = inventaire.decisions.map((decision) =>
    decision.statut === "a-traiter"
      ? `- ${nomAffiche(decision.nom)} : à traiter, dossier ${nomAffiche(decision.numero)}${decision.avertissement === undefined ? "" : ", à vérifier (voir plus bas)"}.`
      : `- ${nomAffiche(decision.nom)} : ${decision.texte}`,
  );
  const aVerifier = inventaire.decisions.flatMap((decision) =>
    decision.statut === "a-traiter" && decision.avertissement !== undefined
      ? [`- ${nomAffiche(decision.nom)} : ${decision.avertissement.texte}`]
      : [],
  );
  const { total, aTraiter, ecartes } = inventaire.recapitulatif;
  const dont =
    aVerifier.length > 0 ? ` (dont ${aVerifier.length} à vérifier)` : "";
  return [
    ...lignes,
    ...(aVerifier.length > 0
      ? ["", "À vérifier avant de valider :", ...aVerifier]
      : []),
    "",
    `${total} document${total > 1 ? "s" : ""} : ${aTraiter} à traiter${dont}, ${ecartes} écarté${ecartes > 1 ? "s" : ""}. Aucun document n'a été modifié.`,
  ].join("\n");
}
