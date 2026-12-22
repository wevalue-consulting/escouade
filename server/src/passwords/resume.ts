import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { channelThreads } from "../db/schema";
import type { DeliveryScope } from "../delivery/types";
import type { SignInRequestRecord } from "./types";

async function channelFor(
  database: Database,
  ownerUserId: string,
  threadId: string,
) {
  const [source] = await database
    .select({ channelId: channelThreads.channelId })
    .from(channelThreads)
    .where(
      and(
        eq(channelThreads.userId, ownerUserId),
        eq(channelThreads.threadId, threadId),
      ),
    )
    .limit(1);
  return source?.channelId;
}

/**
 * Tell the owner a sign-in is waiting, on the channels this conversation is delivered to.
 *
 * Uses delivery's exported notify, which fans out to every binding (Slack, SMS) and every push device
 * the owner has. The message carries a link to the private form and nothing else: a credential must
 * never be answered in a chat reply, and the text says so.
 */
export function createSignInNotifier(deps: {
  database: Database;
  appUrl: string | undefined;
  notify(
    scope: DeliveryScope,
    input: {
      id: string;
      text: string;
      kind: "reply" | "question" | "approval";
      requestId?: string;
    },
  ): Promise<unknown>;
}) {
  return async (request: SignInRequestRecord) => {
    if (!request.threadId) return;
    const channelId = await channelFor(
      deps.database,
      request.ownerUserId,
      request.threadId,
    );
    if (!channelId) return;
    const link = deps.appUrl
      ? `${deps.appUrl.replace(/\/$/, "")}/sign-in/${request.id}`
      : `/sign-in/${request.id}`;
    await deps.notify(
      {
        ownerUserId: request.ownerUserId,
        channelId,
        agentId: request.botId,
        threadId: request.threadId,
      },
      {
        id: `sign-in:${request.id}`,
        kind: "question",
        requestId: request.id,
        text: `Your Bot needs you to sign in to ${request.origin}${request.reason ? ` (${request.reason})` : ""}. Open the private sign-in form: ${link}\nDo not reply with a password here.`,
      },
    );
  };
}

/**
 * Escouade (#225, spec 13 §3, question 12) : l'avis de la première utilisation d'un accord.
 *
 * « <collègue IA> s'est connecté pour vous à <site> avec votre accord. Vous pouvez le retirer dans
 * Mots de passe. » Écrit dans la conversation de la tâche, que la personne voit dans l'application,
 * même quand cette conversation n'a aucun canal de livraison (la spec 09 n'en garde aucun en v1) ;
 * puis envoyé, comme la notification d'une demande, aux canaux et aux appareils de la personne
 * quand il y en a. Une fois par accord : le service ne l'appelle qu'à la première utilisation.
 * Aucun nom d'utilisateur, aucun mot de passe.
 */
export function createGrantNotice(deps: {
  database: Database;
  /** Une ligne dans la conversation, au nom du collègue IA (`channelStore.recordActivity`). */
  recordNotice(input: {
    ownerUserId: string;
    channelId: string;
    botId: string;
    text: string;
    messageId: string;
  }): Promise<void>;
  notify(
    scope: DeliveryScope,
    input: { id: string; text: string; kind: "reply" },
  ): Promise<unknown>;
}) {
  return async (request: SignInRequestRecord, botName: string) => {
    if (!request.threadId) return;
    const channelId = await channelFor(
      deps.database,
      request.ownerUserId,
      request.threadId,
    );
    if (!channelId) return;
    const text = grantNoticeText(botName, request.origin);
    const messageId = `sign-in-grant:${request.id}`;
    await deps.recordNotice({
      ownerUserId: request.ownerUserId,
      channelId,
      botId: request.botId,
      text,
      messageId,
    });
    await deps.notify(
      {
        ownerUserId: request.ownerUserId,
        channelId,
        agentId: request.botId,
        threadId: request.threadId,
      },
      { id: messageId, kind: "reply", text },
    );
  };
}

/** La phrase de l'avis, telle que la spec 13 l'écrit. */
export function grantNoticeText(botName: string, origin: string): string {
  return `${botName} s'est connecté pour vous à ${origin} avec votre accord. Vous pouvez le retirer dans Mots de passe.`;
}
