// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1434) : le texte de recherche d'un document Word, que l'inventaire d'un lot (#1401)
 * fouille avant de dire « à traiter ». Le lecteur isolé le rend sur demande, dans la même lecture :
 * le corps, tous les en-têtes et pieds de page, les commentaires et les notes, texte masqué compris,
 * sans marque, en deux vues (modifications suivies acceptées, ou refusées). Le texte rendu au modèle,
 * lui, ne change pas.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sourceLue } from "../src/documents/copie-modifiee";
import {
  type DecisionInventaire,
  inventaireAvantTraitement,
} from "../src/documents/inventaire-lot";
import {
  createOfficeExtractor,
  extractOfficeText,
  OFFICE_SEARCH_PARTS,
  type OfficeExtractor,
  type OfficeSearchPart,
  type OfficeText,
} from "../src/documents/office-text";
import { MENTION_FICTIVE } from "./fixtures/lot-fictif";
import { type DocxParts, docx, ficheSettings, wp } from "./fixtures/office";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const M = MENTION_FICTIVE;
const DEBUT = M.slice(0, 24);
const FIN = M.slice(24);

/** Un en-tête ou un pied de page, avec sa relation ; `inner: null` annonce une partie absente. */
type Partie = { kind: "header" | "footer"; n: number; inner: string | null };

/** Un document Word ordinaire (paramètres de Word, sans protection), avec ses parties en plus. */
function document(
  body: string,
  parties: Partie[] = [],
  extra: DocxParts = {},
): Uint8Array {
  const racine = (kind: Partie["kind"]) => (kind === "header" ? "hdr" : "ftr");
  return docx(body, {
    settings: ficheSettings(),
    ...extra,
    relationships: parties
      .map(
        (p) =>
          `<Relationship Id="rId${p.kind}${p.n}" Type="${R}/${p.kind}" Target="${p.kind}${p.n}.xml"/>`,
      )
      .join(""),
    overrides: parties
      .map(
        (p) =>
          `<Override PartName="/word/${p.kind}${p.n}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${p.kind}+xml"/>`,
      )
      .join(""),
    files: parties.flatMap((p) =>
      p.inner === null
        ? []
        : [
            {
              name: `word/${p.kind}${p.n}.xml`,
              data: `${XML_HEAD}<w:${racine(p.kind)} xmlns:w="${W}" xmlns:r="${R}">${p.inner}</w:${racine(p.kind)}>`,
            },
          ],
    ),
  });
}

const CORPS = wp("Fiche de suivi du dossier.");

async function lire(
  bytes: Uint8Array,
  extract: OfficeExtractor = extractOfficeText,
) {
  const lu = await extract(bytes, { searchText: true });
  if (!lu.ok) throw new Error(`lecture refusée : ${lu.reason}`);
  return lu.value;
}

/** La décision de l'inventaire pour un seul document, lu par le vrai lecteur (ou `extract`). */
async function decision(
  bytes: Uint8Array,
  extract?: OfficeExtractor,
): Promise<string> {
  const { decisions } = await inventaireAvantTraitement(
    {
      documents: [
        {
          nom: "a.docx",
          source: sourceLue({
            service: "fichiers",
            fichier: "fictif",
            droits: { etat: "modifiable", service: "fichiers" },
            contenu: { ok: true, octets: bytes },
          }),
        },
      ],
      table: [{ document: "a.docx", numero: "DOS-1" }],
      mention: M,
    },
    extract === undefined ? {} : { extract },
  );
  const d: DecisionInventaire | undefined = decisions[0];
  if (d?.statut !== "ecarte") return d?.statut ?? "aucune";
  if (d.lieu === undefined) return d.motif;
  return `${d.motif} (${d.lieu}${d.retiree ? ", retirée" : ""})`;
}

/** Une vue du texte de recherche, d'une partie, ou de toutes les parties à la suite. */
function vue(
  lu: OfficeText,
  laquelle: "accepted" | "original",
  partie?: OfficeSearchPart,
): string {
  const parts = lu.searchText?.parts;
  if (parts === undefined) throw new Error("pas de texte de recherche");
  return (partie === undefined ? OFFICE_SEARCH_PARTS : [partie])
    .map((p) => parts[p][laquelle])
    .join("\n");
}

