import { productName } from "@openbot/shared/product-name";
import { isThreadBusy } from "@openbot/toolkit/lease";
import type { DrawnComponent } from "@openbot/toolkit/run-turn";
import {
  resolveUpdateRoute,
  type UpdateRoute,
  type UpdateRouteInput,
} from "../agents/lifecycle";
import { TourRefuseParLeBudget } from "../consommation/budget";
import type { AttentionPing } from "../proactive/contracts";
import { pingHeadline } from "../proactive/ping";
import {
  DEFAULT_MAX_ATTEMPTS,
  type WorkItem,
  type WorkQueue,
} from "../work/queue";
import type { ExpoPushTransport } from "./push";
import type { DeliveryStore } from "./store";
import {
  type BindingTransport,
  type ChatTransport,
  type DeliveryBinding,
  type DeliveryInbox,
  type DeliveryKind,
  DeliveryProviderError,
  DeliveryRefusedError,
  type DeliveryScope,
  type TextTransport,
} from "./types";
/** What a paired chat turn produced besides its reply, surfaced in that same turn. */
export type InlineTurnExtras = {
  approvals: string[];
  questions: { id: string; text: string }[];
};
export type ConverseResult =
  | { kind: "unbound" }
  | { kind: "duplicate"; binding: DeliveryBinding }
  | {
      kind: "replied" | "waiting";
      binding: DeliveryBinding;
      inboxId: string;
      replyText: string;
      /** Display components the turn drew, for a chat surface that can draw them natively. */
      components?: DrawnComponent[];
      extras: InlineTurnExtras;
      waiting?: { kind: string; requestId?: string; approvalId?: string };
    }
  | {
      /**
       * Escouade (#430, spec 14 §6) : arrivé pendant un tour, le message attend la fin de ce tour
       * dans la file des messages reçus, puis part dans un tour à lui. Sa réponse part par l'envoi
       * après coup.
       */
      kind: "queued";
      binding: DeliveryBinding;
      inboxId: string;
      /**
       * Les préférences de la personne laissent une réponse de ce collègue IA revenir sur cette
       * messagerie (`routeFor`), et le déploiement en a le transport. L'envoi après coup lui-même
       * (`OPENTAG_URL`) se lit du côté d'OpenTag (`opentag-agent.ts`).
       */
      replyHere: boolean;
    }
  | {
      kind: "failed";
      binding: DeliveryBinding;
      inboxId: string;
      message: string;
    };
/**
 * Escouade (#430) : dans combien de temps un message reçu regarde de nouveau si la conversation est
 * libre. Une attente, pas un essai : la file ne la compte pas (`uncounted`), et le message part au
 * plus quelques secondes après la fin du tour qui le retenait.
 */
export const WAIT_FOR_TURN_MS = 5_000;
/**
 * Escouade (#1034) : combien de tours de messages reçus un processus fait tourner à la fois, comme la
 * file des messages écrits dans le navigateur (`MAX_SERVER_TURNS`, `file-d-attente-serveur.ts`).
 */
export const MAX_INBOUND_TURNS = 4;
/** Twilio error 21610: the recipient has opted out, so Twilio refuses the send. */
const TWILIO_UNSUBSCRIBED = "21610";
export type DeliveryWorkKind =
  | "delivery.inbound"
  | "delivery.outbound"
  | "delivery.push-receipt";
export const DELIVERY_WORK_KINDS: DeliveryWorkKind[] = [
  "delivery.inbound",
  "delivery.outbound",
  "delivery.push-receipt",
];
type RouterStore = Pick<
  DeliveryStore,
  | "findBinding"
  | "binding"
  | "bindingsFor"
  | "bindingsByUse"
  | "checkInConversations"
  | "devices"
  | "device"
  | "removeDevice"
  | "offerInbox"
  | "inbox"
  | "setInbox"
  | "offerOutbox"
  | "outbox"
  | "startOutbox"
  | "setOutbox"
  | "offerReceipt"
  | "recordInbox"
  | "waitInbox"
  | "earlierWaiting"
  | "setSmsOptOut"
  | "botIdentity"
