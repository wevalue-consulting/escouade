// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { BaseEvent, Message } from "@ag-ui/client";
import { GRIST_UPDATE, GRIST_UPDATE_TOOL } from "@openbot/shared/grist-update";

// #1175 : seuls les détails de la boîte de validations sont soumis au
// contrôle des droits actuel. Le fil conserve la liaison avec la carte,
// jamais une deuxième copie publique des arguments ou du reçu.
export function estEcritureGrist(nom: unknown, reference?: string) {
  return (
    nom === GRIST_UPDATE_TOOL &&
    (reference === undefined || reference === GRIST_UPDATE)
  );
}

const MASQUE =
  "Détails Grist réservés à la carte de validation. Ne relance pas cet appel.";

function objet(valeur: unknown): valeur is Record<string, unknown> {
  return (
    typeof valeur === "object" && valeur !== null && !Array.isArray(valeur)
  );
}

// AG-UI emploie function.name, le format de lecture de CopilotKit
// emploie directement name et args. Les deux peuvent figurer dans l'état.
function nomAppel(appel: unknown): string {
  if (!objet(appel)) return "";
  const nom = objet(appel.function) ? appel.function.name : appel.name;
  return typeof nom === "string" ? nom : "";
}

/** Une projection par lecture, sans partager les identifiants entre deux fils. */
export function historiqueGrist(
  initial: readonly Message[] = [],
  appelAutorise?: string,
) {
  const appels = new Set<string>();
  const ouverts = new Set<string>();
  let fragment: string | undefined;

  function reperer(messages: readonly Message[]) {
    let occurrences = 0;
    for (const message of messages) {
      if (message?.role !== "assistant" || !Array.isArray(message.toolCalls))
        continue;
      for (const appel of message.toolCalls) {
        if (!estEcritureGrist(nomAppel(appel))) continue;
        if (appelAutorise && appel.id === appelAutorise && ++occurrences === 1)
          continue;
        appels.add(appel.id);
      }
    }
  }
  reperer(initial);

  function messages(source: Message[]): Message[] {
    if (!Array.isArray(source)) return source;
    reperer(source);
    if (!appels.size) return source;
    return source.map((message): Message => {
      if (message?.role === "tool" && appels.has(message.toolCallId))
        return {
          id: message.id,
          role: "tool",
          toolCallId: message.toolCallId,
          content: MASQUE,
        };
      if (
        message?.role !== "assistant" ||
        !Array.isArray(message.toolCalls) ||
        !message.toolCalls.some((c) => appels.has(c?.id))
      )
        return message;
      return {
        id: message.id,
        role: "assistant",
        ...(message.content !== undefined ? { content: message.content } : {}),
        toolCalls: message.toolCalls.map((c) =>
          appels.has(c?.id)
            ? {
                id: c.id,
                type: "function",
                function: { name: nomAppel(c), arguments: "{}" },
              }
            : c,
        ),
      };
    });
  }

  // Les mêmes messages apparaissent aussi dans les instantanés et dans
  // l'entrée d'un tour. Retirer les copies brutes du fournisseur.
  function instantane(value: unknown) {
    if (!objet(value) || !Array.isArray(value.messages)) return value;
    const lignes = messages(value.messages);
    if (lignes === value.messages) return value;
    const { rawEvent: _, ...reste } = value;
    return { ...reste, messages: lignes };
  }

  function evenement(source: BaseEvent): BaseEvent {
    const e = source as BaseEvent & Record<string, unknown>;
    const id = typeof e.toolCallId === "string" ? e.toolCallId : undefined;
    if (e.type === "TOOL_CALL_CHUNK" && (id || e.toolCallName)) fragment = id;
    if (id && estEcritureGrist(e.toolCallName)) appels.add(id);
    const cle = id ?? (e.type === "TOOL_CALL_CHUNK" ? fragment : undefined);
    if (cle && appels.has(cle) && e.type.startsWith("TOOL_CALL_")) {
      // Les fragments doivent donner un seul objet JSON, quel que soit
      // le nombre de morceaux livrés avant ou après compaction du flux.
      const publics = {
        type: e.type,
        ...(id !== undefined ? { toolCallId: id } : {}),
        ...(typeof e.toolCallName === "string"
          ? { toolCallName: e.toolCallName }
          : {}),
        ...(typeof e.parentMessageId === "string"
          ? { parentMessageId: e.parentMessageId }
          : {}),
        ...(typeof e.messageId === "string" ? { messageId: e.messageId } : {}),
      };
      if (e.type === "TOOL_CALL_START") ouverts.delete(cle);
      if (e.type === "TOOL_CALL_ARGS" || e.type === "TOOL_CALL_CHUNK") {
        const delta = ouverts.has(cle) ? " " : "{}";
        ouverts.add(cle);
        return { ...publics, delta } as BaseEvent;
      }
      if (e.type === "TOOL_CALL_RESULT")
        return { ...publics, content: MASQUE } as BaseEvent;
      return publics;
    }
    if (e.type === "MESSAGES_SNAPSHOT") return instantane(e) as BaseEvent;
    if (e.type === "RUN_STARTED" || e.type === "STATE_SNAPSHOT") {
      const champ = e.type === "RUN_STARTED" ? "input" : "snapshot";
      let resultat = instantane(e[champ]);
      if (
        e.type === "RUN_STARTED" &&
        objet(resultat) &&
        objet(resultat.state)
      ) {
        const state = instantane(resultat.state);
        if (state !== resultat.state) resultat = { ...resultat, state };
      }
      if (resultat !== e[champ]) {
        const { rawEvent: _, ...reste } = e;
        return { ...reste, [champ]: resultat };
      }
    }
    return source;
  }
  return { messages, evenement, instantane };
}

// Un nouveau tour renvoie la copie de lecture. Elle ne doit pas écraser
// les preuves du même appel dans l'instantané durable. Aucune réinjection
// de la version privée dans la requête du modèle ou la réponse HTTP.
export function conserverPreuvesGrist(base: Message[], suite: Message[]) {
  const appels = new Set<string>();
  for (const m of base)
    if (m?.role === "assistant" && Array.isArray(m.toolCalls))
      for (const c of m.toolCalls)
        if (estEcritureGrist(nomAppel(c))) appels.add(c.id);
  if (!appels.size) return suite;
  const parId = new Map(base.map((m) => [m.id, m]));
  return suite.map((m): Message => {
    const avant = parId.get(m.id);
    if (
      m.role === "tool" &&
      m.content === MASQUE &&
      avant?.role === "tool" &&
      avant.toolCallId === m.toolCallId &&
      appels.has(m.toolCallId)
    )
      return avant;
    if (
      m.role !== "assistant" ||
      avant?.role !== "assistant" ||
      !Array.isArray(m.toolCalls)
    )
      return m;
    return {
      ...m,
      toolCalls: m.toolCalls.map((c) => {
        if (!estEcritureGrist(nomAppel(c)) || c.function?.arguments !== "{}")
          return c;
        return (
          avant.toolCalls?.find(
            (a) => a?.id === c.id && nomAppel(a) === c.function.name,
          ) ?? c
        );
      }),
    };
  });
}
