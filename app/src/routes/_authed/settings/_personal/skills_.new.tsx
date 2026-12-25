import { createFileRoute } from "@tanstack/react-router";
import { NewSkillPage } from "@/components/manage/new-skill-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute("/_authed/settings/_personal/skills_/new")(
  {
    staticData: {
      titre: { ecran: () => t("Nouvelle compétence", "New skill") },
    },
    component: NewSkillPage,
  },
);
