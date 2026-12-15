import type { CapabilityKey } from "@/lib/enterprise/queries";
import type { BotFacts, OfferRule } from "./bot-offer";

/** Which computer tools this conversation offers the Bot. */
export type ComputerToolsOffered = {
  /** Acting on the page that is open: reading it, clicking, typing, scrolling. */
  browser: boolean;
  /** Opening a page, which is the browser plus the network. */
  navigate: boolean;
  /** The computer behind the screen: its files and its shell. */
  computer: boolean;
};

/**
 * Whether this chat may use the Bot's computer, and which parts of it.
 *
 * TWO QUESTIONS, NOT ONE. The first is whose computer it is: the computer carries its owner's
 * signed-in browser, so the server decides whether this person can use the computer for this Bot.
 * A published Bot can use its guest's own computer on a deployment with services. The
 * second is what the deployment allows anybody at all — the capability switches an administrator
 * set, which the computer boundary enforces on every `computer_*` call in `decideFromSnapshot`.
 *
 * MIRRORING THAT SERVER-SIDE SPLIT IS THE POINT, and it is a split by intent rather than by tool:
 * files and commands need `cloudComputer`, everything else on the computer needs `cloudBrowser`,
 * and opening a page needs `cloudNetwork` on top. A Bot offered a tool whose capability is off does
 * not fail safe into silence — it reaches for the tool, gets a refusal, and spends the turn saying
 * so, which is how asking a Bot a question about an app it holds no tools for ended with its screen
 * opening on nothing.
 *
 * Pure, and separate from the offers below, because every one of those rules is worth stating in a
 * test without a router, a query client and a profile fetch around it.
 */
export function computerToolsOffered({
  profile,
  capabilities,
}: {
  /** Undefined when it could not be read, or the run names no Bot: then nothing is offered. */
  profile: BotFacts["profile"];
  capabilities: Partial<Record<CapabilityKey, boolean>> | undefined;
}): ComputerToolsOffered {
  // Escouade (#1469) : sur un déploiement sans ordinateur, rien (`ordinateurVisible`).
  const mine = ordinateurVisible(profile);
  // An unresolved switch reads as allowed: the switches are the deployment's, and the computer
  // boundary refuses on every call anyway.
  const allows = (capability: CapabilityKey) =>
    capabilities?.[capability] !== false;
  const browser = mine && allows("cloudBrowser");
  return {
    browser,
    navigate: browser && allows("cloudNetwork"),
    computer: mine && allows("cloudComputer"),
  };
}

/**
 * Whether this browser may drive the Bot's computer at all, capabilities aside.
 *
 * The first of the two questions above, on its own. `report_refusal` rides on it: recording that a
 * Bot declined something is audit bookkeeping rather than a computer action, so it stays offered
 * wherever the Bot is this person's to drive, whatever the computer switches say.
 */
export function computerDrivable(profile: BotFacts["profile"]): boolean {
  /*
   * UNKNOWN IS NO. A computer belongs to a Bot, and a Bot nobody could read may be a Team Bot whose
   * computer this person may not drive; a run that names no Bot at all has no computer, and its call
   * would fall back to whichever Bot is on screen. Both used to be offered every computer tool.
   */
  if (!profile) return false;
  // Les anciennes réponses précèdent le droit explicite calculé pour la personne.
  return (
    profile.canUseComputer ??
    (profile.visibility === "public" || profile.canManage)
  );
}

/**
 * Escouade (#1469, #1481) : si ce déploiement a un ordinateur, d'après le profil d'un de ses collègues
 * IA. Le serveur pose `sansOrdinateur` sur chacun quand il n'en a pas (`agents/routes.ts`). Un profil
 * absent ou illisible ne dit rien : l'écran fait comme avant.
 */
export function ordinateurIci(
  profile: { sansOrdinateur?: boolean } | undefined,
): boolean {
  return profile?.sansOrdinateur !== true;
}

/**
 * Escouade (#1469, #1481) : si l'ordinateur de ce collègue IA est proposé et montré : la personne
 * peut s'en servir (`computerDrivable`), et le déploiement en a un (`ordinateurIci`). Sans
 * ordinateur, chaque appel était refusé, et le collègue IA rappelait l'outil en boucle ; l'écran
 * invitait encore à lui faire ouvrir une page.
 *
 * `computerDrivable` reste seul pour `report_refusal`, qui ne passe pas par l'ordinateur.
 */
export function ordinateurVisible(profile: BotFacts["profile"]): boolean {
  return computerDrivable(profile) && ordinateurIci(profile);
}

/**
 * The rules above as offers, asked of the Bot whose run it is rather than the one on screen. See
 * `bot-offer.ts`.
 */
/**
 * Escouade (#23) : un outil que la politique d'action refuse sans condition n'est pas proposé, même
 * à un collègue IA qui peut se servir de l'ordinateur. Le serveur le refuserait de toute façon.
 */
const notRefused = (bot: BotFacts, name: string) =>
  !bot.refusedTools?.has(name);

export const offeredBrowser: OfferRule = (bot, name) =>
  computerToolsOffered(bot).browser && notRefused(bot, name);
export const offeredNavigate: OfferRule = (bot, name) =>
  computerToolsOffered(bot).navigate && notRefused(bot, name);
export const offeredComputer: OfferRule = (bot, name) =>
  computerToolsOffered(bot).computer && notRefused(bot, name);
export const offeredDrivable: OfferRule = (bot) =>
  computerDrivable(bot.profile);
