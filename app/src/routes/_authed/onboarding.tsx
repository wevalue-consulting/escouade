import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  redirect,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import * as React from "react";
import { useColleaguesStep } from "@/components/onboarding/colleagues-step";
import { useNameStep } from "@/components/onboarding/name-step";
import {
  type OnboardingStep,
  OnboardingWizard,
} from "@/components/onboarding/onboarding-wizard";
import { welcomeStep } from "@/components/onboarding/welcome-step";
import { currentUserQueryOptions, needsOnboarding } from "@/lib/auth/queries";
import { setColleaguePinnedMutationOptions } from "@/lib/channels/mutations";
import { t } from "@/lib/i18n";
import {
  advanceOnboardingMutationOptions,
  completeOnboardingMutationOptions,
} from "@/lib/onboarding/mutations";
import { setupChecklistQueryOptions } from "@/lib/setup/queries";
import { queryClient } from "@/query-client";

/**
 * Every step, by id, with the number the server stores for it.
 *
 * `POST /api/me/onboarding` keeps a step as an integer, so each id has a number of its own. A
 * number per id, never a position in the list: the name step leaves the list for somebody whose
 * name is known, so a position would mean different steps to different people. 0 is the server's
 * "not started".
 *
 * Le 2 est retiré : c'était l'étape « Réserver une démonstration » de l'amont (OpenBot for
 * Business, calendrier de réservation chargé depuis un tiers), supprimée d'Escouade (#25). Un 2
 * déjà enregistré se lit comme « pas commencé ». Ne jamais redonner ce numéro à une autre étape :
 * une personne arrêtée sur l'ancienne y serait envoyée.
 *
 * Le 4 est « Vos collègues IA » (#84, spec 03 §2), la dernière étape.
 */
const STEP_NUMBER = {
  welcome: 1,
  name: 3,
  colleagues: 4,
} as const;
type StepId = keyof typeof STEP_NUMBER;

const isStepId = (value: unknown): value is StepId =>
  typeof value === "string" && Object.hasOwn(STEP_NUMBER, value);

/** The step a stored number names, or null for "not started" and for a number no step has. */
function stepForNumber(step: number | undefined): StepId | null {
  const found = Object.entries(STEP_NUMBER).find(([, at]) => at === step);
  return found ? (found[0] as StepId) : null;
}

/**
 * The step somebody was last on. Kept in the history entry Continue pushed (`onboardingFrom`), so
 * Back after a reload still pops the entry instead of adding a second one for the same step.
 */
type OnboardingEntry = { onboardingFrom?: unknown };

export const Route = createFileRoute("/_authed/onboarding")({
  staticData: { titre: { ecran: () => t("Bienvenue", "Welcome") } },
  /*
   * WHERE SOMEBODY IS LIVES IN THE ADDRESS. `?step=<id>` is the step on screen, so a reload stays
   * on it, and browser Back and Forward walk the steps. Anything else is ignored.
   */
  validateSearch: (search: Record<string, unknown>): { step?: StepId } => ({
    // Named even when absent: the router lays this over the raw search, so a key left out would
    // keep whatever was typed into the address.
    step: isStepId(search.step) ? search.step : undefined,
  }),
  beforeLoad: async ({ context }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    // Somebody who has finished, or whose deployment tracks no onboarding, has no business here.
    if (!user || !needsOnboarding(user)) {
      throw redirect({ to: "/" });
    }
  },
  component: RouteComponent,
});

/*
 * Escouade (#84, spec 03) : TROIS CLICS AU PLUS JUSQU'À LA CONVERSATION DE DÉPART, deux quand le nom
 * est connu. Bienvenue, le nom, puis « Vos collègues IA », dont le bouton ouvre une conversation avec
 * le collègue que le serveur désigne, où attendent les propositions de première tâche. Chaque
 * étape a « Passer », qui n'écrit rien pour elle.
 *
 * Avant Escouade : two clicks at most into the app. Welcome, then the name. Everything else waits for the app: the
 * setup checklist lives in Settings → Setup, apps are connected from Connections when a Bot needs
 * one, and notifications are offered in a conversation when one would serve, a long turn or a Bot
 * waiting on the person (`NotifyPromptWhenUseful`, Escouade #530), when what they are for is plain.
 *
 * RIEN HORS DU DÉPLOIEMENT. Aucune étape ne charge de ressource venue d'ailleurs (ni calendrier, ni
 * page de l'éditeur d'origine, ni image distante) : vérifié par `app/tests/onboarding-route.test.tsx`.
 */

