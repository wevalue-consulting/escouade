// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  APPROVED_IN_PROGRESS,
  DECLINED_BY_PERSON,
  HANDLED_BY_PERSON,
  isProvisionalOutcome,
  WAITING_FOR_DECISION,
} from "@openbot/shared/approval-outcomes";
import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import {
  type ApprovalDecision,
  type ApprovalInboxData,
  approvalInboxOptions,
} from "@/lib/approvals";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";
import {
  GRIST_ADD_TOOL,
  GRIST_UPDATE_TOOL,
} from "@openbot/shared/grist-update";
import { asText } from "@/lib/plugins/tool-result";

/*
 * Escouade (#1845) : CE QU'EST DEVENUE UNE ACTION VALIDÉE, TANT QUE LE FIL NE LE DIT PAS.
 *
 * Quand plusieurs cartes viennent d'un même message, le collègue IA reprend une fois toutes répondues,
 * et c'est sa reprise qui écrit les résultats dans le fil. D'ici là, parfois des heures, l'étape d'une
 * action déjà faite n'a pas de résultat, ou garde « Non exécuté, attend votre réponse » ou « Peut-être
 * fait », écrits par un message envoyé entre-temps. La personne pouvait refaire l'action à la main.
 *
 * L'étape lit donc la demande : le serveur rend ce qu'il dirait au collègue IA pour ce même appel
 * (`EtatDesAppels`), et l'étape le dessine comme s'il était dans le fil. Rien n'est écrit dans le fil,
 * ni donné au collègue IA. Un vrai résultat du fil n'est jamais remplacé.
 */

type Demande = ApprovalInboxData["requests"][number];
type Etape = Extract<VisibleChatItem, { kind: "tool" }>;

/** Dit tout de suite, avant que le résultat soit lu, ou s'il ne peut pas l'être : toujours vrai. */
function reponseConnue(decision: ApprovalDecision | null | undefined) {
  if (decision === "deny") return DECLINED_BY_PERSON;
  if (decision === "handled") return HANDLED_BY_PERSON;
  return decision ? APPROVED_IN_PROGRESS : undefined;
}

/**
 * `etat` : ce qui fait relire le serveur ; absent quand il n'y a rien à y lire, la carte attendant
 * encore. `connue` : ce qui se dit sans lui.
 */
type HorsDuFil = { appel: string; etat?: string; connue: string | undefined };

/** Les demandes dont le fil ne dit pas encore l'issue, par appel. */
export function demandesHorsDuFil(
  demandes: readonly Demande[],
  threadId: string,
  etapes: readonly Etape[],
): HorsDuFil[] {
  const vues = new Map<string, number>();
  for (const { toolCall } of etapes)
    vues.set(toolCall.id, (vues.get(toolCall.id) ?? 0) + 1);
  return etapes.flatMap(({ toolCall, result }): HorsDuFil[] => {
    const { id } = toolCall;
    // Un identifiant réemployé dans le fil ne dit pas de quel appel il s'agit (#1087).
    if (vues.get(id) !== 1) return [];
    if (result !== undefined && !isProvisionalOutcome(asText(result)))
      return [];
    // Une écriture Grist se lit sur sa carte (#1175).
    if (
      toolCall.function.name === GRIST_ADD_TOOL ||
      toolCall.function.name === GRIST_UPDATE_TOOL
    )
      return [];
    const toutes = demandes.filter(
      ({ action }) => action.threadId === threadId && action.toolCallId === id,
    );
    const siennes = toutes.filter(({ status }) => status !== "pending");
    const [demande] = siennes;
    // La carte attend : rien n'a été fait, même si l'onglet resté ouvert a écrit « Peut-être fait ».
    if (!demande)
      return toutes.length && result !== undefined
        ? [{ appel: id, connue: WAITING_FOR_DECISION }]
        : [];
    // Sans réponse dans le fil et pas encore close, l'action est en route : sa ligne le montre déjà.
    if (
      result === undefined &&
      siennes.some(({ status }) => status !== "completed")
    )
      return [];
    return [
      {
        appel: id,
        etat: siennes.map((une) => `${une.id}:${une.status}`).join(),
        // Un relais et son partage privé ont chacun leur demande : le serveur dit laquelle répond.
        connue:
          siennes.length === 1 ? reponseConnue(demande.decision) : undefined,
      },
    ];
  });
}

/** Le fil se dessine parfois sans fournisseur de requêtes : rien n'est alors lu. */
const SANS_FOURNISSEUR = new QueryClient();

/** Les lignes du fil, chaque étape validée portant l'issue de sa demande quand le fil ne l'a pas. */
export function useResultatsDesDemandes<Item extends VisibleChatItem>(
  threadId: string | undefined,
  lignes: Item[],
): Item[] {
  const fourni = useContext(QueryClientContext);
  const cache = fourni ?? SANS_FOURNISSEUR;
  const etapes = lignes.filter(
    (ligne): ligne is Item & Etape => ligne.kind === "tool",
  );
  const sansResultat = etapes.some(
    ({ result }) =>
      result === undefined || isProvisionalOutcome(asText(result)),
  );
  const boite = useQuery(
    {
      ...approvalInboxOptions(),
      enabled: Boolean(fourni && threadId) && sansResultat,
    },
    cache,
  );
  const demandes =
    threadId && sansResultat
      ? demandesHorsDuFil(boite.data?.requests ?? [], threadId, etapes)
      : [];
  const aLire = demandes.filter(({ etat }) => etat !== undefined);
  const lus = useQuery(
    {
      // Hors de la clé de la boîte : relue quand l'état d'une demande change, pas toutes les dix secondes.
      queryKey: [
        "resultats-des-demandes",
        threadId,
        aLire.map(({ etat }) => etat),
      ],
      queryFn: async ({ signal }) => {
        const question = new URLSearchParams({ threadId: threadId ?? "" });
        // La route en lit cent au plus ; au-delà, l'étape garde la phrase de sa décision.
        for (const { appel } of aLire.slice(0, 100))
          question.append("toolCallId", appel);
        return client<Record<string, string>>(
          `/api/approvals/results?${question}`,
          "results",
          {
            signal,
            fallback: t(
              "Le résultat de vos validations n'a pas pu être lu.",
              "The results of your approvals could not be read.",
            ),
          },
        );
      },
      enabled: aLire.length > 0,
      staleTime: Number.POSITIVE_INFINITY,
    },
    cache,
  );
  if (!demandes.length) return lignes;
  const issues = new Map<string, string>();
  for (const { appel, connue } of demandes) {
    const lue = lus.data?.[appel];
    // Redevenue « en attente » : la boîte est en retard sur le serveur, l'étape garde ce qu'elle dit.
    const issue = lue && lue !== WAITING_FOR_DECISION ? lue : connue;
    if (issue) issues.set(appel, issue);
  }
  return lignes.map((ligne) => {
    const issue =
      ligne.kind === "tool" ? issues.get(ligne.toolCall.id) : undefined;
    return issue === undefined ? ligne : { ...ligne, result: issue };
  });
}
