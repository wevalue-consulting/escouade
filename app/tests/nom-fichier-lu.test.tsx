// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import {
  type OfficeRefusal,
  officeFileRefusal,
} from "../../server/src/documents/office-text";
import {
  type PdfRefusal,
  pdfFileRefusal,
} from "../../server/src/documents/pdf-text";
import { callTool } from "../../server/src/plugins/lasuite-drive";
import { vendorAnswer } from "../../server/src/plugins/tools";
import { startFakeLaSuiteDrive } from "../../server/tests/support/fake-lasuite-drive";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import { stepDetails } from "../src/components/channels/tool-activity";
import { setLocale } from "../src/lib/i18n";
import { nomDuFichierLu } from "../src/lib/plugins/nom-du-fichier";
import { settleReactWork } from "./settle-react-work";

/**
 * #2131 : dans le fil, une lecture de Fichiers nomme son fichier. Les réponses sont celles du vrai
 * connecteur, sur le faux Fichiers des tests, telles que le serveur les donne à la conversation.
 */

const LONG = `${"a".repeat(200)}.txt`;
const PIEGES = "budget [v2](https://ailleurs.test) \\ <b>&amp;.txt";
const DEUX_LIGNES = "deux\nlignes\u202e.pdf";
const reponses = new Map<string, string>();
const reponse = (nom: string) => reponses.get(nom) ?? "";

beforeAll(async () => {
  // Avant le DOM simulé, qui remplace `fetch`.
  for (const [nom, type] of [
    ["Note de service.txt", "text/plain"],
    ["plan.tif", "image/tiff"],
    ["arrêté.pdf", "application/pdf"],
    [PIEGES, "text/plain"],
    [DEUX_LIGNES, "application/pdf"],
    [LONG, "text/plain"],
  ] as const)
    reponses.set(nom, await lecture(nom, type));
  GlobalRegistrator.register();
});
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const OUTIL = "mcp__lasuite-drive__read_file";
const ID = "aaaaaaaa-2131-4000-8000-000000000001";
const args = JSON.stringify({ fileId: ID });

/** La réponse à une lecture d'un fichier de ce nom, enveloppe comprise. */
async function lecture(
  title: string,
  mimetype: string,
  content = new TextEncoder().encode("Bonjour."),
) {
  const fake = startFakeLaSuiteDrive({
    items: [
      {
        id: ID,
        title,
        type: "file",
        content,
        mimetype,
        readers: ["alice"],
        editors: [],
      },
    ],
  });
  try {
    return vendorAnswer(
      await callTool(
        {
          url: fake.driveApiUrl,
          token: fake.issueAccessToken("alice"),
          actorId: "alice",
        },
        "read_file",
        { fileId: ID },
        fake.environment(),
      ),
    );
  } finally {
    fake.stop();
  }
}

const etape = (
  result: string | undefined,
  name = OUTIL,
): VisibleChatItem & { kind: "tool" } => ({
  kind: "tool",
  id: "etape",
  toolCall: {
    id: "appel",
    type: "function",
    function: { name, arguments: args },
  },
  ...(result === undefined ? {} : { result }),
});

test("une lecture réussie nomme son fichier, repliée avec d'autres comme seule", () => {
  setLocale("fr");
  const lue = reponse("Note de service.txt");
  expect(stepDetails(etape(lue))).toMatchObject({
    label: "Lire un fichier",
    detail: "Note de service.txt dans Fichiers",
    failed: false,
  });
  const vue = render(<ServerToolLine args={args} name={OUTIL} result={lue} />);
  expect(vue.container.textContent).toContain(
    "Note de service.txt dans Fichiers",
  );
});

test("un format non lu et un refus nomment aussi leur fichier", () => {
  setLocale("fr");
  expect(reponse("plan.tif")).toContain(`fileId: ${ID}`);
  // Refusé sans en-tête : la phrase du refus porte seule le nom.
  expect(reponse("arrêté.pdf")).toContain("n'a pas lu « arrêté.pdf » : ");
  expect(reponse("arrêté.pdf")).not.toContain("fileId:");
  for (const nom of ["plan.tif", "arrêté.pdf"]) {
    expect(stepDetails(etape(reponse(nom)))).toMatchObject({
      detail: `${nom} dans Fichiers`,
      failed: true,
    });
    const vue = render(
      <ServerToolLine args={args} name={OUTIL} result={reponse(nom)} />,
    );
    expect(vue.container.textContent).toContain(`${nom} dans Fichiers`);
    cleanup();
  }
});

test("chaque raison de refus du connecteur nomme son fichier, même « pour l'instant »", () => {
  const pdf: Record<PdfRefusal, true> = {
    "not-pdf": true,
    "too-large": true,
    scanned: true,
    encrypted: true,
    protected: true,
    malformed: true,
    timeout: true,
    memory: true,
    busy: true,
    failed: true,
    unconfined: true,
    "ocr-failed": true,
    "ocr-empty": true,
    "ocr-not-sent": true,
    "ocr-stopped": true,
  };
  const bureautique: Record<OfficeRefusal, true> = {
    "too-large": true,
    "not-office": true,
    legacy: true,
    encrypted: true,
    "unzipped-too-large": true,
    malformed: true,
    timeout: true,
    memory: true,
    busy: true,
    failed: true,
    unconfined: true,
  };
  // Le second nom imite la fin de la phrase : il se lit en entier.
  for (const nom of ["note.pdf", "budget.xlsx » : ok.pdf"])
    for (const text of [
      ...(Object.keys(pdf) as PdfRefusal[]).map((r) => pdfFileRefusal(r, nom)),
      ...(Object.keys(bureautique) as OfficeRefusal[]).map((r) =>
        officeFileRefusal(r, nom),
      ),
    ])
      expect(
        nomDuFichierLu(OUTIL, args, vendorAnswer({ text, isError: true })),
      ).toBe(nom);
});

test("un nom écrit par un tiers se lit en texte, sur une ligne, et coupé s'il est long", () => {
  expect(nomDuFichierLu(OUTIL, args, reponse(PIEGES))).toBe(PIEGES);
  expect(nomDuFichierLu(OUTIL, args, reponse(DEUX_LIGNES))).toBe(
    "deux lignes.pdf",
  );
  expect(nomDuFichierLu(OUTIL, args, reponse(LONG))).toBe(
    `${"a".repeat(119)}…`,
  );
});

test("sans nom reconnu, l'étape garde sa ligne : en cours, autre identifiant, autre outil", () => {
  setLocale("fr");
  const lue = reponse("Note de service.txt");
  expect(stepDetails(etape(undefined)).detail).toBe("Fichiers");
  expect(
    nomDuFichierLu(OUTIL, JSON.stringify({ fileId: "autre" }), lue),
  ).toBeUndefined();
  expect(nomDuFichierLu(OUTIL, "{", lue)).toBeUndefined();
  expect(nomDuFichierLu("mcp__autre__read_file", args, lue)).toBeUndefined();
  // La phrase d'un refus, citée par un texte lu sans erreur, ne nomme rien.
  expect(
    nomDuFichierLu(OUTIL, args, "Escouade n'a pas lu « faux.pdf » : cité."),
  ).toBeUndefined();
});
