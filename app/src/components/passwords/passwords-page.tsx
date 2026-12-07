import { IconKey, IconLockOff, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { intlLocale, t } from "@/lib/i18n";
import {
  deleteSavedLoginGrantMutationOptions,
  deleteSavedLoginMutationOptions,
} from "@/lib/passwords/mutations";
import {
  type SavedLoginGrant,
  savedLoginsQueryOptions,
  suspensionReason,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The logins you saved from a private sign-in form.
 *
 * The site and username only: a password is write-only, and this page can delete one but never show
 * it. A saved login is used only when you confirm it in a sign-in form, or by a Bot you let use it
 * without asking again.
 *
 * Escouade (#231, spec 13 §6) : sous chaque identifiant, les accords (les collègues IA qui peuvent
 * s'en servir sans redemander), leur dernière utilisation, leur suspension et sa raison, et
 * « Retirer ». Capacité fermée, l'écran montre encore identifiants et accords, pour les supprimer et
 * les retirer : le serveur laisse passer les suppressions.
 *
 * Under Settings. The personal edition calls it Saved logins, and links to it from Connections too.
 */
export function PasswordsPage() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const logins = useQuery(savedLoginsQueryOptions());
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  const revoke = useMutation(deleteSavedLoginGrantMutationOptions(queryClient));
  const grants = logins.data?.grants ?? [];
  return (
    <PageShell
      title={
        personal
          ? t("Identifiants enregistrés", "Saved logins")
          : t("Mots de passe", "Passwords")
      }
      description={t(
        "Gérez les identifiants de sites web enregistrés. Les collègues IA ne voient pas vos mots de passe. Vous choisissez ceux qui peuvent s'en servir sans vous redemander.",
        "Manage saved website logins. Bots cannot see your passwords. You choose which ones can use them without asking you again.",
      )}
    >
      <PageSection
        title={
          personal ? undefined : t("Identifiants enregistrés", "Saved logins")
        }
        description={logins.data ? closedNotice(logins.data) : undefined}
      >
        {logins.isPending ? null : logins.error ? (
          <p className="text-destructive text-sm" role="alert">
            {t(
              "Vos mots de passe n'ont pas pu être chargés. Rechargez la page.",
              "Couldn't load your passwords. Reload the page.",
            )}
          </p>
        ) : logins.data.logins.length === 0 ? (
          !logins.data.passwordManager ? (
            <PageEmpty
              icon={IconLockOff}
              title={t(
                "Les mots de passe enregistrés sont désactivés",
                "Saved passwords are off",
              )}
            >
              {t(
                "L'administrateur les a désactivés. Le formulaire de connexion ne propose plus d'en enregistrer.",
                "An admin turned them off. The sign-in form no longer offers to save one.",
              )}
            </PageEmpty>
          ) : (
            <PageEmpty
              icon={IconKey}
              title={t(
                "Aucun identifiant enregistré pour l'instant",
                "No saved logins yet",
              )}
            >
              {t(
                "Choisissez « Enregistrer dans les mots de passe » quand vous connectez un collègue IA à un site web.",
                "Choose Save to Passwords when you sign a Bot in to a website.",
              )}
            </PageEmpty>
          )
        ) : (
          <PageRows>
            {logins.data.logins.map((login, index) => {
              const own = grants.filter((grant) => grant.loginId === login.id);
              const noteId = `retrait-${login.id}`;
              return (
                <div key={login.id}>
                  {index > 0 ? <Separator /> : null}
                  <Item size="sm">
                    <ItemMedia variant="icon">
                      <IconKey />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{login.origin}</ItemTitle>
                      <ItemDescription>
                        {login.username}
                        {login.lastUsedAt
                          ? t(
                              ` · dernière utilisation le ${day(login.lastUsedAt)}`,
                              ` · last used ${day(login.lastUsedAt)}`,
                            )
                          : t(" · jamais utilisé", " · never used")}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        aria-label={t(
                          `Supprimer l'identifiant de ${login.origin}`,
                          `Delete login for ${login.origin}`,
                        )}
                        size="sm"
                        variant="ghost"
                        disabled={remove.isPending}
                        onClick={() => remove.mutate(login.id)}
                      >
                        <IconTrash />
                      </Button>
                    </ItemActions>
                    {own.length > 0 ? (
                      /*
                       * Les accords sont un ensemble sous la ligne : `ItemFooter`, qui passe à la
                       * ligne (skill openbot-screen-layout, procédure 2).
                       */
                      <ItemFooter className="flex-col items-stretch gap-2">
                        <ul className="flex flex-col gap-2">
                          {own.map((grant) => (
                            <GrantLine
                              key={grant.id}
                              grant={grant}
                              closed={
                                !logins.data.passwordManager ||
                                logins.data.savedLoginGrants === false
                              }
                              noteId={noteId}
                              pending={revoke.isPending}
                              onRevoke={() => revoke.mutate(grant.id)}
                            />
                          ))}
                        </ul>
                        <p
                          id={noteId}
                          className="max-w-prose text-muted-foreground text-xs"
                        >
                          {t(
                            "Retirer un accord ne déconnecte pas le collègue IA du site : sa session reste dans son navigateur jusqu'à ce que le site y mette fin.",
                            "Removing a permission doesn't sign the Bot out of the site: its session stays in its browser until the site ends it.",
                          )}
                        </p>
                      </ItemFooter>
                    ) : null}
                  </Item>
                </div>
              );
            })}
          </PageRows>
        )}
        {remove.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {remove.error.message}
          </p>
        ) : null}
        {revoke.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {revoke.error.message}
          </p>
        ) : null}
      </PageSection>
    </PageShell>
  );
}

