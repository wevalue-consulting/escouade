import {
  offeredOnThisFork,
  summaryFor,
  WEB_HARNESSES,
} from "@openbot/shared/harnesses";
import {
  roleParDefautConnecte,
  roleParDefautIntegre,
} from "@openbot/shared/role-par-defaut";
import {
  IconInfoCircle,
  IconLock,
  IconPlugConnected,
  IconUsers,
} from "@tabler/icons-react";
import {
  type UseQueryResult,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { MotionConfig, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { ColleagueFace } from "@/components/agents/colleague-face";
import { FacePicker, randomFaceSeed } from "@/components/agents/face-picker";
import { HarnessMark } from "@/components/agents/harness-mark";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { RoutinesAppHint } from "@/components/routines/routines-app-hint";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  type AgentFormValues,
  agentFormSchema,
  agentInputFrom,
} from "@/lib/agents/form";
import {
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  isolatedExplained,
  publicComputerOnServices,
} from "@/lib/agents/isolation";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import {
  agentCapabilitiesQueryOptions,
  testAgentConnection,
} from "@/lib/agents/queries";
import { productSubtitle } from "@/lib/agents/subtitle";
import { giveBotApp } from "@/lib/app-access/mutations";
import {
  type GiveableApp,
  giveableAppsQueryOptions,
} from "@/lib/app-access/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isComposing } from "@/lib/composing";
import { ALWAYS_ON_APP } from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { intlLocale, t } from "@/lib/i18n";
import {
  type PluginsPage,
  pluginKeys,
  pluginsPageQueryOptions,
} from "@/lib/plugins/queries";
import { deProduit, PRODUCT } from "@/lib/product-name";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Where a new Bot is made: a wide sheet floating in from the right, so the roster it is being added
 * to stays in view behind it.
 *
 * New Bot details open first. Cancel, Escape and a click outside close the sheet.
 */
export function NewBotSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  /** The new Bot's id, so the caller can take the person to it. */
  onCreated: (agentId: string) => void;
}) {
  return (
    <Sheet
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <SheetContent
        className="gap-0 data-[side=right]:w-[calc(100%-1rem)] data-[side=right]:sm:max-w-2xl"
        showCloseButton={false}
        side="right"
        variant="inset"
      >
        {/* Inside the popup, so it unmounts on close and a reopened sheet starts empty. */}
        <NewBotFlow onCreated={onCreated} />
      </SheetContent>
    </Sheet>
  );
}

/**
 * Details come first; custom agents then choose a framework and verify their endpoint.
 * Advancing from the endpoint also tests it, so there is no separate Test action to forget.
 */
const STEPS = ["about", "runtime", "endpoint"] as const;
// Escouade : seuls les harnais dont ce fork construit l'image, et l'agent qu'on fait déjà tourner.
const OFFERED = WEB_HARNESSES.filter(offeredOnThisFork);
const CONNECTION_OPTIONS = [
  ...OFFERED.filter((harness) => harness.id === "byo-url"),
  ...OFFERED.filter((harness) => harness.id !== "byo-url"),
];
/**
 * Escouade : quand il ne reste qu'une façon de se connecter, l'étape qui la ferait choisir est sautée
 * et l'adresse est demandée tout de suite.
 */
const ONLY_CONNECTION =
  CONNECTION_OPTIONS.length === 1 ? CONNECTION_OPTIONS[0] : undefined;
type Step = (typeof STEPS)[number];

/**
 * Where the Bot runs: on this deployment, or behind a framework somebody hosts.
 *
 * The framework is kept for its connection instructions and default role description. Every framework is reached the same way and stored the same way — an AG-UI address —
 * so the server never hears which was picked.
 */
export type Runtime =
  | { kind: "builtin" }
  | { kind: "managed"; harness: string };

/** Framework name used in default custom-agent instructions. */
function frameworkName(runtime: Runtime): string {
  if (runtime.kind === "builtin") return "Assistant";
  const agUi = t("un agent externe AG-UI", "AG-UI agent");
  if (runtime.harness === "byo-url") return agUi;
  const harness = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return harness ? harness.name : agUi;
}

/**
 * The subtitle under a new Bot's name: what runs it. The product itself for a Bot that runs here, the
 * framework for one picked from the list. Nothing for an agent somebody already runs, since OpenBot
 * cannot know what is behind its address.
 *
 * Escouade (#24) : le produit est celui du paquet (`appConfig.brand.productName`), comme dans
 * l'identité que lit le collègue IA (`server/src/agents/framework.ts`), et le sous-titre est écrit
 * dans la langue de l'interface (`productSubtitle`).
 */
export function poweredBy(runtime: Runtime): string {
  if (runtime.kind === "builtin") return productSubtitle();
  if (runtime.harness === "byo-url") return "";
  const framework = WEB_HARNESSES.find(
    (harness) => harness.id === runtime.harness,
  );
  return framework
    ? t(`Fonctionne avec ${framework.name}`, `Powered by ${framework.name}`)
    : "";
}

