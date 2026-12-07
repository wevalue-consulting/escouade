import { expect, test } from "bun:test";
import {
  AUDIT_EVENT_WORDS,
  auditActionWords,
  auditEventWords,
  DATA_FUNCTION_WORDS,
  dataWords,
  ROUTING_REASONS,
} from "@openbot/shared/audit-words";
import { AUDIT_EVENT_WORDS_FR } from "@openbot/shared/audit-words-fr";
import { auditEventTypes } from "../src/audit";
import { DATA_FUNCTIONS } from "../src/components/functions";
import type { RoutingUndecided } from "../src/routing/classify";

/**
 * Every event the trail records has words for Activity and Audit.
 *
 * A row's What used to be its stored name, so a person read "mcp.tools_discovered" and "write_file".
 * The words live in `shared/audit-words.ts`, and this file fails on a type registered here without
 * an entry there, so the next one added reaches the screen in words the day it lands.
 */

test("every registered audit event has words, and nothing else does", () => {
  const missing = auditEventTypes.filter(
    (type) => !Object.hasOwn(AUDIT_EVENT_WORDS, type),
  );
  expect(missing).toEqual([]);
  const stale = Object.keys(AUDIT_EVENT_WORDS).filter(
    (type) => !(auditEventTypes as readonly string[]).includes(type),
  );
  expect(stale).toEqual([]);
});

test("every data function a component can read has words, so a grant or a read names it", () => {
  const missing = DATA_FUNCTIONS.map(({ name }) => name).filter(
    (name) => !Object.hasOwn(DATA_FUNCTION_WORDS, name),
  );
  expect(missing).toEqual([]);
  expect(dataWords(["botActivity", "recentRefusals"])).toBe(
    "your Bots' activity and what was refused",
  );
});

test("no event's words are its stored name, or carry one", () => {
  for (const type of auditEventTypes) {
    const words = auditEventWords(type);
    expect(words).not.toContain(".");
    expect(words).not.toContain("_");
    expect(words.charAt(0)).toBe(words.charAt(0).toUpperCase());
    // Settings > Activity is anybody's page: no broker's name and no OAuth ("Register an OAuth client").
    expect(words).not.toMatch(/composio|arcade|oauth/i);
  }
});

test("an action reads as what was asked for, in the words a conversation uses for an app", () => {
  expect(auditActionWords("computer_write_file")).toBe("Save a file");
  expect(auditActionWords("host/read_file")).toBe("Read a file");
  // Older rows record a computer's action without its namespace.
  expect(auditActionWords("click")).toBe("Click on a page");
  expect(auditActionWords("parallel/web_search")).toBe("Search the web");
  expect(auditActionWords("composio-gmail/GMAIL_SEND_EMAIL")).toBe(
    "Send email",
  );
  expect(auditActionWords("gmail/*")).toBe("Use Gmail");
  expect(auditActionWords("bot/message_bot")).toBe("Ask another Bot");
  // A name with no words of its own is still split into words.
  expect(auditActionWords("computer_hover_element")).toBe("Hover element");
});

/**
 * Escouade (#189) : chaque événement que le serveur enregistre se lit aussi en français. Le test des
 * tables (`shared/audit-words-fr.test.ts`) compare le français à l'anglais ; celui-ci part des types
 * que le serveur enregistre, pour qu'un type nouveau ne s'affiche pas en anglais dans l'interface
 * française.
 */
test("every registered audit event has words in French too", () => {
  const missing = auditEventTypes.filter(
    (type) => !Object.hasOwn(AUDIT_EVENT_WORDS_FR, type),
  );
  expect(missing).toEqual([]);
});

/**
 * Escouade (#189) : chaque raison qu'une ligne `channel.routed` peut porter (`auditReason` et le choix
 * nommé de `server/src/routing/service.ts`) est dans `ROUTING_REASONS`, que le français traduit. Les
 * raisons écrites en toutes lettres sont cherchées dans le source du service, pour qu'une phrase
 * changée là-bas fasse échouer ce test ; celles du routeur qui n'a pas su choisir suivent le type :
 * une raison ajoutée à `RoutingUndecided` ne compile plus tant qu'elle n'est pas ci-dessous.
 */
const UNDECIDED: Record<RoutingUndecided, true> = {
  unreachable: true,
  unparsed: true,
  "off-roster": true,
  unconfident: true,
  "one-candidate": true,
};

test("every reason a routing row records has words", async () => {
  const service = await Bun.file(
    new URL("../src/routing/service.ts", import.meta.url),
  ).text();
  const written = ROUTING_REASONS.filter(
    (reason) => !reason.startsWith("fallback: "),
  );
  for (const reason of written) expect(service).toContain(`"${reason}"`);
  // The template literal itself, as the source writes it.
  expect(service).toContain(["`fallback: $", "{undecided}`"].join(""));
  expect(ROUTING_REASONS.filter((reason) => !written.includes(reason))).toEqual(
    Object.keys(UNDECIDED).map((undecided) => `fallback: ${undecided}`),
  );
});
