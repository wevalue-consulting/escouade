// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { notDoneOnRecheck } from "@openbot/shared/approval-outcomes";
import {
  CREATION_SANS_CONTENU,
  CREATION_SANS_IDENTIFIANT,
  creationAVerifier,
  encadree,
  NOTE_RENOMMAGE,
  PARTAGE_PARENT_CHANGE,
} from "@openbot/shared/lasuite-docs";
import {
  DEPOT_A_VERIFIER,
  DEPOT_CONTREDIT,
  REFUS_DEPOT,
  REFUS_STOCKAGE,
} from "@openbot/shared/lasuite-drive";
import type { ApprovalInboxData } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { outcomeForPerson } from "@/lib/i18n/server-words";
import {
  asText,
  REFUSAL_MARKER,
  withoutUntrustedEnvelope,
} from "./tool-result";

const DOCS = "lasuite-docs/create_document";
const FICHIERS = "lasuite-drive/upload_file";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function ecritureSuite(name: string) {
  if (name === "mcp__lasuite-docs__create_document") return DOCS;
  if (name === "mcp__lasuite-drive__upload_file") return FICHIERS;
}

const refusEnAnglais = {
  [REFUS_DEPOT.dossierIndisponible]:
    "The folder is missing or inaccessible. No file was uploaded. Check the folder in Files and confirm the destination before trying again.",
  [REFUS_DEPOT.dossierInvalide]:
    "The destination is not a folder. No file was uploaded. Enter the path of an existing folder in Files.",
  [REFUS_DEPOT.lectureSeule]:
    "You can open this folder but cannot upload files to it. No file was uploaded. Wait until your access is restored or choose another folder.",
  [REFUS_DEPOT.dossierCorbeille]:
    "This folder is in the Files trash. No file was uploaded. Restore it from the trash in Files or choose another folder.",
  [REFUS_DEPOT.dossierParentCorbeille]:
    "A folder that contains this folder is in the Files trash. No file was uploaded. Restore the deleted folder from the trash in Files or choose another folder.",
  [REFUS_DEPOT.cheminInverifiable]:
    "The folder path could not be verified. No file was uploaded. Check the path in Files and confirm the destination before trying again.",
  [REFUS_DEPOT.doublon]:
    "An item with this name already exists in the folder. No file was uploaded. Check the existing version and choose another name if you want a new copy.",
  [REFUS_DEPOT.recuInaccessible]:
    "The destination could not be verified again. Check the previous upload in Files before trying again.",
  [REFUS_DEPOT.diffusionRestreinte]:
    "This file is meant for specific people only, but who will be able to read it in this folder cannot be checked. No file was uploaded. Have the folder's sharing checked in Files, then tell the Bot it has been checked. You can also ask for an upload at the top level and share the file yourself.",
};

/** #1057. Comparer la réponse entière, avant de déballer le contenu d'un fichier. */
export function depotDansFil(name: string, answer: string | undefined) {
  if (ecritureSuite(name) !== FICHIERS || !answer) return;
  const motif = Object.values(REFUS_DEPOT).find(
    (m) =>
      answer === m ||
      answer === `${REFUSAL_MARKER} ${m}` ||
      answer === notDoneOnRecheck(m) ||
      answer === `${REFUSAL_MARKER} ${notDoneOnRecheck(m)}`,
  );
  if (!motif)
    return (
      refusDuStockage(FICHIERS, answer) ?? depotAVerifier(FICHIERS, answer)
    );
  return {
    label:
      motif === REFUS_DEPOT.recuInaccessible
        ? t("Dépôt à vérifier", "Check the upload")
        : t("Dépôt impossible", "Upload blocked"),
    detail: t(motif, refusEnAnglais[motif]),
  };
}

