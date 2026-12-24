// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import {
  argsSansRenvois,
  phraseDesRenvois,
  sansRenvois,
} from "../src/approvals/renvois-transcription";
import { nommerDestinataires } from "../src/approvals/destinataires-ecrits";
import type {
  ApprovalCandidate,
  ApprovalPolicyOutcome,
} from "../src/approvals/types";
import {
  type Transcript,
  transcriptPart,
} from "../src/plugins/lasuite-docs-transcription";
import { markUntrusted } from "../src/untrusted-content";

/**
 * #2206 : les numéros de passages d'une transcription lue dans Docs, dans un texte que d'autres liront.
 * De l'appel à la carte et à l'envoi : `messagerie.integration.test.ts`.
 */

const TRANSCRIPTION: Transcript = {
  format: "visio",
  links: [],
  noSpeech: false,
  passages: Array.from({ length: 6 }, (_, rang) => ({
    speaker: "Léa",
    time: null,
    text: `Parole ${rang + 1}`,
  })),
} as unknown as Transcript;

const partie = transcriptPart(TRANSCRIPTION, null, 1);
if (!("text" in partie)) throw new Error("transcription illisible");
const LUE = markUntrusted(partie.text, "connector result");

const conversation = (
  lu: string | null = LUE,
  dit = "Envoie le compte rendu à Bob",
  autre?: string,
): Message[] =>
  [
    { id: "u1", role: "user", content: dit },
    {
      id: "a1",
      role: "assistant",
      content: "Budget adopté [3].",
      toolCalls: [
        ["c1", "mcp__lasuite-docs__read_document"],
        ["c2", "mcp__legifrance__read_decision"],
      ].map(([id, name]) => ({
        id,
        type: "function",
        function: { name, arguments: "{}" },
      })),
    },
    ...(lu ? [{ id: "t1", role: "tool", toolCallId: "c1", content: lu }] : []),
    ...(autre
      ? [{ id: "t2", role: "tool", toolCallId: "c2", content: autre }]
      : []),
  ] as Message[];

describe("les renvois sûrs sont retirés", () => {
  test.each([
    ["Le budget est adopté [3].", "Le budget est adopté."],
    ["Budget [1][2], accès [4] reporté", "Budget, accès reporté"],
    ["Adopté ([1], [5]) ce jour", "Adopté ce jour"],
    ["Adopté [1, 3] puis reporté [2].", "Adopté puis reporté."],
    ["Le budget est adopté. [3]\nFin", "Le budget est adopté.\nFin"],
    [
      "Adopté [3].\nSource : comité du 5 mai",
      "Adopté.\nSource : comité du 5 mai",
    ],
    ["**Adopté** [3], à 45 % [4]", "**Adopté**, à 45 %"],
    ["- Chiffrer \\[6\\]\n- Prévenir [2]", "- Chiffrer\n- Prévenir"],
    ["| Chiffrer [1] | 5 mai |", "| Chiffrer | 5 mai |"],
  ])("%j", (texte, attendu) => {
    const ecrit = sansRenvois(texte, conversation());
    expect(ecrit).toBe(attendu);
    // La reprise d'un appel validé repart du texte de la carte.
    expect(sansRenvois(ecrit, conversation())).toBe(ecrit);
  });

  test("le résultat lu en chaîne JSON compte aussi", () => {
    expect(sansRenvois("Oui [3]", conversation(JSON.stringify(LUE)))).toBe(
      "Oui",
    );
  });
});

