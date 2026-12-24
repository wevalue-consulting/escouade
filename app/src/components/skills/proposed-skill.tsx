import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import type { SkillFormValues } from "@/lib/skills/form";
import {
  checkProposal,
  type ProposedSkill,
  skillCardAnswer,
  skillCardOutcome,
} from "@/lib/skills/proposal";

/**
 * The skill a Bot has written, put in front of the person before it is saved.
 *
 * WHY THERE IS A CARD AT ALL, when a skill adds no capability and anybody signed in may write one.
 * Two reasons, and neither is about permission. The first is authorship: this is a named thing that
 * will appear in everybody's `/` menu with somebody's name on it, and a person should read the
 * instruction their Bot drafted before it starts running on their behalf. The second is the slug:
 * saving is how an edit is spelled, so an unattended save can replace a skill somebody is using.
 *
 * So the whole tool is this card. There is no handler behind it — the run suspends here, and nothing
 * is written until a button is pressed.
 */

export type ProposedSkillCardProps = {
  /** Partial while the model is still streaming the arguments. */
  args: Partial<ProposedSkill>;
  /**
   * What this slug already names here, when it names something.
   *
   * Drives the wording rather than the outcome — "Replace" instead of "Create", and whose it is.
   * The server decides whether the replacement is allowed and says so in its own words.
   */
  replaces?: { title: string; ownership: string };
  /** Answering resumes the Bot. Absent while streaming, and once this card has been answered. */
  respond?: (result: unknown) => Promise<void>;
  /** The recorded answer, once there is one. Completed cards show it instead of controls. */
  result?: string;
  save: (values: SkillFormValues) => Promise<void>;
  /**
   * The personal edition, where a saved skill is on every Bot already (the server grants it), so
   * there is no "Put it on a Bot" step to point at.
   */
  personal?: boolean;
};

export function ProposedSkillCard({
  args,
  replaces,
  respond,
  result,
  save,
  personal = false,
}: ProposedSkillCardProps) {
  const [sending, setSending] = useState<"save" | "decline" | null>(null);
  /**
   * A refusal from the server, kept on the card rather than answered with.
   *
   * The run stays suspended, because the two things worth doing next both need it to be — pressing
   * Create again after connecting the connector the refusal named, or declining. Answering the tool
   * with the error would end the turn and leave the person re-typing their request.
   */
  const [refusal, setRefusal] = useState<string | null>(null);

  if (result !== undefined)
    return (
      <Finished
        outcome={skillCardOutcome(result)}
        personal={personal}
        replaces={replaces}
        slug={args.slug}
      />
    );

  if (!respond) {
    return (
      <GalleryFrame title={titleFor(args.slug, replaces)}>
        <p className="text-sm text-muted-foreground">
          {t("Rédaction de la compétence…", "Writing the skill…")}
        </p>
      </GalleryFrame>
    );
  }

  const checked = checkProposal(args);
  if (!checked.ok) {
    return <Unwritable problems={checked.problems} respond={respond} />;
  }
  const values = checked.values;

  const create = async () => {
    setSending("save");
    setRefusal(null);
    try {
      await save(values);
    } catch (cause) {
      // Left on the card with the buttons still live. See `refusal` above.
      setSending(null);
      setRefusal(
        cause instanceof Error
          ? cause.message
          : t(
              "La compétence n'a pas été enregistrée.",
              "Couldn't save the skill.",
            ),
      );
      return;
    }
    await answer(respond, skillCardAnswer.saved(values.slug));
  };

  const decline = async () => {
    setSending("decline");
    await answer(respond, skillCardAnswer.declined());
  };

  return (
    <GalleryFrame
      action={
        <Badge tone="caution">
          {t("En attente de vous", "Waiting on you")}
        </Badge>
      }
      caption={
        replaces
          ? t(
              `Elle remplace ${replaces.title}, ${ownershipFr(replaces.ownership)}.`,
              `This replaces ${replaces.title}, which is ${replaces.ownership}.`,
            )
          : t(
              "Rien n'est enregistré sans votre accord.",
              "Nothing is saved until you say so.",
            )
      }
      title={titleFor(values.slug, replaces)}
    >
      <dl className="grid grid-cols-[minmax(0,7rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="truncate text-muted-foreground">
          {t("Commande", "Command")}
        </dt>
        <dd className="min-w-0 break-words font-mono">/{values.slug}</dd>
        <dt className="truncate text-muted-foreground">
          {t("Titre", "Title")}
        </dt>
        <dd className="min-w-0 break-words">{values.title}</dd>
        {values.summary ? (
          <>
            <dt className="truncate text-muted-foreground">
              {t("Résumé", "One-liner")}
            </dt>
            <dd className="min-w-0 break-words">{values.summary}</dd>
          </>
        ) : null}
        {values.tools.length > 0 ? (
          <>
            <dt className="truncate text-muted-foreground">
              {t("Nécessite", "Needs")}
            </dt>
            <dd className="min-w-0 break-words font-mono text-xs">
              {values.tools.join(", ")}
            </dd>
          </>
        ) : null}
      </dl>

      <p className="mt-3 text-muted-foreground text-xs">
        {t("Consignes", "Instructions")}
      </p>
      {/* Scrolled rather than clamped: this is the part worth reading before agreeing to it. */}
      <p className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
        {values.instructions}
      </p>

      {values.tools.length > 0 ? (
        <p className="mt-2 text-muted-foreground text-xs">
          {t(
            "Nommer un outil ne donne pas accès. Un collègue IA ne peut les utiliser que s'il les a déjà.",
            "Naming a tool doesn't give access. A Bot can only use these if it already has them.",
          )}
        </p>
      ) : null}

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
          {sending === "decline" ? "…" : t("Ne pas enregistrer", "Don't save")}
        </Button>
        <Button
          disabled={Boolean(sending)}
          onClick={() => void create()}
          size="sm"
        >
          {sending === "save"
            ? t("Enregistrement…", "Saving…")
            : replaces
              ? t("La remplacer", "Replace it")
              : t("La créer", "Create it")}
        </Button>
      </div>
    </GalleryFrame>
  );
}

