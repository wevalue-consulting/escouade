import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { channelKeys } from "@/lib/channels/queries";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import { responsibilityKeys } from "@/lib/responsibilities";
import { NEW_CONVERSATION } from "./form";
import { routineKeys } from "./queries";

/**
 * Writes against a person's own standing instructions.
 *
 * Create is here, through the same store call a Bot's `create_routine` makes; there is no edit but
 * the conversation it posts in (Escouade, #1861).
 * Changing a routine is conversational, through the `RoutineTools` a Bot calls mid-chat. See
 * `server/src/routines/routes.ts` for the full reasoning.
 */

const FALLBACK = t(
  "Cette tâche programmée n'a pas pu être modifiée.",
  "That routine could not be changed.",
);

function invalidateRoutines(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: routineKeys.all });
}

/** What `POST /api/routines` accepts. The owner is whoever is signed in, never a field. */
export type RoutineInput = {
  agentId: string;
  instruction: string;
  title?: string;
  /** Five cron fields, built by `cronFrom` in `form.ts`. */
  cron: string;
  timezone: string;
  /** A conversation the person and the Bot share, or `NEW_CONVERSATION` to start one for it. */
  channelId: string;
};

/**
 * What posts in a conversation, with the conversation the person picked for it.
 *
 * With `NEW_CONVERSATION`, the conversation it posts in is started first, as the person and the
 * Bot, and named after the work so the sidebar says what it is for. Work the server then refuses
 * takes that conversation back with it: an empty conversation nobody asked for is not what a refused
 * form should leave behind.
 *
 * Escouade (#505) : elle est créée sans `writing`, car la personne n'y écrit pas : elle ne devient pas
 * son sujet en cours avec ce collègue IA, et celui où elle écrivait le reste.
 */
async function inConversation<T>(
  work: { agentId: string; channelId: string; name: string },
  post: (channelId: string) => Promise<T>,
): Promise<T> {
  if (work.channelId !== NEW_CONVERSATION) return await post(work.channelId);
  const response = await client("/api/channels", {
    method: "POST",
    body: { agentIds: [work.agentId] },
    fallback: t(
      "Impossible de démarrer une conversation.",
      "Couldn't start a conversation.",
    ),
  });
  const started = ((await response.json()) as { channel: { id: string } })
    .channel.id;
  // Best effort: a conversation that keeps its default name still works.
  await client(`/api/channels/${started}/title`, {
    method: "PUT",
    body: { title: Array.from(work.name.trim()).slice(0, 60).join("") },
    fallback: t(
      "Impossible de nommer la conversation.",
      "Couldn't name the conversation.",
    ),
  }).catch(() => undefined);
  try {
    return await post(started);
  } catch (error) {
    await client(`/api/channels/${started}`, {
      method: "DELETE",
      fallback: t(
        "Impossible de supprimer la conversation.",
        "Couldn't remove the conversation.",
      ),
    }).catch(() => undefined);
    throw error;
  }
}

/** New routine. */
export function createRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (input: RoutineInput): Promise<{ id: string }> =>
      inConversation(
        { ...input, name: input.title?.trim() || input.instruction },
        (channelId) =>
          client<{ id: string }>("/api/routines", "routine", {
            method: "POST",
            body: { ...input, channelId },
            fallback: t(
              "Impossible de programmer cette tâche. Réessayez.",
              "Couldn't set up that routine. Try again.",
            ),
          }),
      ),
    onSuccess: () =>
      Promise.all([
        invalidateRoutines(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]),
  });
}

/** Escouade (#1861) : une tâche programmée ou un objectif qui vise un groupe. */
export type WorkInGroup = {
  kind: "routine" | "goal";
  id: string;
  agentId: string;
  /** Son nom, que porte la conversation ouverte pour lui. */
  name: string;
};

/** Escouade (#1861) : où ce travail publie désormais, et il repart. */
export function chooseConversationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      work,
      channelId,
      evenIfWaiting,
    }: {
      work: WorkInGroup;
      channelId: string;
      /** Même si une exécution attend encore sa réponse : la personne vient de lire ce que cela fait. */
      evenIfWaiting?: true;
    }) =>
      inConversation({ ...work, channelId }, (chosen) =>
        client(
          `/api/${work.kind === "goal" ? "responsibilities" : "routines"}/${encodeURIComponent(work.id)}/conversation`,
          {
            method: "PUT",
            body: { channelId: chosen, evenIfWaiting },
            fallback: t(
              "La conversation n'a pas pu être changée. Réessayez.",
              "Couldn't change the conversation. Try again.",
            ),
          },
        ),
      ),
    onSuccess: () =>
      Promise.all([
        invalidateRoutines(queryClient),
        queryClient.invalidateQueries({ queryKey: responsibilityKeys.all }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      ]),
  });
}

/** Switch one routine on or off. Immediate; there is no save. */
export function setRoutineEnabledMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: { id: string; enabled: boolean }) =>
      client(`/api/routines/${encodeURIComponent(variables.id)}/enabled`, {
        method: "PUT",
        body: { enabled: variables.enabled },
        fallback: FALLBACK,
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}

export function deleteRoutineMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (id: string) =>
      client(`/api/routines/${encodeURIComponent(id)}`, {
        method: "DELETE",
        fallback: FALLBACK,
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}

/**
 * Run now — the Test button. This DOES REAL WORK: the Bot carries out the instruction in the
 * routine's channel exactly as a scheduled firing would. Refused for a paused routine.
 */
export function runRoutineNowMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (id: string) =>
      client(`/api/routines/${encodeURIComponent(id)}/run`, {
        method: "POST",
        fallback: t(
          "Cette tâche programmée n'a pas pu être lancée.",
          "That routine could not be started.",
        ),
      }),
    onSuccess: () => invalidateRoutines(queryClient),
  });
}
