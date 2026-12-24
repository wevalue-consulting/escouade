import { elide } from "@openbot/shared/elision";
import {
  IconChevronRight,
  IconCopy,
  IconEyeOff,
  IconPin,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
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
import {
  deleteAgentMutationOptions,
  duplicateAgentMutationOptions,
  setAgentHiddenMutationOptions,
  setAgentPinnedMutationOptions,
} from "@/lib/agents/mutations";
import { useNomCollegue } from "@/lib/agents/nom-collegue";
import type { AgentProfile } from "@/lib/agents/queries";
import { resetBotMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  botResetPlanQueryOptions,
  type ResetPlan,
} from "@/lib/bot-lifecycle/queries";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { plural, t } from "@/lib/i18n";
import { queryClient } from "@/query-client";

/**
 * Whether this is the personal edition, where one person uses OpenBot. Nobody else has a Bots list
 * or a conversation with a Bot there, so the rows below say nothing about other people.
 */
function usePersonal(): boolean {
  return (
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal"
  );
}

/** Each count the notice lists, in the words the person reads, skipping the kinds with nothing. */
function resetLines(plan: ResetPlan): string[] {
  const lines: [number, string, string, string, string][] = [
    [
      plan.conversations,
      "conversation",
      "conversations",
      "conversation",
      "conversations",
    ],
    [
      plan.memorySources,
      "source de mémoire",
      "sources de mémoire",
      "memory source",
      "memory sources",
    ],
    [
      plan.memories,
      "souvenir importé",
      "souvenirs importés",
      "imported memory",
      "imported memories",
    ],
    [
      plan.routines,
      "tâche programmée",
      "tâches programmées",
      "routine",
      "routines",
    ],
    [plan.responsibilities, "objectif", "objectifs", "goal", "goals"],
    [
      plan.followUps,
      "relance programmée",
      "relances programmées",
      "scheduled follow-up",
      "scheduled follow-ups",
    ],
    [
      plan.formedMemories,
      "souvenir qu'il a formé",
      "souvenirs qu'il a formés",
      "memory it formed",
      "memories it formed",
    ],
    [
      plan.backgroundResearch,
      "recherche de fond",
      "recherches de fond",
      "background research",
      "background research",
    ],
    [
      plan.standingApprovals,
      "autorisation permanente",
      "autorisations permanentes",
      "standing permission",
      "standing permissions",
    ],
  ];
  return lines
    .filter(([count]) => count > 0)
    .map(
      ([count, one, many, enOne, enMany]) =>
        `${count} ${plural(count, one, many, enOne, enMany)}`,
    );
}

function ResetDialog({
  agent,
  onOpenChange,
  open,
}: {
  agent: AgentProfile;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const plan = useQuery({
    ...botResetPlanQueryOptions(agent.id),
    enabled: open,
  });
  const nom = useNomCollegue(agent.id, agent.name);
  const reset = useMutation(resetBotMutationOptions(queryClient));
  const memory = useOffersMemory();
  const personal = usePersonal();
  const lines = plan.data ? resetLines(plan.data) : [];
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t(`Réinitialiser ${nom} ?`, `Reset ${nom}?`)}
          </DialogTitle>
          <DialogDescription>
            {personal
              ? t(
                  `Cela supprime ce ${elide("que", nom)} a en commun avec vous. Cette action est définitive.`,
                  `This deletes what ${nom} has with you. You can't undo this.`,
                )
              : t(
                  `Cela supprime ce ${elide("que", nom)} a en commun avec vous. Les conversations et les données des autres personnes restent. Cette action est définitive.`,
                  `This deletes what ${nom} has with you. Other people's conversations and data stay. You can't undo this.`,
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {plan.isPending ? null : plan.error ? (
            <p className="text-destructive text-sm" role="alert">
              {t(
                "Impossible de vérifier ce qu'une réinitialisation supprimerait. Réessayez.",
                "Couldn't check what a reset would delete. Try again.",
              )}
            </p>
          ) : reset.isSuccess ? (
            <p className="text-sm">
              {t(
                `C'est fait. ${nom} repart de zéro avec vous.`,
                `Done. ${nom} starts fresh with you.`,
              )}
            </p>
          ) : (
            <div className="grid gap-2 text-sm">
              {lines.length === 0 ? (
                <p>
                  {t(
                    "Il n'y a rien à vous à supprimer.",
                    "There's nothing of yours to delete.",
                  )}
                </p>
              ) : (
                <>
                  <p>{t("Seront supprimés :", "This will delete:")}</p>
                  <ul className="list-disc pl-5">
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
              {plan.data.sharedConversationsKept > 0 ? (
                <p className="text-muted-foreground">
                  {t(
                    `${plan.data.sharedConversationsKept} ${plural(plan.data.sharedConversationsKept, "conversation partagée avec d'autres personnes ou collègues IA sera conservée.", "conversations partagées avec d'autres personnes ou collègues IA seront conservées.")}`,
                    `${plan.data.sharedConversationsKept} conversation${plan.data.sharedConversationsKept === 1 ? " is" : "s are"} shared with other people or Bots and will be kept.`,
                  )}
                </p>
              ) : null}
              {/* Where memory isn't offered there are no memories to keep (see `offersMemory`). */}
              {memory ? (
                <p className="text-muted-foreground">
                  {t(
                    "Les souvenirs que vous avez vous-même confiés à un collègue IA sont conservés.",
                    "Memories you told a Bot yourself are kept.",
                  )}
                </p>
              ) : null}
            </div>
          )}
          {reset.error ? (
            <p className="mt-2 text-destructive text-sm" role="alert">
              {reset.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            onClick={() => onOpenChange(false)}
            size="sm"
            variant="outline"
          >
            {reset.isSuccess ? t("Fermer", "Close") : t("Annuler", "Cancel")}
          </Button>
          {reset.isSuccess ? null : (
            <Button
              disabled={!plan.data || lines.length === 0 || reset.isPending}
              onClick={() => reset.mutate(agent.id)}
              size="sm"
              variant="destructive"
            >
              {reset.isPending
                ? t("Réinitialisation…", "Resetting…")
                : t("Supprimer et réinitialiser", "Delete and reset")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What can be done to a Bot: pin and hide (the person's own list only), duplicate, reset what it
 * has with this person, and, for whoever may manage it, delete it. The personal edition has one
 * person, so there the rows don't mention anybody else's list or conversations.
 *
 * Navigation is the caller's: hiding and deleting leave the page, duplicating opens the copy.
 */
export function ManageSection({
  agent,
  onHidden,
  onDuplicated,
  onDeleted,
}: {
  agent: AgentProfile;
  onHidden: () => void;
  onDuplicated: (copyId: string) => void;
  onDeleted: () => void;
}) {
  const nom = useNomCollegue(agent.id, agent.name);
  const setPinned = useMutation(setAgentPinnedMutationOptions(queryClient));
  const setHidden = useMutation(setAgentHiddenMutationOptions(queryClient));
  const duplicate = useMutation(duplicateAgentMutationOptions(queryClient));
  const remove = useMutation(deleteAgentMutationOptions(queryClient));
  const [resetOpen, setResetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const memory = useOffersMemory();
  const personal = usePersonal();
  // Said only where somebody else has a list of their own.
  const onlyYours = personal
    ? ""
    : t(" Seule votre liste change.", " Only your list changes.");
  const error = setPinned.error ?? setHidden.error ?? duplicate.error;
  // An administrator put it in this person's list; it stays pinned and cannot be hidden.
  const assigned = agent.assignedToMe === true;

  return (
    <PageSection title={t("Gérer", "Manage")}>
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {error.message}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPin />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Épinglé", "Pinned")}</ItemTitle>
            <ItemDescription>
              {assigned
                ? t(
                    "Un administrateur vous l'a attribué. Il reste en haut de votre liste de collègues IA.",
                    "An admin assigned it to you. It stays at the top of your Bots list.",
                  )
                : agent.pinned
                  ? t(
                      `En haut de votre liste de collègues IA.${onlyYours}`,
                      `At the top of your Bots list.${onlyYours}`,
                    )
                  : t(
                      `Le garder en haut de votre liste de collègues IA.${onlyYours}`,
                      `Keep it at the top of your Bots list.${onlyYours}`,
                    )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={t("Épinglé", "Pinned")}
              checked={agent.pinned || assigned}
              disabled={assigned || setPinned.isPending}
              onCheckedChange={(pinned) =>
                setPinned.mutate({ agentId: agent.id, pinned })
              }
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconEyeOff />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Masqué", "Hidden")}</ItemTitle>
            <ItemDescription>
              {assigned
                ? t(
                    "Un administrateur vous l'a attribué. Vous ne pouvez pas le masquer.",
                    "An admin assigned it to you. You can't hide it.",
                  )
                : agent.hidden
                  ? t(
                      `Sous « Masqués » dans votre liste de collègues IA.${onlyYours}`,
                      `Under Hidden on your Bots list.${onlyYours}`,
                    )
                  : t(
                      `Le retirer de votre liste de collègues IA.${onlyYours}`,
                      `Take it off your Bots list.${onlyYours}`,
                    )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={t("Masqué", "Hidden")}
              checked={agent.hidden}
              disabled={assigned || setHidden.isPending}
              onCheckedChange={async (hidden) => {
                await setHidden.mutateAsync({ agentId: agent.id, hidden });
                if (hidden) onHidden();
              }}
            />
          </ItemActions>
        </Item>
        <Separator />
        <Item
          render={
            <button
              disabled={duplicate.isPending}
              onClick={async () =>
                onDuplicated((await duplicate.mutateAsync(agent.id)).id)
              }
              type="button"
            />
          }
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconCopy />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Dupliquer", "Duplicate")}</ItemTitle>
            <ItemDescription>
              {t(
                "Créer votre propre copie. Ses conversations et ses clés ne sont pas copiées.",
                "Make your own copy. Its conversations and keys aren't copied.",
              )}
            </ItemDescription>
          </ItemContent>
        </Item>
        <Separator />
        <Item
          render={<button onClick={() => setResetOpen(true)} type="button" />}
          size="sm"
        >
          <ItemMedia variant="icon">
            <IconRefresh />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{t("Réinitialiser", "Reset")}</ItemTitle>
            <ItemDescription>
              {/* Where memory isn't offered a Bot remembers nothing to delete (see `offersMemory`). */}
              {memory
                ? t(
                    "Supprimer vos conversations avec lui, ce qu'il retient pour vous et ses tâches programmées. Vous verrez la liste avant.",
                    "Delete your conversations with it, what it remembers for you, and its scheduled work. You'll see the list first.",
                  )
                : t(
                    "Supprimer vos conversations avec lui et ses tâches programmées. Vous verrez la liste avant.",
                    "Delete your conversations with it and its scheduled work. You'll see the list first.",
                  )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
        {agent.canManage ? (
          <>
            <Separator />
            <Item
              render={
                <button onClick={() => setDeleteOpen(true)} type="button" />
              }
              size="sm"
            >
              <ItemMedia variant="icon">
                <IconTrash />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Supprimer", "Delete")}</ItemTitle>
                <ItemDescription>
                  {/* A deleted Bot's conversations stay readable (channel-chat.tsx says so there). */}
                  {personal
                    ? t(
                        "Le supprime. Vous pourrez toujours lire vos conversations avec lui. Cette action est définitive.",
                        "Deletes it. You can still read your conversations with it. You can't undo this.",
                      )
                    : t(
                        "Le supprime pour tout le monde. Cette action est définitive.",
                        "Deletes it for everyone. You can't undo this.",
                      )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </>
        ) : null}
      </PageRows>
      <ResetDialog agent={agent} onOpenChange={setResetOpen} open={resetOpen} />
      <Dialog onOpenChange={setDeleteOpen} open={deleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(`Supprimer ${nom} ?`, `Delete ${nom}?`)}
            </DialogTitle>
            <DialogDescription>
              {personal
                ? t(
                    "Vous pourrez toujours lire vos conversations avec lui, mais il ne pourra plus répondre. Cette action est définitive.",
                    "You can still read your conversations with it, but it can't reply. You can't undo this.",
                  )
                : t(
                    "Il est supprimé pour tout le monde. Cette action est définitive.",
                    "It's deleted for everyone. You can't undo this.",
                  )}
            </DialogDescription>
          </DialogHeader>
          {remove.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {remove.error.message}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setDeleteOpen(false)}
              size="sm"
              variant="outline"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={remove.isPending}
              onClick={async () => {
                await remove.mutateAsync(agent.id);
                onDeleted();
              }}
              size="sm"
              variant="destructive"
            >
              {remove.isPending
                ? t("Suppression…", "Deleting…")
                : t("Supprimer", "Delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}
