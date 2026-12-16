// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { callTool } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1713 : la date d'un courriel, telle que `read_mail` et `summarize_mail` la donnent au modèle.
 *
 * mailparser remplace un en-tête `Date` qu'il ne sait pas lire par l'heure de l'analyse : un
 * courriel daté `14/12/2026 10h00` se lisait daté de l'instant de la lecture, et le
 * modèle le disait reçu aujourd'hui. Il se lit maintenant « (no date) », comme dans `search_mail`.
 *
 * Ce qui est réel : le serveur IMAP (hoodiecrow, sur le bouclage) et l'analyse des messages. Ce qui
 * est simulé : le coffre qui donne l'accès de la personne.
 */

const DOSSIER = "Dates";

function courriel(sujet: string, date: string | null): string {
  return [
    `From: Bob Martin <bob@${DOMAINE}>`,
    `To: ${IDENTIFIANT}`,
    `Subject: ${sujet}`,
    ...(date === null ? [] : [`Date: ${date}`]),
    "Content-Type: text/plain; charset=utf-8",
    "",
    `Corps de « ${sujet} ».`,
  ].join("\r\n");
}

/** Le message tel qu'il passe sur IMAP : ses octets UTF-8, un caractère par octet (hoodiecrow). */
const enUtf8 = (message: string) =>
  Buffer.from(message, "utf8").toString("binary");

/** Dans l'ordre des uid : 1 à 7. */
const ILLISIBLE = "Date ecrite en toutes lettres";
const ABSENTE = "Sans en-tete Date";
const LISIBLE = "Date avec fuseau";
const PLIEE = "Date sur deux lignes";
const DOUBLEE = "Deux en-tetes Date";
const INSECABLE = "Espace insecable";
const FINE = "Espace fine insecable";

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});

const boite = await demarrerMessagerieDeTest({
  dossiers: {
    [DOSSIER]: {
      messages: [
        courriel(ILLISIBLE, "14/12/2026 10h00"),
        courriel(ABSENTE, null),
        // Une demi-heure après minuit à Paris : la veille en UTC.
        courriel(LISIBLE, "Tue, 15 Dec 2026 00:30:00 +0100"),
        courriel(PLIEE, "Wed, 9 Dec 2026\r\n 14:05:00 +0100"),
        // Le premier est illisible : mailparser ne garde que lui, et le second ne le remplace pas.
        courriel(
          DOUBLEE,
          "n'importe quoi\r\nDate: Thu, 10 Dec 2026 08:00:00 +0100",
        ),
        // Des espaces Unicode écrites en UTF-8, que mailparser lit (revue de la PR 1716).
        enUtf8(courriel(INSECABLE, "Wed, 9 Dec 2026 14:05:00 +0100")),
        enUtf8(courriel(FINE, "Fri, 11 Dec 2026 16:20:00 +0100")),
      ],
    },
  },
});

afterAll(async () => {
  acces.mockRestore();
  await boite.arreter();
});

const appeler = (outil: string, args: Record<string, unknown>) =>
  callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    outil,
    { folder: DOSSIER, ...args },
    boite.environnement(),
  );

/** La ligne `Date:` d'une lecture. */
async function dateLue(uid: number): Promise<string | undefined> {
  const resultat = await appeler("read_mail", { uid });
  expect(resultat.isError).toBeFalsy();
  return resultat.text.split("\n").find((ligne) => ligne.startsWith("Date: "));
}

describe("read_mail : la date du courriel (#1713)", () => {
  test("une date illisible se lit « (no date) », jamais l'heure de la lecture", async () => {
    expect(await dateLue(1)).toBe("Date: (no date)");
  });

  test("sans en-tête Date : « (no date) »", async () => {
    expect(await dateLue(2)).toBe("Date: (no date)");
  });

  test("une date avec fuseau se lit en UTC, à la minute près", async () => {
    expect(await dateLue(3)).toBe("Date: 2026-12-14T23:30:00.000Z");
  });

  test("une date pliée sur deux lignes reste lisible", async () => {
    expect(await dateLue(4)).toBe("Date: 2026-12-09T13:05:00.000Z");
  });

  test("une espace insécable (U+00A0) en UTF-8 garde la date", async () => {
    expect(await dateLue(6)).toBe("Date: 2026-12-09T13:05:00.000Z");
  });

  test("une espace fine insécable (U+202F) en UTF-8 garde la date", async () => {
    expect(await dateLue(7)).toBe("Date: 2026-12-11T15:20:00.000Z");
  });

  test("deux en-têtes Date : le premier compte, illisible, et le second ne le remplace pas", async () => {
    expect(await dateLue(5)).toBe("Date: (no date)");
  });
});

describe("summarize_mail : la date de chaque courriel (#1713)", () => {
  test("le bloc d'un courriel à la date illisible dit « (no date) »", async () => {
    const resultat = await appeler("summarize_mail", { limit: 10 });
    expect(resultat.isError).toBeFalsy();
    const blocs = Object.fromEntries(
      resultat.text
        .split("### uid ")
        .slice(1)
        .map((bloc) => [
          Number.parseInt(bloc, 10),
          bloc.split("\n").find((ligne) => ligne.startsWith("Date: ")),
        ]),
    );
    expect(blocs).toEqual({
      1: "Date: (no date)",
      2: "Date: (no date)",
      3: "Date: 2026-12-14T23:30:00.000Z",
      4: "Date: 2026-12-09T13:05:00.000Z",
      5: "Date: (no date)",
      6: "Date: 2026-12-09T13:05:00.000Z",
      7: "Date: 2026-12-11T15:20:00.000Z",
    });
  });
});

describe("search_mail : la même date que read_mail (#1713)", () => {
  test("le courriel à la date illisible se lit « (no date) » dans les deux", async () => {
    const resultat = await appeler("search_mail", { query: "Date" });
    expect(resultat.isError).toBeFalsy();
    const ligne = resultat.text
      .split("\n")
      .find((texte) => texte.includes(ILLISIBLE));
    expect(ligne).toBe(
      `- uid 1 — (no date) — from "Bob Martin" <bob@${DOMAINE}> — ${ILLISIBLE}`,
    );
  });
});
