// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  IconDots,
  IconList,
  IconMessagePlus,
  IconPencil,
  IconTrash,
} from "@tabler/icons-react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  hasUnseenActivity,
  isUnread,
} from "@/components/app-sidebar/app-sidebar";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { RenameConversationDialog } from "@/components/channels/rename-conversation-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { untitledLine } from "@/lib/channels/label";
import {
  type ChannelSummary,
  currentSubjectQueryOptions,
  subjectListQueryOptions,
} from "@/lib/channels/queries";
import { isSubject } from "@/lib/channels/sujet";
import { t } from "@/lib/i18n";
import { relativeTimeShort } from "@/lib/relative-time";

/**
 * Escouade (#505, spec 15 §2) : les deux boutons de l'en-tête d'une conversation avec un collègue IA.
 *
 * **Nouveau sujet** mène à `/channel/new?agent=<id>`, l'accueil d'un nouveau sujet (sa
 * présentation et ses amorces, #540) : le premier envoi crée le sujet, qui devient le sujet en
 * cours. Il n'est pas proposé pour un collègue IA supprimé, ou que la personne ne peut plus utiliser
 * (`offersNewSubject`). **Sujets** ouvre la liste de ses sujets.
 */
export function SubjectHeaderActions({
  agentId,
  channelId,
  newSubject,
}: {
  agentId: string;
  channelId: string;
  newSubject: boolean;
}) {
  return (
    <>
      {newSubject ? (
        <Button
          render={<Link search={{ agent: agentId }} to="/channel/new" />}
          size="sm"
          variant="ghost"
        >
          <IconMessagePlus data-icon="inline-start" />
          {t("Nouveau sujet", "New topic")}
        </Button>
      ) : null}
      <SubjectsMenu agentId={agentId} channelId={channelId} />
    </>
  );
}

/**
 * Ce que la liste écrit d'un sujet : son nom, ses premiers mots, ou qu'il n'a encore aucun message.
 * Pas « Nouveau sujet », le mot du bouton qui en ouvre un. Escouade (#509) : la séparation d'un
 * sujet dans la conversation d'un seul tenant l'écrit de même.
 */
export function subjectTitle(subject: ChannelSummary): string {
  return (
    subject.summary?.trim() ||
    untitledLine(subject) ||
    t("Sujet sans message", "Topic with no messages")
  );
}

/**
 * Escouade (#505, spec 15 §2) : **Sujets**, dans l'en-tête d'une conversation avec un collègue IA.
 *
 * La liste des sujets de la personne avec ce collègue IA seul, du plus récent au plus ancien, sans
 * les épinglés en tête : titre, date, point des non-lus. Le sujet en cours est marqué, et la
 * conversation d'une tâche confiée porte « Tâche confiée ». On y ouvre, renomme et supprime un sujet.
 *
 * Le bouton porte le point quand un autre sujet que celui à l'écran a un message non lu. Il le lit
 * sur les pages de la liste déjà chargées, que la WebSocket tient à jour : la première (50 sujets),
 * et celles qu'« Afficher plus » a ajoutées. Un non-lu sur une page pas encore chargée ne l'allume
 * pas.
 *
 * Un popover de liens et non un menu (Modern Web Guidance, `menu`) : on passe d'un sujet à l'autre
 * avec Tab, chaque sujet est un lien qui s'ouvre aussi dans un onglet, et chacun a son propre menu
 * pour Renommer et Supprimer. Échap ferme, et le focus revient au bouton (Base UI).
 */
