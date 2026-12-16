// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { entreGuillemets } from "../src/documents/pdf-text";
import {
  brouillonSansEchappement,
  citationMarkdown,
  markdownAutolink,
  markdownBlockStart,
  markdownCode,
  markdownLine,
  markdownLinkDestination,
  markdownLinkText,
  markdownLinkTitle,
  markdownText,
  sansEchappementMarkdown,
} from "../src/plugins/markdown-link";
import {
  compteDe,
  lectureDe,
  liensDe,
  liensLitteraux,
  liensWeb,
  NOEUDS_INTERDITS,
  PIEGE,
  PIEGES_DE_LIEN,
} from "./support/liens-markdown";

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

  test("une barre oblique, un accent grave, un chevron, des crochets et une esperluette reçoivent une barre oblique ; le reste passe tel quel", () => {
    // `&` depuis #346 : une entité dans le texte d'un lien s'afficherait décodée.
    expect(markdownLinkText("a\\b`c<d>e[f]g(h)*i_j&k")).toBe(
      "a\\\\b\\`c\\<d>e\\[f\\]g(h)*i_j\\&k",
    );
    expect(markdownLinkText("Budget 2027 révisé")).toBe("Budget 2027 révisé");
  });

  test("une entité dans le texte du lien s'affiche telle quelle, et non décodée (#346)", () => {
    // Le piège est armé : sans échappement, l'écran décode `&#x202E;` en U+202E, que le modèle ne lit pas.
    expect(liensWeb(ligne("Facture &#x202E;fdp.exe", ""))).toEqual([
      { url: ADRESSE, texte: "Facture \u202Efdp.exe" },
    ]);
    expect(
      liensWeb(ligne(markdownLinkText("Facture &#x202E;fdp.exe"), "")),
    ).toEqual([{ url: ADRESSE, texte: "Facture &#x202E;fdp.exe" }]);
  });
});

/**
 * #346, point 1 : un champ court écrit par un tiers, hors du texte d'un lien (un nom, un lieu, un
 * aperçu, un sujet sans lien), n'écrit que du texte. Chaque piège tente d'écrire un lien, une image,
 * une balise, une entité ou une zone de code, au milieu d'une ligne que le connecteur écrit.
 */
const PIEGES_COURTS: Record<string, { texte: string; suite: string }> = {
  lien: { texte: `Voir [ici](${PIEGE}/lien)`, suite: "" },
  image: { texte: `Logo ![pixel](${PIEGE}/pixel.png)`, suite: "" },
  automatique: { texte: `Écrire <${PIEGE}/automatique>`, suite: "" },
  balise: { texte: `Salle <img src="${PIEGE}/balise.png">`, suite: "" },
  entite: { texte: "facture&#x202E;fdp.exe", suite: "" },
  code: { texte: "Rapport `", suite: "` fin" },
  barre: { texte: `\\[ici](${PIEGE}/barre)`, suite: "" },
  reference: { texte: "Voir [ici][x]", suite: `[x]: ${PIEGE}/reference` },
};

/** Une ligne de liste comme celles des connecteurs : deux champs écrits par le tiers. */
const ligneDeChamps = (champ: string, suite: string) =>
  `- from ${champ} · at ${suite} · id: AAMk-1=`;