/**
 * The role description sent when the person wrote no custom instructions.
 *
 * The server requires one, and for a Bot that runs here it is more than a description: it is the
 * system prompt the Bot runs on. So that one gets a sentence it can actually act on. A Bot somebody
 * else runs takes its instructions from wherever it runs, and gets a plain line saying where.
 */
function defaultInstructions(name: string, runtime: Runtime): string {
  // Escouade (#188) : dans la langue de l'interface à la création. Pour un collègue IA intégré, c'est
  // aussi sa consigne système (`server/src/agents/routes.ts`) : créé en français, il la lit en
  // français, au vouvoiement comme le paquet `service-public`. Escouade (#1448) : les phrases
  // viennent de `shared/role-par-defaut.ts`, d'où la recherche de la barre sait les écarter.
  const phrase =
    runtime.kind === "builtin"
      ? roleParDefautIntegre(name)
      : roleParDefautConnecte(frameworkName(runtime));
  return t(phrase.fr, phrase.en);
}

/**
 * The steps and everything answered in them, held above all three so going Back loses nothing.
 *
 * Every way forward — Continue, Create, or Enter in a field — is the form's submit. Create on the
 * last step makes the Bot. Back never validates; a half answer is fine to leave and come back to.
 *
 * The body is the one part of the sheet that scrolls, and it has to say so: a flex child with
 * `min-h-0` and no overflow of its own shrinks and paints over the footer instead.
 */
