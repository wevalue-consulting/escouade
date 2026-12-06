// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { markdownLinkText } from "../src/plugins/markdown-link";
import { liensWeb, PIEGE, PIEGES_DE_LIEN } from "./support/liens-markdown";

/**
 * Le texte d'un lien qu'un connecteur écrit (revue de la PR 332, #328) : quoi qu'y écrive un tiers,
 * le lien mène à l'adresse du connecteur, et montre le texte du tiers tel quel. Lu par l'analyseur
 * de l'interface (`support/liens-markdown.ts`).
 */

const ADRESSE = "https://outlook.example.test/mail/AAMk-1=";

/** Une ligne de liste comme celles des connecteurs : le lien, puis un champ écrit par le tiers. */
const ligne = (texteDuLien: string, suite: string) =>
  `- [${texteDuLien}](${ADRESSE}) · from ${suite} <bob@ministere.test> · id: AAMk-1=`;

describe("markdownLinkText", () => {
  test("le piège est armé : en n'échappant que les crochets, le lien mène ailleurs", () => {
    const crochetsSeuls = (texte: string) =>
      texte.replace(/\[/g, "\\[").replace(/\]/g, "\\]");
    for (const nom of ["barre", "code", "html", "automatique"] as const) {
      const piege = PIEGES_DE_LIEN[nom];
      const urls = liensWeb(ligne(crochetsSeuls(piege.texte), piege.suite)).map(
        (lien) => lien.url,
      );
      expect({
        nom,
        ailleurs: urls.some((url) => url.startsWith(PIEGE)),
      }).toEqual({ nom, ailleurs: true });
    }
  });

  test("chaque piège : un seul lien, vers l'adresse du connecteur, qui montre le texte du tiers", () => {
    for (const [nom, piege] of Object.entries(PIEGES_DE_LIEN)) {
      expect({
        nom,
        liens: liensWeb(ligne(markdownLinkText(piege.texte), piege.suite)),
      }).toEqual({ nom, liens: [{ url: ADRESSE, texte: piege.texte }] });
    }
  });

  test("une barre oblique, un accent grave, un chevron et des crochets reçoivent une barre oblique ; le reste passe tel quel", () => {
    expect(markdownLinkText("a\\b`c<d>e[f]g(h)*i_j")).toBe(
      "a\\\\b\\`c\\<d>e\\[f\\]g(h)*i_j",
    );
    expect(markdownLinkText("Budget 2027 révisé")).toBe("Budget 2027 révisé");
  });
});
