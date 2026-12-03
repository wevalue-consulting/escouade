import { IconShare } from "@tabler/icons-react";
import { PageRows } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { ControlsSection } from "./controls-section";

/** Admin, Automatic learning: whether people may open their recorded Skills to every Bot. */
export function SkillSharingSection() {
  return (
    <ControlsSection
      description={t(
        "Les enregistrements de chaque personne enseignent des compétences dans son propre espace Apprentissage, et ces compétences parviennent aux collègues IA qu'elle utilise. Une compétence partagée met le texte enregistré et commenté de cette personne sous les yeux des collègues IA de tout le monde.",
        "Each person's recordings teach Skills in their own Learning space, and those Skills reach the Bots that person uses. A shared Skill puts its person's recorded and narrated text in front of everybody's Bots.",
      )}
      title={t("Partage", "Sharing")}
    >
      {({ data, setSetting, saving }) => (
        <PageRows>
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconShare />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {t("Partage des compétences", "Skill sharing")}
              </ItemTitle>
              <ItemDescription className="line-clamp-none">
                {data.settings.skillSharing
                  ? t(
                      "Chaque personne peut ouvrir ses compétences à tous les collègues IA dans Paramètres, Apprentissage.",
                      "People may open their Skills to every Bot in Settings, Learning.",
                    )
                  : t(
                      "Désactivé. Les compétences de chaque personne ne parviennent qu'aux collègues IA qu'elle utilise, même celles qu'elle avait ouvertes auparavant.",
                      "Off. Each person's Skills reach only the Bots they use, even Skills they opened before.",
                    )}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Switch
                aria-label={t("Partage des compétences", "Skill sharing")}
                checked={data.settings.skillSharing}
                disabled={saving}
                onCheckedChange={(checked) =>
                  setSetting("skillSharing", checked)
                }
              />
            </ItemActions>
          </Item>
        </PageRows>
      )}
    </ControlsSection>
  );
}
