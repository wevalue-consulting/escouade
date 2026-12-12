// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/components/channels/composer";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import {
  beginPendingStart,
  readPendingStart,
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  queryClient.setQueryData(deploymentKeys.capabilities(), {});
});
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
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
