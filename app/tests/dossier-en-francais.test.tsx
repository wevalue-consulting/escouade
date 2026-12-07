// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { OnCell, subjectText } from "@/components/audit/audit-cells";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import { stepDetailsIn } from "@/components/channels/tool-activity";
import { FolderNamesContext, folderNamesIn } from "@/lib/folders/folder-steps";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#493, relevé par la PR 477) : une étape dans un dossier partagé de l'ordinateur de la
 * personne nomme son fichier et son dossier. Interface en français, la conversation et le registre
 * disaient « todo.txt in share » : `inFolder` était appelé sans la langue, en anglais par défaut.
 * Ils disent « todo.txt dans share », comme la carte de validation (#255).
 */

beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const GRANT = "host-grant-7712-1794100000000000000";

/** « Vérifier vos dossiers », qui nomme le dossier partagé par son nom. */
const listStep: Extract<VisibleChatItem, { kind: "tool" }> = {
  kind: "tool",
  id: "l",
  toolCall: {
    id: "l",
    type: "function",
    function: { name: "host_list_folders", arguments: "{}" },
  },
  result: JSON.stringify({
    connected: true,
    folders: [{ grantId: GRANT, displayName: "share" }],
  }),
};

/** Un fichier enregistré dans ce dossier. */
const saveStep: Extract<VisibleChatItem, { kind: "tool" }> = {
  kind: "tool",
  id: "w",
  toolCall: {
    id: "w",
    type: "function",
    function: {
      name: "host_write_file",
      arguments: JSON.stringify({
        grantId: GRANT,
        path: "todo.txt",
        content: "passer au pressing",
      }),
    },
  },
  result: "Wrote file. Backup, if the file existed, is .openbot-backups/x",
};

const folders = folderNamesIn([listStep, saveStep]);

test("dans la conversation, une étape nomme son fichier et son dossier en français", () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <FolderNamesContext.Provider value={folders}>
        <ServerToolLine
          args={saveStep.toolCall.function.arguments}
          name="host_write_file"
          result={saveStep.result}
        />
      </FolderNamesContext.Provider>
    </QueryClientProvider>,
  );
  const text = view.container.textContent ?? "";
  expect(text).toContain("todo.txt dans share");
  expect(text).not.toContain(" in share");
});

test("repliée dans une suite d'étapes, aussi, et une commande porte sur tout le dossier", () => {
  expect(stepDetailsIn(folders)(saveStep).detail).toBe("todo.txt dans share");
  expect(
    stepDetailsIn(folders)({
      ...saveStep,
      toolCall: {
        ...saveStep.toolCall,
        function: {
          name: "host_run_command",
          arguments: JSON.stringify({ grantId: GRANT, command: "dir" }),
        },
      },
    }).detail,
  ).toBe("dans share");
});

/** Une ligne du registre pour une étape dans un dossier partagé. */
const row = (payload: Record<string, unknown>) =>
  ({
    id: "e",
    createdAt: "2026-12-07T10:00:00.000Z",
    eventType: "computer.action_allowed",
    targetType: "host_access",
    targetId: GRANT,
    actorUserId: "personne",
    initiatorKind: "person",
    payload,
  }) as unknown as Parameters<typeof subjectText>[0];

test("dans le registre, un fichier et une commande nomment leur dossier en français", () => {
  const file = row({
    action: "host/write_file",
    file: "todo.txt",
    folder: "share",
  });
  const command = row({
    action: "host/run_command",
    command: "dir",
    folder: "share",
  });
  // Paramètres > Activité (noms en mots) comme Administration > Audit (noms enregistrés).
  for (const storedNames of [false, true]) {
    expect(subjectText(file, storedNames)).toBe("todo.txt dans share");
    expect(subjectText(command, storedNames)).toBe("dir dans share");
  }
  const view = render(<OnCell event={file} storedNames={false} />);
  expect(view.container.textContent).toContain("todo.txt dans share");
});

test("une ligne d'avant, sans dossier, garde le fichier seul", () => {
  expect(
    subjectText(row({ action: "host/write_file", file: "todo.txt" }), false),
  ).toBe("todo.txt");
});