/**
 * #1416. Une création Docs que la reprise n'a pas faite : qui peut lire le parent a changé depuis la
 * carte. La reprise rend sa réponse telle quelle ; rejouée, l'étape la rend marquée comme un refus.
 * #1439 (revue de la PR 1440) : changé entre la revérification et l'exécution, le motif arrive seul,
 * sans « Not done: ». Seule la phrase exacte compte.
 *
 * #1439 : deux échecs de la création que le connecteur écrit lui-même, dans l'enveloppe d'une erreur
 * de connecteur, se disent aussi dans la langue de la personne. Docs a refusé le contenu : rien n'est
 * créé. Docs a répondu sans identifiant : le document existe peut-être.
 */
export function creationDansFil(name: string, answer: string | undefined) {
  if (ecritureSuite(name) !== DOCS || !answer) return;
  const refus = notDoneOnRecheck(PARTAGE_PARENT_CHANGE);
  if (
    [refus, PARTAGE_PARENT_CHANGE].some(
      (motif) => answer === motif || answer === `${REFUSAL_MARKER} ${motif}`,
    )
  )
    return {
      label: t("Document non créé", "Document not created"),
      detail: outcomeForPerson(refus),
    };
  /*
   * #1439 (revue de la PR 1445) : la reprise rend l'échec tel quel ; rejouée, l'étape le rend marqué
   * comme un refus (`failedCall`). Sans cette forme, la ligne dirait « Bloqué », alors qu'une
   * création sans identifiant a peut-être abouti.
   */
  const echecs: readonly string[] = [
    CREATION_SANS_CONTENU,
    CREATION_SANS_IDENTIFIANT,
  ];
  const marque = `${REFUSAL_MARKER} `;
  const nu = answer.startsWith(marque) ? answer.slice(marque.length) : answer;
  /*
   * #1666 : la réponse de Docs n'est pas arrivée (délai, réponse coupée, Docs injoignable). Le
   * document a peut-être été créé, sous un titre provisoire en « .md » : la ligne dit où le chercher.
   * Ni le message du réseau ni l'identifiant du parent ne sont montrés. #1046 : de même quand Docs a
   * répondu à la création par une erreur de son serveur (5xx), ou que le parent d'une création déjà
   * répondue n'a pas pu être relu à son rejeu ; la première phrase dit laquelle.
   */
  const sansReponse = motifDuConnecteur(
    nu,
    (motif) => creationAVerifier(motif) !== undefined,
  );
  const aVerifier =
    sansReponse === undefined ? undefined : creationAVerifier(sansReponse);
  if (aVerifier)
    return {
      label: t("Création à vérifier", "Check the document"),
      detail: `${CAUSE_A_VERIFIER[aVerifier.cause]()} ${
        aVerifier.ou === "parent"
          ? t(
              "Cherchez-le parmi les sous-pages du document parent dans Docs avant de redemander la création. S'il existe, son titre peut finir par « .md » : renommez-le dans Docs, sans le recréer.",
              "Look for it among the parent document's sub-pages in Docs before asking again. If it exists, its title may end in .md: rename it in Docs, without creating it again.",
            )
          : t(
              "Cherchez-le parmi vos documents récents dans Docs avant de redemander la création. S'il existe, son titre peut finir par « .md » : renommez-le dans Docs, sans le recréer.",
              "Look for it among your recent documents in Docs before asking again. If it exists, its title may end in .md: rename it in Docs, without creating it again.",
            )
      }`,
    };
  const echec = motifDuConnecteur(nu, (motif) => echecs.includes(motif));
  if (echec === undefined) return;
  return {
    label:
      echec === CREATION_SANS_IDENTIFIANT
        ? t("Création à vérifier", "Check the document")
        : t("Document non créé", "Document not created"),
    detail: outcomeForPerson(echec),
  };
}

/** #1666, #1046 : la première phrase d'une création à vérifier, selon ce qui la laisse incertaine. */
const CAUSE_A_VERIFIER = {
  perdue: () =>
    t(
      "La réponse de Docs n'est pas arrivée : le document a peut-être été créé.",
      "Docs's answer did not arrive: the document may have been created.",
    ),
  erreur: () =>
    t(
      "Docs a répondu par une erreur au lieu de confirmer la création : le document a peut-être été créé.",
      "Docs answered with an error instead of confirming the creation: the document may have been created.",
    ),
  relue: () =>
    t(
      "Le document parent n'a pas pu être relu pour retrouver la réponse : le document a peut-être déjà été créé.",
      "The parent document could not be read again to find the answer: the document may already have been created.",
    ),
} as const;

