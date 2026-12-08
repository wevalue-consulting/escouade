// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type Accueil, accueilQueryOptions } from "@/lib/accueil/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { t } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { propositionsFor } from "./starter-suggestions";
import { showStarterTour } from "./suggestions";

/** Quatre au plus : deux rangées de deux, sous la présentation, sans pousser la saisie. */
export const AMORCES_MONTREES = 4;

/**
 * Escouade (#540, F3) : les amorces propres à ce collègue IA, pour l'accueil d'une conversation
 * neuve avec lui. Seulement ce que le serveur a retenu pour lui et pour la personne
 * (`GET /api/accueil`, `retenues`) : rien d'inventé ici.
 *
 * - Les tâches générales (`generales`) ne sont à personne en particulier : pas d'amorce.
 * - Celles que la visite de départ montre déjà au-dessus de la saisie ne sont pas répétées.
 * - Un collègue sans amorce retenue n'en a pas : l'accueil s'arrête à sa présentation.
 */
export function amorcesDuCollegue(
  accueil: Accueil,
  agentId: string,
  dejaMontrees: Accueil["propositions"],
): Accueil["propositions"] {
  if (accueil.generales) return [];
  return accueil.retenues
    .filter(
      (amorce) =>
        amorce.agentId === agentId &&
        !dejaMontrees.some(
          (montree) =>
            montree.agentId === amorce.agentId &&
            montree.message === amorce.message,
        ),
    )
    .slice(0, AMORCES_MONTREES);
}

type Props = {
  agentId: string;
  disabled?: boolean;
  /** Envoie le message de l'amorce, comme s'il avait été écrit. La page dit l'échec elle-même. */
  onSelect: (message: string) => unknown | Promise<unknown>;
};

/**
 * Les amorces sous la présentation du collègue IA (`ConversationIntro`), dans une conversation qui
 * n'existe pas encore. Un clic envoie le message, comme une proposition de la visite de départ. Rien
 * tant que l'accueil ou les préférences se chargent : la liste ne change pas sous la souris.
 *
 * L'accueil est relu à chaque nouveau sujet, même une fois la conversation de départ retenue : le
 * serveur le recalcule (collègues visibles, applications ouvertes), et les amorces suivent ce que la
 * personne peut faire aujourd'hui.
 */
export function AmorcesDuCollegue({
  agentId,
  disabled = false,
  onSelect,
}: Props) {
  const { data: user } = useQuery(currentUserQueryOptions());
  const preferences = useQuery(userPreferencesQueryOptions(user?.id));
  const accueil = useQuery({ ...accueilQueryOptions(), enabled: !!user });
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  if (!accueil.data || !preferences.data) return null;
  const visite = showStarterTour(preferences.data)
    ? propositionsFor(accueil.data, { agentId })
    : [];
  const amorces = amorcesDuCollegue(accueil.data, agentId, visite);
  if (amorces.length === 0) return null;

  const choose = async (message: string) => {
    if (disabled || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await onSelect(message);
    } catch {
      // La page dit déjà pourquoi l'envoi a échoué, au-dessus de la saisie.
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <section aria-labelledby={`amorces-${agentId}`} data-slot="amorces">
      <h2 className="font-semibold text-base" id={`amorces-${agentId}`}>
        {t("Pour commencer", "Get started")}
      </h2>
      <ul className="mt-3 grid grid-cols-1 gap-3 @lg:grid-cols-2">
        {amorces.map((amorce) => (
          <li className="min-w-0" key={`${amorce.title}\n${amorce.message}`}>
            <button
              className="flex h-full w-full min-w-0 flex-col gap-0.5 rounded-xl border border-border bg-card px-3 py-2.5 text-left outline-none transition-colors hover:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none dark:border-transparent"
              data-amorce=""
              disabled={disabled || sending}
              onClick={() => {
                void choose(amorce.message);
              }}
              type="button"
            >
              <span className="font-medium text-foreground text-sm">
                {amorce.title}
              </span>
              <span className="line-clamp-2 text-muted-foreground text-sm">
                {amorce.message}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