describe("markdownText : un champ court d'un tiers n'écrit que du texte (#346)", () => {
  test("le piège est armé : brut, chaque champ écrit un lien, une image, une balise, un code ou une entité décodée", () => {
    for (const [nom, piege] of Object.entries(PIEGES_COURTS)) {
      if (nom === "reference") continue; // une définition demande sa propre ligne : voir plus bas.
      const brut = ligneDeChamps(piege.texte, piege.suite);
      const { types, texte } = lectureDe(brut);
      const ecrit =
        liensDe(brut).length > 0 ||
        NOEUDS_INTERDITS.some((type) => types.has(type)) ||
        texte !== `from ${piege.texte} · at ${piege.suite} · id: AAMk-1=`;
      expect({ nom, ecrit }).toEqual({ nom, ecrit: true });
    }
  });

  test("échappé, chaque champ s'affiche tel que le tiers l'a écrit : aucun lien, aucune image, aucune balise, aucun code", () => {
    for (const [nom, piege] of Object.entries(PIEGES_COURTS)) {
      const echappe = ligneDeChamps(
        markdownText(piege.texte),
        markdownText(piege.suite),
      );
      const { types, texte } = lectureDe(echappe);
      expect({
        nom,
        liens: liensDe(echappe),
        interdits: NOEUDS_INTERDITS.filter((type) => types.has(type)),
        texte,
      }).toEqual({
        nom,
        liens: [],
        interdits: [],
        texte: `from ${piege.texte} · at ${piege.suite} · id: AAMk-1=`,
      });
    }
  });

  test("une définition de référence écrite sur sa propre ligne ne fait pas de lien du texte échappé", () => {
    const { texte, suite } = PIEGES_COURTS.reference ?? {
      texte: "",
      suite: "",
    };
    // Le piège est armé : brut, la référence `[ici][x]` mène à l'adresse de la définition.
    expect(liensDe(`- from ${texte}\n\n${suite}`)).toEqual([]);
    expect(
      lectureDe(`- from ${texte}\n\n${suite}`).types.has("linkReference"),
    ).toBe(true);
    expect(
      lectureDe(`- from ${markdownText(texte)}\n\n${suite}`).types.has(
        "linkReference",
      ),
    ).toBe(false);
  });

  test("un champ ordinaire : ce qui change pour le modèle et à l'écran", () => {
    const ordinaire =
      "Réunion « budget » (v2) [brouillon] *urgent* rapport_final_v2 👍🏽 ❤️ 🇫🇷 R&D <équipe> `code` 100 % – ok";
    // Le modèle lit une barre oblique devant `[`, `]`, `&`, `<` et chaque accent grave ; rien d'autre
    // ne change : accents, emoji, parenthèses, `*` et `_` passent tels quels.
    expect(markdownText(ordinaire)).toBe(
      "Réunion « budget » (v2) \\[brouillon\\] *urgent* rapport_final_v2 👍🏽 ❤️ 🇫🇷 R\\&D \\<équipe> \\`code\\` 100 % – ok",
    );
    // À l'écran, le texte du tiers, les accents graves compris ; `*urgent*` reste en italique.
    const apres = lectureDe(`- from ${markdownText(ordinaire)}`);
    expect(apres.texte).toBe(`from ${ordinaire.replace("*urgent*", "urgent")}`);
    expect(apres.types.has("emphasis")).toBe(true);
    expect(apres.types.has("inlineCode")).toBe(false);
    // Avant #346, le même champ brut : `code` s'affichait comme du code, sans ses accents graves.
    const avant = lectureDe(`- from ${ordinaire}`);
    expect(avant.types.has("inlineCode")).toBe(true);
    expect(avant.texte).not.toContain("`");
  });
});

