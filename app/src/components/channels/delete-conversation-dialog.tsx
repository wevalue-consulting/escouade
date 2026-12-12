import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deleteChannelMutationOptions } from "@/lib/channels/mutations";
import { leftWithoutCancellation } from "@/lib/draft-navigation";
import { t } from "@/lib/i18n";

/**
 * Confirms deleting a conversation, naming it, and deletes it.
 *
 * Shared by the sidebar row's menu and the Bot panel beside an open conversation, so both ask the
 * same question and fail the same way. `leave` runs before the delete when the conversation is the
 * one on screen: the roster invalidates the moment the delete lands, and whatever drew this dialog
 * can unmount while the rest of the work is still owed, leaving somebody looking at a conversation
 * that no longer exists. Leaving first is safe in the other direction: a refused delete puts them on
 * the roster with the conversation still in it, and the dialog says why.
 */
export function DeleteConversationDialog({
  channelId,
  leave,
  name,
  onOpenChange,
  open,
  subject = false,
}: {
  channelId: string;
  /** Navigates away from the conversation. Only passed where it is the one on screen. */
  leave?: () => Promise<unknown>;
  name: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  /**
   * Escouade (#505) : un sujet, la conversation de la personne avec ce collègue IA seul. Il n'a
   * qu'une personne : la boîte ne parle pas des participants.
   */
  subject?: boolean;
}) {
  const queryClient = useQueryClient();
  const deleteChannel = useMutation(deleteChannelMutationOptions(queryClient));
  const { reset } = deleteChannel;

  // A refusal from a previous attempt is not news about this one.
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);

  const pending = useRef<symbol | null>(null);
  const close = (next: boolean) => {
    if (!next) pending.current = null;
    onOpenChange(next);
  };
  const confirm = async () => {
    const attempt = Symbol();
    pending.current = attempt;
    const session = outboxSession();
    if (leave && !(await leftWithoutCancellation(leave))) return;
    if (pending.current !== attempt || session !== outboxSession()) return;
    try {
      await deleteChannel.mutateAsync(channelId);
    } catch {
      // The error is on the mutation and rendered below; leaving it open says "not done".
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t(`Supprimer « ${name} » ?`, `Delete ${name}?`)}
          </DialogTitle>
          <DialogDescription>
            {subject
              ? t(
                  "Il disparaît de vos sujets, avec ses messages.",
                  "It disappears from your topics, with its messages.",
                )
              : t(
                  "Elle disparaît pour tous les participants à la conversation.",
                  "It disappears for everyone in the conversation.",
                )}
          </DialogDescription>
        </DialogHeader>
        {deleteChannel.error ? (
          <p className="text-destructive text-sm">
            {deleteChannel.error.message}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={() => close(false)} size="sm" variant="ghost">
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={deleteChannel.isPending}
            onClick={() => {
              void confirm();
            }}
            size="sm"
            variant="destructive"
          >
            {deleteChannel.isPending
              ? t("Suppression…", "Deleting…")
              : t("Supprimer", "Delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
