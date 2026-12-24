// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { DECISION_TOOLS, isDecisionTool } from "@openbot/shared/decision-tools";
import { PUT_TO } from "@openbot/shared/handoff-markers";
import { useEffect, useRef } from "react";
import type { ColleagueState } from "@/components/agents/colleague-face";
import { t } from "@/lib/i18n";
import { asText } from "@/lib/plugins/tool-result";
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
 * pose une question ou demande une validation par une carte du fil (`askApproval`). Une action qui
 * attend dans la boîte est dite par `ColleagueAnnouncer`, une erreur par sa propre alerte.
 */

/** Au-delà, la réponse se lit au curseur : une annonce ne se met ni en pause ni en arrière. */
const REPONSE_DITE_MAX = 1000;

/** L'outil par lequel un collègue IA pose une question et rend la main. */
const ASK_PERSON = "ask_person";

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

/** Ce que dit la carte qui attend la personne au bout du fil, ou undefined. */
function demandeDe(item: VisibleChatItem | undefined, qui: string) {
  if (item?.kind !== "tool") return undefined;
  const outil = item.toolCall.function.name;
  // `ask_person` rend la main aussitôt : sa question attend au-dessus de la saisie, si elle est partie.
  const pose =
    (outil === ASK_PERSON &&
      item.result !== undefined &&
      asText(item.result).startsWith(PUT_TO)) ||
    (item.result === undefined && isDecisionTool(outil));
  if (!pose) return undefined;
  return isDecisionTool(outil) && DECISION_TOOLS[outil] === "approval"
    ? t(
        `${qui} attend votre validation.`,
        `${qui} is waiting for your approval.`,
      )
    : t(`${qui} vous pose une question.`, `${qui} is asking you a question.`);
}

/** Une réponse finie, en mots, ou l'annonce qu'elle est longue. Vide si elle ne dit rien. */
function reponseDite(qui: string, texte: string): string {
  // Un tableau : sa ligne de tirets ne se lit pas, ses cases se suivent.
  const mots = plainWords(
    texte
      .replace(/^[ \t]*\|?[ \t]*:?-{2,}[-:| \t]*$/gm, "")
      .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_ligne, cases: string) =>
        cases
          .split("|")
          .map((une) => une.trim())
          .join(", "),
      ),
  );
  if (!mots) return "";
  return mots.length > REPONSE_DITE_MAX
    ? t(
        `${qui} a répondu. La réponse est longue : lisez-la dans la conversation.`,
        `${qui} answered. The answer is long: read it in the conversation.`,
      )
    : t(`${qui} : ${mots}`, `${qui}: ${mots}`);
}

export function AnnoncesDuFil({ items, busy, arrete, nom, etat }: Fil) {
  const [annonce, annoncer] = useAnnonce();
  const qui = nom ?? t("Votre collègue IA", "Your Bot");
  // Le tour en cours, ou le dernier : ce qui suit le dernier message de la personne.
  const debut = items.findLastIndex(
    (item) =>
      item.kind === "attachments" ||
      (item.kind === "text" && item.role === "user"),
  );
  const tour = items[debut]?.id;
  const suite = items.slice(debut + 1);
  // Le raisonnement n'est pas une parole.
  const derniere = suite.findLast((item) => item.kind !== "reasoning");
  const reponse = suite.findLast((item) => item.kind === "text");
  const id = derniere?.id;
  const reponseId = reponse?.id;
  const texte = reponse?.kind === "text" ? reponse.text : undefined;
  const demande = demandeDe(derniere, qui);
  const vide = items.length === 0;

  /*
   * Ce qui n'est plus à dire. À l'ouverture, tout ce que le fil montre déjà : une conversation
   * rouverte ne se lit pas toute seule. Seul le tour encore en cours reste à dire.
   */
  const dits = useRef<Set<string> | null>(null);
  const occupe = useRef(false);
  /*
   * La réponse vue et pas encore dite. Un message en file repart dès la fin du tour, avant que la
   * réponse soit posée, ou avant même un rendu au repos : elle est dite quand le tour change.
   */
  const aDire = useRef<{ tour?: string; id: string; texte: string } | null>(
    null,
  );
  useEffect(() => {
    if (vide) return;
    if (dits.current === null)
      dits.current = new Set(
        busy ? [] : [id, reponseId].filter((un) => un !== undefined),
      );
    const dejaDits = dits.current;
    const commence = busy && !occupe.current;
    occupe.current = busy;
    const phrases: string[] = [];

    const avant = aDire.current;
    if (avant && avant.tour !== tour) {
      aDire.current = null;
      phrases.push(reponseDite(qui, avant.texte));
      dejaDits.add(avant.id);
      if (busy && !commence)
        phrases.push(t(`${qui} réfléchit…`, `${qui} is thinking…`));
    }
    if (commence) phrases.push(t(`${qui} réfléchit…`, `${qui} is thinking…`));
    const dire = () => {
      const mots = phrases.filter(Boolean).join(" ");
      if (mots) annoncer(mots);
    };

    if (arrete) {
      // Son alerte le dit ; la réponse coupée n'est pas annoncée.
      aDire.current = null;
      if (id !== undefined) dejaDits.add(id);
      if (reponseId !== undefined) dejaDits.add(reponseId);
      return dire();
    }
    if (
      reponseId !== undefined &&
      texte !== undefined &&
      !dejaDits.has(reponseId)
    )
      aDire.current = { tour, id: reponseId, texte };

    if (demande && id !== undefined && !dejaDits.has(id)) {
      const attend = aDire.current;
      if (attend) {
        // Ce qu'il a écrit avant de demander aide à répondre.
        phrases.push(reponseDite(qui, attend.texte));
        dejaDits.add(attend.id);
        aDire.current = null;
      }
      dejaDits.add(id);
      phrases.push(demande);
      return dire();
    }
    dire();
    if (busy) return;
    const attend = aDire.current;
    if (attend) {
      const minuteur = window.setTimeout(() => {
        aDire.current = null;
        dejaDits.add(attend.id);
        if (id !== undefined) dejaDits.add(id);
        const mots = reponseDite(qui, attend.texte);
        if (mots) annoncer(mots);
      }, REPONSE_POSEE_MS);
      return () => window.clearTimeout(minuteur);
    }
    // Une réponse sans texte, un graphique par exemple.
    if (id !== undefined && etat === "done" && !dejaDits.has(id)) {
      dejaDits.add(id);
      annoncer(t(`${qui} a fini.`, `${qui} is done.`));
    }
  }, [
    annoncer,
    arrete,
    busy,
    demande,
    etat,
    id,
    qui,
    reponseId,
    texte,
    tour,
    vide,
  ]);

  return <RegionPolie annonce={annonce} />;
}
