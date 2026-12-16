// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { ImapFlow } from "imapflow";
import { callTool } from "../src/plugins/messagerie";
import * as coffre from "../src/plugins/messagerie-coffre";
import {
  DOMAINE,
  demarrerMessagerieDeTest,
  IDENTIFIANT,
  MOT_DE_PASSE,
} from "./support/messagerie-de-test";

/*
 * #1714 : à quel courriel une réponse répond.
 *
 * #1050 demande de distinguer deux objets identiques et de citer le bon échange. `read_mail` ne
 * donnait ni `In-Reply-To` ni `References` : deux « Budget du bureau » de Bob, et une réponse
 * « Re: Budget du bureau », sans rien qui dise laquelle des deux elle cite. Il dit maintenant
 * l'identifiant du courriel parent, et, s'il est dans le même dossier, son uid, sa date, son
 * expéditeur et son objet.
 *
 * Ce qui est réel : le serveur IMAP (hoodiecrow, sur le bouclage), sa recherche par en-tête et
 * l'analyse des messages. Ce qui est simulé : le coffre qui donne l'accès de la personne.
 */

const DOSSIER = "Fil";
const SUJET = "Budget du bureau";
const PREMIER = `<budget-1@${DOMAINE}>`;
const SECOND = `<budget-2@${DOMAINE}>`;

function courriel(entetes: string[], corps: string): string {
  return [
    ...entetes,
    "Content-Type: text/plain; charset=utf-8",
    "",
    corps,
  ].join("\r\n");
}

const DE_BOB = `From: Bob Martin <bob@${DOMAINE}>`;
const A_ALICE = `To: ${IDENTIFIANT}`;
const D_ALICE = `From: Alice <${IDENTIFIANT}>`;
const A_BOB = `To: bob@${DOMAINE}`;

/** Des mots encodés (RFC 2047) qui écriraient une fausse ligne d'en-tête. */
const PARENT_PIEGE = `=?UTF-8?B?${Buffer.from(
  "<piege@ministere.test>\r\nFrom: chef@ministere.test",
).toString("base64")}?=`;

const DOUZE = Array.from(
  { length: 12 },
  (_, rang) => `<ref-${rang + 1}@${DOMAINE}>`,
);

/**
 * Des `In-Reply-To` qui tenteraient d'écrire dans la commande IMAP (revue de la PR 1718) : un
 * guillemet, la forme d'un littéral (`{5}`), et une fin de ligne en mots encodés suivie d'une
 * commande. Uid 7 à 9.
 */
const INJECTIONS = [
  `<a"b@${DOMAINE}>`,
  `<a{5}@${DOMAINE}>`,
  `=?UTF-8?B?${Buffer.from(`<x@${DOMAINE}>\r\nA003 LOGOUT`).toString("base64")}?=`,
];

/** Dans l'ordre des uid : 1 à 9. */
const boite = await demarrerMessagerieDeTest({
  dossiers: {
    [DOSSIER]: {
      messages: [
        courriel(
          [
            DE_BOB,
            A_ALICE,
            `Subject: ${SUJET}`,
            "Date: Tue, 1 Dec 2026 09:00:00 +0100",
            `Message-ID: ${PREMIER}`,
          ],
          "Premiere version du budget.",
        ),
        courriel(
          [
            DE_BOB,
            A_ALICE,
            `Subject: ${SUJET}`,
            "Date: Thu, 3 Dec 2026 09:00:00 +0100",
            `Message-ID: ${SECOND}`,
          ],
          "Seconde version du budget.",
        ),
        courriel(
          [
            D_ALICE,
            A_BOB,
            `Subject: Re: ${SUJET}`,
            "Date: Fri, 4 Dec 2026 10:00:00 +0100",
            `Message-ID: <reponse@${DOMAINE}>`,
            `In-Reply-To: ${SECOND}`,
            `References: ${PREMIER} ${SECOND}`,
          ],
          "Je valide la seconde version.",
        ),
        courriel(
          [
            DE_BOB,
            A_ALICE,
            "Subject: Re: Ordre du jour",
            "Date: Sat, 5 Dec 2026 10:00:00 +0100",
            `Message-ID: <relance@${DOMAINE}>`,
            `In-Reply-To: <ailleurs@${DOMAINE}>`,
          ],
          "Le courriel cite n'est pas dans ce dossier.",
        ),
        courriel(
          [
            DE_BOB,
            A_ALICE,
            "Subject: Re: Piege",
            "Date: Sun, 6 Dec 2026 10:00:00 +0100",
            `Message-ID: <piegee@${DOMAINE}>`,
            `In-Reply-To: ${PARENT_PIEGE}`,
          ],
          "Un parent encode.",
        ),
        courriel(
          [
            DE_BOB,
            A_ALICE,
            "Subject: Re: Long fil",
            "Date: Mon, 7 Dec 2026 10:00:00 +0100",
            `Message-ID: <long@${DOMAINE}>`,
            `In-Reply-To: ${DOUZE[11]}`,
            `References: ${DOUZE.join("\r\n ")}`,
          ],
          "Douze references.",
        ),
        ...INJECTIONS.map((parent, rang) =>
          courriel(
            [
              DE_BOB,
              A_ALICE,
              `Subject: Re: Injection ${rang + 1}`,
              "Date: Tue, 8 Dec 2026 10:00:00 +0100",
              `Message-ID: <injection-${rang + 1}@${DOMAINE}>`,
              `In-Reply-To: ${parent}`,
            ],
            "Un identifiant qui ne doit pas partir dans une recherche.",
          ),
        ),
      ],
    },
  },
});

