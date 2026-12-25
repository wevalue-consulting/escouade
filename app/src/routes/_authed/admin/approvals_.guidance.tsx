import { IconShieldLock } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { GuidanceBacktestField } from "@/components/approvals/guidance-backtest";
import { ReadingStatus } from "@/components/boundaries/rule-reading";
import {
  PageCard,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import {
  backtestReviewerGuidance,
  checkReviewerGuidance,
  GUIDANCE_LIMIT,
  type GuidanceReading,
} from "@/lib/reviewer-guidance/check";
import {
  removeReviewerGuidanceMutationOptions,
  saveReviewerGuidanceMutationOptions,
} from "@/lib/reviewer-guidance/mutations";
import {
  guidanceBacktestPreviewQueryOptions,
  reviewerGuidanceQueryOptions,
} from "@/lib/reviewer-guidance/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/approvals_/guidance")({
  staticData: {
    titre: {
      ecran: () =>
        t(
          "Consignes pour la relecture automatique",
          "Guidance for auto-review",
        ),
    },
  },
  component: ReviewerGuidancePage,
});

const BACK = {
  label: t("Validations", "Approvals"),
  linkProps: { to: "/admin/approvals" as const },
};

/**
 * Guidance for auto-review, in the admin's words, with the describe screen's pattern: write it, check
 * it, test it on recent decisions, then save it.
 *
 * Check hands the words to a call that sees nothing else, which says what they change and whether they
 * read as guidance at all. The replay costs one model call a request, so it runs only when the admin
 * presses for it, after being told how many. Save reads the words again on the server, and only
 * guidance that still reads as guidance is saved, on the trail, with the words.
 */
