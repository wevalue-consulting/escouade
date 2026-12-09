// SPDX-License-Identifier: EUPL-1.2 AND MIT
// Copyright (c) 2026 WeValue Consulting
// Le code vient de `chat-transcript.tsx` d'OpenBot v1.0.3 (MIT, CopilotKit, voir
// LICENSES/MIT-OpenBot.txt), déplacé tel quel pour Escouade (#536) : la carte de validation, que le
// fil importe, lit la même garde sans importer le fil.

import { createContext, type RefObject, useContext, useState } from "react";

/**
 * Since when a row mounting now is arriving live, rather than having been there when the
 * conversation opened: null while it is not.
 *
 * A ref, not state: it is read once, at a row's first render, and setting it must not re-render
 * anything. `ArrivalsLive` provides a fresh one with the scroller, so it is null for the commit that
 * mounts the whole history and set to the time in the effect after it; every row mounted from then
 * on is something that arrived while the person was here. The time is for a row that can say when
 * what it shows happened (see `useArrivedLive`).
 */
export const ArrivalsLiveContext = createContext<RefObject<
  number | null
> | null>(null);

/**
 * Whether this row arrived while the conversation was open, decided once at its first render (see
 * `ArrivalsLiveContext`), so a reply streaming into it can never change the answer.
 *
 * `happenedAt` is for a row that is late rather than new: a voice chat from before the conversation
 * opened, when the voice service answered after the conversation was already showing. It mounts
 * among rows on screen but is history, and draws at rest.
 */
export function useArrivedLive(happenedAt?: string): boolean {
  const liveRef = useContext(ArrivalsLiveContext);
  const [live] = useState(() => {
    if (liveRef === null) return true;
    const since = liveRef.current;
    if (since === null) return false;
    return happenedAt === undefined || !(Date.parse(happenedAt) < since);
  });
  return live;
}
