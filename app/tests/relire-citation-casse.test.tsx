// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1627. Une citation du brouillon qui ne diffère de la transcription que par
 * une majuscule se retrouve, depuis le lien du repère comme depuis la carte de
 * validation. Une citation absente reste introuvable.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SRT_MIME } from "@openbot/shared/attachments";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RelireTranscription } from "@/components/channels/relire-transcription";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

// Le passage 3 garde l'apostrophe courbe (\u2019) que les transcriptions écrivent souvent :
// le brouillon la cite avec une apostrophe droite, et la comparaison doit les confondre.
const srt = `1
00:00:39,000 --> 00:00:45,000
Participant 1: Je propose qu'on supprime
la permanence du jeudi.

2
00:01:27,000 --> 00:01:33,000
Participant 2: Après discussion, nous refusons
la suppression de la permanence.

3
00:01:34,000 --> 00:01:40,000
Participant 2: C\u2019est l\u2019avis du comité, à l\u2019unanimité.
`;
const id = "5f0c3a8e-6b1d-4c57-9a2e-0d4b7e1f9c63";
let realFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(srt, {
      headers: {
        "Content-Type": SRT_MIME,
        "Content-Length": String(new TextEncoder().encode(srt).length),
      },
    })) as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  globalThis.fetch = realFetch;
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function brouillon(texte: string) {
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={{ id, type: SRT_MIME }}
        nom="Comité.srt"
        reponse={texte}
      />
    </QueryClientProvider>,
  );
  return { vue, client };
}

test("depuis le lien du repère, une citation qui commence par une majuscule retrouve son passage", async () => {
  const { vue, client } = brouillon(
    "**Décision** : le comité refuse la suppression. « Nous refusons la suppression de la permanence. » (01:27)\n\nAvis : « c'est l'avis du comité » (01:34)",
  );
  const user = userEvent.setup({ document });
  await user.click(vue.getByRole("button", { name: /^Relire à 01:27/ }));
  const lecteur = within(await vue.findByRole("dialog"));
  await lecteur.findByText("Un passage retrouvé");
  expect(lecteur.queryByText(/Citation introuvable/)).toBeNull();
  expect(lecteur.queryByText(/Le début indiqué ne correspond pas/)).toBeNull();
  expect(lecteur.getByText(/^00:01:27,000 –/)).toBeTruthy();
  expect(
    lecteur.getByText(/Après discussion, nous refusons la suppression/),
  ).toBeTruthy();
  await user.keyboard("{Escape}");
  // Dans l'autre sens : la transcription a la majuscule, et l'apostrophe typographique.
  await user.click(vue.getByRole("button", { name: /^Relire à 01:34/ }));
  const second = within(await vue.findByRole("dialog"));
  await second.findByText("Un passage retrouvé");
  expect(second.getByText(/^00:01:34,000 –/)).toBeTruthy();
  client.clear();
});

test("une citation absente de la transcription reste introuvable", async () => {
  const { vue, client } = brouillon(
    "« Nous acceptons la suppression de la permanence. » (01:27)",
  );
  await userEvent
    .setup({ document })
    .click(vue.getByRole("button", { name: /^Relire à 01:27/ }));
  const lecteur = within(await vue.findByRole("dialog"));
  await lecteur.findByText("Citation introuvable dans les passages lus.");
  expect(lecteur.queryByText("Un passage retrouvé")).toBeNull();
  client.clear();
});

test("depuis la carte de validation, les mots du courriel retrouvent le passage quelle que soit la majuscule", async () => {
  const client = new QueryClient();
  const vue = render(
    <QueryClientProvider client={client}>
      <RelireTranscription
        source={{ id, type: SRT_MIME }}
        nom="Comité.srt"
        diffusion={{
          adresses: [{ label: "À", value: "comite@exemple.fr" }],
          envoi: [
            {
              label: "Message",
              value: "Nous refusons la suppression de la permanence.",
            },
          ],
        }}
      />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.click(
    vue.getByRole("button", { name: "Comparer avec Comité.srt" }),
  );
  const lecteur = within(await vue.findByRole("dialog"));
  await user.type(
    lecteur.getByLabelText("Citation ou extrait"),
    "Nous refusons la suppression",
  );
  await user.click(lecteur.getByRole("button", { name: "Rechercher" }));
  await lecteur.findByText("Un passage retrouvé");
  expect(lecteur.getByText(/^00:01:27,000 –/)).toBeTruthy();
  client.clear();
});