/**
 * Un accord : le collègue IA, sa dernière utilisation, sa suspension, et « Retirer ».
 *
 * `closed` : une des deux capacités est fermée pour la personne. L'accord ne sert pas, même si le
 * serveur ne l'a pas encore suspendu (un changement de rôle ou de groupe n'est vu qu'au remplissage),
 * et la case ne sera pas proposée : l'écran ne promet donc pas de reprise.
 */
function GrantLine({
  grant,
  closed,
  noteId,
  pending,
  onRevoke,
}: {
  grant: SavedLoginGrant;
  closed: boolean;
  noteId: string;
  pending: boolean;
  onRevoke: () => void;
}) {
  const name = grant.botName ?? t("Un collègue IA supprimé", "A deleted Bot");
  const reason = suspensionReason(grant.suspendedReason);
  return (
    <li className="flex items-center justify-between gap-3">
      <div className="min-w-0 text-sm">
        <p className="font-medium">
          {grant.suspendedAt || closed
            ? t(`${name} : accord suspendu`, `${name}: permission suspended`)
            : t(
                `${name} peut s'en servir sans vous redemander`,
                `${name} can use it without asking you again`,
              )}
        </p>
        <p className="text-muted-foreground">
          {grant.lastUsedAt
            ? t(
                `Dernière utilisation le ${day(grant.lastUsedAt)}.`,
                `Last used ${day(grant.lastUsedAt)}.`,
              )
            : t("Jamais utilisé.", "Never used.")}
          {grant.suspendedAt
            ? ` ${
                reason
                  ? t(
                      `Suspendu le ${day(grant.suspendedAt)} : ${reason}.`,
                      `Suspended ${day(grant.suspendedAt)}: ${reason}.`,
                    )
                  : t(
                      `Suspendu le ${day(grant.suspendedAt)}.`,
                      `Suspended ${day(grant.suspendedAt)}.`,
                    )
              }`
            : null}
          {grant.suspendedAt && !closed
            ? ` ${t(
                "Il reprend quand vous cochez la case à la prochaine connexion par le formulaire.",
                "It resumes when you tick the box at the next sign-in through the form.",
              )}`
            : null}
        </p>
      </div>
      <Button
        size="sm"
        variant="outline"
        aria-label={t(
          `Retirer l'accord donné à ${name} pour ${grant.origin}`,
          `Remove the permission given to ${name} for ${grant.origin}`,
        )}
        aria-describedby={noteId}
        disabled={pending}
        onClick={onRevoke}
      >
        {t("Retirer", "Remove")}
      </Button>
    </li>
  );
}

/** Ce que l'administrateur a fermé, et ce qui reste permis : supprimer et retirer. */
function closedNotice(data: {
  passwordManager: boolean;
  savedLoginGrants?: boolean;
  logins: unknown[];
  grants?: unknown[];
}): string | undefined {
  if (!data.passwordManager)
    return data.logins.length === 0
      ? undefined
      : (data.grants?.length ?? 0) > 0
        ? t(
            "L'administrateur a désactivé les mots de passe enregistrés. Vos identifiants ne sont plus proposés et vos accords sont suspendus. Vous pouvez encore les supprimer et les retirer.",
            "An admin turned off saved passwords. Your logins are no longer offered and your permissions are suspended. You can still delete and remove them.",
          )
        : t(
            "L'administrateur a désactivé les mots de passe enregistrés. Vos identifiants ne sont plus proposés. Vous pouvez encore les supprimer.",
            "An admin turned off saved passwords. Your logins are no longer offered. You can still delete them.",
          );
  if (data.savedLoginGrants === false && (data.grants?.length ?? 0) > 0)
    return t(
      "L'administrateur a désactivé les connexions sans redemander. Vos accords sont suspendus. Vous pouvez encore les retirer.",
      "An admin turned off signing in without asking. Your permissions are suspended. You can still remove them.",
    );
  return undefined;
}

function day(at: string): string {
  return new Date(at).toLocaleDateString(intlLocale());
}