describe("markdownLine : un champ qui ouvre une ligne ne fait pas de bloc (#346)", () => {
  /** Chaque début de bloc, et le nœud qu'il ferait sous le lien d'un message (une ligne d'aperçu). */
  const BLOCS: [string, string][] = [
    ["# Urgent", "heading"],
    ["### Urgent", "heading"],
    ["> cité", "blockquote"],
    ["- liste", "list"],
    ["+ liste", "list"],
    ["* liste", "list"],
    ["1. liste", "list"],
    ["1) liste", "list"],
    ["---", "heading"],
    ["===", "heading"],
    ["***", "thematicBreak"],
    ["___", "thematicBreak"],
    ["~~~", "code"],
    ["```", "code"],
  ];
  /** Le contenu d'un message de liste, puis une ligne d'aperçu, comme Microsoft 365 les écrit. */
  const sousUnMessage = (apercu: string) =>
    `- [Sujet](https://outlook.example.test/mail/1) · from <bob@ministere.test>\n  ${apercu}`;
  /** Le bloc est-il fait ? Pour une liste : une de plus que celle du message lui-même. */
  const fait = (markdown: string, bloc: string) =>
    bloc === "list"
      ? compteDe(markdown, "list") > 1
      : lectureDe(markdown).types.has(bloc);

  test("le piège est armé : brut, chaque début de ligne fait un bloc", () => {
    for (const [debut, bloc] of BLOCS) {
      expect({ debut, fait: fait(sousUnMessage(debut), bloc) }).toEqual({
        debut,
        fait: true,
      });
    }
  });

  test("échappé, il reste une ligne de texte, telle que le tiers l'a écrite", () => {
    for (const [debut, bloc] of BLOCS) {
      const echappe = sousUnMessage(markdownLine(debut));
      expect({
        debut,
        bloc: fait(echappe, bloc),
        texte: lectureDe(echappe).texte.endsWith(debut),
      }).toEqual({ debut, bloc: false, texte: true });
    }
  });

  /**
   * Les tableaux de GFM, que l'interface lit (revue de la PR 366). Sous un sujet sans lien qui porte
   * `a | b`, une ligne d'aperçu faite de séparateurs fait de la ligne du sujet l'en-tête d'un tableau.
   * Une ligne de séparateurs commence par `|`, `:` ou `-` (après des espaces) : `markdownLine` les
   * échappe tous trois.
   */
  const SEPARATEURS = ["|---|---|", ":-- | :--", "| - | - |", "  |---|---|"];
  const sousUnSujet = (apercu: string) =>
    `- a | b · from <bob@ministere.test>\n  ${apercu}`;

  test("GFM : brute, une ligne de séparateurs sous un sujet à `|` fait un tableau ; échappée, elle reste une ligne", () => {
    for (const separateurs of SEPARATEURS) {
      const brut = sousUnSujet(separateurs);
      const echappe = sousUnSujet(markdownLine(separateurs));
      expect({
        separateurs,
        brut: lectureDe(brut).types.has("table"),
        echappe: lectureDe(echappe).types.has("table"),
        texte: lectureDe(echappe).texte.endsWith(separateurs.trim()),
      }).toEqual({ separateurs, brut: true, echappe: false, texte: true });
    }
    expect(markdownLine("|---|---|")).toBe("\\|---|---|");
    expect(markdownLine(":-- | :--")).toBe("\\:-- | :--");
  });

  test("GFM : une adresse écrite en clair est un lien littéral, que l'interface montre en texte (#367, point 1)", () => {
    const champ = markdownText(`voir ${PIEGE}/clair et <${PIEGE}/chevrons>`);
    expect(liensDe(`- ${champ}`)).toEqual([]);
    expect(liensLitteraux(`- ${champ}`)).toEqual([
      { url: `${PIEGE}/clair`, texte: `${PIEGE}/clair` },
      // Le `<` échappé ne fait plus de lien automatique ; GFM garde le `>` final dans l'adresse.
      { url: `${PIEGE}/chevrons>`, texte: `${PIEGE}/chevrons>` },
    ]);
  });

  test("GFM : une barre oblique ou une entité n'empêchent pas le lien littéral ; c'est pourquoi l'interface l'écarte, et non le serveur (#367, point 1)", () => {
    // GFM lit les adresses nues dans le texte déjà lu, barres obliques et entités retirées.
    for (const [ecrit, url] of [
      ["https\\://evil.example.test/a", "https://evil.example.test/a"],
      ["www\\.evil.example.test", "http://www.evil.example.test"],
      ["chef\\@evil.example.test", "mailto:chef@evil.example.test"],
      ["https&#58;//evil.example.test/b", "https://evil.example.test/b"],
    ] as const) {
      expect({ ecrit, liens: liensLitteraux(`- ${ecrit}`) }).toEqual({
        ecrit,
        liens: [{ url, texte: url.replace(/^(mailto:|http:\/\/)/, "") }],
      });
      expect(liensDe(`- ${ecrit}`)).toEqual([]);
    }
  });

  test("seul le début de la ligne change, et un champ au milieu d'une ligne n'en reçoit rien de plus", () => {
    expect(markdownLine("# Urgent # 2")).toBe("\\# Urgent # 2");
    expect(markdownLine("1. Budget 2. Annexe")).toBe("1\\. Budget 2. Annexe");
    expect(markdownLine("Budget - 2027")).toBe("Budget - 2027");
    expect(markdownText("# Urgent")).toBe("# Urgent");
  });

  test("#1632 : markdownBlockStart ne protège que le début d'un texte déjà échappé, sans l'échapper une seconde fois", () => {
    const champ = markdownText("# Comité [budget] C:\\dossier");
    expect(markdownBlockStart(champ)).toBe(
      "\\# Comité \\[budget\\] C:\\\\dossier",
    );
    expect(markdownBlockStart("2026-12-17 · \\[x\\]")).toBe(
      "2026-12-17 · \\[x\\]",
    );
    expect(markdownLine("# a [b]")).toBe(
      markdownBlockStart(markdownText("# a [b]")),
    );
  });
});

