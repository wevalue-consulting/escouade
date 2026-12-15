// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, test } from "bun:test";
import {
  exchangeRefreshTokenOverHttp,
  TokenRefusedError,
  TokenServiceUnavailableError,
} from "../src/plugins/plugin-store/model";

/**
 * #1046 : un service de connexion qui ne répond pas n'est pas un accès refusé.
 *
 * Un 5xx, un 429, un délai dépassé ou une adresse injoignable au renouvellement disent que le
 * fournisseur d'identité est en panne ou surchargé. La phrase le dit, dit que la connexion n'a pas
 * changé et qu'il faut redemander plus tard, sans reconnexion. Un refus (`invalid_grant`,
 * `invalid_client`, une redirection) garde sa phrase et son code, que la révocation et le
 * réenregistrement lisent.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const CLIENT = { clientId: "c-1046", clientSecret: "s-1046" };
const TOKEN_URL = "https://idp.example.test/realms/agents/token";

function answering(status: number, body: string, type = "application/json") {
  globalThis.fetch = (async () =>
    new Response(body, {
      status,
      headers: { "content-type": type },
    })) as unknown as typeof fetch;
}

function throwing(error: unknown) {
  globalThis.fetch = (async () => {
    throw error;
  }) as unknown as typeof fetch;
}

async function renewal(): Promise<unknown> {
  try {
    await exchangeRefreshTokenOverHttp({
      tokenUrl: TOKEN_URL,
      client: CLIENT,
      refreshToken: "rt-1046",
    });
  } catch (error) {
    return error;
  }
  throw new Error("Le renouvellement aurait dû échouer.");
}

const UNCHANGED =
  "The connection itself is unchanged: ask again in a few minutes. Reconnecting would not help.";

describe("#1046 : un service de connexion indisponible", () => {
  test.each([
    [
      503,
      '{"error":"temporarily_unavailable"}',
      "unavailable right now (503, temporarily_unavailable)",
      "temporarily_unavailable",
    ],
    [502, "<html>Bad gateway</html>", "unavailable right now (502)", null],
    [500, "{}", "unavailable right now (500)", null],
    [504, "", "unavailable right now (504)", null],
    [
      429,
      '{"error":"slow_down"}',
      "limiting requests right now (429, slow_down)",
      "slow_down",
    ],
  ] as const)(
    "%i : indisponible, la connexion inchangée, sans reconnexion",
    async (status, body, said, code) => {
      answering(status, body);
      const error = await renewal();
      expect(error).toBeInstanceOf(TokenServiceUnavailableError);
      // Toujours lu comme un refus de renouvellement par ce qui lit `code`.
      expect(error).toBeInstanceOf(TokenRefusedError);
      const unavailable = error as TokenServiceUnavailableError;
      expect(unavailable.status).toBe(status);
      expect(unavailable.code).toBe(code);
      expect(unavailable.message).toBe(
        `The vendor's sign-in service is ${said}, so this access was not renewed. ${UNCHANGED}`,
      );
      expect(unavailable.message).not.toContain("would not renew");
    },
  );

  test("un délai dépassé : le service n'a pas répondu à temps", async () => {
    throwing(new DOMException("The operation timed out.", "TimeoutError"));
    const error = await renewal();
    expect(error).toBeInstanceOf(TokenServiceUnavailableError);
    expect(error).toMatchObject({ status: null, code: null });
    expect((error as Error).message).toBe(
      `The vendor's sign-in service did not answer in time, so this access was not renewed. ${UNCHANGED}`,
    );
  });

  test("une adresse injoignable : le service n'a pas pu être joint, sans recopier le message du réseau", async () => {
    throwing(
      new TypeError(
        `fetch failed: connect ECONNREFUSED ${TOKEN_URL} (secret-de-reseau)`,
      ),
    );
    const error = await renewal();
    expect(error).toBeInstanceOf(TokenServiceUnavailableError);
    expect(error).toMatchObject({ status: null, code: null });
    const message = (error as Error).message;
    expect(message).toBe(
      `The vendor's sign-in service could not be reached, so this access was not renewed. ${UNCHANGED}`,
    );
    expect(message).not.toContain("idp.example.test");
    expect(message).not.toContain("secret-de-reseau");
  });
});

describe("#1046 : un refus reste un refus", () => {
  test.each([
    [
      400,
      '{"error":"invalid_grant"}',
      "The vendor would not renew this access (400). (invalid_grant)",
      "invalid_grant",
    ],
    [
      401,
      '{"error":"invalid_client"}',
      "The vendor would not renew this access (401). (invalid_client)",
      "invalid_client",
    ],
    [403, "{}", "The vendor would not renew this access (403).", null],
  ] as const)(
    "%i garde la phrase du refus et son code",
    async (status, body, message, code) => {
      answering(status, body);
      const error = await renewal();
      expect(error).toBeInstanceOf(TokenRefusedError);
      expect(error).not.toBeInstanceOf(TokenServiceUnavailableError);
      expect(error).toMatchObject({ message, code });
    },
  );

  test("une redirection reste un refus, jamais suivie", async () => {
    globalThis.fetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://ailleurs.example.test/token" },
      })) as unknown as typeof fetch;
    const error = await renewal();
    expect(error).toBeInstanceOf(TokenRefusedError);
    expect(error).not.toBeInstanceOf(TokenServiceUnavailableError);
    expect((error as Error).message).toBe(
      "The vendor would not renew this access (302).",
    );
  });
});
