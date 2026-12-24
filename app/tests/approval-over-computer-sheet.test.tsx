import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ConversationApprovals,
  InlineApproval,
} from "@/components/approvals/inline-approval";
import { ApprovalCard, ChoiceCard } from "@/components/gallery/decisions";
import { DetailPanel } from "@/components/layout/detail-panel";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/*
 * A Bot's screen opens itself while the Bot works. On a narrow window it opens as a sheet over the
 * whole conversation, and when the Bot then stopped to ask (clicking Delete always asks), the
 * "Waiting on you" card sat in the conversation under the sheet, blurred, until the person thought
 * to close the Computer. A waiting approval is never hidden: the sheet draws it too.
 */

class Observer implements ResizeObserver {
  static targets = new Map<Element, Observer>();
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    Observer.targets.set(target, this);
  }
  unobserve(target: Element) {
    Observer.targets.delete(target);
  }
  disconnect() {
    for (const [target, observer] of Observer.targets) {
      if (observer === this) Observer.targets.delete(target);
    }
  }
  resize(target: Element, width: number) {
    this.callback(
      [
        {
          target,
          contentRect: new DOMRect(0, 0, width, 640),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      this,
    );
  }
}

let originalObserver: typeof ResizeObserver;
const originalFetch = global.fetch;
beforeAll(() => {
  GlobalRegistrator.register();
  originalObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = Observer;
});
afterEach(() => {
  cleanup();
  Observer.targets.clear();
  setLocale("en");
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.ResizeObserver = originalObserver;
  GlobalRegistrator.unregister();
});

/** A pending request as `GET /api/approvals` returns it. */
const request = (id: string, toolCallId: string, threadId: string) => ({
  id,
  status: "pending",
  createdAt: "2026-11-06T10:00:00Z",
  action: {
    botId: "claude-sdk",
    toolRef: "computer_click",
    effect: "write",
    scope: "browser",
    threadId,
    toolCallId,
    args: { ref: "e12" },
    target: { url: "https://the-internet.herokuapp.com/add_remove_elements/" },
    policy: {
      behaviour: "ask",
      source: "safety",
      reason: "Deleting something asks you first.",
    },
  },
});

const decisions: { url: string; body: unknown }[] = [];
function serving(
  requests: unknown[] = [
    request("delete-request", "delete-call", "thread-here"),
    request("elsewhere-request", "elsewhere-call", "thread-elsewhere"),
  ],
  firstDecision?: Promise<Response>,
) {
  decisions.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") {
      decisions.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      });
      if (decisions.length === 1 && firstDecision) return firstDecision;
      return Response.json({ ok: true });
    }
    if (url === "/api/approvals")
      return Response.json({
        enabled: true,
        rules: [],
        teamRules: [],
        questions: [],
        requests,
      });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

/** The conversation, its Delete click waiting in the transcript, with the Computer open beside it. */
function draw(ids = ["delete-request"]) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <DetailPanel
        detail={<p>Browser preview</p>}
        onClose={() => {}}
        open
        title="Computer"
        waiting={<ConversationApprovals threadId="thread-here" />}
      >
        <section aria-label="Conversation">
          {ids.map((id) => (
            <InlineApproval key={id} fallback={null} approvalId={id} />
          ))}
        </section>
      </DetailPanel>
    </QueryClientProvider>,
  );
}

async function resize(container: HTMLElement, width: number) {
  const target = container.firstElementChild;
  if (!target) throw new Error("Panel root missing");
  await act(async () => {
    Observer.targets.get(target)?.resize(target, width);
  });
}

