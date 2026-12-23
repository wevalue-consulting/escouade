// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import * as ReactCoreV2 from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  ComputerControlState,
  SecretRequestState,
} from "@openbot/shared/computer-control";
import {
  type PersonMessageCode,
  personError,
} from "@openbot/shared/person-messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ComputerView } from "@/components/computer/computer-view";
import { supplySecret } from "@/lib/computers/control";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1872) : un secret que la page n'a pas pris. Le collègue IA l'apprend, au lieu de lire qu'il
 * a été saisi, et la personne lit pourquoi dans sa langue, même une fois la demande fermée.
 */
type Outil = Parameters<typeof ReactCoreV2.useFrontendTool>[0];
const outils: Outil[] = [];
const espions = [
  spyOn(ReactCoreV2, "useCopilotKit").mockImplementation(
    () => ({ copilotkit: { stopAgent: () => undefined } }) as never,
  ),
  spyOn(ReactCoreV2, "useFrontendTool").mockImplementation((outil) => {
    outils.push(outil as unknown as Outil);
  }),
];

const BOT = "general-assistant";
let vraiFetch: typeof fetch;
let vraiWebSocket: typeof WebSocket;
/** Ce que l'ordinateur dit de la main, et la réponse à une valeur donnée. */
let etat: Partial<ComputerControlState> = {};
let repondre: () => Response = () => new Response(null, { status: 404 });

beforeAll(() => {
  GlobalRegistrator.register();
  vraiFetch = globalThis.fetch;
  vraiWebSocket = globalThis.WebSocket;
  Reflect.deleteProperty(globalThis, "IntersectionObserver");
  globalThis.WebSocket = class {
    static readonly OPEN = 1;
    readyState = 1;
    send() {}
    close() {}
  } as unknown as typeof WebSocket;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const chemin = String(input);
    if (chemin.endsWith("/human/secret")) return repondre();
    if (chemin.endsWith("/api/approvals"))
      return Response.json({ requests: [] });
    if (chemin.endsWith("/control") || chemin.endsWith("/control/secret"))
      return Response.json({
        holder: "bot",
        since: new Date(0).toISOString(),
        requested: false,
        transitioning: false,
        resumeSnapshotRequired: false,
        recoveryRequired: false,
        ...etat,
        // La demande telle qu'elle est posée ; sa fin se lit ensuite.
        ...(chemin.endsWith("/control/secret")
          ? { secretRequest: { id: "demande-1", status: "waiting" } }
          : {}),
      });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = vraiFetch;
  globalThis.WebSocket = vraiWebSocket;
  for (const espion of espions) espion.mockRestore();
  GlobalRegistrator.unregister();
});

const avecRequetes = (enfant: React.ReactElement) =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {enfant}
    </QueryClientProvider>,
  );

describe("ce que lit le collègue IA", () => {
  /** Ce que rend `computer_request_secret`, une fois la demande finie ainsi. */
  async function demander(fin: Partial<ComputerControlState>) {
    if (!outils.some(({ name }) => name === "computer_request_secret"))
      avecRequetes(<ComputerTools />);
    const outil = outils.find(({ name }) => name === "computer_request_secret");
    if (!outil?.handler) throw new Error("L'outil n'est pas proposé.");
    etat = fin;
    return JSON.stringify(
      await outil.handler(
        { label: "le code", ref: "e3", snapshotId: 1 } as never,
        { agent: { agentId: BOT } } as never,
      ),
    );
  }
  const finie = (fin: Omit<SecretRequestState, "id">, id = "demande-1") => ({
    secretRequest: { id, ...fin },
  });

  test("la valeur est saisie : il le lit", async () => {
    expect(await demander(finie({ status: "supplied", by: "p" }))).toContain(
      "The person has entered le code",
    );
  });

  test.each([
    [
      "le champ a disparu",
      finie({ status: "failed", problem: "field-gone" }),
      "Nothing was entered: the field for le code is no longer on the page",
    ],
    [
      "le champ ne la prend pas",
      finie({ status: "failed", problem: "field-refused" }),
      "Nothing was entered: the field did not take le code",
    ],
    [
      "le navigateur ne confirme pas",
      finie({ status: "failed", problem: "unknown" }),
      "Nothing confirms that le code was entered",
    ],
    [
      "le navigateur a redémarré",
      finie({ status: "closed" }),
      "ended before the person filled in the field",
    ],
    [
      "une autre demande l'a remplacée, et a été remplie",
      finie({ status: "supplied", by: "p" }, "demande-2"),
      "ended before the person filled in the field",
    ],
    [
      "l'ordinateur ne sait plus rien de la demande",
      {},
      "Nothing confirms that le code was entered",
    ],
  ])(
    "%s : il lit que rien n'est saisi, et de ne pas continuer",
    async (_cas, fin, phrase) => {
      const lu = await demander(fin);
      expect(lu).toContain(phrase);
      expect(lu).toContain('"ok":false');
      expect(lu).toContain("Do not continue as if it were filled in");
      expect(lu).not.toContain("has entered");
    },
  );

  test.each([
    [
      "la personne a pris la main",
      finie({ status: "taken", requestId: "main-1" }),
      "took control of the browser instead",
    ],
    ["personne n'a répondu", finie({ status: "expired" }), "Nobody entered"],
  ])("%s : il ne lit pas que c'est saisi", async (_cas, fin, phrase) => {
    const lu = await demander(fin);
    expect(lu).toContain(phrase);
    expect(lu).not.toContain("has entered");
  });
});

