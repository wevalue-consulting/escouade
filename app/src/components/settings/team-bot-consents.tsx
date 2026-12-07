import { useMutation, useQuery } from "@tanstack/react-query";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";
import { clearTeamBotConsentsMutationOptions } from "@/lib/team-bots";

/**
 * A Bot someone shared with you never uses its owner's accounts (#601): it uses yours, once you let
 * it on the card it shows you. This forgets every one of those answers, so each such Bot asks again.
 *
 * On Approvals rather than Connections because it is an answer to "may this Bot use my apps",
 * which is the question every other row on Approvals answers, not a connection of its own.
 */
export function TeamBotConsents() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const clear = useMutation(clearTeamBotConsentsMutationOptions());
  if (personal) return null;
  return (
    <PageSection
      description={t(
        "Un collègue IA partagé avec vous n'utilise jamais les comptes de son propriétaire. Il n'utilise les vôtres que là où vous avez dit oui dans une conversation.",
        "A Bot shared with you never uses its owner's accounts. It uses yours only where you said yes in a conversation.",
      )}
      title={t("Collègues IA partagés", "Shared Bots")}
    >
      {clear.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {clear.error.message}
        </p>
      ) : null}
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>
              {t(
                "Applications que vous laissez utiliser aux collègues IA partagés",
                "Apps you let shared Bots use",
              )}
            </ItemTitle>
            <ItemDescription>
              {clear.isSuccess
                ? t(
                    "Réinitialisé. Chaque collègue IA partagé vous redemandera.",
                    "Reset. Each shared Bot will ask again.",
                  )
                : t(
                    "Oublier toutes les réponses, pour que chaque collègue IA partagé vous redemande.",
                    "Forget every answer, so each shared Bot asks again.",
                  )}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button
              disabled={clear.isPending}
              onClick={() => clear.mutate()}
              size="sm"
              variant="outline"
            >
              {t("Réinitialiser", "Reset")}
            </Button>
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}
