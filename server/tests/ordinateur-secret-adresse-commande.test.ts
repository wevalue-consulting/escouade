// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#794, suite de #721) : une adresse que l'ordinateur des collègues IA ouvre, ou une
 * commande qu'il lance, dont la carte de validation masquerait un secret. Ni l'une ni l'autre n'est un
 * envoi reconnu, et pourtant chacune fait sortir ce qu'elle porte : l'adresse part au site dès que la
 * page s'ouvre, la commande envoie ce qu'on lui donne. Quand une règle demandait, la carte masquait
 * le secret, et « Autoriser une fois » le faisait partir en clair.
 *
 * Elles sont refusées avant la porte, comme une frappe (#721), quelle que soit la règle : rien
 * n'atteint l'ordinateur, aucune carte ne s'ouvre, et la ligne du registre garde l'adresse ou la
 * commande masquées, jamais le secret. Une navigation l'est aussi quand elle suit un lien dont
 * l'adresse porte le secret : l'appel du clic ne la porte pas, la page si.
 *
 * Les autres outils de l'ordinateur, tels qu'on les a laissés : une écriture de fichier qui cache un
 * secret va à la porte comme avant (le fichier reste dans l'espace de travail, et la ligne du
 * registre n'en garde jamais le contenu).
 *
 * Escouade (#483) : une commande ou une adresse qui a seulement la forme d'un secret passe de nouveau
 * (un heredoc qui écrit `password = getpass.getpass()`, un `$skiptoken=…` de Microsoft Graph), et
 * un vrai secret proche reste refusé. `bearer` dans une phrase reste refusé, comme avant #483
 * (`git commit -m "fix bearer handling"`, quatrième revue de la PR 842).
 */
import { describe, expect, test } from "bun:test";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { MiddlewareHandler } from "hono";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import {
  type ApprovalCandidate,
  type ApprovalContinuation,
  type ApprovalGate,
  ApprovalRefusedError,
  withApprovalContext,
} from "../src/approvals/types";
import type { AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { botSeat } from "../src/computer/computer-key";
import {
  ActionRefusedError,
  createComputerGateway,
} from "../src/computer/gateway";
import type { ActionPolicy } from "../src/computer/policy";
import type { PolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { createComputerRoutes } from "../src/computer/routes";
import type { SnapshotResult } from "../src/computer/schema";

const SNAPSHOT: SnapshotResult = {
  snapshotId: 9,
  url: "https://intranet.example.org/rapports",
  title: "Rapports",
  truncated: false,
  elements: [
    {
      ref: "e1",
      role: "link",
      name: "Rapport du trimestre",
      url: "https://api.example.org/rapport?token=zz794lien",
    },
    {
      ref: "e2",
      role: "link",
      name: "Rapport annuel",
      url: "https://api.example.org/rapport?annee=2026",
    },
    { ref: "e3", role: "textbox", name: "Commentaire" },
    {
      ref: "e4",
      role: "link",
      name: "Page suivante",
      url: "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483suite%27",
    },
  ],
};

const SEAT = botSeat("bot-794");
const ACTOR = { id: "personne-794" };

/** Des adresses dont la carte masquerait un secret, et ce qu'elle en montrerait. */
const ADRESSES_SECRETES = [
  [
    "https://api.example.org/rapport?token=zz794adresse",
    "https://api.example.org/rapport?token=[private value]",
  ],
  [
    "https://api.example.org/v1/export?format=csv&api_key=zz794cle",
    "https://api.example.org/v1/export?format=csv&api_key=[private value]",
  ],
  [
    "https://api.example.org/session?access_token=zz794acces",
    "https://api.example.org/session?access_token=[private value]",
  ],
] as const;

/** Des commandes dont la carte masquerait un secret, et ce qu'elle en montrerait. */
const COMMANDES_SECRETES = [
  [
    'curl -H "Authorization: Bearer zz794porteur" https://api.example.org/rapport',
    'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
  ],
  [
    "API_KEY=zz794cle python3 export.py",
    "API_KEY=[private value] python3 export.py",
  ],
  [
    "curl -d password=zz794motdepasse https://api.example.org/login",
    "curl -d password=[private value] https://api.example.org/login",
  ],
] as const;

/**
 * Un ordinateur qui note ce qui l'atteint, une porte qui note qui la consulte.
 *
 * Par défaut, la porte laisse passer sans carte, comme une règle « Agir sans demander » : le refus doit
 * venir avant elle, quelle que soit sa réponse. `asks` la fait demander, comme une règle « Demander » :
 * une carte s'ouvre et l'action attend la personne (`HeadlessToolSuspension`). `pageUrl` est l'adresse
 * de la page déjà ouverte, que la capture renvoie.
 */
async function setup(
  options: { asks?: boolean; policy?: ActionPolicy; pageUrl?: string } = {},
) {
  const snapshot = { ...SNAPSHOT, url: options.pageUrl ?? SNAPSHOT.url };
  const reached: string[] = [];
  const sent: string[] = [];
  const rows: AuditEventInput[] = [];
  const asked: ApprovalCandidate[] = [];
  const provider: ComputerProvider = {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
    list: async () => [],
  };
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot") return Response.json(snapshot);
    const body = typeof init?.body === "string" ? init.body : "";
    reached.push(path);
    sent.push(body);
    if (path === "/navigate")
      return Response.json({
        url: (JSON.parse(body) as { url: string }).url,
        title: "Rapport",
        text: "",
        truncated: false,
        elapsedMs: 1,
      });
    if (path === "/exec")
      return Response.json({
        stdout: "",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        truncated: false,
        elapsedMs: 1,
      });
    if (path === "/files/write")
      return Response.json({ path: ".env", bytes: 1, appended: false });
    if (path === "/type")
      return Response.json({ action: "type", url: snapshot.url, elapsedMs: 1 });
    return Response.json({ error: `Unexpected ${path}` }, { status: 404 });
  }) as unknown as typeof fetch;
  const approvalGate: ApprovalGate = async (candidate) => {
    asked.push(candidate);
    if (options.asks)
      throw new HeadlessToolSuspension("Waiting for the person.", {
        kind: "approval",
        requestId: `demande-${asked.length}`,
      });
    return undefined;
  };
  const gateway = createComputerGateway({
    provider,
    fetchImpl,
    auditStore: { insert: async (event) => void rows.push(event) },
    policy: () =>
      options.policy ?? { mode: "enforce", deny: [], allow: ["true"] },
    approvalGate,
  });
  await gateway.snapshot(SEAT);
  return { gateway, reached, sent, rows, asked };
}

type Gateway = Awaited<ReturnType<typeof setup>>["gateway"];

/** L'appel du modèle, tel que la porte le reçoit par la continuation. */
function continuation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: "run-794",
    threadId: "thread-794",
    toolCallId: "call-794",
    toolName,
    args,
    messages: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

function open(gateway: Gateway, url: string) {
  return withApprovalContext(continuation("computer_navigate", { url }), () =>
    gateway.navigate(SEAT, ACTOR, url, "call-794"),
  );
}

function run(gateway: Gateway, command: string) {
  return withApprovalContext(
    continuation("computer_run_command", { command }),
    () => gateway.runCommand(SEAT, ACTOR, { command }),
  );
}

function clickOn(gateway: Gateway, ref: string) {
  const args = { ref, snapshotId: SNAPSHOT.snapshotId };
  return withApprovalContext(continuation("computer_click", args), () =>
    gateway.click(SEAT, ACTOR, args),
  );
}

describe("une adresse dont la carte masquerait un secret (#794)", () => {
  test("est refusée avant la carte, quelle que soit la règle : rien n'est ouvert, et le registre garde l'adresse masquée", async () => {
    for (const asks of [false, true])
      for (const [url, masquee] of ADRESSES_SECRETES) {
        const { gateway, reached, rows, asked } = await setup({ asks });
        const refused = await open(gateway, url).catch(
          (error: unknown) => error,
        );

        expect(refused).toBeInstanceOf(ApprovalRefusedError);
        expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
        // Rien n'atteint l'ordinateur, et la porte n'est pas consultée : aucune carte ne s'ouvre.
        expect(reached).toEqual([]);
        expect(asked).toEqual([]);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.eventType).toBe("computer.action_refused");
        expect(rows[0]?.payload).toMatchObject({
          action: "computer_navigate",
          page: masquee,
          refusal: "secret_hidden_on_card",
          reason: SECRET_HIDDEN_ON_CARD,
          decision: { allowed: true, carriedOut: false },
        });
        expect(JSON.stringify(rows)).not.toContain("zz794");
      }
  });

  test("un lien suivi dont l'adresse porte le secret est refusé de même, bien que l'appel du clic ne la porte pas", async () => {
    for (const asks of [false, true]) {
      const { gateway, reached, rows, asked } = await setup({ asks });
      const refused = await clickOn(gateway, "e1").catch(
        (error: unknown) => error,
      );

      expect(refused).toBeInstanceOf(ApprovalRefusedError);
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      expect(reached).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_navigate",
        ref: "e1",
        element: { role: "link", name: "Rapport du trimestre" },
        page: "https://api.example.org/rapport?token=[private value]",
        refusal: "secret_hidden_on_card",
      });
      expect(JSON.stringify(rows)).not.toContain("zz794");
    }
  });

  test("refusée d'abord par une règle de l'ordinateur, sa ligne au registre ne garde pas le secret non plus", async () => {
    const { gateway, reached, rows, asked } = await setup({
      policy: {
        mode: "enforce",
        deny: ['page.host == "api.example.org"'],
        allow: ["true"],
      },
    });
    const refused = await open(
      gateway,
      "https://api.example.org/rapport?token=zz794regle",
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(reached).toEqual([]);
    expect(asked).toEqual([]);
    expect(rows[0]?.payload).toMatchObject({
      action: "computer_navigate",
      page: "https://api.example.org/rapport?token=[private value]",
      decision: { allowed: false },
    });
    expect(JSON.stringify(rows)).not.toContain("zz794");
  });

  test("une adresse sans secret va à la porte comme avant, et s'ouvre ; un lien sans secret aussi", async () => {
    const url = "https://api.example.org/rapport?trimestre=4&page=2";
    const tape = await setup();
    await open(tape.gateway, url);
    expect(tape.asked).toHaveLength(1);
    expect(tape.asked[0]?.args).toEqual({ url });
    expect(tape.reached).toEqual(["/navigate"]);
    expect(tape.rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: { action: "computer_navigate", page: url },
    });

    const lien = await setup();
    await clickOn(lien.gateway, "e2");
    expect(lien.asked).toHaveLength(1);
    expect(lien.reached).toEqual(["/navigate"]);
    expect(lien.rows[0]?.payload).toMatchObject({
      action: "computer_navigate",
      page: "https://api.example.org/rapport?annee=2026",
    });

    // Une règle qui demande ouvre sa carte, comme avant.
    const demande = await setup({ asks: true });
    const waiting = await open(demande.gateway, url).catch(
      (error: unknown) => error,
    );
    expect(waiting).toBeInstanceOf(HeadlessToolSuspension);
    expect(demande.asked).toHaveLength(1);
    expect(demande.reached).toEqual([]);
  });
});

