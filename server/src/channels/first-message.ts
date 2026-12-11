// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createHash } from "node:crypto";
import { invalidRequest, personError } from "@openbot/shared/person-messages";
import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import {
  AgentNotFoundError,
  type AgentProfileStore,
} from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import { attachments, channelMemberships, channels } from "../db/schema";
import {
  createFileDAttente,
  parseQueueInput,
  QueueRefusedError,
} from "./file-d-attente";
import { ModelChoiceError, type ModelChoices } from "./model-choice";
import { type AgentChannel, type ChannelStore, openingOf } from "./routes";
import { markCurrentSubject } from "./sujet-en-cours";

export type FirstMessageDeps = {
  channels: Pick<ChannelStore, "create">;
  profiles: Pick<AgentProfileStore, "get">;
  models?: Pick<ModelChoices, "prepare">;
  onCreated: (
    actor: AgentActor,
    channel: AgentChannel,
    text: string,
  ) => Promise<void>;
};

type Upload = {
  bytes: Uint8Array;
  name: string;
  storedType: string;
  save: (
    connection: Pick<Database, "transaction">,
    channelId: string,
    group: string,
  ) => Promise<Response | { inserted: { id: string }; remember: () => void }>;
};

/**
 * Un seul sujet par envoi, y compris si la réponse HTTP s'est perdue après le commit.
 * Le sujet, la pièce et le message en attente sont visibles ensemble. L'onglet qui
 * ouvre le fil prend la file habituelle (#427), sans amorce à envoyer en parallèle.
 */
export async function sendFirstMessage(
  context: Context<{ Variables: AppVariables }>,
  database: Database,
  deps: FirstMessageDeps,
  form: FormData,
  read: () => Promise<Response | Upload>,
) {
  const actor = context.var.actor;
  const agentId = form.get("agentId");
  const key = form.get("requestId");
  const text = form.get("text");
  const model = form.get("model");
  const effort = form.get("effort");
  if (form.get("owner") !== actor.id)
    return context.json(personError("conversation.not_member"), 403);
  if (
    typeof agentId !== "string" ||
    !agentId.trim() ||
    form.getAll("agentId").length !== 1 ||
    typeof key !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(key) ||
    typeof text !== "string" ||
    form.getAll("file").length !== 1 ||
    (model !== null && (typeof model !== "string" || !model.trim())) ||
    (effort !== null && (typeof effort !== "string" || !effort.trim()))
  )
    return context.json(invalidRequest("Send one file to one Bot."), 400);

  try {
    // Avant toute extraction, puis à nouveau sous verrou dans ChannelStore.create.
    if (!(await deps.profiles.get(actor, agentId)))
      throw new AgentNotFoundError(agentId);
    const upload = await read();
    if (upload instanceof Response) return upload;
    // Le navigateur ne choisit jamais l'identifiant d'un canal existant. L'empreinte
    // distingue une reprise du même envoi d'une autre demande portant la même clé.
    const channelId =
      "channel_" +
      createHash("sha256")
        .update(JSON.stringify([actor.id, key]))
        .digest("hex");
    const group = createHash("sha256")
      .update(
        JSON.stringify([
          channelId,
          agentId,
          text,
          model,
          effort,
          upload.name,
          upload.storedType,
        ]),
      )
      .update(upload.bytes)
      .digest("hex");

    // Ni extraction de document ni appel au catalogue pendant la transaction.
    if ((model || effort) && !deps.models)
      throw new ModelChoiceError("conversation.model_choice_off", 403);
    const choice =
      model || effort ? await deps.models?.prepare({ model, effort }) : null;
    const created = await database.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${channelId}))`,
      );
      const [existing] = await tx
        .select({
          deleted: channels.deletedAt,
          member: channelMemberships.userId,
          attachment: attachments.id,
        })
        .from(channels)
        .leftJoin(
          channelMemberships,
          and(
            eq(channelMemberships.channelId, channels.id),
            eq(channelMemberships.userId, actor.id),
          ),
        )
        .leftJoin(
          attachments,
          and(
            eq(attachments.channelId, channels.id),
            eq(attachments.uploadedBy, actor.id),
            eq(attachments.uploadGroup, group),
          ),
        )
        .where(eq(channels.id, channelId))
        .limit(1);
      if (existing) {
        if (existing.deleted || !existing.member)
          throw context.json(personError("conversation.not_found"), 404);
        if (!existing.attachment)
          throw context.json(
            invalidRequest("This message has already been submitted."),
            409,
          );
        return null;
      }

      const channel = await deps.channels.create(
        actor,
        [agentId],
        tx,
        undefined,
        channelId,
      );
      await choice?.save(tx, actor.id, channel.id);
      const saved = await upload.save(tx, channel.id, group);
      if (saved instanceof Response) throw saved;
      const parsed = parseQueueInput({
        threadId: channel.threadId,
        text,
        attachmentIds: [saved.inserted.id],
      });
      if (!parsed.ok) throw parsed.error;
      await createFileDAttente({ database: tx }).add(
        actor.id,
        channel.id,
        parsed.value,
      );
      // Dès le commit, le sujet en attente a un titre, même si l'onglet s'est fermé.
      await tx
        .update(channels)
        .set({ opening: openingOf(text.trim() || upload.name) })
        .where(eq(channels.id, channel.id));
      await markCurrentSubject(tx, actor.id, channel.id);
      return { channel, remember: saved.remember };
    });
    if (created) {
      created.remember();
      await deps.onCreated(actor, created.channel, text);
    }
    return context.json({ channelId }, created ? 201 : 200);
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof ModelChoiceError || error instanceof QueueRefusedError)
      return context.json(error.body, error.status);
    if (error instanceof AgentNotFoundError)
      return context.json(personError("agent.not_found"), 404);
    // Les erreurs SQL peuvent contenir les paramètres du message et de la pièce.
    console.error(
      "first-message-failed",
      error instanceof Error ? error.name : "unknown",
    );
    return context.json(personError("attachment.upload_failed"), 503);
  }
}