function NewBotFlow({ onCreated }: { onCreated: (agentId: string) => void }) {
  const deployment = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const personal = deployment?.edition === "personal";
  const createAgent = useMutation(createAgentMutationOptions(queryClient));
  /*
   * Assumed available while the answer loads, so the common deployment never sees the option flash
   * from disabled to enabled; the server refuses the create either way.
   */
  const { data: capabilities } = useQuery(agentCapabilitiesQueryOptions());
  const builtInAvailable = capabilities?.builtInAvailable ?? true;
  /*
   * Escouade : un collègue IA à adresse externe est réservé aux administrateurs, et le serveur le
   * refuse à tout autre (server/src/agents/external-endpoint.ts). Le bouton n'est donc proposé qu'à
   * eux ; caché tant que la réponse n'est pas là, puisque l'offrir pour le retirer serait pire.
   */
  const admin = useQuery(currentUserQueryOptions()).data?.role === "admin";
  /*
   * A computer of its own: whether this deployment can make one, and whether an administrator lets
   * this person ask. Unavailable until the deployment says otherwise, since promising a computer
   * that cannot be made is the worse mistake; allowed unless the switch says no, since the server
   * refuses a create without it either way.
   */
  const isolationAvailable = capabilities?.isolationAvailable ?? false;
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const isolationAllowed = mine?.capabilities.isolatedComputers !== false;
  /** Shared with the person's own computer unless they tick it. */
  const [isolated, setIsolated] = useState(false);
  const [step, setStep] = useState<Step>("about");
  const [direction, setDirection] = useState(1);
  const [name, setName] = useState("");
  /** Sa tête : une au hasard au départ, la personne en choisit une autre si elle veut. */
  const [face, setFace] = useState(randomFaceSeed);
  const [nameError, setNameError] = useState<string>();
  const [instructions, setInstructions] = useState("");
  /** Private until said otherwise: a Bot shown to everybody by accident is the worse mistake. */
  const [visibility, setVisibility] = useState<Visibility>("private");
  /** Run it here unless the person picks otherwise: the answer that needs nothing set up. */
  const [runtime, setRuntime] = useState<Runtime | null>({ kind: "builtin" });
  const custom = !builtInAvailable;
  const [endpoint, setEndpoint] = useState("");
  const [key, setKey] = useState("");
  /** Whether Continue was pressed on the address, which is when its error becomes worth showing. */
  const [tried, setTried] = useState(false);
  /** Continue on the address is dialling it, before anything is created. */
  const [checking, setChecking] = useState(false);
  /** Why the server could not reach the address on the last Continue, in its own words. */
  const [unreachable, setUnreachable] = useState<string>();
  /** The Bot just made, held for the moment the sheet spends saying so before it hands over. */
  const [createdId, setCreatedId] = useState<string>();
  /**
   * The person's own apps this Bot may use. Ticked unless the person unticks one: an app they
   * connected is one they already use, and a new Bot that cannot reach any of it is no use until
   * somebody finds the Bot page. Kept as what was UNticked so an app that loads late arrives ticked.
   */
  const giveable = useQuery(giveableAppsQueryOptions()).data ?? [];
  /*
   * In the personal edition there is nothing to pick: every Bot gets every tool of every app that is
   * turned on, at its first run (`withPersonalDefaults` in server/src/plugins/personal-defaults.ts),
   * and one Bot can't be left out of one. So the sheet lists every app that is turned on, the same
   * list Connections shows as on, and not only the ones this person could give.
   */
  const turnedOn = useQuery({
    ...pluginsPageQueryOptions(),
    enabled: personal,
  });
  const [leftOut, setLeftOut] = useState<Set<string>>(() => new Set());
  const reduceMotion = useReducedMotion();

  // A deployment with no Bot of its own cannot run one here, so nothing is chosen for the person.
  useEffect(() => {
    if (!builtInAvailable) {
      setRuntime((current) => (current?.kind === "builtin" ? null : current));
    }
  }, [builtInAvailable]);

  /*
   * Read through a ref so the timer below is not restarted by a caller that passes a fresh arrow on
   * every render; the hand-over should happen once, a fixed beat after the Bot exists.
   */
  const onCreatedRef = useRef(onCreated);
  useEffect(() => {
    onCreatedRef.current = onCreated;
  });
  useEffect(() => {
    if (!createdId) return;
    const timer = window.setTimeout(
      () => onCreatedRef.current(createdId),
      reduceMotion ? CREATED_BEAT_REDUCED_MS : CREATED_BEAT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [createdId, reduceMotion]);

  const named = name.trim() !== "";
  const endpointIssue =
    endpoint.trim() === ""
      ? t(
          "Saisissez l'adresse de votre agent externe.",
          "Enter your agent's address.",
        )
      : agentFormSchema.shape.endpoint.safeParse(endpoint).error?.issues[0]
          ?.message;
  const busy = checking || createAgent.isPending;
  /** Escouade (#2106) : le premier champ trop long prend le focus, sa phrase se voit, et rien ne part. */
  const focusTooLong = () => {
    const id =
      excess(name, NAME_MAX) > 0
        ? "new-bot-name"
        : excess(instructions, INSTRUCTIONS_MAX) > 0
          ? "new-bot-instructions"
          : undefined;
    if (!id) return false;
    document.getElementById(id)?.focus();
    // Un long texte agrandit son champ : la phrase, dessous, était hors de l'écran.
    document
      .getElementById(`${id}-too-long`)
      ?.scrollIntoView({ block: "nearest" });
    return true;
  };
  const canContinue =
    !busy &&
    (step === "about"
      ? named && (custom || builtInAvailable)
      : step === "runtime"
        ? runtime?.kind === "managed"
        : endpointIssue === undefined || !tried);

  const go = (to: Step) => {
    setDirection(STEPS.indexOf(to) > STEPS.indexOf(step) ? 1 : -1);
    setTried(false);
    setUnreachable(undefined);
    createAgent.reset();
    setStep(to);
  };

  const create = async (chosen: Runtime) => {
    const managed = chosen.kind === "managed";
    const agent = await createAgent.mutateAsync({
      ...agentInputFrom({
        name: name.trim(),
        title: poweredBy(chosen),
        roleDescription:
          instructions.trim() || defaultInstructions(name.trim(), chosen),
        visibility: personal ? "private" : visibility,
        // A Bot that runs here has no address; whatever was typed on the way past stays behind.
        endpoint: managed ? endpoint.trim() : "",
        authValue: managed ? key : "",
        // Only what the box shows: a tick the person can no longer change is not sent.
        isolated:
          !personal && isolated && isolationAvailable && isolationAllowed,
        avatarSeed: face,
      }),
      // The framework picked from the list, so the Bot is told what runs it. None for an agent
      // somebody already runs, since nobody said what is behind its address.
      ...(managed && chosen.harness !== "byo-url"
        ? { harness: chosen.harness }
        : {}),
    });
    /*
     * The ticked apps, given once the Bot exists. A refusal is not a failed create: the Bot is made,
     * and its page lists every app it could be given with a switch each. So each is tried, none
     * holds up the others, and none stops the hand-over.
     */
    await Promise.allSettled(
      giveable
        .filter((app) => app.key !== ALWAYS_ON_APP && !leftOut.has(app.key))
        .map((app) => giveBotApp({ agentId: agent.id, app: app.key })),
    );
    void queryClient.invalidateQueries({ queryKey: pluginKeys.all });
    setCreatedId(agent.id);
  };

  /** Toward an agent somebody runs: its framework first, or straight to its address when only one is left. */
  const toConnection = () => {
    if (!ONLY_CONNECTION) return go("runtime");
    setRuntime({ kind: "managed", harness: ONLY_CONNECTION.id });
    go("endpoint");
  };

  const advance = () => {
    if (step === "runtime" && runtime) {
      return go("endpoint");
    }
    if (step === "endpoint") return connect();
    if (step === "about")
      return custom ? toConnection() : create({ kind: "builtin" });
  };

  /** Back returns to the previous screen without resetting any answers. */
  const previous = (): Step =>
    step === "endpoint" && !ONLY_CONNECTION ? "runtime" : "about";

  /** Verify the endpoint before creating a custom Bot. */
  const connect = async () => {
    const focusAddress = () =>
      // Focus would otherwise fall to the page while the button below is busy or disabled.
      document.getElementById("new-bot-endpoint")?.focus();
    if (endpointIssue) {
      setTried(true);
      focusAddress();
      return;
    }
    setUnreachable(undefined);
    setChecking(true);
    const verdict = await testAgentConnection(endpoint.trim(), key).finally(
      () => setChecking(false),
    );
    if (!verdict.ok) {
      setUnreachable(verdict.reason);
      focusAddress();
      return;
    }
    if (runtime?.kind === "managed") await create(runtime);
  };

  if (createdId) {
    return (
      <MotionConfig reducedMotion="user">
        <SheetTitle className="sr-only">
          {t("Nouveau collègue IA", "New Bot")}
        </SheetTitle>
        <CreatedView face={face} name={name.trim()} />
      </MotionConfig>
    );
  }

  const submit = () => {
    if (!canContinue || (step === "about" && focusTooLong())) return;
    // The failure is shown from the mutation's own state; nothing more to do with it here.
    void Promise.resolve(advance()).catch(() => undefined);
  };

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      /*
       * Enter in a text field means Continue, handled here rather than left to the browser's
       * implicit submit, because the browser does not ask whether the Enter was a real one. The
       * Enter that confirms a character an input method is composing — Japanese, Chinese, Korean —
       * finishes a character, not the step; WebKit sends it as a submit-worthy Enter regardless.
       * A textarea keeps Enter for its line breaks, and the option buttons keep it for pressing.
       */
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          !(event.target instanceof HTMLInputElement)
        ) {
          return;
        }
        event.preventDefault();
        if (!isComposing(event)) submit();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-6 pt-8 pb-6">
        <MotionConfig reducedMotion="user">
          {/* Shares its layout id with the face on the created view, so it travels there. */}
          <div className="flex items-center gap-3">
            <motion.div className="w-fit" layoutId={FACE_LAYOUT_ID}>
              <ColleagueFace
                name={name.trim() || t("Nouveau collègue IA", "New Bot")}
                seed={face}
                size={40}
                state={busy ? "thinking" : "idle"}
              />
            </motion.div>
            <SheetTitle className="text-2xl font-semibold tracking-tight">
              {t("Nouveau collègue IA", "New Bot")}
            </SheetTitle>
          </div>

          <motion.div
            animate={{ opacity: 1, x: 0 }}
            className="mt-6"
            initial={{ opacity: 0, x: 24 * direction }}
            key={step}
            transition={{ duration: 0.2, ease: "easeOut" }}
          >
            {step === "about" ? (
              <>
                <div className="mb-6">
                  <FacePicker name={name} onChange={setFace} value={face} />
                </div>
                <AboutStep
                  personal={personal}
                  apps={giveable}
                  turnedOn={turnedOn}
                  instructions={instructions}
                  leftOut={leftOut}
                  name={name}
                  nameError={nameError}
                  onApp={(app, used) =>
                    setLeftOut((current) => {
                      const next = new Set(current);
                      if (used) next.delete(app);
                      else next.add(app);
                      return next;
                    })
                  }
                  isolation={{
                    servicesEnabled: deployment?.servicesEnabled,
                    checked: isolated,
                    available: isolationAvailable,
                    allowed: isolationAllowed,
                    onChange: setIsolated,
                  }}
                  onInstructions={setInstructions}
                  onName={(value) => {
                    setName(value);
                    setNameError(undefined);
                  }}
                  onVisibility={setVisibility}
                  visibility={visibility}
                />
                {!builtInAvailable && (
                  <p className="mt-3 text-sm text-muted-foreground">
                    {t(
                      "Un administrateur doit activer l'hébergement intégré avant que vous puissiez faire fonctionner un collègue IA ici.",
                      "An admin must enable built-in hosting before you can run a Bot here.",
                    )}
                  </p>
                )}
              </>
            ) : step === "runtime" ? (
              <RuntimeStep
                onChoose={(chosen) => {
                  setRuntime(chosen);
                  go("endpoint");
                }}
              />
            ) : (
              <EndpointStep
                endpoint={endpoint}
                endpointError={tried ? endpointIssue : unreachable}
                harness={runtime?.kind === "managed" ? runtime.harness : null}
                onEndpoint={(value) => {
                  setEndpoint(value);
                  setTried(false);
                  setUnreachable(undefined);
                }}
                onKey={(value) => {
                  setKey(value);
                  setUnreachable(undefined);
                }}
                secret={key}
              />
            )}
          </motion.div>
        </MotionConfig>

        {createAgent.error ? (
          <p className="mt-6 text-destructive text-sm" role="alert">
            {createAgent.error.message}
          </p>
        ) : null}
      </div>

      <SheetFooter className="flex-row flex-wrap items-center justify-between border-t border-border">
        {step === "about" ? (
          <SheetClose
            render={<Button className="px-4" size="lg" variant="ghost" />}
          >
            {t("Annuler", "Cancel")}
          </SheetClose>
        ) : (
          <Button
            className="px-4"
            disabled={busy}
            onClick={() => go(previous())}
            size="lg"
            type="button"
            variant="ghost"
          >
            {t("Retour", "Back")}
          </Button>
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {step === "about" && builtInAvailable && admin && (
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={() => {
                if (focusTooLong()) return;
                const parsed = agentFormSchema.shape.name.safeParse(name);
                if (!parsed.success) {
                  setNameError(parsed.error.issues[0]?.message);
                  document.getElementById("new-bot-name")?.focus();
                  return;
                }
                setNameError(undefined);
                toConnection();
              }}
            >
              <IconPlugConnected className="size-4" />
              {t("Connecter un agent externe", "Connect a custom agent")}
            </Button>
          )}
          {step !== "runtime" && (
            <Button
              className="px-4"
              disabled={!canContinue}
              size="lg"
              type="submit"
            >
              {checking
                ? t("Vérification…", "Checking…")
                : createAgent.isPending
                  ? t("Création…", "Creating…")
                  : step === "endpoint" || (step === "about" && !custom)
                    ? t("Créer le collègue IA", "Create Bot")
                    : t("Continuer", "Continue")}
            </Button>
          )}
        </div>
      </SheetFooter>
    </form>
  );
}

/** How long the created view holds before handing over to the new Bot's page. */
const CREATED_BEAT_MS = 1600;
/** Shorter with reduced motion: nothing is moving, so the pause is only long enough to read. */
const CREATED_BEAT_REDUCED_MS = 900;
const FACE_LAYOUT_ID = "new-bot-face";

/**
 * The beat between the Bot existing and the person arriving at it.
 *
 * Without it the sheet vanished mid-press and a different page appeared, which read as the form
 * being lost rather than finished. The face that has sat in the corner of every step travels to the
 * middle, grows, settles into its finished state, and the Bot is named as ready. Then the caller
 * closes the sheet and takes the person there.
 *
 * Escouade (#184, spec 10 §2) : c'est la tête du collègue créé, celle choisie dans la fiche, qui
 * glisse jusqu'ici, à la place de l'orbe d'OpenBot. Elle sourit et porte le marqueur « a fini » de
 * la spec 07, qui tient lieu de la coche qu'on ajoutait à l'orbe. Elle garde son nom accessible
 * (« <nom>, a fini »).
 *
 * It is a status, announced once, with nothing to press: closing the sheet now leaves the Bot made
 * and on the roster, which is the same place the hand-over would have led.
 */
function CreatedView({ face, name }: { face: string; name: string }) {
  return (
    <div
      aria-live="polite"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 text-center"
      role="status"
    >
      <motion.div
        layoutId={FACE_LAYOUT_ID}
        transition={{ type: "spring", bounce: 0.25, duration: 0.7 }}
      >
        <ColleagueFace name={name} seed={face} size={88} state="done" />
      </motion.div>
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        initial={{ opacity: 0, y: 8 }}
        transition={{ delay: 0.3, duration: 0.35, ease: "easeOut" }}
      >
        <h2 className="break-words font-semibold text-xl tracking-tight">
          {t(`${name} est prêt`, `${name} is ready`)}
        </h2>
        <p className="mt-1 text-muted-foreground text-sm">
          {t("Ouverture de sa page…", "Taking you to it…")}
        </p>
      </motion.div>
    </div>
  );
}

type Visibility = AgentFormValues["visibility"];

/** The two ways a Bot can be seen, in the words the old wizard used for them. */
const VISIBILITY_OPTIONS: Array<{
  value: Visibility;
  title: string;
  description: string;
  icon: typeof IconLock;
}> = [
  {
    value: "private",
    title: t("Privé", "Private"),
    description: t(
      "Vous seul pouvez le voir et lui parler.",
      "Only you can see it and talk to it.",
    ),
    icon: IconLock,
  },
  {
    value: "public",
    title: t("Public", "Public"),
    description: t(
      "Tout le monde dans votre organisation peut le trouver et l'utiliser.",
      "Everyone in your company can find and use it.",
    ),
    icon: IconUsers,
  },
];

/** Escouade (#2106) : les limites du formulaire, celles que le serveur applique. */
const NAME_MAX =
  agentFormSchema.shape.name.maxLength ?? Number.POSITIVE_INFINITY;
const INSTRUCTIONS_MAX =
  agentFormSchema.shape.instructions.unwrap().maxLength ??
  Number.POSITIVE_INFINITY;

const formatCount = (n: number) => n.toLocaleString(intlLocale());

/** De combien un texte dépasse, compté comme le serveur : sans les espaces du bord. */
function excess(value: string, max: number): number {
  return Math.max(0, value.trim().length - max);
}

/**
 * Escouade (#2106) : un texte trop long reste entier, et la phrase dit de combien le raccourcir.
 *
 * `maxLength` coupait un collage sans le dire : la dernière consigne se perdait. La phrase visible
 * suit la frappe ; celle du lecteur d'écran ne change pas, pour n'être dite qu'une fois. Sa région
 * est toujours dans la page : une région qui apparaît avec son texte n'est pas toujours lue.
 */
function TooLong({
  id,
  value,
  max,
}: {
  id: string;
  value: string;
  max: number;
}) {
  const over = excess(value, max);
  return (
    <>
      {over > 0 && (
        <p id={id} className="text-sm text-destructive">
          {t(
            `Texte trop long de ${formatCount(over)} caractère${over > 1 ? "s" : ""}. Raccourcissez-le : ${formatCount(max)} au plus.`,
            `Too long by ${formatCount(over)} character${over > 1 ? "s" : ""}. Shorten it: ${formatCount(max)} at most.`,
          )}
        </p>
      )}
      <p aria-live="polite" className="sr-only">
        {over > 0 ? t("Texte trop long.", "Text too long.") : ""}
      </p>
    </>
  );
}

/**
 * Shared details for both hosting paths. Name is required; instructions are optional.
 * Visibility sits alongside the name because it does not need a separate screen.
 * Connected apps are selected initially and only shown when some can be granted.
 * In the personal edition the apps are listed, not picked: see {@link EveryAppList}.
 * These choices stay in the parent flow while navigating between screens.
 */
function AboutStep({
  personal,
  apps,
  turnedOn,
  leftOut,
  onApp,
  isolation,
  name,
  nameError,
  instructions,
  visibility,
  onName,
  onInstructions,
  onVisibility,
}: {
  name: string;
  nameError?: string;
  instructions: string;
  visibility: Visibility;
  onName: (value: string) => void;
  onInstructions: (value: string) => void;
  onVisibility: (value: Visibility) => void;
  apps: GiveableApp[];
  turnedOn: UseQueryResult<PluginsPage>;
  leftOut: Set<string>;
  onApp: (app: string, used: boolean) => void;
  isolation: IsolationChoice;
  personal: boolean;
}) {
  const nameTooLong = excess(name, NAME_MAX) > 0;
  const instructionsTooLong = excess(instructions, INSTRUCTIONS_MAX) > 0;
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="new-bot-name">{t("Nom", "Name")}</FieldLabel>
        <Input
          autoComplete="off"
          autoFocus
          id="new-bot-name"
          aria-invalid={nameTooLong || Boolean(nameError)}
          aria-describedby={
            nameTooLong
              ? "new-bot-name-too-long"
              : nameError
                ? "new-bot-name-error"
                : undefined
          }
          onChange={(event) => onName(event.target.value)}
          placeholder={t("Notes de frais", "Expense Review")}
          value={name}
        />
        {nameError && (
          <p
            id="new-bot-name-error"
            role="alert"
            className="text-sm text-destructive"
          >
            {nameError}
          </p>
        )}
        <TooLong id="new-bot-name-too-long" max={NAME_MAX} value={name} />
      </Field>
      <Field>
        <FieldLabel htmlFor="new-bot-instructions">
          {t("Consignes", "Instructions")}
          <span className="font-normal text-muted-foreground">
            {t("Facultatif", "Optional")}
          </span>
        </FieldLabel>
        <Textarea
          autoComplete="off"
          id="new-bot-instructions"
          aria-invalid={instructionsTooLong}
          aria-describedby={
            instructionsTooLong ? "new-bot-instructions-too-long" : undefined
          }
          onChange={(event) => onInstructions(event.target.value)}
          placeholder={t(
            "Vérifier les justificatifs, classer les dépenses et préparer les états de remboursement.",
            "Review receipts, categorize expenses, and prepare reimbursement reports.",
          )}
          rows={5}
          value={instructions}
        />
        <TooLong
          id="new-bot-instructions-too-long"
          max={INSTRUCTIONS_MAX}
          value={instructions}
        />
      </Field>
      {/* Escouade (#84) : sans le lien vers l'édition commerciale de l'amont dans l'édition personnelle. */}
      {personal ? null : (
        <>
          <FieldSet>
            <FieldLegend variant="label">
              {t("Qui peut le voir", "Who can see it")}
            </FieldLegend>
            <div className="grid gap-2 sm:grid-cols-2">
              {VISIBILITY_OPTIONS.map((option) => {
                const Icon = option.icon;
                return (
                  <button
                    aria-pressed={visibility === option.value}
                    className={OPTION_CLASSES}
                    key={option.value}
                    onClick={() => onVisibility(option.value)}
                    type="button"
                  >
                    <Icon className="size-5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block font-medium text-sm">
                        {option.title}
                      </span>
                      <span className="block text-pretty text-muted-foreground text-xs">
                        {option.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </FieldSet>
          <IsolatedOption isPublic={visibility === "public"} {...isolation} />
        </>
      )}
      {personal ? (
        <EveryAppList turnedOn={turnedOn} />
      ) : (
        <FieldSet>
          <FieldLegend variant="label">
            {t("Applications qu'il peut utiliser", "Apps it can use")}
          </FieldLegend>
          <FieldDescription>
            {apps.some((app) => app.key !== ALWAYS_ON_APP)
              ? t(
                  "Il utilise toujours le compte de la personne qui le sollicite.",
                  "It always uses the account of whoever is asking.",
                )
              : t(
                  "Après la création, vérifiez vos Connexions ou demandez à votre administrateur l'accès à une autre application.",
                  "After creating this Bot, check Connections or ask your administrator for access to another app.",
                )}
          </FieldDescription>
          {apps.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {apps.map((app) =>
                app.key === ALWAYS_ON_APP ? (
                  <div
                    className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 p-3 text-sm sm:col-span-2"
                    key={app.key}
                  >
                    <PluginLogo logo={app.logo} />
                    <span className="font-medium">{app.displayName}</span>
                    <RoutinesAppHint />
                  </div>
                ) : (
                  <label
                    className="flex min-w-0 items-center gap-3 rounded-lg bg-muted/50 p-3 text-sm"
                    htmlFor={`new-bot-app-${app.key}`}
                    key={app.key}
                  >
                    <Checkbox
                      checked={!leftOut.has(app.key)}
                      id={`new-bot-app-${app.key}`}
                      onCheckedChange={(checked) =>
                        onApp(app.key, checked === true)
                      }
                    />
                    <PluginLogo logo={app.logo} />
                    <span className="min-w-0 truncate font-medium">
                      {app.displayName}
                    </span>
                  </label>
                ),
              )}
            </div>
          )}
        </FieldSet>
      )}
    </FieldGroup>
  );
}

/**
 * The personal edition's apps: every app that is turned on, by name, with nothing to tick. A new Bot
 * gets all of them, as every Bot has, and turning one off in Connections takes it from every Bot
 * (`EVERY_BOT_REFUSAL` in server/src/plugins/personal-defaults.ts). A box to untick would promise a
 * choice the server doesn't offer.
 */
function EveryAppList({ turnedOn }: { turnedOn: UseQueryResult<PluginsPage> }) {
  if (turnedOn.isPending) return null;
  const servers = turnedOn.data?.servers ?? [];
  return (
    <FieldSet>
      <FieldLegend variant="label">
        {t("Applications qu'il peut utiliser", "Apps it can use")}
      </FieldLegend>
      <FieldDescription>
        {t(
          "Chaque collègue IA peut utiliser chaque application que vous activez dans Connexions.",
          "Every Bot can use every app you turn on in Connections.",
        )}
      </FieldDescription>
      {turnedOn.error ? (
        <p className="text-destructive text-sm" role="alert">
          {t(
            "Vos applications n'ont pas pu être chargées.",
            "Couldn't load your apps.",
          )}
        </p>
      ) : servers.length > 0 ? (
        <ul
          aria-label={t("Applications qu'il peut utiliser", "Apps it can use")}
          className="grid gap-2 sm:grid-cols-2"
        >
          {servers.map((server) => (
            <li
              className={cn(
                "flex items-center gap-3 rounded-lg bg-muted/50 p-3 text-sm",
                server.id === ALWAYS_ON_APP && "flex-wrap sm:col-span-2",
              )}
              key={server.id}
            >
              <PluginLogo logo={server.logo} />
              <span className="min-w-0 truncate font-medium">
                {server.title}
              </span>
              {server.id === ALWAYS_ON_APP ? <RoutinesAppHint /> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </FieldSet>
  );
}

/** The Isolated box's state and what decides whether it can be ticked. */
type IsolationChoice = {
  servicesEnabled: boolean | undefined;
  checked: boolean;
  /** Whether this deployment can make a computer for one Bot. */
  available: boolean;
  /** Whether an administrator lets this person ask for one ("Isolated Bots"). */
  allowed: boolean;
  onChange: (checked: boolean) => void;
};

/**
 * A computer of its own, asked where the Bot is made.
 *
 * One tick rather than a choice of two, because sharing the person's computer is the answer that
 * needs nothing and costs nothing more; Isolated is the exception somebody opts into. What it means
 * is in the tooltip beside it, and for a public Bot that includes who else ends up on that computer.
 *
 * NEVER HIDDEN. Where it cannot be ticked it is drawn disabled with the reason in place of its
 * summary, so somebody who heard about Isolated Bots finds out here why they cannot have one rather
 * than wondering where it went.
 *
 * A label for the word only, not the whole tile, so the tooltip's button beside it does not tick the
 * box when pressed.
 */
function IsolatedOption({
  servicesEnabled,
  checked,
  available,
  allowed,
  isPublic,
  onChange,
}: IsolationChoice & { isPublic: boolean }) {
  const publicComputer =
    isPublic && servicesEnabled !== false
      ? servicesEnabled
        ? publicComputerOnServices()
        : t(
            "Le choix de l'ordinateur dépend des réglages de cette instance.",
            "The computer used depends on this deployment's settings.",
          )
      : null;
  const reason = !available
    ? ISOLATION_UNAVAILABLE
    : !allowed
      ? ISOLATION_NOT_ALLOWED
      : null;
  return (
    <FieldSet>
      <FieldLegend variant="label">
        {t("Son ordinateur", "Its computer")}
      </FieldLegend>
      <div className="flex items-start gap-3 rounded-lg bg-muted/50 p-3">
        <Checkbox
          aria-describedby="new-bot-isolated-summary"
          checked={checked && reason === null}
          className="mt-0.5"
          disabled={reason !== null}
          id="new-bot-isolated"
          onCheckedChange={(next) => onChange(next === true)}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <label
              className={cn(
                "font-medium text-sm",
                reason === null ? "cursor-pointer" : "opacity-50",
              )}
              htmlFor="new-bot-isolated"
            >
              {t("Isolé", "Isolated")}
            </label>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    aria-label={t(
                      "Ce que signifie Isolé",
                      "What Isolated means",
                    )}
                    className="text-muted-foreground"
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <IconInfoCircle className="size-3.5" />
                  </Button>
                }
              />
              <TooltipContent className="block text-pretty">
                {publicComputer ?? isolatedExplained(isPublic)}
              </TooltipContent>
            </Tooltip>
          </div>
          <p
            className="text-pretty text-muted-foreground text-xs"
            id="new-bot-isolated-summary"
          >
            {reason ??
              publicComputer ??
              t(
                "Un ordinateur à lui, au lieu de partager le vôtre.",
                "A computer of its own, instead of sharing yours.",
              )}
          </p>
        </div>
      </div>
    </FieldSet>
  );
}

/**
 * Filled rather than outlined, so the list reads as a set of things to pick and not as a stack of
 * cards. The border is there but transparent until chosen, so choosing one never shifts the rows.
 */
const OPTION_CLASSES =
  "flex w-full items-center gap-3 rounded-lg border border-transparent bg-muted/50 p-3 text-left transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 aria-pressed:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * Choose a custom framework and advance immediately to its connection settings.
 * The heading receives focus on arrival so keyboard and screen-reader users land on the
 * new question rather than the control on the previous screen. The sheet body scrolls;
 * an inner scroller would give this list a second scrollbar.
 */
function RuntimeStep({ onChoose }: { onChoose: (runtime: Runtime) => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <div className="flex flex-col gap-2">
      <h2
        className="mb-2 break-words font-semibold text-lg tracking-tight outline-none"
        ref={heading}
        tabIndex={-1}
      >
        {t("Connecter un agent externe", "Connect a custom agent")}
      </h2>

      {CONNECTION_OPTIONS.map((harness) => (
        <button
          className={OPTION_CLASSES}
          key={harness.id}
          onClick={() => onChoose({ kind: "managed", harness: harness.id })}
          type="button"
        >
          <HarnessMark id={harness.mark} name={harness.name} />
          <span className="min-w-0">
            <span className="block font-medium text-sm">{harness.name}</span>
            <span className="block text-pretty text-muted-foreground text-xs">
              {summaryFor(harness)}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * The address of an agent somebody else runs, and the key it sits behind if it has one.
 *
 * The framework picked on the step before is named at the top so the person can see what they are
 * connecting, but nothing below differs by framework: every one of them is an AG-UI address and is
 * stored the same way.
 *
 * The address takes focus on arrival rather than the heading, as the name does on the first step: it
 * is the one thing this step asks for, and its label says what it is.
 *
 * Whether it answers is checked when Continue is pressed, by the server rather than the browser,
 * because the server is what will dial it on every run. An agent on this machine has to be reachable
 * from there, which is the one thing the browser cannot tell. Why it could not be reached arrives as
 * this field's error.
 */
function EndpointStep({
  harness,
  endpoint,
  secret,
  endpointError,
  onEndpoint,
  onKey,
}: {
  harness: string | null;
  endpoint: string;
  secret: string;
  endpointError?: string;
  onEndpoint: (value: string) => void;
  onKey: (value: string) => void;
}) {
  // Escouade : « An agent you already run » ne nomme aucun framework ; il n'a plus de pastille, et
  // c'est désormais le seul choix, fait sans que la personne ait eu à le faire.
  const chosen = WEB_HARNESSES.find(
    (entry) => entry.id === harness && entry.id !== "byo-url",
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        {chosen ? (
          <span className="inline-flex w-fit items-center gap-2 rounded-lg bg-muted/50 py-1 pr-2.5 pl-1.5 text-sm">
            <HarnessMark id={chosen.mark} name={chosen.name} />
            {chosen.name}
          </span>
        ) : null}
        <h2 className="break-words font-semibold text-lg tracking-tight">
          {t("À quelle adresse le joindre ?", "Where can it be reached?")}
        </h2>
      </div>

      <FieldGroup>
        <Field data-invalid={endpointError ? true : undefined}>
          <FieldLabel htmlFor="new-bot-endpoint">
            {t("Adresse de l'agent externe", "Agent address")}
          </FieldLabel>
          <Input
            aria-invalid={endpointError ? true : undefined}
            autoComplete="off"
            autoFocus
            id="new-bot-endpoint"
            inputMode="url"
            onChange={(event) => onEndpoint(event.target.value)}
            placeholder={t(
              "https://votre-agent.example.fr/ag-ui",
              "https://your-agent.example.com/ag-ui",
            )}
            value={endpoint}
          />
          {endpointError ? (
            <FieldError
              className="text-pretty"
              errors={[{ message: endpointError }]}
            />
          ) : (
            <FieldDescription>
              {t(
                `Tout agent externe compatible AG-UI convient. ${PRODUCT} s'y connecte : il doit donc être joignable depuis le serveur ${deProduit()}.`,
                `Any agent that speaks AG-UI works. ${PRODUCT} connects to it, so it has to be reachable from ${PRODUCT}'s server.`,
              )}
            </FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="new-bot-key">
            {t("Clé", "Key")}
            <span className="font-normal text-muted-foreground">
              {t("Facultatif", "Optional")}
            </span>
          </FieldLabel>
          <Input
            autoComplete="off"
            id="new-bot-key"
            onChange={(event) => onKey(event.target.value)}
            placeholder="Bearer …"
            type="password"
            value={secret}
          />
          <FieldDescription>
            {t("Envoyée dans un en-tête ", "Sent as an ")}
            <code>Authorization</code>
            {t(
              " à chaque requête, et conservée chiffrée.",
              " header with every request, and stored encrypted.",
            )}
          </FieldDescription>
        </Field>
      </FieldGroup>
    </div>
  );
}
