import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import { collegueDesigne } from "@openbot/shared/consultation";
import { de, elide } from "@openbot/shared/elision";
import { humanise } from "@openbot/shared/tool-name";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useContext, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { buttonVariants } from "@/components/ui/button";
import {
  agentListQueryOptions,
  agentReachableQueryOptions,
} from "@/lib/agents/queries";
import { plural, t } from "@/lib/i18n";
import { readToolName } from "@/lib/i18n/tool-words";
import { newId } from "@/lib/new-id";
import { withoutUntrustedEnvelope } from "@/lib/plugins/tool-result";
import {
  confierLeTexte,
  type DemandeAuSpecialiste,
  texteDemanderA,
} from "@/lib/subagents/demander-a";
import { subagentStepsQueryOptions } from "@/lib/subagents/queries";
import { AppAccessCard } from "./app-access-card";
import { toVisibleChatItems, type VisibleChatItem } from "./chat-messages";
import { NomDuConsultantContext } from "./consultant-name";
import {
  type StepDetails,
  StepIcon,
  StepOutput,
  StepRow,
  stepDetails,
} from "./tool-activity";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/** Escouade (#540) : la taille de la tête d'un spécialiste consulté, sur ses lignes. */
export const CONSULTED_FACE = 20;

/**
 * A piece of work a Bot gave to a subagent, as one step of the line its turn's work folds into.
 *
 * A subagent is the same Bot run again on one part of the work, in a thread of its own, so its steps
 * are not in this conversation at all. This row is where the person finds them: one line saying it
 * was a subtask, what it was asked and how it ended, which opens to the task, its answer and each
 * step it took, read from its own thread.
 *
 * IT USED TO BE A CARD. Task, status badge, a clamped answer and a disclosure for its steps, drawn
 * on its own between the question and the answer. A Bot that started three subtasks beside a search
 * drew five boxes for one question, and one that stopped before an approval wore a "Needs your
 * approval" badge with nothing to press while the Bot went on working. Now it is one more thing the
 * Bot did, next to the searches and pages, and the approval card, when there is one, is the Bot's.
 *
 * Its steps are read only once the row is opened. A closed row needs nothing from its thread: how
 * it ended is in the call's own result, and while it works the folded line says so.
 *
 * Called a subtask on screen, because that is what the person is looking at: part of what they
 * asked for, being done on its own. "Agent" is a word OpenBot keeps for software somebody brings.
 *
 * Escouade (#127, spec 01, §3 et §4) : la carte d'une consultation, quand un chef d'équipe nomme un
 * collègue de son équipe (`colleague`). Elle dit qui a été consulté (sa tête et son nom), pour quoi
 * (la tâche envoyée), où en est la consultation (en cours, réponse reçue, arrêtée avant une
 * validation, en échec, refusée) et ce qui est revenu. Elle s'ouvre, comme une sous-tâche, sur les
 * étapes du collègue, lues dans son propre fil, que seule la personne pour qui il a tourné peut lire.
 * Le lien « Demander à <Nom> » ouvre la conversation de la personne avec lui, le texte écrit et non
 * envoyé (`lib/subagents/demander-a.ts`).
 */
