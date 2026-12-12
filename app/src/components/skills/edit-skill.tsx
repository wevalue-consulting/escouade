import { de } from "@openbot/shared/elision";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { SkillAgents } from "@/components/skills/skill-agents";
import { SkillFields } from "@/components/skills/skill-fields";
import { t } from "@/lib/i18n";
import { saveSkillMutationOptions } from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";

/**
 * Editing a skill, in the same panel that writes one.
 *
 * THERE IS NO EDIT ENDPOINT, AND NONE IS NEEDED. `POST /api/plugins/skills` upserts on the slug:
 * `installSkill` does `onConflictDoUpdate` and deliberately leaves `owner_user_id` alone, so a
 * re-save changes the words and never quietly changes whose skill it is. The route has already
 * refused anyone editing a skill that is not theirs before it gets that far.
 */
export function EditSkill({ slug }: { slug: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data, isPending } = useQuery(pluginsPageQueryOptions());

  /*
   * Read from the list already on screen rather than fetched again. It is the same request the page
   * behind this panel just made, so react-query serves it from cache and the form is filled on the
   * first frame instead of flashing empty fields at somebody who came here to change one word.
   */
  const skill = data?.skills.find((candidate) => candidate.slug === slug);

  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));

  /* Nothing while it loads. "Missing" and "not yet arrived" must not read the same. */
  if (isPending) return null;

  /*
   * No list is not a missing skill. `isPending` goes false on a failed read too, and the sentence
   * below tells somebody their skill is gone, or was never theirs, on no evidence at all.
   */
  if (!data) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        <p className="text-destructive text-sm" role="alert">
          {t(
            "La compétence n'a pas pu être chargée. Rechargez la page.",
            "Couldn't load this skill. Reload the page.",
          )}
        </p>
      </div>
    );
  }

  if (!skill) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        {/*
         * Said plainly rather than shown as an empty form. A skill can be missing because it was
         * deleted in another tab, or because the link names one that is somebody else's — and an
         * empty form here would invite them to write it back into existence under a slug they may
         * not own.
         */}
        <p className="text-muted-foreground text-sm">
          {t(
            "Cette compétence a été supprimée, ou vous ne pouvez pas la modifier.",
            "This skill was deleted, or it isn't yours to edit.",
          )}
        </p>
      </div>
    );
  }

  if (skill.instructionsWithheld) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
        {/*
         * Escouade (#631) : la même garde que la page de la compétence (`manage/skill-page.tsx`).
         * Sur une instance à services, les consignes d'une compétence qu'une autre personne a écrite
         * arrivent vides. Un formulaire les montrerait vides, et l'enregistrer les effacerait.
         */}
        <p className="text-muted-foreground text-sm">
          {skill.service
            ? t(
                `Cette compétence est au service ${skill.service}, et vous ne voyez pas ses consignes : elle ne se modifie pas ici.`,
                `This skill belongs to the ${skill.service} service, and you can't see its instructions, so it can't be edited here.`,
              )
            : t(
                "Une autre personne a écrit cette compétence, et vous ne voyez pas ses consignes : elle ne se modifie pas ici.",
                "Another person wrote this skill, and you can't see its instructions, so it can't be edited here.",
              )}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-6 p-8">
      <header>
        <h1 className="text-2xl font-semibold">
          {t("Modifier la compétence", "Edit skill")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            `Les modifications s'appliquent à la prochaine utilisation ${de(skill.title)}. Les collègues IA qui l'ont la gardent.`,
            `Changes apply the next time someone uses ${skill.title}. Bots that have it keep it.`,
          )}
        </p>
      </header>

      <SkillFields
        defaultValues={{
          slug: skill.slug,
          title: skill.title,
          summary: skill.summary ?? "",
          instructions: skill.instructions,
          // Defaulted, so a skill written before this field existed opens with nothing ticked rather
          // than with an undefined the form would refuse to submit.
          tools: skill.tools ?? [],
        }}
        error={saveSkill.error}
        /*
         * Passed down rather than rendered after the form, so it lands above Save changes. Granting
         * still saves on its own the instant a button is pressed — `SkillFields` keeps it out of the
         * form's state and only decides where it sits.
         */
        footer={
          skill.origin === "apprentissage" ? (
            /*
             * Une compétence apprise ne se pose sur aucun collègue IA : elle sert à sa propriétaire,
             * dans ses conversations. Pour la donner aux autres, il faut la demande de partage et la
             * validation d'un admin (`docs/souverainete/apprentissage.md`, sections 7 et 8).
             */
            <p className="text-muted-foreground text-xs">
              {t(
                "Compétence apprise : elle sert dans vos conversations, avec tous vos collègues IA. Pour la donner à l'équipe, demandez son partage.",
                "Learned skill: it works in your conversations, with all your Bots. To give it to your team, ask to share it.",
              )}
            </p>
          ) : (
            <SkillAgents grantedTo={skill.grantedTo} slug={skill.slug} />
          )
        }
        onSubmit={async (values) => {
          await saveSkill.mutateAsync(values);
          await navigate({ search: {}, to: "/capabilities/skills" });
        }}
        slugLocked
        submitLabel={t("Enregistrer les modifications", "Save changes")}
      />
    </div>
  );
}
