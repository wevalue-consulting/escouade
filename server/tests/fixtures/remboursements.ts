// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { writeFileSync } from "node:fs";
import { xlsx, xrow } from "./office";

// Jeu fictif de docs/guide/remboursements-grist.md. Le premier montant est
// du texte. Les autres sont des nombres, y compris le zéro.
function ligne(n: number, ...valeurs: (string | number)[]) {
  return xrow(
    n,
    valeurs
      .map((v, i) => {
        const ref = `r="${"BCDEF"[i]}${n}"`;
        if (typeof v === "number") return `<c ${ref}><v>${v}</v></c>`;
        if (i === 2 && n > 5)
          return `<c ${ref} s="1" t="d"><v>${v}T00:00:00.000Z</v></c>`;
        return `<c ${ref} t="inlineStr"><is><t>${v}</t></is></c>`;
      })
      .join(""),
  );
}

export function remboursements() {
  const titres = ligne(
    5,
    "Dossier",
    "Antenne",
    "Date du dépôt",
    "Montant (€)",
    "Observation",
  );
  const cols = [16, 14, 14, 13, 15]
    .map(
      (width, i) =>
        `<col min="${i + 2}" max="${i + 2}" width="${width}" customWidth="1"/>`,
    )
    .join("");
  return xlsx(
    [
      {
        name: "Dépôts",
        cols,
        merges: ["B2:F2"],
        rows: [
          ligne(2, "Demandes de remboursement 2026"),
          ligne(3, "Dépôts"),
          titres,
          ligne(
            6,
            "0012",
            "Églantine",
            "2026-03-04",
            "1 234,50",
            "Pièce reçue",
          ),
          ligne(7, "0007", "Île Verte", "2026-05-17", 35.25),
          ligne(8, "0100", "Côte d’Or", "2026-06-30", 0, "Sans frais"),
          ligne(9, "0024", "Saint-Éloi", "2026-11-02", 9.95, "À vérifier"),
          xrow(
            10,
            '<c r="B10" t="inlineStr"><is><t>Dossiers reçus</t></is></c><c r="C10"><f>COUNTA(B6:B9)</f><v>4</v></c>',
          ),
        ].join(""),
      },
      {
        name: "Archives",
        cols,
        rows: [
          ligne(2, "Demandes de 2025"),
          ligne(3, "Archives"),
          titres,
          ligne(6, "0012", "Églantine", "2025-03-04", 900, "Clôturé"),
        ].join(""),
      },
    ],
    {
      styles: [
        '<fonts count="1"><font><sz val="10"/><name val="Calibri"/></font></fonts>',
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
        '<borders count="1"><border/></borders>',
        '<cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs>',
        '<cellXfs count="2"><xf xfId="0" numFmtId="0"/><xf xfId="0" numFmtId="14" applyNumberFormat="1"/></cellXfs>',
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
      ].join(""),
      overrides:
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        [1, 2]
          .map(
            (n) =>
              `<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join(""),
    },
  );
}

if (import.meta.main) {
  const chemin = process.argv[2];
  if (!chemin?.endsWith(".xlsx"))
    throw new Error("Indiquez le nom d’un nouveau fichier .xlsx.");
  writeFileSync(chemin, remboursements(), { flag: "wx" });
}
