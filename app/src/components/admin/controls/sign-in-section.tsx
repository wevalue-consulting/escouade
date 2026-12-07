import { IconFingerprint, IconShieldLock } from "@tabler/icons-react";
import { PageRows } from "@/components/layout/page-shell";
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
import { t } from "@/lib/i18n";
import { ControlsSection } from "./controls-section";

/** Admin, Identity providers: whether SSO is the only way in, and directory provisioning. */
export function SignInSection() {
  return (
    <ControlsSection
      description={t(
        "Les adresses de INITIAL_ADMIN_EMAILS peuvent toujours se connecter par un compte social, en secours. Chacune de ces connexions apparaît dans le registre.",
        "Addresses in INITIAL_ADMIN_EMAILS can always use social sign-in as an emergency way in. Each of those sign-ins shows in Audit.",
      )}
      title={t("Connexion", "Sign-in")}
    >
      {({ data, setSetting, saving }) => (
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconShieldLock />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t("Exiger le SSO", "Require SSO")}</ItemTitle>
              <ItemDescription>
                {data.settings.ssoRequired
                  ? t(
                      "Les personnes ne peuvent se connecter que par un fournisseur SAML ou OpenID Connect enregistré.",
                      "People can only sign in through a registered SAML or OpenID Connect provider.",
                    )
                  : t(
                      "Les personnes peuvent aussi se connecter avec Google, Microsoft ou Okta.",
                      "People can also sign in with Google, Microsoft or Okta.",
                    )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={t("Exiger le SSO", "Require SSO")}
                checked={data.settings.ssoRequired}
                disabled={saving}
                onCheckedChange={(checked) =>
                  setSetting("ssoRequired", checked)
                }
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconFingerprint />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {t("Provisionnement SCIM", "SCIM provisioning")}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                {data.scim.configured
                  ? t(
                      `Adresse de base de l'annuaire ${data.scim.baseUrl ?? "(définissez BETTER_AUTH_URL)"} avec le jeton porteur SCIM_BEARER_TOKEN. Le déprovisionnement ferme les sessions, bloque l'adresse, retire les identifiants des applications et arrête les ordinateurs.`,
                      `Directory base URL ${data.scim.baseUrl ?? "(set BETTER_AUTH_URL)"} with the SCIM_BEARER_TOKEN bearer token. Deprovisioning ends sessions, blocks the address, retires connector credentials and stops their computers.`,
                    )
                  : t(
                      "Désactivé. Définissez SCIM_BEARER_TOKEN pour accepter le provisionnement depuis Okta, Entra ou un autre annuaire.",
                      "Off. Set SCIM_BEARER_TOKEN to accept provisioning from Okta, Entra or another directory.",
                    )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <span className="text-muted-foreground text-sm">
                {data.scim.configured
                  ? t("Activé", "On")
                  : t("Désactivé", "Off")}
              </span>
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