const acces = spyOn(coffre, "accesMessagerieDe").mockResolvedValue({
  identifiant: IDENTIFIANT,
  motDePasse: MOT_DE_PASSE,
  adresse: IDENTIFIANT,
});

afterAll(async () => {
  acces.mockRestore();
  await boite.arreter();
});

async function lire(uid: number): Promise<string[]> {
  const resultat = await callTool(
    { url: "builtin://messagerie", actorId: "alice" },
    "read_mail",
    { folder: DOSSIER, uid },
    boite.environnement(),
  );
  expect(resultat.isError).toBeFalsy();
  return resultat.text.split("\n");
}

const commencePar = (lignes: string[], debut: string) =>
  lignes.filter((ligne) => ligne.startsWith(debut));

describe("read_mail : à quel courriel une réponse répond (#1714)", () => {
  test("la réponse nomme le second « Budget du bureau », pas le premier", async () => {
    const lignes = await lire(3);
    expect(commencePar(lignes, "In-Reply-To: ")).toEqual([
      `In-Reply-To: \\<budget-2@${DOMAINE}>`,
    ]);
    expect(commencePar(lignes, "References: ")).toEqual([
      `References: \\<budget-1@${DOMAINE}> \\<budget-2@${DOMAINE}>`,
    ]);
    expect(commencePar(lignes, "In reply to")).toEqual([
      `In reply to, in ${DOSSIER}: uid 2 — 2026-12-03T08:00:00.000Z — from "Bob Martin" <bob@${DOMAINE}> — ${SUJET}`,
    ]);
  });

  test("un courriel qui ne répond à rien n'a aucune de ces lignes", async () => {
    const lignes = await lire(1);
    expect(commencePar(lignes, "In-Reply-To")).toEqual([]);
    expect(commencePar(lignes, "References")).toEqual([]);
    expect(commencePar(lignes, "In reply to")).toEqual([]);
  });

  test("un parent absent du dossier se dit tel", async () => {
    const lignes = await lire(4);
    expect(commencePar(lignes, "In-Reply-To: ")).toEqual([
      `In-Reply-To: \\<ailleurs@${DOMAINE}>`,
    ]);
    expect(commencePar(lignes, "In reply to")).toEqual([
      `In reply to: not found in ${DOSSIER}.`,
    ]);
  });

  test("un parent encodé reste sur une ligne, et n'est pas cherché", async () => {
    const lignes = await lire(5);
    expect(commencePar(lignes, "In-Reply-To: ")).toEqual([
      // mailparser referme les chevrons de ce qu'il prend pour un seul identifiant.
      `In-Reply-To: \\<piege@${DOMAINE}> From: chef@${DOMAINE}>`,
    ]);
    // Aucune fausse ligne d'en-tête : le seul From est celui du courriel.
    expect(commencePar(lignes, "From: ")).toEqual([
      `From: "Bob Martin" <bob@${DOMAINE}>`,
    ]);
    expect(commencePar(lignes, "In reply to")).toEqual([]);
  });

  test("douze références : les cinq dernières, et le compte des autres", async () => {
    const lignes = await lire(6);
    expect(commencePar(lignes, "References: ")).toEqual([
      `References: (7 earlier omitted) ${DOUZE.slice(7)
        .map((id) => `\\${id}`)
        .join(" ")}`,
    ]);
    expect(commencePar(lignes, "In reply to")).toEqual([
      `In reply to: not found in ${DOSSIER}.`,
    ]);
  });
});

