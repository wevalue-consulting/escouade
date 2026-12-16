import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { FACE_REACH } from "@/components/agents/colleague-face";
import { DemoFace } from "@/components/onboarding/demo-face";
import { useSaveProfileName } from "@/components/settings/profile";
import { Input } from "@/components/ui/input";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { t } from "@/lib/i18n";
import { StepIntro } from "./onboarding-frame";
import type { OnboardingStep } from "./onboarding-wizard";

/**
 * The person's name, and Continue, which saves it and moves on.
 *
 * Escouade (#84, spec 03 §2) : ce n'est plus la dernière étape. « Vos collègues IA » la suit, et
 * c'est son bouton qui fait entrer dans l'application. Ici, Continuer enregistre le nom puis passe à
 * la suite (`onSaved`) ; « Passer » y va sans l'enregistrer.
 *
 * ITS BUTTON IS THE FRAME'S, LIKE EVERY OTHER STEP'S. The form is in the step's words, and the
 * frame's primary submits it (`primaryForm`), so Back sits beside Continue here as it does
 * everywhere else, and Enter in the field submits as it would in any form.
 *
 * Nothing can be submitted twice: the field is disabled from the first press. A save that fails is
 * said under the field, and the button reads Continue again. Once the name is saved, the face settles
 * into done while the next step comes in.
 *
 * Escouade (#1686) : CONTINUER RESTE ACTIF SUR UN CHAMP VIDE, comme le bouton de la page de connexion
 * (#943). Grisé, il ne disait pas pourquoi, un lecteur d'écran pouvait le sauter, et Entrée dans le
 * champ ne faisait rien (Modern Web Guidance, `required-field-feedback` et `forms`). Un envoi sans
 * nom n'appelle pas le serveur : la phrase s'affiche sous le champ, liée par `aria-describedby` tant
 * qu'elle y est, le champ passe `aria-invalid`, et le focus y revient, ce qui la fait lire. Déjà dans
 * le champ (Entrée), le focus ne relit rien : la phrase passe par une région polie, un instant après.
 * Elle part à la frappe qui donne un nom. `noValidate` : la phrase est celle de l'interface, pas la
 * bulle du navigateur.
 */
export function useNameStep({
  onSaved,
}: {
  /** The name is saved: on to the next step. */
  onSaved: () => void | Promise<void>;
}): OnboardingStep {
  const formId = useId();
  const fieldId = useId();
  const { data: user } = useQuery(currentUserQueryOptions());
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const name = draft ?? (user?.needsName ? "" : (user?.name ?? ""));
  const save = useSaveProfileName(async () => {
    setSaved(true);
    await onSaved();
  });
  const fieldRef = useRef<HTMLInputElement>(null);
  const missingId = useId();
  const [missing, setMissing] = useState(false);
  const [announced, setAnnounced] = useState("");
  const announceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(announceTimer.current), []);
  const missingText = t(
    "Écrivez votre nom, ou passez cette étape.",
    "Enter your name, or skip this step.",
  );

  return {
    id: "name",
    title: t(
      "Comment souhaitez-vous être appelé ?",
      "What should we call you?",
    ),
    intro: () => (
      <StepIntro
        after={
          <form
            className="flex w-full flex-col gap-3"
            id={formId}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (save.isPending) return;
              if (name.trim()) {
                save.mutate(name.trim());
                return;
              }
              setMissing(true);
              clearTimeout(announceTimer.current);
              setAnnounced("");
              const field = fieldRef.current;
              if (field && field.ownerDocument.activeElement !== field) {
                field.focus();
                return;
              }
              announceTimer.current = setTimeout(
                () => setAnnounced(missingText),
                500,
              );
            }}
          >
            <label className="text-left" htmlFor={fieldId}>
              {t("Nom", "Name")}
            </label>
            <Input
              aria-describedby={missing ? missingId : undefined}
              // `false` écrit, et non absent : Firefox et Safari disent invalide un champ requis vide
              // dès l'ouverture (Modern Web Guidance, `accessible-error-announcement`).
              aria-invalid={missing}
              autoComplete="name"
              disabled={save.isPending}
              id={fieldId}
              maxLength={100}
              onChange={(event) => {
                setDraft(event.target.value);
                save.reset();
                if (missing && event.target.value.trim()) {
                  setMissing(false);
                  clearTimeout(announceTimer.current);
                  setAnnounced("");
                }
              }}
              ref={fieldRef}
              required
              value={name}
            />
            {missing ? (
              <p className="text-left text-sm text-destructive" id={missingId}>
                {missingText}
              </p>
            ) : null}
            <p aria-live="polite" className="sr-only">
              {announced}
            </p>
            {save.error ? (
              <p className="text-left text-sm text-destructive" role="alert">
                {save.error.message}
              </p>
            ) : null}
          </form>
        }
      >
        <p>
          {t(
            "Vous pourrez modifier votre nom plus tard dans les Paramètres.",
            "You can change your name later in Settings.",
          )}
        </p>
      </StepIntro>
    ),
    demo: () => <NameFace finished={saved} size={128} />,
    demoFirst: true,
    primaryForm: formId,
    primaryLabel: save.isPending
      ? t("Enregistrement…", "Saving…")
      : t("Continuer", "Continue"),
    primaryDisabled: save.isPending,
    skipDisabled: save.isPending,
  };
}

/**
 * A Bot's face, at rest while somebody types their name. `finished` settles it into done, which is
 * how this step ends. Escouade (#184, spec 10 §2) : la tête des démonstrations (`DEMO_FACE_SEED`), à
 * la place de l'orbe d'OpenBot ; décorative, le titre et le champ disent ce que l'étape demande.
 *
 * ROOM FOR WHAT IT DRAWS PAST ITS BOX. In one column the face comes first, right under the header
 * with the step dashes, which is sticky and painted over the page. The face draws past its box
 * (`FACE_REACH`: the star above it, the marker at its corner), so without room above it the header
 * would cut its top flat, as it once cut OpenBot's orb on a fresh Windows install. Two columns
 * centre it in its own pane, where the same room above and below keeps it centred and clear of the
 * pane's edges.
 */
export function NameFace({
  finished = false,
  size = 64,
}: {
  finished?: boolean;
  size?: number;
}) {
  return (
    <span
      // Escouade (#530) : flush left above the heading on a phone, as the words are; centred in its pane.
      className="flex justify-start pt-(--face-room) lg:justify-center lg:py-(--face-room)"
      data-onboarding-finish={finished ? "" : undefined}
      style={
        {
          "--face-room": `${Math.ceil(size * FACE_REACH)}px`,
        } as CSSProperties
      }
    >
      <DemoFace size={size} state={finished ? "done" : "idle"} />
    </span>
  );
}
