import { withCurrentFrameworkNames } from "@openbot/shared/harnesses";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";

/**
 * Escouade (#24, #121) : le sous-titre d'un collègue IA qui tourne ici, ce qui le fait tourner, dans
 * la langue de l'interface. La fiche « Nouveau collègue IA » l'écrit quand la personne n'en donne
 * aucun.
 */
export function productSubtitle(): string {
  return t(`Fonctionne avec ${PRODUCT}`, `Powered by ${PRODUCT}`);
}

/**
 * A Bot's subtitle as a person reads it: the Personal Assistant's seed shows Atai's wording, and a
 * "Powered by" OpenBot wrote under a framework's earlier name shows its current one.
 *
 * Escouade (#121) : le sous-titre que la fiche écrit pour un collègue IA qui tourne ici
 * (`productSubtitle`) se lit dans la langue de qui le lit, pas dans celle de qui a créé le collègue
 * IA. Le serveur ne connaît pas cette langue, et garde chaque forme dans la sienne quand il la
 * renomme au démarrage (`subtitlesNamingFormerProduct`, `server/src/tenant-package.ts`).
 *
 * Display only, and so applied where a subtitle is drawn, never where the profile is read. What the
 * server returns is the stored subtitle, which is what the Bot is told (its standing role, a voice
 * call), what a New Bot interview reads, and what an edit sends back. Mapping it on the server would
 * change all of those, and an edit to any other field would store the new wording.
 */
export function shownSubtitle(title: string): string;
export function shownSubtitle(title: string | undefined): string | undefined;
export function shownSubtitle(title: string | undefined): string | undefined {
  // A roster entry can arrive without one (an older server, a group's roster): drawn as before.
  if (!title) return title;
  if (
    title === `Powered by ${PRODUCT}` ||
    title === `Fonctionne avec ${PRODUCT}`
  )
    return productSubtitle();
  return withCurrentFrameworkNames(title);
}