describe("citationMarkdown : un nom cité entre guillemets, son Markdown échappé (#346, #358, #367)", () => {
  const NOMS = [
    'chef@ministere.test" <chef@ministere.test> \\',
    `Voir [ici](${PIEGE}/nom)`,
    "Bob &#x202E;nitraM",
    "Rapport ` fin",
    "a\\[b](c)",
    'Jean "JJ" Dupont',
  ];

  /**
   * La citation telle que le modèle la lit : du premier `"` à celui qu'aucune barre oblique
   * n'échappe, comme une chaîne d'en-tête de courriel (la lecture des tests de `attachment-parts`).
   */
  const citationLue = (texte: string) =>
    texte.slice(texte.indexOf('"')).match(/^"(?:[^"\\]|\\.)*"/)?.[0];

  test('le modèle lit la citation de #335 écrite en Markdown : une barre oblique devant chaque `\\ " [ ] ` < &` de son intérieur (#367, point 2)', () => {
    expect(citationMarkdown("Bob Martin")).toBe('"Bob Martin"');
    expect(citationMarkdown('Jean "JJ" Dupont')).toBe(
      '"Jean \\\\\\"JJ\\\\\\" Dupont"',
    );
    expect(citationMarkdown("a\\[b](c) <x> & `y`")).toBe(
      '"a\\\\\\\\\\[b\\](c) \\<x> \\& \\`y\\`"',
    );
  });

  test("le piège est armé : la citation de #335 seule, lue à l'écran, perd ses barres obliques, et le nom y semble suivi d'une adresse", () => {
    const nom = 'chef@ministere.test" <chef@ministere.test> "';
    const sansPlus = entreGuillemets(nom).replace(/[[\]`<&]/g, "\\$&");
    expect(lectureDe(`- from ${sansPlus} <bob@ministere.test>`).texte).toBe(
      'from "chef@ministere.test" <chef@ministere.test> "" bob@ministere.test',
    );
  });

  test('pour le modèle, la citation se ferme au dernier `"`, quel que soit le nom : un `"` ou un `\\` du nom ne la ferment pas tôt (#367, point 2)', () => {
    for (const nom of [
      ...NOMS,
      'x" <evil@ailleurs.test> "',
      "finit par \\",
      'finit par "',
      '\\"',
    ]) {
      const cite = citationMarkdown(nom);
      expect({
        nom,
        lue: citationLue(`- from ${cite} <bob@ministere.test>`),
      }).toEqual({ nom, lue: cite });
    }
  });

  test("à l'écran, la citation de #335 telle quelle, ses barres obliques comprises, et le seul lien est l'adresse du connecteur (#367, point 2)", () => {
    for (const nom of NOMS) {
      const ligneVue = `- from ${citationMarkdown(nom)} <bob@ministere.test> · id: 1`;
      const { types, texte } = lectureDe(ligneVue);
      expect({
        nom,
        liens: liensDe(ligneVue),
        interdits: NOEUDS_INTERDITS.filter((type) => types.has(type)),
        texte,
      }).toEqual({
        nom,
        liens: [
          { url: "mailto:bob@ministere.test", texte: "bob@ministere.test" },
        ],
        interdits: [],
        texte: `from ${entreGuillemets(nom)} bob@ministere.test · id: 1`,
      });
    }
  });

  test("l'ordre compte : échappé avant la citation, un `\\` du nom rouvrirait un lien", () => {
    const nom = `a\\[ici](${PIEGE}/ordre)`;
    const aLEnvers = `"${markdownLinkText(nom).replace(/["\\]/g, "\\$&")}"`;
    expect(liensDe(`- from ${aLEnvers}`).map((lien) => lien.url)).toEqual([
      `${PIEGE}/ordre`,
    ]);
    expect(liensDe(`- from ${citationMarkdown(nom)}`)).toEqual([]);
  });
});

describe("markdownLinkTitle : le titre d'un lien sur une ligne, sans caractère invisible (#346, points 2 et 7)", () => {
  test("toute fin de ligne devient une espace, NEL, U+2028 et U+2029 compris, et les caractères invisibles partent", () => {
    expect(
      markdownLinkTitle(
        "Budget\r\nA\u0085B\u2028C\u2029D\u202E\u{E0041}\u200B [v2]",
      ),
    ).toBe("Budget A B C D \\[v2\\]");
    expect(markdownLinkTitle("\u{E0041}\u202E")).toBe("(untitled)");
  });
});

