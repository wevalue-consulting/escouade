// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1077) : avant de préparer une copie modifiée d'un document, décider si elle peut l'être,
 * d'après la restriction de modification que porte le fichier, et dire pourquoi dans le bilan.
 *
 * C'EST LA PORTE DU TRAITEMENT PAR LOT, AVANT QU'IL EXISTE. Aucun code de `main` n'écrit encore de
 * copie modifiée d'un document (le traitement par lot est le besoin #1059, sa reprise la spec 20).
 * Celui qui le fera passe ici chaque fichier avant d'en préparer la copie, et ne prépare rien
 * quand la décision est « suspendue ». La décision ne garde aucun état : elle relit le fichier à
 * chaque passage, si bien qu'une reprise après une interruption redécide sur les mêmes octets, et
 * qu'une vérification interrompue suspend au lieu de permettre.
 *
 * TROIS CAS, COMME LE DEMANDE L'ISSUE :
 *  - une restriction active (lecture seule, commentaires seuls, modifications suivies, formulaires,
 *    mise en forme limitée, mot de passe pour modifier, lecture seule recommandée) : suspendue ;
 *  - une option explicitement inactive, ou aucune protection déclarée : permise ;
 *  - une situation indéterminée : suspendue. En font partie un doute sur les paramètres du document,
 *    tout refus de lecture (délai, mémoire, file pleine, fichier abîmé, chiffré, trop gros…) et tout
 *    autre format que le `.docx` : la restriction d'un OpenDocument ou d'un classeur n'est pas
 *    vérifiée, et une vérification qui n'a pas eu lieu ne vaut pas absence de restriction.
 * Aucune protection n'est retirée : la lecture ne fait que la constater. La lecture du texte, elle,
 * reste permise dans tous les cas où le lecteur l'a rendue.
 *
 * LES DROITS SUR LA SOURCE (#1381) se vérifient d'abord : une copie modifiée n'est permise que si le
 * service où le fichier est rangé dit que la personne peut le modifier (`droits-source.ts`). Une
 * consultation seule, ou des droits qu'il ne dit pas, la suspendent, quel que soit le fichier.
 *
 * LES DROITS ET LES OCTETS VIENNENT DU MÊME FICHIER (#1400). La décision ne reçoit ni des droits ni
 * des octets à part : elle reçoit une {@link SourceLue}, que seul le connecteur du service fabrique,
 * en lisant les deux par le même identifiant (`lireSourceFichiers`, `lireSourceGoogleDrive`, ou
 * {@link sourceMicrosoft365}, qui ne lit rien). Une source qui ne vient pas de là (un objet recopié,
 * forcé par un `as`) suspend la copie : on ne peut pas présenter les droits d'un fichier avec le
 * contenu d'un autre. `droits-source.test.ts` vérifie qu'aucun autre module du serveur ne fabrique
 * de source.
 *
 * LE MOTIF est une phrase en français, faite de codes revérifiés (`restriction-modification.ts`) :
 * rien du fichier n'y passe, pas même son nom, que le bilan écrit à côté.
 */
import {
  DROITS_MICROSOFT_365,
  type DroitsSource,
  droitsSourceTexte,
  type ServiceSource,
} from "./droits-source";
import {
  extractOfficeText,
  isPresentation,
  isSpreadsheet,
  OFFICE_FORMAT_FEMININE,
  OFFICE_FORMAT_LABEL,
  OFFICE_LIMITS,
  type OfficeExtraction,
  type OfficeExtractor,
  type OfficeRefusal,
} from "./office-text";
import {
  RESTRICTION_DOUBT_TEXT,
  restrictionKindsText,
  type WordEditRestriction,
} from "./restriction-modification";

/** Pourquoi une copie modifiée est permise ou suspendue. */
export type CopieModifieeCause =
  /** Aucune protection déclarée. */
  | "aucune-restriction"
  /** Une protection déclarée, explicitement inactive. */
  | "restriction-inactive"
  /** Une restriction active. */
  | "restriction-active"
  /** La restriction n'a pas pu être tranchée dans un document Word lu. */
  | "restriction-indeterminee"
  /** Le fichier n'est pas un document Word : sa restriction n'est pas vérifiée. */
  | "format-non-verifie"
  /** Le fichier n'a pas pu être lu : sa restriction n'a pas pu être vérifiée. */
  | "lecture-impossible"
  /** #1381 : le service ne permet à la personne que de consulter le fichier source. */
  | "source-en-consultation"
  /** #1381 : le service n'a pas dit si la personne peut modifier le fichier source. */
  | "droits-source-indetermines";

export type DecisionCopieModifiee =
  | {
      copie: "permise";
      cause: "aucune-restriction" | "restriction-inactive";
      motif: string;
    }
  | {
      copie: "suspendue";
      cause: Exclude<
        CopieModifieeCause,
        "aucune-restriction" | "restriction-inactive"
      >;
      motif: string;
    };

const SUSPENDUE = "Copie modifiée suspendue";
const ORIGINAL =
  "Le document n'est pas modifié, et sa protection n'est pas retirée.";

/** Ce qui a empêché la lecture, dit au bilan. */
const LECTURE_IMPOSSIBLE: Readonly<Record<OfficeRefusal, string>> = {
  "too-large": `il dépasse la limite de ${Math.round(OFFICE_LIMITS.maxBytes / (1024 * 1024))} Mo d'un document`,
  "not-office":
    "ce n'est pas un document Word (.docx), ni un document, un classeur ou une présentation lisible",
  legacy:
    "il est dans un ancien format de Word ou d'Excel (.doc, .xls) ou de PowerPoint (.ppt), ou protégé par un mot de passe",
  encrypted: "il est protégé par un mot de passe",
  "unzipped-too-large": "une fois décompressé, il est trop volumineux",
  malformed: "il est endommagé ou mal formé",
  scanned:
    "il ne contient que des images, sans texte, et le texte d'une image n'est pas lu",
  empty: "il est vide",
  timeout: `sa lecture a été interrompue au bout de ${Math.round(OFFICE_LIMITS.timeoutMs / 1000)} secondes`,
  memory: "sa lecture a été interrompue : elle demandait trop de mémoire",
  busy: "trop de documents étaient en cours de lecture ; un nouvel essai peut aboutir",
  failed: "sa lecture a été interrompue ou a échoué",
  unconfined:
    "ce déploiement ne peut lire aucun document pour l'instant, faute d'isoler la lecture",
};

/** Le contenu du fichier source, ou ce qui a empêché de le lire. */
export type ContenuSource =
  | { ok: true; octets: Uint8Array }
  | { ok: false; refus: OfficeRefusal };

declare const LUE_PAR_SON_CONNECTEUR: unique symbol;

/**
 * Un fichier source lu pour une copie modifiée (#1400) : les droits de la personne et le contenu,
 * lus par le connecteur de son service sur le même fichier. `fichier` est l'identifiant de ce qui a
 * été lu : pour un raccourci de Google Drive, sa cible.
 */
export type SourceLue = {
  readonly service: ServiceSource;
  readonly fichier: string;
  readonly droits: DroitsSource;
  readonly contenu: ContenuSource;
  readonly [LUE_PAR_SON_CONNECTEUR]: true;
};

/**
 * Les sources fabriquées par {@link sourceLue}, et elles seules, avec ce qui a été lu : une copie
 * figée des droits et une copie des octets, que personne d'autre ne tient. La décision ne lit que
 * cette copie : modifier ensuite l'objet rendu (ses octets, ses droits, même en profondeur) ne change
 * pas ce qui est décidé.
 */
const SOURCES_LUES = new WeakMap<
  object,
  { droits: DroitsSource; contenu: ContenuSource }
>();

/** Une copie qui ne partage rien avec l'original : droits figés, octets recopiés. */
function copieDeLecture(lu: { droits: DroitsSource; contenu: ContenuSource }) {
  return {
    droits: Object.freeze({ ...lu.droits }) as DroitsSource,
    contenu: Object.freeze(
      lu.contenu.ok
        ? // `new Uint8Array(…)` recopie : un `Buffer` (ce que rend un téléchargement) partagerait
          // sa mémoire par `slice()`.
          { ok: true as const, octets: new Uint8Array(lu.contenu.octets) }
        : { ok: false as const, refus: lu.contenu.refus },
    ) as ContenuSource,
  };
}

/**
 * Fabrique une source lue. RÉSERVÉ AUX CONNECTEURS, qui y passent les droits et le contenu qu'ils
 * viennent de lire sur le même fichier, par le même identifiant (`lasuite-drive.ts`,
 * `google-drive-rest.ts`). `droits-source.test.ts` refuse tout autre module du serveur qui l'appelle.
 */
export function sourceLue(lu: {
  service: ServiceSource;
  fichier: string;
  droits: DroitsSource;
  contenu: ContenuSource;
}): SourceLue {
  const gardee = copieDeLecture(lu);
  const rendue = copieDeLecture(gardee);
  const source = Object.freeze({
    service: lu.service,
    fichier: lu.fichier,
    droits: rendue.droits,
    contenu: rendue.contenu,
  }) as SourceLue;
  SOURCES_LUES.set(source, gardee);
  return source;
}

/**
 * Le contenu gardé à la lecture d'une source (#1528) : une copie neuve de ce que son connecteur a lu,
 * celle que lit la décision, et non `source.contenu`, que l'appelant a pu réécrire en place. `null`
 * pour une source qui n'a pas été fabriquée par {@link sourceLue} : rien ne dit ce qui a été lu.
 */
export function contenuGarde(source: SourceLue): ContenuSource | null {
  const garde = SOURCES_LUES.get(source);
  if (garde === undefined) return null;
  return garde.contenu.ok
    ? { ok: true, octets: new Uint8Array(garde.contenu.octets) }
    : { ok: false, refus: garde.contenu.refus };
}

/**
 * Microsoft 365 : aucun champ de Graph ne dit ce qu'une personne peut faire d'un fichier
 * (`droits-source.ts`). Rien n'est lu, ni droits ni contenu : la copie est suspendue.
 */
export function sourceMicrosoft365(fichier: string): SourceLue {
  return sourceLue({
    service: "microsoft-365",
    fichier,
    droits: DROITS_MICROSOFT_365,
    contenu: { ok: false, refus: "failed" },
  });
}

/** Une source qui n'a pas été fabriquée par son connecteur : ses droits ne disent rien du contenu. */
const SOURCE_NON_LIEE: DecisionCopieModifiee = Object.freeze({
  copie: "suspendue",
  cause: "droits-source-indetermines",
  motif: `${SUSPENDUE} : les droits sur le fichier source et son contenu n'ont pas été lus ensemble par le connecteur de son service. Rien n'est modifié, et aucun droit n'est élargi.`,
});

/**
 * La décision, d'après les droits de la personne sur la source (#1381) puis la lecture du fichier par
 * `extractOfficeText`. Pure : les mêmes droits et la même lecture donnent toujours la même décision.
 * Elle n'est pas exportée (#1400) : on n'y arrive que par {@link verifierAvantCopieModifiee}, avec
 * des droits et une lecture qui viennent du même fichier. Quand les deux suspendent, les droits sur
 * la source se disent d'abord : ils viennent du service, avant le fichier.
 */
function decisionCopieModifiee(
  lecture: OfficeExtraction,
  droits: DroitsSource,
): DecisionCopieModifiee {
  if (droits.etat !== "modifiable")
    return {
      copie: "suspendue",
      cause:
        droits.etat === "consultation-seule"
          ? "source-en-consultation"
          : "droits-source-indetermines",
      motif: `${SUSPENDUE} : ${droitsSourceTexte(droits)}. ${lecture.ok ? "Le document peut être lu. " : ""}Rien n'est modifié, et aucun droit n'est élargi.`,
    };
  return decisionRestrictionFichier(lecture);
}

/** La décision d'après la seule restriction que porte le fichier (#1077). */
function decisionRestrictionFichier(
  lecture: OfficeExtraction,
): DecisionCopieModifiee {
  if (!lecture.ok)
    return {
      copie: "suspendue",
      cause: "lecture-impossible",
      motif: `${SUSPENDUE} : le fichier n'a pas pu être lu, donc sa restriction de modification n'a pas pu être vérifiée (${LECTURE_IMPOSSIBLE[lecture.reason]}). ${ORIGINAL}`,
    };
  const { format } = lecture.value;
  if (format !== "docx") {
    const sorte = isSpreadsheet(format)
      ? "Ce classeur"
      : isPresentation(format)
        ? "Cette présentation"
        : "Ce document";
    const article = OFFICE_FORMAT_FEMININE[format] ? "une" : "un";
    return {
      copie: "suspendue",
      cause: "format-non-verifie",
      motif: `${SUSPENDUE} : la restriction de modification n'est vérifiée que pour un document Word (.docx), et ce fichier est ${article} ${OFFICE_FORMAT_LABEL[format]}. ${sorte} peut être lu${OFFICE_FORMAT_FEMININE[format] ? "e" : ""} ; sa copie modifiée reste à préparer à la main.`,
    };
  }
  // Un document Word lu sans restriction (un lecteur injecté, une lecture gardée d'avant #1077) :
  // rien n'a été vérifié, c'est un doute.
  const restriction: WordEditRestriction = lecture.value.restriction ?? {
    state: "unknown",
    doubt: "unverified",
  };
  switch (restriction.state) {
    case "none":
      return {
        copie: "permise",
        cause: "aucune-restriction",
        motif:
          "Copie modifiée permise : ce document Word ne déclare aucune restriction de modification.",
      };
    case "inactive":
      return {
        copie: "permise",
        cause: "restriction-inactive",
        motif:
          "Copie modifiée permise : ce document Word déclare une restriction de modification, explicitement inactive.",
      };
    case "active":
      return {
        copie: "suspendue",
        cause: "restriction-active",
        motif: `${SUSPENDUE} : ce document Word est protégé contre la modification (${restrictionKindsText(restriction.kinds)}). Il peut être lu. ${ORIGINAL}`,
      };
    case "unknown":
      return {
        copie: "suspendue",
        cause: "restriction-indeterminee",
        motif: `${SUSPENDUE} : la restriction de modification de ce document Word n'a pas pu être vérifiée (${RESTRICTION_DOUBT_TEXT[restriction.doubt]}). Il peut être lu. Rien n'en est modifié tant qu'elle ne l'est pas.`,
      };
  }
}

/** La décision et la lecture qui la fonde : le texte reste lisible quand la copie est suspendue. */
export type VerificationCopieModifiee = {
  decision: DecisionCopieModifiee;
  lecture: OfficeExtraction;
  /**
   * Les octets vérifiés (#1400), seulement quand la copie est permise, sinon `null` : une copie
   * neuve de ce que la source a gardé à sa lecture, celle qui a été lue et décidée. C'est sur eux,
   * et sur eux seuls, que le lot prépare sa copie, jamais sur `source.contenu`, que l'appelant a pu
   * réécrire en place après la lecture.
   */
  octets: Uint8Array | null;
};

/**
 * Lit le contenu de la source (le lecteur isolé du serveur, dans la voie de la personne si `reader`
 * la nomme), puis décide avec les droits que son connecteur a lus sur le même fichier
 * (`lireSourceFichiers`, `lireSourceGoogleDrive`, {@link sourceMicrosoft365}). À appeler juste avant
 * de préparer chaque copie modifiée, avec une source lue juste avant, jamais une fois pour un lot
 * entier : une décision ne se garde pas d'un passage à l'autre, et les droits non plus. Les octets ne
 * sont pas modifiés. Une source qui ne vient pas de son connecteur suspend la copie, sans lecture.
 * `texteDeRecherche` (#1434) demande au lecteur, dans la même lecture des mêmes octets, le texte de
 * recherche d'un document Word (`OfficeText.searchText`) : l'inventaire d'un lot y cherche la
 * mention. Il ne change pas la décision, sauf quand sa relecture fait dépasser le délai ou la mémoire
 * de la lecture : celle-ci est alors refusée, et la copie suspendue, du côté sûr.
 */
export async function verifierAvantCopieModifiee(
  source: SourceLue,
  options: {
    extract?: OfficeExtractor;
    reader?: string;
    texteDeRecherche?: boolean;
  } = {},
): Promise<VerificationCopieModifiee> {
  const lu = SOURCES_LUES.get(source);
  if (lu === undefined)
    return {
      decision: SOURCE_NON_LIEE,
      lecture: { ok: false, reason: "failed" },
      octets: null,
    };
  // La copie gardée à la lecture, jamais l'objet rendu, qu'un appelant a pu modifier.
  const lecture: OfficeExtraction = lu.contenu.ok
    ? await (options.extract ?? extractOfficeText)(
        new Uint8Array(lu.contenu.octets),
        {
          ...(options.reader === undefined ? {} : { reader: options.reader }),
          ...(options.texteDeRecherche === true ? { searchText: true } : {}),
        },
      )
    : { ok: false, reason: lu.contenu.refus };
  const decision = decisionCopieModifiee(lecture, lu.droits);
  return {
    decision,
    lecture,
    // Une copie neuve de la copie gardée : rien de ce qu'un lecteur ou un appelant a pu toucher.
    octets:
      decision.copie === "permise" && lu.contenu.ok
        ? new Uint8Array(lu.contenu.octets)
        : null,
  };
}
