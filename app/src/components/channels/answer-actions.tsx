// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { answeredBy } from "@openbot/shared/handoff-markers";
import { IconCheck, IconCopy, IconRefresh } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useEntrance } from "@/lib/entrance";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { TranscriptItem } from "./tool-activity";

/**
 * Escouade (#529) : « Copier » sous chaque réponse terminée, « Réessayer » sous la dernière.
 *
 * UNE RÉPONSE, C'EST TOUT CE QU'UN COLLÈGUE IA A ÉCRIT ENTRE DEUX DEMANDES. Un tour peut écrire, lancer
 * une recherche, puis écrire encore : deux lignes de texte dans le fil, une seule réponse pour la
 * personne. Les actions vont sous la dernière, et « Copier » prend les deux, jointes par une ligne
 * vide, en Markdown, comme elles ont été écrites. Une réponse d'un autre collègue IA, appelé par
 * celui-ci et dessiné sous son propre visage (`answeredBy`), est une réponse à part.
 *
 * Rendu : la clé est l'id de la dernière ligne de texte de chaque réponse, la valeur le texte à copier.
 */
export function answersToCopy(
  items: readonly TranscriptItem[],
): Map<string, string> {
  const ends = new Map<string, string>();
  const run: { id: string; speaker: string | null; parts: string[] } = {
    id: "",
    speaker: null,
    parts: [],
  };
  const close = () => {
    if (run.parts.length > 0) ends.set(run.id, run.parts.join("\n\n"));
    run.parts = [];
  };
  for (const item of items) {
    // Une demande de la personne, ou les fichiers qu'elle joint, ouvre un autre tour.
    if (
      item.kind === "attachments" ||
      (item.kind === "text" && item.role === "user")
    ) {
      close();
      continue;
    }
    if (item.kind !== "text") continue;
    const speaker = answeredBy(item.id);
    if (run.parts.length > 0 && run.speaker !== speaker) close();
    run.id = item.id;
    run.speaker = speaker;
    run.parts.push(item.text);
  }
  close();
  return ends;
}

/** Combien de temps « Copié » reste affiché, puis s'efface. */
export const COPIED_MS = 2000;

type Said = "copied" | "failed" | null;

/**
 * Les actions d'une réponse terminée.
 *
 * DEUX BOUTONS, PAS UNE BARRE D'OUTILS. `role="toolbar"` promet une seule tabulation et des flèches
 * pour aller d'un bouton à l'autre ; pour deux boutons, la tabulation ordinaire est ce qu'on attend.
 * Un groupe nommé suffit à dire à un lecteur d'écran de quoi ces boutons parlent.
 *
 * VISIBLES SOUS LA DERNIÈRE RÉPONSE. Sous les plus anciennes, sur un écran qui survole (une souris, un
 * pavé), elles paraissent au survol de la réponse et au focus du clavier, et restent là le temps du
 * « Copié ». Sur un écran tactile (`hover: none`), rien ne survole : elles restent visibles. La place
 * est toujours tenue, cachées ou non, pour que rien ne bouge quand elles paraissent.
 *
 * LE RETOUR DE « COPIER » EST ÉCRIT ET ANNONCÉ, À CÔTÉ DU BOUTON. Le bouton garde son nom, l'icône
 * passe à la coche, et « Copié » (ou « Échec de la copie ») s'écrit dans une région `status` qui
 * existait avant le clic, donc que les lecteurs d'écran lisent. Une seconde copie de suite change le
 * texte d'une espace insécable, sans quoi VoiceOver ne relit pas une région qui n'a pas changé. Le
 * bouton n'est jamais désactivé : il garderait le focus sans rien faire.
 *
 * Un clic ordinaire, pas les « Invoker Commands » (`command`, `commandfor`) : elles sont plus récentes
 * que les navigateurs pris en charge (Firefox 121, Safari 17.4).
 */
export function AnswerActions({
  text,
  justFinished = false,
  last,
  onRetry,
}: {
  /** Le Markdown de la réponse entière : voir `answersToCopy`. */
  text: string;
  /**
   * Escouade (#536) : la réponse vient de se terminer sous les yeux de la personne. Ses actions
   * arrivent alors au ressort, l'un des trois moments en relief du mouvement « Signature ».
   */
  justFinished?: boolean;
  /** La dernière réponse du fil : actions toujours visibles. */
  last: boolean;
  /** « Réessayer » : seulement sous la dernière réponse, quand sa demande peut repartir. */
  onRetry?: (() => void) | undefined;
}) {
  const [said, setSaid] = useState<Said>(null);
  // Escouade (#536) : le ressort ne joue qu'une fois, même si la ligne est déplacée (`useEntrance`).
  const { entered, onTransitionEnd } = useEntrance();
  const [announced, setAnnounced] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    let copied = true;
    try {
      // Absent hors d'un contexte sûr (HTTP sur une adresse autre que localhost) : c'est un échec.
      await navigator.clipboard.writeText(text);
    } catch {
      copied = false;
    }
    const words = copied
      ? t("Copié", "Copied")
      : t("Échec de la copie", "Copy failed");
    setSaid(copied ? "copied" : "failed");
    setAnnounced((before) => (before === words ? `${words}\u00A0` : words));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setSaid(null);
      setAnnounced("");
    }, COPIED_MS);
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: deux boutons, pas des champs de formulaire : un <fieldset> n'a rien à regrouper ici.
    <div
      aria-label={t("Actions sur la réponse", "Answer actions")}
      className={cn(
        "-ml-2 flex items-center gap-0.5 text-muted-foreground",
        last
          ? /*
             * Escouade (#536) : quand la réponse se termine, ses actions montent au ressort
             * (`.signature-spring`, un `translate` : rien ne bouge autour). Sous la dernière réponse
             * d'une conversation qu'on ouvre, elles sont là, sans mouvement. Rien sous mouvement
             * réduit.
             */
            justFinished && !entered && "signature-spring"
          : "motion-safe:transition-opacity motion-safe:duration-150 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/answer:opacity-100 focus-within:opacity-100 data-[said]:opacity-100",
      )}
      data-slot="answer-actions"
      onTransitionEnd={onTransitionEnd}
      {...(said ? { "data-said": said } : {})}
      role="group"
    >
      <Button
        className="text-muted-foreground hover:text-foreground"
        onClick={() => void copy()}
        size="xs"
        type="button"
        variant="ghost"
      >
        {said === "copied" ? (
          <IconCheck aria-hidden />
        ) : (
          <IconCopy aria-hidden />
        )}
        {t("Copier", "Copy")}
      </Button>
      {onRetry ? (
        <Button
          className="text-muted-foreground hover:text-foreground"
          onClick={onRetry}
          size="xs"
          type="button"
          variant="ghost"
        >
          <IconRefresh aria-hidden />
          {t("Réessayer", "Retry")}
        </Button>
      ) : null}
      <span
        className={cn(
          "px-1 text-xs",
          said === "failed" ? "text-destructive" : undefined,
        )}
        role="status"
      >
        {announced}
      </span>
    </div>
  );
}