function RouteComponent() {
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  const search = Route.useSearch();
  const complete = useMutation(completeOnboardingMutationOptions(queryClient));
  const advance = useMutation(advanceOnboardingMutationOptions(queryClient));
  const me = useQuery(currentUserQueryOptions());

  /*
   * A NAME ALREADY KNOWN IS NOT ASKED FOR AGAIN. A sign-in that brought a real name leaves the name
   * step out, and the last step left gets the person in instead.
   *
   * DECIDED ONCE, ON ARRIVAL. Saving the name on the name step makes it known, and deciding again
   * then would drop the step from under its own finish, back to Welcome. `beforeLoad` has the user
   * in the cache before the first render, so the first answer is the real one.
   */
  const [nameKnown] = React.useState(
    () =>
      me.data?.needsName !== true &&
      Boolean(me.data?.name) &&
      me.data?.name !== me.data?.email,
  );
  const ids: StepId[] = [
    "welcome",
    ...(nameKnown ? [] : (["name"] as const)),
    "colleagues",
  ];

  /*
   * The step on screen: the address's, else the one the server saved, else the first. A step not in
   * this person's list (the name step once it is known) reads as the last one they have. Arriving
   * without a step writes it into the address in place, so the entry the person lands on already
   * names its step.
   */
  const reachable = (step: StepId | null | undefined): StepId | undefined => {
    if (!step) return undefined;
    return ids.includes(step) ? step : ids[ids.length - 1];
  };
  const saved = reachable(stepForNumber(me.data?.onboarding?.step));
  const asked = reachable(isStepId(search.step) ? search.step : undefined);
  const current: StepId = asked ?? saved ?? "welcome";
  React.useEffect(() => {
    if (asked !== undefined && asked === search.step) return;
    navigate({ to: "/onboarding", search: { step: current }, replace: true });
  }, [navigate, current, asked, search.step]);

  // Saved wherever the person goes, by Continue, Back or the browser.
  const savedStep = me.data?.onboarding?.step;
  const { mutate: save } = advance;
  React.useEffect(() => {
    if (savedStep === undefined || savedStep === STEP_NUMBER[current]) return;
    /*
     * A save that fails is tried again on the next move, since the saved step still differs. It is
     * said in the console rather than on the step: the person is where they meant to be, and only a
     * reload would show the place was not kept.
     */
    save(STEP_NUMBER[current], {
      onError: (error) =>
        console.warn("Your place in onboarding was not saved.", error),
    });
  }, [current, savedStep, save]);

  /*
   * CONTINUE PUSHES, AND BACK RETURNS THROUGH HISTORY WHEN IT CAN. Continue adds an entry carrying
   * the step it was pressed on, so browser Back walks back a step. The frame's Back pops that entry
   * when it was pushed from the step behind, and otherwise (arriving by a link, say) replaces this
   * entry with the step behind, so history never holds the same step twice in a row.
   */
  const cameFrom = (location.state as OnboardingEntry).onboardingFrom;
  const move = (to: string, way: "forward" | "back") => {
    if (!isStepId(to)) return;
    if (way === "back" && cameFrom === to) {
      router.history.back();
      return;
    }
    const state: Record<string, unknown> =
      way === "forward" ? { onboardingFrom: current } : {};
    navigate({
      to: "/onboarding",
      search: { step: to },
      replace: way === "back",
      state,
    });
  };

  /*
   * THE WAY OUT IS THE LAST STEP'S BUTTON. Escouade (#84) : la dernière étape est « Vos collègues
   * IA ». Son bouton enregistre la fin de l'accueil, puis ouvre une nouvelle conversation avec le
   * collègue qu'il nomme ; « Passer » ouvre la page d'accueil. Le bouton dit « C'est prêt », la page
   * s'efface, et l'application s'ouvre. A completion that fails is said on the step, and the button
   * can be pressed again.
   */
  const reduced = useReducedMotion() === true;
  const [finished, setFinished] = React.useState(false);
  /**
   * Où l'on va en sortant : l'adresse de ce collègue (#505), qui ouvre son sujet en cours, ou un
   * nouveau sujet quand il n'y en a pas encore ; ou la page d'accueil (`""`).
   */
  const [leaving, setLeaving] = React.useState<string | null>(null);
  /*
   * Escouade (#1055) : les collègues que la personne garde dans sa barre sont épinglés d'abord,
   * comme depuis la barre ou **Collègues IA** (une épingle déjà posée n'écrit rien). Un échec arrête
   * là : l'étape le dit, et le bouton peut être pressé de nouveau. L'accueil n'est terminé qu'ensuite.
   */
  const pin = useMutation(setColleaguePinnedMutationOptions(queryClient));
  const finish = async (agentId?: string, kept: readonly string[] = []) => {
    // Une épingle en échec, puis « Passer » : son message ne doit pas rester, ni masquer celui de la
    // fin de l'accueil.
    pin.reset();
    // L'un après l'autre : trois au plus, et l'erreur affichée est celle qui a arrêté.
    for (const id of kept) await pin.mutateAsync({ agentId: id, pinned: true });
    await complete.mutateAsync(undefined);
    setFinished(true);
    await new Promise((resolve) => setTimeout(resolve, reduced ? 150 : 600));
    setLeaving(agentId ?? "");
  };
  React.useEffect(() => {
    if (leaving === null) return;
    // Navigation must also complete in a background tab, where animation frames may pause.
    const timer = setTimeout(
      () =>
        leaving
          ? navigate({
              to: "/bots/$agentId/conversation",
              params: { agentId: leaving },
            })
          : navigate({ to: "/" }),
      reduced ? 0 : 300,
    );
    return () => clearTimeout(timer);
  }, [leaving, navigate, reduced]);

  const name = useNameStep({ onSaved: () => move("colleagues", "forward") });
  /*
   * The checklist says whether there is a Bot computer, and the intro shows one only where there
   * is. Until it answers, the usual case: a computer that is there.
   */
  const { data: checklist } = useQuery(setupChecklistQueryOptions());
  const computerMissing =
    checklist?.rows.find((row) => row.id === "computer")?.status ===
    "needs_setup";

  const finishFailed = pin.error ? (
    <p className="text-sm text-left text-destructive" role="alert">
      {t(
        "Impossible de garder ces collègues IA dans votre barre. Réessayez, ou passez : vous pourrez les épingler plus tard.",
        "Couldn't keep these Bots in your sidebar. Try again, or skip: you can pin them later.",
      )}
    </p>
  ) : complete.error ? (
    <p className="text-sm text-left text-destructive" role="alert">
      {t(
        "Impossible de terminer la configuration. Réessayez.",
        "Couldn't finish setting up. Try again.",
      )}
    </p>
  ) : undefined;

  const colleagues = useColleaguesStep({
    finish: (agentId, kept) =>
      void finish(agentId, kept).catch(() => undefined),
    finished,
    pending: complete.isPending || pin.isPending,
    notice: finishFailed,
  });

  const byId: Record<StepId, OnboardingStep> = {
    welcome: welcomeStep(!computerMissing),
    name,
    colleagues,
  };
  const steps: OnboardingStep[] = ids.map((id) => byId[id]);

  return (
    // Outside `_app` on purpose: no sidebar and no chrome until onboarding is done.
    // The fade runs only after the completion is saved, so a failed save never fades a page the
    // person still needs, and navigation waits for the fade, so the next screen never pops in over
    // a half-faded onboarding.
    <motion.div
      animate={{ opacity: leaving !== null ? 0 : 1 }}
      className={`min-h-svh w-full ${leaving !== null ? "pointer-events-none" : ""}`}
      initial={false}
      transition={{ duration: reduced ? 0 : 0.3, ease: "easeOut" }}
    >
      <OnboardingWizard
        onMove={(to, way) => move(to, way)}
        stepId={current}
        steps={steps}
      />
    </motion.div>
  );
}