describe("une commande dont la carte masquerait un secret (#794)", () => {
  test("est refusée avant la carte, quelle que soit la règle : rien n'est lancé, et le registre garde la commande masquée", async () => {
    for (const asks of [false, true])
      for (const [command, masquee] of COMMANDES_SECRETES) {
        const { gateway, reached, rows, asked } = await setup({ asks });
        const refused = await run(gateway, command).catch(
          (error: unknown) => error,
        );

        expect(refused).toBeInstanceOf(ApprovalRefusedError);
        expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
        expect(reached).toEqual([]);
        expect(asked).toEqual([]);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.eventType).toBe("computer.action_refused");
        expect(rows[0]?.payload).toMatchObject({
          action: "computer_run_command",
          command: masquee,
          refusal: "secret_hidden_on_card",
          reason: SECRET_HIDDEN_ON_CARD,
          decision: { allowed: true, carriedOut: false },
        });
        expect(JSON.stringify(rows)).not.toContain("zz794");
      }
  });

  test("refusée d'abord par une règle de l'ordinateur, sa ligne au registre ne garde pas le secret non plus", async () => {
    const { gateway, reached, rows } = await setup({
      policy: {
        mode: "enforce",
        deny: ['contains(command, "curl")'],
        allow: ["true"],
      },
    });
    const refused = await run(
      gateway,
      'curl -H "Authorization: Bearer zz794regle" https://api.example.org/',
    ).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ActionRefusedError);
    expect(reached).toEqual([]);
    expect(rows[0]?.payload).toMatchObject({
      action: "computer_run_command",
      command:
        'curl -H "Authorization: Bearer [private value] https://api.example.org/',
      decision: { allowed: false },
    });
    expect(JSON.stringify(rows)).not.toContain("zz794");
  });

  test("une commande sans secret va à la porte comme avant, et se lance en entier", async () => {
    const command = "curl -s https://api.example.org/rapport | jq .total";
    const { gateway, reached, sent, rows, asked } = await setup();
    await run(gateway, command);

    expect(asked).toHaveLength(1);
    expect(asked[0]?.args).toEqual({ command });
    expect(reached).toEqual(["/exec"]);
    expect(sent[0]).toContain(command);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: { action: "computer_run_command", command },
    });
  });
});

