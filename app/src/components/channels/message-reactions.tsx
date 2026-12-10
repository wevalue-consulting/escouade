// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { de } from "@openbot/shared/elision";
import {
  EMOJI_DE_REACTION,
  EMOJI_LU,
  type ReactionDuCollegue,
} from "@openbot/shared/reactions";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { BubbleReactions } from "@/components/ui/bubble";
import { channelReactionsQueryOptions } from "@/lib/channels/queries";
import { t } from "@/lib/i18n";

/**
 * Escouade (#428, #429, spec 14 §4) : ce que le collègue IA a fait d'un message de la personne, sous
 * sa bulle : 👀 quand il l'a lu entre deux pas, et la réaction qu'il y a posée (👍 « D'accord »,
 * ✅ « Fait », 🙏 « Merci », ⏳ « Je m'en occupe »).
 *
 * Chaque émoji est une image pour un lecteur d'écran, nommée par son libellé et son auteur :
 * « Lu par Démarches », « D'accord, réaction de Démarches ». Rien à cliquer : une personne lit les
 * réactions, elle n'en pose pas. Rien n'est annoncé quand une réaction arrive, comme pour 👀 : une
 * région annoncée à chaque pas du collègue IA ferait du bruit.
 */

/** Le libellé d'une réaction, dans la langue de l'interface. */
export function reactionWords(reaction: ReactionDuCollegue): string {
  switch (reaction) {
    case "ok":
      return t("D'accord", "Agreed");
    case "done":
      return t("Fait", "Done");
    case "thanks":
      return t("Merci", "Thanks");
    case "on_it":
      return t("Je m'en occupe", "On it");
  }
}

/** Ce que lit un lecteur d'écran : le libellé, puis l'auteur. */
export function reactionLabel(reaction: ReactionDuCollegue, by: string) {
  const words = reactionWords(reaction);
  return by
    ? t(`${words}, réaction ${de(by)}`, `${words}, reaction from ${by}`)
    : t(
        `${words}, réaction du collègue IA`,
        `${words}, reaction from the AI coworker`,
      );
}

function readLabel(by: string) {
  return by
    ? t(`Lu par ${by}`, `Read by ${by}`)
    : t("Lu par le collègue IA", "Read by the AI coworker");
}

/**
 * Sous la bulle d'un message de la personne. `readBy` : le collègue IA l'a lu entre deux pas, par son
 * nom ; `reaction` : celle qu'il y a posée, et `reactionBy`, son nom. Des chaînes, pour que la ligne
 * du fil reste mémoïsée. Rien quand il n'y a ni l'un ni l'autre.
 */
export function MessageMarks({
  readBy,
  reaction,
  reactionBy = "",
}: {
  readBy?: string | undefined;
  reaction?: ReactionDuCollegue | undefined;
  reactionBy?: string | undefined;
}) {
  if (readBy === undefined && reaction === undefined) return null;
  const read = readBy === undefined ? undefined : readLabel(readBy);
  const reacted =
    reaction === undefined ? undefined : reactionLabel(reaction, reactionBy);
  return (
    <BubbleReactions side="bottom" align="start">
      {read ? (
        <span role="img" aria-label={read} title={read}>
          {EMOJI_LU}
        </span>
      ) : null}
      {reaction && reacted ? (
        <span role="img" aria-label={reacted} title={reacted}>
          {EMOJI_DE_REACTION[reaction]}
        </span>
      ) : null}
    </BubbleReactions>
  );
}

const NO_REACTIONS: ReadonlyMap<string, ReactionDuCollegue> = new Map();

/**
 * Les réactions des collègues IA sur les messages de la personne dans cette conversation, par
 * identifiant de message. Relues quand une réaction est posée, sans recharger la page
 * (`use-channel-events.ts`). `enabled` : une conversation avec un collègue IA seul, la seule où il
 * en pose. Tant qu'elles ne sont pas lues, ou si la lecture échoue, aucune réaction : c'est un
 * complément du message, qui reste lisible sans elle.
 */
export function useMessageReactions(
  channelId: string,
  enabled: boolean,
): ReadonlyMap<string, ReactionDuCollegue> {
  const { data } = useQuery({
    ...channelReactionsQueryOptions(channelId),
    enabled,
  });
  return useMemo(
    () =>
      data && data.length > 0
        ? // Dans l'ordre où elles ont été posées : la plus récente l'emporte.
          new Map(data.map((row) => [row.messageId, row.reaction] as const))
        : NO_REACTIONS,
    [data],
  );
}
