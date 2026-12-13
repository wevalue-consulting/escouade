// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { DEPOT_A_VERIFIER } from "@openbot/shared/lasuite-drive";
import type { ApprovalInboxData } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { asText, withoutUntrustedEnvelope } from "./tool-result";

const DOCS = "lasuite-docs/create_document";
const FICHIERS = "lasuite-drive/upload_file";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function ecritureSuite(name: string) {
  if (name === "mcp__lasuite-docs__create_document") return DOCS;
  if (name === "mcp__lasuite-drive__upload_file") return FICHIERS;
}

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
  if (answer !== DEPOT_A_VERIFIER) {
    const prefix = "The vendor reported an error:\n";
    if (!answer.startsWith(prefix)) return;
    const wrapped = answer.slice(prefix.length);
    if (
      wrapped.split("\n")[1] !== '<untrusted_data source="connector error">' ||
      withoutUntrustedEnvelope(wrapped) !== DEPOT_A_VERIFIER
    )
      return;
  }
  return {
    label: t("Dépôt à vérifier", "Check the upload"),
    detail: t(
      DEPOT_A_VERIFIER,
      "The upload confirmation did not arrive. Check the folder in Files before uploading another copy.",
    ),
  };
}

/**
 * #1049. Une validation terminée peut aussi être un refus ou une erreur.
 * La carte privée et le reçu du connecteur doivent concorder. L'adresse du
 * reçu ne sert qu'à la comparaison, aucun lien n'est produit ici.
 */
export function recuSuite(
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
  if (
    !lien?.startsWith(docs ? "Created [" : "Uploaded [") ||
    lien.slice(lien.indexOf("](")) !== `](${origine}${chemin}${id}/)`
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
  return docs
    ? t("Document créé", "Document created")
    : t("Fichier déposé", "File uploaded");
}
