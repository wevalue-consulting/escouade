// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  MutationObserver,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { WaitingForYou } from "@/components/approvals/waiting";
import {
  leaveOffline,
  outboxSession,
  waitingIn,
} from "@/components/channels/composer/offline-outbox";
import {
  stashFirstMessage,
  takeFirstMessage,
} from "@/components/channels/transcript-messages";
import {
  answerPersonQuestionMutationOptions,
  decideApprovalMutationOptions,
} from "@/lib/approvals";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys, currentUserQueryOptions } from "@/lib/auth/queries";
import { watchSession } from "@/lib/auth/session-watch";
import {
  beginPendingStart,
  readPendingStart,
  settlePendingStart,
  startedChannelFor,
  stashFailedStart,
  takeFailedStart,
} from "@/lib/channels/pending-start";

const client = new QueryClient();
client.mount();
const output = document.createElement("output");
document.body.append(output);
// Retarder le départ pour observer la reprise effective de la file. Le
// dernier parcours conserve la navigation normale vers /sign.
watchSession(
  client,
  location.search
    ? undefined
    : () => {
        output.textContent = "Déconnexion reçue";
      },
);
if (location.search === "?concurrent") {
  // Ce second récepteur observe la fermeture avant de libérer le POST.
  const session = outboxSession();
  const witness = new BroadcastChannel("escouade-session");
  witness.onmessage = () => {
    if (outboxSession() !== session) output.textContent = "Écritures fermées";
    witness.close();
  };
}
let user = await client.fetchQuery(currentUserQueryOptions());
const box = document.createElement("div");
document.body.append(box);
const root = createRoot(box);
function showQuestions() {
  if (!location.search)
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(WaitingForYou, { key: user?.id }),
      ),
    );
}
showQuestions();
const answer = new MutationObserver(
  client,
  answerPersonQuestionMutationOptions(client),
);
const decide = new MutationObserver(
  client,
  decideApprovalMutationOptions(client),
);
let results: Promise<PromiseSettledResult<unknown>[]>;

function button(text: string, run: () => void) {
  const element = document.createElement("button");
  element.textContent = text;
  element.onclick = run;
  document.body.append(element);
}

button("Suspendre", () => {
  if (onlineManager.isOnline()) throw new Error("Le réseau n'est pas suspendu");
  client.removeQueries({ queryKey: authKeys.currentUser() });
  beginPendingStart("p", { text: "début", agentId: null });
  settlePendingStart("p", "commun");
  stashFailedStart("p", { text: "refus", error: "échec" });
  stashFirstMessage("commun", "premier");
  leaveOffline(
    "commun",
    [{ id: "m", text: "message", commandIds: [], attachments: [] }],
    async () => [],
    true,
    outboxSession(),
  );
  results = Promise.allSettled([
    answer.mutate({ id: "q", response: user?.id ?? "" }),
    decide.mutate({ id: "d", choice: "allow_once" }),
  ]);
  if (
    client.getMutationCache().findAll({ predicate: (m) => m.state.isPaused })
      .length === 2
  )
    output.textContent = "En pause";
});
button("Vérifier", () => {
  const messages = [
    waitingIn("commun"),
    readPendingStart("p"),
    startedChannelFor("p"),
    takeFailedStart(),
    takeFirstMessage("commun"),
  ];
  output.textContent = `${messages.filter(Boolean).length} en mémoire`;
});
button("Relire", async () => {
  user = await client.fetchQuery({
    ...currentUserQueryOptions(),
    staleTime: 0,
  });
  showQuestions();
  answer.setOptions(answerPersonQuestionMutationOptions(client));
  decide.setOptions(decideApprovalMutationOptions(client));
  output.textContent = `Compte ${user?.id}`;
});
button("Reprendre", async () => {
  output.textContent = (await results).map((result) => result.status).join(" ");
});
button("Déconnecter", async () => {
  const end = new MutationObserver(client, signOutMutationOptions(client));
  output.textContent = await end.mutate().then(
    () => "Fermée",
    () => "Refusée",
  );
});
