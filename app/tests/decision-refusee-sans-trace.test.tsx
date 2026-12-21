// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { ConversationApprovals } from "@/components/approvals/inline-approval";
import { WaitingForYou } from "@/components/approvals/waiting";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * #909, onzième lot. Le registre d'audit ne peut pas inscrire une autorisation : le serveur répond 503
 * `audit.write_failed`, rien n'est décidé et la demande attend toujours. La carte reste donc ouverte
 * et le dit, dans la conversation comme dans la liste d'attente. Une carte Grist était retirée puis
 * relue après tout échec (#1181) : elle revenait sans aucun message, comme si le clic n'avait pas eu
 * lieu. Elle est toujours relue, et toujours retirée quand l'échec peut venir du droit de la voir.
 */

const originalFetch = global.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  focusManager.setFocused(true);
  setLocale("fr");
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  setLocale("en");
  focusManager.setFocused(undefined);
  GlobalRegistrator.unregister();
});

const FIL = "fil-909k";
const REFUS_DU_REGISTRE = Response.json.bind(
  null,
  {
    code: "audit.write_failed",
    error: "This change was not made: the audit trail could not record it.",
  },
  { status: 503 },
);
const MESSAGE = /Ce changement n'a pas été fait : le registre d'audit/;

const demande = (toolRef: string) => ({
  id: "demande",
  status: "pending",
  createdAt: "2026-12-21T10:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope: toolRef.split("/")[0],
    threadId: FIL,
    runId: "tour",
    toolCallId: "appel",
    actionDigest: "empreinte",
    args: toolRef.startsWith("grist/")
      ? {
          docId: "Dossiers",
          tableId: "Suivi",
          columns: ["Nom"],
          rows: [["Églantine"]],
        }
      : { title: "Relevé" },
    target: {},
    policy: { behaviour: "ask", source: "default", closed: true, reason: "x" },
  },
});

/** Sert la boîte et la réponse d'une décision, et compte les deux. `perdue` : la demande n'est plus
 * dans la boîte relue. `retenue` : la boîte relue n'arrive qu'après elle. */
function serveur(
  toolRef: string,
  reponse: () => Response,
  perdue = false,
  retenue?: Promise<void>,
) {
  const vus = { lectures: 0, decisions: 0 };
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const chemin = new URL(String(input), "http://localhost").pathname;
      if (init?.method === "POST" && chemin.endsWith("/decision")) {
        vus.decisions++;
        return reponse();
      }
      if (chemin === "/api/approvals") {
        vus.lectures++;
        // Le temps d'un aller-retour : la carte retirée a le temps de disparaître de l'écran.
        if (vus.lectures > 1) await (retenue ?? Bun.sleep(40));
        return Response.json({
          enabled: true,
          rules: [],
          teamRules: [],
          questions: [],
          requests: perdue && vus.lectures > 1 ? [] : [demande(toolRef)],
        });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  return vus;
}

function dessiner(vue: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{vue}</QueryClientProvider>,
  );
}

/** La boîte relue est arrivée, et l'écran l'a dessinée. */
async function relue() {
  await act(() => Bun.sleep(120));
  await settleReactWork();
}

/** Le bouton de la carte, une fois un choix fait. */
const envoyer = (carte: HTMLElement) =>
  waitFor(() => {
    const bouton = carte.querySelector<HTMLButtonElement>(
      "[data-decision-submit]",
    );
    if (!bouton || bouton.disabled) throw new Error("le bouton n'est pas prêt");
    return bouton;
  });

for (const toolRef of ["autre-application/create_thing", "grist/add_records"]) {
  test(`${toolRef} · liste d'attente : autoriser refusé faute de trace, la carte reste et le dit`, async () => {
    const vus = serveur(toolRef, REFUS_DU_REGISTRE);
    const vue = dessiner(<WaitingForYou />);
    fireEvent.click(
      await vue.findByRole("button", { name: "Autoriser une fois" }),
    );
    expect((await vue.findByRole("alert")).textContent).toMatch(MESSAGE);
    // Relue, la demande attend toujours : le message reste, et on peut réessayer.
    if (toolRef.startsWith("grist/"))
      await waitFor(() => expect(vus.lectures).toBeGreaterThan(1));
    await relue();
    expect(vue.getByRole("alert").textContent).toMatch(MESSAGE);
    const bouton = vue.getByRole("button", { name: "Autoriser une fois" });
    expect((bouton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(bouton);
    await waitFor(() => expect(vus.decisions).toBe(2));
  });

  test(`${toolRef} · conversation : autoriser refusé faute de trace, la carte reste et le dit`, async () => {
    const vus = serveur(toolRef, REFUS_DU_REGISTRE);
    const vue = dessiner(<ConversationApprovals threadId={FIL} />);
    const carte = await vue.findByRole("region", {
      name: "En attente de votre validation",
    });
    // Le nom des choix se fixe au premier import du module, dans la langue d'alors.
    const unefois = { name: /^(Autoriser une fois|Allow once)$/ };
    fireEvent.click(within(carte).getByRole("radio", unefois));
    fireEvent.click(await envoyer(carte));
    await waitFor(() => expect(vus.decisions).toBe(1));
    if (toolRef.startsWith("grist/"))
      await waitFor(() => expect(vus.lectures).toBeGreaterThan(1));
    await relue();
    expect(vue.getByRole("alert").textContent).toMatch(MESSAGE);
    // La carte n'a pas été remontée : elle doit accepter un second envoi, sans rechargement.
    const encore = vue.getByRole("region", {
      name: "En attente de votre validation",
    });
    fireEvent.click(within(encore).getByRole("radio", unefois));
    fireEvent.click(await envoyer(encore));
    await waitFor(() => expect(vus.decisions).toBe(2));
    await relue();
    expect(vue.getByRole("alert").textContent).toMatch(MESSAGE);
  });
}

test("grist/add_records · le registre refuse, et l'accès s'est perdu depuis : la carte relue disparaît", async () => {
  const vus = serveur("grist/add_records", REFUS_DU_REGISTRE, true);
  const vue = dessiner(<WaitingForYou />);
  fireEvent.click(
    await vue.findByRole("button", { name: "Autoriser une fois" }),
  );
  await waitFor(() => expect(vus.lectures).toBe(2));
  await relue();
  expect(vue.queryByRole("button", { name: "Autoriser une fois" })).toBeNull();
});

test("grist/add_records · un refus qui peut venir de l'accès retire la carte avant de la relire", async () => {
  const relecture = Promise.withResolvers<void>();
  const vus = serveur(
    "grist/add_records",
    () =>
      Response.json(
        { code: "approval.no_longer_available", error: "Unavailable." },
        { status: 409 },
      ),
    false,
    relecture.promise,
  );
  const vue = dessiner(<WaitingForYou />);
  fireEvent.click(
    await vue.findByRole("button", { name: "Autoriser une fois" }),
  );
  await waitFor(() => expect(vus.lectures).toBe(2));
  // La relecture est en route, et retenue : la carte n'est déjà plus là.
  await waitFor(() =>
    expect(
      vue.queryByRole("button", { name: "Autoriser une fois" }),
    ).toBeNull(),
  );
  relecture.resolve();
  expect(
    await vue.findByRole("button", { name: "Autoriser une fois" }),
  ).toBeTruthy();
});