export function SubtaskStep({
  step,
  active,
}: {
  step: StepDetails;
  /** The turn this step belongs to is still in flight. */
  active: boolean;
}) {
  const chat = useCopilotChatConfiguration();
  const [open, setOpen] = useState(false);
  const toolCallId = step.subtask?.toolCallId ?? step.id;
  const result = step.subtask?.result ?? null;
  /*
   * Running while its turn is, whichever row it is in: a component the Bot drew in the same step can
   * land below it, and the group is then not the newest row, though the subagent is still working.
   */
  const inFlight = useContext(TurnInFlightContext);
  const running = (active || inFlight) && step.pending;
  const options = subagentStepsQueryOptions({
    toolCallId,
    parentThreadId: chat?.threadId,
    threadId: result?.threadId,
    agentId: chat?.agentId ?? "default",
    live: running,
  });
  const thread = useQuery({
    ...options,
    enabled: open && options.enabled !== false,
  });
  const steps = (thread.data ? toVisibleChatItems(thread.data.messages) : [])
    .filter((item): item is ToolItem => item.kind === "tool")
    .map(stepDetails);
  const count = Math.max(steps.length, result?.steps ?? 0);
  const handedBack =
    result && "handedBack" in result ? result.handedBack : null;
  /*
   * Escouade (#127) : la consultation d'un collègue par un chef d'équipe. Un chef qui se nomme
   * lui-même lance une copie de lui : sa ligne n'en porte pas (`sansSoiMeme`).
   */
  const consultation = step.subtask?.consultation;
  const etat = consultation ? etatDeLaConsultation(step, running) : null;

  return (
    <li className="min-w-0">
      <details
        className="tool-line min-w-0"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5">
          <span
            aria-hidden
            className="tool-line-chevron shrink-0 text-xs text-muted-foreground transition-transform"
          >
            ▸
          </span>
          {consultation && etat ? (
            <LigneDeConsultation
              count={count}
              detail={step.detail}
              etat={etat}
              id={consultation.id}
              nom={consultation.nom}
              running={running}
            />
          ) : (
            <span className="flex min-w-0 items-center gap-2">
              <StepIcon kind="subtask" />
              {/* Shimmers while it works, as every running step does. See `StepRow`. */}
              <span
                className={running ? "shrink-0 tool-line-running" : "shrink-0"}
              >
                {step.label}
              </span>
              {step.detail ? (
                <span className="truncate text-muted-foreground">
                  {step.detail}
                </span>
              ) : null}
              <SubtaskStatus
                count={count}
                handedBack={handedBack !== null}
                running={running}
                step={step}
              />
            </span>
          )}
        </summary>
        <div className="mt-1.5 space-y-2 pl-5">
          {consultation && etat ? (
            <CorpsDeConsultation
              etat={etat}
              id={consultation.id}
              nom={consultation.nom}
              step={step}
            />
          ) : (
            <>
              {step.subtask?.task ? (
                <p className="whitespace-pre-wrap break-words text-muted-foreground">
                  {step.subtask.task}
                </p>
              ) : null}
              {handedBack ? (
                <HandedBack
                  {...handedBack}
                  {...(result?.personne ? { personne: result.personne } : {})}
                />
              ) : null}
              {step.output ? <StepOutput output={step.output} /> : null}
            </>
          )}
          {steps.length ? (
            <ol
              aria-label={
                consultation
                  ? t(
                      `Ce ${elide("que", consultation.nom ?? consultation.id)} a fait`,
                      `What ${consultation.nom ?? consultation.id} did`,
                    )
                  : undefined
              }
              className="space-y-2"
            >
              {steps.map((inner) => (
                <StepRow active={running} key={inner.id} step={inner} />
              ))}
            </ol>
          ) : null}
        </div>
      </details>
    </li>
  );
}

/**
 * Escouade (#1584) : les applications qu'un collègue consulté n'a pas pu utiliser faute d'un geste de
 * la personne (connecter son compte, le reconnecter, demander l'accès). Le refus est resté dans son
 * fil, que personne ne regarde ; le serveur le rend avec la consultation (`aConnecter`). La carte de
 * connexion se dessine ici, sous la ligne du tour, comme une validation en attente : une question
 * que la personne ne voit qu'en dépliant la ligne est une conversation arrêtée sans le dire. Une
 * carte par collègue et par application, pour le collègue consulté.
 */
export function ConnexionsDesConsultations({
  steps,
}: {
  steps: readonly StepDetails[];
}) {
  const vues = new Set<string>();
  const cartes = steps.flatMap((step) => {
    const result = step.subtask?.result;
    if (!result?.colleague) return [];
    return (result.aConnecter ?? []).flatMap((carte) => {
      const cle = `${result.colleague?.id}:${carte.serverId}`;
      if (vues.has(cle)) return [];
      vues.add(cle);
      return [{ cle, carte }];
    });
  });
  return (
    <>
      {cartes.map(({ cle, carte }) => (
        <AppAccessCard key={cle} prompt={carte} />
      ))}
    </>
  );
}

/**
 * Escouade (#127) : les états d'une consultation (spec 01, §4). `non-terminee` s'ajoute à ceux de la
 * spec : le tour du chef s'est arrêté avant que la consultation rende quoi que ce soit (un redémarrage,
 * un arrêt par la personne), et il n'y a rien à faire faire.
 */
export type EtatDeConsultation =
  | "en-cours"
  | "non-terminee"
  | "rendue"
  | "arretee"
  | "en-echec"
  | "refusee";

