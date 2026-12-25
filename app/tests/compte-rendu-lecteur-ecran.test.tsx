// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Streamdown } from "streamdown";
import { setLocale } from "@/lib/i18n";
import { markdownTranslations } from "@/lib/markdown";
import { replyMarkdownComponents } from "@/lib/sources-lues";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2194) : une réponse avec des titres et un tableau, pour un lecteur d'écran. Les menus du
 * tableau disent s'ils sont ouverts (RGAA 7.1), et les titres se rangent sous ceux de la page (9.1).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => setLocale("fr"));
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const REPONSE = `# Brouillon de compte rendu

## Actions

| Qui | Quoi |
|---|---|
| Idriss | Vérifier les horaires |

### Détail

#### Suite

##### Encore

###### Fin
`;

const dessiner = () =>
  render(
    <Streamdown
      components={replyMarkdownComponents}
      mode="static"
      translations={markdownTranslations()}
    >
      {REPONSE}
    </Streamdown>,
  );

test("les titres d'une réponse commencent au niveau 3, sans changer d'aspect", () => {
  const titres = [
    ...dessiner().container.querySelectorAll("h1, h2, h3, h4, h5, h6"),
  ].map((titre) => [
    titre.tagName,
    titre.textContent,
    titre.className.match(/text-(3xl|2xl|xl|lg|base|sm)\b/)?.[0],
  ]);
  expect(titres).toEqual([
    ["H3", "Brouillon de compte rendu", "text-3xl"],
    ["H4", "Actions", "text-2xl"],
    ["H5", "Détail", "text-xl"],
    ["H6", "Suite", "text-lg"],
    ["H6", "Encore", "text-base"],
    ["H6", "Fin", "text-sm"],
  ]);
});

for (const nom of ["Copier le tableau", "Télécharger le tableau"])
  test(`« ${nom} » dit s'il est ouvert, et Échap ferme sa liste en lui rendant le focus`, async () => {
    const vue = dessiner();
    const clavier = userEvent.setup({ document });
    const bouton = await vue.findByRole("button", { name: nom });
    const etat = () => bouton.getAttribute("aria-expanded");
    expect(etat()).toBe("false");

    bouton.focus();
    await clavier.keyboard("{Enter}");
    await waitFor(() => expect(etat()).toBe("true"));

    // Échap depuis un format de la liste, et rien d'autre ne le reçoit.
    let recus = 0;
    const ailleurs = () => recus++;
    document.addEventListener("keydown", ailleurs);
    vue.getByRole("button", { name: "CSV" }).focus();
    recus = 0;
    await clavier.keyboard("{Escape}");
    document.removeEventListener("keydown", ailleurs);
    await waitFor(() => expect(etat()).toBe("false"));
    expect(document.activeElement).toBe(bouton);
    expect(recus).toBe(0);

    // La liste fermée, Échap repart à qui l'attend.
    document.addEventListener("keydown", ailleurs);
    await clavier.keyboard("{Escape}");
    document.removeEventListener("keydown", ailleurs);
    expect(recus).toBe(1);
  });

test("un format choisi au clavier rend le focus au bouton du tableau", async () => {
  const vue = dessiner();
  const clavier = userEvent.setup({ document });
  const bouton = await vue.findByRole("button", {
    name: "Télécharger le tableau",
  });
  bouton.focus();
  await clavier.keyboard("{Enter}");
  const csv = await vue.findByRole("button", { name: "CSV" });
  csv.focus();
  csv.dispatchEvent(
    new MouseEvent("click", { bubbles: true, composed: true, detail: 0 }),
  );
  await waitFor(() =>
    expect(bouton.getAttribute("aria-expanded")).toBe("false"),
  );
  await waitFor(() => expect(document.activeElement).toBe(bouton));
});

test("les images des boutons du tableau n'ont pas d'attribut « size »", async () => {
  const vue = dessiner();
  await vue.findByRole("button", { name: "Copier le tableau" });
  expect(vue.container.querySelectorAll("button svg").length).toBeGreaterThan(
    0,
  );
  expect(vue.container.querySelectorAll("button svg[size]")).toHaveLength(0);
});
