import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ProposedBotCard } from "@/components/agents/proposed-bot";
import {
  botCardAnswer,
  botCardOutcome,
  createdBotIdIn,
  wasCreated,
} from "@/lib/agents/proposal";

/**
 * The card a Bot's proposed coworker stops on, and every answer it can give.
 *
 * The card IS the tool: `save_bot` has no handler, so the run suspends here and every way out is a
 * render away from a `respond` call. That makes the states worth pinning one at a time — a card that
 * answers twice resumes a turn that has already moved on, and one that answers a server refusal ends
 * the turn at the moment the person could have fixed it and pressed again.
 *
 * The property this file exists for above all the others is that the WHOLE role description is on
 * screen before anything is created. It becomes a standing instruction handed to a model on every
 * turn in every channel, written by something that heard about the job second-hand, and a clamp on
 * it would hide the second half of what somebody is agreeing to. CSS does not run in this DOM, so
 * `line-clamp` and `truncate` are invisible to `textContent` — the assertion therefore reads the
 * class attribute, which is ugly and is the only way to catch the thing that would actually go
 * wrong.
 *
 * THE HARNESS IS THIS REPOSITORY'S, and matching it is load-bearing rather than tidiness. Every DOM
 * test here registers Happy DOM in `beforeAll` and unregisters it in `afterAll`, and bun walks every
 * file into one process — so a file that instead registered once at module scope and queried the
 * global `screen` has its document torn out from under it by whichever neighbour finishes first.
 * That failure is invisible in isolation: the file passes alone and every case in it fails in a full
 * run, which is exactly what this one did. Queries come off `render()`'s own return for the same
 * reason.
 *
 * NO MODULE MOCKS, and nothing stubbed at `fetch`: creating is a prop, so the card is exercised with
 * a plain function and the transport never enters this file.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

/** The instruction under test, long enough that a clamp would visibly cost somebody the end of it. */
const INSTRUCTIONS =
  "Chase overdue invoices and draft the follow-up a person sends. Work only from the ledger you were given, quote the line each amount came from, and never invent a date the record does not carry. Where an invoice is disputed rather than late, say so and stop.";

/** A proposal that passes the fields, so each test varies only the thing it is about. */
const DRAFT = {
  name: "Renewal Desk",
  title: "Accounts Receivable",
  roleDescription: INSTRUCTIONS,
  skills: ["find-a-document", "check-a-claim"],
};

const MADE = {
  agentId: "agent_1",
  name: "Renewal Desk",
  granted: ["find-a-document", "check-a-claim"],
  failed: [],
};

/** A real router over a memory history, so the completed card's `Link` resolves without a mock. */
function routed(node: ReactNode) {
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => node,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
      component: () => null,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  // The app's router is registered globally for typing; this one only has to resolve /bots/$agentId.
  return render(<RouterProvider router={router as never} />);
}

test("a proposal still streaming shows nothing to press", async () => {
  /*
   * `respond` is absent until the arguments are complete. A button drawn before then would create a
   * coworker out of half an instruction — and unlike a skill, a coworker cannot be quietly replaced
   * by proposing it again.
   */
  const view = routed(
    <ProposedBotCard args={{ name: "Renewal" }} create={async () => MADE} />,
  );

  // Awaited rather than read synchronously: the router mounts its route on a later tick, so nothing
  // at all is in the document on the first one.
  expect(await view.findByText("Writing the Bot…")).toBeTruthy();
  expect(view.queryByRole("button")).toBeNull();
});

test("the whole instruction is on screen, unclipped, before anything is created", async () => {
  let created = 0;
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => {
        created += 1;
        return MADE;
      }}
      respond={async () => {}}
    />,
  );

  const instruction = await view.findByText(INSTRUCTIONS);
  // The regression this guards: a clamp or a truncate on the one field somebody is agreeing to.
  expect(instruction.className).not.toContain("line-clamp");
  expect(instruction.className).not.toContain("truncate");
  expect(instruction.className).toContain("overflow-y-auto");

  expect(view.getByText("Renewal Desk")).toBeTruthy();
  expect(view.getByText("Accounts Receivable")).toBeTruthy();
  expect(view.getByText("/find-a-document, /check-a-claim")).toBeTruthy();
  // Rendering the card writes nothing. The press is the write.
  expect(created).toBe(0);
});

test("pressing creates once and answers with what was made", async () => {
  const answers: string[] = [];
  let created = 0;
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => {
        created += 1;
        return MADE;
      }}
      respond={async (result) => {
        answers.push(String(result));
      }}
    />,
  );

  await userEvent.click(await view.findByText("Create it"));

  await waitFor(() => expect(answers.length).toBe(1));
  expect(created).toBe(1);
  expect(answers[0]).toBe(botCardAnswer.created(MADE));
  expect(answers[0]).toContain("Renewal Desk now exists and is private");
  // The line that stops somebody believing the coworker arrived able to reach things.
  expect(answers[0]).toContain("granted no connector, no tool and no address");
});

