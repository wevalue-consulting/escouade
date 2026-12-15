// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { settleReactWork } from "./settle-react-work";

/*
 * #804 : la carte de la conversation d'une action d'un ordinateur montre ce qui partira, en entier,
 * même quand elle offre une réponse permanente. Sous « Vigilance renforcée » (`source: "default"`,
 * active par défaut dans le profil souverain) ou une règle « Demander », elle ne montrait que son
 * titre, « Exécuter une commande sur workspace », et « Autoriser une fois » lançait une commande que
 * la personne n'avait vue nulle part dans la conversation. Le serveur envoie déjà le texte entier
 * (`cardLimitsOf`, `server/tests/ordinateur-carte-entiere.test.ts`) : ici, il est dessiné.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** Plus long que les 2 000 caractères qu'une carte ordinaire garde d'un texte, avec une fin lisible. */
const long = (head: string, tail: string) =>
  `${head}${"x".repeat(2500)}${tail}`;
const COMMANDE = long("echo debut-804 ", " && echo fin-commande-804");
const TEXTE = long("Bonjour, ", " Fin du texte tapé 804.");
const CONTENU = long("# Notes\n", "\nfin-du-fichier-804");
const DOSSIER = long("ls ", " fin-commande-dossier-804");

/** Vigilance renforcée (#810) : seule une autorisation ponctuelle est possible. */
const VIGILANCE = {
  behaviour: "ask",
  source: "default",
  closed: true,
  reason: "You asked to review changes before they happen.",
  reasonId: "review_changes",
};

/** A pending request as `GET /api/approvals` returns it. */
const request = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  target: Record<string, unknown> | null = null,
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-09T10:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope: toolRef.startsWith("host/") ? "dossier-804" : "workspace",
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `${id}-call`,
    actionDigest: `digest-${id}`,
    args,
    target,
    policy: VIGILANCE,
  },
});

function serving(vigilance = true) {
  global.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/api/approvals")
      return Response.json({
        enabled: vigilance,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [
          request("commande", "computer_run_command", { command: COMMANDE }),
          request("frappe", "computer_type", {
            ref: "e12",
            snapshotId: 3,
            text: TEXTE,
          }),
          request("fichier", "computer_write_file", {
            path: "notes.md",
            contents: CONTENU,
          }),
          request(
            "dossier",
            "host/run_command",
            { command: DOSSIER },
            {
              grantId: "dossier-804",
              displayName: "Rapports",
              command: DOSSIER,
            },
          ),
        ].map((row) =>
          vigilance
            ? row
            : {
                ...row,
                action: {
                  ...row.action,
                  policy: {
                    behaviour: "ask",
                    source: "auto_review",
                    reason: "Review this action.",
                  },
                },
              },
        ),
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

function draw(approvalId: string) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <InlineApproval approvalId={approvalId} fallback={null} />
    </QueryClientProvider>,
  );
}

test.each([
  ["commande", COMMANDE],
  ["frappe", TEXTE],
  ["fichier", CONTENU],
  ["dossier", DOSSIER],
])(
  "sous Vigilance renforcée, la carte de la conversation (%s) montre le texte entier",
  async (id, whole) => {
    serving();
    const view = draw(id);
    await view.findByRole("region", { name: "Waiting for your approval" });
    expect(
      view
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(["Allow once", "Deny"]);
    const details = view.getByRole("region", { name: /^What it would send/ });
    const values = [...details.querySelectorAll("dd")].map(
      (value) => value.textContent,
    );
    expect(values).toContain(whole);
    // Le cadre défile au clavier, Safari compris.
    expect(details.getAttribute("tabindex")).toBe("0");
    // Les poignées d'une frappe ne sont pas des détails.
    expect(within(details).queryByText("e12")).toBeNull();
  },
);

test("hors vigilance, la carte ordinaire offre encore quatre choix et la commande entière (#804)", async () => {
  serving(false);
  const view = draw("commande");
  await view.findByRole("region", { name: "Waiting for your approval" });
  expect(view.getAllByRole("radio")).toHaveLength(4);
  expect(
    view.getByRole("region", { name: /^What it would send/ }).textContent,
  ).toContain(COMMANDE);
});