export function etatDeLaConsultation(
  step: StepDetails,
  running: boolean,
): EtatDeConsultation {
  const result = step.subtask?.result ?? null;
  if (running) return "en-cours";
  if (step.pending) return "non-terminee";
  /*
   * Escouade (#454) : réparée après un Stop (« Maybe run », « Not run »), elle n'a rien rendu : le
   * tour du chef s'est arrêté avant, c'est l'état « non terminée », pas un échec.
   */
  if (step.unfinished) return "non-terminee";
  if (step.refused) return "refusee";
  if (result && "handedBack" in result) return "arretee";
  if (step.failed) return "en-echec";
  return "rendue";
}

/**
 * Escouade (#127) : le collègue consulté, tel que la personne le voit, et si elle peut l'utiliser.
 *
 * Pris dans sa liste de collègues, ou, s'il n'y est pas (masqué, ou plus partagé avec elle), lu à part
 * quand `acces` le demande : `accessible` vaut alors false si le serveur répond qu'il ne lui est pas
 * accessible, et reste inconnu (undefined) tant qu'on ne sait pas, ou si la lecture échoue.
 */
function useCollegueConsulte(id: string, acces: boolean) {
  const liste = useQuery(agentListQueryOptions());
  // Escouade (#1459) : par son identifiant, ou par son nom affiché, comme le serveur le reconnaît.
  const liste_ = liste.data ? collegueDesigne(liste.data, id) : undefined;
  const aPart = useQuery({
    ...agentReachableQueryOptions(id),
    enabled: acces && !liste.isPending && !liste_,
  });
  const profil = liste_ ?? aPart.data ?? undefined;
  const accessible = liste_
    ? true
    : aPart.data === null
      ? false
      : aPart.data
        ? true
        : undefined;
  return { profil, accessible };
}

/**
 * Escouade (#127) : la tête du collègue consulté. Son nom est écrit à côté : la tête ne le redit pas.
 * Escouade (#540) : 20 px, comme sur la ligne repliée de la consultation (`TeteConsultee`).
 */
function TeteDuConsulte({
  id,
  nom,
  running,
}: {
  id: string;
  nom: string;
  running: boolean;
}) {
  const { profil } = useCollegueConsulte(id, false);
  return (
    <span aria-hidden="true" className="contents">
      <BotOrb
        name={nom}
        seed={profil?.avatarSeed || id}
        size={CONSULTED_FACE}
        state={running ? "working" : "idle"}
      />
    </span>
  );
}

/**
 * Escouade (#127) : la ligne d'une consultation, repliée. Qui a été consulté (tête et nom), pour quoi
 * (la tâche, coupée par la ligne), et où elle en est.
 */
function LigneDeConsultation({
  id,
  nom: nomDuResultat,
  detail,
  etat,
  count,
  running,
}: {
  id: string;
  nom: string | undefined;
  detail: string | undefined;
  etat: EtatDeConsultation;
  count: number;
  running: boolean;
}) {
  const { profil } = useCollegueConsulte(id, false);
  const nom = nomDuResultat ?? profil?.name ?? id;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <TeteDuConsulte id={id} nom={nom} running={running} />
      <span className={running ? "shrink-0 tool-line-running" : "shrink-0"}>
        {nom}
      </span>
      {detail ? (
        <span className="truncate text-muted-foreground">{detail}</span>
      ) : null}
      <StatutDeConsultation count={count} etat={etat} />
    </span>
  );
}

/** Escouade (#127) : où en est la consultation, à droite de sa ligne. */
function StatutDeConsultation({
  etat,
  count,
}: {
  etat: EtatDeConsultation;
  count: number;
}) {
  const steps =
    count > 0
      ? ` · ${count} ${plural(count, "étape", "étapes", "step", "steps")}`
      : "";
  switch (etat) {
    case "en-cours":
      return (
        <span className="shrink-0 text-muted-foreground">
          {t(`En cours${steps}`, `In progress${steps}`)}
        </span>
      );
    case "non-terminee":
      return (
        <span className="shrink-0 text-muted-foreground">
          {t("Non terminé", "Not completed")}
        </span>
      );
    case "refusee":
      return (
        <span className="shrink-0 text-destructive">
          {t("Refusée", "Refused")}
        </span>
      );
    case "arretee":
      return (
        <span className="shrink-0 text-muted-foreground">
          {t(
            "Arrêtée avant une lecture à valider",
            "Stopped before a read to approve",
          )}
        </span>
      );
    case "en-echec":
      return (
        <span className="shrink-0 text-warning">
          {t("En échec", "Didn't finish")}
        </span>
      );
    case "rendue":
      return (
        <span className="shrink-0 text-muted-foreground">
          {t(`Réponse reçue${steps}`, `Answered${steps}`)}
        </span>
      );
  }
}

