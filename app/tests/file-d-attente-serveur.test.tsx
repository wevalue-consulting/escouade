// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import type { QueuedMessage } from "@/components/channels/composer/queue";
import {
  claimedDraft,
  queuedAttachment,
  type ServerClaim,
  type ServerQueue,
} from "@/components/channels/composer/server-queue";
import { ConversationView } from "@/components/channels/conversation-view";
import { attachmentUrl } from "@/lib/channels/attachments";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#427) : la file des messages écrits pendant un tour est gardée sur le serveur.
 *
 * La vue est réelle, la file du serveur est jouée : ce que le serveur garde, prend et rend est
 * prouvé côté serveur (`server/tests/file-d-attente*.test.ts`). Ici : un message écrit pendant un
 * tour part au serveur et non dans l'onglet, ce qui attend est dessiné d'après le serveur (donc
 * après un rechargement, un changement de conversation, ou depuis un autre appareil), **Retirer**
 * le retire du serveur, et l'onglet prend ce qui attend à la fin du tour, en un seul message, sous
 * l'identifiant de la prise.
 */

const NativeResponse = globalThis.Response;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  // La vue ne demande au serveur que ce que le déploiement sait faire ; la file est jouée plus bas.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost/",
      );
      if (url.pathname === "/api/capabilities")
        return NativeResponse.json({
          generativeUi: false,
          localEvaluation: false,
          edition: "team",
        });
      return NativeResponse.json({}, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const FILE = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "note.pdf",
  mimeType: "application/pdf",
  sizeBytes: 3,
};

function fakeQueue(overrides: Partial<ServerQueue> = {}) {
  const calls: { added: ComposerDraft[]; removed: string[]; claims: number } = {
    added: [],
    removed: [],
    claims: 0,
  };
  const finished: [string, boolean][] = [];
  const queue: ServerQueue = {
    messages: [],
    working: false,
    add: async (draft) => {
      calls.added.push(draft);
    },
    remove: (id) => {
      calls.removed.push(id);
    },
    claim: async () => {
      calls.claims += 1;
      return null;
    },
    finish: async (messageId, settled) => {
      finished.push([messageId, settled]);
    },
    ...overrides,
  };
  return { queue, calls, finished };
}

const waiting = (id: string, text: string): QueuedMessage => ({
  id,
  text,
  commandIds: [],
  attachments: [],
});

async function type(container: HTMLElement, words: string) {
  const user = userEvent.setup({ document: container.ownerDocument });
  const box = container.querySelector('[role="textbox"]') as HTMLElement;
  await user.type(box, words);
  fireEvent.submit(container.querySelector("form") as HTMLFormElement);
}

test("pendant un tour, un message part au serveur, pas dans l'onglet", async () => {
  const { queue, calls } = fakeQueue();
  const { container } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "Et le budget");
  await waitFor(() => expect(calls.added).toHaveLength(1));
  expect(calls.added[0]?.text).toBe("Et le budget");
  // Rien n'attend dans l'onglet : ce qui s'affiche est ce que le serveur garde.
  expect(container.textContent).not.toContain("Et le budget");
});

test("pendant un tour du serveur, sans tour dans l'onglet, il part aussi au serveur", async () => {
  // Un message attend déjà : l'onglet ne le prend pas tant que le serveur travaille.
  const { queue, calls } = fakeQueue({
    working: true,
    messages: [waiting("q0", "Écrit plus tôt")],
  });
  const { container } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {
        throw new Error("envoyé pendant le tour du serveur");
      }}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "Pendant la tâche programmée");
  await waitFor(() => expect(calls.added).toHaveLength(1));
  expect(calls.claims).toBe(0);
});

