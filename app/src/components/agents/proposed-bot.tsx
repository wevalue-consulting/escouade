import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import type { AgentFormValues } from "@/lib/agents/form";
import {
  type BotCardOutcome,
  botCardAnswer,
  botCardOutcome,
  checkProposal,
  type ProposedBot,
} from "@/lib/agents/proposal";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/**
 * The coworker a Bot has written, put in front of the person before it exists.
 *
 * WHY THERE IS A CARD AT ALL. A coworker is not a document: the role description below becomes a
 * standing instruction handed to a model on every turn in every channel it is in, and it was written
 * by something that was told about the job second-hand. So the same rule the template consent screen
 * follows applies here — the whole of that text is shown, unabridged and unclipped, before anything
 * is created, because a person cannot agree to instructions they were not shown.
 *
 * The whole tool is this card. There is no handler behind it: the run suspends here, and nothing is
 * written until a button is pressed.
 *
 * WHAT IT DELIBERATELY CANNOT DO. No address, no connector, no tool, no boundary and no visibility
 * change. The coworker arrives private, holding whatever skills were agreed and nothing else, and
 * everything it might reach is granted afterwards on its profile by somebody who may. A card that
 * could grant capability would make "ask the Bot for it" the fastest route around the screens that
 * exist to decide it.
 */

/** What creating actually did, since creating and granting are two calls and one can fail alone. */
export type CreatedBot = {
  agentId: string;
  name: string;
  granted: string[];
  failed: string[];
};

export type ProposedBotCardProps = {
  /** Partial while the model is still streaming the arguments. */
  args: Partial<ProposedBot>;
  /**
   * A coworker already here whose name this one reuses, when there is one.
   *
   * Drives the wording and nothing else. Names do not have to be unique, so this is not a refusal —
   * it is the fact somebody needs in order to notice they are about to end up with two Renewal Desks
   * on one roster and no way to tell them apart in a channel list.
   */
  clashes?: { title: string; ownership: string };
  /**
   * Escouade (#1966) : parmi les compétences proposées, celles que seul un administrateur peut donner.
   * La carte le dit avant la création, et ne les compte pas parmi celles du collègue IA.
   */
  adminOnly?: readonly string[];
  /** Answering resumes the Bot. Absent while streaming, and once this card has been answered. */
  respond?: (result: unknown) => Promise<void>;
  /** The recorded answer, once there is one. Completed cards show it instead of controls. */
  result?: string;
  create: (values: AgentFormValues, skills: string[]) => Promise<CreatedBot>;
};

