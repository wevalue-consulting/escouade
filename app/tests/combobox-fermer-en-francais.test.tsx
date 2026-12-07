// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import {
  Combobox,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#255) : sur une nouvelle conversation, la liste des collègues IA s'ouvre d'elle-même, et
 * Base UI dessine alors deux boutons cachés qui la ferment pour un lecteur d'écran : l'un avant le
 * champ « À : », l'autre après la liste. Leur nom, « Dismiss », est écrit en dur dans Base UI.
 * Interface en français, ils s'appellent « Fermer la liste » ; en anglais, rien ne change.
 *
 * Les composants de `ui/combobox.tsx`, montés comme la page d'une nouvelle conversation
 * (`routes/_authed/_app/channel/new.tsx` : étiquettes, champ, liste ancrée) et comme le choix du
 * modèle (`composer/model-picker.tsx` : champ dans un groupe).
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOTS = ["Assistant général", "Courrier"];

/** Le champ « À : » d'une nouvelle conversation, liste ouverte. */
function Recipients() {
  const anchor = useComboboxAnchor();
  const [open, setOpen] = useState(true);
  return (
    <Combobox items={BOTS} multiple onOpenChange={setOpen} open={open}>
      <ComboboxChips ref={anchor}>
        <ComboboxChipsInput autoFocus placeholder="Choisir un collègue IA…" />
      </ComboboxChips>
      <ComboboxContent anchor={anchor}>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

/** Un champ dans son groupe, liste ouverte. */
function Picker() {
  return (
    <Combobox items={BOTS} open>
      <ComboboxInput placeholder="Rechercher" />
      <ComboboxContent>
        <ComboboxList>
          {(item: string) => (
            <ComboboxItem key={item} value={item}>
              {item}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

const named = (name: string) =>
  document.querySelectorAll(`[aria-label="${name}"]`).length;

test("en français, les boutons cachés qui ferment la liste ne disent plus « Dismiss »", async () => {
  setLocale("fr");
  for (const Field of [Recipients, Picker]) {
    render(<Field />);
    await waitFor(() => expect(named("Fermer la liste")).toBeGreaterThan(0));
    expect(named("Dismiss")).toBe(0);
    cleanup();
  }
});

test("la liste rouverte garde ce nom", async () => {
  setLocale("fr");
  function Reopened() {
    const anchor = useComboboxAnchor();
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen((was) => !was)} type="button">
          Basculer
        </button>
        <Combobox items={BOTS} multiple onOpenChange={setOpen} open={open}>
          <ComboboxChips ref={anchor}>
            <ComboboxChipsInput />
          </ComboboxChips>
          <ComboboxContent anchor={anchor}>
            <ComboboxList>
              {(item: string) => (
                <ComboboxItem key={item} value={item}>
                  {item}
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      </>
    );
  }
  const view = render(<Reopened />);
  fireEvent.click(view.getByText("Basculer"));
  await waitFor(() => expect(named("Fermer la liste")).toBeGreaterThan(0));
  fireEvent.click(view.getByText("Basculer"));
  await waitFor(() => expect(named("Fermer la liste")).toBe(0));
  fireEvent.click(view.getByText("Basculer"));
  await waitFor(() => expect(named("Fermer la liste")).toBeGreaterThan(0));
  expect(named("Dismiss")).toBe(0);
});

test("en anglais, rien ne change", async () => {
  setLocale("en");
  render(<Recipients />);
  await waitFor(() => expect(named("Dismiss")).toBeGreaterThan(0));
  expect(named("Fermer la liste")).toBe(0);
});
