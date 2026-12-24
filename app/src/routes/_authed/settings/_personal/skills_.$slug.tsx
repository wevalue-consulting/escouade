import { createFileRoute } from "@tanstack/react-router";
import { SkillPage } from "@/components/manage/skill-page";
import { t } from "@/lib/i18n";

export const Route = createFileRoute(
  "/_authed/settings/_personal/skills_/$slug",
)({
  staticData: { titre: { ecran: () => t("Compétence", "Skill") } },
  component: function SkillRoute() {
    const { slug } = Route.useParams();
    return <SkillPage slug={slug} />;
  },
});
