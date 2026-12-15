// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/components/channels/composer";
import { DeleteConversationDialog } from "@/components/channels/delete-conversation-dialog";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  beginPendingStart,
  readPendingStart,
  startedChannelFor,
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";
import { useStartChannel } from "@/lib/channels/start";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

let previousConfirm: typeof window.confirm;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  previousConfirm = window.confirm;
  queryClient.setQueryData(deploymentKeys.capabilities(), {});
});
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  window.confirm = previousConfirm;
});
afterAll(async () => {
  await settleReactWork();
  queryClient.removeQueries({ queryKey: deploymentKeys.capabilities() });
  GlobalRegistrator.unregister();
});

function reloadWarns() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function navigation(path: string) {
  const confirm = mock(() => false);
  window.confirm = confirm;
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({ routeTree: createRootRoute(), history });
  return { router, history, confirm };
}

test("un refus rend la protection au champ, Entrée puis un envoi accepté la retirent", async () => {
  let refuse = true;
  const submit = mock(async () => {
    if (refuse) throw new Error("refus");
  });
  const view = render(<Composer compact onSubmit={submit} />);
  const editor = view.getByRole("textbox", { name: "Message" });
  expect(reloadWarns()).toBe(false);
  const user = userEvent.setup({ document });
  await user.type(editor, "note");
  expect(reloadWarns()).toBe(true);
  await user.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(editor.textContent).toBe("note");
  expect(reloadWarns()).toBe(true);
  refuse = false;
  await user.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledTimes(2);
  expect(editor.textContent).toBe("");
  expect(reloadWarns()).toBe(false);
});

test("annuler garde les mots dans leur sujet, ouvrir un panneau ne le quitte pas", async () => {
  const { router, history, confirm } = navigation("/channel/a");
  const submit = mock(() => {});
  const view = render(
    <RouterContextProvider router={router}>
      <Composer
        channelId="a"
        compact
        initialValue="note privée"
        onSubmit={submit}
      />
    </RouterContextProvider>,
  );
  await act(async () => history.push("/channel/a?watch=true"));
  expect(confirm).not.toHaveBeenCalled();
  await act(async () => history.push("/channel/b"));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(history.location.pathname).toBe("/channel/a");
  expect(view.getByRole("textbox").textContent).toBe("note privée");
  expect(reloadWarns()).toBe(true);
  confirm.mockReturnValue(true);
  await act(async () => history.push("/channel/b"));
  expect(history.location.pathname).toBe("/channel/b");
  view.unmount();
  const next = render(<Composer channelId="b" compact />);
  expect(next.getByRole("textbox").textContent).toBe("");
  expect(reloadWarns()).toBe(false);
  expect(submit).not.toHaveBeenCalled();
});

test("une interruption et une reprise du tour laissent le brouillon en place", async () => {
  const view = render(<Composer compact pending />);
  const user = userEvent.setup({ document });
  const editor = view.getByRole("textbox");
  await user.type(editor, "suite");
  view.rerender(<Composer compact />);
  view.rerender(<Composer compact pending />);
  expect(editor.textContent).toBe("suite");
  expect(reloadWarns()).toBe(true);
  await user.clear(editor);
  expect(reloadWarns()).toBe(false);
});

test("une pièce jointe seule sur un nouveau sujet reste à protéger", () => {
  const view = render(
    <Composer
      firstFile={{
        destination: "a",
        file: new File(["note"], "note.txt"),
        change: () => {},
      }}
    />,
  );
  expect(reloadWarns()).toBe(true);
  view.rerender(<Composer />);
  expect(reloadWarns()).toBe(false);
});

