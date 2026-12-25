// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  APPEL_COUPE_PAR_UNE_ATTENTE,
  DECLINED_BY_PERSON,
  MAYBE_RUN,
} from "@openbot/shared/approval-outcomes";
import { REFUS_DEPOT } from "@openbot/shared/lasuite-drive";
import { cleanup, render } from "@testing-library/react";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import { EarlierSteps } from "../src/components/channels/sujet-separation";
import { StepRow, stepDetails } from "../src/components/channels/tool-activity";
import { setLocale } from "../src/lib/i18n";
import { sujetDeLEcriture } from "../src/lib/plugins/nom-du-fichier";
import { REFUSAL_MARKER } from "../src/lib/plugins/tool-result";
import { settleReactWork } from "./settle-react-work";

/** #2208 : dans un lot, chaque ligne dit quel document, et ce qu'il est devenu, sans la déplier. */

beforeAll(() => {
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

const DEPOT = "mcp__lasuite-drive__upload_file";
const CREATION = "mcp__lasuite-docs__create_document";
const args = JSON.stringify({ filename: "copie-07.md", content: "Texte" });

/** La ligne, telle qu'elle se lit pliée. */
function ligne(result: string | undefined, props: object = {}) {
  setLocale("fr");
  const { container } = render(
    <ServerToolLine args={args} name={DEPOT} result={result} {...props} />,
  );
  return (container.querySelector("summary")?.lastElementChild ?? container)
    .textContent;
}

test.each([
  ["refusé par la personne", DECLINED_BY_PERSON, "Refusé : Déposer un fichier"],
  [
    "arrêté par une autre carte",
    `${REFUSAL_MARKER} ${APPEL_COUPE_PAR_UNE_ATTENTE}`,
    "Déposer un fichier, non exécuté",
  ],
  ["peut-être fait", MAYBE_RUN, "Déposer un fichier, peut-être fait"],
  [
    "déjà déposé",
    `${REFUSAL_MARKER} ${REFUS_DEPOT.doublon}`,
    "Dépôt impossible",
  ],
  [
    "bloqué par une règle",
    `${REFUSAL_MARKER} Une règle.`,
    "Bloqué : Déposer un fichier",
  ],
  ["en cours", undefined, "Déposer un fichier"],
])("un dépôt %s se lit avec son nom", (_cas, result, libelle) => {
  expect(ligne(result)).toBe(`${libelle}copie-07.md dans Fichiers`);
});

test("déposé, la ligne porte le nom que Fichiers a retenu", () => {
  expect(
    ligne("Uploaded [copie-07_01.md](x)", {
      confirmation: { label: "Fichier déposé", nom: "copie-07_01.md" },
    }),
  ).toBe("Fichier déposécopie-07_01.md dans Fichiers");
});

test("le nom reste du texte, sur une ligne, sans caractère invisible, et borné", () => {
  const nom = (title: unknown) =>
    sujetDeLEcriture(CREATION, JSON.stringify({ title }), undefined, "Docs");
  expect(nom("Compte\nrendu\u202e [x](https://ailleurs.test)")).toBe(
    "Compte rendu [x](https://ailleurs.test) in Docs",
  );
  expect(nom("a".repeat(300))).toBe(`${"a".repeat(119)}… in Docs`);
  for (const absent of ["  ", 7, undefined])
    expect(nom(absent)).toBeUndefined();
  expect(sujetDeLEcriture(CREATION, "{", undefined, "Docs")).toBeUndefined();
  expect(
    sujetDeLEcriture("mcp__notion__fetch", args, undefined, "Notion"),
  ).toBeUndefined();
});

test("repliée avec d'autres, une étape dit de même qui l'a refusée", () => {
  setLocale("fr");
  const statut = (result: string) => {
    const { container, unmount } = render(
      <StepRow
        active={false}
        step={stepDetails({
          kind: "tool",
          id: "etape",
          toolCall: {
            id: "appel",
            type: "function",
            function: { name: "mcp__notion__create_page", arguments: "{}" },
          },
          result,
        } as Parameters<typeof stepDetails>[0])}
      />,
    );
    const texte = container.textContent;
    unmount();
    return texte;
  };
  expect(statut(DECLINED_BY_PERSON)).toContain("Refusé");
  expect(statut(`${REFUSAL_MARKER} Une règle.`)).toContain("Bloqué");
  expect(statut(`${REFUSAL_MARKER} ${APPEL_COUPE_PAR_UNE_ATTENTE}`)).toContain(
    "Non exécuté",
  );
});

test("un courriel arrêté par une autre carte n'est pas un « envoi incertain », et refusé il le dit", () => {
  const envoi = { name: "mcp__messagerie__send_mail", args: "{}" };
  const coupe = ligne(
    `${REFUSAL_MARKER} ${APPEL_COUPE_PAR_UNE_ATTENTE}`,
    envoi,
  );
  expect(coupe).toBe("Envoyer un courriel, non exécuté");
  cleanup();
  expect(ligne(DECLINED_BY_PERSON, envoi)).toBe("Refusé : Envoyer un courriel");
});

test("dans un sujet précédent, un refus n'est pas un problème, et les documents sont nommés", () => {
  setLocale("fr");
  const depot = (id: string, result: string) =>
    ({
      kind: "tool",
      id,
      toolCall: {
        id,
        type: "function",
        function: { name: DEPOT, arguments: args },
      },
      result,
    }) as Parameters<typeof stepDetails>[0];
  const { container, rerender } = render(
    <EarlierSteps steps={[depot("a", DECLINED_BY_PERSON)]} />,
  );
  expect(container.textContent).not.toContain("problème");
  expect(container.textContent).toContain("copie-07.md dans Fichiers");
  rerender(<EarlierSteps steps={[depot("a", `${REFUSAL_MARKER} Règle.`)]} />);
  expect(container.textContent).toContain("1 problème");
});