test("on a narrow window the Computer sheet shows the approval it covers, and answers it there", async () => {
  serving();
  const view = draw();
  await resize(view.container, 560);
  const sheet = await view.findByRole("dialog", { name: "Computer" });
  const card = await within(sheet).findByRole("region", {
    name: "Waiting for your approval",
  });
  expect(
    within(card).getByText("Deleting something asks you first."),
  ).toBeTruthy();
  expect(
    within(card)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual([
    "Allow once",
    "Allow for this conversation",
    "Always allow here",
    "Deny",
  ]);
  // Only this conversation's: an approval waiting in another one is not drawn here.
  expect(
    within(sheet).getAllByRole("region", { name: "Waiting for your approval" }),
  ).toHaveLength(1);
  expect(within(sheet).getByText("Browser preview")).toBeTruthy();

  fireEvent.click(within(card).getByRole("radio", { name: "Allow once" }));
  fireEvent.click(within(card).getByRole("button", { name: "Allow once" }));
  await waitFor(() =>
    expect(decisions).toContainEqual({
      url: "/api/approvals/delete-request/decision",
      body: { decision: "allow_once" },
    }),
  );
});

test("beside a wide conversation the card is already in view, and the pane does not repeat it", async () => {
  serving();
  const view = draw();
  await resize(view.container, 1200);
  await view.findByRole("region", { name: "Waiting for your approval" });
  expect(view.queryByRole("dialog")).toBeNull();
  expect(view.getByText("Browser preview")).toBeTruthy();
  expect(
    view.getAllByRole("region", { name: "Waiting for your approval" }),
  ).toHaveLength(1);
  expect(
    within(view.getByRole("region", { name: "Conversation" })).getByRole(
      "region",
      { name: "Waiting for your approval" },
    ),
  ).toBeTruthy();
});

// La boîte arrive par date décroissante. Les mêmes demandes sont déjà
// présentes dans la conversation que le panneau étroit recouvre.
const meeting = request("invitation", "agenda", "thread-here");
const invitation = {
  ...meeting,
  action: {
    ...meeting.action,
    toolRef: "microsoft-365/create_event",
    scope: "microsoft-365",
    args: { subject: "Réunion", attendees: ["alice@example.test"] },
    policy: {
      behaviour: "ask",
      source: "safety",
      closed: true,
      reason: "Invitation",
    },
  },
};
const command = request("commande", "outil", "thread-here");
const terminal = {
  ...command,
  action: {
    ...command.action,
    toolRef: "computer_run_command",
    args: { command: "echo fictif" },
    scope: "workspace",
  },
};

test("le fil masqué ne peut pas reprendre le clavier au volet, même avec une carte plus récente", async () => {
  setLocale("fr");
  // Seule l'invitation est répétée dans le volet.
  serving([
    {
      ...terminal,
      createdAt: "2026-11-06T10:01:00Z",
      action: { ...terminal.action, toolCallId: undefined },
    },
    invitation,
  ]);
  const view = draw([invitation.id, terminal.id]);
  await resize(view.container, 560);
  const sheet = await view.findByRole("dialog", { name: "Computer" });
  await within(sheet).findByText("Invitation");
  expect(within(sheet).getAllByRole("radio")).toHaveLength(2);
  const user = userEvent.setup({ document });
  await user.keyboard("2");
  expect(
    within(sheet).getByRole("radio", { checked: true }).getAttribute("value"),
  ).toBe("deny");
  expect(view.container.querySelector("input:checked")).toBeNull();
  await resize(view.container, 1200);
  await user.keyboard("4{Enter}");
  await settleReactWork();
  expect(decisions).toEqual([
    { url: "/api/approvals/commande/decision", body: { decision: "deny" } },
  ]);
});

for (const recent of [invitation, terminal]) {
  const older = recent === invitation ? terminal : invitation;
  const requests = [{ ...recent, createdAt: "2026-11-06T10:01:00Z" }, older];
  async function panel(firstDecision?: Promise<Response>) {
    setLocale("fr");
    serving(requests, firstDecision);
    const view = draw([older.id, recent.id]);
    await resize(view.container, 560);
    const sheet = await view.findByRole("dialog", { name: "Computer" });
    const cards = await within(sheet).findAllByRole("region", {
      name: "En attente de votre validation",
    });
    expect(cards).toHaveLength(2);
    return { view, sheet, cards };
  }
  test(`panneau : les raccourcis ciblent la demande la plus récente (${recent.id})`, async () => {
    const { cards } = await panel();
    expect(
      cards.map((card) => within(card).getAllByRole("radio").length),
    ).toEqual(recent === invitation ? [4, 2] : [2, 4]);
    const user = userEvent.setup({ document });
    await user.keyboard(recent === invitation ? "2{Enter}" : "4{Enter}");
    await settleReactWork();
    expect(decisions).toEqual([
      {
        url: `/api/approvals/${recent.id}/decision`,
        body: { decision: "deny" },
      },
    ]);
  });
  for (const key of ["1", "2", "4"]) {
    test(`panneau : le chiffre ${key} depuis le bouton de ${older.id} ne confirme aucun des deux choix`, async () => {
      const { view, cards } = await panel();
      const old = cards[0];
      if (!old) throw new Error("Carte absente");
      const user = userEvent.setup({ document });
      within(old).getByRole("region").focus();
      await user.keyboard(older === terminal ? "3" : "1");
      await user.tab();
      const button = within(old).getByRole("button");
      expect(document.activeElement).toBe(button);
      await user.keyboard(key);
      // Maintenir la touche ne doit pas transformer un raccourci ambigu
      // en choix explicite quand le focus revient aux réponses.
      const focused = document.activeElement;
      if (!focused) throw new Error("Focus absent");
      fireEvent.keyDown(focused, { key, code: `Digit${key}`, repeat: true });
      await user.keyboard("{Enter}");
      await settleReactWork();
      expect(decisions).toEqual([]);
      expect(
        view.queryAllByRole("radio", { checked: true, hidden: true }),
      ).toHaveLength(0);
      expect(button.hasAttribute("disabled")).toBe(true);
    });
  }
  for (const shiftKey of [true, false]) {
    test(`volet : le refus global reste sur ${recent.id} après une erreur sur la commande (Maj ${shiftKey})`, async () => {
      const response = Promise.withResolvers<Response>();
      const { view, sheet } = await panel(response.promise);
      const user = userEvent.setup({ document });
      within(sheet)
        .getByRole("region", { name: /^Ce qui serait envoyé/ })
        .focus();
      await user.keyboard("4{Enter}");
      await within(sheet).findByRole("button", {
        name: "Enregistrement de la décision…",
      });
      await user.click(within(sheet).getByText("Invitation"));
      if (recent === terminal) {
        // La commande la plus récente est en cours d'envoi. Le raccourci
        // ne doit pas passer à l'invitation ni à la copie sous le volet.
        await user.keyboard("2{Enter}");
        expect(view.container.querySelector("input:checked")).toBeNull();
        expect(decisions).toHaveLength(1);
      }
      response.resolve(
        Response.json({ error: "Indisponible" }, { status: 503 }),
      );
      await within(sheet).findByRole("alert");
      await user.click(within(sheet).getByText("Invitation"));
      const target = document.activeElement;
      if (!target) throw new Error("Focus absent");
      const key = recent === invitation ? "2" : "4";
      fireEvent.keyDown(target, { key, code: `Digit${key}`, shiftKey });
      fireEvent.keyUp(target, { key, code: `Digit${key}`, shiftKey });
      expect(
        within(sheet)
          .getByRole("radio", { checked: true })
          .getAttribute("value"),
      ).toBe("deny");
      expect(view.container.querySelector("input:checked")).toBeNull();
      await user.keyboard("{Enter}");
      await settleReactWork();
      expect(decisions).toEqual([
        { url: "/api/approvals/commande/decision", body: { decision: "deny" } },
        {
          url: `/api/approvals/${recent.id}/decision`,
          body: { decision: "deny" },
        },
      ]);
    });
  }
  if (recent === terminal) {
    test("panneau : un chiffre hors des choix de l'invitation ne choisit pas une règle pour la commande", async () => {
      const { view, sheet } = await panel();
      const details = within(sheet).getByRole("region", {
        name: /^Détails de l'événement/,
      });
      details.focus();
      const user = userEvent.setup({ document });
      await user.keyboard("3{Enter}");
      await settleReactWork();
      expect(
        view.queryAllByRole("radio", { checked: true, hidden: true }),
      ).toHaveLength(0);
      expect(decisions).toEqual([]);
    });
  }
  for (const target of [invitation, terminal]) {
    for (const source of ["détails", "radio"]) {
      for (const azerty of [false, true]) {
        test(`panneau : refuser ${target.id} depuis ${source}, ${recent.id} en dernier, Maj ${azerty}`, async () => {
          const { view, sheet } = await panel();
          const details = within(sheet).getByRole("region", {
            name:
              target === invitation
                ? /^Détails de l'événement/
                : /^Ce qui serait envoyé/,
          });
          const card = details.closest("figure");
          if (!card) throw new Error("Carte absente");
          const start =
            source === "détails"
              ? details
              : within(card).getAllByRole("radio")[0];
          if (!start) throw new Error("Choix absent");
          start.focus();
          expect(document.activeElement).toBe(start);
          const user = userEvent.setup({ document });
          const key = target === invitation ? "2" : "4";
          if (azerty) {
            const digit = { key, code: `Digit${key}`, shiftKey: true };
            fireEvent.keyDown(start, digit);
            fireEvent.keyUp(start, digit);
          } else await user.keyboard(key);
          expect(document.activeElement).toBe(
            within(card).getByRole("radio", { checked: true }),
          );
          expect(view.container.querySelector("input:checked")).toBeNull();
          await user.keyboard("{Enter}");
          await settleReactWork();
          expect(decisions).toEqual([
            {
              url: `/api/approvals/${target.id}/decision`,
              body: { decision: "deny" },
            },
          ]);
        });
      }
    }
  }
}

for (const mode of ["click", "key", "shift"])
  for (const draft of [true, false])
    for (const held of [true, false])
      test(`Retour du volet vers la galerie sans confirmation (brouillon ${draft}, touche maintenue ${held}, ${mode})`, async () => {
        serving([invitation]);
        const answers: unknown[] = [];
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const app = (open: boolean) => (
          <QueryClientProvider client={client}>
            <DetailPanel
              detail={<p>Browser preview</p>}
              onClose={() => {}}
              open={open}
              title="Computer"
              waiting={<ConversationApprovals threadId="thread-here" />}
            >
              <ApprovalCard
                status="executing"
                result={undefined}
                args={{ title: "Rembourser ?", summary: "Confirmer." }}
                respond={async (a) => {
                  answers.push(a);
                }}
              />
              <InlineApproval approvalId="invitation" fallback={null} />
            </DetailPanel>
          </QueryClientProvider>
        );
        const view = render(app(true));
        await resize(view.container, 1200);
        const user = userEvent.setup({ document });
        const origin = draft
          ? view.getByRole("textbox")
          : view.getByRole("radio", { name: "Approve" });
        if (draft) await user.type(origin, "Attendre");
        else await user.tab();
        expect(document.activeElement).toBe(origin);
        await resize(view.container, 560);
        const sheet = await view.findByRole("dialog", { name: "Computer" });
        const details = await within(sheet).findByRole("region", {
          name: /^What it would send/,
        });
        details.focus();
        if (mode === "click")
          await user.click(within(sheet).getByRole("radio", { name: "Deny" }));
        else {
          const digit = {
            key: "2",
            code: "Digit2",
            shiftKey: mode === "shift",
          };
          fireEvent.keyDown(details, digit);
          fireEvent.keyUp(document.activeElement!, digit);
        }
        expect(document.activeElement).toBe(
          within(sheet).getByRole("radio", { name: "Deny", checked: true }),
        );
        if (held)
          fireEvent.keyDown(document.activeElement!, {
            code: "Enter",
            key: "Enter",
          });
        await resize(view.container, 1200);
        await settleReactWork();
        expect(document.activeElement).toBe(origin);
        fireEvent.keyDown(document.activeElement!, {
          code: "Enter",
          key: "Enter",
          repeat: held,
        });
        fireEvent.keyUp(document.activeElement!, {
          code: "Enter",
          key: "Enter",
        });
        expect(answers).toEqual([]);
        if (draft) {
          expect((origin as HTMLInputElement).value).toBe("Attendre");
          await user.keyboard(" lundi{Enter}");
          expect(answers).toEqual([
            { decision: "other", note: "Attendre lundi" },
          ]);
        }
      });
for (const number of ["1", "2", "3"])
  test(`Retour du volet vers une commande sans confirmation (choix ${number})`, async () => {
    serving([{ ...invitation, createdAt: "2026-11-06T10:01:00Z" }, terminal]);
    const view = draw(["commande", "invitation"]);
    await resize(view.container, 1200);
    const user = userEvent.setup({ document });
    await settleReactWork();
    const first = within(
      view.getAllByRole("region", { name: "Waiting for your approval" })[0]!,
    );
    first.getByRole("region", { name: /^What it would send/ }).focus();
    await user.keyboard(number);
    const radio = first.getByRole("radio", { checked: true });
    expect(document.activeElement).toBe(radio);
    await resize(view.container, 560);
    const sheet = await view.findByRole("dialog", { name: "Computer" });
    const invite = within(
      (await within(sheet).findByText("Invitation")).closest("figure")!,
    );
    invite.getByRole("region").focus();
    await user.keyboard("2");
    expect(document.activeElement).toBe(
      invite.getByRole("radio", { name: "Deny", checked: true }),
    );
    await resize(view.container, 1200);
    await settleReactWork();

    await user.keyboard("{Enter}");
    await settleReactWork();
    expect(decisions).toEqual([]);
  });

for (const draft of [true, false]) {
  test(`#1112 : le retour au bouton de la question ne l'envoie pas (texte libre ${draft})`, async () => {
    serving([invitation]);
    const answers: unknown[] = [];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <DetailPanel
          detail={<p>Browser preview</p>}
          onClose={() => {}}
          open
          title="Computer"
          waiting={<ConversationApprovals threadId="thread-here" />}
        >
          <ChoiceCard
            status="executing"
            result={undefined}
            args={{
              title: "Transmettre ?",
              options: [
                { id: "yes", label: "Transmettre" },
                { id: "no", label: "Attendre" },
              ],
            }}
            respond={async (a) => {
              answers.push(a);
            }}
          />
          <InlineApproval approvalId="invitation" fallback={null} />
        </DetailPanel>
      </QueryClientProvider>,
    );
    await resize(view.container, 1200);
    const user = userEvent.setup({ document });
    const box = view.getByRole("textbox");
    if (draft) {
      await user.type(box, "Décider lundi");
      await user.tab();
    } else {
      await user.click(view.getByRole("radio", { name: "Attendre" }));
      view.getByRole("button", { name: "Attendre" }).focus();
    }
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: draft ? "Send" : "Attendre" }),
    );
    await resize(view.container, 560);
    const sheet = await view.findByRole("dialog", { name: "Computer" });
    await user.click(await within(sheet).findByRole("radio", { name: "Deny" }));
    await resize(view.container, 1200);
    await settleReactWork();
    await user.keyboard("{Enter}");
    expect(answers).toEqual([]);
    expect(decisions).toEqual([]);
    if (draft) {
      expect((box as HTMLInputElement).value).toBe("Décider lundi");
      await user.click(box);
      await user.tab();
      await user.keyboard("{Enter}");
      expect(answers).toEqual([{ answer: "Décider lundi" }]);
    }
  });
}

