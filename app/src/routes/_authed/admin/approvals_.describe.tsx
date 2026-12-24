import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  RuleRowsEditor,
  RulesBacktest,
} from "@/components/approvals/describe-rules";
import { DescribeField } from "@/components/boundaries/describe-rule";
import { ReadingStatus } from "@/components/boundaries/rule-reading";
import { PageCard, PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { saveTeamRulesMutationOptions } from "@/lib/approval-rules/mutations";
import { approvalRulesBacktestQueryOptions } from "@/lib/approval-rules/queries";
import {
  type ApprovalRuleTranslation,
  translateApprovalRules,
} from "@/lib/approval-rules/translate";
import type { ApprovalRuleInput } from "@/lib/approvals";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/approvals_/describe")({
  staticData: {
    titre: {
      ecran: () => t("Décrire les règles de l'équipe", "Describe team rules"),
    },
  },
  component: DescribeTeamRulesPage,
});

const BACK = {
  label: t("Validations", "Approvals"),
  linkProps: { to: "/admin/approvals" as const },
};

/** How long the rules rest before they are replayed, so typing is not a request per keystroke. */
const PREVIEW_DELAY_MS = 400;

/** What came back for one description, kept beside the words it came from. */
type WrittenRules = ApprovalRuleTranslation & { text: string };

const same = (
  a: readonly ApprovalRuleInput[],
  b: readonly ApprovalRuleInput[],
) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Team approval rules described in words, as a boundary is on Add rule.
 *
 * The model's rules land as fields the admin can change, beside an independent reading of them and
 * whether they check. What they would have changed is replayed over the approval gate's own history
 * as they are edited: the asks they would remove, and which of those a person had denied, and the
 * asks they would add. Only Save adds them, with the sentence they were written from.
 */
function DescribeTeamRulesPage() {
  const navigate = Route.useNavigate();
  const save = useMutation(saveTeamRulesMutationOptions(queryClient));
  const [written, setWritten] = useState<WrittenRules | null>(null);
  const [rules, setRules] = useState<ApprovalRuleInput[]>([]);

  /* The rules as they stood a moment ago, debounced as Add rule's preview is. */
  const [settled, setSettled] = useState<ApprovalRuleInput[]>([]);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(rules), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [rules]);

  const preview = useQuery({
    ...approvalRulesBacktestQueryOptions(settled),
    enabled: settled.length > 0,
    // The last answer stays up while the next loads, so the list does not blink between edits.
    placeholderData: keepPreviousData,
  });
  /* The check of the rules on screen now, and not of the ones before an edit still being replayed. */
  const current =
    preview.data && !preview.isPlaceholderData && same(settled, rules)
      ? preview.data
      : null;
  const ready = Boolean(current?.check.ok) && rules.length > 0;
  const edited = written !== null && !same(rules, written.rules);

  const add = () => {
    if (!ready) return;
    save.mutate(
      {
        rules,
        ...(written
          ? { authoring: { source: "english" as const, text: written.text } }
          : {}),
      },
      { onSuccess: () => void navigate({ to: "/admin/approvals" }) },
    );
  };

  return (
    <PageShell
      backButton={BACK}
      description={t(
        "Dites ce que les collègues IA doivent faire avant une action, et votre modèle écrit les règles de l'équipe. Rien ne change tant que vous ne les enregistrez pas.",
        "Say what Bots should do before an action, and your model writes the team rules. Nothing changes until you save them.",
      )}
      title={t("Décrire les règles de l'équipe", "Describe team rules")}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          add();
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
                  : t("Enregistrer les règles", "Save rules")}
              </Button>
            </>
          }
        >
          <FieldGroup>
            <DescribeField
              action={t("Écrire les règles", "Write rules")}
              description={t(
                "Dites en une phrase ce que les collègues IA doivent faire, et votre modèle écrit des règles à partir des applications et des collègues IA de ce déploiement. Une seconde lecture, qui ne voit jamais vos mots, dit ce que font les règles.",
                "Say in a sentence what Bots should do, and your model writes rules from this deployment's apps and Bots. A second reading that never sees your words says what the rules do.",
              )}
              id="team-rules-english"
              label={t("Décrire les règles", "Describe the rules")}
              placeholder={t(
                "Demander avant qu'un collègue IA envoie un courriel depuis Gmail",
                "Ask before any Bot sends email from Gmail",
              )}
              write={async (described) => {
                const translation = await translateApprovalRules(described);
                save.reset();
                setWritten({ ...translation, text: described });
                setRules(translation.rules);
                return null;
              }}
            />
            {written ? (
              <ReadingStatus
                check={written.check}
                edited={
                  edited
                    ? t(
                        "Vous avez modifié les règles depuis leur écriture. La vérification et la lecture ci-dessus portent sur les règles écrites, pas sur vos modifications.",
                        "You've changed the rules since they were written. The check and the reading above are for the written rules, not your edit.",
                      )
                    : null
                }
                explanation={written.explanation}
                failed={
                  // No rules says so itself, with the model's reason.
                  written.rules.length === 0
                    ? ""
                    : t(
                        `Ces règles ne passent pas la vérification : ${PRODUCT} ne les enregistrera pas.`,
                        `These rules don't check, so ${PRODUCT} won't save them.`,
                      )
                }
                heading={t("Ce que font ces règles", "What these rules do")}
                passed={t(
                  "Vérifiées. Chaque règle correspond à des outils et des collègues IA de ce déploiement.",
                  "Checks. Every rule matches tools and Bots this deployment has.",
                )}
                warning={written.warning}
              />
            ) : null}
            {written && (rules.length > 0 || written.rules.length > 0) ? (
              <RuleRowsEditor
                onChange={setRules}
                problems={
                  current && !current.check.ok ? current.check.problems : []
                }
                rules={rules}
              />
            ) : null}
            {current &&
            !current.check.ok &&
            current.check.problems.length === 0 ? (
              <p className="text-destructive text-sm">{current.check.error}</p>
            ) : null}
            {rules.length > 0 && settled.length > 0 ? (
              <RulesBacktest
                asksMore={rules.some((rule) => rule.behaviour !== "allow")}
                preview={preview}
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
    </PageShell>
  );
}