function ReviewerGuidancePage() {
  const navigate = Route.useNavigate();
  const saved = useQuery(reviewerGuidanceQueryOptions());
  const preview = useQuery(guidanceBacktestPreviewQueryOptions());
  const save = useMutation(saveReviewerGuidanceMutationOptions(queryClient));
  const remove = useMutation(
    removeReviewerGuidanceMutationOptions(queryClient),
  );
  const check = useMutation({ mutationFn: checkReviewerGuidance });
  const backtest = useMutation({ mutationFn: backtestReviewerGuidance });
  /* Null until the admin types, so the saved guidance shows once it has loaded. */
  const [draft, setDraft] = useState<string | null>(null);
  const [checked, setChecked] = useState<{
    text: string;
    reading: GuidanceReading;
  } | null>(null);

  const text = (draft ?? saved.data ?? "").trim();
  const passed =
    checked !== null && checked.text === text && checked.reading.check.ok;
  const unchanged = text === (saved.data ?? "");
  const ready = passed && !unchanged;
  const [removing, setRemoving] = useState(false);
  const back = () => void navigate({ to: "/admin/approvals" });

  const runCheck = () => {
    if (!text || check.isPending) return;
    save.reset();
    check.mutate(text, {
      onSuccess: (reading) => setChecked({ text, reading }),
    });
  };

  return (
    <PageShell
      backButton={BACK}
      description={t(
        "Dites au relecteur ce pour quoi votre organisation a besoin d'un agent, ou ce qui relève de la routine. Il lit vos consignes à chaque action qu'il vérifie. Rien ne change tant que vous n'enregistrez pas.",
        "Tell the reviewer what your organization needs a person for, or what is routine. It reads your guidance with every action it checks. Nothing changes until you save.",
      )}
      title={t(
        "Consignes pour la relecture automatique",
        "Guidance for auto-review",
      )}
    >
      {saved.isPending ? null : saved.error ? (
        <p className="text-destructive text-sm" role="alert">
          {saved.error.message}
        </p>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) save.mutate(text, { onSuccess: back });
          }}
        >
          <PageCard
            footer={
              <>
                <Button
                  render={(props) => <Link {...props} to="/admin/approvals" />}
                  variant="outline"
                >
                  {t("Annuler", "Cancel")}
                </Button>
                <Button disabled={!ready || save.isPending} type="submit">
                  {save.isPending
                    ? t("Enregistrement…", "Saving…")
                    : t("Enregistrer les consignes", "Save guidance")}
                </Button>
              </>
            }
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="reviewer-guidance">
                  {t("Consignes", "Guidance")}
                </FieldLabel>
                <FieldDescription>
                  {t(
                    "Écrivez-les comme vous les expliqueriez à un collègue. Une seconde lecture, qui ne voit que vos mots, dit ce qu'elles changent.",
                    "Write it the way you'd brief a colleague. A second reading that sees only your words says what they change.",
                  )}
                </FieldDescription>
                <Textarea
                  id="reviewer-guidance"
                  maxLength={GUIDANCE_LIMIT}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={t(
                    "Tout courriel envoyé à l'extérieur de l'organisation demande un agent",
                    "Anything that emails someone outside the company needs a person",
                  )}
                  rows={4}
                  value={draft ?? saved.data ?? ""}
                />
                <p className="flex gap-1.5 text-muted-foreground text-sm">
                  <IconShieldLock className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {t(
                      "La sécurité intégrée passe toujours en premier. Supprimer, envoyer, partager, publier, payer et modifier les paramètres d'un compte demandent d'abord une validation. Par défaut, chaque action demande à chaque fois, et les membres ne peuvent l'autoriser qu'une fois, sauf si vous laissez les membres choisir et gardez les règles personnelles activées. Changer un mot de passe sur un site est toujours laissé à l'agent. Les consignes n'y changent rien.",
                      "Built-in safety always comes first. Deleting, sending, sharing, posting, paying and changing account settings ask first. By default, each asks every time and members can only allow it once, unless you let members choose and keep personal rules on. Changing a password on a website is always left to the person. Guidance can't change that.",
                    )}
                  </span>
                </p>
                <div>
                  <Button
                    disabled={!text || check.isPending}
                    onClick={runCheck}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {check.isPending
                      ? t("Vérification…", "Checking…")
                      : t("Vérifier les consignes", "Check guidance")}
                  </Button>
                </div>
                {check.error ? (
                  <p className="text-destructive text-sm" role="alert">
                    {check.error.message}
                  </p>
                ) : null}
              </Field>
              {checked ? (
                <ReadingStatus
                  check={checked.reading.check}
                  edited={
                    checked.text !== text
                      ? t(
                          "Vous avez modifié les consignes depuis leur vérification. Vérifiez-les de nouveau avant d'enregistrer.",
                          "You've changed the guidance since it was checked. Check it again before you save.",
                        )
                      : null
                  }
                  explanation={checked.reading.explanation}
                  failed={t(
                    `${PRODUCT} ne l'enregistrera pas.`,
                    `${PRODUCT} won't save this.`,
                  )}
                  heading={t("Ce que cela change", "What this changes")}
                  passed={t(
                    "Se lit comme des consignes. La sécurité intégrée passe toujours en premier.",
                    "Reads as guidance. Built-in safety still comes first.",
                  )}
                  warning={null}
                />
              ) : null}
              {passed ? (
                <GuidanceBacktestField
                  preview={preview.data}
                  run={backtest}
                  text={text}
                />
              ) : null}
            </FieldGroup>
            {save.error ? (
              <p className="mt-5 text-destructive text-sm" role="alert">
                {save.error.message}
              </p>
            ) : null}
          </PageCard>
        </form>
      )}
      {saved.data ? (
        <PageSection
          description={t(
            "Le relecteur revient à ses propres consignes dès la prochaine action qu'il vérifie.",
            "The reviewer goes back to its own instructions from the next action it checks.",
          )}
          title={t("Retirer", "Remove")}
        >
          <Button
            className="mt-4"
            onClick={() => {
              remove.reset();
              setRemoving(true);
            }}
            variant="destructive"
          >
            {t("Retirer les consignes", "Remove guidance")}
          </Button>
        </PageSection>
      ) : null}
      <Dialog onOpenChange={setRemoving} open={removing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Retirer les consignes ?", "Remove the guidance?")}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Le relecteur revient à ses propres consignes dès la prochaine action qu'il vérifie.",
                "The reviewer goes back to its own instructions from the next action it checks.",
              )}
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <p className="text-destructive text-sm" role="alert">
              {remove.error.message}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => setRemoving(false)}
              size="sm"
              variant="ghost"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={() => remove.mutate(undefined, { onSuccess: back })}
              size="sm"
              variant="destructive"
            >
              {remove.isPending
                ? t("Retrait…", "Removing…")
                : t("Retirer", "Remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
