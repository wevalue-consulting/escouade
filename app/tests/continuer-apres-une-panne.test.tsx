// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { AVIS_DE_PANNE } from "@openbot/shared/approval-outcomes";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/** #2181 : l'avis d'une reprise que le modèle a fait échouer porte le geste qui la relance. */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  setLocale("en");
  GlobalRegistrator.unregister();
});

const demande: Message = { id: "u1", role: "user", content: "Traite le lot." };
const avis = (fin: string): Message => ({
  id: `approval:carte${fin}`,
  role: "assistant",
  content: "Je n'ai pas pu continuer après votre décision.",
});

function fil(messages: Message[]) {
  const envoyes: string[] = [];
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ConversationProvider ask={(texte) => envoyes.push(texte)}>
          <ChatTranscript messages={messages} restoring={false} />
        </ConversationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return {
    envoyes,
    bouton: () => view.queryByRole("button", { name: "Continuer" }),
  };
}

test("sous l'avis, Continuer envoie le mot qui reprend, une fois par double-clic", () => {
  const { envoyes, bouton } = fil([demande, avis(AVIS_DE_PANNE)]);
  const continuer = bouton() as HTMLElement;
  fireEvent.click(continuer, { detail: 1 });
  fireEvent.click(continuer, { detail: 2 });
  expect(envoyes).toEqual(["Continuez."]);
});

test("aucun bouton : un avis sans suite possible, une coupure, un avis déjà suivi d'un message", () => {
  for (const messages of [
    [demande, avis(":panne-close")],
    [demande, avis(":cut-off")],
    [demande, avis(AVIS_DE_PANNE), { ...demande, id: "u2" }],
  ]) {
    expect(fil(messages).bouton()).toBeNull();
    cleanup();
  }
});
