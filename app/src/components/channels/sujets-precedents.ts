// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChannelSummary,
  currentSubjectQueryOptions,
  subjectListQueryOptions,
  subjectThreadQueryOptions,
} from "@/lib/channels/queries";
import { t } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { subjectTitle } from "./subjects-menu";
import type {
  SujetAffiche,
  SujetPrecedent,
  SujetsPrecedents,
} from "./sujet-separation";

/**
 * Escouade (#509, spec 15 §6) : les sujets au-dessus du sujet en cours, dans la conversation d'un
 * seul tenant avec un collègue IA. Rien quand la conversation à l'écran n'en est pas une.
 *
 * - **Seulement sous le sujet en cours.** C'est là que mène le collègue IA (la barre de gauche,
 *   « Écrire à <Nom> »), et là seulement que les sujets se suivent. Un sujet plus ancien, rouvert
 *   depuis sa séparation ou depuis **Sujets**, s'affiche seul, comme avant. Décidé une fois par
 *   ouverture, sur le sujet en cours relu par le serveur depuis l'ouverture
 *   (`GET /api/channels/current`) : les sujets ne paraissent ni ne disparaissent sous les yeux de la
 *   personne. Si le serveur ne répond pas, le sujet s'affiche seul.
 * - **Les autres sujets avec ce collègue IA seul, dans l'ordre de Sujets** : celui de leur dernière
 *   activité, la plus récente d'abord (`subjectListQueryOptions`, la même liste et la même lecture que
 *   le menu). Sans les tâches confiées, qui restent dans **Sujets** (spec 15, question 8). La date
 *   d'une séparation est cette dernière activité, comme dans **Sujets** : elle suit l'ordre.
 * - **Un sujet à la fois, quand la personne remonte** (`loadMore`, que le fil appelle quand elle
 *   arrive en haut). Rien n'est lu à l'ouverture. La page suivante de la liste n'est lue que quand
 *   celles déjà là n'ont plus de sujet à montrer.
 * - **Lu une fois.** Ce qu'un sujet précédent reçoit ensuite (une tâche programmée, un relais) paraît
 *   quand la personne rouvre la conversation, ou ce sujet : des lignes qui s'ajouteraient au milieu du
 *   fil déplaceraient ce qu'elle lit. Seul son titre suit un renommage.
 * - **Un sujet supprimé disparaît**, quand la liste relue ne l'a plus et qu'elle couvre assez de
 *   sujets pour l'avoir eu.
 */
