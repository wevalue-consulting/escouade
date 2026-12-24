// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createApp } from "../src/app";
import { surveillerAdressePublique } from "../src/auth/adresse-publique";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

/**
 * #2061 : une adresse publique mal écrite se lit dans le journal à la première connexion demandée, et
 * une adresse juste n'y laisse rien.
 */
const JUSTE = "https://escouade.ministere.test";

function essai(configuree: string | undefined) {
  const phrases: string[] = [];
  const voir = surveillerAdressePublique(configuree, (p) => phrases.push(p));
  return {
    phrases,
    demande: (
      entetes: Record<string, string>,
      chemin = "/api/auth/sign-in/social",
    ) =>
      voir(
        new Request(`http://interne:3001${chemin}`, {
          method: "POST",
          headers: entetes,
        }),
      ),
  };
}

describe("une adresse publique mal écrite", () => {
  test("est dite une fois, avec le réglage et les deux adresses", () => {
    const { phrases, demande } = essai("https://escouade.ministre.test");
    demande({ origin: JUSTE, host: "escouade.ministere.test" });
    demande({ origin: JUSTE, host: "escouade.ministere.test" });
    expect(phrases).toHaveLength(1);
    expect(phrases[0]).toStartWith(
      "BETTER_AUTH_URL nomme « escouade.ministre.test », mais une connexion vient d'être demandée depuis « escouade.ministere.test ».",
    );
    expect(phrases[0]).toContain("puis redémarrez Escouade");
  });

  test("se voit aussi sans Origin, par l'adresse demandée", () => {
    const { phrases, demande } = essai("https://escouade.ministre.test");
    demande({ host: "escouade.ministere.test:8443" });
    expect(phrases).toHaveLength(1);
  });
});

describe("rien n'est dit", () => {
  test.each([
    ["la même adresse", JUSTE, { origin: JUSTE, host: "interne:3001" }],
    [
      "l'application et le serveur sur deux ports",
      "http://localhost:3001",
      { origin: "http://localhost:3010", host: "localhost:3010" },
    ],
    [
      "l'application et le serveur à deux adresses",
      "https://api.ministere.test",
      { origin: JUSTE, host: "api.ministere.test" },
    ],
    [
      "un mandataire qui dit l'adresse d'origine",
      "https://api.ministere.test",
      {
        origin: JUSTE,
        host: "server:3001",
        "x-forwarded-host": "api.ministere.test, relais.interne",
      },
    ],
    ["aucun réglage", undefined, { origin: JUSTE, host: "x.test" }],
  ])("%s", (_cas, configuree, entetes) => {
    const { phrases, demande } = essai(configuree);
    demande(entetes);
    expect(phrases).toEqual([]);
  });

  test("pour une demande qui n'est pas une connexion", () => {
    const { phrases, demande } = essai("https://escouade.ministre.test");
    demande({ origin: JUSTE }, "/api/auth/get-session");
    expect(phrases).toEqual([]);
  });
});

test("des demandes forgées n'injectent rien et ne remplissent pas le journal", () => {
  const { phrases, demande } = essai(JUSTE);
  demande({ origin: "null", host: "" });
  demande({ origin: 'https://a.test"} {"type":"faux' });
  expect(phrases).toEqual([]);
  demande({ origin: "https://agent@a.test/chemin?jeton=secret" });
  expect(phrases).toHaveLength(1);
  expect(phrases[0]).toContain("« a.test »");
  expect(phrases[0]).not.toContain("agent");
  expect(phrases[0]).not.toContain("secret");
  for (let n = 0; n < 50; n++) demande({ origin: `https://faux-${n}.test` });
  expect(phrases).toHaveLength(5);
});

describe("le serveur", () => {
  const avis = spyOn(console, "warn").mockImplementation(() => {});
  afterEach(() => avis.mockClear());

  test("le dit au journal, et laisse la connexion suivre son cours", async () => {
    const recues: string[] = [];
    const app = createApp(
      loadConfig(
        testEnvironment({
          BETTER_AUTH_URL: "https://escouade.ministre.test",
        }),
      ),
      {
        handler: async (request: Request) => {
          recues.push(new URL(request.url).pathname);
          return Response.json({ url: "https://fournisseur.test" });
        },
        api: { getSession: async () => null },
      } as never,
    );
    avis.mockClear();
    const reponse = await app.request(
      "http://interne:3001/api/auth/sign-in/social",
      { method: "POST", headers: { origin: JUSTE } },
    );
    expect(reponse.status).toBe(200);
    expect(recues).toEqual(["/api/auth/sign-in/social"]);
    const lignes = avis.mock.calls.map(([ligne]) => String(ligne));
    expect(lignes).toHaveLength(1);
    expect(JSON.parse(lignes[0] ?? "").type).toBe("public-address-mismatch");
  });
});
