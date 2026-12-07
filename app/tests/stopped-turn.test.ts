import { afterEach, describe, expect, test } from "bun:test";
import { setLocale } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { runErrorReason, stoppedReason } from "../src/lib/copilot/stopped-turn";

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

/*
 * Escouade (#322) : le refus du fournisseur du modèle qui termine un tour. Le serveur l'écrit en
 * anglais dans le RUN_ERROR (`server/src/agents/provider-refusal.ts`) ; l'interface en français le
 * dit en français, l'interface en anglais tel quel. Une phrase inconnue passe toujours telle quelle.
 */
describe("le refus du fournisseur, dans la langue de l'interface (#322)", () => {
  const DOWN =
    "Your model provider is having problems right now. Wait a few minutes, then try again.";
  const BILLING =
    'OpenAI didn\'t answer: the account is out of credit or has reached its spending limit. Add credit or raise the limit with OpenAI, then try again. OpenAI said: "You have no credits remaining."';

  afterEach(() => setLocale("en"));

  test("en français, le RUN_ERROR du serveur se lit en français, qu'il arrive en texte ou en erreur", () => {
    setLocale("fr");
    const down =
      "Le fournisseur du modèle rencontre des difficultés en ce moment. Attendez quelques minutes, puis réessayez.";
    expect(stoppedReason(DOWN)).toBe(down);
    expect(stoppedReason(new Error(DOWN))).toBe(down);
    expect(stoppedReason(BILLING)).toBe(
      "OpenAI n'a pas répondu : le compte n'a plus de crédit ou a atteint sa limite de dépenses. Ajoutez du crédit ou relevez la limite chez OpenAI, puis réessayez. OpenAI a répondu : « You have no credits remaining. »",
    );
    // Le texte d'un collègue IA qui échoue dans ses propres mots n'est pas traduit.
    expect(stoppedReason("The endpoint refused the connection")).toBe(
      "The endpoint refused the connection",
    );
  });

  test("en anglais, la phrase du serveur reste mot pour mot", () => {
    setLocale("en");
    expect(stoppedReason(DOWN)).toBe(DOWN);
    expect(stoppedReason(BILLING)).toBe(BILLING);
  });
});

describe("la raison d'un RUN_ERROR qui porte un code du catalogue (#599)", () => {
  afterEach(() => setLocale("en"));
  const REFUSED = {
    type: "RUN_ERROR",
    message:
      "The Bot already acted during this turn, and running it again would repeat what it did. Write to it to carry on.",
    code: "conversation.retry_would_redo",
  };

  test("se dit dans la langue de l'interface, au catalogue", () => {
    setLocale("fr");
    expect(runErrorReason(REFUSED)).toBe(
      "Le collègue IA a déjà agi pendant ce tour, et le relancer referait ce qu'il a fait. Écrivez-lui pour continuer.",
    );
    setLocale("en");
    expect(runErrorReason(REFUSED)).toBe(REFUSED.message);
  });

  test("un code hors du catalogue garde la phrase de l'évènement, comme avant", () => {
    setLocale("fr");
    const stalled = {
      type: "RUN_ERROR",
      message: "Risk Analyst stopped responding.",
      code: "AGENT_STREAM_STALLED",
    };
    expect(runErrorReason(stalled)).toBe(stoppedReason(stalled.message));
    expect(runErrorReason(undefined)).toBe(stoppedReason(undefined));
  });
});
