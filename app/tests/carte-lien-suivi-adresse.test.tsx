// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { WaitingForYou } from "@/components/approvals/waiting";
import { BotNeedsYou } from "@/components/needs-you/board";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * #819 : un lien que le collègue IA suit sur une page (`computer_click` sur un lien vers une autre
 * page) est ouvert comme une navigation, et sa carte est celle de `computer_navigate`. Elle disait
 * « Ouvrir une page sur achats.exemple.test » et ne montrait pas l'adresse : l'appel du clic ne porte
 * que `ref` et `snapshotId`, que la carte cache, et l'adresse n'est que dans sa cible
 * (`target.pageUrl`), que l'interface ne dessinait pas. La carte fermée d'un contenu tiers avertissait
 * pourtant qu'« une adresse peut emporter vers ce site ce qu'il a lu ». Ici, l'adresse est dessinée,
 * en entier, dans la conversation, sur la page du collègue IA et dans « Vous attendent ».
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  setLocale("en");
});

/** Plus longue que les 2 000 caractères qu'une carte ordinaire garde d'un texte, avec une fin lisible. */
const ADRESSE = `https://achats.exemple.test/commandes/102?suivi=${"a".repeat(2500)}&fin=819`;
const NAVIGATION = "https://exemple.test/rapport-819";
const PAGE_OUVERTE = "https://achats.exemple.test/commandes";

/** La carte fermée d'un contenu tiers (`outsideContentAsks`), telle que la porte la pose. */
const CONTENU_TIERS = {
  behaviour: "ask",
  source: "safety",
  closed: true,
  reason:
    "Ce collègue IA a lu un contenu tiers dans cette conversation (courriel, page ou fichier reçu). Il veut maintenant lire achats.exemple.test, un site pas encore ouvert ici : une adresse peut emporter vers ce site ce qu'il a lu. Cette lecture vous est soumise.",
};

/** A pending computer action as `GET /api/approvals` returns it (`publicApproval`). */
const request = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  target: Record<string, unknown>,
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-10T10:00:00Z",
  action: {
    actorId: "me",
    botId: "researcher",
    toolRef,
    effect: toolRef === "computer_navigate" ? "read" : "write",
    scope: "achats.exemple.test",
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `${id}-call`,
    actionDigest: `digest-${id}`,
    args,
    target,
    policy: CONTENU_TIERS,
  },
});

/** Le lien « PO 102 », suivi : l'appel cite sa ref, la cible porte l'adresse que la page a écrite. */
const LIEN_SUIVI = request(
  "lien",
  "computer_navigate",
  { ref: "e7", snapshotId: 3 },
  {
    pageUrl: ADRESSE,
    element: { ref: "e7", role: "link", name: "PO 102", type: "" },
    snapshotId: 3,
  },
);
/** Une navigation demandée par le modèle : son appel porte déjà l'adresse. */
const NAVIGATION_DEMANDEE = request(
  "navigation",
  "computer_navigate",
  { url: NAVIGATION },
  { pageUrl: NAVIGATION },
);
/** Un clic qui reste un clic : il agit sur la page déjà ouverte, que la carte nomme par son site. */
const CLIC = request(
  "clic",
  "computer_click",
  { ref: "e9", snapshotId: 3 },
  {
    pageUrl: PAGE_OUVERTE,
    element: { ref: "e9", role: "button", name: "Trier", type: "" },
    snapshotId: 3,
  },
);

function serving(requests: unknown[]) {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests,
      });
    if (url === "/api/proactive/suggestions")
      return Response.json({ suggestions: [] });
    if (url === "/api/tasks") return Response.json({ tasks: [] });
    if (url.startsWith("/api/channels"))
      return Response.json({ channels: [], nextCursor: null });
    return Response.json({
      agents: [{ id: "researcher", name: "Researcher" }],
    });
  }) as unknown as typeof fetch;
}

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {node}
    </QueryClientProvider>,
  );
}

/** Les lignes de ce que la carte montre, intitulé et valeur. */
function lines(region: HTMLElement) {
  return [...region.querySelectorAll("dt")].map((label) => ({
    label: label.textContent,
    value: label.nextElementSibling?.textContent,
  }));
}

test("dans la conversation, la carte d'un lien suivi montre l'adresse qu'il ouvrira, en entier", async () => {
  serving([LIEN_SUIVI]);
  const view = draw(<InlineApproval toolCallId="lien-call" fallback={null} />);
  await view.findByRole("region", { name: "Waiting for your approval" });
  const details = view.getByRole("region", { name: "What it would send" });
  expect(lines(details)).toEqual([{ label: "URL", value: ADRESSE }]);
  // Les poignées du clic ne sont pas des détails.
  expect(within(details).queryByText("e7")).toBeNull();
  expect(details.textContent).not.toContain("snapshotId");
});

test("sur la page du collègue IA, la ligne d'un lien suivi montre l'adresse en entier", async () => {
  serving([LIEN_SUIVI]);
  const view = draw(<WaitingForYou agentId="researcher" />);
  await view.findByText("Researcher wants to open a page");
  const details = view.getByRole("region", { name: "What it would send" });
  expect(lines(details)).toEqual([{ label: "URL", value: ADRESSE }]);
});

test("dans « Vous attendent », la ligne d'un lien suivi montre l'adresse en entier", async () => {
  serving([LIEN_SUIVI]);
  const view = draw(<BotNeedsYou agentId="researcher" />);
  await view.findByText("Open a page");
  const details = view.getByRole("region", { name: "What it would send" });
  expect(lines(details)).toEqual([{ label: "URL", value: ADRESSE }]);
});

test("en français, sous le même intitulé qu'une navigation demandée par le modèle", async () => {
  setLocale("fr");
  serving([LIEN_SUIVI]);
  const view = draw(<InlineApproval toolCallId="lien-call" fallback={null} />);
  await view.findByRole("region", { name: "En attente de votre validation" });
  const details = view.getByRole("region", { name: "Ce qui serait envoyé" });
  expect(lines(details)).toEqual([{ label: "URL", value: ADRESSE }]);
});

test("une navigation demandée par le modèle montre son adresse une seule fois", async () => {
  serving([NAVIGATION_DEMANDEE]);
  const view = draw(
    <InlineApproval toolCallId="navigation-call" fallback={null} />,
  );
  await view.findByRole("region", { name: "Waiting for your approval" });
  const details = view.getByRole("region", { name: "What it would send" });
  expect(lines(details)).toEqual([{ label: "URL", value: NAVIGATION }]);
});

test("un clic qui reste un clic ne montre pas l'adresse de la page déjà ouverte", async () => {
  serving([CLIC]);
  const view = draw(<InlineApproval toolCallId="clic-call" fallback={null} />);
  await view.findByRole("region", { name: "Waiting for your approval" });
  expect(view.queryByRole("region", { name: "What it would send" })).toBeNull();
  expect(view.container.textContent).not.toContain(PAGE_OUVERTE);
});
