// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { NotionDestination } from "@openbot/shared/notion-approval";
import { hidesSecret } from "../approvals/types";
import { surUneLigne } from "../documents/pdf-text";
import { notionParentTitle } from "./mcp";
import type { VendorTransport } from "./transport";

type OpenConnection = Parameters<
  NonNullable<VendorTransport["readBeforeApproval"]>
>[2];
const UUID = /^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;

/**
 * Le titre lu avec le compte de la personne, ou rien. Notion le donne tel que l'auteur de la page
 * l'a écrit : il passe par la règle des champs d'une ligne venus d'un tiers (`surUneLigne`), comme
 * les noms de la messagerie, de Microsoft 365 et de Fichiers. Sans elle, un retour à la ligne ou un
 * forçage de sens d'écriture (U+202E) dans le titre écrivait sous « Destination » une fausse ligne
 * (revue de la PR 666). Un titre vide une fois nettoyé, ou qui ressemble à un secret, n'est pas
 * montré.
 */
async function readTitle(
  id: string,
  connection: OpenConnection,
): Promise<string | null> {
  const opened = await connection();
  if (!opened.token) return null;
  const read = await notionParentTitle(opened, id);
  const title = read === null ? "" : surUneLigne(read).trim();
  return title && !hidesSecret(title) ? title : null;
}

/**
 * Une page, une base ou une source de données parente, sous la forme `{ type?, <clé>: id }` que
 * Notion attend. Toute autre forme reste non vérifiée, sans lecture.
 */
async function parentDestination(
  parent: unknown,
  connection: OpenConnection,
): Promise<NotionDestination> {
  if (!parent || typeof parent !== "object" || Array.isArray(parent))
    return { kind: "unknown" };
  const fields = parent as Record<string, unknown>;
  const keys = Object.keys(fields).filter((key) => key !== "type");
  const key = keys[0];
  if (
    keys.length !== 1 ||
    !key ||
    (fields.type !== undefined && fields.type !== key)
  )
    return { kind: "unknown" };
  if (key !== "page_id" && key !== "data_source_id" && key !== "database_id")
    return { kind: "unknown" };
  const raw = fields[key];
  if (typeof raw !== "string") return { kind: "unknown" };
  const uuid =
    key === "data_source_id" ? raw.replace(/^collection:\/\//, "") : raw;
  if (!UUID.test(uuid)) return { kind: "unknown" };
  const id = key === "data_source_id" ? `collection://${uuid}` : uuid;
  const title = await readTitle(id, connection);
  return title
    ? { kind: key === "page_id" ? "page" : "database", title }
    : { kind: "unknown" };
}

/** Le classement est lu pour la carte, sans modifier les arguments que reçoit Notion. */
export async function notionDestination(
  args: Record<string, unknown>,
  connection: OpenConnection,
): Promise<NotionDestination> {
  const parent = args.parent;
  if (
    parent === undefined &&
    (args.creation_mode === undefined || args.creation_mode === "draft")
  )
    return { kind: "draft" };
  if (args.creation_mode !== undefined) return { kind: "unknown" };
  if (parent === "memory") return { kind: "memory" };
  return parentDestination(parent, connection);
}

/**
 * #650 : `notion-move-pages` range les pages sous `new_parent`, et elles prennent les accès de ce
 * parent. `{ type: "workspace" }` seul les met dans les pages privées : rien à lire. À la
 * différence de la création, un parent absent n'est pas un brouillon : il reste non vérifié.
 */
export async function notionMoveDestination(
  args: Record<string, unknown>,
  connection: OpenConnection,
): Promise<NotionDestination> {
  const parent = args.new_parent;
  if (
    parent &&
    typeof parent === "object" &&
    !Array.isArray(parent) &&
    Object.keys(parent).length === 1 &&
    (parent as Record<string, unknown>).type === "workspace"
  )
    return { kind: "workspace" };
  return parentDestination(parent, connection);
}

/**
 * #650 : `notion-duplicate-page` ne prend que `page_id`, et Notion choisit où il range la copie : le
 * modèle ne le choisit pas. La carte nomme la page copiée par son titre, lu comme celui d'un parent,
 * sans affirmer où ira la copie (non vérifié sur un vrai espace). Une adresse de page, que Notion
 * accepte aussi, reste non vérifiée : son identifiant n'est pas extrait d'un texte que la carte ne
 * pourrait pas garantir.
 */
export async function notionDuplicateDestination(
  args: Record<string, unknown>,
  connection: OpenConnection,
): Promise<NotionDestination> {
  const raw = args.page_id;
  if (typeof raw !== "string" || !UUID.test(raw)) return { kind: "unknown" };
  const title = await readTitle(raw, connection);
  return title ? { kind: "copy", title } : { kind: "unknown" };
}

/** Le lecteur de destination d'un outil Notion qui range une page, ou rien pour les autres. */
export function notionDestinationReader(toolName: string) {
  if (toolName === "notion-create-pages") return notionDestination;
  if (toolName === "notion-move-pages") return notionMoveDestination;
  if (toolName === "notion-duplicate-page") return notionDuplicateDestination;
  return undefined;
}