/**
 * Escouade (#127) : la consultation ouverte. La tâche envoyée, puis ce qui est revenu : la réponse,
 * sans l'enveloppe de contenu non fiable écrite pour le chef d'équipe (`StepOutput` la retire), ou le
 * texte écrit pour la personne d'un refus ou d'un échec, ou l'arrêt avant une lecture à valider. Puis
 * le bouton « Demander à <Nom> », sur les trois états où il y a quelque chose à lui faire faire.
 */
function CorpsDeConsultation({
  id,
  nom: nomDuResultat,
  etat,
  step,
}: {
  id: string;
  nom: string | undefined;
  etat: EtatDeConsultation;
  step: StepDetails;
}) {
  const { profil } = useCollegueConsulte(id, false);
  const nom = nomDuResultat ?? profil?.name ?? id;
  // Escouade (spec 16, question 13) : le collègue IA dont le message porte cette carte.
  const consultant = useContext(NomDuConsultantContext);
  const result = step.subtask?.result ?? null;
  const task = step.subtask?.task;
  const handedBack =
    result && "handedBack" in result ? result.handedBack : null;
  const demande: DemandeAuSpecialiste | null =
    etat === "rendue" && result && "answer" in result
      ? { etat, tache: task ?? "", reponse: result.answer }
      : etat === "arretee" && handedBack
        ? { etat, tache: task ?? "", outil: handedBack.tool }
        : etat === "en-echec"
          ? { etat, tache: task ?? "" }
          : null;
  return (
    <>
      {task ? (
        <div className="space-y-0.5">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Tâche envoyée", "Task sent")}
          </p>
          <p className="whitespace-pre-wrap break-words">{task}</p>
        </div>
      ) : null}
      {handedBack ? (
        <HandedBack
          {...handedBack}
          {...(result?.personne ? { personne: result.personne } : {})}
        />
      ) : null}
      {step.output ? (
        <div className="space-y-0.5">
          {etat === "rendue" ? (
            <p className="text-xs font-medium text-muted-foreground">
              {t(`Réponse ${de(nom)}`, `${nom}'s answer`)}
            </p>
          ) : null}
          <StepOutput output={step.output} />
        </div>
      ) : null}
      {demande ? (
        <DemanderA
          demande={demande}
          id={result?.colleague?.id ?? id}
          nom={nom}
          consultant={consultant}
        />
      ) : null}
    </>
  );
}

/**
 * Escouade (#127) : « Demander à <Nom> » (spec 01, §3).
 *
 * UN LIEN, PAS UN BOUTON, sous l'aspect d'un bouton : il mène à une autre page, la nouvelle
 * conversation avec ce collègue, comme le recommande Modern Web Guidance (un contrôle qui fait changer
 * de page est un lien). Le texte y est confié au moment du clic, sous l'identifiant de la conversation
 * qu'il ouvre (`demander-a.ts`) : jamais dans l'adresse. Un clic qui ouvre un autre onglet n'emporte
 * pas le texte, et ne le confie donc pas.
 *
 * Si la personne ne peut pas utiliser ce collègue, pas de lien : la phrase de la spec. Tant qu'on ne
 * sait pas, rien.
 */
function DemanderA({
  id,
  nom,
  demande,
  consultant,
}: {
  id: string;
  nom: string;
  demande: DemandeAuSpecialiste;
  /** Le collègue IA qui a consulté, que le texte nomme. */
  consultant: string | undefined;
}) {
  const { profil, accessible } = useCollegueConsulte(id, true);
  const [conversation] = useState(newId);
  if (accessible === false)
    return (
      <p className="text-muted-foreground">
        {t(
          `Pour faire intervenir ${nom}, adressez-vous à un administrateur.`,
          `To bring in ${nom}, ask an admin.`,
        )}
      </p>
    );
  if (!accessible || !profil) return null;
  return (
    <Link
      className={buttonVariants({ size: "sm", variant: "outline" })}
      onClick={(event) => {
        const autreOnglet =
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey;
        if (!autreOnglet)
          confierLeTexte(conversation, texteDemanderA(demande, consultant));
      }}
      search={{ agent: profil.id }}
      state={{ newConversation: conversation }}
      to="/channel/new"
    >
      {t(`Demander à ${nom}`, `Ask ${nom}`)}
    </Link>
  );
}

