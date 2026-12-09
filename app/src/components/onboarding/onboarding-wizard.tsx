import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";
import {
  EASE_OUT,
  ENTRANCE_RISE_PX,
  ENTRANCE_SECONDS,
  LEAVE_SECONDS,
} from "@/lib/motion";
import { OnboardingFrame, StepTitle } from "./onboarding-frame";

/**
 * One step: an id that outlives the list changing around it, its name in the step list, its words
 * and its picture, and what its buttons say and do. Ids are this app's own fixed words, which is
 * what lets them sit in a selector unescaped.
 *
 * TWO HALVES, BECAUSE A DESKTOP SHOWS THEM SIDE BY SIDE. `intro` is the step's heading (an `h1`),
 * its sentence and any control that belongs with them; `demo` is what it shows. From `lg` up the
 * intro sits on the left and the demo fills the right; below, the demo follows
 * the intro, or comes first where `demoFirst` says so (the name step, under its face).
 *
 * The buttons are the frame's, so a step describes them rather than drawing them: the primary's
 * words where the step has its own action ("Turn on notifications"), and what that action does
 * given the move to the next step. A step with a form in its words has the primary submit it
 * (`primaryForm`), so its button sits where every other step's does, with Back beside it.
 */
export type OnboardingStep = {
  id: string;
  /**
   * The step's name: its heading, and its name in the list of steps, so the two always match. A
   * `StepIntro` without a `title` of its own draws this.
   */
  title: string;
  intro: () => ReactNode;
  demo?: () => ReactNode;
  /** Below `lg`, the demo above the intro rather than after it. */
  demoFirst?: boolean;
  /** Escouade (#530) : below `lg`, no demo: the step's words fill a phone's screen on their own. */
  demoFromLg?: boolean;
  /** The primary's words here. "Continue" when absent. */
  primaryLabel?: string;
  /** What the primary does, given the move to the next step. Moving on when absent. */
  onPrimary?: (next: () => void) => void;
  /**
   * The id of a form in the step's words that the primary submits, in place of `onPrimary`: the
   * name step's. The form's own submit handler decides what happens.
   */
  primaryForm?: string;
  /** The primary reads as done, green with a check. */
  primaryDone?: boolean;
  /** The primary is waiting on something, such as the browser's permission prompt. */
  primaryPending?: boolean;
  primaryDisabled?: boolean;
  /** Something the step has to say right above its buttons, such as why the button became Next. */
  notice?: ReactNode;
  /**
   * Escouade (#84) : ce que fait « Passer » ici. Aller à l'étape suivante sans rien faire quand
   * absent ; la dernière étape dit où il mène.
   */
  onSkip?: (next: () => void) => void;
  skipDisabled?: boolean;
};

/**
 * Escouade (#536) : une étape entre comme tout ce qui entre (mouvement « Signature ») : en fondu, en
 * montant de quelques pixels, sur la courbe calme. Le cadre autour reste immobile : seul le contenu
 * bouge.
 *
 * L'étape qui part s'efface plus vite qu'arrive la nouvelle, sans bouger. Quand le texte de la
 * nouvelle devient lisible, celui de l'ancienne est déjà presque transparent : on ne lit pas les deux
 * ensemble. Avant, deux fondus de 300 ms se croisaient, et l'ancien titre se lisait encore sous le
 * nouveau à mi-chemin.
 *
 * `transform` en entier plutôt que le raccourci `y` de `motion`, qui n'est pas accéléré.
 */
const variants = {
  initial: { opacity: 0, transform: `translateY(${ENTRANCE_RISE_PX}px)` },
  active: {
    opacity: 1,
    transform: "translateY(0px)",
    transition: { duration: ENTRANCE_SECONDS, ease: EASE_OUT },
  },
  exit: {
    opacity: 0,
    transition: { duration: LEAVE_SECONDS, ease: EASE_OUT },
  },
};

/** Sous mouvement réduit, rien ne bouge, pas même un fondu : l'étape change d'un coup. */
const still = {
  active: { opacity: 1 },
  exit: { opacity: 0, transition: { duration: 0 } },
};