describe("dans le doute, le renvoi reste", () => {
  test.each([
    ["un numéro qui n'existe pas", "Adopté [7]."],
    ["un seul des deux existe", "Adopté [3][9]."],
    ["un lien", "Voir [3](https://exemple.fr) et [texte][3]"],
    ["une définition de lien", "[3]: https://exemple.fr"],
    ["une liste de notes", "Adopté [3].\n\n[3] Délibération du 5 mai"],
    ["un mot qui l'attend", "Voir au passage [3]. Source : [2]"],
    ["une case de tableau informatique", "tableau[3] et x = [1, 2]"],
    ["un mot de la phrase", "Selon [3], le budget. De [2] à [4]. n° [5]"],
    ["une énumération", "Voir les passages [3] et [5]."],
    ["un numéro en gras", "**[1]** Délibération"],
    [
      "une ligne citée, un titre, une puce",
      "> [1] a\n### [2] b\n1. [3] c\n• [4] d",
    ],
    ["une case de tableau", "| [1] | Délibération |"],
    ["une suite de notes", "Sources : [1] Délibération, [2] Arrêté"],
    ["des notes en liste", "Budget adopté [1].\n\n**Notes**\n1. Délibération"],
    ["un numéro qui sert aussi à autre chose", "Adopté [3]. Voir [3]."],
    ["une énumération, dont un seul se retirerait", "Adopté [3] et [5]."],
    ["une suite", "Adopté [3], puis [5]. Reporté ([1], puis [2])"],
    ["une abréviation", "Budget adopté, cf. [3]\nVu, p. [4]"],
    ["un mot numéroté", "Retenir l'option [2], comme le montre [4]"],
    ["des notes de bas de page", "Adopté [1].\n\nNotes de bas de page\n1. a"],
    ["des sources sur la ligne", "Adopté [1].\nSources : 1. Délibération"],
    ["un bloc de code", "```\nligne [1]\n```"],
    ["un intervalle", "Adopté [2-4]"],
    ["une adresse", "https://exemple.fr/?a=[1]"],
    ["une date ou une année", "Le [2026] exercice"],
  ])("%s", (_, texte) => {
    expect(sansRenvois(texte, conversation())).toBe(texte);
  });

  test("sans transcription lue, ou quand le numéro vient d'ailleurs", () => {
    const texte = "Adopté [3].";
    for (const messages of [
      conversation(null),
      conversation(LUE, "Garde bien [3] dans le texte"),
      conversation(LUE, undefined, "Considérant [3] que…"),
      conversation("All 6 passages:\n[3] Léa: oui"),
    ])
      expect(sansRenvois(texte, messages)).toBe(texte);
  });
});

test("seulement le texte d'un courriel ou d'une invitation", () => {
  const messages = conversation();
  const body = "Adopté [3].";
  expect(
    argsSansRenvois(
      "messagerie",
      "send_mail",
      { subject: "CR [3]", body },
      messages,
    ),
  ).toEqual({ subject: "CR [3]", body: "Adopté." });
  for (const [transport, outil] of [
    ["lasuite-docs", "create_document"],
    ["lasuite-drive", "upload_file"],
    ["caldav", "create_reminder"],
  ] as const) {
    const args = { content: body, description: body, body };
    expect(argsSansRenvois(transport, outil, args, messages)).toBe(args);
  }
  const seul = { body: "[3]" };
  expect(argsSansRenvois("messagerie", "send_mail", seul, messages)).toBe(seul);
});

test("la carte d'un dépôt le dit, seulement dans un lieu que d'autres ouvrent", () => {
  const phrase = (toolRef: string, args: Record<string, unknown>) =>
    phraseDesRenvois({
      candidate: { toolRef, args },
      messages: conversation(),
    });
  const content = "Budget adopté [3].";
  expect(
    phrase("lasuite-docs/create_document", { content, parentId: "p" }),
  ).toContain("renvois entre crochets à une transcription");
  expect(
    phrase("lasuite-drive/upload_file", { content, folderId: "d" }),
  ).toContain("renvois entre crochets à une transcription");
  expect(phrase("lasuite-docs/create_document", { content })).toBeUndefined();
  expect(
    phrase("lasuite-drive/upload_file", { content: "Budget", folderId: "d" }),
  ).toBeUndefined();
});

test("la phrase s'ajoute à une carte qui demande, et n'en ouvre aucune", () => {
  const candidate = {
    actorId: "alice",
    botId: "bot",
    toolRef: "lasuite-docs/create_document",
    effect: "write",
    scope: "lasuite-docs",
    args: { title: "CR", content: "Adopté [3].", parentId: "p" },
  } as ApprovalCandidate;
  const issue = (behaviour: "ask" | "allow") =>
    nommerDestinataires(
      {
        behaviour,
        source: "default",
        reason: "Avant.",
      } as ApprovalPolicyOutcome,
      { candidate, messages: conversation() },
    ).reason;
  expect(issue("ask")).toStartWith("Avant. Ce texte contient des renvois");
  expect(issue("allow")).toBe("Avant.");
});

test("un long texte de crochets ou d'espaces se lit vite", () => {
  const debut = performance.now();
  for (const signe of [
    "[",
    "[1",
    "[1]",
    " ",
    "([1]",
    "[1,",
    "\\[",
    "\n",
    "-\n",
    "|\n",
    "- ",
    "mot [1] ",
  ])
    sansRenvois(
      `a [1] ${signe.repeat(200_000 / signe.length)}`,
      conversation(),
    );
  expect(performance.now() - debut).toBeLessThan(2_000);
});