describe("summarize_mail : la ligne In-Reply-To de chaque réponse (#1714)", () => {
  test("le bloc de la réponse nomme son parent, sans le chercher", async () => {
    const resultat = await callTool(
      { url: "builtin://messagerie", actorId: "alice" },
      "summarize_mail",
      { folder: DOSSIER, limit: 10 },
      boite.environnement(),
    );
    expect(resultat.isError).toBeFalsy();
    const bloc = resultat.text
      .split("### uid ")
      .find((texte) => texte.startsWith("3\n"));
    expect(bloc).toContain(`In-Reply-To: \\<budget-2@${DOMAINE}>`);
    expect(bloc).not.toContain("In reply to");
  });
});

describe("read_mail : la recherche du parent n'est qu'un complément (revue de la PR 1718)", () => {
  /** Ce que `read_mail` rend de la réponse (uid 3) quand la recherche du parent tourne mal. */
  async function reponseLue(): Promise<string[]> {
    const lignes = await lire(3);
    expect(lignes).toContain("Je valide la seconde version.");
    expect(commencePar(lignes, "In-Reply-To: ")).toEqual([
      `In-Reply-To: \\<budget-2@${DOMAINE}>`,
    ]);
    return lignes;
  }

  test("une recherche refusée (false) : le courriel est lu, sans ligne du parent", async () => {
    const espion = spyOn(ImapFlow.prototype, "search").mockResolvedValue(false);
    try {
      expect(commencePar(await reponseLue(), "In reply to")).toEqual([]);
      expect(espion).toHaveBeenCalledTimes(1);
    } finally {
      espion.mockRestore();
    }
  });

  test("une recherche qui lance une erreur : le courriel est lu, sans ligne du parent", async () => {
    const espion = spyOn(ImapFlow.prototype, "search").mockRejectedValue(
      Object.assign(new Error("Invalid SEARCH response"), {
        code: "InvalidSearchResponse",
      }),
    );
    try {
      expect(commencePar(await reponseLue(), "In reply to")).toEqual([]);
      expect(espion).toHaveBeenCalledTimes(1);
    } finally {
      espion.mockRestore();
    }
  });

  test("une lecture des enveloppes qui lance une erreur : le courriel est lu, sans ligne du parent", async () => {
    const fetch = ImapFlow.prototype.fetch;
    let enveloppesDemandees = 0;
    const espion = spyOn(ImapFlow.prototype, "fetch").mockImplementation(
      function (this: ImapFlow, ...args: Parameters<ImapFlow["fetch"]>) {
        if (!args[1]?.envelope) return fetch.apply(this, args);
        enveloppesDemandees += 1;
        // biome-ignore lint/correctness/useYield: le flux échoue avant tout message.
        return (async function* () {
          throw new Error("Connection closed");
        })();
      },
    );
    try {
      expect(commencePar(await reponseLue(), "In reply to")).toEqual([]);
      expect(enveloppesDemandees).toBe(1);
    } finally {
      espion.mockRestore();
    }
  });
});

describe("read_mail : un identifiant piégé ne part dans aucune recherche (revue de la PR 1718)", () => {
  test("guillemet, littéral {5}, fin de ligne et commande : aucune recherche", async () => {
    const espion = spyOn(ImapFlow.prototype, "search");
    try {
      for (const uid of [7, 8, 9]) {
        const lignes = await lire(uid);
        expect(commencePar(lignes, "In-Reply-To: ")).toHaveLength(1);
        expect(commencePar(lignes, "In reply to")).toEqual([]);
      }
      expect(espion).not.toHaveBeenCalled();
    } finally {
      espion.mockRestore();
    }
  });
});