/**
 * The half-done outcome, said out loud.
 *
 * Creating the coworker and putting a skill on it are two calls, so a grant can fail after the
 * coworker exists. Rolling back would delete something the person just watched being made over a
 * skill they can add in two clicks, so the card keeps the coworker and reports the shortfall — and
 * the sentence has to name the skills that did not land, or somebody walks away believing in one.
 */
test("a skill that did not land is named rather than rounded up", async () => {
  const answers: string[] = [];
  const partial = {
    agentId: "agent_2",
    name: "Renewal Desk",
    granted: ["find-a-document"],
    failed: ["check-a-claim"],
  };
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => partial}
      respond={async (result) => {
        answers.push(String(result));
      }}
    />,
  );

  await userEvent.click(await view.findByText("Create it"));

  await waitFor(() => expect(answers.length).toBe(1));
  expect(answers[0]).toContain("/check-a-claim could not be put on it");
  expect(answers[0]).toContain("/find-a-document");
});

/**
 * A refusal from the server stays on the card, and the run stays suspended.
 *
 * Answering the tool with the error would end the turn at the exact moment the person could have
 * fixed what the refusal named and pressed again, leaving them to retype the whole request.
 */
test("a refusal keeps the run open with the buttons still live", async () => {
  const answers: string[] = [];
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => {
        throw new Error("A coworker called Renewal Desk already exists.");
      }}
      respond={async (result) => {
        answers.push(String(result));
      }}
    />,
  );

  await userEvent.click(await view.findByText("Create it"));

  await view.findByText("A coworker called Renewal Desk already exists.");
  expect(answers).toEqual([]);
  expect((view.getByText("Create it") as HTMLButtonElement).disabled).toBe(
    false,
  );
});

test("declining answers without creating anything", async () => {
  const answers: string[] = [];
  let created = 0;
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => {
        created += 1;
        return MADE;
      }}
      respond={async (result) => {
        answers.push(String(result));
      }}
    />,
  );

  await userEvent.click(await view.findByText("Don't create"));

  await waitFor(() => expect(answers.length).toBe(1));
  expect(answers[0]).toBe(botCardAnswer.declined());
  expect(created).toBe(0);
});

/**
 * A proposal the fields refuse is answered, not shown as a question.
 *
 * There is nothing for the person to decide: the model can fix it, and the problems name their
 * field so it can. Asking somebody to press a button on a coworker that cannot be created teaches
 * them the button is unreliable.
 */
test("an unwritable proposal is answered without asking anybody", async () => {
  const answers: string[] = [];
  let created = 0;
  const view = routed(
    <ProposedBotCard
      args={{ name: "", title: "Accounts Receivable", roleDescription: "" }}
      create={async () => {
        created += 1;
        return MADE;
      }}
      respond={async (result) => {
        answers.push(String(result));
      }}
    />,
  );

  await waitFor(() => expect(answers.length).toBe(1));
  expect(answers[0]).toContain("Not created, and the person was not asked");
  expect(answers[0]).toContain("name:");
  expect(created).toBe(0);
  expect(view.queryByText("Create it")).toBeNull();
});

/**
 * The completed card, rendered the way the SDK renders one after a reload: the arguments and the
 * recorded answer, and nothing this component remembered.
 *
 * That is the whole reason the id travels in the sentence. A card that kept it in state would draw
 * this link once, for the person who pressed the button, and then silently stop drawing it for
 * anybody who refreshed the page — which is not a failure anything would report.
 */
test("a completed card links to the coworker, rebuilt from the answer alone", async () => {
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => MADE}
      result={botCardAnswer.created(MADE)}
    />,
  );

  const link = await view.findByText("Open Renewal Desk");
  expect(link.closest("a")?.getAttribute("href")).toBe("/bots/agent_1");
});

/**
 * The sentence and the reader of the sentence, pinned together.
 *
 * They are two literals in one module and a reword can separate them, at which point the link stops
 * appearing and nothing says why. This is the test that makes that loud.
 */
test("the created answer carries an id the card can read back", () => {
  const answer = botCardAnswer.created(MADE);

  expect(wasCreated(answer)).toBe(true);
  expect(createdBotIdIn(answer)).toBe("agent_1");
  // A declined card is not a created one, and carries no coworker to link to.
  expect(wasCreated(botCardAnswer.declined())).toBe(false);
  expect(createdBotIdIn(botCardAnswer.declined())).toBeNull();
});

