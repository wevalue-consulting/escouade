// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { newlyWaiting, waitingKeys } from "@/lib/agents/colleague-state";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { approvalInboxOptions } from "@/lib/approvals";
import { t } from "@/lib/i18n";

/** Combien de temps la phrase reste dans la région, pour qu'une même phrase plus tard soit annoncée. */
const CLEAR_MS = 10_000;

/**
 * Escouade (#86, spec 07, §3) : l'annonce du passage d'un collègue IA à « attend votre validation ».
 *
 * Un changement de texte alternatif n'est pas lu par un lecteur d'écran : ce passage, et lui seul,
 * l'est aussi par cette région `aria-live` polie. UNE région pour toute l'application, montée une
 * fois dans `_app.tsx`, plutôt qu'une par avatar : la barre latérale et l'en-tête de la
 * conversation montrent la même tête, et l'annonceraient deux fois (Modern Web Guidance,
 * accessibilité : une seule région polie par page).
 *
 * Elle suit la même table que les têtes (`waitingKeys`) : une carte en attente de la boîte des
 * validations, pour un collègue et une conversation où il n'en avait pas. Ce qui attendait déjà au
 * premier chargement n'est pas un passage, et n'est pas annoncé.
 *
 * C'est elle qui relit la boîte toutes les 10 secondes pour la barre latérale et l'en-tête, qui la
 * lisent sans minuteur à eux.
 */
export function ColleagueAnnouncer({
  clearAfterMs = CLEAR_MS,
}: {
  clearAfterMs?: number;
}) {
  const keys = useQuery({
    ...approvalInboxOptions(),
    select: waitingKeys,
  }).data;
  const { data: agents } = useQuery(agentListQueryOptions());
  const seen = useRef<readonly string[] | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (keys === undefined) return;
    const before = seen.current;
    seen.current = keys;
    if (before === null) return;
    const bots = newlyWaiting(before, keys);
    if (bots.length === 0) return;
    setMessage(
      bots
        .map((botId) => {
          const name = agents?.find((agent) => agent.id === botId)?.name;
          return name
            ? t(
                `${name} attend votre validation.`,
                `${name} is waiting for your approval.`,
              )
            : t(
                "Un collègue IA attend votre validation.",
                "A Bot is waiting for your approval.",
              );
        })
        .join(" "),
    );
  }, [keys, agents]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), clearAfterMs);
    return () => clearTimeout(timer);
  }, [message, clearAfterMs]);
  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      className="sr-only"
      data-testid="colleague-announcer"
    >
      {message}
    </div>
  );
}
