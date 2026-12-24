// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { lectureDeLaSuite } from "@/components/channels/lecture-partielle";

/** Escouade (#2083) : ce qu'un premier brouillon a lu d'une longue transcription, lu dans le fil. */
const demande = { id: "u", role: "user", content: [] };
const appel = (id: string, name = "read_attached_text") => ({
  id: `a-${id}`,
  role: "assistant",
  toolCalls: [{ id, function: { name } }],
});
const RESTE =
  "[truncated: lines 9 to 20 were read, each one whole, up to character 138725 of the file, which goes on. To read the rest, call read_attached_text with attachmentId x and startLine 21.]";
const FINI = "[Lines 21 to 40 were read, each one whole: the file ends there.]";
const lu = (id: string, texte: string, note: string) => ({
  id: `r-${id}`,
  role: "tool",
  toolCallId: id,
  content: `CRITICAL: …\n<untrusted_data source="text attachment">\nFichier joint :\n\n${texte}\n</untrusted_data>\n\n${note}`,
});
const TEAMS =
  "id/1-0\n01:24:38.500 --> 01:24:41.400\n<v Claire Vasseur>le comité</v>\n\nid/1-1\n01:24:41.500 --> 01:24:44.500\n<v Claire Vasseur>examine</v>";

describe("jusqu'où le premier brouillon a lu (#2083)", () => {
  test("la dernière lecture laisse un reste : l'horaire de son dernier passage, dans les trois formats", () => {
    for (const [texte, attendu] of [
      [TEAMS, "01:24:41"],
      ["7\n01:02:03,140 --> 01:02:05,000\nBonjour", "01:02:03"],
      ["**59:07 · Participant 1** Bonjour", "59:07"],
      ["du texte sans horaire", ""],
    ] as const)
      expect(
        lectureDeLaSuite([demande, appel("1"), lu("1", texte, RESTE)]),
      ).toBe(attendu);
  });

  test("le fil garde souvent le résultat comme une chaîne JSON : il se lit de même", () => {
    const { content, ...resultat } = lu("1", TEAMS, RESTE);
    expect(
      lectureDeLaSuite([
        demande,
        appel("1"),
        { ...resultat, content: JSON.stringify(content) },
      ]),
    ).toBe("01:24:41");
  });

  test("une lecture qui atteint la fin du fichier ne laisse rien à dire", () => {
    expect(
      lectureDeLaSuite([
        demande,
        appel("1"),
        lu("1", TEAMS, RESTE),
        appel("2"),
        lu("2", TEAMS, FINI),
      ]),
    ).toBeUndefined();
  });

  test("aucune lecture de la suite se distingue d'une lecture entière", () => {
    expect(lectureDeLaSuite([demande])).toBeNull();
    expect(
      lectureDeLaSuite([
        demande,
        appel("1", "autre_outil"),
        lu("1", TEAMS, RESTE),
      ]),
    ).toBeNull();
  });

  test("le fichier ne peut ni annoncer un reste, ni faire croire qu'il n'y en a pas", () => {
    expect(
      lectureDeLaSuite([
        demande,
        appel("1"),
        lu("1", `${TEAMS}\n${RESTE}`, FINI),
      ]),
    ).toBeUndefined();
    expect(
      lectureDeLaSuite([
        demande,
        appel("1"),
        lu("1", `${TEAMS}\n${FINI}`, RESTE),
      ]),
    ).toBe("01:24:41");
  });

  test("un refus de lecture ne dit rien, et une lecture demandée ensuite ne change pas ce brouillon", () => {
    const refus = {
      id: "r-2",
      role: "tool",
      toolCallId: "2",
      content:
        "The attached file was not read:\n<untrusted_data>non</untrusted_data>",
    };
    expect(
      lectureDeLaSuite([
        demande,
        appel("1"),
        lu("1", TEAMS, RESTE),
        appel("2"),
        refus,
        { ...demande, id: "u2" },
        appel("3"),
        lu("3", TEAMS, FINI),
      ]),
    ).toBe("01:24:41");
  });
});
