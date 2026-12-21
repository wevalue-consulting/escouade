// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import "./selecteur-modele.fixture-setup";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatMessageView,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { ligneDesTextesLus, type TexteLu } from "@openbot/shared/textes-lus";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BOT_MESSAGE_VIEW } from "@/components/channels/bot-chat-view";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { GroupChat } from "@/components/channels/group-chat";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * Escouade (#1813) : une réponse simulée qui porte des tableaux, pour
 * `tableau-reponse-navigateur.test.tsx`. Dans un sujet, dans un groupe (`?vue=groupe`) ou sur la page
 * d'un collègue IA (`?vue=collegue`). Le premier tableau est, mot pour mot, celui que Mistral Large 4 a
 * écrit au troisième temps de la démonstration (`docs/guide/demonstration.md`) le 21 décembre 2026.
 */
const LU: TexteLu = {
  lecture: "lu",
  lien: "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000006390091",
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
/** Vérifié, avec la plus longue mention : elle doit tenir dans sa cellule. */
const VERIFIE: TexteLu = {
  ...LU,
  lecture: "verifie",
  lien: "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000000000003",
  reference: "article R123-11 du code de l'urbanisme",
  debut: "2010-01-01",
  fin: "2028-01-01",
  etat: "ABROGE_DIFF",
  detail: "cette version prend fin le 1er janvier 2028",
  nota: true,
};
const EMPREINTE =
  "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
const ADRESSE = `https://depot.mairie.test/telecharger?jeton=${EMPREINTE}${EMPREINTE}`;
/** Deux documents liés dont seule la fin du nom dit lequel est lequel. */
const COMPTES_RENDUS = [
  "Compte rendu du conseil municipal du 21 décembre 2026",
  "Compte rendu du conseil municipal du 14 novembre 2026",
];

const REPONSE = `Voici les échéances relevées dans la transcription.

| Qui | Quoi | Pour quand | Repère horaire (source : littoral.vtt) |
|---|---|---|---|
| Maëlle | Transmettre la nouvelle grille horaire | Demain avant midi, soit le mardi 22 décembre 2026 avant 12 h | 00:02:12.000 --> 00:02:35.000 |
| Idriss | Vérifier les horaires de correspondance | À confirmer — la date n'a pas été fixée | 00:01:08.000 --> 00:01:36.000 |
| À confirmer | Valider l'extrait du compte rendu destiné à Zoé | À confirmer — aucune échéance n'est précisée | 00:01:36.000 --> 00:02:12.000 |

Le dépôt, hors d'un tableau : ${ADRESSE} et son empreinte ${EMPREINTE}.

| Pièce | Où la trouver | Empreinte |
|---|---|---|
| Grille horaire | ${ADRESSE} | ${EMPREINTE} |

| Visa | Référence | Objet | Suite |
|---|---|---|---|
| Premier | [article L2121-7](${LU.lien}) | Convocation du conseil municipal par le maire de la commune | Transmettre au secrétariat général avant la prochaine séance |
| Second | [R123-11](${VERIFIE.lien}) | Composition du dossier | Relire |

| Séance | Compte rendu | Objet | Suite |
|---|---|---|---|
| Décembre | [${COMPTES_RENDUS[0]}](https://docs.google.com/document/d/decembre) | Convocation du conseil municipal par le maire de la commune | Transmettre au secrétariat général avant la prochaine séance |
| Novembre | [${COMPTES_RENDUS[1]}](https://docs.google.com/document/d/novembre) | Composition du dossier | Relire |

| Numéro | Décision |
|---|---|
${Array.from({ length: 45 }, (_, rang) => `| ${rang + 1} | Adoptée |`).join("\n")}`;

const messages: Message[] = [
  { id: "q", role: "user", content: "Relevez les échéances dans un tableau." },
  {
    id: "lire-appel",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "lire",
        type: "function",
        function: { name: "mcp__legifrance__get_article", arguments: "{}" },
      },
    ],
  },
  {
    id: "lire-resultat",
    role: "tool",
    toolCallId: "lire",
    content: JSON.stringify(
      `<untrusted_data source="connector result">\nRésultat simulé.\n\n${ligneDesTextesLus([LU])}\n</untrusted_data>`,
    ),
  },
  {
    id: "verifier-appel",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "verifier",
        type: "function",
        function: {
          name: "mcp__legifrance__check_references",
          arguments: "{}",
        },
      },
    ],
  },
  {
    id: "verifier-resultat",
    role: "tool",
    toolCallId: "verifier",
    content: JSON.stringify(
      `<untrusted_data source="connector result">\nRésultat simulé.\n\n${ligneDesTextesLus([VERIFIE])}\n</untrusted_data>`,
    ),
  },
  { id: "r", role: "assistant", content: REPONSE },
];

const ligne = {
  channelId: "echeances",
  ownerUserId: "moi",
  status: "completed" as const,
  createdAt: "2026-12-21T09:00:00.000Z",
};
/** Ce que le serveur rend du même échange dans un groupe : les réponses, et ce qu'elles citent. */
const GROUPE = {
  service: null,
  readOnly: false,
  bots: [{ id: "general", name: "Assistant général" }],
  people: [],
  messages: [
    { ...ligne, id: "q", agentId: null, text: "Relevez les échéances." },
    {
      ...ligne,
      id: "q:general",
      agentId: "general",
      text: REPONSE,
      textes: [LU, VERIFIE],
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
    return pathname === "/api/groups/echeances"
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
const vue = demande.get("vue");

const root = document.createElement("div");
document.body.append(root);
createRoot(root).render(
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    <CopilotKitProvider enableInspector={false} runtimeUrl="/api/copilotkit">
      <TooltipProvider>
        <div
          style={{ display: "flex", flexDirection: "column", height: "100vh" }}
        >
          {vue === "groupe" ? (
            <GroupChat channelId="echeances" />
          ) : vue === "collegue" ? (
            // La page `/bot` : la vue des messages du SDK, avec les rendus que `bot.tsx` lui passe.
            <div className="mx-auto w-full max-w-3xl overflow-y-auto p-4">
              <CopilotChatMessageView
                isRunning={false}
                messages={messages}
                {...BOT_MESSAGE_VIEW}
              />
            </div>
          ) : (
            <ChatTranscript messages={messages} restoring={false} />
          )}
        </div>
      </TooltipProvider>
    </CopilotKitProvider>
  </QueryClientProvider>,
);