export function useSujetsPrecedents({
  channelId,
  agentId,
  enabled,
  fallbackTitle,
}: {
  /** Le sujet à l'écran. */
  channelId: string;
  /** Son collègue IA. */
  agentId: string;
  /** La conversation est un sujet : ce collègue IA seul, hors tâche confiée (`isSubject`). */
  enabled: boolean;
  /** Le titre du sujet à l'écran, tant que la liste ne l'a pas. */
  fallbackTitle?: string | null;
}): SujetsPrecedents | undefined {
  const current = useQuery({
    ...currentSubjectQueryOptions(agentId),
    enabled,
  });
  /*
   * Une fois par ouverture, sur une lecture faite depuis cette ouverture : le cache peut tenir le
   * sujet en cours d'avant le premier envoi qui a créé celui-ci.
   */
  const [applies, setApplies] = useState<boolean | null>(null);
  const decided =
    current.isError ||
    (current.isFetchedAfterMount && current.data !== undefined);
  useEffect(() => {
    if (!enabled || applies !== null || !decided) return;
    setApplies(!current.isError && current.data === channelId);
  }, [enabled, applies, decided, current.isError, current.data, channelId]);

  /*
   * La liste que **Sujets** lit déjà, sous sa clé : pas relue pour autant à l'ouverture. Les
   * évènements du serveur la font relire quand elle change (`followSubjects`).
   */
  const list = useInfiniteQuery({
    ...subjectListQueryOptions(agentId),
    enabled: enabled && applies === true,
    refetchOnMount: false,
  });

  const [loaded, setLoaded] = useState<readonly SujetPrecedent[]>([]);
  const [state, setState] = useState<SujetsPrecedents["state"]>("idle");
  const [announcement, setAnnouncement] =
    useState<SujetsPrecedents["announcement"]>(null);

  /* Lus par `loadMore`, qui ne change pas d'identité d'un rendu à l'autre. */
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const listRef = useRef(list);
  listRef.current = list;
  const stateRef = useRef(state);
  stateRef.current = state;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Le premier sujet de la liste qui n'est ni à l'écran, ni une tâche confiée, ni déjà lu. */
  const nextOf = useCallback(
    (subjects: readonly ChannelSummary[] | undefined) => {
      const read = new Set(loadedRef.current.map((subject) => subject.id));
      return subjects?.find(
        (subject) =>
          subject.id !== channelId &&
          subject.task !== true &&
          !read.has(subject.id),
      );
    },
    [channelId],
  );

  const settle = useCallback((next: SujetsPrecedents["state"]) => {
    if (!mounted.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const loadMore = useCallback(() => {
    if (stateRef.current !== "idle") return;
    stateRef.current = "loading";
    setState("loading");
    void (async () => {
      try {
        let found = nextOf(listRef.current.data);
        let further = listRef.current.hasNextPage;
        while (!found && further) {
          const page = await listRef.current.fetchNextPage();
          if (page.isError) throw page.error;
          found = nextOf(page.data);
          further = page.hasNextPage;
        }
        if (!found) {
          settle("idle");
          return;
        }
        const subject = found;
        const stored = await queryClient.fetchQuery(
          subjectThreadQueryOptions({
            channelId: subject.id,
            threadId: subject.threadId,
            agentId,
          }),
        );
        if (!mounted.current) return;
        const title = subjectTitle(subject);
        setLoaded((before) => [
          ...before,
          {
            id: subject.id,
            title,
            at: subject.lastMessageAt ?? subject.createdAt,
            messages: stored.messages,
            unreadable: stored.unreadable,
          },
        ]);
        setAnnouncement((last) => ({
          id: (last?.id ?? 0) + 1,
          text: t(
            `Au-dessus, le sujet précédent : ${title}.`,
            `Above, the previous topic: ${title}.`,
          ),
        }));
        settle("idle");
      } catch {
        settle("error");
      }
    })();
  }, [agentId, nextOf, settle]);

  const retry = useCallback(() => {
    if (stateRef.current !== "error") return;
    stateRef.current = "idle";
    loadMore();
  }, [loadMore]);

  if (!enabled || applies === false) return undefined;
  // Une liste illisible dès la première lecture : le sujet s'affiche seul, comme avant.
  if (list.isError && list.data === undefined) return undefined;

  const subjects = list.data;
  const entry = subjects?.find((subject) => subject.id === channelId);
  const shownCurrent: SujetAffiche = {
    id: channelId,
    title: entry
      ? subjectTitle(entry)
      : fallbackTitle?.trim() ||
        t("Sujet sans message", "Topic with no messages"),
    at: entry ? (entry.lastMessageAt ?? entry.createdAt) : null,
  };
  if (applies === null || subjects === undefined) {
    return {
      current: shownCurrent,
      loaded: [],
      more: null,
      state,
      loadMore,
      retry,
      announcement,
    };
  }

  const byId = new Map(subjects.map((subject) => [subject.id, subject]));
  const last = subjects.at(-1);
  const lastAt = last
    ? Date.parse(last.lastMessageAt ?? last.createdAt)
    : Number.NaN;
  const shown: SujetPrecedent[] = [];
  for (const subject of loaded) {
    const live = byId.get(subject.id);
    if (live) {
      const title = subjectTitle(live);
      shown.push(title === subject.title ? subject : { ...subject, title });
      continue;
    }
    /*
     * Absent de la liste relue : supprimé, si la liste couvre assez de sujets pour l'avoir eu. Un
     * sujet ne fait que remonter dans la liste ; plus récent, quand il a été lu, que le dernier de la
     * liste, il y serait encore.
     */
    const deleted =
      !list.hasNextPage ||
      (Number.isFinite(lastAt) && Date.parse(subject.at ?? "") > lastAt);
    if (!deleted) shown.push(subject);
  }

  return {
    current: shownCurrent,
    loaded: shown,
    more: nextOf(subjects) !== undefined || list.hasNextPage === true,
    state,
    loadMore,
    retry,
    announcement,
  };
}
