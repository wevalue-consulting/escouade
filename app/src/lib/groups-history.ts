// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  queryOptions,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { channelReadDenied } from "@/lib/channels/queries";
import { failureCode, failureOf, tryClient } from "@/lib/client";
import {
  type GroupConversation,
  type GroupMessage,
  groupKeys,
} from "@/lib/groups";
import { t } from "@/lib/i18n";

/**
 * Escouade (#1927) : LE DÉBUT D'UN GROUPE. Le serveur rend les 200 dernières lignes, et les
 * précédentes par pages. La fenêtre des 200 dernières glisse à chaque relecture : ce qui en sort est
 * gardé ici (`kept`), devant elle, que la personne ait chargé du plus ancien ou non.
 *
 * GARDÉ PAR LA VUE, PAS PAR LE CACHE. Quitter le groupe, en être retiré ou se déconnecter défait la vue
 * ou vide la lecture, et les lignes gardées partent avec (#1276, #1098).
 */
export type GroupHistory = {
  /** Ce qui précède la fenêtre, sans trou jusqu'à elle. */
  kept: GroupMessage[];
  /** Les dernières lignes, telles que lues. */
  window: GroupMessage[];
  /** Il reste des lignes avant la première. */
  older: boolean;
};
type Page = Pick<GroupConversation, "messages" | "older">;

/** Le nombre de lignes d'une page du serveur (`GROUP_PAGE`, `server/src/channels/group.ts`). */
const PAGE = 200;
/** Le rythme de relecture d'une ligne gardée qui n'est pas finie : celui de la boîte des validations. */
const UNFINISHED_REREAD_MS = 10_000;

const allLines = ({ kept, window }: GroupHistory) => [...kept, ...window];

/** La fenêtre vient d'être relue. Sans ligne commune, le trou est inconnu : le plus ancien est jeté. */
export function followWindow(
  history: GroupHistory | null,
  page: Page | null | undefined,
): GroupHistory | null {
  if (!page) return null;
  const read = new Set(page.messages.map(({ id }) => id));
  const before = history ? allLines(history) : [];
  const joint = before.findIndex(({ id }) => read.has(id));
  const kept = page.older && joint > 0 ? before.slice(0, joint) : [];
  return {
    kept,
    window: page.messages,
    older: kept.length ? history?.older === true : page.older === true,
  };
}

/** Une page plus ancienne est arrivée, demandée depuis la ligne `before`. */
export function prependPage(
  history: GroupHistory | null,
  before: string,
  page: Page,
): GroupHistory | null {
  // La vue est repartie d'ailleurs entre-temps : cette page laisserait un trou.
  if (!history || allLines(history)[0]?.id !== before) return history;
  return {
    ...history,
    kept: [...page.messages, ...history.kept],
    older: page.older === true,
  };
}

/** Des lignes gardées ont été relues. */
export function refreshKept(
  history: GroupHistory | null,
  pages: readonly (Page | null | undefined)[],
): GroupHistory | null {
  const read = new Map(
    pages
      .flatMap((page) => page?.messages ?? [])
      .map((line) => [line.id, line]),
  );
  if (!history?.kept.some(({ id }) => read.has(id))) return history;
  return {
    ...history,
    kept: history.kept.map((line) => read.get(line.id) ?? line),
  };
}

/**
 * D'où relire les lignes gardées qui changeront encore : une réponse en cours, une validation
 * attendue. La fenêtre ne les relit plus, et « Réflexion » resterait à l'écran pour toujours.
 */
export function unfinishedMarks(history: GroupHistory | null): string[] {
  if (!history) return [];
  const lines = allLines(history);
  const marks: string[] = [];
  for (let index = history.kept.length - 1; index >= 0; index--) {
    const status = lines[index]?.status;
    const next = lines[index + 1];
    if (status === "completed" || status === "failed" || !next) continue;
    marks.push(next.id);
    // Cette page relit aussi les précédentes.
    index -= PAGE - 1;
  }
  return marks;
}

/**
 * Les lignes d'un groupe qui précèdent la ligne `before`, ou null si le groupe n'est plus lisible. Sous
 * la clé du groupe : ce qui le fait relire relit aussi les lignes gardées qui ne sont pas finies.
 */
