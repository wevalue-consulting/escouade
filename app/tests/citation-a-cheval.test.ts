// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { SRT_MIME, VTT_MIME } from "@openbot/shared/attachments";
import {
  passagesDuFichier,
  rechercherPassages,
} from "@/components/channels/transcription";

/**
 * Escouade (#2084) : une phrase que l'export a coupée en plusieurs passages se retrouve. Personnes et
 * réunions inventées, formes des vrais exports.
 */
const heure = (s: number, virgule = ".") =>
  `00:00:${String(s).padStart(2, "0")}${virgule}000`;
const vtt = (lignes: string[]) =>
  `WEBVTT\n\n${lignes.map((l, i) => `${i + 1}\n${heure(i * 3)} --> ${heure(i * 3 + 3)}\n${l}`).join("\n\n")}\n`;
const srt = (lignes: string[]) =>
  `${lignes.map((l, i) => `${i + 1}\n${heure(i * 3, ",")} --> ${heure(i * 3 + 3, ",")}\n${l}`).join("\n\n")}\n`;
/** Les passages trouvés, par leur premier et leur dernier numéro. */
const chercher = (
  texte: string,
  type: typeof VTT_MIME | typeof SRT_MIME,
  extrait: string,
  debut = "",
  tape = false,
) => {
  const { trouves, decale } = rechercherPassages(
    passagesDuFichier(texte, type).passages,
    extrait,
    debut,
    tape,
    type,
  );
  return {
    trouves: trouves.map((p) => [p.numero, p.jusqua ?? p.numero]),
    premier: trouves[0],
    decale,
  };
};
const CITATION = "« Seule l'ouverture du samedi est avancée à huit heures »";
const teams = vtt([
  "<v Hugo Lenoir>J'ouvrirais dès sept heures.</v>",
  "<v Claire Vasseur>Nous écartons cette idée. Seule\nl'ouverture</v>",
  "<v Claire Vasseur>du samedi est avancée\nà huit</v>",
  "<v Claire Vasseur>heures, à partir de mars.</v>",
  "<v Hugo Marchand>Je vérifierai les bus.</v>",
]);