export function ProposedBotCard({
  args,
  clashes,
  adminOnly = [],
  respond,
  result,
  create,
}: ProposedBotCardProps) {
  const [sending, setSending] = useState<"create" | "decline" | null>(null);
  /**
   * A refusal from the server, kept on the card rather than answered with.
   *
   * The run stays suspended, because both things worth doing next need it to be — pressing again
   * after whatever the refusal named has been dealt with, or declining. Answering the tool with the
   * error would end the turn and leave the person retyping their request.
   */
  const [refusal, setRefusal] = useState<string | null>(null);

  if (result !== undefined) {
    /*
     * The coworker read back out of the answer rather than out of state. This card is re-rendered
     * from the transcript on every reload, when whatever this component remembered is gone; the id
     * is the server's, so unlike a skill's slug it is not in the arguments either. See
     * `createdBotIdIn`.
     */
    return <Finished name={args.name} outcome={botCardOutcome(result)} />;
  }

  if (!respond) {
    return (
      <GalleryFrame title={titleFor(args.name, clashes)}>
        <p className="text-muted-foreground text-sm">
          {t("Rédaction du collègue IA…", "Writing the Bot…")}
        </p>
      </GalleryFrame>
    );
  }

  const checked = checkProposal(args);
  if (!checked.ok) {
    return <Unwritable problems={checked.problems} respond={respond} />;
  }
  const { values } = checked;
  const skills = checked.skills.filter((slug) => !adminOnly.includes(slug));
  const left = checked.skills.filter((slug) => adminOnly.includes(slug));

  const make = async () => {
    setSending("create");
    setRefusal(null);
    let outcome: CreatedBot;
    try {
      outcome = await create(values, skills);
    } catch (cause) {
      // Left on the card with the buttons still live. See `refusal` above.
      setSending(null);
      setRefusal(
        cause instanceof Error
          ? cause.message
          : t("Le collègue IA n'a pas été créé.", "The Bot wasn't created."),
      );
      return;
    }
    /*
     * Pressing again is not offered from here on: the coworker exists, and a second press would make
     * a second one. The answer carries its id, which is what the completed card links to.
     */
    await answer(
      respond,
      botCardAnswer.created({ ...outcome, adminOnly: left }),
    );
  };

  const decline = async () => {
    setSending("decline");
    await answer(respond, botCardAnswer.declined());
  };

  return (
    <GalleryFrame
      action={
        <Badge tone="caution">
          {t("En attente de vous", "Waiting on you")}
        </Badge>
      }
      caption={
        clashes
          ? t(
              `Il existe déjà un collègue IA ${clashes.title}, ${ownershipFr(clashes.ownership)}. Deux collègues IA du même nom sont difficiles à distinguer.`,
              `There's already a ${clashes.title}, and it's ${clashes.ownership === "the deployment's" ? `built into ${PRODUCT}` : clashes.ownership}. Two Bots with the same name are hard to tell apart.`,
            )
          : t(
              "Rien n'est créé tant que vous n'appuyez pas sur « Le créer ».",
              "Nothing is created until you press Create it.",
            )
      }
      title={titleFor(values.name, clashes)}
    >
      <dl className="grid grid-cols-[minmax(0,7rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="truncate text-muted-foreground">{t("Nom", "Name")}</dt>
        <dd className="min-w-0 break-words font-medium">{values.name}</dd>
        <dt className="truncate text-muted-foreground">
          {t("Fonction", "Job")}
        </dt>
        <dd className="min-w-0 break-words">{values.title}</dd>
        <dt className="truncate text-muted-foreground">
          {t("Compétences", "Skills")}
        </dt>
        <dd className="min-w-0 break-words">
          {skills.length > 0 ? (
            <span className="font-mono text-xs">
              {skills.map((slug) => `/${slug}`).join(", ")}
            </span>
          ) : (
            <span className="text-muted-foreground">{t("Aucune", "None")}</span>
          )}
        </dd>
      </dl>

      {left.length > 0 ? (
        <p className="mt-2 text-muted-foreground text-xs">{askAnAdmin(left)}</p>
      ) : null}

      <p className="mt-3 text-muted-foreground text-xs">
        {t(
          "Ses consignes. Il les suit à chaque réponse.",
          "Its instructions. It follows these every time it replies.",
        )}
      </p>
      {/*
       * Scrolled rather than clamped, and the distinction is the whole point of the card. A clamp
       * hides the second half of an instruction that will run on somebody's behalf from the one
       * person being asked to agree to it; a scroller keeps every character reachable.
       */}
      <p className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
        {values.roleDescription}
      </p>

      <p className="mt-2 text-muted-foreground text-xs">
        {t(
          "Il démarre en privé, sans application. Les applications s'ajoutent ensuite sur sa page.",
          "It starts private, with no apps. Apps are added on its page afterwards.",
        )}
      </p>

      {refusal ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {refusal}
        </p>
      ) : null}

      <div className="mt-4 flex justify-end gap-2">
        <Button
          disabled={Boolean(sending)}
          onClick={() => void decline()}
          size="sm"
          variant="outline"
        >
          {sending === "decline" ? "…" : t("Ne pas créer", "Don't create")}
        </Button>
        <Button
          disabled={Boolean(sending)}
          onClick={() => void make()}
          size="sm"
        >
          {sending === "create"
            ? t("Création…", "Creating…")
            : t("Le créer", "Create it")}
        </Button>
      </div>
    </GalleryFrame>
  );
}

function titleFor(
  name: string | undefined,
  clashes: { title: string } | undefined,
): string {
  const trimmed = name?.trim();
  if (!trimmed) {
    return clashes
      ? t("Créer un nouveau collègue IA, encore", "Create a new Bot, again")
      : t("Créer un nouveau collègue IA", "Create a new Bot");
  }
  return clashes
    ? t(`Créer ${trimmed}, encore`, `Create ${trimmed}, again`)
    : t(`Créer ${trimmed}`, `Create ${trimmed}`);
}

/** Escouade (#1966) : avant la création comme après, la même phrase. */
function askAnAdmin(slugs: readonly string[]): string {
  const names = slugs.map((slug) => `/${slug}`).join(", ");
  return t(
    `À demander à un administrateur : ${names}. Lui seul donne les compétences de l'espace de travail.`,
    `Ask an admin for: ${names}. Only an admin adds the workspace's skills.`,
  );
}

/** Whose the clashing Bot is, in French. `ownership` is English because the model reads it too. */
function ownershipFr(ownership: string): string {
  if (ownership === "yours") return "qui vous appartient";
  if (ownership === "the deployment's") return `intégré à ${PRODUCT}`;
  if (ownership === "somebody else's")
    return "qui appartient à quelqu'un d'autre";
  return ownership;
}

/**
 * Where the next step happens.
 *
 * The profile rather than a channel, because it is the screen that answers both remaining questions
 * — what this coworker may reach, and whether anybody else can see it — and it carries the control
 * that opens a conversation.
 */
function TalkToIt({
  agentId,
  name,
}: {
  agentId: string;
  name: string | undefined;
}) {
  return (
    <Link
      className="mt-2 inline-block text-sm underline underline-offset-4"
      params={{ agentId }}
      to="/bots/$agentId"
    >
      {t(
        `Ouvrir ${name?.trim() || "le collègue IA"}`,
        `Open ${name?.trim() || "the Bot"}`,
      )}
    </Link>
  );
}

