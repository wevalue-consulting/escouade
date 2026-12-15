// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MINUTES_REQUEST_FR } from "@openbot/shared/meeting-minutes";
import { act, cleanup, render } from "@testing-library/react";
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

/**
 * #1504. Un export Markdown de Transcripts, au format exact de `buildTranscriptMarkdown` : `# {titre}`,
 * puis `**{repère} · Participant {n}** {texte} `, en `MM:SS` puis en `HH:MM:SS`.
 */
const exportTranscripts = [
  "# Conseil du 12 mars",
  "**00:05 · Participant 1**  Bonjour à tous. ",
  "**01:27 · Participant 2**  Le vote est reporté. ",
  "**01:02:03 · Participant 1**  Merci, la séance est levée. ",
].join("\n\n");
const piece = (name: string, contenu: string, type: string) => ({
  destination: "nora",
  file: new File([contenu], name, { type }),
  change: mock(() => {}),
});

for (const [nom, type] of [
  ["conseil.md", "text/markdown"],
  ["conseil.txt", "text/plain"],
  ["conseil.md", ""],
] as const) {
  test(`#1504, un export de Transcripts en ${nom} (${type || "sans type"}) propose la demande des SRT`, async () => {
    const submit = mock((_draft: ComposerDraft) => {});
    const view = render(
      <Composer
        compact
        firstFile={piece(nom, exportTranscripts, type)}
        onSubmit={submit}
      />,
    );
    const user = userEvent.setup({ document });
    const button = await view.findByRole("button", suggestion);
    button.focus();
    await user.keyboard("{Enter}");
    expect(view.queryByRole("button", suggestion)).toBeNull();
    await user.keyboard("{Enter}");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0]?.[0].text).toBe(MINUTES_REQUEST_FR);
  });
}

// #1618. Le même export, réenregistré en Windows-1252 (« Texte brut » depuis Word) : un octet par
// caractère, « · » compris. Le serveur le range et le tour le lit : le bouton est proposé dès le choix
// du fichier sur le poste, avant tout envoi.
test("#1618, un export de Transcripts en Windows-1252 choisi sur le poste propose la demande des SRT", async () => {
  const ansi = Uint8Array.from(
    Array.from(exportTranscripts, (c) => c.charCodeAt(0)),
  );
  expect(ansi).toHaveLength(exportTranscripts.length);
  for (const [nom, type] of [
    ["conseil.txt", "text/plain"],
    ["conseil.md", "text/markdown"],
  ] as const) {
    const submit = mock((_draft: ComposerDraft) => {});
    const view = render(
      <Composer
        compact
        firstFile={{
          destination: "nora",
          file: new File([ansi], nom, { type }),
          change: mock(() => {}),
        }}
        onSubmit={submit}
      />,
    );
    const user = userEvent.setup({ document });
    await user.click(await view.findByRole("button", suggestion));
    await user.keyboard("{Enter}");
    expect(submit.mock.calls[0]?.[0].text).toBe(MINUTES_REQUEST_FR);
    view.unmount();
  }
});

test("#1618, un fichier qui commence en UTF-8 et ne l'est plus plus loin n'a pas de bouton", async () => {
  const abime = Uint8Array.from([
    ...new TextEncoder().encode(exportTranscripts),
    0xff,
  ]);
  const view = render(
    <Composer
      firstFile={{
        destination: "nora",
        file: new File([abime], "conseil.md", { type: "text/markdown" }),
        change: mock(() => {}),
      }}
    />,
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(view.queryByRole("button", suggestion)).toBeNull();
});

test("#1504, un Markdown ordinaire ou un programme de journée n'a pas de bouton, quel que soit son nom", async () => {
  for (const [nom, contenu] of [
    ["notes.md", "# Notes\n\nLe vote est reporté.\n\nÀ suivre."],
    [
      "programme.md",
      "# Programme\n\n**09:00 · Accueil** Café.\n\n**10:00 · Séance** Vote.",
    ],
    ["transcription.md", "**00:05 · Participant 1** Seul passage."],
  ] as const) {
    const view = render(
      <Composer firstFile={piece(nom, contenu, "text/markdown")} />,
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(view.queryByRole("button", suggestion)).toBeNull();
    view.unmount();
  }
});
