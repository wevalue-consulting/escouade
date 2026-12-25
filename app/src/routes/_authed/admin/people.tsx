import { de } from "@openbot/shared/elision";
import {
  IconLock,
  IconSearch,
  IconShieldCheck,
  IconUser,
  IconUsers,
} from "@tabler/icons-react";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { Switch } from "@/components/ui/switch";
import { stepsNotRecorded } from "@/lib/audit/not-recorded-words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { terminateMemberComputersMutationOptions } from "@/lib/enterprise/mutations";
import { intlLocale, plural, t } from "@/lib/i18n";
import {
  notRecordedOf,
  setPersonAccessMutationOptions,
  setPersonRoleMutationOptions,
  setPersonServicesMutationOptions,
} from "@/lib/people/mutations";
import { type Person, peopleListQueryOptions } from "@/lib/people/queries";
import { PRODUCT } from "@/lib/product-name";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/people")({
  component: PeoplePage,
});

/** What each provider is called, since the id it registers under is not a name. */
const PROVIDER_NAMES: Record<string, string> = {
  google: "Google",
  microsoft: "Microsoft",
  okta: "Okta",
  proconnect: "ProConnect",
};

/**
 * The second line of a person's row: how they got here, and when they were last here.
 *
 * The address is the title, so this is everything else worth knowing at a glance while deciding
 * whether somebody should still have access.
 */
function describe(person: Person): string {
  const providers = person.providers
    .map((provider) => PROVIDER_NAMES[provider] ?? provider)
    .join(", ");
  const when = person.lastSignedInAt
    ? t(
        `dernière connexion le ${new Date(person.lastSignedInAt).toLocaleDateString(intlLocale())}`,
        `last signed in ${new Date(person.lastSignedInAt).toLocaleDateString()}`,
      )
    : t("jamais connecté", "never signed in");

  if (person.revoked)
    return t(
      `Accès retiré · ${providers || "aucun fournisseur"} · ${when}`,
      `Access removed · ${providers || "no provider"} · ${when}`,
    );
  if (person.configuredAdmin) {
    return t(
      `Administrateur par configuration · ${when}`,
      `Admin by configuration · ${when}`,
    );
  }
  return `${providers || t("aucun fournisseur", "no provider")} · ${when}`;
}

