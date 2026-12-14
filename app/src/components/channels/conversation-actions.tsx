import { IconPin, IconPinnedOff, IconTrash } from "@tabler/icons-react";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  setChannelPinnedMutationOptions,
  setColleaguePinnedMutationOptions,
} from "@/lib/channels/mutations";
import {
  channelListQueryOptions,
  colleaguesQueryOptions,
} from "@/lib/channels/queries";
import { t } from "@/lib/i18n";
import { DeleteConversationDialog } from "./delete-conversation-dialog";

/**
 * Pin and Delete for the conversation that is open, in the Bot panel beside it.
 *
 * The same two actions as the sidebar row's right-click menu, which nobody finds without being told
 * it is there. Navigation is the caller's: `leave` takes the person off the conversation before it
 * is deleted from under them.
 *
 * Whether it is pinned comes from the sidebar's list, which is already loaded, because the
 * conversation's own read does not carry the member's pin. The list's first page always holds every
 * pinned conversation, so a conversation missing from the pages loaded so far is not pinned.
 *
 * Escouade (#506, question 6 de la spec 15) : les sujets ne s'épinglent plus. Dans la conversation
 * d'un collègue IA seul (`colleague`), Épingler épingle le collègue IA, et sa ligne de la barre dit
 * s'il l'est ; Désépingler retire son épingle et celles de ses sujets. Le bouton le nomme. Un collègue
 * IA assigné reste en tête : le bouton n'est pas proposé, ni pour épingler un collègue IA supprimé.
 */
export function ConversationActions({
  channelId,
  leave,
  name,
  subject = false,
  colleague,
}: {
  channelId: string;
  leave: () => Promise<unknown>;
  name: string;
  /**
   * Escouade (#505) : une conversation avec ce collègue IA seul, hors tâche confiée. Le panneau dit
   * alors « Ce sujet » et « Supprimer le sujet… ».
   */
  subject?: boolean;
  /**
   * Escouade (#506) : le collègue IA de cette conversation, quand il y est seul. `pinned` et
   * `assigned` viennent de son profil : un collègue IA masqué n'a pas de ligne dans la barre.
   */
  colleague?: {
    agentId: string;
    name: string;
    pinned?: boolean;
    assigned?: boolean;
  };
}) {
  const queryClient = useQueryClient();
  const channelPinned = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: colleague === undefined,
    select: (data) =>
      data.pages.some((page) =>
        page.channels.some(
          (channel) => channel.id === channelId && channel.pinned,
        ),
      ),
  }).data;
  const row = useQuery({
    ...colleaguesQueryOptions(),
    enabled: colleague !== undefined,
    select: (rows) => rows.find((each) => each.agentId === colleague?.agentId),
  });
  /*
   * Sans ligne, le collègue IA est masqué : son profil dit s'il est épinglé, et le bouton attend
   * qu'il soit lu. Il s'épingle ou se désépingle, et reste masqué.
   */
  const pinned = colleague
    ? row.isSuccess
      ? (row.data?.pinned ?? colleague.pinned)
      : undefined
    : channelPinned;
  const pinOffered =
    colleague === undefined ||
    (row.data === undefined
      ? colleague.assigned !== true
      : !row.data.assigned && (row.data.active || row.data.pinned));
  const setChannelPinned = useMutation(
    setChannelPinnedMutationOptions(queryClient),
  );
  const setColleaguePinned = useMutation(
    setColleaguePinnedMutationOptions(queryClient),
  );
  const setPinned = colleague ? setColleaguePinned : setChannelPinned;
  const [confirming, setConfirming] = useState(false);
  const pinLabel = colleague
    ? pinned
      ? t(`Désépingler ${colleague.name}`, `Unpin ${colleague.name}`)
      : t(`Épingler ${colleague.name}`, `Pin ${colleague.name}`)
    : pinned
      ? t("Désépingler la conversation", "Unpin conversation")
      : t("Épingler la conversation", "Pin conversation");

  return (
    <section className="grid gap-2">
      {/* Headed like the profile's own sections, so it reads as about the conversation, not the Bot. */}
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {subject
          ? t("Ce sujet", "This topic")
          : t("Cette conversation", "This conversation")}
      </h2>
      <div className="flex flex-col gap-2">
        {/*
         * The heading names the conversation, so the labels drop it; screen readers still hear it.
         * Escouade (#506) : sauf l'épingle d'un collègue IA, qui dit son nom à l'écran aussi.
         */}
        {pinOffered ? (
          <Button
            aria-label={pinLabel}
            className="w-full text-sm!"
            disabled={pinned === undefined || setPinned.isPending}
            onClick={() =>
              colleague
                ? setColleaguePinned.mutate({
                    agentId: colleague.agentId,
                    pinned: !pinned,
                  })
                : setChannelPinned.mutate({ channelId, pinned: !pinned })
            }
            variant="outline"
          >
            {pinned ? <IconPinnedOff /> : <IconPin />}
            {colleague
              ? pinLabel
              : pinned
                ? t("Désépingler", "Unpin")
                : t("Épingler", "Pin")}
          </Button>
        ) : null}
        <Button
          aria-label={
            subject
              ? t("Supprimer le sujet…", "Delete topic…")
              : t("Supprimer la conversation…", "Delete conversation…")
          }
          className="w-full text-sm!"
          onClick={() => setConfirming(true)}
          variant="destructive"
        >
          <IconTrash />
          {t("Supprimer…", "Delete…")}
        </Button>
      </div>
      {/* No toast in this app: why a pin did not take is said where it was asked for. */}
      {setPinned.error ? (
        <p className="text-destructive text-xs" role="alert">
          {setPinned.error.message}
        </p>
      ) : null}
      <DeleteConversationDialog
        channelId={channelId}
        leave={leave}
        name={name}
        onOpenChange={setConfirming}
        open={confirming}
        subject={subject}
      />
    </section>
  );
}
