// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { ApprovalInboxData } from "@/lib/approvals";
import {
  newlyWaiting,
  waitingKey,
  waitingKeys,
} from "@/lib/agents/colleague-state";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { approvalInboxOptions } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { approvalPhrase } from "@/lib/i18n/tool-words";

/** Combien de temps la phrase reste dans la région avant qu'elle ne se vide. */
const CLEAR_MS = 10_000;

/** Une phrase à annoncer, et son numéro : une même phrase redite est un nouveau nœud, donc relue. */
type Announcement = { text: string; id: number };

/** Ce que l'annonce lit de la boîte : qui attend, et ce que demande sa première carte. */
function enAttente(inbox: ApprovalInboxData) {
  const actions: Record<string, string> = {};
  for (const { status, action } of inbox.requests) {
    if (status !== "pending") continue;
    actions[waitingKey(action.threadId, action.botId)] ??=
      approvalPhrase(action);
  }
  return { keys: waitingKeys(inbox), actions };
}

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
 * Escouade (#2127) : l'action d'abord, puis qui l'attend. Les boutons suivent, au clavier. Le titre est
 * celui de la carte, déjà masqué comme elle.
 *
 * C'est elle qui relit la boîte toutes les 10 secondes pour la barre latérale et l'en-tête, qui la
 * lisent sans minuteur à eux.
 */
export function ColleagueAnnouncer({
  clearAfterMs = CLEAR_MS,
}: {
  clearAfterMs?: number;
}) {
  const attente = useQuery({
    ...approvalInboxOptions(),
    select: enAttente,
  }).data;
  const { data: agents } = useQuery(agentListQueryOptions());
  const seen = useRef<readonly string[] | null>(null);
  const [message, setMessage] = useState<Announcement | null>(null);
  useEffect(() => {
    if (attente === undefined) return;
    const { keys, actions } = attente;
    const before = seen.current;
    seen.current = keys;
    if (before === null) return;
    const bots = newlyWaiting(before, keys);
    if (bots.length === 0) return;
    const text = bots
      .map((botId) => {
        const nouvelle = keys.find(
          (key) => !before.includes(key) && key.endsWith(waitingKey("", botId)),
        );
        const action = nouvelle ? actions[nouvelle] : undefined;
        const name = agents?.find((agent) => agent.id === botId)?.name;
        const attend = name
          ? t(
              `${name} attend votre validation.`,
              `${name} is waiting for your approval.`,
            )
          : t(
              "Un collègue IA attend votre validation.",
              "A Bot is waiting for your approval.",
            );
        if (!action) return attend;
        const debut = action.charAt(0).toLocaleUpperCase() + action.slice(1);
        return `${debut}. ${attend}`;
      })
      .join(" ");
    // Une seconde carte du même collègue, moins de 10 secondes après la première, dit la même
    // phrase : un nouveau nœud la fait relire, là où un texte inchangé ne serait pas annoncé.
    setMessage((last) => ({ text, id: (last?.id ?? 0) + 1 }));
  }, [attente, agents]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), clearAfterMs);
    return () => clearTimeout(timer);
  }, [message, clearAfterMs]);
  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      className="sr-only"
      data-testid="colleague-announcer"
    >
      {message ? <span key={message.id}>{message.text}</span> : null}
    </div>
  );
}
