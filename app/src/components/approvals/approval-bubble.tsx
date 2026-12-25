// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { IconX } from "@tabler/icons-react";
import { useEffect, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { useTouchesSeulesCoupees } from "@/lib/hotkeys/touches-seules";
import { t } from "@/lib/i18n";

/** Rendre le focus à la carte sans cocher une réponse à la place de la personne. */
export function focusApprovalChoice(section: HTMLElement | null) {
  const checked = section?.querySelector<HTMLInputElement>(
    'input[type="radio"]:checked',
  );
  (
    checked ?? section?.querySelector<HTMLInputElement>('input[type="radio"]')
  )?.focus();
}

/**
 * Escouade (#84, spec 03 §4) : la bulle de la première carte de validation.
 *
 * Elle explique chacun des choix affichés sur la carte, et seulement ceux-là, dans les phrases de la
 * carte (`CHOICE_WORDS`), et rappelle que refuser est sans conséquence. Elle ne recommande aucun
 * choix.
 *
 * DANS LA PAGE, PAS PAR-DESSUS. Posée juste au-dessus de la carte, elle ne cache rien et ne bloque
 * rien : la personne répond sans la fermer. Un `popover` ancré aurait demandé le positionnement par
 * ancre, que les navigateurs suivis (Firefox 121, Safari 17.4) n'ont pas. Elle est reliée au groupe
 * des choix (`aria-describedby`, voir `DecisionCard`), se ferme par son bouton ou par Échap, et rend
 * alors le focus à la carte. Rien n'y bouge : pas d'animation à arrêter sous
 * `prefers-reduced-motion`.
 */
export function ApprovalBubble({
  id,
  options,
  denyLabel,
  onClose,
}: {
  id: string;
  /** Les choix de la carte, dans son ordre, avec la phrase de chacun. */
  options: readonly { label: string; description: string }[];
  /** Le choix qui refuse, tel que la carte l'écrit (« Refuser », ou « Ne pas le faire »). */
  denyLabel: string;
  onClose: () => void;
}) {
  const touchesCoupees = useTouchesSeulesCoupees();
  return (
    <div
      aria-label={t(
        "Comment répondre à cette demande",
        "How to answer this request",
      )}
      className="mb-2 w-full max-w-2xl rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm"
      data-approval-bubble=""
      id={id}
      role="note"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {t(
              "Votre collègue IA vous demande avant d'agir. Vous choisissez :",
              "Your Bot asks you before it acts. You choose:",
            )}
          </p>
          <ul className="mt-1 list-disc space-y-1 ps-5">
            {options.map((option) => (
              <li key={option.label}>
                <span className="font-medium">{option.label}</span>
                {t(" : ", ": ")}
                {option.description}
              </li>
            ))}
          </ul>
          <p className="mt-2">
            {touchesCoupees
              ? t(
                  "Choisissez une réponse, puis confirmez-la avec le bouton. Au clavier, allez sur la carte avec Tab, tapez le numéro de la réponse, puis appuyez sur Entrée.",
                  "Select an answer, then confirm it with the button. On the keyboard, go to the card with Tab, press the answer's number and then Enter.",
                )
              : t(
                  "Choisissez une réponse, puis confirmez-la avec le bouton. Au clavier, tapez son numéro puis appuyez sur Entrée.",
                  "Select an answer, then confirm it with the button. On the keyboard, press its number and then Enter.",
                )}
          </p>
          <p className="mt-2 text-muted-foreground">
            {t(
              `« ${denyLabel} » est sans conséquence : rien n'est fait, et vous pourrez toujours le redemander.`,
              `"${denyLabel}" has no consequence: nothing is done, and you can always ask again.`,
            )}
          </p>
        </div>
        <Button
          aria-label={t("Fermer l'explication", "Close the explanation")}
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        >
          <IconX />
        </Button>
      </div>
    </div>
  );
}

/*
 * UNE BULLE À LA FOIS. Deux cartes en attente à la première validation (deux conversations, ou une
 * carte dessinée aussi dans un panneau) n'en montrent qu'une : la première carte qui la demande la
 * garde jusqu'à ce qu'elle parte.
 */
let owner: string | null = null;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Cette carte montre la bulle : elle la demande (`wants`), et aucune autre ne la tient. */
export function useBubbleClaim(id: string, wants: boolean): boolean {
  const current = useSyncExternalStore(
    subscribe,
    () => owner,
    () => owner,
  );
  // Prise dès qu'elle est libre : au premier rendu, ou quand la carte qui la tenait part.
  useEffect(() => {
    if (!wants || current !== null || owner !== null) return;
    owner = id;
    emit();
  }, [id, wants, current]);
  // Rendue quand cette carte part, ou n'en veut plus.
  useEffect(() => {
    if (!wants) return;
    return () => {
      if (owner !== id) return;
      owner = null;
      emit();
    };
  }, [id, wants]);
  return wants && current === id;
}
