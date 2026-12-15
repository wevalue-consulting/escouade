// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { setLocale } from "@/lib/i18n";
import { stylesheet } from "./compile-app-styles";
import { settleReactWork } from "./settle-react-work";

/*
 * #823 : les suites de la deuxième revue de la PR 821 (#804), sur la carte d'une action d'un
 * ordinateur dans la conversation.
 * - Un clic, sous « Vigilance renforcée », n'envoie rien que le titre ne dise : sa carte n'a plus de
 *   bloc vide de 12 px entre son titre et ses choix.
 * - Le cadre de ce qui partira porte le nom de sa carte, et n'entre dans l'ordre de tabulation que
 *   s'il défile. happy-dom ne fait pas de mise en page : les tests posent les hauteurs du cadre.
 * - Son anneau de focus se dessine à l'intérieur du cadre, que le conteneur qui se replie ne coupe
 *   pas (la règle compilée ; l'anneau à l'écran est vérifié dans Chromium, voir la PR).
 * - La carte d'un dossier partagé ne montre plus les identifiants de l'appel.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  for (const [nom, cle] of [
    ["clientHeight", "visible"],
    ["scrollHeight", "contenu"],
    ["clientWidth", "visible"],
    ["scrollWidth", "visible"],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, nom, {
      configurable: true,
      get: mesure(cle),
    });
});
afterEach(() => {
  cleanup();
  setLocale("en");
  hauteurs = undefined;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** Les hauteurs du cadre de ce qui partira, quand un test les pose ; zéro ailleurs, comme happy-dom. */
let hauteurs: { visible: number; contenu: number } | undefined;
const mesure = (cle: "visible" | "contenu") =>
  function (this: HTMLElement) {
    return hauteurs && this.classList.contains("cadre-suite")
      ? hauteurs[cle]
      : 0;
  };

/** Vigilance renforcée (#810) : seule une autorisation ponctuelle est possible. */
const VIGILANCE = {
  behaviour: "ask",
  source: "default",
  closed: true,
  reason: "You asked to review changes before they happen.",
  reasonId: "review_changes",
};

const GRANT = "host-grant-15407-1794112361547002000";

/** A pending request as `GET /api/approvals` returns it. */
const request = (
  id: string,
  toolRef: string,
  args: Record<string, unknown>,
  target: Record<string, unknown> | null = null,
  scope = "workspace",
) => ({
  id,
  status: "pending",
  createdAt: "2026-12-15T10:00:00Z",
  action: {
    actorId: "me",
    botId: "assistant",
    toolRef,
    effect: "write",
    scope,
    threadId: `thread-${id}`,
    runId: `run-${id}`,
    toolCallId: `${id}-call`,
    actionDigest: `digest-${id}`,
    args,
    target,
    policy: VIGILANCE,
  },
});

function serving() {
  global.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests: [
          request(
            "clic",
            "computer_click",
            { ref: "e3", snapshotId: 2 },
            {
              pageUrl: "https://intranet.example.org/formulaire",
              element: { ref: "e3", role: "button", name: "Valider" },
              snapshotId: 2,
            },
            "intranet.example.org",
          ),
          request("commande", "computer_run_command", { command: "ls -la" }),
          // Une autre commande du même ordinateur : le même titre, « exécuter une commande sur
          // workspace » (la portée d'une commande, `approvalScopeOf`, computer/gateway.ts).
          request("autre-commande", "computer_run_command", {
            command: `cat rapport.txt\n${"# ligne\n".repeat(40)}echo fin`,
          }),
          request(
            "fichier",
            "computer_write_file",
            { path: "notes.md", contents: "# Notes" },
            { path: "notes.md" },
          ),
          // L'appel tel que le serveur l'envoie au bureau (`callHost`, host-access/broker.ts).
          request(
            "dossier",
            "host/write_file",
            {
              kind: "write_file",
              botId: "assistant",
              actorId: "me",
              grantId: GRANT,
              relativePath: "notes/todo.txt",
              content: "Relire le rapport",
            },
            {
              grantId: GRANT,
              displayName: "Rapports",
              relativePath: "notes/todo.txt",
            },
            GRANT,
          ),
        ],
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

function draw(...approvalIds: string[]) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {approvalIds.map((approvalId) => (
        <InlineApproval
          approvalId={approvalId}
          fallback={null}
          key={approvalId}
        />
      ))}
    </QueryClientProvider>,
  );
}

