// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import {
  COLLEAGUE_FACES,
  colleagueLook,
  faceSeed,
} from "@/components/agents/colleague-face";
import { FacePicker, randomFaceSeed } from "@/components/agents/face-picker";
import { agentInputFrom, emptyAgentForm } from "@/lib/agents/form";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("24 têtes à choisir, toutes différentes", () => {
  expect(COLLEAGUE_FACES).toHaveLength(24);
  expect(
    new Set(COLLEAGUE_FACES.map((look) => JSON.stringify(look))).size,
  ).toBe(24);
  // Escouade (#539) : chaque tête garde sa teinte d'avant « Regard » ; tete-06 est la brique.
  expect(colleagueLook("tete-06").hue).toBe(6);
  expect(faceSeed(0)).toBe("tete-01");
  expect(randomFaceSeed()).toMatch(/^tete-(0[1-9]|1\d|2[0-4])$/);
});

test("le sélecteur montre 24 têtes, coche la choisie et annonce le choix", () => {
  const chosen: string[] = [];
  const view = render(
    <FacePicker
      name="Courrier"
      onChange={(seed) => chosen.push(seed)}
      value="tete-03"
    />,
  );
  const radios = view.getAllByRole("radio");
  expect(radios).toHaveLength(24);
  expect((radios[2] as HTMLInputElement).checked).toBe(true);
  // Escouade (#851) : la tête de Dr Éclosion n'est pas à choisir, et aucune ne porte d'accessoire.
  expect(
    radios.some((radio) => (radio as HTMLInputElement).value === "savant-fou"),
  ).toBe(false);
  expect(view.container.querySelector("[data-accessory]")).toBeNull();
  fireEvent.click(view.getByRole("radio", { name: "Face 7 for Courrier" }));
  expect(chosen).toEqual(["tete-07"]);
});

test("la tête choisie part avec le formulaire, et rien n'est envoyé sans choix", () => {
  expect(
    agentInputFrom({ ...emptyAgentForm, avatarSeed: "tete-12" }),
  ).toMatchObject({
    avatarSeed: "tete-12",
  });
  expect("avatarSeed" in agentInputFrom(emptyAgentForm)).toBe(false);
});