/** How the subtask ended, beside its line. A finished one says only how many steps it took. */
function SubtaskStatus({
  step,
  running,
  handedBack,
  count,
}: {
  step: StepDetails;
  running: boolean;
  handedBack: boolean;
  count: number;
}) {
  const steps =
    count > 0
      ? `${count} ${plural(count, "étape", "étapes", "step", "steps")}`
      : "";
  if (running)
    return (
      <span className="shrink-0 text-muted-foreground">
        {steps
          ? t(`Au travail · ${steps}`, `Working · ${steps}`)
          : t("Au travail", "Working")}
      </span>
    );
  if (step.pending)
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Non terminé", "Not completed")}
      </span>
    );
  /*
   * Escouade (#454) : réparée après un Stop, une sous-tâche partie a peut-être travaillé, et pouvait
   * écrire. « Inachevé » la disait en échec.
   */
  if (step.unfinished === "maybe-run")
    return (
      <span className="shrink-0 text-warning">
        {t("Peut-être fait", "Maybe done")}
      </span>
    );
  if (step.unfinished === "not-run")
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Non exécuté", "Not run")}
      </span>
    );
  if (step.unfinished === "allowed")
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Autorisé", "Allowed")}
      </span>
    );
  if (step.refused)
    return (
      <span className="shrink-0 text-destructive">
        {t("Bloqué", "Blocked")}
      </span>
    );
  if (handedBack)
    return (
      <span className="shrink-0 text-muted-foreground">
        {t("Rendu", "Handed back")}
      </span>
    );
  if (step.failed)
    return (
      <span className="shrink-0 text-warning">
        {t("Inachevé", "Didn't finish")}
      </span>
    );
  return steps ? (
    <span className="shrink-0 text-muted-foreground">{steps}</span>
  ) : null;
}

/**
 * The action the subagent stopped before, said plainly. Nothing was done and nobody was asked. The
 * Bot does it itself if it still needs doing, and the person is asked then, on the Bot's own card.
 */
function HandedBack({
  tool,
  args,
  personne,
}: {
  tool: string;
  args: unknown;
  /** Escouade (#82) : ce que la personne lit quand c'est un collègue consulté qui s'est arrêté. */
  personne?: string;
}) {
  const { label, detail } = tool.startsWith("mcp__")
    ? readToolName(tool)
    : { label: humanise(tool.replace(/^computer_/, "")), detail: undefined };
  const lus = argumentsRendus(args);
  const inputs =
    lus && typeof lus === "object" && !Array.isArray(lus)
      ? Object.entries(lus as Record<string, unknown>)
      : [];
  return (
    <section aria-label={t("Rendu", "Handed back")} className="space-y-1">
      <p>
        {personne ??
          t(
            "Il s'est arrêté avant une étape qui demande votre validation. Si l'étape reste à faire, le collègue IA vous le demande dans cette conversation.",
            "It stopped before a step that needs your approval. If the step still needs doing, the Bot asks you in this conversation.",
          )}
      </p>
      <p className="font-medium">
        {label}
        {detail ? t(` sur ${detail}`, ` on ${detail}`) : ""}
      </p>
      {inputs.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-muted-foreground">
          {inputs.map(([key, value]) => (
            <div className="contents" key={key}>
              <dt>{key}</dt>
              <dd className="min-w-0 break-words text-foreground/80">
                {typeof value === "string" ? value : JSON.stringify(value)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

/**
 * Escouade (#82) : les arguments d'un collègue consulté arrivent en texte, dans l'enveloppe de contenu
 * non fiable, puisqu'il les a écrits après avoir pu lire un contenu piégé. La carte les montre comme
 * ceux d'un sous-agent : l'enveloppe retirée, le JSON relu. Un texte qui n'est pas du JSON reste tel
 * quel.
 */
function argumentsRendus(args: unknown): unknown {
  if (typeof args !== "string") return args;
  const texte = withoutUntrustedEnvelope(args);
  try {
    return JSON.parse(texte);
  } catch {
    return texte;
  }
}