function PeoplePage() {
  const [search, setSearch] = useState("");
  /*
   * Debounced, so typing a name is one request rather than one per keystroke against an aggregate
   * over every user in the deployment.
   */
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const people = useInfiniteQuery(peopleListQueryOptions(query));
  const rows = people.data?.pages.flatMap((page) => page.people) ?? [];
  const directory = people.data?.pages[0]?.directory;
  const setServices = useMutation(
    setPersonServicesMutationOptions(queryClient),
  );
  const currentUser = useQuery(currentUserQueryOptions());
  const setRole = useMutation(setPersonRoleMutationOptions(queryClient));
  const setAccess = useMutation(setPersonAccessMutationOptions(queryClient));
  /*
   * Escouade (#2239) : retirer révoque les comptes connectés de la personne et met ses tâches
   * programmées en pause, et rétablir ne rend ni les uns ni les autres. La fenêtre le dit avant.
   */
  const [removing, setRemoving] = useState<Person | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  // Offboarding: stops this person's Bots' computers, keeping their disks. Access is unchanged.
  const terminate = useMutation(terminateMemberComputersMutationOptions());

  // The server refuses these too. Disabling them here is so the screen does not offer something it
  // knows will be refused, not so the rule is enforced in the browser.
  const failure =
    setServices.error ?? setRole.error ?? setAccess.error ?? terminate.error;
  // Escouade (#559) : que le retrait ait réussi ou échoué.
  const accessNotRecorded = notRecordedOf(setAccess);

  return (
    <PageShell
      description={t(
        "Gérez l'accès des agents qui se sont connectés. Seuls les administrateurs ont accès aux pages d'administration.",
        "Manage access for people who have signed in. Only admins can access the Admin pages.",
      )}
      title={t("Personnes", "People")}
    >
      <PageSection
        description={t(
          "Les adresses de INITIAL_ADMIN_EMAILS sont toujours administrateurs. Vous ne pouvez pas les modifier ici.",
          "Addresses in INITIAL_ADMIN_EMAILS are always admins. You can't change them here.",
        )}
        title={t("Qui est là", "Who is here")}
      >
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failure.message}
          </p>
        ) : null}
        {/*
         * Escouade (#522) : le retrait est allé au bout, mais le registre n'a pas pu en inscrire une
         * partie. Dit à part, comme une alerte : l'administrateur doit le savoir, et c'est un échec
         * même si l'accès est bien retiré.
         *
         * Escouade (#559) : de même quand une autre partie du retrait a échoué. L'échec est dit
         * au-dessus, et ce nombre à côté.
         */}
        {accessNotRecorded ? (
          <p className="mt-4 text-sm" role="alert">
            {stepsNotRecorded(accessNotRecorded)}
          </p>
        ) : null}
        {terminate.data ? (
          <p className="mt-4 text-muted-foreground text-sm" role="status">
            {t(
              `${terminate.data.stopped.length} ${plural(terminate.data.stopped.length, "ordinateur arrêté", "ordinateurs arrêtés")}`,
              `Stopped ${terminate.data.stopped.length} ${terminate.data.stopped.length === 1 ? "computer" : "computers"}`,
            )}
            {terminate.data.failed.length > 0
              ? t(
                  `. ${terminate.data.failed.length} ${plural(terminate.data.failed.length, "n'a pas pu être arrêté", "n'ont pas pu être arrêtés")}`,
                  `. ${terminate.data.failed.length} couldn't be stopped`,
                )
              : ""}
            {t(". Leurs disques sont conservés.", ". Their disks are kept.")}
          </p>
        ) : null}
        {/*
          Server-side search. Filtering what already arrived would only search the first page, which
          is the opposite of what somebody looking for a colleague needs.
        */}
        <Input
          aria-label={t("Rechercher des personnes", "Search people")}
          className="mt-4"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t(
            "Rechercher par nom ou adresse",
            "Search by name or address",
          )}
          value={search}
        />

        {!!directory?.empty.length && (
          <p>
            {t("Services sans membre connu", "Services without known members")}{" "}
            · {directory.empty.join(", ")}
          </p>
        )}
        {people.isPending ? null : people.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger les personnes. Rechargez la page.",
              "Couldn't load people. Reload the page.",
            )}
          </p>
        ) : rows.length === 0 ? (
          <PageEmpty
            icon={query ? IconSearch : IconUsers}
            title={
              query
                ? t("Aucun résultat", "No matches")
                : t(
                    "Personne ne s'est encore connecté",
                    "Nobody has signed in yet",
                  )
            }
          >
            {query
              ? t(
                  `Personne ne correspond à « ${query} ».`,
                  `Nobody matches "${query}".`,
                )
              : t(
                  "Les agents apparaissent ici dès leur première connexion.",
                  "People show here once they do.",
                )}
          </PageEmpty>
        ) : (
          <PageRows>
            {rows.map((person, index) => {
              const isSelf = person.id === currentUser.data?.id;
              const busy = setRole.isPending || setAccess.isPending;

              return (
                <StaggerItem index={index} key={person.id}>
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      {person.revoked ? (
                        <IconLock />
                      ) : person.role === "admin" ? (
                        <IconShieldCheck />
                      ) : (
                        <IconUser />
                      )}
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{person.name ?? person.email}</ItemTitle>
                      <ItemDescription>
                        {person.name ? `${person.email} · ` : ""}
                        {describe(person)}
                      </ItemDescription>
                      {directory && (
                        <>
                          <p>
                            {person.services?.length
                              ? person.services.join(", ")
                              : t(
                                  "Sans service. Périmètre prévu : comptes personnels et sources communes.",
                                  "No service. Intended scope: personal accounts and common sources.",
                                )}
                          </p>
                          {directory.scim ? (
                            <small>
                              {t(
                                "Géré par l'annuaire",
                                "Managed by the directory",
                              )}
                            </small>
                          ) : (
                            !isSelf && (
                              <form
                                key={JSON.stringify(person.services)}
                                aria-label={t(
                                  `Services ${de(person.email)}`,
                                  `Services for ${person.email}`,
                                )}
                                onSubmit={(event) => {
                                  event.preventDefault();
                                  const selected = new FormData(
                                    event.currentTarget,
                                  )
                                    .getAll("service")
                                    .map(String);
                                  setServices.mutate({
                                    userId: person.id,
                                    services: selected,
                                  });
                                }}
                              >
                                <fieldset disabled={setServices.isPending}>
                                  <legend>{t("Services", "Services")}</legend>
                                  {directory.services.map((name) => (
                                    <label key={name} className="me-3">
                                      <input
                                        type="checkbox"
                                        name="service"
                                        value={name}
                                        defaultChecked={person.services?.includes(
                                          name,
                                        )}
                                      />{" "}
                                      {name}
                                    </label>
                                  ))}
                                  <Button
                                    type="submit"
                                    size="sm"
                                    variant="outline"
                                  >
                                    {t("Enregistrer", "Save")}
                                  </Button>
                                </fieldset>
                              </form>
                            )
                          )}
                        </>
                      )}
                    </ItemContent>
                    <ItemActions>
                      {/*
                       * Removing access is the louder decision, so it is a button rather than a
                       * second switch: two switches on one row invites somebody to flip the wrong
                       * one, and these two do very different things.
                       */}
                      <Button
                        disabled={terminate.isPending}
                        onClick={() => terminate.mutate(person.id)}
                        size="sm"
                        variant="outline"
                      >
                        {t("Arrêter les ordinateurs", "Stop computers")}
                      </Button>
                      <Button
                        disabled={busy || isSelf || person.configuredAdmin}
                        aria-haspopup={person.revoked ? undefined : "dialog"}
                        onClick={() => {
                          if (person.revoked) {
                            setAccess.mutate({
                              userId: person.id,
                              revoked: false,
                            });
                            return;
                          }
                          setRemoving(person);
                          setRemoveOpen(true);
                        }}
                        size="sm"
                        variant={person.revoked ? "outline" : "destructive"}
                      >
                        {person.revoked
                          ? t("Rétablir", "Restore")
                          : t("Retirer", "Remove")}
                      </Button>
                      <Switch
                        aria-label={t(
                          `Administrateur : ${person.email}`,
                          `Admin: ${person.email}`,
                        )}
                        checked={person.role === "admin"}
                        disabled={busy || person.configuredAdmin || isSelf}
                        onCheckedChange={(checked) =>
                          setRole.mutate({
                            userId: person.id,
                            role: checked ? "admin" : "user",
                          })
                        }
                      />
                    </ItemActions>
                  </Item>
                  {index !== rows.length - 1 && <Separator />}
                </StaggerItem>
              );
            })}
          </PageRows>
        )}

        {/*
          Only when there is one. A button that says there is more when there is not is worse than
          no button, and this list ends for most deployments on the first page.
        */}
        {people.hasNextPage ? (
          <Button
            className="mt-4"
            disabled={people.isFetchingNextPage}
            onClick={() => people.fetchNextPage()}
            size="sm"
            variant="outline"
          >
            {people.isFetchingNextPage
              ? t("Chargement…", "Loading…")
              : t("Afficher plus", "Show more")}
          </Button>
        ) : null}
      </PageSection>

      {/* `removing` reste posé à la fermeture : le nom ne disparaît pas pendant l'animation. */}
      <Dialog onOpenChange={setRemoveOpen} open={removeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(
                `Retirer l'accès ${de(removing?.name ?? removing?.email ?? "")} ?`,
                `Remove access for ${removing?.name ?? removing?.email ?? ""}?`,
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                `Cette personne est déconnectée et ne peut plus entrer. ${PRODUCT} n'a plus accès à ses comptes, comme la messagerie ou l'agenda, et ses tâches programmées sont mises en pause. Ses conversations sont conservées.`,
                `This person is signed out and can't come back in. ${PRODUCT} loses access to their accounts, such as mail or calendar, and their scheduled tasks are paused. Their conversations are kept.`,
              )}
              <span className="mt-2 block text-foreground">
                {t(
                  "« Rétablir » la laissera entrer de nouveau, sans rien remettre en marche : il faudra reconnecter ses comptes et réactiver ses tâches.",
                  "“Restore” lets them back in but turns nothing back on: their accounts have to be connected again, and their tasks turned back on.",
                )}
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setRemoveOpen(false)}
              size="sm"
              variant="ghost"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={setAccess.isPending}
              onClick={() => {
                if (!removing) return;
                // Réussi ou non, la page dit le résultat : la fenêtre se ferme.
                setAccess.mutate(
                  { userId: removing.id, revoked: true },
                  { onSettled: () => setRemoveOpen(false) },
                );
              }}
              size="sm"
              variant="destructive"
            >
              {setAccess.isPending
                ? t("Retrait…", "Removing…")
                : t("Retirer l'accès", "Remove access")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