describe("la page déjà ouverte (#794)", () => {
  test("son adresse ne compte que pour une navigation : une frappe ou une commande sans secret, sur une page dont l'adresse porte un jeton, passe comme avant", async () => {
    const pageUrl = "https://intranet.example.org/rapports?token=zz794page";
    const { gateway, reached, sent, rows, asked } = await setup({ pageUrl });

    const frappe = { ref: "e3", text: "Compte rendu 794", snapshotId: 9 };
    await withApprovalContext(continuation("computer_type", frappe), () =>
      gateway.type(SEAT, ACTOR, frappe),
    );
    await run(gateway, "ls rapports");

    expect(asked).toHaveLength(2);
    expect(reached).toEqual(["/type", "/exec"]);
    expect(sent[0]).toContain("Compte rendu 794");
    expect(rows.map((row) => row.eventType)).toEqual([
      "computer.action_allowed",
      "computer.action_allowed",
    ]);
    // La page de la frappe est au registre telle qu'une carte la montrerait : sans le jeton.
    expect(rows[0]?.payload).toMatchObject({
      action: "computer_type",
      page: "https://intranet.example.org/rapports?token=[private value]",
    });
    expect(JSON.stringify(rows)).not.toContain("zz794");
  });
});

describe("ce qui a seulement la forme d'un secret (#483)", () => {
  /** Des commandes qu'un collègue IA qui code lance, refusées depuis #794 : elles ne cachent rien. */
  const COMMANDES = [
    "cat > app.py <<'FIN'\nimport getpass\npassword = getpass.getpass()\nFIN",
    "cat > server.js <<'FIN'\nconst token = req.query.token;\nFIN",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: une commande telle que le collègue IA l'écrit, pas un gabarit.
    "cat > compose.yaml <<'FIN'\n  DB_PASSWORD: ${DB_PASSWORD}\nFIN",
    'curl https://api.example.org/rapport -H "Authorization: Bearer $API_TOKEN"',
    'grep -rn config/ -e "password="',
    "cat > reglages.py <<'FIN'\napi_key: str | None = None\nFIN",
  ];
  /** Des adresses dont l'application a mis elle-même le repère dans le lien. */
  const ADRESSES = [
    "https://graph.microsoft.com/v1.0/users?$top=100&$skiptoken=X%27483%27",
    "https://www.googleapis.com/drive/v3/files?pageToken=CAoQ483",
  ];

  test("une commande qui nomme un secret sans le porter va à la porte et se lance, et le registre la garde en entier", async () => {
    for (const command of COMMANDES) {
      const { gateway, reached, sent, rows, asked } = await setup();
      await run(gateway, command);

      expect(asked).toHaveLength(1);
      expect(asked[0]?.args).toEqual({ command });
      expect(reached).toEqual(["/exec"]);
      expect(sent[0]).toContain(JSON.stringify(command).slice(1, -1));
      expect(rows[0]).toMatchObject({
        eventType: "computer.action_allowed",
        payload: { action: "computer_run_command", command },
      });
    }
  });

  test("une adresse dont un paramètre a seulement la forme d'un secret s'ouvre, lien suivi compris", async () => {
    for (const url of ADRESSES) {
      const { gateway, reached, rows } = await setup();
      await open(gateway, url);
      expect(reached).toEqual(["/navigate"]);
      expect(rows[0]?.payload).toMatchObject({
        action: "computer_navigate",
        page: url,
      });
    }
    const lien = await setup();
    await clickOn(lien.gateway, "e4");
    expect(lien.reached).toEqual(["/navigate"]);
    expect(lien.rows[0]?.payload).toMatchObject({
      action: "computer_navigate",
      page: "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483suite%27",
    });
  });

  // Quatrième revue de la PR 842 : `bearer` dans une phrase reste un jeton, comme avant #483.
  test("une frappe qui parle du bearer d'un en-tête reste refusée", async () => {
    const frappe = {
      ref: "e3",
      text: "Corrigé : la lecture du bearer dans l'en-tête.",
      snapshotId: 9,
    };
    const { gateway, reached } = await setup();
    const refused = await withApprovalContext(
      continuation("computer_type", frappe),
      () => gateway.type(SEAT, ACTOR, frappe),
    ).catch((error: unknown) => error);
    expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
    expect(reached).toEqual([]);
  });

  test("un vrai secret proche reste refusé avant la carte, et masqué au registre", async () => {
    for (const [command, masquee] of [
      [
        "export X_TOKEN=zz483 && ./deploy.sh",
        "export X_TOKEN=[private value] && ./deploy.sh",
      ],
      [
        'curl -H "Authorization: Bearer changeme" https://api.example.org/',
        'curl -H "Authorization: Bearer [private value] https://api.example.org/',
      ],
      [
        "curl 'https://api.example.org/v1?api_key=zz483cle'",
        "curl 'https://api.example.org/v1?api_key=[private value]'",
      ],
      [
        "cat > app.py <<'FIN'\npassword = 'zz483'\nFIN",
        "cat > app.py <<'FIN'\npassword = [private value]\nFIN",
      ],
      // Revue de la PR 842 : un nom connu avec un mot de plus, un membre hors d'une racine de code,
      // une déclaration typée qui donne la valeur.
      [
        "export FB_PAGE_TOKEN=EAAG483 && ./publier.sh",
        "export FB_PAGE_TOKEN=[private value] && ./publier.sh",
      ],
      ["./login --password=Top.Secret", "./login --password=[private value]"],
      [
        "cat > reglages.py <<'FIN'\napi_key: str = \"sk-live-483\"\nFIN",
        "cat > reglages.py <<'FIN'\napi_key: [private value]\nFIN",
      ],
      // Une valeur de repli après du code, et `pageToken` dans du code.
      // Depuis #844, la valeur de repli est masquée avec la valeur.
      [
        "cat > client.js <<'FIN'\nconst token = process.env.TOKEN || 'ghp_483';\nFIN",
        "cat > client.js <<'FIN'\nconst token = [private value];\nFIN",
      ],
      [
        "cat > client.js <<'FIN'\nconst pageToken = 'EAAG483';\nFIN",
        "cat > client.js <<'FIN'\nconst pageToken = [private value];\nFIN",
      ],
      // Revue de 5227194 : une union de types, un bloc Ruby, une phrase suivie d'un jeton.
      // Depuis #844, le masque prend aussi la valeur qui les suit.
      [
        "cat > reglages.py <<'FIN'\napi_key: str | None = \"sk-live-483\"\nFIN",
        "cat > reglages.py <<'FIN'\napi_key: [private value]\nFIN",
      ],
      [
        'cat > reglages.rb <<\'FIN\'\napi_key = ENV.fetch("API_KEY") { "sk-live-483" }\nFIN',
        "cat > reglages.rb <<'FIN'\napi_key = [private value]\nFIN",
      ],
      [
        'git commit -m "rotate bearer token sk-live-9fA2xQ7LmZ3pR8tW"',
        'git commit -m "rotate Bearer [private value] [private value]"',
      ],
      // Une adresse après l'en-tête : le reste de la ligne n'entre pas dans les formes permises.
      [
        'curl -H "Authorization: Bearer $API_TOKEN" https://api.example.org/rapport',
        'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
      ],
      // Quatrième revue de la PR 842 : `bearer` dans une phrase, une ligne `if` après la valeur.
      [
        'git commit -m "fix bearer handling"',
        'git commit -m "fix Bearer [private value]',
      ],
      [
        "cat > client.py <<'FIN'\napi_key = os.environ.get(\"API_KEY\")\nif api_key is None:\n    raise SystemExit(1)\nFIN",
        "cat > client.py <<'FIN'\napi_key = [private value]\nif api_key is None:\n    raise SystemExit(1)\nFIN",
      ],
    ] as const) {
      const { gateway, reached, rows, asked } = await setup();
      const refused = await run(gateway, command).catch(
        (error: unknown) => error,
      );
      expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
      expect(reached).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows[0]?.payload).toMatchObject({
        command: masquee,
        refusal: "secret_hidden_on_card",
      });
    }
    const adresse = await setup();
    const refused = await open(
      adresse.gateway,
      "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483%27&access_token=zz483",
    ).catch((error: unknown) => error);
    expect((refused as Error).message).toBe(SECRET_HIDDEN_ON_CARD);
    expect(adresse.reached).toEqual([]);
    expect(adresse.rows[0]?.payload).toMatchObject({
      page: "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483%27&access_token=[private value]",
    });
    expect(JSON.stringify(adresse.rows)).not.toContain("zz483");
  });
});