test("Escouade (#1917) : dans le volet, le focus reste au volet après une réponse, et un chiffre choisit dans la carte suivante", async () => {
  const requests = [
    { ...terminal, createdAt: "2026-11-06T10:01:00Z" },
    invitation,
  ];
  let release = (_: Response) => {};
  const answered = new Promise<Response>((done) => {
    release = done;
  });
  serving(requests, answered);
  const view = draw([invitation.id, terminal.id]);
  await resize(view.container, 560);
  const sheet = await view.findByRole("dialog", { name: "Computer" });
  await waitFor(() =>
    expect(
      within(sheet).getAllByRole("region", {
        name: "Waiting for your approval",
      }),
    ).toHaveLength(2),
  );
  // La plus ancienne d'abord : la carte d'une invitation n'a que deux choix, dont le refus.
  const [deny] = within(sheet).getAllByRole("radio", { name: "Deny" });
  if (!deny) throw new Error("Refus absent");
  deny.focus();
  fireEvent.keyDown(deny, { key: "2", code: "Digit2" });
  fireEvent.keyDown(document.activeElement ?? deny, {
    key: "Enter",
    code: "Enter",
  });
  await waitFor(() => expect(decisions).toHaveLength(1));
  // Le serveur ne rend plus la demande décidée.
  requests.pop();
  release(Response.json({ ok: true }));
  await settleReactWork();
  // Par identité : happy-dom écrit tout son document dans un échec.
  expect(document.activeElement === sheet).toBe(true);

  await userEvent.setup({ document }).keyboard("4{Enter}");
  await settleReactWork();
  expect(decisions).toEqual([
    { url: "/api/approvals/invitation/decision", body: { decision: "deny" } },
    { url: "/api/approvals/commande/decision", body: { decision: "deny" } },
  ]);
});
