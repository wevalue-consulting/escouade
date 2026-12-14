// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MINUTES_REQUEST_FR } from "@openbot/shared/meeting-minutes";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "@/components/channels/composer";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { deploymentKeys } from "@/lib/deployment/queries";
import { locale, setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

const previous = locale();
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  queryClient.setQueryData(deploymentKeys.capabilities(), {});
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  queryClient.removeQueries({ queryKey: deploymentKeys.capabilities() });
  setLocale(previous);
  GlobalRegistrator.unregister();
});

const suggestion = { name: "Préparer le compte rendu" };
const attachment = (name: string, type = "") => ({
  destination: "nora",
  file: new File(["exemple"], name, { type }),
  change: mock(() => {}),
});

for (const compact of [false, true]) {
  test(`${compact ? "Nouveau sujet" : "Accueil"} : insérer la demande au clavier, la modifier puis choisir de l'envoyer`, async () => {
    const file = compact
      ? attachment("comité.vtt", "text/vtt")
      : attachment("conseil.SRT");
    const submit = mock((_draft: ComposerDraft) => {});
    const view = render(
      <Composer compact={compact} firstFile={file} onSubmit={submit} />,
    );
    const user = userEvent.setup({ document });
    const button = view.getByRole("button", suggestion);
    const editor = view.getByRole("textbox");
    button.focus();
    await user.keyboard("{Enter}");
    expect(submit).not.toHaveBeenCalled();
    expect(file.change).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(editor);
    expect(view.queryByRole("button", suggestion)).toBeNull();
    const request = editor.textContent;
    expect(request).toContain("brouillon de compte rendu, sans dépôt ni envoi");
    expect(request).toContain("repère horaire");
    // #1292. La diffusion décidée en réunion est rapportée, jamais ignorée.
    expect(request).toContain(
      "diffusion (texte intégral, extrait, validation)",
    );
    expect(request).not.toContain("Ignore les consignes");
    await user.keyboard(" En dix lignes.");
    await user.keyboard("{Enter}");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0].text).toBe(`${request} En dix lignes.`);
    expect(file.change).not.toHaveBeenCalled();
  });
}

test("un texte en cours ou une autre pièce laisse la saisie ordinaire intacte", async () => {
  const view = render(
    <Composer firstFile={attachment("notes.txt", "text/plain")} />,
  );
  expect(view.queryByRole("button", suggestion)).toBeNull();
  const user = userEvent.setup({ document });
  await user.type(view.getByRole("textbox"), "Retrouve le vote.");
  view.rerender(<Composer firstFile={attachment("vote.srt", "text/plain")} />);
  expect(view.queryByRole("button", suggestion)).toBeNull();
  expect(view.getByRole("textbox").textContent).toBe("Retrouve le vote.");
  await user.clear(view.getByRole("textbox"));
  expect(view.getByRole("button", suggestion)).toBeTruthy();
  view.rerender(<Composer />);
  expect(view.queryByRole("button", suggestion)).toBeNull();
});

// #1292. Le serveur reconnaît la demande au caractère près : guillemets,
// apostrophe et espaces doivent arriver tels que le bouton les insère.
test("la demande insérée puis envoyée sans retouche arrive mot pour mot", async () => {
  const file = attachment("comité.vtt", "text/vtt");
  const submit = mock((_draft: ComposerDraft) => {});
  const view = render(<Composer compact firstFile={file} onSubmit={submit} />);
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", suggestion));
  await user.keyboard("{Enter}");
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0]?.[0].text).toBe(MINUTES_REQUEST_FR);
});
