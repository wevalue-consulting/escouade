// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { untitledLine } from "@/lib/channels/label";
import type { ChannelSummary } from "@/lib/channels/queries";
import { t } from "@/lib/i18n";
import { openingOf } from "@/lib/voice/cut";

/**
 * The conversations a routine or a goal for this Bot may post in: live ones the Bot is in.
 *
 * Escouade (#1861) : jamais un groupe, que le serveur refuse aussi.
 */
export function conversationsWith(
  channels: ChannelSummary[] | undefined,
  agentId: string,
): ChannelSummary[] {
  return (channels ?? []).filter(
    (channel) =>
      channel.active &&
      !channel.task &&
      channel.agentIds.length === 1 &&
      channel.agentIds.includes(agentId),
  );
}

export function conversationName(channel: ChannelSummary): string {
  const title = (channel.summary || untitledLine(channel) || "").trim();
  // What the sidebar calls one nobody has named or written in yet.
  return title
    ? openingOf(title, 60)
    : t("Nouvelle conversation", "New conversation");
}
