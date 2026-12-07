import { IconKey, IconPlus } from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { RevokeCredentialDialog } from "@/components/manage/revoke-credential-dialog";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  type CredentialStatus,
  credentialListQueryOptions,
} from "@/lib/credentials/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";
import { useManagePaths } from "@/lib/manage-paths";
import { cn } from "@/lib/utils";

export function CredentialsPage() {
  const paths = useManagePaths();
  // Called Keys in the personal edition, which links here from Connections too.
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const credentials = useQuery(credentialListQueryOptions());
  /*
   * Escouade (#494) : « Révoquer » demande confirmation, puis la page dit ce qui s'est passé, chez
   * le fournisseur pour le jeton d'une personne (`revoke-words.ts`). Avant, un clic révoquait sans
   * rien demander ni rien dire.
   */
  const [asking, setAsking] = useState<CredentialStatus | null>(null);
  // À part, pour que le dialogue garde son texte pendant qu'il se ferme.
  const [askingOpen, setAskingOpen] = useState(false);
  const [revokedSaid, setRevokedSaid] = useState<string | null>(null);

  return (
    <PageShell
      action={
        // Its own screen, `credentials_.new.tsx`, which says why the form is not on this page.
        <Button
          render={(props) => <Link {...props} {...paths.newCredential()} />}
          size="sm"
          variant="ghost"
        >
          <IconPlus />
          {t("Ajouter un identifiant", "Add credential")}
        </Button>
      }
      description={
        personal
          ? t(
              "Les clés d'API et les jetons utilisés par vos applications et vos modèles. Une clé enregistrée ne peut plus être affichée.",
              "API keys and tokens your apps and models use. A saved key can't be viewed again.",
            )
          : t(
              "Gérez les clés et les jetons de ce déploiement. Un secret enregistré ne peut plus être affiché.",
              "Manage this deployment's keys and tokens. Saved secrets cannot be viewed again.",
            )
      }
      title={paths.credentialsLabel}
    >
      <PageSection title={t("Identifiants enregistrés", "Saved credentials")}>
        {/*
         * Toujours dans la page, vide tant que rien n'est révoqué : un lecteur d'écran annonce ce qui
         * change dans une région vivante déjà là, pas toujours une région créée déjà pleine (revue
         * de la PR 513). Vide, le paragraphe ne prend pas de place.
         */}
        <p className={cn("text-sm", revokedSaid && "mt-4")} role="status">
          {revokedSaid}
        </p>
        {credentials.isPending ? null : credentials.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger les identifiants. Rechargez la page.",
              "Couldn't load credentials. Reload the page.",
            )}
          </p>
        ) : credentials.data?.length === 0 ? (
          <PageEmpty
            action={
              <Button
                render={(props) => (
                  <Link {...props} {...paths.newCredential()} />
                )}
                size="sm"
                variant="outline"
              >
                <IconPlus />
                {t("Ajouter un identifiant", "Add credential")}
              </Button>
            }
            icon={IconKey}
            title={t("Aucun identifiant pour l'instant", "No credentials yet")}
          >
            {t(
              "Les clés et les jetons des modèles et des applications sont conservés ici.",
              "Keys and tokens for models and connectors are kept here.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {credentials.data?.map((credential, index) => (
              <StaggerItem index={index} key={credential.id}>
                <Item size="sm">
                  <ItemContent>
                    {/*
                     * Escouade (#522) : le connecteur par son titre et la personne par son nom,
                     * quand le serveur les connaît ; la clé sinon, comme avant.
                     */}
                    <ItemTitle>
                      {credential.providerName ?? credential.provider}
                    </ItemTitle>
                    <ItemDescription>
                      {credential.kind} ·{" "}
                      {credential.ownerName ?? credential.keyId} ·{" "}
                      {credential.revokedAt
                        ? t("révoqué", "revoked")
                        : t("actif", "active")}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      disabled={Boolean(credential.revokedAt)}
                      onClick={() => {
                        setRevokedSaid(null);
                        setAsking(credential);
                        setAskingOpen(true);
                      }}
                      size="sm"
                      variant="outline"
                    >
                      {t("Révoquer", "Revoke")}
                    </Button>
                  </ItemActions>
                </Item>
                {index !== (credentials.data?.length ?? 0) - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>
      <RevokeCredentialDialog
        credential={asking}
        onOpenChange={setAskingOpen}
        onRevoked={setRevokedSaid}
        open={askingOpen}
      />
    </PageShell>
  );
}
