// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type KeyboardEvent, useId, useRef, useState } from "react";
import { ApprovalBubble } from "@/components/approvals/approval-bubble";
import { CHOICE_WORDS } from "@/components/approvals/inline-approval";
import { DecisionCard } from "@/components/decisions/decision-card";
import type { ApprovalDecision } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

/** Les choix d'une carte ordinaire, dans l'ordre de la vraie carte (`inline-approval.tsx`). */
const CHOIX: readonly ApprovalDecision[] = [
  "allow_once",
  "allow_conversation",
  "allow_always",
  "deny",
];

/**
 * Escouade (#85, spec 03 §5) : la dernière étape de « Découvrir », qui rejoue la bulle de la
 * première carte de validation.
 *
 * UNE CARTE D'EXEMPLE, DITE COMME TELLE. La bulle est celle de la vraie carte (`ApprovalBubble`),
 * avec les mêmes phrases (`CHOICE_WORDS`), au-dessus d'une carte ordinaire et de ses quatre choix.
 * Rien ne part : répondre plie la carte sur sa réponse, sans requête, et la bulle part avec ses
 * choix, comme sur la vraie carte ; fermer la bulle, par son bouton ou par Échap, la ferme ici
 * seulement et rend le focus au choix de la carte.
 * `approvalCardExplained` n'est ni lu ni écrit, et la bulle ne prend pas la place de celle d'une
 * vraie carte (`useBubbleClaim` n'est pas appelé) : la première vraie carte garde la sienne.
 *
 * Son bouton et « Passer » quittent « Découvrir » (`leave`).
 */
export function approvalCardStep({
  leave,
}: {
  leave: () => void;
}): OnboardingStep {
  return {
    id: "approval-card",
    title: t(
      "Répondre à une demande de validation",
      "Answer an approval request",
    ),
    intro: () => (
      <StepIntro>
        <p>
          {t(
            "Avant certaines actions, un collègue IA vous demande votre accord sur une carte comme celle-ci, dans la conversation. La bulle au-dessus dit ce que fait chacun de ses choix.",
            "Before some actions, a Bot asks for your go-ahead on a card like this one, in the conversation. The note above it says what each choice does.",
          )}
        </p>
        <p>
          {t(
            "Cette carte est un exemple : votre réponse n'est envoyée nulle part.",
            "This card is an example: your answer isn't sent anywhere.",
          )}
        </p>
      </StepIntro>
    ),
    demo: () => <ExampleApprovalCard />,
    primaryLabel: t("Terminé", "Done"),
    onPrimary: () => leave(),
    onSkip: () => leave(),
  };
}

/** La carte d'exemple et sa bulle. Rien n'en sort de la page. */
export function ExampleApprovalCard() {
  const [bubbleOpen, setBubbleOpen] = useState(true);
  const [answer, setAnswer] = useState<ApprovalDecision | null>(null);
  const bubbleId = useId();
  const section = useRef<HTMLElement>(null);
  const options = CHOIX.map((choice) => ({
    value: choice,
    label: CHOICE_WORDS[choice].label,
    description: CHOICE_WORDS[choice].description,
  }));
  /** Comme sur la vraie carte : le focus revient au choix coché. */
  const close = () => {
    setBubbleOpen(false);
    section.current
      ?.querySelector<HTMLInputElement>('input[type="radio"]:checked')
      ?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !bubbleOpen || event.defaultPrevented) return;
    event.preventDefault();
    close();
  };
  return (
    <section
      aria-label={t("Exemple de carte de validation", "Example approval card")}
      data-example-approval-card=""
      onKeyDown={onKeyDown}
      ref={section}
    >
      {bubbleOpen ? (
        <ApprovalBubble
          denyLabel={CHOICE_WORDS.deny.label}
          id={bubbleId}
          onClose={close}
          options={options}
        />
      ) : null}
      <DecisionCard
        answer={
          answer
            ? {
                label: CHOICE_WORDS[answer].done,
                tone: CHOICE_WORDS[answer].tone,
              }
            : undefined
        }
        caption={t(
          "Exemple : rien n'est enregistré, et votre réponse n'est envoyée nulle part.",
          "An example: nothing is saved, and your answer isn't sent anywhere.",
        )}
        describedBy={bubbleOpen ? bubbleId : undefined}
        onSubmit={(value) => {
          // Comme la vraie carte : répondue, elle n'a plus de choix à expliquer, et la bulle part.
          setBubbleOpen(false);
          setAnswer(value as ApprovalDecision);
        }}
        options={options}
        title={t(
          "Enregistrer le fichier compte-rendu.md dans votre espace de travail",
          "Save the file compte-rendu.md in your workspace",
        )}
      />
    </section>
  );
}