describe("ce que lit la personne", () => {
  const refus = (code: PersonMessageCode) => () =>
    Response.json(personError(code as "computer.secret_field_gone"), {
      status: 409,
    });

  test("la raison est dans sa langue, et un message inconnu n'est jamais montré", async () => {
    repondre = refus("computer.secret_field_refused");
    setLocale("fr");
    expect(await supplySecret(BOT, "x")).toEqual({
      ok: false,
      error: expect.stringContaining(
        "Rien n'a été saisi : la page n'a pas pris",
      ),
    });
    setLocale("en");
    expect((await supplySecret(BOT, "x")).error).toContain(
      "Nothing was entered: the page didn't take",
    );
    repondre = () =>
      Response.json({ error: "Message technique." }, { status: 409 });
    expect(await supplySecret(BOT, "x")).toEqual({
      ok: false,
      error: "Couldn't type that into the page. Try again.",
    });
  });

  const attend = (id: string): Partial<ComputerControlState> => ({
    secretWanted: "le code",
    secretRequest: { id, status: "waiting" },
  });
  const CHAMP = /Le collègue IA a besoin de/;
  /** Une première demande dont la saisie échoue, et la raison que la personne lit alors. */
  async function saisieEchouee() {
    setLocale("fr");
    etat = attend("demande-1");
    const vue = avecRequetes(
      <ComputerView active computerId={BOT} intervalMs={10} name="Ventes" />,
    );
    const champ = await vue.findByLabelText(CHAMP);
    repondre = () => {
      etat = {
        secretRequest: {
          id: "demande-1",
          status: "failed",
          problem: "field-gone",
        },
      };
      return refus("computer.secret_field_gone")();
    };
    await userEvent.type(champ, "valeur-temoin");
    await userEvent.click(
      vue.getByRole("button", { name: "Envoyer à la page" }),
    );
    await waitFor(() => expect(vue.queryByLabelText(CHAMP)).toBeNull());
    expect(vue.getByRole("alert").textContent).toContain(
      "Rien n'a été saisi : le champ n'est plus dans la page.",
    );
    expect(vue.container.innerHTML).not.toContain("valeur-temoin");
    return vue;
  }
  const relu = { timeout: 5_000 };

  test.each([
    { id: "demande-2", status: "supplied", by: "p" },
    { id: "demande-2", status: "expired" },
    { id: "demande-2", status: "closed" },
  ] as const)(
    "la raison reste à l'écran jusqu'à la demande suivante, et ne revient pas quand elle finit ($status)",
    async (fin) => {
      const vue = await saisieEchouee();
      etat = attend("demande-2");
      await vue.findByLabelText(CHAMP, undefined, relu);
      expect(vue.queryByRole("alert")).toBeNull();
      etat = { secretRequest: fin };
      await waitFor(() => expect(vue.queryByLabelText(CHAMP)).toBeNull(), relu);
      expect(vue.queryByRole("alert")).toBeNull();
    },
    15_000,
  );

  test("la personne prend la main puis la rend : la raison ne revient pas", async () => {
    const vue = await saisieEchouee();
    const echouee = etat;
    etat = { ...echouee, holder: "human" };
    await waitFor(
      () =>
        expect(
          vue.queryByRole("button", { name: "Prendre la main" }),
        ).toBeNull(),
      relu,
    );
    expect(vue.queryByRole("alert")).toBeNull();
    etat = echouee;
    await vue.findByRole("button", { name: "Prendre la main" }, relu);
    expect(vue.queryByRole("alert")).toBeNull();
  }, 15_000);
});
