// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconClock, IconTarget } from "@tabler/icons-react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { BoardRow } from "@/components/needs-you/board-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { failureCode } from "@/lib/client";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import {
  conversationName,
  conversationsWith,
} from "@/lib/routines/conversations";
import { NEW_CONVERSATION } from "@/lib/routines/form";
import {
  chooseConversationMutationOptions,
  type WorkInGroup,
} from "@/lib/routines/mutations";
import { openingOf } from "@/lib/voice/cut";
import { queryClient } from "@/query-client";

/*
 * Escouade (#1861) : UNE TÂCHE PROGRAMMÉE OU UN OBJECTIF QUI VISE UN GROUPE. Il ne s'exécute pas : le
 * groupe n'affiche pas ses réponses. La personne choisit où il publie, ici, depuis la page des tâches,
 * celle des objectifs et « Vous attendent ».
 */

/** Ce que la page dit d'un travail qui vise un groupe. */
export const GROUP_NOTICE: Record<WorkInGroup["kind"], string> = {
  routine: t(
    "Cette tâche vise un groupe, qui n'affiche pas ses réponses. Elle ne s'exécute pas tant que vous n'avez pas choisi où elle publie.",
    "This routine posts into a group, which doesn't show its replies. It won't run until you choose where it posts.",
  ),
  goal: t(
    "Cet objectif vise un groupe, qui n'affiche pas ses réponses. Il ne s'exécute pas tant que vous n'avez pas choisi où il publie.",
    "This goal posts into a group, which doesn't show its replies. It won't run until you choose where it posts.",
  ),
};

/** Le bouton, et le dialogue qu'il ouvre. */
export function ChooseConversationButton({ work }: { work: WorkInGroup }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        aria-label={t(
          `Choisir la conversation de « ${openingOf(work.name, 60)} »`,
          `Choose the conversation for "${openingOf(work.name, 60)}"`,
        )}
        onClick={() => setOpen(true)}
        size="sm"
        type="button"
      >
        {t("Choisir la conversation", "Choose conversation")}
      </Button>
      {open ? (
        <ChooseConversationDialog onClose={() => setOpen(false)} work={work} />
      ) : null}
    </>
  );
}

function ChooseConversationDialog({
  work,
  onClose,
}: {
  work: WorkInGroup;
  onClose: () => void;
}) {
  const id = useId();
  const channels = useInfiniteQuery(channelListQueryOptions());
  const choose = useMutation(chooseConversationMutationOptions(queryClient));
  const [channelId, setChannelId] = useState(NEW_CONVERSATION);
  const publier = (evenIfWaiting?: true) =>
    choose.mutate({ work, channelId, evenIfWaiting }, { onSuccess: onClose });
  const attendUneReponse =
    failureCode(choose.error) ===
    (work.kind === "goal" ? "goal.run_waiting" : "routine.run_waiting");
  const items: Record<string, string> = {
    [NEW_CONVERSATION]: t("Une nouvelle conversation", "A new conversation"),
    ...Object.fromEntries(
      conversationsWith(channels.data, work.agentId).map((channel) => [
        channel.id,
        conversationName(channel),
      ]),
    ),
  };
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      {/* Le fond appuyé des dialogues empilés : l'objectif a déjà le sien. */}
      <DialogContent overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-sm">
        <DialogHeader>
          <DialogTitle>
            {t("Choisir la conversation", "Choose conversation")}
          </DialogTitle>
          <DialogDescription>
            {t(
              `« ${openingOf(work.name, 60)} » publiera dans une conversation à vous seul avec ce collègue IA.`,
              `"${openingOf(work.name, 60)}" will post in a conversation with only you and this Bot.`,
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4">
          <Field>
            <FieldLabel htmlFor={id}>{t("Publie dans", "Posts in")}</FieldLabel>
            <FieldDescription>
              {channelId === NEW_CONVERSATION
                ? t(
                    `${PRODUCT} démarre une conversation à son nom.`,
                    `${PRODUCT} starts a conversation named after it.`,
                  )
                : t(
                    "Ce que vous avez déjà autorisé pour cette conversation y vaudra aussi.",
                    "What you already allowed for this conversation will count here too.",
                  )}
            </FieldDescription>
            <Select
              items={items}
              onValueChange={(value) =>
                setChannelId(String(value ?? NEW_CONVERSATION))
              }
              value={channelId}
            >
              <SelectTrigger className="w-full" id={id}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(items).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {choose.error ? (
            <p className="text-destructive text-sm" role="alert">
              {choose.error.message}
            </p>
          ) : null}
          {/* Une demande perdue ne retient pas la personne pour toujours. */}
          {attendUneReponse ? (
            <Button
              className="self-start"
              onClick={() => publier(true)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Publier ici quand même", "Post here anyway")}
            </Button>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={choose.isPending}
            onClick={() => publier()}
            size="sm"
            type="button"
          >
            {choose.isPending
              ? t("Enregistrement…", "Saving…")
              : t("Publier ici et activer", "Post here and turn on")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** La même demande, sur le tableau « Vous attendent ». */
export function WorkInGroupRow({ work }: { work: WorkInGroup }) {
  return (
    <BoardRow
      actions={<ChooseConversationButton work={work} />}
      detail={t(
        "Vise un groupe : ne s'exécute pas tant que vous n'avez pas choisi où publier.",
        "Posts into a group: it won't run until you choose where it posts.",
      )}
      icon={work.kind === "goal" ? <IconTarget /> : <IconClock />}
      meta={[
        work.kind === "goal"
          ? t("Objectif", "Goal")
          : t("Tâche programmée", "Routine"),
      ]}
      title={openingOf(work.name, 80)}
      waiting
    />
  );
}
