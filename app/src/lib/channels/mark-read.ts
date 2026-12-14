import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { hasUnseenActivity } from "@/components/app-sidebar/app-sidebar";
import { markChannelReadMutationOptions } from "./mutations";
import {
  type ChannelSummary,
  channelListQueryOptions,
  subjectListQueryOptions,
} from "./queries";

/**
 * Opening a conversation marks it read; a Bot replying while it is open marks it read again. Used by
 * every screen that shows one conversation, one Bot or several.
 *
 * Read off the roster the sidebar renders, since the socket keeps its lastMessageAt live: it is the
 * one honest source for "has something new been said". Keyed on primitives, deliberately: the
 * optimistic patch changes the row OBJECT without changing these values, so an object dependency
 * would re-fire on its own write — and with lastMessageAt ahead of this browser's clock, loop.
 *
 * Escouade (#505) : avec `agentId`, la conversation d'un collègue IA seul est aussi lue dans la liste
 * de ses sujets, celle de **Sujets** (même clé, rien n'est demandé de plus). Un sujet ouvert depuis
 * Sujets n'est pas forcément dans les pages chargées de la barre : il est marqué lu quand même, et
 * le point de Sujets s'éteint.
 */
export function useMarkOpenChannelRead(channelId: string, agentId?: string) {
  const queryClient = useQueryClient();
  const markRead = useMutation(markChannelReadMutationOptions(queryClient));
  const roster = useInfiniteQuery(channelListQueryOptions());
  const subjects = useInfiniteQuery({
    ...subjectListQueryOptions(agentId ?? ""),
    enabled: agentId !== undefined,
  });
  const unseen =
    unseenIn(roster.data, channelId) || unseenIn(subjects.data, channelId);
  const markReadMutate = markRead.mutate;
  useEffect(() => {
    if (unseen) markReadMutate(channelId);
  }, [channelId, unseen, markReadMutate]);
}

function unseenIn(
  rows: ChannelSummary[] | undefined,
  channelId: string,
): boolean {
  const summary = rows?.find((row) => row.id === channelId);
  return summary !== undefined && hasUnseenActivity(summary);
}
