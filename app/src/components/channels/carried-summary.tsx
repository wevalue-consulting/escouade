// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconChevronDown, IconHistory } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { removeCarriedSummaryMutationOptions } from "@/lib/channels/mutations";
import { carriedSummaryQueryOptions } from "@/lib/channels/queries";
import {
  CARRIED_SUMMARY_ID_PREFIX,
  type CarriedSummaryWire,
} from "@/lib/channels/resume-sujet";
import { t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

/**
 * Escouade (#507, spec 15 §4) : le résumé du sujet précédent, tel que la personne le voit en tête du
 * sujet. Ce n'est pas son message : il est écrit par le serveur, sous un en-tête que le collègue IA
 * lit comme une donnée. L'écran le remplace par « Repris du sujet précédent », replié, avec le lien
 * vers le sujet d'où il vient et **Retirer**.
 *
 * Le texte vient du message ; ce que le serveur garde (retiré ou non, le sujet source) vient de
 * `GET /api/channels/:id/summary`, lu par le sujet que nomme l'identifiant du message. Un onglet
 * resté ouvert après Retirer montre donc le résumé retiré, comme le collègue IA le reçoit.
 */

/** Le sujet d'un message de résumé, lu dans son identifiant (`subject-summary:<sujet>`). */
export function carriedSummaryChannel(messageId: string): string | null {
  if (!messageId.startsWith(CARRIED_SUMMARY_ID_PREFIX)) return null;
  return messageId.slice(CARRIED_SUMMARY_ID_PREFIX.length) || null;
}

export function CarriedSummary({
  messageId,
  text,
  removed,
  outside,
}: {
  messageId: string;
  /** Le résumé, tel que le message le porte ; vide quand il a été retiré. */
  text: string;
  removed: boolean;
  /** Le sujet précédent avait lu un contenu extérieur : le message porte la phrase de la règle. */
  outside: boolean;
}) {
  const channelId = carriedSummaryChannel(messageId);
  const summary = useQuery({
    ...carriedSummaryQueryOptions(channelId ?? ""),
    enabled: channelId !== null,
  });
  const remove = useMutation(removeCarriedSummaryMutationOptions(queryClient));
  const kept: CarriedSummaryWire | null = summary.data ?? null;
  const isRemoved = kept ? kept.removed : removed;
  const isOutside = kept ? kept.outside : outside;

  return (
    <div className="flex min-w-0 items-baseline gap-2 text-muted-foreground text-sm">
      <IconHistory aria-hidden className="size-4 shrink-0 translate-y-0.5" />
      <details className="group min-w-0">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          {t("Repris du sujet précédent", "Picked up from the previous topic")}
          <IconChevronDown
            aria-hidden
            className="size-3 transition-transform group-open:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <div className="mt-1 space-y-2">
          {isRemoved ? (
            <p>
              {t(
                "Vous avez retiré ce résumé. Votre collègue IA ne le reçoit plus.",
                "You removed this summary. Your Bot no longer receives it.",
              )}
            </p>
          ) : (
            <p className="whitespace-pre-wrap break-words text-foreground">
              {text}
            </p>
          )}
          {isOutside ? (
            <p>
              {t(
                "Le sujet précédent avait lu un contenu extérieur. Avant d'ouvrir un site pas encore ouvert ici, votre collègue IA vous le demandera.",
                "The previous topic had read outside content. Before opening a site not yet opened here, your Bot will ask you.",
              )}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {kept?.source.id && !kept.source.deleted ? (
              <Link
                className="text-link underline underline-offset-4 hover:decoration-2"
                params={{ channelId: kept.source.id }}
                to="/channel/$channelId"
              >
                {kept.source.title
                  ? t(
                      `Sujet précédent : ${kept.source.title}`,
                      `Previous topic: ${kept.source.title}`,
                    )
                  : t("Sujet précédent", "Previous topic")}
              </Link>
            ) : kept?.source.deleted ? (
              <span>{t("Sujet supprimé", "Topic deleted")}</span>
            ) : null}
            {channelId && !isRemoved ? (
              <Button
                disabled={remove.isPending}
                onClick={() => remove.mutate(channelId)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {remove.isPending
                  ? t("Retrait…", "Removing…")
                  : t("Retirer", "Remove")}
              </Button>
            ) : null}
          </div>
          {remove.error ? (
            <p className="text-destructive" role="alert">
              {remove.error.message}
            </p>
          ) : null}
        </div>
      </details>
    </div>
  );
}

/** Escouade (#507) : pendant l'appel au modèle, avant le premier tour du sujet. */
export function CarryingPreviousTopic() {
  return (
    <p className="text-muted-foreground text-sm" role="status">
      {t("Reprise du sujet précédent…", "Picking up the previous topic…")}
    </p>
  );
}

/** Pourquoi le sujet a commencé sans résumé, dit à la personne. */
export function summaryAbsentNotice(
  summary: CarriedSummaryWire | null,
  /** L'appel du résumé a échoué dans cet onglet, et le serveur n'en garde rien. */
  carryFailed = false,
) {
  if (summary === null && carryFailed) return COULD_NOT_BE_WRITTEN();
  if (summary?.state !== "absent") return null;
  if (summary.reason === "empty")
    return t(
      "Ce sujet a commencé sans résumé : le sujet précédent n'avait rien à reprendre.",
      "This topic started without a summary: the previous topic had nothing to pick up.",
    );
  if (summary.reason === "budget")
    return t(
      "Ce sujet a commencé sans résumé : votre consommation de jetons ne permettait pas de l'écrire.",
      "This topic started without a summary: your token usage didn't allow writing it.",
    );
  return COULD_NOT_BE_WRITTEN();
}

/** Sans réponse dans le délai, sans clé, en erreur, ou l'appel qui a échoué. */
const COULD_NOT_BE_WRITTEN = () =>
  t(
    "Ce sujet a commencé sans le résumé du sujet précédent : il n'a pas pu être écrit.",
    "This topic started without a summary of the previous one: it couldn't be written.",
  );
