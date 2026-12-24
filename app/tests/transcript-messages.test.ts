import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  amorceVisible,
  seedMessage,
  stashFirstMessage,
  stashSentFirstMessage,
  suivreAmorce,
  takeFirstMessage,
  transcriptMessages,
} from "../src/components/channels/transcript-messages";

/**
 * Brand-new channel transcript seeding: show the optimistic message until stored messages arrive.
 */

const SEED = seedMessage("what is our refund policy?", "seed-1");
const STORED = seedMessage("what is our refund policy?", "stored-1");
const REPLY: Message = {
  id: "reply-1",
  role: "assistant",
  content: "Thirty days, and we pay return shipping.",
};

describe("transcriptMessages", () => {
  test("shows the seed while the agent has nothing", () => {
    expect(transcriptMessages([], SEED)).toEqual([SEED]);
  });

  test("shows the agent's messages once it has any, and drops the seed", () => {
    expect(transcriptMessages([STORED], SEED)).toEqual([STORED]);
  });

  // A reply with no user turn in front of it means the seed is the only copy left, not that it
  // has been superseded.
  test("keeps the seed when the agent holds only a reply", () => {
    expect(transcriptMessages([REPLY], SEED)).toEqual([SEED, REPLY]);
  });

  test("drops the seed once a user turn stands alongside the reply", () => {
    expect(transcriptMessages([STORED, REPLY], SEED)).toEqual([STORED, REPLY]);
  });

  test("shows nothing for an empty channel with no seed", () => {
    expect(transcriptMessages([], null)).toEqual([]);
  });

  test("is unaffected by a seed on an established channel", () => {
    expect(transcriptMessages([STORED], null)).toEqual([STORED]);
  });
});

describe("seedMessage", () => {
  test("is a user message carrying the text", () => {
    const message = seedMessage("hello", "id-1");
    expect(message).toEqual({ id: "id-1", role: "user", content: "hello" });
  });
});

describe("the first-message stash", () => {
  test("hands the message to the channel that was just created, a `/` skill still at its start", () => {
    stashFirstMessage("channel_a", "/tally-card hello");
    expect(takeFirstMessage("channel_a")).toEqual({
      text: "/tally-card hello",
    });
  });

  test("gives it up only once", () => {
    // Take-once prevents remounts from resending the first message.
    stashFirstMessage("channel_b", "hello");
    takeFirstMessage("channel_b");
    expect(takeFirstMessage("channel_b")).toBeNull();
  });

  test("has nothing for a channel that was opened normally", () => {
    expect(takeFirstMessage("channel_never_stashed")).toBeNull();
  });

  test("#2130 : dit qu'un message est déjà parti, et n'a rien à montrer pour une pièce sans un mot", () => {
    stashSentFirstMessage("channel_e", "hello");
    expect(takeFirstMessage("channel_e")).toEqual({
      text: "hello",
      alreadySent: true,
    });
    stashSentFirstMessage("channel_f", " ");
    expect(takeFirstMessage("channel_f")).toBeNull();
  });

  test("keeps two channels' messages apart", () => {
    stashFirstMessage("channel_c", "for c");
    stashFirstMessage("channel_d", "for d");
    expect(takeFirstMessage("channel_d")?.text).toBe("for d");
    expect(takeFirstMessage("channel_c")?.text).toBe("for c");
  });
});

describe("#2130 : l'amorce d'un message déjà en file", () => {
  const ligne = { messages: [{ text: "hello" }] };
  const vide = { messages: [] };
  const prise = { messages: [], reconciling: true };
  const suivre = (...files: Parameters<typeof suivreAmorce>[1][]) =>
    files.reduce<ReturnType<typeof suivreAmorce>>(
      (etat, file) => suivreAmorce(etat, file, "hello"),
      "inconnu",
    );

  test("cède la place à sa ligne, et revient une fois prise", () => {
    expect(suivre(undefined)).toBe("inconnu");
    expect(suivre(ligne)).toBe("en-file");
    expect(suivre(ligne, prise)).toBe("pris");
    // La file relue pendant le tour ne porte plus les lignes prises.
    expect(suivre(ligne, prise, vide)).toBe("pris");
    // Prise rendue à la file.
    expect(suivre(ligne, prise, ligne)).toBe("en-file");
  });

  test("ne revient pas après Retirer, même si un autre message est pris ensuite", () => {
    expect(suivre(ligne, vide)).toBe("parti");
    expect(suivre(ligne, vide, prise)).toBe("parti");
  });

  test("ne se montre sans sa ligne que pendant une lecture, ou prise", () => {
    expect(amorceVisible("inconnu", true)).toBe(true);
    expect(amorceVisible("inconnu", false)).toBe(false);
    expect(amorceVisible("en-file", true)).toBe(false);
    expect(amorceVisible("pris", false)).toBe(true);
    expect(amorceVisible("parti", true)).toBe(false);
  });
});
