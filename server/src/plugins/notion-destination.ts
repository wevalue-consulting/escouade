// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { NotionDestination } from "@openbot/shared/notion-approval";
import { hidesSecret } from "../approvals/types";
import { notionParentTitle } from "./mcp";
import type { VendorTransport } from "./transport";

type OpenConnection = Parameters<
  NonNullable<VendorTransport["readBeforeApproval"]>
>[2];
const UUID = /^(?:[\da-f]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;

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
  const opened = await connection();
  if (!opened.token) return { kind: "unknown" };
  const title = await notionParentTitle(opened, id);
  return title && !hidesSecret(title)
    ? { kind: key === "page_id" ? "page" : "database", title }
    : { kind: "unknown" };
}