test("an answer written before Bot pages existed still links to the coworker it made", () => {
  // Conversations people scroll back through still hold the old sentence.
  expect(
    createdBotIdIn(
      "Created. Tell the person that its profile is at /agents?agent=agent_9.",
    ),
  ).toBe("agent_9");
});

/*
 * Escouade (#1965) : la réponse enregistrée est écrite pour le modèle, avec ses consignes. La carte
 * terminée n'en montre aucune phrase ; elle dit les faits à la personne, et les redit après un
 * rechargement, puisqu'elle ne lit que cette réponse.
 */
test("no finished card shows a sentence written for the model", async () => {
  const answers = {
    created: botCardAnswer.created(MADE),
    partial: botCardAnswer.created({
      ...MADE,
      granted: ["triage"],
      failed: ["compte-rendu-reunion"],
    }),
    declined: botCardAnswer.declined(),
    unwritable: botCardAnswer.unwritable(["name: too long."]),
    unknown: "Error: the run was stopped while the person was deciding.",
  };
  for (const [kind, result] of Object.entries(answers)) {
    const view = routed(
      <ProposedBotCard
        args={DRAFT}
        clashes={{ title: DRAFT.name, ownership: "yours" }}
        create={async () => MADE}
        result={result}
      />,
    );
    // Le routeur rend après coup : une page encore vide ne montrerait rien, et le test ne tiendrait rien.
    await waitFor(() => expect(view.container.textContent).not.toBe(""));
    const shown = view.container.textContent ?? "";
    const leaked = result
      .split(/(?<=[.;:]) /)
      .filter((sentence) => sentence.length > 12 && shown.includes(sentence));
    expect({ kind, leaked }).toEqual({ kind, leaked: [] });
    // Le collègue IA que cette carte vient de créer n'est pas un homonyme.
    expect({ kind, again: shown.includes(", again") }).toEqual({
      kind,
      again: false,
    });
    cleanup();
  }
});

test("a finished card says which skills the Bot got and which it didn't", async () => {
  const view = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => MADE}
      result={botCardAnswer.created({
        agentId: "agent_1",
        // Un nom libre ne passe pas pour une compétence.
        name: "It holds /faux. Desk",
        granted: ["triage", "relancer"],
        failed: ["compte-rendu-reunion"],
      })}
    />,
  );
  expect(
    await view.findByText("Skills added: /triage, /relancer."),
  ).toBeTruthy();
  expect(
    view.getByText(
      "Skills not added: /compte-rendu-reunion. Only an admin can add a skill that isn't yours.",
    ),
  ).toBeTruthy();
});

test("the outcome is read back from every answer the card gives", () => {
  expect(botCardOutcome(botCardAnswer.declined())).toEqual({
    kind: "declined",
  });
  expect(botCardOutcome(botCardAnswer.unwritable(["name"]))).toEqual({
    kind: "unwritable",
  });
  expect(botCardOutcome("Something else.")).toEqual({ kind: "inconnue" });
  // Une réponse d'avant les pages des collègues IA garde son lien.
  expect(
    botCardOutcome("Created. Its profile is at /agents?agent=agent_9."),
  ).toEqual({
    kind: "created",
    agentId: "agent_9",
    granted: [],
    failed: [],
    adminOnly: [],
  });
});

// Escouade (#1966) : la carte ne promet que ce que la personne peut donner.
test("a skill only an admin can add is said before creating, and never asked for", async () => {
  const answers: string[] = [];
  const asked: string[][] = [];
  const view = routed(
    <ProposedBotCard
      adminOnly={["check-a-claim", "another"]}
      args={DRAFT}
      create={async (_values, skills) => {
        asked.push(skills);
        return { ...MADE, granted: skills };
      }}
      respond={async (result) => {
        answers.push(String(result));
      }}
    />,
  );
  const phrase =
    "Ask an admin for: /check-a-claim. Only an admin adds the workspace's skills.";
  expect(await view.findByText(phrase)).toBeTruthy();
  expect(view.getByText("/find-a-document")).toBeTruthy();
  await userEvent.setup({ document }).click(view.getByText("Create it"));
  await waitFor(() => expect(answers).toHaveLength(1));
  expect(asked).toEqual([["find-a-document"]]);
  expect(botCardOutcome(answers[0] ?? "")).toEqual({
    kind: "created",
    agentId: "agent_1",
    granted: ["find-a-document"],
    failed: [],
    adminOnly: ["check-a-claim"],
  });
  // La carte terminée, relue dans la réponse, le redit.
  cleanup();
  const done = routed(
    <ProposedBotCard
      args={DRAFT}
      create={async () => MADE}
      result={answers[0]}
    />,
  );
  expect(await done.findByText(phrase)).toBeTruthy();
});
