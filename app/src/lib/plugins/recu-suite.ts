// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { notDoneOnRecheck } from "@openbot/shared/approval-outcomes";
import {
  DEPOT_A_VERIFIER,
  DEPOT_CONTREDIT,
  REFUS_DEPOT,
  REFUS_STOCKAGE,
} from "@openbot/shared/lasuite-drive";
import type { ApprovalInboxData } from "@/lib/approvals";
import { t } from "@/lib/i18n";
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
  [REFUS_DEPOT.cheminInverifiable]:
    "The folder path could not be verified. No file was uploaded. Check the path in Files and confirm the destination before trying again.",
  [REFUS_DEPOT.doublon]:
    "An item with this name already exists in the folder. No file was uploaded. Check the existing version and choose another name if you want a new copy.",
  [REFUS_DEPOT.recuInaccessible]:
    "The destination could not be verified again. Check the previous upload in Files before trying again.",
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

/** #1244, #1246. Les dépôts dont l'issue reste à vérifier dans Fichiers. */
const aVerifierEnAnglais: Record<string, string> = {
  [DEPOT_A_VERIFIER]:
    "The upload confirmation did not arrive. Check the folder in Files before uploading another copy.",
  [DEPOT_CONTREDIT]:
    "Files confirmed the upload under a different identifier than the one reserved. Check the folder in Files before uploading another copy.",
};

/**
 * #1244. Le résultat après accord et le registre portent le message du
 * connecteur tel quel. Un appel direct le place dans une enveloppe d'erreur.
 * Ne jamais le rechercher dans le nom ou le contenu d'un fichier.
 */
export function depotAVerifier(
  ref: string | null | undefined,
  answer: unknown,
) {
  if (ref !== FICHIERS || typeof answer !== "string") return;
  let motif = answer;
  if (!Object.hasOwn(aVerifierEnAnglais, motif)) {
    const prefix = "The vendor reported an error:\n";
    if (!answer.startsWith(prefix)) return;
    const wrapped = answer.slice(prefix.length);
    if (wrapped.split("\n")[1] !== '<untrusted_data source="connector error">')
      return;
    motif = withoutUntrustedEnvelope(wrapped);
    if (!Object.hasOwn(aVerifierEnAnglais, motif)) return;
  }
  return {
    label: t("Dépôt à vérifier", "Check the upload"),
    detail: t(motif, aVerifierEnAnglais[motif] ?? motif),
  };
}

const stockageEnAnglais: Record<string, string> = {
  [REFUS_STOCKAGE.plein]:
    "Files storage is out of space. No file was uploaded. Tell the person in charge of storage, then check the destination in Files before trying again.",
  [REFUS_STOCKAGE.refus]:
    "Files storage refused the file. No file was uploaded. Tell the person in charge of storage, then check the destination in Files before trying again.",
};

/**
 * #1253. Le stockage de Fichiers a refusé le contenu : le message du connecteur,
 * tel quel après accord ou dans l'enveloppe d'erreur d'un appel direct. Jamais
 * dans le nom ou le contenu d'un fichier.
 */
export function refusDuStockage(
  ref: string | null | undefined,
  answer: unknown,
) {
  if (ref !== FICHIERS || typeof answer !== "string") return;
  let motif: string | undefined = answer;
  const prefix = "The vendor reported an error:\n";
  if (answer.startsWith(prefix)) {
    const wrapped = answer.slice(prefix.length);
    motif =
      wrapped.split("\n")[1] === '<untrusted_data source="connector error">'
        ? withoutUntrustedEnvelope(wrapped)
        : undefined;
  }
  if (motif === undefined || !Object.hasOwn(stockageEnAnglais, motif)) return;
  return {
    label: t("Dépôt impossible", "Upload blocked"),
    detail: t(motif, stockageEnAnglais[motif] ?? motif),
  };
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
  if (
    source !== '<untrusted_data source="connector result">' ||
    lignes.length !== (docs ? 6 : 7) ||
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
  };
}