function titleFor(
  slug: string | undefined,
  replaces: { title: string } | undefined,
): string {
  if (!slug) {
    return replaces
      ? t("Remplacer une nouvelle compétence", "Replace a new skill")
      : t("Créer une nouvelle compétence", "Create a new skill");
  }
  const name = `/${slug}`;
  return replaces
    ? t(`Remplacer ${name}`, `Replace ${name}`)
    : t(`Créer ${name}`, `Create ${name}`);
}

/** Whose the replaced skill is, in French. `ownership` is English because the model reads it too. */
function ownershipFr(ownership: string): string {
  if (ownership === "yours") return "qui vous appartient";
  if (ownership === "the deployment's") return `fournie avec ${PRODUCT}`;
  if (ownership === "someone else's")
    return "qui appartient à quelqu'un d'autre";
  return ownership;
}

/** Where the remaining step happens. A skill on no Bot is inert, and saying so beats implying done. */
function PutItOnABot({ slug }: { slug: string }) {
  return (
    <Link
      className="mt-2 inline-block text-sm underline underline-offset-4"
      search={{ edit: slug }}
      to="/capabilities/skills"
    >
      {t("La confier à un collègue IA", "Put it on a Bot")}
    </Link>
  );
}

/**
 * Escouade (#1965) : la carte terminée, dite à la personne. Jamais la réponse enregistrée : elle est
 * écrite pour le modèle, en anglais, avec ses consignes. Enregistrée, elle ne dit plus « Remplacer » :
 * la compétence qu'on trouve maintenant sous cette commande est celle de cette carte. Refusée, rien
 * n'a été écrit, et le titre reste celui de la proposition.
 */
function Finished({
  outcome,
  personal,
  replaces,
  slug,
}: {
  outcome: ReturnType<typeof skillCardOutcome>;
  personal: boolean;
  replaces: { title: string } | undefined;
  slug: string | undefined;
}) {
  if (outcome === "unwritable") return <NotSavedAsWritten />;
  if (outcome === "saved")
    return (
      <GalleryFrame
        action={<Badge tone="neutral">{t("Enregistrée", "Saved")}</Badge>}
        title={
          slug
            ? t(`/${slug} est enregistrée`, `/${slug} is saved`)
            : t("Compétence enregistrée", "Skill saved")
        }
      >
        <p className="text-sm">
          {personal
            ? t(
                "Tapez / dans une conversation pour la choisir. Vos collègues IA la proposent déjà.",
                "Type / in a conversation to pick it. Your Bots already offer it.",
              )
            : t(
                "Un collègue IA la propose dans le menu / une fois que vous la lui avez confiée.",
                "A Bot offers it in the / menu once you've put it on that Bot.",
              )}
        </p>
        {slug && !personal ? <PutItOnABot slug={slug} /> : null}
      </GalleryFrame>
    );
  return (
    <GalleryFrame
      action={
        <Badge tone="neutral">
          {outcome === "declined"
            ? t("Non enregistrée", "Not saved")
            : t("Terminé", "Done")}
        </Badge>
      }
      title={
        outcome === "declined"
          ? titleFor(slug, replaces)
          : slug
            ? t(`Compétence /${slug}`, `Skill /${slug}`)
            : t("Compétence", "Skill")
      }
    >
      <p className="text-sm">
        {outcome === "declined"
          ? t(
              "Vous ne l'avez pas enregistrée. Dites ce qu'il faut changer pour en revoir la proposition.",
              "You didn't save it. Say what to change to see a new proposal.",
            )
          : t(
              "Cette proposition n'attend plus de réponse. La page Compétences montre si elle a été enregistrée.",
              "This proposal is no longer waiting for an answer. The Skills page shows whether it was saved.",
            )}
      </p>
    </GalleryFrame>
  );
}

/**
 * A proposal that cannot be saved as written.
 *
 * Answered rather than shown as a question, because there is nothing for the person to decide: the
 * fields are wrong in a way the model can fix, and the problems name their field so it can. The card
 * still appears, so the transcript does not have a silent gap where a skill was nearly written.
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
    void answer(respond, skillCardAnswer.unwritable(problems));
  }, [problems, respond]);

  return <NotSavedAsWritten />;
}

/** Pendant la réécriture, et après un rechargement. */
function NotSavedAsWritten() {
  return (
    <GalleryFrame
      action={
        <Badge tone="negative">{t("Non enregistrée", "Not saved")}</Badge>
      }
      title={t("Compétence", "Skill")}
    >
      <p className="text-sm">
        {t(
          "Le brouillon du collègue IA n'était pas une compétence valide. Rien n'a été enregistré, et le collègue IA sait quoi corriger.",
          "The Bot's draft wasn't a valid skill. Nothing was saved, and the Bot knows what to fix.",
        )}
      </p>
    </GalleryFrame>
  );
}

/** Resuming a run that is no longer there is not a failure worth reporting: nothing is left to answer. */
function answer(
  respond: (result: unknown) => Promise<void>,
  sentence: string,
): Promise<void> {
  return respond(sentence).catch(() => {});
}