/**
 * Escouade (#1965) : la carte terminée, dite à la personne. Jamais la réponse enregistrée : elle est
 * écrite pour le modèle, en anglais, avec ses consignes. Ni « encore » dans le titre : l'homonyme
 * qu'on trouve maintenant dans la liste est le collègue IA que cette carte vient de créer.
 */
function Finished({
  name,
  outcome,
}: {
  name: string | undefined;
  outcome: BotCardOutcome;
}) {
  if (outcome.kind === "unwritable") return <NotCreatedAsWritten />;
  const nom = name?.trim() || t("Le collègue IA", "The Bot");
  if (outcome.kind === "declined")
    return (
      <GalleryFrame
        action={<Badge tone="neutral">{t("Non créé", "Not created")}</Badge>}
        title={titleFor(name, undefined)}
      >
        <p className="text-sm">
          {t(
            "Vous ne l'avez pas créé. Dites ce qu'il faut changer pour en revoir la proposition.",
            "You didn't create it. Say what to change to see a new proposal.",
          )}
        </p>
      </GalleryFrame>
    );
  if (outcome.kind === "inconnue")
    return (
      <GalleryFrame
        action={<Badge tone="neutral">{t("Terminé", "Done")}</Badge>}
        title={titleFor(name, undefined)}
      >
        <p className="text-sm">
          {t(
            "Cette proposition n'attend plus de réponse. La page Collègues IA montre s'il a été créé.",
            "This proposal is no longer waiting for an answer. The Bots page shows whether it was created.",
          )}
        </p>
      </GalleryFrame>
    );
  const commandes = (slugs: string[]) =>
    slugs.map((slug) => `/${slug}`).join(", ");
  return (
    <GalleryFrame
      action={<Badge tone="neutral">{t("Créé", "Created")}</Badge>}
      title={t(`${nom} est créé`, `${nom} is created`)}
    >
      <div className="space-y-1 text-sm">
        <p>
          {t(
            "Vous pouvez lui écrire dès maintenant. Il est privé et n'a pas encore d'application : vous les ajoutez sur sa page.",
            "You can write to it now. It's private and has no apps yet: you add them on its page.",
          )}
        </p>
        {outcome.granted.length > 0 ? (
          <p>
            {t(
              `Compétences données : ${commandes(outcome.granted)}.`,
              `Skills added: ${commandes(outcome.granted)}.`,
            )}
          </p>
        ) : null}
        {outcome.failed.length > 0 ? (
          <p>
            {t(
              `Compétences non données : ${commandes(outcome.failed)}. Seul un administrateur peut donner une compétence qui n'est pas à vous.`,
              `Skills not added: ${commandes(outcome.failed)}. Only an admin can add a skill that isn't yours.`,
            )}
          </p>
        ) : null}
        {outcome.adminOnly.length > 0 ? (
          <p>{askAnAdmin(outcome.adminOnly)}</p>
        ) : null}
      </div>
      {outcome.agentId ? (
        <TalkToIt agentId={outcome.agentId} name={name} />
      ) : null}
    </GalleryFrame>
  );
}

/**
 * A proposal that cannot be created as written.
 *
 * Answered rather than shown as a question, because there is nothing for the person to decide: the
 * fields are wrong in a way the model can fix, and the problems name their field so it can. The card
 * still appears, so the transcript has no silent gap where a coworker was nearly made.
 */
function Unwritable({
  problems,
  respond,
}: {
  problems: string[];
  respond: (result: unknown) => Promise<void>;
}) {
  /**
   * Answered once, guarded by a ref rather than by the dependency list.
   *
   * `problems` is rebuilt from the arguments on every render and the grant queries behind this card
   * poll, so a value-equal array arrives as a new identity every few seconds. Left to the deps, this
   * would answer the same tool call again on each of them.
   */
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current) return;
    answered.current = true;
    void answer(respond, botCardAnswer.unwritable(problems));
  }, [problems, respond]);

  return <NotCreatedAsWritten />;
}

/** Pendant la réécriture, et après un rechargement. */
function NotCreatedAsWritten() {
  return (
    <GalleryFrame
      action={<Badge tone="neutral">{t("Non créé", "Not created")}</Badge>}
      title={t("Créer un collègue IA", "Create a Bot")}
    >
      <p className="text-sm">
        {t(
          "Ce collègue IA n'a pas pu être créé tel quel. Celui qui l'a rédigé sait quoi corriger.",
          "This Bot couldn't be created as written. The one that drafted it knows what to fix.",
        )}
      </p>
    </GalleryFrame>
  );
}

/**
 * Answering, with a failure to answer swallowed deliberately.
 *
 * The only way `respond` rejects is a run that has already ended — a reload, a stop, a card answered
 * in another tab — and in every one of those the write has already happened or already not happened.
 * Throwing here would surface a React error over a decision the person has finished making.
 */
async function answer(
  respond: (result: unknown) => Promise<void>,
  text: string,
): Promise<void> {
  try {
    await respond(text);
  } catch {
    // The run this card belonged to is gone. Nothing further to do.
  }
}
