import { IconBuildingBank, IconTrash } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useId, useState } from "react";
import { SignInSection } from "@/components/admin/controls/sign-in-section";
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
  DialogBody,
  DialogContent,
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
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import {
  deleteIdentityProviderMutationOptions,
  type IdentityProviderInput,
  registerIdentityProviderMutationOptions,
} from "@/lib/identity-providers/mutations";
import { identityProviderListQueryOptions } from "@/lib/identity-providers/queries";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/identity-providers")({
  staticData: {
    titre: { ecran: () => t("Fournisseurs d'identité", "Identity providers") },
  },
  component: IdentityProvidersPage,
});

/**
 * Escouade (#469) : ce qu'un retrait laisse. Les comptes des personnes restent liés à l'identifiant
 * (#459) : réenregistré sous cet identifiant avec le même émetteur, le fournisseur les retrouve.
 */
function removalNotice(providerId: string, kept: number | undefined): string {
  const removed = t(
    `Fournisseur « ${providerId} » retiré.`,
    `Removed “${providerId}”.`,
  );
  if (kept === undefined) return removed;
  if (kept === 0)
    return `${removed} ${t(
      "Aucun compte de personne n'y était lié.",
      "No one's account was linked to it.",
    )}`;
  if (kept === 1)
    return `${removed} ${t(
      "1 compte de personne reste lié à cet identifiant : réenregistré sous cet identifiant avec le même émetteur, le fournisseur le retrouvera.",
      "1 person's account stays linked to that identifier: registered again under it with the same issuer, the provider will find it.",
    )}`;
  return `${removed} ${t(
    `${kept} comptes de personnes restent liés à cet identifiant : réenregistré sous cet identifiant avec le même émetteur, le fournisseur les retrouvera.`,
    `${kept} people's accounts stay linked to that identifier: registered again under it with the same issuer, the provider will find them.`,
  )}`;
}

const EMPTY = {
  protocol: "saml" as "saml" | "oidc",
  providerId: "",
  domain: "",
  issuer: "",
  entryPoint: "",
  metadata: "",
  clientId: "",
  clientSecret: "",
};

function IdentityProvidersPage() {
  const providers = useQuery(identityProviderListQueryOptions());
  const register = useMutation(
    registerIdentityProviderMutationOptions(queryClient),
  );
  const remove = useMutation(
    deleteIdentityProviderMutationOptions(queryClient),
  );
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY);
  const formId = useId();

  // A removal failure belongs on the page: there is no dialog to put it in. A registration failure
  // is shown inside the dialog instead, where the person who caused it is looking.
  const failure = remove.error;
  // Escouade (#469) : ce que le dernier retrait a laissé, lu dans la réponse (#459).
  const removal =
    remove.isSuccess && remove.variables !== undefined
      ? removalNotice(remove.variables, remove.data)
      : null;

  function submit(submission: React.FormEvent) {
    submission.preventDefault();
    const input: IdentityProviderInput =
      draft.protocol === "saml"
        ? {
            protocol: "saml",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            entryPoint: draft.entryPoint,
            metadata: draft.metadata,
          }
        : {
            protocol: "oidc",
            providerId: draft.providerId,
            domain: draft.domain,
            issuer: draft.issuer,
            clientId: draft.clientId,
            clientSecret: draft.clientSecret,
          };

    register.mutate(input, {
      onSuccess: () => {
        setDraft(EMPTY);
        setOpen(false);
      },
    });
  }

  return (
    <PageShell
      action={
        <Button onClick={() => setOpen(true)} size="lg">
          {t("Ajouter un fournisseur", "Add a provider")}
        </Button>
      }
      description={t(
        "Configurez le fournisseur SAML ou OpenID Connect de votre organisation. Le domaine de l'adresse décide du fournisseur par lequel chaque agent se connecte.",
        "Configure your company’s SAML or OpenID Connect provider. Email domains determine which provider people use to sign in.",
      )}
      title={t("Fournisseurs d'identité", "Identity providers")}
    >
      <PageSection
        description={t(
          "Google, Microsoft et Okta se règlent dans l'environnement. Ils n'apparaissent pas ici.",
          "Google, Microsoft and Okta are set in the environment. They don't show here.",
        )}
        title={t("Enregistrés", "Registered")}
      >
        {failure ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failure.message}
          </p>
        ) : null}
        {/*
         * Escouade (#469) : toujours là, vide tant qu'aucun retrait n'a abouti. Une région `status`
         * posée en même temps que son texte n'est souvent pas lue par les lecteurs d'écran : seul son
         * contenu change (Modern Web Guidance, « Live regions »).
         */}
        <p
          className={removal ? "mt-4 text-muted-foreground text-sm" : undefined}
          role="status"
        >
          {removal}
        </p>
        {providers.isPending ? null : providers.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger les fournisseurs d'identité. Rechargez la page.",
              "Couldn't load identity providers. Reload the page.",
            )}
          </p>
        ) : providers.data?.length === 0 ? (
          <PageEmpty
            action={
              <Button onClick={() => setOpen(true)} size="sm" variant="outline">
                {t("Ajouter un fournisseur", "Add a provider")}
              </Button>
            }
            icon={IconBuildingBank}
            title={t(
              "Aucun fournisseur d'identité pour l'instant",
              "No identity providers yet",
            )}
          >
            {t(
              "Utilisez les métadonnées fournies par l'équipe chargée des identités.",
              "Use the metadata from your identity team.",
            )}
          </PageEmpty>
        ) : (
          <PageRows>
            {providers.data?.map((provider, index) => (
              <StaggerItem index={index} key={provider.providerId}>
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconBuildingBank />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{provider.providerId}</ItemTitle>
                    <ItemDescription>
                      {provider.protocol.toUpperCase()} · {provider.domain} ·{" "}
                      {provider.issuer}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(provider.providerId)}
                      size="sm"
                      variant="destructive"
                    >
                      <IconTrash />
                      {t("Retirer", "Remove")}
                    </Button>
                  </ItemActions>
                </Item>
                {index !== (providers.data?.length ?? 0) - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>
      <SignInSection />

      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(
                "Ajouter un fournisseur d'identité",
                "Add an identity provider",
              )}
            </DialogTitle>
          </DialogHeader>
          <DialogBody className="mt-4 space-y-4 overflow-y-auto">
            {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
                direct child of DialogContent and keeps scrolling. */}
            <form className="flex flex-col gap-4" id={formId} onSubmit={submit}>
              <div className="flex gap-2">
                {(["saml", "oidc"] as const).map((protocol) => (
                  <Button
                    key={protocol}
                    onClick={() => setDraft({ ...draft, protocol })}
                    size="sm"
                    type="button"
                    variant={
                      draft.protocol === protocol ? "default" : "outline"
                    }
                  >
                    {protocol.toUpperCase()}
                  </Button>
                ))}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="providerId">{t("Nom", "Name")}</Label>
                <Input
                  id="providerId"
                  onChange={(event) =>
                    setDraft({ ...draft, providerId: event.target.value })
                  }
                  placeholder="acme-okta"
                  required
                  value={draft.providerId}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="domain">
                  {t("Domaine de messagerie", "Email domain")}
                </Label>
                <Input
                  id="domain"
                  onChange={(event) =>
                    setDraft({ ...draft, domain: event.target.value })
                  }
                  placeholder="acme.com"
                  required
                  value={draft.domain}
                />
                {/* Said out loud because it is the field that decides who this applies to. */}
                <p className="text-muted-foreground text-xs">
                  {t(
                    "Toute personne ayant une adresse de ce domaine se connecte ici. Séparez plusieurs domaines par des virgules.",
                    "Anybody with an address at this domain signs in here. Separate several with commas.",
                  )}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="issuer">{t("Émetteur", "Issuer")}</Label>
                <Input
                  id="issuer"
                  onChange={(event) =>
                    setDraft({ ...draft, issuer: event.target.value })
                  }
                  placeholder="https://acme.okta.com"
                  required
                  type="url"
                  value={draft.issuer}
                />
              </div>

              {draft.protocol === "saml" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="entryPoint">
                      {t("Adresse de connexion", "Sign-on URL")}
                    </Label>
                    <Input
                      id="entryPoint"
                      onChange={(event) =>
                        setDraft({ ...draft, entryPoint: event.target.value })
                      }
                      placeholder="https://acme.okta.com/app/.../sso/saml"
                      required
                      type="url"
                      value={draft.entryPoint}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="metadata">
                      {t("Métadonnées XML", "Metadata XML")}
                    </Label>
                    <Textarea
                      className="font-mono text-xs"
                      id="metadata"
                      onChange={(event) =>
                        setDraft({ ...draft, metadata: event.target.value })
                      }
                      placeholder="<EntityDescriptor …>"
                      required
                      rows={6}
                      value={draft.metadata}
                    />
                    <p className="text-muted-foreground text-xs">
                      {t(
                        "Le fichier fourni par l'équipe chargée des identités. Il contient le certificat de signature.",
                        "The file from your identity team. It includes the signing certificate.",
                      )}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="clientId">
                      {t("Identifiant client", "Client ID")}
                    </Label>
                    <Input
                      id="clientId"
                      onChange={(event) =>
                        setDraft({ ...draft, clientId: event.target.value })
                      }
                      required
                      value={draft.clientId}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="clientSecret">
                      {t("Secret client", "Client secret")}
                    </Label>
                    <Input
                      id="clientSecret"
                      onChange={(event) =>
                        setDraft({ ...draft, clientSecret: event.target.value })
                      }
                      required
                      type="password"
                      value={draft.clientSecret}
                    />
                  </div>
                </>
              )}
            </form>
            {/*
                Here as well as on the page behind, because while this is open the page behind it is
                not visible. A registration refused by the identity provider or by Better Auth left
                the dialog sitting there unchanged, which reads as the button not working.
              */}
            {register.error ? (
              <p className="text-destructive text-sm" role="alert">
                {register.error.message}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setOpen(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={register.isPending}
              form={formId}
              size="sm"
              type="submit"
            >
              {register.isPending
                ? t("Ajout…", "Adding…")
                : t("Ajouter", "Add")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
