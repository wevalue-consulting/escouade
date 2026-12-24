// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import {
  origineDesDestinataires,
  phraseDesDestinataires,
} from "../src/approvals/destinataires-ecrits";
import { ligneDeReponse } from "../src/plugins/adresse-de-reponse";
import { callTool } from "../src/plugins/microsoft-graph";
import { markUntrusted } from "../src/untrusted-content";
import { startFakeMicrosoft } from "./support/fake-microsoft";

/**
 * #2167 : l'adresse où l'expéditeur attend les réponses. Dans la messagerie, de la lecture à la carte
 * et à l'envoi : `messagerie.integration.test.ts` (#1491).
 */

const LEA = "lea@ministere.test";
const SECRETARIAT = "secretariat@ministere.test";

const fake = startFakeMicrosoft({
  mailboxes: {
    alice: {
      messages: [
        { id: "ailleurs", replyTo: [SECRETARIAT] },
        { id: "meme", replyTo: ["lea@MINISTERE.test"] },
        { id: "sans" },
      ].map((message) => ({
        subject: "Demande",
        from: LEA,
        to: ["alice@ministere.test"],
        body: "Bonjour",
        receivedDateTime: "2026-12-01T09:00:00Z",
        folderId: "inbox",
        ...message,
      })),
      events: [],
      files: [],
    },
  },
});
afterAll(() => fake.stop());

describe("la lecture d'un courriel Microsoft 365", () => {
  const lire = async (messageId: string) =>
    (
      await callTool(
        { url: fake.graphUrl, token: fake.issueAccessToken("alice") },
        "read_mail",
        { messageId },
      )
    ).text;

  test("dit l'adresse de réponse quand ce n'est pas celle de l'expéditeur", async () => {
    expect(await lire("ailleurs")).toMatch(
      /^Reply-To: <?secretariat@ministere\.test>? \(the sender asks for replies there, not at From\)$/m,
    );
  });

  test("ne dit rien quand c'est la sienne, même avec une autre casse de domaine", async () => {
    expect(await lire("meme")).not.toContain("Reply-To");
    expect(await lire("sans")).not.toContain("Reply-To");
  });
});

test("une adresse de réponse parmi d'autres suffit, une adresse vide ne compte pas", () => {
  expect(ligneDeReponse([LEA], [LEA, SECRETARIAT], "x")).toHaveLength(1);
  expect(ligneDeReponse([LEA], [undefined, " "], "x")).toEqual([]);
  expect(ligneDeReponse([LEA], [], "")).toEqual([]);
});

describe("la carte", () => {
  const origines = (dit: string, resultat: string, to: string[]) =>
    origineDesDestinataires({
      candidate: { toolRef: "messagerie/send_mail", args: { to } },
      messages: [
        { id: "u1", role: "user", content: dit },
        { id: "t1", role: "tool", toolCallId: "c1", content: resultat },
      ] as Message[],
    });
  const lu = markUntrusted(
    `From: <${LEA}>\nReply-To: "Secrétariat" <${SECRETARIAT}> (the sender asks for replies there, not at From)\nSubject: Demande\n\nBonjour`,
    "connector result",
  );

  test("dit à part l'adresse de réponse, et demande de la vérifier", () => {
    // Le résultat arrive tel quel, ou en chaîne JSON selon le collègue IA.
    for (const resultat of [lu, JSON.stringify(lu)]) {
      const vues = origines("Réponds à Léa", resultat, [LEA, SECRETARIAT]);
      expect(vues?.map((vue) => vue.origine)).toEqual(["lue", "reponse"]);
      expect(phraseDesDestinataires(vues ?? [])).toBe(
        `Adresse de réponse indiquée par l'expéditeur, différente de la sienne, que vous n'avez pas écrite : ${SECRETARIAT}. Vérifiez-la avant d'autoriser. Adresse lue dans un contenu reçu, que vous n'avez pas écrite : ${LEA}.`,
      );
    }
  });

  test("ne dit rien d'une adresse de réponse que la personne a écrite", () => {
    const vues = origines(`Réponds à ${SECRETARIAT}`, lu, [SECRETARIAT]);
    expect(phraseDesDestinataires(vues ?? [])).toBeUndefined();
  });
});
