import { createFileRoute } from "@tanstack/react-router";
import { SkillsPage } from "@/components/manage/skills-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/_personal/skills")({
  staticData: { titre: { ecran: () => t("Compétences", "Skills") } },
  component: SkillsPage,
});
