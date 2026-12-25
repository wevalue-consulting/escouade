import { createFileRoute, redirect } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { BrowserSections } from "@/components/settings/browsers/browser-sections";
import { editionOf } from "@/lib/edition-guard";
import { t } from "@/lib/i18n";
import { recordingHasDestination } from "@/lib/recorder/destination";

export const Route = createFileRoute("/_authed/settings/browsers")({
  staticData: { titre: { ecran: () => t("Navigateurs", "Browsers") } },
  // The edition decides where the disclosure says a recording goes, so it is read before the page draws.
  beforeLoad: async ({ context }) => {
    // Escouade : connecter le Recorder sert à enregistrer, et un enregistrement n'a plus de destination.
    if (!recordingHasDestination()) throw redirect({ to: "/settings" });
    await editionOf(context.queryClient);
  },
  component: BrowsersPage,
});

/** Connect the OpenBot Recorder in this browser, and see or disconnect every browser connected as you. */
function BrowsersPage() {
  return (
    <PageShell
      title={t("Navigateurs", "Browsers")}
      description={t(
        "Connectez l'Enregistreur d'Escouade dans ce navigateur pour apprendre une tâche à vos collègues IA en la faisant vous-même. Ce que vous enregistrez va dans votre propre espace d'apprentissage.",
        "Connect the OpenBot Recorder in this browser to teach your Bots by doing a task yourself. What you record goes into your own Learning space.",
      )}
    >
      <BrowserSections />
    </PageShell>
  );
}
