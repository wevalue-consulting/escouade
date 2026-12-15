// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { answerMessageId } from "@openbot/shared/handoff-markers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChannelItemContent } from "@/components/app-sidebar/channel-item-content";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import {
  lignesDuTeteATete,
  prisesDeParole,
  reperesCollegueIA,
  SpeakerHeader,
} from "@/components/channels/speaker";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#1456) : un collègue IA n'était marqué IA que par sa tête, cachée aux lecteurs d'écran.
 * « Jordan », un collègue IA au prénom humain, s'entendait comme une personne d'un groupe. Là où il
 * est nommé à côté de sa tête, un texte masqué suit son nom : « Jordan, collègue IA ». Une personne ne
 * le reçoit jamais ; le même collègue IA qui répond de nouveau ne le redit pas.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  // La langue des tests hérités (`preload.ts`).
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("la règle : la première ligne de qui répond, puis chaque changement d'auteur", () => {
  // Tête-à-tête : Jordan répond deux fois, la personne entre les deux (ligne sans auteur).
  expect(
    reperesCollegueIA([
      { id: "u1", auteur: null },
      { id: "a1", auteur: "jordan" },
      { id: "u2", auteur: null },
      { id: "a2", auteur: "jordan" },
    ]).ids,
  ).toEqual(new Set(["a1"]));

  // Un autre collègue IA répond entre deux réponses de Jordan : l'auteur change deux fois.
  expect(
    reperesCollegueIA([
      { id: "a1", auteur: "jordan" },
      { id: "autre", auteur: "veille" },
      { id: "a2", auteur: "jordan" },
      { id: "a3", auteur: "jordan" },
    ]).ids,
  ).toEqual(new Set(["a1", "autre", "a2"]));

  // Groupe : la ligne d'une personne ne le dit jamais, et ne relance pas la suite.
  const groupe = reperesCollegueIA([
    { id: "lea-1", auteur: null },
    { id: "redaction-1", auteur: "redaction" },
    { id: "veille-1", auteur: "veille" },
    { id: "lea-2", auteur: null },
    { id: "veille-2", auteur: "veille" },
  ]);
  expect(groupe.ids).toEqual(new Set(["redaction-1", "veille-1"]));
  expect(groupe.dernier).toBe("veille");

  // Ce qui précède les lignes données compte : la ligne d'avant était déjà de Jordan.
  expect(
    reperesCollegueIA([{ id: "a9", auteur: "jordan" }], "jordan").ids.size,
  ).toBe(0);
  // Un fil sans ligne de qui répond : rien à dire, et pas d'auteur.
  const vide = reperesCollegueIA([{ id: "u1", auteur: null }]);
  expect(vide.ids.size).toBe(0);
  expect(vide.dernier).toBeUndefined();
});

test("en tête-à-tête, l'auteur d'une ligne : le collègue IA où il prend la parole, l'autre sur sa réponse", () => {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Demande à Veille." },
    { id: "a1", role: "assistant", content: "Je lui pose la question." },
    {
      id: answerMessageId("veille", "run-1"),
      role: "assistant",
      content: "Rien de neuf.",
    },
    { id: "a2", role: "assistant", content: "Veille dit : rien de neuf." },
    { id: "u2", role: "user", content: "Merci." },
    { id: "a3", role: "assistant", content: "Avec plaisir." },
  ];
  const items = toVisibleChatItems(messages);
  const lignes = lignesDuTeteATete(items, prisesDeParole(items), "jordan");
  expect(lignes.map((ligne) => ligne.auteur)).toEqual([
    null,
    "jordan",
    "veille",
    "jordan",
    null,
    "jordan",
  ]);
  expect(reperesCollegueIA(lignes).ids).toEqual(
    new Set(["a1", answerMessageId("veille", "run-1"), "a2"]),
  );
});

test("la ligne de qui répond : « collègue IA » après le nom et avant le détail, en texte masqué", () => {
  const view = render(
    <SpeakerHeader
      detail=" · réponse de Budget"
      ditCollegueIA
      name="Jordan"
      seed="tete-03"
    />,
  );
  const ligne = view.container.querySelector(
    '[data-slot="speaker"]',
  ) as HTMLElement;
  expect(ligne.textContent).toBe("Jordan, collègue IA · réponse de Budget");
  const repere = ligne.querySelector('[data-slot="colleague-kind"]');
  expect(repere?.className).toBe("sr-only");
  // La tête reste cachée : le nom et le repère disent ce qu'elle montre.
  expect(
    ligne.querySelector('[role="img"]')?.closest('[aria-hidden="true"]'),
  ).not.toBeNull();
});

test("la ligne de qui répond, quand l'auteur n'a pas changé : le nom seul", () => {
  const view = render(
    <SpeakerHeader ditCollegueIA={false} name="Jordan" seed="tete-03" />,
  );
  expect(
    view.container.querySelector('[data-slot="speaker"]')?.textContent,
  ).toBe("Jordan");
  expect(
    view.container.querySelector('[data-slot="colleague-kind"]'),
  ).toBeNull();
});

function ligneDeLaBarre(participantIds: string[], name: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentListQueryOptions().queryKey, []);
  return render(
    <QueryClientProvider client={client}>
      <a href="/conversation">
        <ChannelItemContent
          emphasis="agent"
          lastMessageAt="2 min"
          name={name}
          participantIds={participantIds}
          title="Préparer le conseil"
        />
      </a>
    </QueryClientProvider>,
  );
}

test("la ligne d'un collègue IA dans la barre le dit après son nom", () => {
  const view = ligneDeLaBarre(["jordan"], "Jordan");
  expect(
    view.getByRole("link", { name: /^Jordan ?, collègue IA/ }),
  ).toBeTruthy();
  // Le nom affiché ne change pas : le repère ne se voit pas.
  expect(view.getByTitle("Jordan").textContent).toBe("Jordan, collègue IA");
  expect(
    view.container.querySelector('[data-slot="colleague-kind"]')?.className,
  ).toBe("sr-only");
});

test("la ligne d'un groupe porte le nom du groupe, sans repère", () => {
  const view = ligneDeLaBarre(["jordan", "veille"], "Conseil de jeudi");
  expect(view.getByRole("link").textContent).not.toContain("collègue IA");
  expect(
    view.container.querySelector('[data-slot="colleague-kind"]'),
  ).toBeNull();
});
