// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#506, spec 15 §3) : la ligne d'un collègue IA dans la barre de gauche, tous ses sujets
 * réunis.
 *
 * Son visage et son nom ; ce qu'il fait (il travaille si l'un de ses sujets travaille, il attend si
 * une validation attend dans l'un d'eux) ; le point des non-lus et l'heure du dernier message, tous
 * sujets confondus ; en seconde ligne, le titre du sujet en cours. Le serveur calcule tout cela
 * (`GET /api/channels/colleagues`).
 *
 * Le clic ouvre le sujet en cours, par l'adresse du collègue IA (`/bots/$agentId/conversation`, #505),
 * qui le relit sur le serveur au moment du clic. Le clic droit : Épingler, Nouveau sujet, Voir le
 * profil.
 */
import {
  IconMessagePlus,
  IconPin,
  IconPinnedOff,
  IconUser,
} from "@tabler/icons-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { memo, useState } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  etatDevantSaQuestion,
  useColleagueState,
} from "@/lib/agents/colleague-state";
import { setColleaguePinnedMutationOptions } from "@/lib/channels/mutations";
import type { ColleagueRow as ColleagueRowData } from "@/lib/channels/queries";
import { t } from "@/lib/i18n";
import { relativeTimeShort } from "@/lib/relative-time";
import type { MessageListEmphasis } from "@/lib/settings/message-list";
import { ChannelItemContent } from "./channel-item-content";

/**
 * Un sujet non lu ailleurs que dans la conversation à l'écran : celle qu'on lit ne porte pas le
 * point, comme dans la barre d'avant (`isUnread`).
 */
export function colleagueUnread(
  row: Pick<ColleagueRowData, "unread">,
  openChannelId: string | undefined,
): boolean {
  return row.unread.some((channelId) => channelId !== openChannelId);
}

/** La seconde ligne : le titre du sujet en cours, ou ce qui en tient lieu. */
export function colleagueSubjectLine(
  row: Pick<ColleagueRowData, "currentChannelId" | "title">,
): string {
  if (row.currentChannelId === null)
    return t("Aucun sujet pour l'instant", "No topic yet");
  return row.title ?? t("Sujet sans message", "Topic with no messages");
}

export const ColleagueRow = memo(function ColleagueRow({
  row,
  emphasis,
  open,
  asking = false,
}: {
  row: ColleagueRowData;
  emphasis: MessageListEmphasis;
  /** La conversation à l'écran est l'un de ses sujets. */
  open: boolean;
  /** Escouade (#960) : une question attend la réponse de la personne dans l'un de ses sujets. */
  asking?: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Un booléen, comme `isOpen` dans `Channel` : naviguer ne redessine que les lignes qui changent.
  const unread = useParams({
    strict: false,
    select: (params) =>
      colleagueUnread(row, (params as { channelId?: string }).channelId),
  });
  // Ce que dit le serveur, tous sujets confondus ; « a fini » après la relecture de la boîte.
  // Devant une question, au repos, comme dans la conversation (#960).
  const state = etatDevantSaQuestion(
    useColleagueState({ waiting: row.waiting, working: row.working }),
    asking,
  );
  const setPinned = useMutation(setColleaguePinnedMutationOptions(queryClient));
  /** Pourquoi l'épingle n'a pas pris, dit sur la ligne, comme `Channel`. */
  const [pinProblem, setPinProblem] = useState<string | null>(null);
  const line = colleagueSubjectLine(row);
  /*
   * Un collègue IA assigné reste en tête : son épingle ne se retire pas, le menu ne l'offre pas. Un
   * collègue IA supprimé, ou qu'on ne peut plus utiliser, ne s'épingle plus ; il se désépingle.
   */
  const pinOffered = !row.assigned && (row.active || row.pinned);

  const link = (
    <Link
      to="/bots/$agentId/conversation"
      params={{ agentId: row.agentId }}
      aria-current={open ? "page" : undefined}
      className={`flex flex-row py-2 px-2.5 gap-2 items-center w-full hover:bg-foreground/5 rounded-lg [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]${open ? " bg-foreground/5" : ""}`}
    >
      <ChannelItemContent
        participantIds={[row.agentId]}
        name={row.name}
        title={line}
        lastMessageAt={
          row.lastMessageAt ? relativeTimeShort(row.lastMessageAt) : undefined
        }
        emphasis={emphasis}
        busy={row.working}
        state={state}
        unread={unread}
        pinned={row.pinned}
      />
    </Link>
  );

  return (
    <>
      {pinOffered || row.active ? (
        <ContextMenu>
          <ContextMenuTrigger>{link}</ContextMenuTrigger>
          <ContextMenuContent>
            {pinOffered ? (
              <ContextMenuItem
                onClick={() => {
                  setPinProblem(null);
                  setPinned.mutate(
                    { agentId: row.agentId, pinned: !row.pinned },
                    { onError: (thrown) => setPinProblem(thrown.message) },
                  );
                }}
              >
                {row.pinned ? <IconPinnedOff /> : <IconPin />}
                {row.pinned ? t("Désépingler", "Unpin") : t("Épingler", "Pin")}
              </ContextMenuItem>
            ) : null}
            {row.active ? (
              <ContextMenuItem
                onClick={() =>
                  void navigate({
                    to: "/channel/new",
                    search: { agent: row.agentId },
                  })
                }
              >
                <IconMessagePlus />
                {t("Nouveau sujet", "New topic")}
              </ContextMenuItem>
            ) : null}
            {row.active ? (
              <ContextMenuItem
                onClick={() =>
                  void navigate({
                    to: "/bots/$agentId",
                    params: { agentId: row.agentId },
                  })
                }
              >
                <IconUser />
                {t("Voir le profil", "View profile")}
              </ContextMenuItem>
            ) : null}
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        link
      )}
      {pinProblem ? (
        <p className="px-2 pb-1 text-destructive text-xs" role="alert">
          {pinProblem}
        </p>
      ) : null}
    </>
  );
});