describe("sansEchappementMarkdown : un champ échappé que le modèle recopie dans un brouillon (#367, point 6)", () => {
  const CHAMPS = [
    "[Urgent] Budget R&D <équipe> `code`",
    "# 1. Budget [v2](https://evil.example.test/sujet)",
    "1. Ordre du jour",
    "2) Suite",
    "- note",
    "> citation",
    "| a | b |",
    ": définition",
    "Réunion « budget » (v2) *urgent* rapport_final_v2 👍🏽 100 % – ok",
  ];

  test("recopié n'importe où dans une ligne, chaque champ redevient celui que le tiers a écrit", () => {
    for (const champ of CHAMPS) {
      for (const echappe of [markdownLine(champ), markdownText(champ)]) {
        expect({
          champ,
          sujet: sansEchappementMarkdown(`Re: ${echappe}`),
          corps: sansEchappementMarkdown(
            `Bonjour,\n${echappe}\n« ${echappe} »`,
          ),
        }).toEqual({
          champ,
          sujet: `Re: ${champ}`,
          corps: `Bonjour,\n${champ}\n« ${champ} »`,
        });
      }
    }
  });

  test("ce qui reste : `\\\\` lu par paire, même devant `[` ou `<`, une barre collée à ce qui précède, une barre devant un autre caractère", () => {
    for (const texte of [
      "\\\\serveur\\partage\\_archives",
      "\\\\[x] et \\\\< et \\\\` et \\\\&",
      "C:\\_archives\\-old\\#1",
      "C:\\projet\\v1\\.git",
      'a\\b, \\n, \\d+\\.\\d+, 50\\%, \\"cité\\"',
      "Bonjour, rien à retirer.",
    ])
      expect(sansEchappementMarkdown(texte)).toBe(texte);
  });

  test("une barre oblique d'un tiers, recopiée, reste doublée : `\\\\` n'est pas réduit", () => {
    expect(markdownText("a\\b [c]")).toBe("a\\\\b \\[c\\]");
    expect(sansEchappementMarkdown(markdownText("a\\b [c]"))).toBe(
      "a\\\\b [c]",
    );
    // `a\[b` du tiers : l'échappement écrit `a\\\[b`, qui revient en `a\\[b`, et non en `a[b`.
    expect(markdownText("a\\[b")).toBe("a\\\\\\[b");
    expect(sansEchappementMarkdown(markdownText("a\\[b"))).toBe("a\\\\[b");
  });

  /*
   * Revue de la PR 384 : ce que le modèle écrit lui-même et qu'un brouillon perd, mesuré. C'est la
   * règle, dite dans le guide : la carte le montre avant que la personne valide (`readBeforeApproval`).
   */
  test("ce qu'un brouillon perd : toute barre seule devant `[ ] ` < &`, et devant un marqueur de bloc après une espace", () => {
    const perdus: [string, string][] = [
      ["C:\\Users\\<votre nom>\\Documents", "C:\\Users<votre nom>\\Documents"],
      [
        "\\\\serveur\\partage\\[Service]\\2026",
        "\\\\serveur\\partage[Service]\\2026",
      ],
      ["^\\[0-9\\]+$", "^[0-9]+$"],
      ["\\[ x^2 \\]", "[ x^2 ]"],
      ["\\`date\\`", "`date`"],
      ["echo a \\&\\& b", "echo a && b"],
      ["voir \\_archives", "voir _archives"],
      ["a \\| b", "a | b"],
      ["\\\\\\[x]", "\\\\[x]"],
    ];
    for (const [ecrit, brouillon] of perdus)
      expect({ ecrit, brouillon: sansEchappementMarkdown(ecrit) }).toEqual({
        ecrit,
        brouillon,
      });
  });

  test("appliquée deux fois, elle ne change rien de plus (la reprise d'un appel validé repasse par elle)", () => {
    // Tous les textes de cinq caractères au plus sur un alphabet qui porte chaque cas de la règle.
    const ALPHABET = ["\\", "[", "<", "#", "_", "1", ".", " ", "\n", "a"];
    let textes = [""];
    let vus = 0;
    for (let longueur = 1; longueur <= 5; longueur += 1) {
      textes = textes.flatMap((debut) => ALPHABET.map((c) => debut + c));
      for (const texte of textes) {
        const une = sansEchappementMarkdown(texte);
        if (sansEchappementMarkdown(une) !== une)
          throw new Error(`pas idempotente sur ${JSON.stringify(texte)}`);
        vus += 1;
      }
    }
    expect(vus).toBe(111_110);
    for (const texte of [
      "\\\\[x]",
      "\\\\<",
      "\\\\\\[x]",
      "C:\\Users\\<nom>",
      "\\# 1. Budget \\[v2\\]",
      "1\\. un\n2\\) deux",
    ]) {
      const une = sansEchappementMarkdown(texte);
      expect(sansEchappementMarkdown(une)).toBe(une);
    }
  });

  test("brouillonSansEchappement : le sujet et le corps seulement, et null quand rien ne change", () => {
    expect(
      brouillonSansEchappement({
        to: ["\\[a\\]@x.test"],
        subject: "Re: \\[EXT\\] Budget",
        body: "R\\&D",
        replyToMessageId: "A\\[1",
      }),
    ).toEqual({
      to: ["\\[a\\]@x.test"],
      subject: "Re: [EXT] Budget",
      body: "R&D",
      replyToMessageId: "A\\[1",
    });
    expect(
      brouillonSansEchappement({ subject: "Point", body: "\\\\serveur" }),
    ).toBeNull();
    expect(brouillonSansEchappement({ subject: 3, body: null })).toBeNull();
  });
});

