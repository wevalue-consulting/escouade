import { createFileRoute, redirect } from "@tanstack/react-router";
import { BrowserPage } from "@/components/browser/browser-page";
import { t } from "@/lib/i18n";
import { recordingHasDestination } from "@/lib/recorder/destination";

/**
 * The person's own browser, with the OpenBot Recorder in it.
 *
 * `_authed/_app`, beside Bots, Capabilities and Connections: it is somebody's own, like those, and a browser shown in
 * the page needs the app's full-height pane. Reached from the sidebar's Teach a Bot link, which shows only where OpenBot
 * can run a browser for the person.
 */
export const Route = createFileRoute("/_authed/_app/browser")({
  staticData: {
    titre: { ecran: () => t("Former un collègue IA", "Teach a Bot") },
  },
  // Escouade : la page sert à enregistrer, et un enregistrement n'a plus de destination.
  beforeLoad: () => {
    if (!recordingHasDestination()) throw redirect({ to: "/" });
  },
  component: BrowserPage,
});