/** #1244, #1246. Les dépôts dont l'issue reste à vérifier dans Fichiers. */
const aVerifierEnAnglais: Record<string, string> = {
  [DEPOT_A_VERIFIER]:
    "The upload confirmation did not arrive. Check the folder in Files before uploading another copy.",
  [DEPOT_CONTREDIT]:
    "Files confirmed the upload under a different identifier than the one reserved. Check the folder in Files before uploading another copy.",
};

/**
 * #1244, #1253. Le résultat après accord et le registre portent le message du
 * connecteur tel quel. Un appel direct le place dans une enveloppe d'erreur.
 * Ne jamais le rechercher dans le nom ou le contenu d'un fichier.
 */
function motifDuDepot(
  ref: string | null | undefined,
  answer: unknown,
  motifs: Record<string, string>,
) {
  if (ref !== FICHIERS) return;
  const motif = motifDuConnecteur(answer, (m) => Object.hasOwn(motifs, m));
  if (motif === undefined) return;
  return t(motif, motifs[motif] ?? motif);
}

/**
 * Le motif connu que porte une réponse : seul, ou seul dans l'enveloppe d'une erreur de connecteur
 * (`vendorAnswer` du serveur). Une autre forme, ou un autre texte, ne donne rien.
 */
function motifDuConnecteur(
  answer: unknown,
  connu: (motif: string) => boolean,
): string | undefined {
  if (typeof answer !== "string") return;
  if (connu(answer)) return answer;
  const prefix = "The vendor reported an error:\n";
  if (!answer.startsWith(prefix)) return;
  const wrapped = answer.slice(prefix.length);
  if (wrapped.split("\n")[1] !== '<untrusted_data source="connector error">')
    return;
  const motif = withoutUntrustedEnvelope(wrapped);
  return connu(motif) ? motif : undefined;
}

export function depotAVerifier(
  ref: string | null | undefined,
  answer: unknown,
) {
  const detail = motifDuDepot(ref, answer, aVerifierEnAnglais);
  if (detail === undefined) return;
  return { label: t("Dépôt à vérifier", "Check the upload"), detail };
}

const stockageEnAnglais: Record<string, string> = {
  [REFUS_STOCKAGE.plein]:
    "Files storage is out of space. No file was uploaded. Tell the person in charge of storage, then check the destination in Files before trying again.",
  [REFUS_STOCKAGE.refus]:
    "Files storage refused the file. No file was uploaded. Tell the person in charge of storage, then check the destination in Files before trying again.",
};

/** #1253. Le stockage de Fichiers a refusé le contenu : rien n'est déposé. */
export function refusDuStockage(
  ref: string | null | undefined,
  answer: unknown,
) {
  const detail = motifDuDepot(ref, answer, stockageEnAnglais);
  if (detail === undefined) return;
  return { label: t("Dépôt impossible", "Upload blocked"), detail };
}

/** Le bilan ne reçoit que le libellé, même si le document peut être ouvert. */
export function recuSuite(
  demande: ApprovalInboxData["requests"][number],
  resultat?: string,
) {
  return confirmationSuite(demande, resultat)?.label;
}