test("l'envoi depuis l'accueil peut ouvrir sa conversation immédiatement", async () => {
  const { router, history, confirm } = navigation("/");
  const view = render(
    <RouterContextProvider router={router}>
      <Composer initialValue="note" onSubmit={() => history.push("/start/1")} />
    </RouterContextProvider>,
  );
  await act(async () => {
    fireEvent.click(view.getByLabelText("Send message"));
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(history.location.pathname).toBe("/start/1");
  expect(reloadWarns()).toBe(false);
});

test("seule une déconnexion réussie libère la page, dès le départ vers ProConnect", async () => {
  const { router, history, confirm } = navigation("/channel/a");
  const view = render(
    <RouterContextProvider router={router}>
      <Composer initialValue="note privée" />
    </RouterContextProvider>,
  );
  beginPendingStart("ancien", { text: "note", agentId: null });
  stashFailedStart("ancien", { text: "note", error: "refus" });
  let success = false;
  global.fetch = Object.assign(
    async () =>
      success
        ? Response.json({ url: "https://sso.test/end" })
        : new Response(null, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  const leave = mock(() => reloadWarns());
  const options = signOutMutationOptions(queryClient, leave, 0);
  const signOut = () =>
    options.mutationFn?.(undefined as never, undefined as never);
  await expect(signOut()).rejects.toThrow();
  expect(reloadWarns()).toBe(true);
  expect(readPendingStart("ancien")?.text).toBe("note");
  success = true;
  await signOut();
  expect(leave).toHaveReturnedWith(false);
  expect(readPendingStart("ancien")).toBeNull();
  expect(takeFailedStart()).toBeNull();
  stashFailedStart("ancien", { text: "note", error: "refus tardif" });
  expect(takeFailedStart()).toBeNull();
  await act(async () => history.push("/sign"));
  expect(confirm).not.toHaveBeenCalled();
  view.unmount();
  const other = render(<Composer compact />);
  expect(other.getByRole("textbox").textContent).toBe("");
  expect(reloadWarns()).toBe(false);
});

test("annuler Précédent, Suivant ou un saut rétablit l'adresse du sujet et permet de repartir", async () => {
  const confirm = mock(() => false);
  window.confirm = confirm;
  const history = createBrowserHistory();
  try {
    const router = createRouter({ routeTree: createRootRoute(), history });
    for (const id of ["a", "b", "c", "d", "e"]) {
      history.push(`/channel/${id}`);
      history.flush();
    }
    await act(async () => window.history.go(-2));
    const view = render(
      <RouterContextProvider router={router}>
        <Composer channelId="c" initialValue="résumé" />
      </RouterContextProvider>,
    );
    for (const delta of [-1, 1, -2, 2]) {
      await act(async () => window.history.go(delta));
      expect(window.location.pathname).toBe("/channel/c");
      expect(history.location.pathname).toBe("/channel/c");
      expect(view.getByRole("textbox").textContent).toBe("résumé");
    }
    expect(confirm).toHaveBeenCalledTimes(4);
    confirm.mockReturnValue(true);
    await act(async () => window.history.forward());
    expect(confirm).toHaveBeenCalledTimes(5);
    expect(window.location.pathname).toBe("/channel/d");
    expect(history.location.pathname).toBe("/channel/d");
  } finally {
    history.destroy();
  }
});

test("la déconnexion oublie le premier message d'un sujet créé en arrière-plan et écarte les créations tardives", async () => {
  const { router, history } = navigation("/channel/new");
  const client = new QueryClient();
  const pending = Promise.withResolvers<Response>();
  const calls: string[] = [];
  global.fetch = Object.assign(
    async (url: RequestInfo | URL) => {
      const path = String(url);
      calls.push(path);
      if (path === "/api/auth/sign-out")
        return Response.json({ success: true });
      if (path === "/api/route") return Response.json({ agentId: "a" });
      if (path === "/api/channels" && calls.length === 1)
        return Response.json({ channel: { id: "ancien" } });
      if (path === "/api/channels" || path === "/api/groups")
        return (await pending.promise).clone();
      throw new Error(path);
    },
    { preconnect: originalFetch.preconnect },
  );
  const { result } = renderHook(useStartChannel, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <RouterContextProvider router={router}>
          {children}
        </RouterContextProvider>
      </QueryClientProvider>
    ),
  });
  beginPendingStart("accueil", { text: "note", agentId: null });
  await act(async () =>
    result.current.start("a", "note", undefined, "accueil"),
  );
  expect(startedChannelFor("accueil")).toBe("ancien");
  expect(history.location.pathname).toBe("/channel/new");
  const creating = result.current.startChosen("a", "premier message privé");
  const group = result.current.startGroup(
    ["a", "b"],
    "message au service",
    null,
    "budget",
  );
  await settleReactWork();
  expect(calls).toEqual([
    "/api/channels",
    "/api/route",
    "/api/channels",
    "/api/groups",
  ]);
  const options = signOutMutationOptions(client);
  await options.mutationFn?.(undefined as never, undefined as never);
  expect(startedChannelFor("accueil")).toBeNull();
  expect(takeFirstMessage("ancien")).toBeNull();
  await act(async () => {
    pending.resolve(Response.json({ channel: { id: "tardif" } }));
    await Promise.all([creating, group]);
    // L'écran est toujours là. Un rappel tardif ne doit même plus annoncer le choix du collègue.
    await result.current.startChosen("a", "ancien sujet");
    await result.current.startGroup(["a", "b"], "ancien groupe");
  });
  expect(takeFirstMessage("tardif")).toBeNull();
  expect(history.location.pathname).toBe("/channel/new");
  expect(calls.at(-1)).toBe("/api/auth/sign-out");
});

test("une suppression annulée pour garder le brouillon ne reprend pas au changement de page suivant", async () => {
  const confirm = mock(() => false);
  window.confirm = confirm;
  const history = createBrowserHistory();

  const calls: string[] = [];
  global.fetch = Object.assign(
    async (path: RequestInfo | URL, options?: RequestInit) => {
      if (options?.method === "DELETE") calls.push(String(path));
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  try {
    history.push("/channel/a");
    history.flush();
    const router = createRouter({ routeTree: createRootRoute(), history });
    const leave = mock(() => router.navigate({ to: "/" }));
    const show = (open: boolean) => (
      <QueryClientProvider client={queryClient}>
        <RouterContextProvider router={router}>
          <Composer channelId="a" initialValue="Atlas" />
          <DeleteConversationDialog
            channelId="a"
            name="Atlas"
            leave={leave}
            open={open}
            onOpenChange={() => {}}
          />
        </RouterContextProvider>
      </QueryClientProvider>
    );
    const view = render(show(true));
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(history.location.pathname).toBe("/channel/a");
    view.rerender(show(false));
    await act(async () => {
      await router.navigate({
        to: "/channel/a",
        search: { watch: true },
      } as never);
    });
    await settleReactWork();
    expect(calls).toEqual([]);
    confirm.mockReturnValue(true);
    view.rerender(show(true));
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Delete" }));
    });
    await settleReactWork();
    expect(calls).toEqual(["/api/channels/a"]);
  } finally {
    history.destroy();
  }
}, 10000);

test("#1125 : une fermeture extérieure isole le brouillon, une reprise retrouve seulement le sien", async () => {
  const submit = mock(() => {});
  const draw = (questionId?: string) => (
    <Composer compact questionId={questionId} onSubmit={submit} />
  );
  const view = render(draw("ville"));
  const user = userEvent.setup({ document });
  const field = () => view.getByRole("textbox", { name: "Message" });
  await user.type(field(), "Paris");
  view.rerender(draw());
  expect(document.activeElement === field()).toBe(true);
  expect(field().textContent).toBe("");
  expect(reloadWarns()).toBe(true);
  await user.keyboard("{Enter}");
  expect(submit).not.toHaveBeenCalled();
  field().blur();
  view.rerender(draw("nom"));
  expect(document.activeElement === field()).toBe(false);
  await user.type(field(), "Ada");
  view.rerender(draw("ville"));
  expect(field().textContent).toBe("Paris");
  view.rerender(draw("nom"));
  expect(field().textContent).toBe("Ada");
  await user.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ text: "Ada" }));
  expect(reloadWarns()).toBe(true);
  await user.click(view.getByText(/View unsent text/));
  await user.click(view.getByRole("button", { name: "Discard unsent text" }));
  expect(reloadWarns()).toBe(false);
});
