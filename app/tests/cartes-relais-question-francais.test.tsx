// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  APPROVED_IN_PROGRESS,
  PRIVATE_SHARE_MAYBE_SENT,
} from "@openbot/shared/approval-outcomes";
import { HANDOFF_MAYBE_LOST } from "@openbot/shared/handoff-markers";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { EscalationTool } from "@/lib/copilot/escalation-tool";
import { HandoffTool } from "@/lib/copilot/handoff-tool";
import { HANDED_OVER } from "@/lib/copilot/markers";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#524, point 5) : les cartes `message_bot` et `ask_person` du fil, dépliées, en français.
 *
 * La réponse de ces deux outils est écrite pour le collègue IA, en anglais, souvent avec une consigne.
 * La carte de `message_bot` la montrait telle quelle, « peut-être parti » compris. Elle montre la
 * phrase de la personne quand la réponse est connue, et rien d'autre en français. Celle
 * d'`ask_person` ne montrait aucune réponse : elle montre la phrase de la personne, et seulement elle.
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

type Renderer = ComponentType<Record<string, unknown>>;

/** L'étape telle que le fil la dessine, par le registre du SDK, avec la réponse encodée en JSON. */
async function etape(
  outil: "message_bot" | "ask_person",
  args: Record<string, unknown>,
  reponse: string,
) {
  let copilotkit: ReturnType<typeof useCopilotKit>["copilotkit"] | undefined;
  function Capture() {
    copilotkit = useCopilotKit().copilotkit;
    return null;
  }
  const Outil = outil === "message_bot" ? HandoffTool : EscalationTool;
  const renderer = () =>
    copilotkit?.renderToolCalls.find((candidate) => candidate.name === outil)
      ?.render as Renderer | undefined;
  const tree = render(
    <CopilotKitProvider>
      <Outil />
      <Capture />
    </CopilotKitProvider>,
  );
  await waitFor(() => expect(renderer()).toBeDefined());
  const Step = renderer() as Renderer;
  tree.rerender(
    <CopilotKitProvider>
      <Outil />
      <Capture />
      <Step
        args={args}
        name={outil}
        result={JSON.stringify(reponse)}
        status="complete"
        toolCallId={`appel-${outil}`}
      />
    </CopilotKitProvider>,
  );
  return tree.container.textContent ?? "";
}

const RELAIS = { bot: "Research", task: "Résume la note budget." };
const QUESTION = { question: "Faut-il envoyer la note au groupe ?" };
const NON_RENVOYE =
  "Non renvoyé : ce contenu a peut-être déjà été partagé sur votre accord, sans que l'on sache si cet envoi est arrivé. Rien n'est parti cette fois-ci : vérifiez auprès de ses destinataires.";

test("message_bot, un relais que le partage privé ne refait pas : la phrase de la personne, pas celle du modèle", async () => {
  const texte = await etape("message_bot", RELAIS, PRIVATE_SHARE_MAYBE_SENT);
  expect(texte).toContain("Bloqué");
  expect(texte).toContain(NON_RENVOYE);
  expect(texte).not.toContain("not to be sent again");
});

test("message_bot, un relais autorisé pas encore parti : « Autorisé », jamais « Bloqué »", async () => {
  const texte = await etape("message_bot", RELAIS, APPROVED_IN_PROGRESS);
  expect(texte).toContain("A demandé à Research, autorisé");
  expect(texte).toContain("Vous l'avez autorisée.");
  expect(texte).not.toContain("Bloqué");
});

test("message_bot, un relais peut-être perdu après la prise de l'accord : dit en français", async () => {
  const texte = await etape(
    "message_bot",
    RELAIS,
    `${HANDOFF_MAYBE_LOST} the owner's permission for it was used, then sending it failed. It is not to be sent again on that permission. The owner has been told, and can ask for it again.`,
  );
  expect(texte).toContain(
    "Peut-être pas parti : l'accord donné pour ce relais a servi, puis l'envoi a échoué.",
  );
  expect(texte).not.toContain("may not have been sent");
  expect(texte).not.toContain("owner has been told");
});

test("message_bot : la consigne du modèle, après un relais parti ou un refus du bureau, n'est pas montrée", async () => {
  const parti = await etape(
    "message_bot",
    RELAIS,
    `${HANDED_OVER}Research. It has not replied yet: its answer arrives later as a separate message in this conversation. End your turn now with one sentence telling the person you asked it and what for.`,
  );
  expect(parti).toContain("A demandé à Research");
  expect(parti).toContain("Résume la note budget.");
  expect(parti).not.toContain("End your turn");
  cleanup();
  const refuse = await etape(
    "message_bot",
    RELAIS,
    "This turn has already asked 3 Bots, which is as many as this deployment allows. Answer with what you have, or ask the person.",
  );
  expect(refuse).toContain("Bloqué");
  expect(refuse).not.toContain("Answer with what you have");
});

test("ask_person, une question que le partage privé ne repose pas : la phrase de la personne, et rien du modèle", async () => {
  const texte = await etape("ask_person", QUESTION, PRIVATE_SHARE_MAYBE_SENT);
  expect(texte).toContain("Bloqué");
  expect(texte).toContain(NON_RENVOYE);
  expect(texte).not.toContain("not to be sent again");
  cleanup();
  const tombee = await etape(
    "ask_person",
    QUESTION,
    "That did not reach anybody: nobody could be asked just now. Say so plainly, answer only what you can settle yourself, and do not tell them a person has been asked.",
  );
  expect(tombee).not.toContain("Say so plainly");
});

test("témoin, en anglais : la carte de message_bot garde la réponse inconnue telle quelle", async () => {
  setLocale("en");
  try {
    const texte = await etape(
      "message_bot",
      RELAIS,
      "This turn has already asked 3 Bots, which is as many as this deployment allows. Answer with what you have, or ask the person.",
    );
    expect(texte).toContain("Answer with what you have");
  } finally {
    setLocale("fr");
  }
});