>;
export function createDeliveryRouter(deps: {
  store: RouterStore;
  queue: Pick<WorkQueue, "claim" | "renew" | "finish" | "release">;
  owner: string;
  authoriseScope(scope: DeliveryScope): Promise<boolean>;
  /**
   * The person's conversation with a Bot, as delivery addresses it, or null when they can no longer
   * reach either. A ping's push is filed under one of these.
   */
  scopeFor(
    ownerUserId: string,
    channelId: string,
    agentId: string,
  ): Promise<DeliveryScope | null>;
  runTurn(
    input: DeliveryScope & {
      runId: string;
      text: string;
      signal: AbortSignal;
      /** Where the person wrote: the native app, or a chat or text platform. */
      source: DeliveryInbox["source"];
    },
  ): Promise<{
    replyText: string;
    components?: DrawnComponent[];
    waiting?: boolean;
  }>;
  /**
   * Escouade (#430, spec 14 §6) : vrai quand un tour tourne dans ce fil, comme le lit la file des
   * messages écrits pendant un tour (`FileDAttente.working`) : une exécution de ce processus, ou
   * l'état « travaille » que la base garde pour chaque tour, entre deux exécutions d'un onglet et
   * sur les autres réplicas compris. Un message reçu attend alors la fin du tour. Exigée, pour que
   * le câblage ne puisse pas l'oublier.
   */
  threadBusy(threadId: string): Promise<boolean>;
  providers: {
    /** Slack and Teams both reach people through the OpenTag pairing's proactive delivery. */
    slack?: TextTransport;
    teams?: TextTransport;
    sms?: TextTransport;
    push?: ExpoPushTransport;
  };
  /** The person's routing by kind; defaults to the lifecycle lane's `resolveUpdateRoute`. */
  routeFor?(input: UpdateRouteInput): Promise<UpdateRoute>;
  /** Unused since Slack events feed `ingestSlackEvent` from the pairing route; kept for assembly. */
  notifyEvent?(event: {
    ownerUserId: string;
    source: "slack";
    externalId: string;
    type: string;
    payload: Record<string, unknown>;
  }): Promise<unknown>;
  audit?(event: {
    ownerUserId: string;
    channelId: string;
    id: string;
    kind: string;
    state: string;
  }): Promise<void>;
}) {
  const leaseMs = 60_000;
  /**
   * Bindings with a paired chat turn open in this process. An approval or question raised during
   * that turn is shown in the turn itself (an OpenTag card, or text), so it is collected here rather
   * than also sent as a second, proactive message to the same person.
   */
  const inline = new Map<string, InlineTurnExtras>();
  async function notify(
    scope: DeliveryScope,
    input: {
      id: string;
      text: string;
      kind: Exclude<DeliveryKind, "attention">;
      requestId?: string | null;
    },
    includeBindings = true,
  ) {
    if (!(await deps.authoriseScope(scope)))
      throw new DeliveryRefusedError("Conversation access has been revoked.");
    // Progress/decision/question routing and the per-Bot notification preference. Fails open.
    const route = await (deps.routeFor ?? resolveUpdateRoute)({
      ownerUserId: scope.ownerUserId,
      agentId: scope.agentId,
      kind: input.kind,
    });
    if (includeBindings)
      for (const binding of await deps.store.bindingsFor(scope)) {
        const open = inline.get(binding.id);
        if (open && input.kind === "approval" && input.requestId) {
          open.approvals.push(input.requestId);
          continue;
        }
        if (open && input.kind === "question") {
          open.questions.push({
            id: input.requestId ?? input.id,
            text: input.text,
          });
          continue;
        }
        // Teams is a chat surface like Slack; routing names chat transports as `slack` until the
        // lifecycle lane lists `teams` separately.
        if (
          !route.allows(
            binding.transport === "teams" ? "slack" : binding.transport,
          )
        )
          continue;
        await deps.store.offerOutbox({
          ...scope,
          dedupeKey: `${input.kind}:${input.id}:binding:${binding.id}`,
          bindingId: binding.id,
          deviceId: null,
          transport: binding.transport,
          text: input.text,
          kind: input.kind,
          requestId: input.requestId ?? null,
        });
      }
    if (route.allows("push"))
      for (const device of await deps.store.devices(scope.ownerUserId))
        await deps.store.offerOutbox({
          ...scope,
          dedupeKey: `${input.kind}:${input.id}:device:${device.id}`,
          bindingId: null,
          deviceId: device.id,
          transport: "push",
          text: input.text,
          kind: input.kind,
          requestId: input.requestId ?? null,
        });
  }
  /**
   * Offer one ping (proactive/ping.ts): once to each of the person's push devices, and one message
   * on each chat platform they use, into the account they used there last. That conversation's Bot
   * posts it, naming each item's Bot, and a reply there reaches that Bot as any reply does. A person
   * with no chat account connected gets the push, and the app lists the items either way. Their
   * routing for "Something needs you" picks the transports.
   *
   * AS THAT BOT, SO BY THAT BOT'S RULE. Whether an account may carry the message is the route that
   * conversation's Bot gets for its own updates, asked for `attention`: a Bot the person told to
   * notify them of nothing never posts one, and the next account they used on that platform carries
   * it instead. A platform left with none gets nothing; the push and the app still have it.
   *
   * SAFE TO OFFER AGAIN. A replica that stopped between writing a ping and marking it offered leaves
   * it to be offered again (`unoffered`). The keys are per platform and per device, not per account,
   * so a second offer sends nothing new even after the person has used another account since.
   */
  async function notifyAttention(ping: AttentionPing) {
    if (ping.items.length === 0) return;
    const routeFor = deps.routeFor ?? resolveUpdateRoute;
    const chosen = new Map<BindingTransport, DeliveryBinding>();
    for (const binding of await deps.store.bindingsByUse(ping.ownerUserId)) {
      if (chosen.has(binding.transport)) continue;
      const carrier = await routeFor({
        ownerUserId: ping.ownerUserId,
        agentId: binding.agentId,
        kind: "attention",
      });
      if (!carrier.allows(binding.transport)) continue;
      // An account whose conversation the person lost is passed over for the next one they used.
      if (!(await deps.authoriseScope(binding))) continue;
      chosen.set(binding.transport, binding);
    }
    for (const [transport, binding] of chosen)
      await deps.store.offerOutbox({
        ownerUserId: binding.ownerUserId,
        channelId: binding.channelId,
        agentId: binding.agentId,
        threadId: binding.threadId,
        dedupeKey: `attention:${ping.pingId}:${transport}`,
        bindingId: binding.id,
        deviceId: null,
        transport,
        text: ping.text,
        kind: "attention",
        requestId: null,
      });
    const route = await routeFor({
      ownerUserId: ping.ownerUserId,
      kind: "attention",
    });
    if (!route.allows("push")) return;
    const devices = await deps.store.devices(ping.ownerUserId);
    if (devices.length === 0) return;
    const scope = await pingScope(ping);
    if (!scope) return;
    for (const device of devices)
      await deps.store.offerOutbox({
        ...scope,
        dedupeKey: `attention:${ping.pingId}:device:${device.id}`,
        bindingId: null,
        deviceId: device.id,
        transport: "push",
        text: `${pingHeadline(ping.items.length)}\n${ping.pushBody}`,
        kind: "attention",
        requestId: null,
      });
  }
  /**
   * The conversation a ping's push is filed under: the check-in conversation of its newest item the
   * person can still reach, so the send is refused, as any is, once they can reach none of them.
   */
  async function pingScope(ping: AttentionPing) {
    const tried = new Set<string>();
    for (const { agentId, channelId } of await deps.store.checkInConversations(
      ping.ownerUserId,
      ping.items.map((item) => item.suggestionId),
    )) {
      const key = JSON.stringify([agentId, channelId]);
      if (tried.has(key)) continue;
      tried.add(key);
      const scope = await deps.scopeFor(ping.ownerUserId, channelId, agentId);
      if (scope) return scope;
    }
    return null;
  }
  async function receive(input: {
    source: "sms";
    realm: string;
    identity: string;
    address?: string;
    externalId: string;
    text: string;
    echo?: boolean;
  }) {
    if (input.echo) return { queued: false };
    const binding = await deps.store.findBinding(
      input.source,
      input.realm,
      input.identity,
      input.address,
    );
    if (!binding || !(await deps.authoriseScope(binding)))
      return { queued: false };
    // Opted out by STOP: their texts start no turns until they send START.
    if (binding.optedOutAt) return { queued: false };
    const result = await deps.store.offerInbox({
      ownerUserId: binding.ownerUserId,
      channelId: binding.channelId,
      agentId: binding.agentId,
      threadId: binding.threadId,
      bindingId: binding.id,
      source: input.source,
      realm: input.realm,
      externalId: input.externalId,
      text: input.text,
    });
    // The downstream event engine deduplicates independently: a provider retry can recover an
    // interrupted event insertion without re-running the conversational turn.
    return result;
  }
  /**
   * Escouade (#430, spec 14 §6) : ce message reçu attend son tour. Un tour tourne dans le fil
   * (`threadBusy`), ou un message reçu avant lui dans ce fil n'est pas encore parti
   * (`earlierWaiting`) : les messages d'une personne partent un par un, dans l'ordre d'arrivée.
   */
  async function waitsItsTurn(inboxId: string, threadId: string) {
    return (
      (await deps.threadBusy(threadId)) ||
      (await deps.store.earlierWaiting(inboxId))
    );
  }
  /**
   * Escouade (#430, spec 14 §6) : le message de Slack ou de Teams arrivé pendant un tour entre dans
   * la file des messages reçus (`waitInbox`), comme un SMS, et la personne en est prévenue tout de
   * suite. Il part dans un tour à lui quand la conversation est libre (`deliver`), et sa réponse
   * part par l'envoi après coup (`notify`), comme le relais qui revient vers une conversation
   * occupée attend puis réessaie (`agents/handoff-runner.ts`).
   */
  async function parked(
    binding: DeliveryBinding,
    inboxId: string,
  ): Promise<ConverseResult> {
    if (!(await deps.store.waitInbox(inboxId))) {
      const message =
        "The agent turn failed. Inspect the conversation before retrying.";
      await deps.store.setInbox(inboxId, "failed", message);
      return { kind: "failed", binding, inboxId, message };
    }
    const route = await (deps.routeFor ?? resolveUpdateRoute)({
      ownerUserId: binding.ownerUserId,
      agentId: binding.agentId,
      kind: "reply",
    });
    return {
      kind: "queued",
      binding,
      inboxId,
      replyHere:
        deps.providers[binding.transport] !== undefined &&
        route.allows(
          binding.transport === "teams" ? "slack" : binding.transport,
        ),
    };
  }
  /**
   * One paired Slack/Teams message, run now and answered in the same AG-UI stream.
   *
   * The same canonical turn as every other delivery (`runTurn`: the owner's selected Bot, in the
   * bound Intelligence thread, with learning, governance, approvals and audit), recorded in the
   * inbox for dedupe and visibility but not queued, since the caller is waiting for the answer.
   */
  async function converse(input: {
    transport: ChatTransport;
    realm: string;
    identity: string;
    externalId: string;
    text: string;
    signal: AbortSignal;
  }): Promise<ConverseResult> {
    const binding = await deps.store.findBinding(
      input.transport,
      input.realm,
      input.identity,
    );
    if (!binding || !(await deps.authoriseScope(binding)))
      return { kind: "unbound" };
    const scope = {
      ownerUserId: binding.ownerUserId,
      channelId: binding.channelId,
      agentId: binding.agentId,
      threadId: binding.threadId,
    };
    const row = await deps.store.recordInbox({
      ...scope,
      bindingId: binding.id,
      source: input.transport,
      realm: input.realm,
      externalId: input.externalId,
      text: input.text,
    });
    if (!row) return { kind: "duplicate", binding };
    // Escouade (#430, spec 14 §6) : pendant un tour, ou derrière un message qui attend déjà, il
    // attend son tour au lieu d'échouer sur le verrou de la conversation.
    if (await waitsItsTurn(row.id, scope.threadId))
      return parked(binding, row.id);
    // Slack responsibilities are fed by the pairing route through `ingestSlackEvent`, once per
    // event, so the turn itself does not also emit one.
    const extras: InlineTurnExtras = { approvals: [], questions: [] };
    // Escouade (#430) : un tour en direct déjà ouvert sur ce compte garde ses validations et ses
    // questions. Ce message-ci butera sur le verrou de ce tour, et attendra.
    if (!inline.has(binding.id)) inline.set(binding.id, extras);
    try {
      const result = await deps.runTurn({
        ...scope,
        runId: row.id,
        text: input.text,
        signal: input.signal,
        source: input.transport,
      });
      await deps.store.setInbox(row.id, "sent");
      await deps.audit?.({
        ...scope,
        id: row.id,
        kind: "inbound",
        state: "sent",
      });
      return {
        kind: extras.approvals.length || result.waiting ? "waiting" : "replied",
        binding,
        inboxId: row.id,
        replyText: result.replyText,
        ...(result.components?.length ? { components: result.components } : {}),
        extras,
      };
    } catch (error) {
      // Escouade (#430) : un tour a pris la conversation juste avant celui-ci, qui n'a pas tourné.
      if (isThreadBusy(error)) return parked(binding, row.id);
      // The governed turn stopped for a person: a durable approval or hand-off is now pending.
      const waiting = suspensionOf(error);
      if (waiting) {
        const pending = waiting.approvalId ?? waiting.requestId;
        if (
          waiting.kind === "approval" &&
          pending &&
          !extras.approvals.includes(pending)
        )
          extras.approvals.push(pending);
        await deps.store.setInbox(
          row.id,
          "accepted",
          "Waiting for a person's decision.",
        );
        return {
          kind: "waiting",
          binding,
          inboxId: row.id,
          replyText: "",
          extras,
          waiting,
        };
      }
      const message =
        error instanceof DeliveryRefusedError ||
        // Escouade (#69) : la phrase du budget de jetons, qui nomme le plafond.
        error instanceof TourRefuseParLeBudget
          ? error.message
          : "The agent turn failed. Inspect the conversation before retrying.";
      await deps.store.setInbox(row.id, "failed", message);
      await deps.audit?.({
        ...scope,
        id: row.id,
        kind: "inbound",
        state: "failed",
      });
      return { kind: "failed", binding, inboxId: row.id, message };
    } finally {
      if (inline.get(binding.id) === extras) inline.delete(binding.id);
    }
  }
  /**
   * Escouade (#430) : le tour d'un message de Slack ou de Teams qui avait attendu a échoué. La
   * personne avait lu que la réponse suivrait : elle lit, par le même envoi après coup, que son
   * message n'en a pas eu, ou la phrase du budget de jetons, qui nomme le plafond. Un envoi qui
   * échoue ici ne cache pas l'échec du tour.
   */
  async function tellUnanswered(
    row: DeliveryScope & { id: string },
    error: unknown,
  ) {
    try {
      const bot = await deps.store.botIdentity(row.agentId);
      await notify(row, {
        id: row.id,
        text:
          error instanceof TourRefuseParLeBudget
            ? error.message
            : `${bot?.name ?? "Votre collègue IA"} n'a pas pu répondre au message que vous lui aviez écrit pendant qu'il travaillait. Ouvrez la conversation dans ${productName()} avant de le renvoyer.`,
        kind: "reply",
      });
    } catch (notice) {
      console.error(
        JSON.stringify({
          type: "delivery-unanswered-notice-failed",
          id: row.id,
          errorType: notice instanceof Error ? notice.name : "UnknownError",
        }),
      );
    }
  }
  async function deliver(
    item: WorkItem,
    signal: AbortSignal,
    owns: () => Promise<boolean>,
  ) {
    if (!(await owns())) return;
    if (item.kind === "delivery.inbound") {
      const row = await deps.store.inbox(item.key);
      if (
        !row ||
        row.state === "sent" ||
        row.state === "accepted" ||
        row.state === "failed" ||
        row.state === "unknown"
      )
        return;
      if (row.state === "running") {
        await deps.store.setInbox(
          row.id,
          "unknown",
          "Previous agent turn stopped after execution began; inspect conversation before retrying.",
        );
        return;
      }
      if (!(await deps.authoriseScope(row))) {
        await deps.store.setInbox(
          row.id,
          "failed",
          "Conversation access has been revoked.",
        );
        return;
      }
      if (row.bindingId) {
        const binding = await deps.store.binding(row.bindingId);
        if (
          !binding?.enabled ||
          binding.ownerUserId !== row.ownerUserId ||
          binding.channelId !== row.channelId ||
          binding.agentId !== row.agentId ||
          binding.threadId !== row.threadId
        ) {
          await deps.store.setInbox(
            row.id,
            "failed",
            "The source connection changed or was disconnected.",
          );
          return;
        }
      }
      // Escouade (#430) : la conversation est à un autre tour, ou à un message arrivé avant
      // celui-ci. Il attend, sans compter d'essai, et regarde de nouveau un peu plus tard.
      if (await waitsItsTurn(row.id, row.threadId)) return "wait";
      await deps.store.setInbox(row.id, "running");
      try {
        const result = await deps.runTurn({
          ownerUserId: row.ownerUserId,
          channelId: row.channelId,
          agentId: row.agentId,
          threadId: row.threadId,
          runId: row.id,
          text: row.text,
          signal,
          source: row.source,
        });
        if (!(await owns())) return;
        if (result.replyText)
          await notify(row, {
            id: row.id,
            text: result.replyText,
            kind: "reply",
          });
        await deps.store.setInbox(row.id, "sent");
        await deps.audit?.({
          ownerUserId: row.ownerUserId,
          channelId: row.channelId,
          id: row.id,
          kind: "inbound",
          state: "sent",
        });
      } catch (error) {
        if (!(await owns())) return;
        // Escouade (#430) : refusé par le verrou, rien n'a tourné. Il attend de nouveau son tour.
        if (isThreadBusy(error)) {
          await deps.store.setInbox(row.id, "queued");
          return "wait";
        }
        // Escouade (#430) : arrêté pour la personne, le tour a eu lieu. La validation ou la question
        // lui est déjà envoyée (`notify`) ; ce n'est pas un échec, et rien ne repart.
        if (suspensionOf(error)) {
          await deps.store.setInbox(
            row.id,
            "accepted",
            "Waiting for a person's decision.",
          );
          return;
        }
        await deps.store.setInbox(
          row.id,
          "failed",
          error instanceof DeliveryRefusedError
            ? error.message
            : "The agent turn failed. Inspect the conversation before retrying.",
        );
        // Escouade (#430) : la personne de Slack ou de Teams attend une réponse qu'on lui a
        // annoncée ; elle apprend que son message n'en a pas eu. Un SMS n'en reçoit pas, comme avant.
        if (row.source === "slack" || row.source === "teams")
          await tellUnanswered(row, error);
        throw error;
      }
      return;
    }
    const current = await deps.store.outbox(item.key);
    if (!current) return;
    if (item.kind === "delivery.push-receipt") {
      if (
        current.transport !== "push" ||
        current.state !== "accepted" ||
        !current.providerId ||
        !deps.providers.push
      )
        return;
      const receipt = await deps.providers.push.receipt(current.providerId);
      if (!(await owns())) return;
      if (receipt.status === "pending") {
        await deps.store.setOutbox(
          current.id,
          "failed",
          "Expo did not provide a receipt after the receipt window.",
        );
        return;
      }
      await deps.store.setOutbox(
        current.id,
        receipt.status,
        receipt.error ?? null,
      );
      if (receipt.revokeDevice && current.deviceId)
        await deps.store.removeDevice(current.ownerUserId, current.deviceId);
      return;
    }
    if (current.state === "running") {
      await deps.store.setOutbox(
        current.id,
        "unknown",
        "Previous delivery stopped after sending began; inspect provider history before retrying.",
      );
      return;
    }
    if (current.state !== "queued") return;
    if (!(await deps.authoriseScope(current))) {
      await deps.store.setOutbox(
        current.id,
        "failed",
        "Conversation access has been revoked.",
      );
      return;
    }
    const row = await deps.store.startOutbox(current.id);
    if (!row || !(await owns())) return;
    try {
      let result: { id: string; status: "queued" | "sent" | "accepted" };
      if (row.transport === "push") {
        const device = row.deviceId
          ? await deps.store.device(row.deviceId)
          : null;
        if (
          !device?.enabled ||
          device.ownerUserId !== row.ownerUserId ||
          !deps.providers.push
        )
          throw new DeliveryRefusedError("Push device unavailable.");
        const [title, body] =
          row.kind === "attention"
            ? headedText(row.text)
            : [productName(), row.text];
        result = await deps.providers.push.send({
          token: device.token,
          title,
          body,
          channelId: row.channelId,
          kind: row.kind,
          requestId: row.requestId,
        });
      } else {
        const binding = row.bindingId
          ? await deps.store.binding(row.bindingId)
          : null;
        if (
          !binding?.enabled ||
          binding.ownerUserId !== row.ownerUserId ||
          binding.channelId !== row.channelId ||
          binding.agentId !== row.agentId ||
          binding.threadId !== row.threadId
        )
          throw new DeliveryRefusedError(
            "Connection unavailable or moved to another conversation.",
          );
        if (row.transport === "sms" && binding.optedOutAt) {
          if (!(await owns())) return;
          await deps.store.setOutbox(
            row.id,
            "opted_out",
            "The recipient replied STOP. Nothing was sent; they can reply START to resume.",
          );
          return;
        }
        const provider = deps.providers[row.transport];
        if (!provider) throw new DeliveryRefusedError("Provider unavailable.");
        const sender =
          row.transport === "sms"
            ? undefined
            : ((await deps.store.botIdentity(row.agentId)) ?? undefined);
        result = await provider.send({
          id: row.id,
          address: binding.address,
          text: row.text,
          transport: row.transport,
          ...(sender ? { sender } : {}),
        });
      }
      if (!(await owns())) return;
      await deps.store.setOutbox(
        row.id,
        result.status === "queued" ? "accepted" : result.status,
        null,
        result.id,
      );
      if (row.transport === "push") await deps.store.offerReceipt(row.id);
      await deps.audit?.({
        ownerUserId: row.ownerUserId,
        channelId: row.channelId,
        id: row.id,
        kind: row.transport,
        state: result.status,
      });
    } catch (error) {
      if (!(await owns())) return;
      if (
        error instanceof DeliveryProviderError &&
        error.provider === "Twilio" &&
        error.code === TWILIO_UNSUBSCRIBED
      ) {
        const binding = row.bindingId
          ? await deps.store.binding(row.bindingId)
          : null;
        if (binding) await smsOptOut(binding.realm, binding.identity, true);
        await deps.store.setOutbox(
          row.id,
          "opted_out",
          "Twilio reports this number opted out (21610). Nothing was sent.",
        );
        return;
      }
      await deps.store.setOutbox(
        row.id,
        error instanceof DeliveryProviderError && error.uncertain
          ? "unknown"
          : "failed",
        error instanceof DeliveryRefusedError ||
          error instanceof DeliveryProviderError
          ? error.message
          : "Provider delivery failed.",
      );
      if (
        error instanceof DeliveryProviderError &&
        error.code === "DeviceNotRegistered" &&
        row.deviceId
      )
        await deps.store.removeDevice(row.ownerUserId, row.deviceId);
      await deps.audit?.({
        ownerUserId: row.ownerUserId,
        channelId: row.channelId,
        id: row.id,
        kind: row.transport,
        state: "failed",
      });
    }
  }
  /** Twilio STOP/START for one number: record it on every binding for that number, and audit it. */
  async function smsOptOut(realm: string, identity: string, optedOut: boolean) {
    const rows = await deps.store.setSmsOptOut(realm, identity, optedOut);
    for (const row of rows)
      await deps.audit?.({
        ownerUserId: row.ownerUserId,
        channelId: row.channelId,
        id: row.id,
        kind: "sms_opt_out",
        state: optedOut ? "opted_out" : "opted_in",
      });
    return rows.length;
  }
  /** Un travail pris dans la file, tenu par son bail, jusqu'à sa clôture ou son retour en file. */
  async function work(kind: DeliveryWorkKind, item: WorkItem) {
    const controller = new AbortController();
    let lost = false;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: Promise<void> = Promise.resolve();
    const owns = async () => {
      if (lost) return false;
      const held = await deps.queue.renew({
        kind,
        key: item.key,
        owner: deps.owner,
        leaseMs,
      });
      if (!held) {
        lost = true;
        controller.abort();
      }
      return held;
    };
    const schedule = () => {
      timer = setTimeout(() => {
        heartbeat = (async () => {
          try {
            if ((await owns()) && !stopped) schedule();
          } catch {
            console.error(
              JSON.stringify({
                type: "delivery-lease-renewal-failed",
                kind,
                id: item.key,
              }),
            );
            lost = true;
            controller.abort();
          }
        })();
      }, leaseMs / 3);
      timer.unref?.();
    };
    schedule();
    try {
      const outcome = await deliver(item, controller.signal, owns);
      // Escouade (#430) : une attente rend le message à la file sans compter d'essai.
      if (!lost && outcome === "wait")
        await deps.queue.release({
          kind,
          key: item.key,
          owner: deps.owner,
          delayMs: WAIT_FOR_TURN_MS,
          uncounted: true,
          reason: "Waiting for the conversation's current turn to finish.",
        });
      else if (!lost)
        await deps.queue.finish({ kind, key: item.key, owner: deps.owner });
    } catch (error) {
      if (!lost)
        await deps.queue.release({
          kind,
          key: item.key,
          owner: deps.owner,
          delayMs: 60_000,
          reason:
            error instanceof DeliveryProviderError
              ? error.message
              : "Delivery processing failed.",
        });
      throw error;
    } finally {
      stopped = true;
      if (timer) clearTimeout(timer);
      await heartbeat;
    }
  }
  /** Escouade (#1034) : les messages reçus dont ce processus fait tourner le tour, par leur clé. */
  const inboundTurns = new Set<string>();
  return {
    receive,
    converse,
    notify,
    notifyAttention,
    smsOptOut,
    async receiveNative(
      scope: DeliveryScope,
      text: string,
      externalId: string,
    ) {
      if (!(await deps.authoriseScope(scope)))
        throw new DeliveryRefusedError("Conversation unavailable.");
      return deps.store.offerInbox({
        ...scope,
        bindingId: null,
        source: "native",
        realm: scope.ownerUserId,
        externalId,
        text,
      });
    },
    /** Un travail de cette file, pris et mené à son terme. */
    async sweep(kind: DeliveryWorkKind) {
      for (const item of await deps.queue.claim({
        kind,
        owner: deps.owner,
        leaseMs,
        limit: 1,
        // Escouade (#430) : le même plafond que lit `earlierWaiting`.
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
      }))
        await work(kind, item);
    },
    /**
     * Escouade (#1034) : lance les messages reçus qui sont dus, sans attendre la fin de leurs tours,
     * au plus {@link MAX_INBOUND_TURNS} à la fois dans ce processus : le tour d'une personne ne
     * retient plus les messages des autres. L'ordre dans une conversation ne vient pas d'ici : deux
     * messages du même fil pris ensemble se départagent dans `deliver` (`waitsItsTurn`), comme entre
     * deux réplicas. `failed` reçoit l'échec de chaque tour, que personne n'attend. Les passages ne
     * se chevauchent pas (`repeatAfterEach`).
     */
    async sweepInbound(failed: (error: unknown) => void) {
      const kind = "delivery.inbound";
      const free = MAX_INBOUND_TURNS - inboundTurns.size;
      if (free <= 0) return;
      for (const item of await deps.queue.claim({
        kind,
        owner: deps.owner,
        leaseMs,
        limit: free,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
      })) {
        /*
         * Un processus gelé plus longtemps que son bail retrouve ici un message dont il tient encore le
         * tour. Relancé, ce message serait lu coupé (« unknown »), et la réponse du tour en cours
         * perdue. Le reprendre a suffi : le bail est de nouveau le sien, et le tour continue.
         */
        if (inboundTurns.has(item.key)) continue;
        inboundTurns.add(item.key);
        void work(kind, item)
          .catch(failed)
          .finally(() => inboundTurns.delete(item.key));
      }
    },
  };
}
/**
 * What a governed turn that stopped for a person is waiting on, or null when it did not stop for one:
 * a durable approval or hand-off is now pending.
 */
function suspensionOf(
  error: unknown,
): { kind: string; requestId?: string; approvalId?: string } | null {
  return error instanceof Error &&
    error.name === "HeadlessToolSuspension" &&
    "waiting" in error &&
    error.waiting &&
    typeof error.waiting === "object"
    ? (error.waiting as {
        kind: string;
        requestId?: string;
        approvalId?: string;
      })
    : null;
}
/** A ping's push row: its title on the first line, its body after it. */
function headedText(text: string): [title: string, body: string] {
  const end = text.indexOf("\n");
  return end < 0 ? [text, ""] : [text.slice(0, end), text.slice(end + 1)];
}
export type DeliveryRouter = ReturnType<typeof createDeliveryRouter>;
