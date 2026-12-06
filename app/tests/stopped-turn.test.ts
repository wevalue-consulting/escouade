import { describe, expect, test } from "bun:test";
import { PRODUCT } from "@/lib/product-name";
import { stoppedReason } from "../src/lib/copilot/stopped-turn";

/**
 * What a person is told when a turn ends and no answer came.
 *
 * The cases are the three things that actually arrive: the sentence the deployment's stall watchdog
 * wrote into the run, an error thrown in the browser, and nothing at all.
 */

describe("the reason a turn ended", () => {
  test("passes on what ended the turn, in its own words", () => {
    expect(
      stoppedReason(
        "Risk Analyst stopped responding. Nothing arrived from it for 2 minutes, so this turn was ended. Ask again, or check that the Bot is running.",
      ),
    ).toContain("Risk Analyst stopped responding");
  });

  test("reads an Error the same way, because a failed run carries one", () => {
    expect(
      stoppedReason(new Error("The endpoint refused the connection")),
    ).toBe("The endpoint refused the connection");
  });

  test("says OpenBot couldn't reach its backend, not the raw request failure", () => {
    // The exact text a teammate saw on OpenBot 1.0.0, built by CopilotKit's Intelligence agent when
    // the run request to the runtime fails.
    const run = stoppedReason(
      new Error(
        'REST run request failed: {"error":"Failed to resolve Learning Container"}',
      ),
    );
    expect(run).toBe(
      `${PRODUCT} couldn't reach its backend, so your message wasn't sent. Try again, or quit and reopen ${PRODUCT}.`,
    );

    // The same failure on joining a thread, which sends nothing.
    const connect = stoppedReason(
      "REST connect request failed: Failed to fetch",
    );
    expect(connect).toBe(
      `${PRODUCT} couldn't reach its backend. Try again, or quit and reopen ${PRODUCT}.`,
    );

    for (const shown of [run, connect]) {
      expect(shown).not.toContain("REST");
      expect(shown).not.toContain("{");
      expect(shown).not.toContain("Learning Container");
    }
  });

  test("says so plainly when nothing was reported, rather than inventing a cause", () => {
    // This is the one moment a person has no other way to find out what went wrong, so a guess here
    // would be worse than an admission.
    expect(stoppedReason(undefined)).toBe(
      "The Bot stopped without saying why.",
    );
    expect(stoppedReason("")).toBe("The Bot stopped without saying why.");
    expect(stoppedReason("   ")).toBe("The Bot stopped without saying why.");
    expect(stoppedReason(new Error(""))).toBe(
      "The Bot stopped without saying why.",
    );
    expect(stoppedReason({ message: "not a string or an Error" })).toBe(
      "The Bot stopped without saying why.",
    );
  });

  /*
   * Un tour que le serveur refuse avant de le lancer (plafond de jetons, #69 ; capacité ; modèle hors
   * liste) arrive comme le client AG-UI rapporte une réponse HTTP en erreur : `HTTP 403: <corps>`,
   * le corps lu sur l'erreur (`payload`). La personne lit la phrase du serveur, pas le JSON.
   */
  test("passes on the sentence a refused run came back with, not the raw HTTP failure", () => {
    const sentence =
      "Vous avez atteint votre plafond de 200 000 jetons sur 24 heures glissantes (200 004 consommés) : ce tour n'a pas été lancé.";
    const body = { error: sentence };
    const fromClient = Object.assign(
      new Error(`HTTP 403: ${JSON.stringify(body)}`),
      { status: 403, payload: body },
    );
    expect(stoppedReason(fromClient)).toBe(sentence);
    // The same failure with only its message, as a wrapper that drops the payload would pass it on.
    expect(stoppedReason(new Error(`HTTP 403: ${JSON.stringify(body)}`))).toBe(
      sentence,
    );
  });

  // #242 : un run refusé parce que la base n'a pas pu relire la conversation (`UNREAD_THREAD` de
  // `server/src/runtime/postgres-agent-runner.ts`) se lit dans la phrase du serveur.
  test("passes on the sentence of a run refused because the conversation could not be read back", () => {
    const sentence =
      "La conversation n'a pas pu être relue en base : votre message n'a pas été envoyé. Réessayez dans un instant.";
    const body = { error: sentence, code: "thread_unavailable" };
    expect(
      stoppedReason(
        Object.assign(new Error(`HTTP 503: ${JSON.stringify(body)}`), {
          status: 503,
          payload: body,
        }),
      ),
    ).toBe(sentence);
  });

  test("keeps an HTTP failure that carries no sentence in its own words", () => {
    expect(stoppedReason(new Error("HTTP 502: Bad Gateway"))).toBe(
      "HTTP 502: Bad Gateway",
    );
  });
});