test("un refus du serveur est dit, et rend les mots à la zone de saisie", async () => {
  const { queue } = fakeQueue({
    add: async () => {
      throw new Error("10 messages attendent déjà.");
    },
  });
  const { container } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await type(container, "Encore un");
  // Le refus d'abord : avant lui, la zone de saisie peut encore montrer les mots qu'elle vide.
  await waitFor(() =>
    expect(
      Array.from(container.querySelectorAll('[role="alert"]')).map(
        (alert) => alert.textContent,
      ),
    ).toContain("10 messages attendent déjà."),
  );
  await waitFor(() =>
    expect(container.querySelector('[role="textbox"]')?.textContent).toContain(
      "Encore un",
    ),
  );
});

test("ce qui attend est dessiné d'après le serveur : après un rechargement, d'un autre appareil", async () => {
  const { queue, calls } = fakeQueue({
    messages: [
      waiting("q1", "Écrit sur le téléphone"),
      waiting("q2", "Et ici"),
    ],
  });
  // Une vue neuve, sans rien en mémoire : comme un onglet rechargé ou une conversation rouverte.
  const { container, getAllByRole } = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={() => {}}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  expect(container.textContent).toContain("Écrit sur le téléphone");
  expect(container.textContent).toContain("Et ici");
  // Retirer : le serveur le retire, l'onglet n'a rien à oublier.
  const [first] = getAllByRole("button", { name: /Retirer|Remove/ });
  fireEvent.click(first as HTMLElement);
  expect(calls.removed).toEqual(["q1"]);
});

test("à la fin du tour, l'onglet prend ce qui attend et l'envoie en un seul message, sous l'identifiant de la prise", async () => {
  const claim: ServerClaim = {
    messageId: "prise-1",
    draft: claimedDraft({
      messageId: "prise-1",
      messages: [
        {
          id: "q1",
          text: "Premier",
          commandIds: ["resumer"],
          attachments: [FILE],
          state: "sent",
          createdAt: "2026-12-08T10:00:00.000Z",
        },
        {
          id: "q2",
          text: "Second",
          commandIds: [],
          attachments: [],
          state: "sent",
          createdAt: "2026-12-08T10:00:01.000Z",
        },
      ],
    }),
  };
  let claims = 0;
  const { queue, finished } = fakeQueue({
    messages: [waiting("q1", "Premier"), waiting("q2", "Second")],
    claim: async () => {
      claims += 1;
      return claims === 1 ? claim : null;
    },
  });
  const sent: ComposerDraft[] = [];
  const view = render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      pending
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  // Pas pendant le tour.
  expect(claims).toBe(0);
  view.rerender(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={(draft) => {
        sent.push(draft);
      }}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await waitFor(() => expect(finished).toEqual([["prise-1", true]]));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    text: "Premier\nSecond",
    commandIds: ["resumer"],
    messageId: "prise-1",
  });
  expect(sent[0]?.attachments.map((file) => file.metadata)).toEqual([
    { attachmentId: FILE.id, filename: FILE.name },
  ]);
});

test("un envoi raté rend la prise au serveur, et l'onglet ne la reprend pas avant le tour suivant", async () => {
  const claim: ServerClaim = {
    messageId: "prise-2",
    draft: claimedDraft({ messageId: "prise-2", messages: [] }),
  };
  let claims = 0;
  const { queue, finished } = fakeQueue({
    messages: [waiting("q1", "Raté")],
    claim: async () => {
      claims += 1;
      return claim;
    },
  });
  render(
    <ConversationView
      channelId="c1"
      messages={[]}
      onSubmit={async () => {
        throw new Error("Le serveur ne répond pas.");
      }}
      queueWhileBusy
      serverQueue={queue}
    />,
  );
  await waitFor(() => expect(finished).toEqual([["prise-2", false]]));
  await act(async () => {
    await settleReactWork();
  });
  expect(claims).toBe(1);
});

test("une pièce jointe gardée reprend la forme que la zone de saisie lui donne", () => {
  expect(queuedAttachment(FILE)).toEqual({
    id: FILE.id,
    type: "document",
    source: {
      type: "url",
      value: attachmentUrl(FILE.id),
      mimeType: "application/pdf",
    },
    filename: "note.pdf",
    size: 3,
    status: "ready",
    metadata: { attachmentId: FILE.id, filename: "note.pdf" },
  });
});
