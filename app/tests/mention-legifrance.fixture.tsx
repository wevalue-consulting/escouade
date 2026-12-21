// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import "./selecteur-modele.fixture-setup";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { ligneDesTextesLus, type TexteLu } from "@openbot/shared/textes-lus";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GroupChat } from "@/components/channels/group-chat";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Escouade (#1787) : une réponse simulée qui cite Légifrance, avec les trois mentions, pour
 * `mention-legifrance-navigateur.test.tsx`. Dans un sujet, dont le fil porte les résultats, ou dans un
 * groupe (`?vue=groupe`), dont le serveur, joué par le test, ne rend que des réponses.
 */
const SITE = "https://www.legifrance.gouv.fr";
const LU: TexteLu = {
  lecture: "lu",
  lien: `${SITE}/codes/article_lc/LEGIARTI000006390091`,
  reference: "article L2121-7 du code général des collectivités territoriales",
  base: "LEGI",
  cid: "LEGIARTI000006390088",
  version: "LEGIARTI000006390091",
  debut: "2020-01-01",
  etat: "VIGUEUR",
  resultat: "en-vigueur",
  dateDemandee: "2026-12-21",
  luLe: "2026-12-21",
};
const VERIFIES: TexteLu[] = [
  {
    ...LU,
    lecture: "verifie",
    lien: `${SITE}/loda/id/LEGITEXT000006068624`,
    reference:
      "Loi n° 78-17 du 6 janvier 1978 relative à l'informatique, aux fichiers et aux libertés",
    nota: true,
  },
  {
    ...LU,
    lecture: "verifie",
    lien: `${SITE}/codes/article_lc/LEGIARTI000000000003`,
    reference: "article R123-11 du code de l'urbanisme",
    debut: "2010-01-01",
    fin: "2028-01-01",
    etat: "ABROGE_DIFF",
    detail: "cette version prend fin le 1er janvier 2028",
    nota: true,
  },
];
const [LOI, URBANISME] = VERIFIES as [TexteLu, TexteLu];

const REPONSE = `Les visas de la délibération :

- [l'article L2121-7 du code général des collectivités territoriales](${LU.lien}) ;
- [la loi n° 78-17 du 6 janvier 1978](${LOI.lien}) ;
- [l'article R123-11 du code de l'urbanisme](${URBANISME.lien}) ;
- [l'article L2131-1 du même code](${SITE}/codes/article_lc/LEGIARTI000000000004).`;

const lecture = (id: string, outil: string, textes: TexteLu[]): Message[] => [
  {
    id: `${id}-appel`,
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id,
        type: "function",
        function: { name: `mcp__legifrance__${outil}`, arguments: "{}" },
      },
    ],
  },
  {
    id: `${id}-resultat`,
    role: "tool",
    toolCallId: id,
    content: JSON.stringify(
      `<untrusted_data source="connector result">\nRésultat simulé.\n\n${ligneDesTextesLus(textes)}\n</untrusted_data>`,
    ),
  },
];
const messages: Message[] = [
  {
    id: "q",
    role: "user",
    content: "Vérifiez les visas de cette délibération.",
  },
  ...lecture("lire", "get_article", [LU]),
  ...lecture("verifier", "check_references", VERIFIES),
  { id: "r", role: "assistant", content: REPONSE },
];

const ligne = {
  channelId: "visas",
  ownerUserId: "moi",
  status: "completed" as const,
  createdAt: "2026-12-21T09:00:00.000Z",
};
/** Ce que le serveur rend du même échange dans un groupe : les réponses, et ce qu'elles citent. */
const GROUPE = {
  service: null,
  readOnly: false,
  bots: [{ id: "veille", name: "Veille" }],
  people: [],
  messages: [
    { ...ligne, id: "q", agentId: null, text: "Vérifiez les visas." },
    {
      ...ligne,
      id: "q:veille",
      agentId: "veille",
      text: REPONSE,
      textes: [LU, ...VERIFIES],
    },
  ],
};
const fetchReel = window.fetch;
window.fetch = Object.assign(
  async (...appel: Parameters<typeof fetch>) => {
    const { pathname } = new URL(
      appel[0] instanceof Request ? appel[0].url : String(appel[0]),
      window.location.href,
    );
    return pathname === "/api/groups/visas"
      ? Response.json(GROUPE)
      : fetchReel(...appel);
  },
  { preconnect: fetchReel.preconnect },
);

const demande = new URLSearchParams(window.location.search);
document.documentElement.classList.toggle(
  "dark",
  demande.get("theme") === "dark",
);

const root = document.createElement("div");
document.body.append(root);
createRoot(root).render(
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <CopilotKitProvider runtimeUrl="/api/copilotkit">
      <TooltipProvider>
        <div
          style={{ display: "flex", flexDirection: "column", height: "100vh" }}
        >
          {demande.get("vue") === "groupe" ? (
            <GroupChat channelId="visas" />
          ) : (
            <ChatTranscript messages={messages} restoring={false} />
          )}
        </div>
      </TooltipProvider>
    </CopilotKitProvider>
  </QueryClientProvider>,
);