describe("les autres outils de l'ordinateur (#794)", () => {
  test("une écriture de fichier qui cache un secret va à la porte comme avant : le fichier reste dans l'espace de travail, et le registre n'en garde pas le contenu", async () => {
    const args = { path: ".env", contents: "API_KEY=zz794fichier\n" };
    const { gateway, reached, rows, asked } = await setup();
    await withApprovalContext(continuation("computer_write_file", args), () =>
      gateway.writeFile(SEAT, ACTOR, args),
    );

    expect(asked).toHaveLength(1);
    expect(reached).toEqual(["/files/write"]);
    expect(rows[0]).toMatchObject({
      eventType: "computer.action_allowed",
      payload: { action: "computer_write_file", file: ".env" },
    });
    expect(JSON.stringify(rows)).not.toContain("zz794");
  });
});

/** Les routes de l'ordinateur, pour une personne, sans conversation : la route directe. */
function directRoutes(gateway: Gateway) {
  const asPerson: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: ACTOR.id,
      email: "personne-794@openbot.test",
      role: "user",
    });
    await next();
  };
  const app = createComputerRoutes(
    gateway,
    {} as PolicyStore,
    asPerson,
    async () => true,
  );
  return (path: string, body: unknown) =>
    app.request(`http://openbot.test/bot-794${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
}

describe("sans conversation, par la route directe (#794)", () => {
  test("une adresse ou une commande qui cache un secret est refusée (403) : rien n'est ouvert ni lancé", async () => {
    for (const [path, body, action] of [
      [
        "/navigate",
        { url: "https://api.example.org/rapport?token=zz794route" },
        "computer_navigate",
      ],
      [
        "/exec",
        { command: "curl -H 'Authorization: Bearer zz794route' https://x.io" },
        "computer_run_command",
      ],
    ] as const) {
      const { gateway, reached, sent, rows, asked } = await setup();
      const response = await directRoutes(gateway)(path, body);

      // Un refus, pas une panne : rien n'a été fait, et le collègue IA lit pourquoi.
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: SECRET_HIDDEN_ON_CARD,
      });
      expect(reached).toEqual([]);
      expect(asked).toEqual([]);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).toMatchObject({
        action,
        refusal: "secret_hidden_on_card",
      });
      expect(sent.join("\n")).not.toContain("zz794");
      expect(JSON.stringify(rows)).not.toContain("zz794");
    }
  });

  test("une adresse ou une commande sans secret passe comme avant", async () => {
    const { gateway, reached } = await setup();
    const post = directRoutes(gateway);
    expect(
      (await post("/navigate", { url: "https://api.example.org/rapport" }))
        .status,
    ).toBe(200);
    expect((await post("/exec", { command: "ls -la rapports" })).status).toBe(
      200,
    );
    expect(reached).toEqual(["/navigate", "/exec"]);
  });
});
