import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { SkillFields } from "@/components/skills/skill-fields";
import { Button } from "@/components/ui/button";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";
import { useManagePaths } from "@/lib/manage-paths";
import { saveSkillMutationOptions } from "@/lib/plugins/mutations";
import { emptySkillForm } from "@/lib/skills/form";

/**
 * Writing a skill for the whole deployment, on a screen of its own rather than in a dialog over the
 * list, as every other screen that adds something does (`new-credential-page.tsx`).
 *
 * Saving opens the skill's own page, because a skill no Bot offers does nothing yet: choosing the
 * Bots is the step that makes it work. In the personal edition every Bot already offers a new skill
 * (the server grants it, `personal-defaults.ts`), so there the page is where to turn one off.
 */
export function NewSkillPage() {
  const paths = useManagePaths();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";

  return (
    <PageShell
      backButton={{
        label: t("Compétences", "Skills"),
        linkProps: paths.skills(),
      }}
      description={
        personal
          ? t(
              "Rédigez les consignes qu'un collègue IA suit quand vous choisissez la compétence dans le menu /. Vos collègues IA la proposent dès l'enregistrement.",
              "Write instructions a Bot follows when you pick the skill from the / menu. Your Bots offer it as soon as you save.",
            )
          : t(
              "Rédigez les consignes qu'un collègue IA suit quand quelqu'un choisit la compétence dans le menu /. Après l'enregistrement, choisissez les collègues IA qui la proposent.",
              "Write instructions a Bot follows when someone picks the skill from the / menu. After saving, choose which Bots offer it.",
            )
      }
      title={t("Nouvelle compétence", "New skill")}
    >
      <SkillFields
        sections={{
          flush: true,
          cancel: (
            <Button
              render={(props) => <Link {...props} {...paths.skills()} />}
              variant="outline"
            >
              {t("Annuler", "Cancel")}
            </Button>
          ),
        }}
        defaultValues={emptySkillForm}
        error={saveSkill.error}
        onSubmit={async (values) => {
          // Admin-authored skills are the deployment's; a person's own are made on Capabilities.
          await saveSkill.mutateAsync({
            ...values,
            global: true,
            create: true,
          });
          await navigate(paths.skill(values.slug.trim()));
        }}
        submitLabel={t("Enregistrer la compétence", "Save skill")}
      />
    </PageShell>
  );
}
