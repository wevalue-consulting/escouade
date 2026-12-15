import { IconUser, IconUsers } from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  addGroupMemberMutationOptions,
  groupQueryOptions,
  removeGroupMemberMutationOptions,
} from "@/lib/groups";
import { plural, t } from "@/lib/i18n";
import { readOnlyGroupNotice, readOnlyGroupReason } from "./group-read-only";

/**
 * Who is in a group, from its top bar: how many people, and a dialog listing them where the creator
 * can take someone out, anyone else can leave, and anyone in it can add a person who has signed in
 * here. Everyone added sees the whole conversation.
 */
export function GroupPeopleButton({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  // #1276. Le bouton apparaît quand la lecture du fil a réussi. Le monter
  // ne doit pas relancer cette même lecture de tout le groupe.
  const group = useQuery({
    ...groupQueryOptions(channelId),
    refetchOnMount: false,
    refetchInterval: false,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  const add = useMutation(
    addGroupMemberMutationOptions(queryClient, channelId),
  );
  const remove = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const people = group.data?.people ?? [];
  if (!group.data || group.isError) return null;
  const readOnly = group.data.readOnly === true;
  const iCreated = people.some(
    (person) => person.creator && person.userId === me?.id,
  );
  const count = `${people.length} ${plural(people.length, "personne", "personnes", "person", "people")}`;

  return (
    <>
      <Button
        className="ml-auto"
        onClick={() => setOpen(true)}
        size="sm"
        variant="ghost"
      >
        <IconUsers />
        {count}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t("Personnes dans ce groupe", "People in this group")}
            </DialogTitle>
            <DialogDescription>
              {/*
               * Escouade (#701, #944) : en lecture seule, pourquoi et pour qui, puis pourquoi Quitter et
               * Retirer manquent, comme dans la conversation.
               */}
              {readOnly
                ? `${readOnlyGroupReason(group.data)} ${t(
                    "Vous pouvez consulter la liste des membres.",
                    "You can view the membership list.",
                  )} ${readOnlyGroupNotice(group.data, me?.id)}`
                : t(
                    "Chaque personne ici voit toute la conversation. Chaque collègue IA du groupe lui répond.",
                    "Everyone here sees the whole conversation. Every Bot in it answers them.",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 grid gap-4 overflow-y-auto">
            <div className="overflow-hidden rounded-lg">
              {people.map((person, index) => {
                const self = person.userId === me?.id;
                const removable = self ? !person.creator : iCreated;
                return (
                  <Fragment key={person.userId}>
                    {index > 0 ? <Separator /> : null}
                    <Item size="sm" variant="muted">
                      <ItemMedia variant="icon">
                        <IconUser />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>
                          {self
                            ? t("Vous", "You")
                            : (person.name ?? person.email)}
                        </ItemTitle>
                        <ItemDescription>
                          {person.creator
                            ? t("A créé ce groupe", "Started this group")
                            : person.email}
                        </ItemDescription>
                      </ItemContent>
                      {removable && !readOnly ? (
                        <ItemActions>
                          <Button
                            aria-label={
                              self
                                ? t("Quitter ce groupe", "Leave this group")
                                : t(
                                    `Retirer ${person.email}`,
                                    `Remove ${person.email}`,
                                  )
                            }
                            disabled={remove.isPending}
                            onClick={() => remove.mutate(person.userId)}
                            size="sm"
                            variant="outline"
                          >
                            {self
                              ? t("Quitter", "Leave")
                              : t("Retirer", "Remove")}
                          </Button>
                        </ItemActions>
                      ) : null}
                    </Item>
                  </Fragment>
                );
              })}
            </div>
            {readOnly ? null : (
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  add.mutate(email.trim(), { onSuccess: () => setEmail("") });
                }}
              >
                <Input
                  aria-label={t("Son adresse électronique", "Their email")}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder={t(
                    "Ajouter une personne par son adresse électronique",
                    "Add someone by email",
                  )}
                  type="email"
                  value={email}
                />
                <Button
                  disabled={!email.trim() || add.isPending}
                  size="sm"
                  type="submit"
                >
                  {t("Ajouter", "Add")}
                </Button>
              </form>
            )}
            {add.error || remove.error ? (
              <p className="text-destructive text-sm" role="alert">
                {(add.error ?? remove.error)?.message}
              </p>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
