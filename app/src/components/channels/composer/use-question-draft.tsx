// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { isSegmentsEmpty, type Segment } from "prompt-area/helpers";
import { type SetStateAction, useCallback, useState } from "react";
import { t } from "@/lib/i18n";
import { toDraft } from "./draft";

const empty: Segment[] = [];

/**
 * #1125 : les brouillons survivent au remplacement de l'éditeur. Une restitution
 * asynchrone doit écrire dans le brouillon de départ, même après une autre
 * saisie. Les mots restent dans cette vue seule, sans stockage navigateur.
 */
export function useQuestionDraft(
  questionId: string | undefined,
  initial: () => Segment[],
) {
  const [drafts, setDrafts] = useState(() => {
    const drafts = new Map<string | undefined, Segment[]>();
    const value = initial();
    if (value.length) drafts.set(undefined, value);
    return drafts;
  });
  /** Dans le brouillon nommé, `undefined` compris : celui qui ne répond à aucune question. */
  const setDraftOf = useCallback(
    (id: string | undefined, change: SetStateAction<Segment[]>) => {
      setDrafts((current) => {
        const previous = current.get(id) ?? empty;
        const value = typeof change === "function" ? change(previous) : change;
        if (previous === value) return current;
        const next = new Map(current);
        if (value.length) next.set(id, value);
        else next.delete(id);
        return next;
      });
    },
    [],
  );
  const setValue = useCallback(
    (change: SetStateAction<Segment[]>, id = questionId) =>
      setDraftOf(id, change),
    [questionId, setDraftOf],
  );
  const others = [...drafts].filter(
    ([id, value]) => id !== questionId && !isSegmentsEmpty(value),
  );
  return {
    value: drafts.get(questionId) ?? empty,
    setValue,
    setDraftOf,
    aside: others.length ? (
      <details className="pb-2 text-sm">
        <summary className="cursor-pointer">
          {t(
            "La question a changé. Voir le texte mis de côté",
            "The question changed. View unsent text",
          )}
        </summary>
        <div className="max-h-32 overflow-y-auto">
          {others.map(([id, value]) => (
            <p className="whitespace-pre-wrap break-words" key={id ?? ""}>
              {toDraft(value).text}
            </p>
          ))}
        </div>
        <button
          type="button"
          className="underline"
          onClick={() => {
            setDrafts((current) => {
              const next = new Map(current);
              for (const [id] of others) next.delete(id);
              return next;
            });
          }}
        >
          {t("Effacer le texte mis de côté", "Discard unsent text")}
        </button>
      </details>
    ) : null,
  };
}