/** #1049. La carte privée et le reçu du connecteur doivent concorder. */
export function confirmationSuite(
  demande: ApprovalInboxData["requests"][number],
  resultat?: string,
) {
  const { action, decision, result } = demande;
  const docs = action.toolRef === DOCS;
  if (
    (!docs && action.toolRef !== FICHIERS) ||
    demande.status !== "completed" ||
    !demande.consumedAt ||
    !(
      decision === "allow_once" ||
      decision === "allow_always" ||
      decision === "allow_conversation"
    ) ||
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    "error" in result ||
    !resultat
  )
    return;
  const cible = action.target as Record<string, unknown> | null;
  const [service, outil] = action.toolRef.split("/");
  if (
    action.effect !== "write" ||
    action.scope !== service ||
    cible?.serverId !== service ||
    cible.toolName !== outil ||
    cible.effect !== "write" ||
    typeof cible.url !== "string" ||
    !URL.canParse(cible.url)
  )
    return;
  const origine = new URL(cible.url).origin;
  if (
    !/^https?:\/\//.test(origine) ||
    cible.url !== `${origine}/external_api/v1.0`
  )
    return;

  const brut = asText(resultat);
  const lignes = brut.split("\n");
  const [, source, lien, reference, emplacement] = lignes;
  /*
   * #1414 : un document créé que Docs n'a pas renommé (#637) porte une note de plus. Seuls son
   * début et sa fin sont reconnus ; ce que Docs a répondu entre les deux n'est jamais montré.
   */
  const renommage = docs && lignes.length === 7;
  if (renommage && !encadree(lignes[5] ?? "", NOTE_RENOMMAGE)) return;
  if (
    source !== '<untrusted_data source="connector result">' ||
    lignes.length !== (docs ? (renommage ? 7 : 6) : 7) ||
    withoutUntrustedEnvelope(brut) !== lignes.slice(2, -1).join("\n") ||
    (!docs &&
      lignes[5] !==
        "Drive checks new files before it serves them: it opens in Drive once that check is done.")
  )
    return;
  const id = reference?.split(": ")[1];
  if (
    !id ||
    !UUID.test(id) ||
    reference !== (docs ? "documentId: " : "fileId: ") + id
  )
    return;
  const chemin = docs ? "/docs/" : "/explorer/items/files/";
  const adresse = `${origine}${chemin}${id}/`;
  if (
    !lien?.startsWith(docs ? "Created [" : "Uploaded [") ||
    lien.slice(lien.indexOf("](")) !== `](${adresse})`
  )
    return;
  const args = action.args as Record<string, unknown> | null;
  const parent = docs ? args?.parentId : args?.folderId;
  if (parent == null || parent === "") {
    if (emplacement !== "at the top level") return;
  } else if (
    typeof parent !== "string" ||
    !UUID.test(parent) ||
    parent === id ||
    emplacement !== (docs ? "under: " : "in folder: ") + parent
  )
    return;
  // #1282. Le texte du reçu sert à comparer. Seule l'instance encore
  // confirmée par le serveur permet d'ouvrir l'enfant depuis cette carte.
  return {
    label: docs
      ? t("Document créé", "Document created")
      : t("Fichier déposé", "File uploaded"),
    documentUrl: docs && action.docsOrigin === origine ? adresse : undefined,
    /*
     * #1414 : le lien du fichier, celui que le reçu affichait déjà, gardé seulement quand il
     * concorde avec la destination validée sur la carte (plus haut). Fichiers n'a pas d'adresse
     * publique distincte de son API.
     */
    fichierUrl: docs ? undefined : adresse,
    /*
     * #1253, #1414 : le nom que Fichiers a retenu (`releve_01.txt` quand `releve.txt` existait),
     * celui du lien du reçu, sans les barres obliques que le serveur met devant `[`, `]`, `\`, `` ` ``,
     * `<` et `&` (`markdownLinkText`).
     */
    nom: docs
      ? undefined
      : lien
          .slice("Uploaded [".length, lien.indexOf("]("))
          .replace(/\\(.)/g, "$1"),
    /** #1414 : Docs n'a pas pris le titre validé ; le document existe. */
    titreAVerifier: renommage,
  };
}

/**
 * #1414. Un reçu de création ou de dépôt que la conversation ne confirme pas ici : la validation
 * peut manquer, ou seulement ne pas être lue (liste en cours de lecture ou en erreur, demande
 * ancienne, pas encore terminée). La conversation ne montre ni son texte, écrit pour le collègue IA,
 * ni son lien.
 */
export function recuSansAccord(name: string, answer: string | undefined) {
  const suite = ecritureSuite(name);
  if (!suite || !answer) return false;
  return withoutUntrustedEnvelope(asText(answer)).startsWith(
    suite === DOCS ? "Created [" : "Uploaded [",
  );
}