export function SubjectsMenu({
  agentId,
  channelId,
}: {
  agentId: string;
  /** Le sujet à l'écran, qui ne compte pas pour le point du bouton. */
  channelId: string;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const subjects = useInfiniteQuery(subjectListQueryOptions(agentId));
  // Le sujet en cours, relu à chaque ouverture : un envoi l'a peut-être déplacé.
  const current = useQuery({
    ...currentSubjectQueryOptions(agentId),
    enabled: open,
  });
  const [renaming, setRenaming] = useState<ChannelSummary | null>(null);
  const [deleting, setDeleting] = useState<ChannelSummary | null>(null);
  const otherUnread = (subjects.data ?? []).some(
    (subject) => subject.id !== channelId && hasUnseenActivity(subject),
  );

  return (
    <>
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          render={
            <Button
              aria-label={
                otherUnread
                  ? t(
                      "Sujets, un autre sujet a un message non lu",
                      "Topics, another topic has an unread message",
                    )
                  : t("Sujets", "Topics")
              }
              data-unread={otherUnread ? "" : undefined}
              size="sm"
              variant="ghost"
            />
          }
        >
          <IconList data-icon="inline-start" />
          {t("Sujets", "Topics")}
          {otherUnread ? (
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full bg-primary"
              data-slot="subjects-unread"
            />
          ) : null}
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 gap-2 p-2">
          <PopoverHeader className="px-1.5 pt-1">
            <PopoverTitle>{t("Sujets", "Topics")}</PopoverTitle>
          </PopoverHeader>
          {subjects.isPending ? (
            <p className="px-1.5 py-1 text-muted-foreground" role="status">
              {t("Chargement…", "Loading…")}
            </p>
          ) : subjects.isError ? (
            <p className="px-1.5 py-1 text-destructive" role="alert">
              {subjects.error.message}
            </p>
          ) : subjects.data.length === 0 ? (
            <p className="px-1.5 py-1 text-muted-foreground">
              {t("Aucun sujet pour l'instant.", "No topics yet.")}
            </p>
          ) : (
            <ul className="flex max-h-96 flex-col gap-0.5 overflow-y-auto">
              {subjects.data.map((subject) => (
                <SubjectRow
                  current={current.data === subject.id}
                  key={subject.id}
                  onDelete={() => {
                    setOpen(false);
                    setDeleting(subject);
                  }}
                  onOpen={() => setOpen(false)}
                  onRename={() => {
                    setOpen(false);
                    setRenaming(subject);
                  }}
                  shown={subject.id === channelId}
                  subject={subject}
                  unread={isUnread(subject, channelId)}
                />
              ))}
            </ul>
          )}
          {subjects.hasNextPage ? (
            <Button
              disabled={subjects.isFetchingNextPage}
              onClick={() => void subjects.fetchNextPage()}
              size="sm"
              variant="ghost"
            >
              {subjects.isFetchingNextPage
                ? t("Chargement…", "Loading…")
                : t("Afficher plus", "Show more")}
            </Button>
          ) : null}
        </PopoverContent>
      </Popover>
      <RenameConversationDialog
        channelId={renaming?.id ?? ""}
        onOpenChange={(next) => {
          if (!next) setRenaming(null);
        }}
        open={renaming !== null}
        title={
          renaming ? (renaming.summary ?? untitledLine(renaming) ?? "") : ""
        }
      />
      <DeleteConversationDialog
        channelId={deleting?.id ?? ""}
        // Le sujet à l'écran : on le quitte d'abord, vers l'accueil, comme depuis le panneau.
        leave={
          deleting?.id === channelId ? () => navigate({ to: "/" }) : undefined
        }
        name={deleting ? subjectTitle(deleting) : ""}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        open={deleting !== null}
        subject={deleting ? isSubject(deleting) : false}
      />
    </>
  );
}

function SubjectRow({
  subject,
  current,
  shown,
  unread,
  onOpen,
  onRename,
  onDelete,
}: {
  subject: ChannelSummary;
  /** Le sujet en cours, celui où la personne a écrit en dernier. */
  current: boolean;
  /** Le sujet à l'écran. */
  shown: boolean;
  unread: boolean;
  onOpen: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const title = subjectTitle(subject);
  const when = relativeTimeShort(subject.lastMessageAt ?? subject.createdAt);
  const canRename = (subject.canRename ?? false) && !subject.readOnly;
  return (
    <li
      className="group/subject flex items-center gap-1 rounded-md hover:bg-foreground/5 data-shown:bg-foreground/5"
      data-current={current ? "" : undefined}
      data-shown={shown ? "" : undefined}
      data-subject={subject.id}
    >
      <Link
        aria-current={shown ? "page" : undefined}
        className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md px-1.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpen}
        params={{ channelId: subject.id }}
        to="/channel/$channelId"
      >
        <span className="flex items-center gap-1.5">
          <span
            className={`min-w-0 flex-1 truncate ${unread ? "font-semibold" : "font-medium"}`}
          >
            {title}
          </span>
          <span className="shrink-0 text-muted-foreground text-xs">{when}</span>
          {unread ? (
            <span className="size-2 shrink-0 rounded-full bg-primary">
              <span className="sr-only">{t("Non lu", "Unread")}</span>
            </span>
          ) : null}
        </span>
        {current || subject.task ? (
          <span className="flex flex-wrap gap-1 text-muted-foreground text-xs">
            {current ? (
              <span>{t("Sujet en cours", "Current topic")}</span>
            ) : null}
            {subject.task ? (
              <span>{t("Tâche confiée", "Delegated task")}</span>
            ) : null}
          </span>
        ) : null}
      </Link>
      {subject.readOnly ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t(
                  `Actions pour « ${title} »`,
                  `Actions for ${title}`,
                )}
                className="shrink-0"
                size="icon-xs"
                variant="ghost"
              />
            }
          >
            <IconDots />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto">
            {canRename ? (
              <DropdownMenuItem onClick={onRename}>
                <IconPencil />
                {isSubject(subject)
                  ? t("Renommer le sujet…", "Rename topic…")
                  : t("Renommer la conversation…", "Rename conversation…")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={onDelete} variant="destructive">
              <IconTrash />
              {isSubject(subject)
                ? t("Supprimer le sujet…", "Delete topic…")
                : t("Supprimer la conversation…", "Delete conversation…")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </li>
  );
}
