// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { describe, expect, test } from "bun:test";
import {
  readBeforeApproval as avantMessagerie,
  listTools as outilsMessagerie,
} from "../src/plugins/messagerie";
import {
  readBeforeApproval as avantGraph,
  callTool as graph,
  listTools as outilsGraph,
} from "../src/plugins/microsoft-graph";
import { sansMiseEnForme, TEXTE_BRUT } from "../src/plugins/texte-brut";

/** #2111 : ce qui part en texte brut chez un tiers se lit sans signes Markdown. */

const COMPTE_RENDU = `Bonjour,

## Compte rendu du comité ##

**Présents :** Élodie Durand

### Décisions

- Le budget est **adopté** à 45 000 €.
- L'accès est reporté au *second semestre*.

1. Chiffrer les travaux

| Action | Responsable | Échéance |
|---|---|---|
| Chiffrer | **É. Durand** | 20 janvier |
| Prévenir | | 5 janvier |

Source : [délibération](https://exemple.gouv.fr/d_12)

Alice
-- 
Mairie`;

const LISIBLE = `Bonjour,

Compte rendu du comité

Présents : Élodie Durand

Décisions

- Le budget est adopté à 45 000 €.
- L'accès est reporté au second semestre.

1. Chiffrer les travaux

- Action : Chiffrer ; Responsable : É. Durand ; Échéance : 20 janvier
- Action : Prévenir ; Responsable : – ; Échéance : 5 janvier

Source : délibération (https://exemple.gouv.fr/d_12)

Alice
-- 
Mairie`;

describe("sansMiseEnForme", () => {
  test("un compte rendu perd ses signes et rien d'autre", () => {
    expect(sansMiseEnForme(COMPTE_RENDU)).toBe(LISIBLE);
  });

  test("un second passage ne change plus rien : la reprise d'un appel validé écrit ce que la carte montrait", () => {
    for (const texte of [
      COMPTE_RENDU,
      "**# Titre**",
      "***a***",
      "`**b**`",
      "`\\*a\\*`",
      "**\\# x** y",
    ]) {
      const ecrit = sansMiseEnForme(texte);
      expect(sansMiseEnForme(ecrit)).toBe(ecrit);
    }
  });

  test.each([
    "2*3*4 = 24, snake_case, __init__.py",
    "Prix* hors taxe\n\n* révisable",
    "~30 à ~40 personnes, ~~annulé~~",
    "#3 est réglé, N° 5",
    "> cité\n\nAlice\n---\nMairie",
    "Titre\n=====",
    "```\n**code**\n```",
    "`**kwargs**` et `SELECT *a*`",
    "Voir [doc](https://bon.test/&#x202E;fdp.exe) et ![a&#10;b](https://x.test)",
    "![](https://x.test) ![]()",
    '[doc](https://x.test "à lire")',
    "Voir <https://exemple.fr/a_b> ou https://exemple.fr/c_d_e",
    "Bonjour  \r\nligne\r\n\r\nfin ",
  ])("ce qui n'est pas une mise en forme reste : %j", (texte) => {
    expect(sansMiseEnForme(texte)).toBe(texte);
  });

  test("une adresse n'est jamais cachée par le texte de son lien", () => {
    expect(sansMiseEnForme("[Portail](https://tiers.example/x)")).toBe(
      "Portail (https://tiers.example/x)",
    );
    expect(sansMiseEnForme("![plan](https://tiers.example/p.png)")).toBe(
      "plan (https://tiers.example/p.png)",
    );
    expect(sansMiseEnForme("[bob@a.fr](mailto:bob@a.fr)")).toBe("bob@a.fr");
  });

  test("un tableau ne fait jamais dépasser ce que la carte montre en entier", () => {
    const lignes = (n: number) =>
      Array.from({ length: n }, (_, i) => `| A${i} | É. Durand | 5 mai |`);
    const tableau = (n: number) =>
      ["| Action | Responsable | Échéance |", "|---|---|---|", ...lignes(n)]
        .join("\n")
        .concat("\n\nFin du texte");
    expect(sansMiseEnForme(tableau(2))).toBe(
      "- Action : A0 ; Responsable : É. Durand ; Échéance : 5 mai\n- Action : A1 ; Responsable : É. Durand ; Échéance : 5 mai\n\nFin du texte",
    );
    // Les titres répétés passeraient 2 000 caractères : ils ne sont écrits qu'une fois.
    const long = sansMiseEnForme(tableau(55));
    expect(long).toStartWith(
      "Action ; Responsable ; Échéance\nA0 ; É. Durand ; 5 mai\nA1",
    );
    expect(long).toEndWith("Fin du texte");
    expect(long.length).toBeLessThan(tableau(55).length);
  });

  test("un long titre et des milliers de lignes ne gonflent ni le texte ni le temps", () => {
    for (const texte of [
      `|${"t".repeat(9_900)}|\n|-|\n${"a\n".repeat(5_000)}`,
      `|${"t".repeat(9_900)}|\n|-|\n${"|a\n".repeat(1_900)}`,
      `|${"*a ".repeat(500)}|\n|-|\n${"|a\n".repeat(1_400)}`,
      "_a*".repeat(6_600),
      "[".repeat(19_000),
      `${"- ".repeat(9_900)}a`,
      `${"+ ".repeat(9_900)}***a***`,
      `${"- ".repeat(4_000)}**# a**`,
      "1. ".repeat(6_600),
      `a${"|".repeat(20)}\n${"-|".repeat(20)}\n${"a\n".repeat(9_800)}`,
      `${"[".repeat(990)}a${"](b)".repeat(990)}`,
      `${"\\- ".repeat(6_600)}**b**`,
    ]) {
      const debut = performance.now();
      expect(sansMiseEnForme(texte).length).toBeLessThanOrEqual(texte.length);
      expect(performance.now() - debut).toBeLessThan(1_500);
    }
  });

  test("une adresse nue ne fait perdre ni le texte de sa cellule, ni les signes à retirer", () => {
    expect(
      sansMiseEnForme(
        "| Service | Site |\n|---|---|\n| État civil | Rendez-vous :www.mairie.fr avant le 5 mai |",
      ),
    ).toBe(
      "- Service : État civil ; Site : Rendez-vous :www.mairie.fr avant le 5 mai",
    );
    expect(sansMiseEnForme("## Voir «www.x.fr»\n\n**Site:www.x.fr**")).toBe(
      "Voir «www.x.fr»\n\nSite:www.x.fr",
    );
  });

  test("un tableau sans ligne garde ses titres ; dans une puce, son retrait", () => {
    expect(
      sansMiseEnForme("| Action | Date |\n|---|---|\nAucune action à ce jour."),
    ).toBe("Action ; Date\nAucune action à ce jour.");
    expect(
      sansMiseEnForme("- | a | b |\n  |---|---|\n  | 1 | 2 |\n  | 3 | 4 |"),
    ).toBe("- - a : 1 ; b : 2\n  - a : 3 ; b : 4");
  });

  test("des titres sans barre, ou plus nombreux que les cellules, ne font rien perdre", () => {
    expect(
      sansMiseEnForme(
        "Décisions\n|---|\nLe budget est adopté.\n\nCordialement",
      ),
    ).toBe("Décisions\nLe budget est adopté.\n\nCordialement");
    expect(sansMiseEnForme("| a | b |\n|---|---|\n| 1 |")).toBe(
      "- a : 1 ; b : –",
    );
  });

  test("un trait de tirets n'empêche pas de retirer les signes", () => {
    expect(sansMiseEnForme("**a**\n\n--------------------\n\n**b**")).toBe(
      "a\n\n--------------------\n\nb",
    );
  });

  test("une phrase collée sous un tableau reste une phrase", () => {
    expect(
      sansMiseEnForme("| a | b |\n|---|---|\n| 1 | 2 |\nCordialement"),
    ).toBe("- a : 1 ; b : 2\nCordialement");
  });

  test("un texte que l'analyseur ne supporte pas reste tel quel", () => {
    const profond = `${">".repeat(19_000)}**a**`;
    expect(sansMiseEnForme(profond)).toBe(profond);
    const long = `**a** ${"b".repeat(20_000)}`;
    expect(sansMiseEnForme(long)).toBe(long);
  });
});