/** A pane that changes with the step, keyed on the step so the old one can leave. */
function Pane({
  stepId,
  children,
  attribute,
}: {
  stepId: string | undefined;
  children: ReactNode;
  attribute: "data-step" | "data-step-demo";
}) {
  const reduce = useReducedMotion() === true;
  return (
    <AnimatePresence initial={false} mode="popLayout">
      <motion.div
        animate="active"
        className="w-full min-w-0"
        exit="exit"
        initial={reduce ? false : "initial"}
        key={stepId}
        variants={reduce ? still : variants}
        {...{ [attribute]: stepId }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

/**
 * The steps, moved through one at a time inside {@link OnboardingFrame}.
 *
 * WHERE SOMEBODY IS, BY ID. The list can change around the step on screen: a step is left out for
 * one person and not another, such as the name step once the name is known. Held as an index, their
 * place would slide; held as an id, the step they are on stays the step they are on, and only the
 * list around it changes.
 *
 * WHO HOLDS THE ID. The route does, through `stepId` and `onMove`, because the step lives in the
 * address (`?step=`) so that a reload, browser Back and a consent's return all land on the right
 * one. Without `onMove` the wizard keeps the id itself, from `initialStepId`.
 *
 * HOW FAR SOMEBODY HAS COME. Every step up to the furthest one they have been on can be picked
 * from the desktop's step list; the ones after it cannot, because nobody has seen them yet.
 *
 * FOCUS FOLLOWS THE STEP. A change of step replaces the heading, the picture and the buttons, so
 * the element that had focus either vanished or now means something else. Focus moves to the new
 * step's heading, which a screen reader then reads, and the first draw leaves focus alone. Motion
 * respects the reader's reduced-motion setting: nothing moves, and the step changes at once.
 */
export function OnboardingWizard({
  steps,
  stepId: heldStepId,
  onMove,
  initialStepId,
  notice,
}: {
  steps: OnboardingStep[];
  /** The step to show, when the caller holds it. */
  stepId?: string;
  /** Asked to move to another step, when the caller holds it. */
  onMove?: (to: string, way: "forward" | "back") => void;
  initialStepId?: string;
  /** Said above the buttons on every step, such as a save that failed. */
  notice?: ReactNode;
}) {
  const [own, setOwn] = useState(() => initialStepId ?? steps[0]?.id ?? "");
  const current = heldStepId ?? own;
  const container = useRef<HTMLDivElement>(null);

  // A step that left the list (the server's answer changed) falls back to the first, never to nothing.
  const found = steps.findIndex((step) => step.id === current);
  const index = found === -1 ? 0 : found;
  const step = steps[index];

  /*
   * The furthest step reached, by id, so a change in the list around it does not shift it. Every
   * step up to it can be picked from the list.
   */
  const visited = useRef(new Set<string>());
  if (step) visited.current.add(step.id);
  const reachedAt = steps.reduce(
    (furthest, candidate, at) =>
      visited.current.has(candidate.id) ? Math.max(furthest, at) : furthest,
    index,
  );

  const go = (to: number) => {
    const target = steps[to];
    if (!target || to === index) return;
    if (onMove) onMove(target.id, to > index ? "forward" : "back");
    else setOwn(target.id);
  };
  /*
   * On from the step this was handed to, not from whichever step is current when it runs: a step
   * that moves on after a beat must not skip a step if the person pressed Back during that beat.
   */
  const showing = useRef(step?.id);
  showing.current = step?.id;
  const from = step?.id;
  const next = () => {
    if (showing.current !== from) return;
    go(index + 1);
  };

  /*
   * Keyed on the id, not the step object: the list is rebuilt on every render of the route, and a
   * fresh object would pull focus back to the heading each time anything on the page changed, such
   * as the checklist's answer arriving while somebody tabs through it. The first draw is skipped,
   * so arriving on a page leaves focus where the browser put it.
   */
  const stepId = step?.id;
  const arrivedOn = useRef(stepId);
  const moved = useRef(false);
  useEffect(() => {
    if (!stepId) return;
    if (!moved.current && stepId === arrivedOn.current) return;
    moved.current = true;
    // The new heading starts at the top, on the page and in the desktop's picture pane.
    window.scrollTo?.({ top: 0 });
    const frame = container.current;
    const demo = frame?.querySelector<HTMLElement>("[data-onboarding-demo]");
    if (demo) demo.scrollTop = 0;
    const heading = frame?.querySelector<HTMLElement>(
      `[data-step="${stepId}"] h1`,
    );
    if (!heading) return;
    // Focusable by script only, so it is not a stop when tabbing through the page.
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [stepId]);

  return (
    <MotionConfig
      reducedMotion="user"
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
    >
      <div className="contents" ref={container}>
        <OnboardingFrame
          demo={
            step?.demo ? (
              <Pane attribute="data-step-demo" stepId={step.id}>
                {step.demo()}
              </Pane>
            ) : null
          }
          demoFirst={step?.demoFirst === true}
          demoFromLg={step?.demoFromLg === true}
          index={index}
          intro={
            <Pane attribute="data-step" stepId={step?.id}>
              <StepTitle.Provider value={step?.title}>
                {step?.intro()}
              </StepTitle.Provider>
            </Pane>
          }
          notice={
            step?.notice || notice ? (
              <>
                {step?.notice}
                {notice}
              </>
            ) : undefined
          }
          onBack={() => go(index - 1)}
          onPick={(at) => {
            if (at <= reachedAt) go(at);
          }}
          primary={{
            label: step?.primaryLabel ?? t("Continuer", "Continue"),
            disabled:
              step?.primaryDisabled === true || step?.primaryPending === true,
            done: step?.primaryDone === true,
            pending: step?.primaryPending === true,
            form: step?.primaryForm,
            onClick: () => {
              if (step?.onPrimary) return step.onPrimary(next);
              next();
            },
          }}
          reached={reachedAt}
          skip={{
            label: t("Passer", "Skip"),
            disabled: step?.skipDisabled === true,
            onClick: () => {
              if (step?.onSkip) return step.onSkip(next);
              next();
            },
          }}
          titles={steps.map((candidate) => candidate.title)}
        />
      </div>
    </MotionConfig>
  );
}
