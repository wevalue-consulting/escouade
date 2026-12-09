// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/core";
import { Link } from "@tanstack/react-router";
import { memo, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { intlLocale, plural, t } from "@/lib/i18n";
import type { VisibleChatItem } from "./chat-messages";
import {
  IconStack,
  type StepDetails,
  StepIcon,
  StepRow,
  StepStatus,
  stepDetails,
  summarise,
} from "./tool-activity";
import { ToolLine } from "./tool-line";

/**
 * Escouade (#509, spec 15 §6) : la conversation d'un seul tenant avec un collègue IA.
 *
 * Sous le sujet en cours, les sujets précédents avec ce collègue IA, à la suite : le plus récent
 * juste au-dessus, les plus anciens plus haut, chacun sous une ligne qui donne son titre et la date
 * de sa dernière activité. L'écran lit le sujet en cours, puis le précédent quand la personne remonte
 * jusqu'en haut, et en dessine les lignes 20 par 20, comme celles du sujet en cours
 * (`transcript-pages.ts`).
 *
 * Seul le sujet en cours reçoit les messages. Un sujet précédent se lit seulement : ses lignes sont
 * dessinées sans rien qui agisse (ni carte de validation, ni interface dessinée, ni « Réessayer »),
 * et il se rouvre en entier depuis sa séparation ou depuis **Sujets**.
 *
 * Ce fichier dessine ; `sujets-precedents.ts` dit quels sujets, et les lit.
 */

/** Un sujet tel que sa séparation le montre. */
export type SujetAffiche = {
  id: string;
  /** Son nom, ses premiers mots, ou « Sujet sans message » (`subjectTitle`). */
  title: string;
  /**
   * ISO-8601 : sa dernière activité, la date que **Sujets** donne et l'ordre où les sujets se
   * suivent ; null tant que l'écran ne la sait pas.
   */
  at: string | null;
};

/** Un sujet précédent, lu une fois, quand la personne est remontée jusqu'à lui. */
export type SujetPrecedent = SujetAffiche & {
  messages: readonly Message[];
  /** Les messages de ce sujet que l'application n'a pas pu lire, et qu'elle ne montre pas. */
  unreadable: number;
};

/** Ce que la conversation d'un seul tenant sait des sujets au-dessus du sujet en cours. */
export type SujetsPrecedents = {
  /** Le sujet à l'écran, celui qui reçoit les messages. */
  current: SujetAffiche;
  /** Les sujets précédents déjà lus, du plus proche (juste au-dessus) au plus lointain. */
  loaded: readonly SujetPrecedent[];
  /**
   * Il reste au moins un sujet au-dessus, pas encore lu. Null tant que l'écran ne le sait pas :
   * rien ne se dessine alors en haut du sujet en cours, ni séparation, ni présentation.
   */
  more: boolean | null;
  /** La lecture du sujet suivant : aucune, en cours, ou en échec. */
  state: "idle" | "loading" | "error";
  /** Lire le sujet suivant. Sans effet pendant une lecture, après un échec, ou s'il n'en reste pas. */
  loadMore: () => void;
  /** Relire le sujet suivant après un échec. */
  retry: () => void;
  /** Ce que la conversation dit aux lecteurs d'écran du dernier sujet ajouté au-dessus. */
  announcement: { id: number; text: string } | null;
};

/**
 * La date d'une séparation : le jour et le mois, et l'année quand ce n'est pas celle-ci. Dans la
 * langue de l'interface. Exporté pour son test.
 */
export function subjectDate(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(intlLocale(), {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

/**
 * La ligne qui sépare deux sujets : « <titre> · <date> ». Un titre de niveau 2, pour que les lecteurs
 * d'écran passent d'un sujet à l'autre par les titres ; la présentation du collègue IA, en haut de la
 * conversation, est le titre de niveau 1.
 *
 * Le titre d'un sujet précédent est un lien qui le rouvre, en entier, là où l'on peut y écrire. Celui
 * du sujet en cours n'en est pas un : c'est la page.
 *
 * Elle porte aussi ce qui arrive en haut de la conversation : l'échec de la lecture du sujet d'au-
 * dessus, avec **Réessayer**. Dans la même ligne et non dans une ligne à part : le fil garde la place
 * de la personne quand des lignes s'ajoutent au-dessus de la première (`chat-transcript.tsx`), pas
 * quand la première est remplacée.
 */
export const SubjectHeading = memo(function SubjectHeading({
  id,
  title,
  at,
  reopen,
  unreadable = 0,
  error = false,
  onRetry,
}: {
  id: string;
  title: string;
  at: string | null;
  /** Un sujet précédent : son titre le rouvre. */
  reopen: boolean;
  unreadable?: number;
  /** La lecture du sujet d'au-dessus a échoué. */
  error?: boolean;
  onRetry?: () => void;
}) {
  const date = at ? subjectDate(at) : "";
  return (
    <div
      className="flex flex-col items-center gap-2 py-2"
      data-slot="subject-heading"
      data-separation-of={id}
    >
      {error ? <SubjectLoadError onRetry={onRetry} /> : null}
      <div className="flex w-full min-w-0 items-center gap-3 text-muted-foreground text-xs">
        <span aria-hidden="true" className="h-px min-w-6 flex-1 bg-border" />
        <h2 className="flex min-w-0 max-w-[85%] items-baseline gap-1 font-medium">
          {reopen ? (
            <Link
              className="min-w-0 truncate rounded-sm underline decoration-muted-foreground/40 underline-offset-2 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
              params={{ channelId: id }}
              to="/channel/$channelId"
            >
              {title}
            </Link>
          ) : (
            <span className="min-w-0 truncate">{title}</span>
          )}
          {date && at ? (
            <span className="shrink-0">
              <span aria-hidden="true"> · </span>
              <span className="sr-only">, </span>
              <time dateTime={at}>{date}</time>
            </span>
          ) : null}
        </h2>
        <span aria-hidden="true" className="h-px min-w-6 flex-1 bg-border" />
      </div>
      {unreadable > 0 ? (
        <p className="text-center text-muted-foreground text-xs">
          {unreadable === 1
            ? t(
                "Un message de ce sujet n'a pas pu être lu : il n'est pas affiché.",
                "One message in this topic couldn't be read, so it isn't shown.",
              )
            : t(
                `${unreadable} messages de ce sujet n'ont pas pu être lus : ils ne sont pas affichés.`,
                `${unreadable} messages in this topic couldn't be read, so they aren't shown.`,
              )}
        </p>
      ) : null}
    </div>
  );
});

/** L'échec de la lecture du sujet d'au-dessus, en haut de la conversation, et **Réessayer**. */
function SubjectLoadError({ onRetry }: { onRetry?: (() => void) | undefined }) {
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-2 text-destructive text-sm"
      data-slot="subject-load-error"
      role="alert"
    >
      <span>
        {t(
          "Le sujet précédent n'a pas pu être chargé.",
          "Couldn't load the previous topic.",
        )}
      </span>
      {onRetry ? (
        <Button onClick={onRetry} size="sm" variant="outline">
          {t("Réessayer", "Try again")}
        </Button>
      ) : null}
    </div>
  );
}

/** Combien de temps une annonce reste dans la région, avant qu'une même phrase puisse être relue. */
const ANNOUNCE_CLEAR_MS = 10_000;

/**
 * Ce que les lecteurs d'écran entendent quand un sujet précédent s'ajoute au-dessus : une phrase, dans
 * une seule région polie, hors du fil. Les lignes du sujet, elles, s'ajoutent en silence
 * (`aria-live="off"`) : vingt lignes d'un ancien sujet lues d'un trait couvriraient tout le reste.
 */
export function SubjectAnnouncer({
  announcement,
}: {
  announcement: SujetsPrecedents["announcement"];
}) {
  const [shown, setShown] = useState(announcement);
  useEffect(() => {
    setShown(announcement);
    if (!announcement) return;
    const timer = setTimeout(() => setShown(null), ANNOUNCE_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [announcement]);
  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      className="sr-only"
      data-slot="subject-announcer"
    >
      {shown ? <span key={shown.id}>{shown.text}</span> : null}
    </div>
  );
}

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/**
 * Les étapes d'un sujet précédent, en une ligne qui s'ouvre sur chacune, comme dans le sujet en
 * cours. Sans rien qui agisse : ni la carte d'une validation en attente, ni l'interface qu'un outil
 * dessine, ni le fil d'une sous-tâche. Elles appartiennent à un autre sujet, qui se rouvre en entier
 * depuis sa séparation.
 */
export const EarlierSteps = memo(function EarlierSteps({
  steps,
}: {
  steps: readonly ToolItem[];
}) {
  const details = steps.map(stepDetails);
  const issues = details.filter((step) => step.failed || step.refused).length;
  const kinds = [...new Set(details.map((step) => step.kind))];
  return (
    <ToolLine
      bare
      detail={
        issues
          ? `${issues} ${plural(issues, "problème", "problèmes", "issue", "issues")}`
          : undefined
      }
      icon={kinds.length > 0 ? <IconStack kinds={kinds} /> : undefined}
      label={summarise(details)}
    >
      <ol className="space-y-2 py-1">
        {details.map((step) =>
          step.kind === "subtask" ? (
            <PastSubtask key={step.id} step={step} />
          ) : (
            <StepRow active={false} key={step.id} step={step} />
          ),
        )}
      </ol>
    </ToolLine>
  );
});

/** Une sous-tâche ou une consultation d'un sujet précédent : sa ligne, sans ouvrir son fil. */
function PastSubtask({ step }: { step: StepDetails }) {
  return (
    <li className="min-w-0">
      <span className="flex min-w-0 items-center gap-2">
        <StepIcon kind={step.kind} />
        <span className="shrink-0">{step.label}</span>
        {step.detail ? (
          <span className="truncate text-muted-foreground">{step.detail}</span>
        ) : null}
        <StepStatus active={false} step={step} />
      </span>
    </li>
  );
}

/**
 * Ce qu'un outil a dessiné dans un sujet précédent : une ligne, et non l'interface. Elle pourrait
 * agir, et ce qu'elle enverrait irait au sujet en cours ; elle se voit en rouvrant son sujet.
 */
export function EarlierDrawing() {
  return (
    <p className="text-muted-foreground text-sm">
      {t(
        "Le collègue IA a affiché une interface ici : rouvrez le sujet pour la voir.",
        "The Bot showed an interface here: reopen the topic to see it.",
      )}
    </p>
  );
}