test("un clic n'envoie rien que le titre ne dise : sa carte n'a pas de bloc vide avant ses choix", async () => {
  serving();
  const view = draw("clic");
  const section = await view.findByRole("region", {
    name: "Waiting for your approval",
  });
  const choix = section.querySelector("fieldset");
  if (!choix) throw new Error("Choix absents");
  // Rien entre le titre et les choix : ni cadre, ni bloc vide.
  expect(choix.previousElementSibling).toBeNull();
  expect(section.querySelector(".cadre-suite")).toBeNull();
  // Les poignées du clic ne sont montrées nulle part.
  expect(section.textContent).not.toContain("e3");
});

test("chaque cadre porte le nom de sa carte et le début de ce qu'il montre : deux commandes du même ordinateur ne se confondent plus", async () => {
  serving();
  setLocale("fr");
  const view = draw("commande", "autre-commande", "fichier");
  await view.findAllByRole("region", { name: /^Ce qui serait envoyé/ });
  const cartes = view.getAllByRole("region", {
    name: "En attente de votre validation",
  });
  const titres = cartes.map(
    (carte) => carte.querySelector("figcaption p")?.textContent ?? "",
  );
  const noms = cartes.map((carte) =>
    carte.querySelector(".cadre-suite")?.getAttribute("aria-label"),
  );
  // Les deux commandes ont le même titre : seul le début de leur commande les distingue.
  expect(titres[0]).toBe("Exécuter une commande sur workspace");
  expect(titres[1]).toBe(titres[0]);
  expect(noms).toEqual([
    "Ce qui serait envoyé : exécuter une commande sur workspace (« ls -la »)",
    "Ce qui serait envoyé : exécuter une commande sur workspace (« cat rapport.txt # ligne # ligne # ligne # ligne # ligne # l… »)",
    `Ce qui serait envoyé : ${titres[2]?.toLowerCase()} (« notes.md · # Notes »)`,
  ]);
  expect(new Set(noms).size).toBe(3);
});

test("un cadre qui ne défile pas n'ajoute pas d'arrêt de tabulation", async () => {
  hauteurs = { visible: 120, contenu: 120 };
  serving();
  const view = draw("commande");
  const cadre = await view.findByRole("region", {
    name: /^What it would send/,
  });
  expect(cadre.hasAttribute("tabindex")).toBe(false);
  expect(cadre.tabIndex).toBe(-1);
});

test("un cadre qui défile entre dans l'ordre de tabulation, Safari compris", async () => {
  hauteurs = { visible: 208, contenu: 900 };
  serving();
  const view = draw("commande");
  const cadre = await view.findByRole("region", {
    name: /^What it would send/,
  });
  expect(cadre.getAttribute("tabindex")).toBe("0");
});

test("un cadre qu'on ne peut pas mesurer garde son arrêt : un texte qu'on ne peut pas faire défiler serait pire", async () => {
  serving();
  const view = draw("commande");
  const cadre = await view.findByRole("region", {
    name: /^What it would send/,
  });
  expect(cadre.getAttribute("tabindex")).toBe("0");
});

test("l'anneau de focus du cadre se dessine à l'intérieur de son bord", async () => {
  serving();
  const view = draw("commande");
  const cadre = await view.findByRole("region", {
    name: /^What it would send/,
  });
  const classes = [...cadre.classList].filter((name) =>
    name.startsWith("focus-visible:"),
  );
  expect(classes).toContain("focus-visible:-outline-offset-2");
  const css = await stylesheet(classes);
  expect(css).toContain(".focus-visible\\:-outline-offset-2:focus-visible");
  expect(css).toMatch(/outline-offset:\s*calc\(2px \* -1\)/);
});

test("la carte d'un dossier partagé ne montre plus les identifiants de l'appel, et nomme son chemin en français", async () => {
  serving();
  setLocale("fr");
  const view = draw("dossier");
  const cadre = await view.findByRole("region", {
    name: /^Ce qui serait envoyé/,
  });
  expect(
    [...cadre.querySelectorAll("dt")].map((label) => label.textContent),
  ).toEqual(["Chemin", "Contenu"]);
  const carte = cadre.closest("figure");
  expect(carte?.textContent).not.toMatch(
    /Kind|Bot ID|Actor ID|Dossier partagé|host-grant|write_file/,
  );
  // Le titre nomme le fichier et le dossier, par le nom que montrent les Paramètres.
  expect(carte?.querySelector("figcaption p")?.textContent).toBe(
    "Enregistrer un fichier notes/todo.txt dans Rapports",
  );
});
