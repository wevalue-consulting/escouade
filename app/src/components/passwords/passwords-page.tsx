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
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { intlLocale, t } from "@/lib/i18n";
import { deleteSavedLoginMutationOptions } from "@/lib/passwords/mutations";
import { savedLoginsQueryOptions } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The logins you saved from a private sign-in form.
 *
 * The site and username only: a password is write-only, and this page can delete one but never show
 * it. A saved login is used only when you confirm it in a sign-in form.
 *
 * Under Settings. The personal edition calls it Saved logins, and links to it from Connections too.
 */
export function PasswordsPage() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const logins = useQuery(savedLoginsQueryOptions());
  const remove = useMutation(deleteSavedLoginMutationOptions(queryClient));
  return (
    <PageShell
      title={
        personal
          ? t("Identifiants enregistrés", "Saved logins")
          : t("Mots de passe", "Passwords")
      }
      description={t(
        "Gérez les identifiants de sites web enregistrés. Les collègues IA ne voient pas vos mots de passe, et vous validez chaque utilisation.",
        "Manage saved website logins. Bots cannot see your passwords, and you approve each use.",
      )}
    >
      <PageSection
        title={
          personal ? undefined : t("Identifiants enregistrés", "Saved logins")
        }
      >
        {logins.isPending ? null : logins.error ? (
          <p className="text-destructive text-sm" role="alert">
            {t(
              "Vos mots de passe n'ont pas pu être chargés. Rechargez la page.",
              "Couldn't load your passwords. Reload the page.",
            )}
          </p>
        ) : !logins.data.passwordManager ? (
          <PageEmpty
            icon={IconLockOff}
            title={t(
              "Les mots de passe enregistrés sont désactivés",
              "Saved passwords are off",
            )}
          >
            {t(
              "L'administrateur les a désactivés. Vos identifiants sont conservés mais ne seront pas proposés.",
              "An admin turned them off. Your logins are kept but won't be offered.",
            )}
          </PageEmpty>
        ) : logins.data.logins.length === 0 ? (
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
        ) : (
          <PageRows>
            {logins.data.logins.map((login, index) => (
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
                            ` · dernière utilisation le ${new Date(login.lastUsedAt).toLocaleDateString(intlLocale())}`,
                            ` · last used ${new Date(login.lastUsedAt).toLocaleDateString()}`,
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
                </Item>
              </div>
            ))}
          </PageRows>
        )}
        {remove.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {remove.error.message}
          </p>
        ) : null}
      </PageSection>
    </PageShell>
  );
}
