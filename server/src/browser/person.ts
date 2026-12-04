import { createHash } from "node:crypto";
import {
  isPersonBrowserId,
  PERSON_BROWSER_PREFIX,
} from "@openbot/shared/openbot-browser";
import { productName } from "@openbot/shared/product-name";

/** The first 32 hex digits of the SHA-256 of an OpenBot user id: what a person's OpenBot browser id is built on. */
export function personDigest(userId: string): string {
  return createHash("sha256").update(userId).digest("hex").slice(0, 32);
}

/**
 * A person's own OpenBot browser, as a computer: `person-` and 32 hex digits of their user id (`personDigest`). Hashed
 * rather than copied: a user id is any text, the same person always gets the same browser on every replica with
 * nothing to look up, and two people never share one. Every way of reaching a computer then carries it unchanged, with
 * the id in `x-openbot-bot-id` as a Bot's is.
 */
export function personBrowserId(userId: string): string {
  return `${PERSON_BROWSER_PREFIX}${personDigest(userId)}`;
}

/**
 * The install id the OpenBot browser's Recorder connection is stored under: the browser id's own 32 hex digits, the
 * shape every install id has. The same every time, so each open replaces the browser's previous connection (the same
 * copy connecting again, Decision 18) instead of adding another.
 */
export function personBrowserInstallId(computerId: string): string {
  return computerId.slice(PERSON_BROWSER_PREFIX.length);
}

/**
 * What the person sees their own browser called in Settings, Browsers, and what its connection's trail names.
 * Escouade (#118) : nommé d'après le produit du paquet, lu à l'appel (`shared/product-name.ts`).
 */
export function personBrowserLabel(): string {
  return `${productName()} browser`;
}

/**
 * Whether this person may reach this browser: only when it is their own. Not an admin, not anybody else: a person's
 * browser holds what they signed into by hand, so its screen and what it records are theirs alone, which no Bot's
 * computer access rule (agents/computer-access.ts) says for a Bot.
 */
export function ownsPersonBrowser(
  actor: { id: string },
  computerId: string,
): boolean {
  return (
    isPersonBrowserId(computerId) && computerId === personBrowserId(actor.id)
  );
}