describe("une citation coupée entre deux passages (#2084)", () => {
  test("Teams : la phrase se retrouve sur ses trois passages, avec la voix et le bon début", () => {
    const { trouves, premier, decale } = chercher(
      teams,
      VTT_MIME,
      CITATION,
      "00:03",
    );
    expect(trouves).toEqual([[2, 4]]);
    expect(decale).toBe(false);
    expect(premier).toMatchObject({
      debut: "00:00:03.000",
      fin: "00:00:12.000",
      paroles: [{ voix: "Claire Vasseur" }],
    });
    expect(premier?.paroles).toHaveLength(1);
    expect(chercher(teams, VTT_MIME, CITATION, "00:40").decale).toBe(true);
  });

  test("Zoom : le nom répété en tête de chaque passage ne coupe pas la phrase", () => {
    const zoom = vtt([
      "Claire Vasseur: Seule l'ouverture du samedi",
      "Claire Vasseur: est avancée à huit heures.",
      "Hugo Marchand: Je vérifierai les bus.",
    ]);
    const { trouves, premier } = chercher(zoom, VTT_MIME, CITATION);
    expect(trouves).toEqual([[1, 2]]);
    // Le texte montré reste celui du fichier.
    expect(premier?.paroles.map(({ texte }) => texte)).toEqual([
      "Claire Vasseur: Seule l'ouverture du samedi",
      "Claire Vasseur: est avancée à huit heures.",
    ]);
  });

  test("SRT : sans nom, ou avec l'étiquette au seul changement de voix", () => {
    for (const nom of ["", "Participant 1: ", "Intervenant 1 : "])
      expect(
        chercher(
          srt([
            `${nom}Seule l'ouverture du samedi`,
            "est avancée à huit heures.",
            "Participant 2: D'accord.",
          ]),
          SRT_MIME,
          CITATION,
        ).trouves,
      ).toEqual([[1, 2]]);
  });

  test("des mots tapés à cheval s'ajoutent à ceux d'un seul passage, dans l'ordre de la réunion", () => {
    const texte = srt([
      "Je propose que le compte",
      "rendu reste entre nous.",
      "Entendu.",
      "Le compte rendu part demain.",
    ]);
    expect(chercher(texte, SRT_MIME, "compte rendu", "", true).trouves).toEqual(
      [
        [1, 2],
        [4, 4],
      ],
    );
  });

  test("jamais d'une personne à une autre quand le fichier nomme les voix", () => {
    const cas: [string, typeof VTT_MIME | typeof SRT_MIME][] = [
      [vtt(["<v Zoé>Le budget est</v>", "<v Idriss>rejeté.</v>"]), VTT_MIME],
      [vtt(["<v Zoé>Le budget est</v>", "rejeté."]), VTT_MIME],
      [vtt(["Zoé: Le budget est", "Idriss: rejeté."]), VTT_MIME],
      [srt(["Zoé : Le budget est", "Idriss : rejeté."]), SRT_MIME],
      [
        srt(["Participant 1: Le budget est", "Participant 2: rejeté."]),
        SRT_MIME,
      ],
      [srt(["- Le budget est", "- rejeté."]), SRT_MIME],
      // La voix change au milieu du deuxième passage : le troisième n'est plus à Zoé.
      [
        vtt([
          "<v Zoé>Le budget</v>",
          "<v Zoé>est</v><v Idriss>Non.</v>",
          "<v Zoé>rejeté.</v>",
        ]),
        VTT_MIME,
      ],
    ];
    for (const [texte, type] of cas) {
      expect(chercher(texte, type, "Le budget est rejeté").trouves).toEqual([]);
      expect(
        chercher(texte, type, "budget est rejeté", "", true).trouves,
      ).toEqual([]);
    }
  });

  test("plusieurs personnes nommées dans un même passage : la suite part de la dernière qui parle", () => {
    for (const [type, fichier] of [
      [VTT_MIME, vtt],
      [SRT_MIME, srt],
    ] as const) {
      const debut = "Zoé: On vote ?\nIdriss: Le budget est";
      const trouver = (suite: string) =>
        chercher(fichier([debut, suite]), type, "Le budget est rejeté").trouves;
      expect(trouver("Zoé: rejeté.")).toEqual([]);
      expect(trouver("Idriss: rejeté.")).toEqual([[1, 2]]);
      expect(trouver("rejeté.\nZoé: Bien.")).toEqual([[1, 2]]);
      // La phrase reprise après une autre personne n'est plus la même phrase.
      expect(
        chercher(
          fichier(["Zoé: Le budget", "est\nIdriss: Non.", "rejeté."]),
          type,
          "Le budget est rejeté",
        ).trouves,
      ).toEqual([]);
    }
  });

  test("quand une balise nomme la voix, deux-points dans la phrase ne sont pas un nom", () => {
    const texte = vtt([
      "<v Claire>Nous écartons cette idée.</v>",
      "<v Claire>On fait simple : deux créneaux.</v>",
    ]);
    expect(
      chercher(texte, VTT_MIME, "cette idée. On fait simple : deux créneaux")
        .trouves,
    ).toEqual([[1, 2]]);
  });

  test("« Décision : » ouvre une phrase, pas une personne : la citation entière se retrouve", () => {
    const decision = ["Décision : le budget est", "rejeté."];
    const trouver = (texte: string, extrait: string) =>
      chercher(texte, SRT_MIME, extrait).trouves;
    const entiere = "Décision : le budget est rejeté";
    expect(trouver(srt(decision), entiere)).toEqual([[1, 2]]);
    expect(trouver(srt(["Participant 1: Bon.", ...decision]), entiere)).toEqual(
      [[2, 3]],
    );
    // Les étiquettes nomment les voix de ce fichier : la suite n'en change pas.
    expect(
      trouver(
        srt([
          "Participant 1: Nous écartons cette idée.",
          "On fait simple : deux créneaux.",
        ]),
        "cette idée. On fait simple : deux créneaux",
      ),
    ).toEqual([[1, 2]]);
  });

  test("« M. Roy » et « J. Martin » sont des noms, et un tiret au milieu d'un passage change de voix", () => {
    const trouver = (lignes: string[]) =>
      chercher(srt(lignes), SRT_MIME, "Le budget est rejeté").trouves;
    expect(
      trouver(["Zoé: On vote ?\nM. Roy: Le budget est", "Zoé: rejeté."]),
    ).toEqual([]);
    expect(trouver(["J. Martin: Le budget est", "J. Martin: rejeté."])).toEqual(
      [[1, 2]],
    );
    expect(trouver(["- Le budget est", "- rejeté."])).toEqual([]);
    expect(trouver(["- On vote ?\n- Le budget est", "rejeté."])).toEqual([
      [1, 2],
    ]);
    expect(trouver(["Le budget", "est\n- Non.", "rejeté."])).toEqual([]);
  });

  test("un passage qui contient déjà les mots n'est rendu qu'une fois ; la suite du passage d'avant, elle, se trouve", () => {
    const texte = srt([
      "Voici le compte",
      "rendu final, puis le compte rendu",
      "d'hier.",
      "Le compte rendu et le compte",
      "rendu.",
    ]);
    expect(chercher(texte, SRT_MIME, "compte rendu", "", true).trouves).toEqual(
      [
        [1, 2],
        [2, 2],
        [4, 4],
      ],
    );
  });

  test("le résultat va du premier passage utile au dernier, jamais plus loin", () => {
    const texte = srt(["Bonjour.", "Le budget", "est rejeté", "ce soir."]);
    expect(chercher(texte, SRT_MIME, "budget est rejeté").trouves).toEqual([
      [2, 3],
    ]);
  });

  test("un export Markdown garde ses interventions séparées", () => {
    const { passages } = passagesDuFichier(
      "# Conseil\n\n**00:05 · Participant 1** Le budget est\n\n**01:27 · Participant 1** rejeté.",
      "text/markdown",
    );
    expect(passages).toHaveLength(2);
    expect(
      rechercherPassages(
        passages,
        "Le budget est rejeté",
        "",
        false,
        "text/markdown",
      ).trouves,
    ).toEqual([]);
  });

  test("le texte original des passages réunis reste consultable", () => {
    expect(chercher(teams, VTT_MIME, CITATION).premier?.original).toContain(
      "<v Claire Vasseur>du samedi est avancée",
    );
  });

  test("une citation inexacte reste introuvable, et un mot sauté entre deux passages aussi", () => {
    for (const faux of [
      "Seule l'ouverture du dimanche est avancée à huit heures",
      "Seule l'ouverture est avancée à huit heures",
    ])
      expect(chercher(teams, VTT_MIME, faux).trouves).toEqual([]);
  });

  test("une citation tenue par un seul passage n'est pas rendue deux fois", () => {
    expect(chercher(teams, VTT_MIME, "Je vérifierai les bus").trouves).toEqual([
      [5, 5],
    ]);
  });

  test("trois heures de réunion se cherchent sans attente sensible", () => {
    const passages = Array.from({ length: 6000 }, (_, i) => ({
      numero: i + 1,
      debut: "00:00:01.000",
      fin: "00:00:02.000",
      paroles: [{ voix: "Zoé", texte: `le comité examine la mesure ${i} et` }],
    }));
    const longue = passages
      .slice(3000, 3150)
      .map(({ paroles }) => paroles[0]?.texte)
      .join(" ");
    const depart = performance.now();
    expect(rechercherPassages(passages, longue, "").trouves).toHaveLength(1);
    expect(
      rechercherPassages(passages, "mesure 5998 et le comité", "", true)
        .trouves,
    ).toHaveLength(1);
    expect(performance.now() - depart).toBeLessThan(2000);
  });
});