describe("le texte de recherche d'un document Word (#1434)", () => {
  test("sans la demande, rien ne change : pas de texte de recherche, et le même texte pour le modèle", async () => {
    const bytes = document(CORPS, [{ kind: "footer", n: 1, inner: wp(M) }]);
    const sans = await extractOfficeText(bytes);
    const avec = await extractOfficeText(bytes, { searchText: true });
    if (!sans.ok || !avec.ok) throw new Error("lecture refusée");
    expect(sans.value.searchText).toBeUndefined();
    expect(avec.value.text).toBe(sans.value.text);
    expect(sans.value.text).not.toContain("FEDER-ESSAI");
    expect(vue(avec.value, "accepted", "footer")).toContain(M);
    expect(vue(avec.value, "accepted", "body")).not.toContain("FEDER-ESSAI");
    expect(avec.value.searchText?.complete).toBe(true);
    expect(await decision(bytes)).toBe("mention-deja-presente (pied-de-page)");
  });

  test("une fiche sans la mention, nulle part : complète, et à traiter", async () => {
    const bytes = document(CORPS, [
      { kind: "header", n: 1, inner: wp("Direction fictive") },
      { kind: "footer", n: 1, inner: wp("Page") },
    ]);
    const lu = await lire(bytes);
    expect(lu.searchText?.complete).toBe(true);
    expect(vue(lu, "accepted", "header")).toContain("Direction fictive");
    expect(await decision(bytes)).toBe("a-traiter");
  });

  test("tous les en-têtes sont lus, pas le premier seulement : la mention dans l'en-tête de première page", async () => {
    const bytes = document(CORPS, [
      { kind: "header", n: 1, inner: wp("En-tête ordinaire") },
      { kind: "header", n: 2, inner: wp(M) },
    ]);
    expect(vue(await lire(bytes), "accepted", "header")).toContain(M);
    expect(await decision(bytes)).toBe("mention-deja-presente (en-tete)");
  });

  test("tous les pieds de page sont lus : la mention dans celui d'une deuxième section", async () => {
    const bytes = document(CORPS, [
      { kind: "footer", n: 1, inner: wp("Page") },
      { kind: "footer", n: 2, inner: wp(M) },
    ]);
    expect(vue(await lire(bytes), "original", "footer")).toContain(M);
    expect(await decision(bytes)).toBe("mention-deja-presente (pied-de-page)");
  });

  test("le texte masqué est lu", async () => {
    const bytes = document(
      `${CORPS}<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve">${M}</w:t></w:r></w:p>`,
    );
    const lu = await lire(bytes);
    expect(lu.text).not.toContain("FEDER-ESSAI");
    expect(vue(lu, "accepted", "body")).toContain(M);
    expect(await decision(bytes)).toBe("mention-deja-presente (corps)");
  });

  test("une mention ajoutée en modification suivie, en deux morceaux : lue d'un tenant, dans la vue acceptée seulement", async () => {
    const bytes = document(
      `${CORPS}<w:p><w:ins w:id="1" w:author="A" w:date="2026-12-01T10:00:00Z"><w:r><w:t xml:space="preserve">${DEBUT}</w:t></w:r></w:ins><w:ins w:id="2" w:author="B" w:date="2026-12-02T10:00:00Z"><w:r><w:t xml:space="preserve">${FIN}</w:t></w:r></w:ins></w:p>`,
    );
    const lu = await lire(bytes);
    expect(lu.text).not.toContain(M);
    expect(vue(lu, "accepted", "body")).toContain(M);
    expect(vue(lu, "original")).not.toContain("FEDER-ESSAI");
    expect(await decision(bytes)).toBe("mention-deja-presente (corps)");
  });

  test("une mention qu'une modification suivie retire : dans la vue d'origine seulement, et elle compte", async () => {
    const bytes = document(
      `${CORPS}<w:p><w:del w:id="1" w:author="A" w:date="2026-12-01T10:00:00Z"><w:r><w:delText xml:space="preserve">${M}</w:delText></w:r></w:del></w:p>`,
    );
    const lu = await lire(bytes);
    expect(vue(lu, "original", "body")).toContain(M);
    expect(vue(lu, "accepted")).not.toContain("FEDER-ESSAI");
    expect(await decision(bytes)).toBe(
      "mention-deja-presente (corps, retirée)",
    );
  });

  test("une mention qu'une modification suivie retire d'un pied de page : vue d'origine seulement, et le bilan le dit", async () => {
    const bytes = document(CORPS, [
      {
        kind: "footer",
        n: 1,
        inner: `<w:p><w:del w:id="1" w:author="A" w:date="2026-12-01T10:00:00Z"><w:r><w:delText xml:space="preserve">${M}</w:delText></w:r></w:del></w:p>`,
      },
    ]);
    const lu = await lire(bytes);
    // Le texte lu pour le modèle ne la contient pas : seule la vue d'origine du pied de page la voit.
    expect(lu.text).not.toContain("FEDER-ESSAI");
    expect(vue(lu, "original", "footer")).toContain(M);
    expect(vue(lu, "accepted")).not.toContain("FEDER-ESSAI");
    expect(await decision(bytes)).toBe(
      "mention-deja-presente (pied-de-page, retirée)",
    );
    const { decisions } = await inventaireAvantTraitement({
      documents: [
        {
          nom: "a.docx",
          source: sourceLue({
            service: "fichiers",
            fichier: "fictif",
            droits: { etat: "modifiable", service: "fichiers" },
            contenu: { ok: true, octets: bytes },
          }),
        },
      ],
      table: [{ document: "a.docx", numero: "DOS-1" }],
      mention: M,
    });
    expect(decisions[0]).toMatchObject({
      texte:
        "Écarté : la mention figure déjà dans ce document (dans un pied de page, mais dans une modification suivie qui la retire, pas encore acceptée). Rien n'y est ajouté.",
    });
  });

  test("une tabulation d'alignement (w:ptab) vaut une espace, comme une tabulation", async () => {
    const coupe = M.indexOf(" par ");
    const bytes = document(CORPS, [
      {
        kind: "footer",
        n: 1,
        inner: `<w:p><w:r><w:t xml:space="preserve">${M.slice(0, coupe)}</w:t></w:r><w:r><w:ptab w:relativeTo="margin" w:alignment="center" w:leader="none"/></w:r><w:r><w:t xml:space="preserve">${M.slice(coupe + 1)}</w:t></w:r></w:p>`,
      },
    ]);
    expect(await decision(bytes)).toBe("mention-deja-presente (pied-de-page)");
  });

  test("une mention coupée par la marque d'un commentaire, ou par l'appel d'une note : lue d'un tenant", async () => {
    const commentaire = document(
      `${CORPS}<w:p><w:r><w:t xml:space="preserve">${DEBUT}</w:t></w:r><w:commentRangeStart w:id="0"/><w:r><w:t xml:space="preserve">${FIN}</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
      [],
      {
        comments: `<w:comment w:id="0" w:author="A">${wp("À relire")}</w:comment>`,
      },
    );
    const note = document(
      `${CORPS}<w:p><w:r><w:t xml:space="preserve">${DEBUT}</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:t xml:space="preserve">${FIN}</w:t></w:r></w:p>`,
      [],
      { footnotes: `<w:footnote w:id="1">${wp("Source.")}</w:footnote>` },
    );
    for (const bytes of [commentaire, note]) {
      const lu = await lire(bytes);
      expect(lu.text).not.toContain(M);
      expect(vue(lu, "accepted", "body")).toContain(M);
      expect(await decision(bytes)).toBe("mention-deja-presente (corps)");
    }
  });

  test("un en-tête annoncé mais absent : le texte est incomplet, et l'absence de la mention n'est pas prouvée", async () => {
    const bytes = document(CORPS, [{ kind: "header", n: 1, inner: null }]);
    const lu = await lire(bytes);
    expect(lu.truncated).toBe(false);
    expect(lu.searchText?.complete).toBe(false);
    expect(await decision(bytes)).toBe("mention-non-verifiable");
  });

  test("un texte de recherche plus long que la limite : coupé, incomplet, et la mention n'est pas dite absente", async () => {
    const extract = createOfficeExtractor({ maxCharacters: 400 });
    const bytes = document(CORPS, [
      { kind: "header", n: 1, inner: wp("Direction fictive. ".repeat(40)) },
    ]);
    const lu = await lire(bytes, extract);
    expect(lu.truncated).toBe(false);
    expect(lu.searchText?.complete).toBe(false);
    expect(vue(lu, "accepted").length).toBeLessThanOrEqual(400 + 4);
    expect(vue(lu, "original").length).toBeLessThanOrEqual(400 + 4);
    expect(await decision(bytes, extract)).toBe("mention-non-verifiable");
  });

  test("une partie qui dépasse la borne de décompression : le texte de recherche est incomplet, la lecture du document reste valable", async () => {
    // Un corps lourd en XML et sans texte : lu une fois pour le modèle, il tient dans la borne ;
    // relu pour la recherche, il la dépasse.
    const vide =
      '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:p>';
    const bytes = document(`${CORPS}${vide.repeat(3_000)}`);
    const extract = createOfficeExtractor({ maxTotalBytes: 400_000 });
    const sans = await extract(bytes);
    expect(sans.ok).toBe(true);
    const lu = await lire(bytes, extract);
    expect(lu.truncated).toBe(false);
    expect(lu.restriction).toEqual({ state: "none" });
    expect(lu.searchText?.complete).toBe(false);
    expect(await decision(bytes, extract)).toBe("mention-non-verifiable");
  });

  test("le contenu de repli d'une zone de texte (mc:Fallback) n'est pas lu deux fois", async () => {
    const zone = (texte: string) =>
      `<w:txbxContent>${wp(texte)}</w:txbxContent>`;
    const bytes = document(
      `${CORPS}<w:p><w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="wps">${zone("Zone unique")}</mc:Choice><mc:Fallback>${zone("Zone unique")}</mc:Fallback></mc:AlternateContent></w:r></w:p>`,
    );
    const corps = vue(await lire(bytes), "accepted", "body");
    expect(corps.split("Zone unique").length - 1).toBe(1);
  });

  test("le lieu dit est la première partie qui porte la mention : un commentaire, une note", async () => {
    const commentaire = document(CORPS, [], {
      comments: `<w:comment w:id="0" w:author="A">${wp(M)}</w:comment>`,
    });
    const note = document(CORPS, [], {
      endnotes: `<w:endnote w:id="1">${wp(M)}</w:endnote>`,
    });
    const basDePage = document(CORPS, [], {
      footnotes: `<w:footnote w:id="1">${wp(M)}</w:footnote>`,
    });
    expect(await decision(commentaire)).toBe(
      "mention-deja-presente (commentaire)",
    );
    expect(await decision(note)).toBe("mention-deja-presente (note)");
    expect(await decision(basDePage)).toBe("mention-deja-presente (note)");
  });
});

describe("ce que le serveur croit de l'enfant, pour le texte de recherche (#1434)", () => {
  const menteur = createOfficeExtractor(
    { maxCharacters: 1_000 },
    join(import.meta.dir, "fixtures", "office-children", "liar.ts"),
  );
  const mensonge = (lie: string) =>
    new TextEncoder().encode(`PK\u0003\u0004lie:${lie}`);

  test("demandé, puis absent, trop long ou mal typé : la lecture échoue", async () => {
    for (const lie of [
      "searchTextMissing",
      "searchTextLong",
      "searchTextLongOriginal",
      "searchTextType",
      "searchTextPartMissing",
    ])
      expect({
        lie,
        lu: await menteur(mensonge(lie), { searchText: true }),
      }).toEqual({ lie, lu: { ok: false, reason: "failed" } });
  });

  test("demandé et bien formé : repris tel quel ; non demandé : jamais repris", async () => {
    const demande = await menteur(mensonge("searchTextGood"), {
      searchText: true,
    });
    expect(demande.ok && demande.value.searchText).toEqual({
      complete: true,
      parts: {
        body: { accepted: "a", original: "o" },
        header: { accepted: "", original: "" },
        footer: { accepted: "", original: "" },
        comments: { accepted: "", original: "" },
        notes: { accepted: "", original: "" },
      },
    });
    const sans = await menteur(mensonge("searchTextGood"));
    expect(sans.ok).toBe(true);
    expect(sans.ok && sans.value.searchText).toBeUndefined();
    // Et sans la demande, un enfant qui n'en rend pas n'est pas en faute.
    expect((await menteur(mensonge("searchTextMissing"))).ok).toBe(true);
  });
});
