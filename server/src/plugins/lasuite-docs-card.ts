// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isDeepStrictEqual } from "node:util";
import {
  APPROVAL_PREVIEW_CHARS,
  approvalPreview,
  WHOLE_TEXT_LIMITS,
} from "../approvals/types";
import { cleanText } from "../documents/pdf-text";
import { MAX_STRING_LENGTH } from "./content-governance";

/**
 * Un identifiant de document Docs venu du modèle, ou null. Docs identifie ses documents par des UUID :
 * rien d'autre n'est admis, si bien qu'un identifiant ne peut ni changer de segment ni remonter le
 * chemin.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function documentIdSegment(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return UUID.test(trimmed) ? trimmed.toLowerCase() : null;
}

/**
 * Escouade (#1314, #1749) : l'identifiant d'un document tiré de son lien dans Docs
 * (`<origine>/docs/<id>/`), avec l'origine du lien, ou null. Le lien n'est jamais suivi. L'origine
 * n'est pas jugée ici : `documentIdFrom` (`lasuite-docs.ts`) ne retient que celle du Docs de ce
 * déploiement.
 */
export function lienDeDocument(
  value: unknown,
): { origin: string; id: string } | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter((part) => part !== "");
  const id =
    segments.length === 2 && segments[0] === "docs"
      ? documentIdSegment(segments[1])
      : null;
  return id ? { origin: url.origin, id } : null;
}

const fields = new Set([
  "title",
  "parentId",
  "content",
  "parentTitle",
  "parentAccess",
  // #1413 : la vérification partielle d'un homonyme, lue avant la carte.
  "titleCheck",
]);

/**
 * #1284. Seul le contenu d'un document sous parent peut dépasser l'aperçu
 * ordinaire. Même contrôle sur les arguments initiaux, après lecture du
 * parent, sur la carte en attente et juste avant le dépôt. La carte ne
 * reçoit que l'aperçu passé par le masque, jamais les arguments bruts.
 */
export function longDocsPreview(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  const { parentId, title, content } = args as Record<string, unknown>;
  if (
    typeof content !== "string" ||
    content.length <= APPROVAL_PREVIEW_CHARS ||
    content.length > MAX_STRING_LENGTH ||
    // Le transport omet un texte blanc.
    !content.trim() ||
    // #1749 : le parent donné par son lien. Une autre origine que celle du Docs du déploiement est
    // refusée ensuite, avant la carte (`readBeforeApproval`), qui ne montre que l'identifiant.
    !(documentIdSegment(parentId) || lienDeDocument(parentId)) ||
    typeof title !== "string" ||
    !title.trim()
  )
    return;
  for (const [key, value] of Object.entries(args)) {
    if (
      !fields.has(key) ||
      typeof value !== "string" ||
      (key !== "content" && value.length > APPROVAL_PREVIEW_CHARS) ||
      // Refuser sans réécrire ce que la relecture dans Docs filtrerait.
      cleanText(value) !== value
    )
      return;
  }
  const preview = approvalPreview(args, 0, WHOLE_TEXT_LIMITS);
  return isDeepStrictEqual(preview, args) ? preview : undefined;
}
