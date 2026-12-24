// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { isDecisionTool } from "@openbot/shared/decision-tools";
import { useEffect, useRef } from "react";
import type { ColleagueState } from "@/components/agents/colleague-face";
import { t } from "@/lib/i18n";
import { RegionPolie, useAnnonce } from "./annonce-polie";
import type { VisibleChatItem } from "./chat-messages";
import { plainWords } from "./transcript-turns";

/**
 * Escouade (#2127) : ce qu'un lecteur d'écran entend d'une conversation, à la place du journal.
 *
 * Le fil est un `role="log"`, donc une région vive : chaque ajout y était lu. Sous Orca, la réponse
 * arrivait par morceaux qui recommençaient, chaque étape disait « Réflexion… », et tout le fil était
 * relu à chaque message. Le journal se tait (`aria-live="off"`) et reste lisible au curseur. Cette
 * région dit peu, une fois : que le collègue IA réfléchit, sa réponse quand elle est finie, et qu'il
 * pose une question. Une validation attendue est dite par `ColleagueAnnouncer`, une erreur par sa
 * propre alerte.
 */

/** Au-delà, la réponse se lit au curseur : une annonce ne se met ni en pause ni en arrière. */
const REPONSE_DITE_MAX = 1000;

/** Le temps qu'une réponse relue en deux fois soit entière. */
const REPONSE_POSEE_MS = 400;

type Fil = {
  /** Les lignes du fil, dans l'ordre. */
  items: readonly VisibleChatItem[];
  busy: boolean;
  /** Le tour s'est arrêté : son alerte le dit, sa réponse coupée n'est pas annoncée. */
  arrete: boolean;
  nom: string | undefined;
  etat: ColleagueState | undefined;
};

/** La dernière chose que le fil montre, le raisonnement mis à part : il n'est pas une parole. */
function derniereLigne(items: readonly VisibleChatItem[]) {
  return items.findLast((item) => item.kind !== "reasoning");
}

export function AnnoncesDuFil({ items, busy, arrete, nom, etat }: Fil) {
  const [annonce, annoncer] = useAnnonce();
  const derniere = derniereLigne(items);
  const reponse =
    derniere?.kind === "text" && derniere.role === "assistant"
      ? derniere
      : undefined;
  const question =
    derniere?.kind === "tool" &&
    derniere.result === undefined &&
    isDecisionTool(derniere.toolCall.function.name);
  const id = derniere?.id;
  const texte = reponse?.text;
  const qui = nom ?? t("Votre collègue IA", "Your Bot");

  /*
   * Ce qui n'est plus à dire. À l'ouverture, tout ce que le fil montre déjà : une conversation
   * rouverte ne se lit pas toute seule. Seule la réponse encore en train d'arriver reste à dire.
   */
  const dits = useRef<Set<string> | null>(null);
  const occupe = useRef(false);
  useEffect(() => {
    if (id === undefined) return;
    if (dits.current === null) {
      dits.current = new Set(busy ? [] : [id]);
    }
    const dejaDits = dits.current;
    const commence = busy && !occupe.current;
    occupe.current = busy;
    if (commence) annoncer(t(`${qui} réfléchit…`, `${qui} is thinking…`));
    if (dejaDits.has(id)) return;
    if (question) {
      dejaDits.add(id);
      annoncer(
        t(`${qui} vous pose une question.`, `${qui} is asking you a question.`),
      );
      return;
    }
    if (busy) return;
    if (arrete) {
      dejaDits.add(id);
      return;
    }
    if (texte !== undefined) {
      const minuteur = window.setTimeout(() => {
        dejaDits.add(id);
        const mots = plainWords(texte);
        if (!mots) return;
        annoncer(
          mots.length > REPONSE_DITE_MAX
            ? t(
                `${qui} a répondu. La réponse est longue : lisez-la dans la conversation.`,
                `${qui} answered. The answer is long: read it in the conversation.`,
              )
            : t(`${qui} : ${mots}`, `${qui}: ${mots}`),
        );
      }, REPONSE_POSEE_MS);
      return () => window.clearTimeout(minuteur);
    }
    // Une réponse sans texte, un graphique par exemple.
    if (etat === "done") {
      dejaDits.add(id);
      annoncer(t(`${qui} a fini.`, `${qui} is done.`));
    }
  }, [annoncer, arrete, busy, etat, id, question, qui, texte]);

  return <RegionPolie annonce={annonce} />;
}
