// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { QueryClient } from "@tanstack/react-query";
import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";
import type { ConversationModel } from "@/lib/models/queries";
import { channelQueryOptions } from "./queries";

/** Un File dans l'onglet, jamais dans l'historique du navigateur ni le cache des mutations. */
export type FirstFile = { owner: string; agentId: string; file: File };

export async function sendFirstFile(
  selected: FirstFile,
  text: string,
  pick: ConversationModel | null,
  requestId: string,
): Promise<string> {
  const form = new FormData();
  form.set("requestId", requestId);
  form.set("agentId", selected.agentId);
  form.set("owner", selected.owner);
  form.set("text", text);
  if (pick?.model) form.set("model", pick.model);
  if (pick?.effort) form.set("effort", pick.effort);
  form.set("file", selected.file);
  const uncertain = new Error(
    t(
      "Envoi non confirmé. Réessayez sans modifier votre demande pour retrouver le même sujet.",
      "Couldn't confirm the send. Retry without changing your request to open the same topic.",
    ),
  );
  const response = await fetch("/api/channels/first-message", {
    method: "POST",
    credentials: "include",
    body: form,
  }).catch(() => null);
  if (!response) throw uncertain;
  const body = (await response.json().catch(() => null)) as {
    channelId?: unknown;
    code?: unknown;
  } | null;
  if (!response.ok) {
    if (response.status === 409 && body?.code === "request.invalid")
      throw new Error(
        t(
          "Ce premier envoi a déjà ouvert un sujet. Retrouvez-le dans Sujets.",
          "This message already started a topic. Find it in Topics.",
        ),
      );
    const reason = personMessage(body);
    if (reason) throw new Error(reason);
    throw uncertain;
  }
  if (typeof body?.channelId !== "string" || !body.channelId) throw uncertain;
  return body.channelId;
}

/** Au-delà, le sujet s'ouvre sans attendre sa fiche : une lecture lente ne retient personne. */
const FICHE_MAX_MS = 1_000;

/**
 * Escouade (#2130) : la fiche du sujet que le serveur vient d'ouvrir, lue avant d'y aller. Sans elle,
 * la page du sujet est blanche le temps de cette lecture, et le message disparaît. Un échec ne dit
 * rien ici : la page du sujet relit la fiche, et le dit.
 */
export async function readNewTopic(
  queryClient: QueryClient,
  channelId: string,
): Promise<void> {
  await Promise.race([
    queryClient.prefetchQuery(channelQueryOptions(channelId)),
    new Promise((resolve) => setTimeout(resolve, FICHE_MAX_MS)),
  ]);
}