describe("markdownCode et markdownAutolink (#367, points 1 et 5)", () => {
  test("markdownCode : une seule zone de code, qui montre le texte tel quel, quels que soient ses accents graves et ses espaces", () => {
    for (const texte of [
      '{"a":"![x](https://evil.example.test/p.png) <img src=x> &#x202E; https://evil.example.test"}',
      "`début",
      "fin`",
      " deux bords ",
      "a ``` b `` c",
    ]) {
      const ligne = `- id 1: ${markdownCode(texte)}`;
      expect({
        texte,
        zones: compteDe(ligne, "inlineCode"),
        vu: lectureDe(ligne).texte,
        liens: [...liensDe(ligne), ...liensLitteraux(ligne)],
      }).toEqual({ texte, zones: 1, vu: `id 1: ${texte}`, liens: [] });
    }
  });

  test("markdownAutolink : un lien entre `<…>` vers l'adresse exacte, en https seulement", () => {
    const adresse = "https://outlook.example.test/mail/AAMk-1=?a=1&b=2";
    expect(markdownAutolink(adresse)).toBe(`<${adresse}>`);
    expect(liensDe(`Draft saved: ${markdownAutolink(adresse)}`)).toEqual([
      { url: adresse, texte: adresse },
    ]);
    expect(markdownAutolink(`https://x.example.test/a b>c<d`)).toBe(
      "<https://x.example.test/a%20b%3Ec%3Cd>",
    );
    expect(markdownAutolink("http://x.example.test/")).toBeNull();
    expect(markdownAutolink(undefined)).toBeNull();
  });
});

describe("markdownLinkDestination : l'adresse d'un lien qui porte le nom d'un fichier (#346, point 6)", () => {
  const SHAREPOINT = "https://contoso.sharepoint.example.test/Documents";

  test("le piège est armé : une parenthèse du nom ferme le lien, et la suite du nom en écrit un autre", () => {
    const adresse = `${SHAREPOINT}/a)%20[x](${PIEGE}/destination`;
    expect(liensWeb(`- [a\\) \\[x\\](…](${adresse})`)).toContainEqual({
      url: `${PIEGE}/destination`,
      texte: "x",
    });
  });

  test("encodée, l'adresse reste entière : un seul lien, vers le fichier", () => {
    const adresse = `${SHAREPOINT}/a)%20[x](${PIEGE}/destination`;
    const sure = markdownLinkDestination(adresse);
    expect(sure).toBe(
      `${SHAREPOINT}/a%29%20%5Bx%5D%28https://evil.example.test/destination`,
    );
    expect(liensWeb(`- [a](${sure}) · id: 1`)).toEqual([
      { url: sure ?? "", texte: "a" },
    ]);
  });

  test("une adresse ordinaire ne change pas ; une adresse qui n'est pas en https n'est pas un lien", () => {
    expect(markdownLinkDestination(`${SHAREPOINT}/Budget%202027.docx`)).toBe(
      `${SHAREPOINT}/Budget%202027.docx`,
    );
    expect(markdownLinkDestination("http://sharepoint.example.test/a")).toBe(
      null,
    );
    expect(markdownLinkDestination("javascript:alert(1)")).toBe(null);
    expect(markdownLinkDestination("pas une adresse")).toBe(null);
    expect(markdownLinkDestination(undefined)).toBe(null);
  });
});
