import {
  IconBolt,
  IconChevronRight,
  IconFileOff,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SkillFields } from "@/components/skills/skill-fields";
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
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { grantRoster } from "@/lib/agents/grant-roster";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { t } from "@/lib/i18n";
import { useManagePaths } from "@/lib/manage-paths";
import {
  removeSkillMutationOptions,
  saveSkillMutationOptions,
  setPluginGrantMutationOptions,
} from "@/lib/plugins/mutations";
import { pluginsPageQueryOptions } from "@/lib/plugins/queries";

/**
 * One of the deployment's skills: which Bots offer it, what it says, and removing it.
 *
 * Bots first, because a skill no Bot offers does nothing, and that is the decision made most often
 * here. Each Bot is one row with one switch, as on a tool's page (`plugin-tool-page.tsx`), where the
 * list used to draw a chip per Bot inside every skill's row.
 *
 * Editing saves the same way creating does: `POST /api/plugins/skills` upserts on the slug and
 * leaves the owner alone, so the command is fixed here (`slugLocked`).
 */
export function SkillPage({ slug }: { slug: string }) {
  const paths = useManagePaths();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const plugins = useQuery(pluginsPageQueryOptions());
  const { data: agents } = useQuery(agentListQueryOptions());
  /* The ones this person has hidden, so a grant one of them holds still has its switch here. */
  const { data: hiddenAgents } = useQuery(agentListQueryOptions(true));
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const setGrant = useMutation({
    ...setPluginGrantMutationOptions(queryClient),
    onError: (thrown: Error) => setError(thrown.message),
  });
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
  const removeSkill = useMutation(removeSkillMutationOptions(queryClient));

  const back = { label: t("Compétences", "Skills"), linkProps: paths.skills() };
  const skill = plugins.data?.skills.find(
    (candidate) => candidate.slug === slug,
  );

  /* Nothing rather than a placeholder, so no sentence asserts anything while the fetch is open. */
  if (plugins.isPending) {
    return (
      <PageShell backButton={back} title={t("Compétence", "Skill")}>
        {null}
      </PageShell>
    );
  }

  /* A list that could not be read is not a missing skill: `isPending` goes false on a failure too. */
  if (!plugins.data) {
    return (
      <PageShell backButton={back} title={t("Compétence", "Skill")}>
        <p className="text-destructive text-sm" role="alert">
          {t(
            "Impossible de charger cette compétence. Rechargez la page.",
            "Couldn't load this skill. Reload the page.",
          )}
        </p>
      </PageShell>
    );
  }

  if (!skill) {
    return (
      <PageShell backButton={back} title={t("Compétence", "Skill")}>
        <PageEmpty
          icon={IconFileOff}
          title={t("Compétence introuvable", "Skill not found")}
        >
          {t(
            "Elle a peut-être été supprimée. Revenez aux compétences pour voir celles qui existent.",
            "It may have been deleted. Go back to Skills to see the ones there are.",
          )}
        </PageEmpty>
      </PageShell>
    );
  }

  const bots = grantRoster({
    roster: agents ?? [],
    hidden: hiddenAgents ?? [],
    holders: skill.grantedTo,
  });

  return (
    <PageShell
      backButton={back}
      {...(skill.summary ? { description: skill.summary } : {})}
      title={skill.title}
    >
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <PageSection
        description={
          <>
            {t(
              `Les collègues IA dont l'interrupteur est activé proposent ${skill.title} quand quelqu'un tape`,
              `Bots with their switch on offer ${skill.title} when someone types`,
            )}{" "}
            <code>/</code>
            {t(
              ". Le changement s'applique aussitôt.",
              ". It takes effect at once.",
            )}
            {skill.service
              ? t(
                  ` Elle est au service ${skill.service} : elle ne se propose que sur un collègue IA qu'une personne de ce service peut utiliser.`,
                  ` It belongs to the ${skill.service} service: it can only be offered on a Bot someone in that service can use.`,
                )
              : skill.instructionsWithheld
                ? t(
                    " Seule la personne qui l'a écrite peut la proposer sur un collègue IA. Vous pouvez la retirer.",
                    " Only the person who wrote it can offer it on a Bot. You can take it off.",
                  )
                : null}
          </>
        }
        title={t("Collègues IA", "Bots")}
      >
        {bots.length === 0 ? (
          <PageEmpty
            icon={IconBolt}
            title={t("Aucun collègue IA pour l'instant", "No Bots yet")}
          >
            {t(
              "Créez un collègue IA pour proposer cette compétence.",
              "Create a Bot to offer this skill.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {bots.map((bot, index) => {
              const held = skill.grantedTo.includes(bot.id);
              return (
                <div key={bot.id}>
                  <Item size="sm">
                    <ItemContent>
                      <ItemTitle>{bot.name}</ItemTitle>
                      <ItemDescription>
                        {bot.hidden
                          ? t(
                              "Masqué de votre liste. ",
                              "Hidden from your roster. ",
                            )
                          : ""}
                        {held
                          ? t("Propose cette compétence.", "Offers this skill.")
                          : t(
                              "Ne propose pas cette compétence.",
                              "Doesn't offer this skill.",
                            )}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Binary and immediate: it takes effect when switched and there is no save.
                       * Disabled only while its own write is in flight, so switching one Bot does
                       * not freeze the rest of the list.
                       */}
                      <Switch
                        aria-label={t(
                          `${bot.name} propose ${skill.title}`,
                          `${bot.name} offers ${skill.title}`,
                        )}
                        checked={held}
                        disabled={
                          /*
                           * Escouade (#631) : la compétence d'une autre personne, sur une instance
                           * à services, se retire ici mais ne se pose pas (le serveur le refuse).
                           * Celle d'un service (#630) se pose : le serveur refuse un collègue IA
                           * qui ne sert pas ce service, et l'erreur le dit.
                           */
                          (skill.instructionsWithheld === true &&
                            !skill.service &&
                            !held) ||
                          (setGrant.isPending &&
                            setGrant.variables?.agentId === bot.id)
                        }
                        onCheckedChange={(next) => {
                          setError(null);
                          setGrant.mutate({
                            agentId: bot.id,
                            granted: next,
                            kind: "skill",
                            ref: skill.slug,
                          });
                        }}
                      />
                    </ItemActions>
                  </Item>
                  {index !== bots.length - 1 && <Separator />}
                </div>
              );
            })}
          </PageRows>
        )}
      </PageSection>

      {skill.instructionsWithheld ? (
        /*
         * Escouade (#631) : sur une instance à services, les consignes d'une compétence qu'une autre
         * personne a écrite ne sont pas rendues à l'administrateur. Pas de formulaire : un champ vide
         * se lirait comme une compétence sans consignes, et l'enregistrer les effacerait.
         */
        <PageSection
          description={
            skill.service
              ? t(
                  `Cette compétence est au service ${skill.service}, dont vous ne faites pas partie. Vous voyez son titre, son résumé et ses outils, mais pas ses consignes.`,
                  `This skill belongs to the ${skill.service} service, which you're not part of. You can see its title, summary and tools, but not its instructions.`,
                )
              : t(
                  "Une autre personne a écrit cette compétence. Vous voyez son titre, son résumé et ses outils, mais pas ses consignes.",
                  "Another person wrote this skill. You can see its title, summary and tools, but not its instructions.",
                )
          }
          title={t("Consignes", "Instructions")}
        >
          {(skill.tools ?? []).length > 0 ? (
            <p className="mt-3 text-sm">
              {t("Outils déclarés : ", "Declared tools: ")}
              {(skill.tools ?? []).map((ref, index) => (
                <span key={ref}>
                  {index > 0 ? ", " : ""}
                  <code>{ref}</code>
                </span>
              ))}
            </p>
          ) : null}
        </PageSection>
      ) : (
        <SkillFields
          // No Cancel: the Bots above save on their own, and Back is the way out.
          sections={{}}
          defaultValues={{
            slug: skill.slug,
            title: skill.title,
            summary: skill.summary ?? "",
            instructions: skill.instructions,
            // A skill written before this field existed opens with nothing ticked.
            tools: skill.tools ?? [],
          }}
          error={saveSkill.error}
          // Remounted after a save, so the form starts again from what the server now holds.
          key={`${skill.title}\u0000${skill.summary}\u0000${skill.instructions}`}
          onSubmit={async (values) => {
            await saveSkill.mutateAsync({ ...values, global: true });
            toast.add({
              title: t("Compétence enregistrée", "Skill saved"),
              type: "success",
            });
          }}
          slugLocked
          submitLabel={t("Enregistrer les modifications", "Save changes")}
        />
      )}

      {/* A row that opens the confirmation, as deleting a Bot is on its own page. */}
      <PageSection title={t("Gérer", "Manage")}>
        <PageRows>
          <Item
            render={<button onClick={() => setRemoving(true)} type="button" />}
            size="sm"
          >
            <ItemMedia variant="icon">
              <IconTrash />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Supprimer", "Delete")}</ItemTitle>
              <ItemDescription>
                {t(
                  "Plus personne ne pourra la lancer, et aucun collègue IA ne la proposera. Cette action est définitive.",
                  "People can't run it any more, and no Bot offers it. You can't undo this.",
                )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <IconChevronRight className="size-4 text-muted-foreground" />
            </ItemActions>
          </Item>
        </PageRows>
      </PageSection>

      <Dialog onOpenChange={setRemoving} open={removing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(`Supprimer ${skill.title} ?`, `Delete ${skill.title}?`)}
            </DialogTitle>
            <DialogDescription>
              {t(
                "Plus personne ne pourra la lancer, et aucun collègue IA ne la proposera. Cette action est définitive.",
                "People can't run it any more, and no Bot offers it. You can't undo this.",
              )}
            </DialogDescription>
          </DialogHeader>
          {removeSkill.error ? (
            <p className="text-destructive text-sm" role="alert">
              {removeSkill.error.message}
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
              disabled={removeSkill.isPending}
              onClick={() =>
                removeSkill.mutate(skill.slug, {
                  onSuccess: () => navigate(paths.skills()),
                })
              }
              size="sm"
              variant="destructive"
            >
              {removeSkill.isPending
                ? t("Suppression…", "Deleting…")
                : t("Supprimer", "Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