export function olderGroupMessagesQueryOptions(
  channelId: string,
  before: string,
) {
  return queryOptions({
    queryKey: [...groupKeys.detail(channelId), "before", before] as const,
    // La vue garde les lignes. Le cache ne les garde pas après elle.
    gcTime: 0,
    queryFn: async (): Promise<Page | null> => {
      const response = await tryClient(
        `/api/groups/${encodeURIComponent(channelId)}?before=${encodeURIComponent(before)}`,
      );
      if (channelReadDenied(response)) return null;
      if (!response.ok)
        throw await failureOf(
          response,
          t(
            "Impossible de charger les messages plus anciens.",
            "Couldn't load older messages.",
          ),
        );
      return (await response.json()) as Page;
    },
  });
}

const pagesOf = (results: readonly { data?: Page | null | undefined }[]) =>
  results.map(({ data }) => data);

/** Ce que l'écran du groupe montre, et de quoi charger ce qui précède. */
export function useGroupHistory(
  channelId: string,
  data: GroupConversation | null | undefined,
) {
  const queryClient = useQueryClient();
  const [read, setRead] = useState(data);
  /*
   * Un réducteur, et non `useState` : React calcule d'avance l'effet d'un `setState`, et rejoue ce
   * résultat périmé par-dessus un changement fait pendant le rendu. La fenêtre lue se perdait ainsi.
   */
  const [state, setState] = useReducer(
    (
      current: GroupHistory | null,
      change: (current: GroupHistory | null) => GroupHistory | null,
    ) => change(current),
    data,
    (first) => followWindow(null, first),
  );
  let history = state;
  // Pendant le rendu, et non après : une ligne sortie de la fenêtre ne manque à aucune image.
  if (data !== read) {
    const followed = followWindow(state, data);
    history = followed;
    setRead(data);
    setState(() => followed);
  }
  const lines = useMemo(() => (history ? allLines(history) : []), [history]);
  const latest = useRef(history);
  useLayoutEffect(() => {
    latest.current = history;
  });

  const reread = () =>
    queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) });

  const pages = useQueries({
    queries: unfinishedMarks(history).map((mark) => ({
      ...olderGroupMessagesQueryOptions(channelId, mark),
      refetchInterval: UNFINISHED_REREAD_MS,
    })),
    combine: pagesOf,
  });
  useEffect(() => {
    setState((current) => refreshKept(current, pages));
    // L'accès est perdu : relu, le groupe le dit et masque tout.
    if (pages.includes(null))
      void queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
      });
  }, [pages, queryClient, channelId]);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Charge la page qui précède. `arriving` est appelé juste avant que ses lignes ne s'affichent. Rend
   * leur nombre, ou null si rien ne s'affiche. Un second appui pendant la lecture n'en lance pas une
   * autre : TanStack Query rend la même, et sa page n'est ajoutée qu'une fois (`prependPage`).
   */
  const load = async (arriving: () => void): Promise<number | null> => {
    const before = lines[0]?.id;
    if (before === undefined) return null;
    setLoading(true);
    setError(null);
    try {
      const page = await queryClient.fetchQuery(
        olderGroupMessagesQueryOptions(channelId, before),
      );
      if (page === null) {
        // L'accès est perdu : relu, le groupe le dit et masque tout.
        void reread();
        return null;
      }
      const shown = latest.current;
      if (prependPage(shown, before, page) === shown) return null;
      arriving();
      setState((current) => prependPage(current, before, page));
      return page.messages.length;
    } catch (failure) {
      // La ligne repère n'existe plus (le compte de son auteur a été supprimé) : repartir de la fin.
      if (failureCode(failure) === "group.line_unknown") {
        setState((current) => current && { ...current, kept: [], older: true });
        void reread();
      }
      setError(
        failure instanceof Error
          ? failure.message
          : t(
              "Impossible de charger les messages plus anciens.",
              "Couldn't load older messages.",
            ),
      );
      return null;
    } finally {
      setLoading(false);
    }
  };

  return { lines, older: history?.older === true, loading, error, load };
}
