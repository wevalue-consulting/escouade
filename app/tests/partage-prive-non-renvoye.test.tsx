// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  PRIVATE_SHARE_ALREADY_SENT,
  PRIVATE_SHARE_MAYBE_SENT,
} from "@openbot/shared/approval-outcomes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import { stepDetails } from "../src/components/channels/tool-activity";
import { setLocale } from "../src/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#511, point 6) : un partage privé que le contrôle ne refait pas, à l'écran.
 *
 * Un envoi par une application connectée, rejoué après que l'accord du propriétaire a servi, rend
 * « déjà parti » ou « peut-être parti » (#458, #471), sans la marque de refus. Le fil le dessinait
 * comme un résultat d'outil ordinaire, sous le titre de l'envoi, avec la phrase anglaise écrite pour
 * le collègue IA : rien ne disait que rien n'était parti cette fois-ci. L'étape est « non exécutée »,
 * et la personne lit pourquoi, dans sa langue.
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const ENVOI = "mcp__slack__send_message";

function line(result: string) {
  return (
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ServerToolLine args="{}" name={ENVOI} result={result} />
      </QueryClientProvider>,
    ).container.textContent ?? ""
  );
}

function step(result: string): Extract<VisibleChatItem, { kind: "tool" }> {
  return {
    kind: "tool",
    id: "c1",
    toolCall: {
      id: "c1",
      type: "function",
      function: { name: ENVOI, arguments: "{}" },
    },
    result,
  };
}

for (const [nom, phrase, personne] of [
  [
    "peut-être parti",
    PRIVATE_SHARE_MAYBE_SENT,
    "Non renvoyé : ce contenu a peut-être déjà été partagé sur votre accord, sans que l'on sache si cet envoi est arrivé. Rien n'est parti cette fois-ci : vérifiez auprès de ses destinataires.",
  ],
  [
    "déjà parti",
    PRIVATE_SHARE_ALREADY_SENT,
    "Non renvoyé : ce contenu a déjà été partagé une fois, avec votre accord. Rien n'est parti cette fois-ci.",
  ],
] as const) {
  test(`un envoi « ${nom} » se lit « non exécuté », avec la phrase de la personne`, () => {
    // Tel que le fil le porte : la chaîne de l'outil, encodée en JSON, ou telle quelle.
    for (const resultat of [JSON.stringify(phrase), phrase]) {
      const texte = line(resultat);
      expect(texte).toContain("non exécuté");
      expect(texte).toContain(personne);
      expect(texte).not.toContain("not to be sent again");
      expect(texte).not.toContain("Bloqué");
      cleanup();
    }
    // Dans un groupe d'étapes, le même statut et la même phrase.
    const details = stepDetails(step(JSON.stringify(phrase)));
    expect(details.unfinished).toBe("not-run");
    expect(details.failed).toBe(false);
    expect(details.output).toBe(personne);
  });

  test(`un envoi « ${nom} » rendu derrière la marque de refus (porte distante) est bloqué, avec la phrase de la personne`, () => {
    const texte = line(`Refused. ${phrase}`);
    expect(texte).toContain("Bloqué");
    expect(texte).toContain(personne);
    expect(texte).not.toContain("not to be sent again");
  });
}

test("témoin : un envoi parti reste un résultat ordinaire", () => {
  const texte = line(JSON.stringify("Message posted to #général."));
  expect(texte).not.toContain("non exécuté");
  expect(texte).not.toContain("Non renvoyé");
  expect(texte).toContain("Message posted to #général.");
});