describe("avant la carte", () => {
  test("messagerie : l'envoi et le brouillon, le corps seulement", async () => {
    for (const outil of ["send_mail", "create_draft"]) {
      const args = {
        to: ["bob@ministere.example"],
        subject: "Point **2**",
        body: COMPTE_RENDU,
      };
      expect(await avantMessagerie(outil, args)).toEqual({
        args: { ...args, body: LISIBLE },
      });
    }
  });

  test("Microsoft 365 : le brouillon et l'invitation, et Graph reçoit ce texte", async () => {
    const futur = {
      start: "2099-01-05T09:00:00+01:00",
      end: "2099-01-05T10:00:00+01:00",
    };
    const invitation = await avantGraph("create_event", {
      subject: "Suivi",
      ...futur,
      body: COMPTE_RENDU,
    });
    expect(invitation).toMatchObject({ args: { body: LISIBLE } });
    const brouillon = await avantGraph("create_draft", {
      to: ["bob@ministere.example"],
      subject: "CR",
      body: `\\[EXT] ${COMPTE_RENDU}`,
    });
    if (!brouillon || !("args" in brouillon)) throw new Error("rien de changé");
    const recus: string[] = [];
    const vrai = globalThis.fetch;
    globalThis.fetch = (async (_: unknown, init?: RequestInit) => {
      recus.push(String(init?.body));
      return Response.json({ id: "1" }, { status: 201 });
    }) as typeof fetch;
    try {
      await graph(
        { url: "https://graph.microsoft.com/v1.0", token: "factice" },
        "create_draft",
        brouillon.args,
      );
    } finally {
      globalThis.fetch = vrai;
    }
    expect(JSON.parse(recus[0] ?? "{}").body).toEqual({
      contentType: "Text",
      content: `[EXT] ${LISIBLE}`,
    });
  });

  test("les outils disent au modèle que ce champ part en texte brut", async () => {
    const outils = [
      ...(await outilsMessagerie({ url: "" })),
      ...(await outilsGraph({ url: "" })),
    ].filter((outil) =>
      ["send_mail", "create_draft", "create_event"].includes(outil.name),
    );
    expect(outils).toHaveLength(4);
    for (const outil of outils)
      expect(JSON.stringify(outil.inputSchema)).toContain(TEXTE_BRUT);
  });
});
