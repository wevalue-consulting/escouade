// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotChatMessageView,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  BOT_MESSAGE_VIEW,
  BotReasoningContent,
} from "../src/components/channels/bot-chat-view";
import {
  ChatTranscript,
  ServerToolLine,
} from "../src/components/channels/chat-transcript";
import { StepOutput } from "../src/components/channels/tool-activity";
import { GalleryMarkdown } from "../src/components/gallery/markdown";
import { GalleryStreamingContext } from "../src/components/gallery/streaming";
import { settleReactWork } from "./settle-react-work";

/**
 * #1674 : un `[` seul dans un texte terminé (la valeur d'un tiers dans un résultat d'outil, ou une
 * réponse finie qui la cite) faisait ajouter par Streamdown, qui répare le Markdown d'un texte encore
 * en train d'arriver, le texte `](streamdown:incomplete-link)` à la fin du dernier élément affiché.
 * Un texte terminé ne se répare plus : le `[` reste un crochet, et un vrai lien reste un lien.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(() => {
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Les trois formes d'un lien inachevé, chacune suivie d'un autre élément, comme dans la revue. */
const CAS = [
  {
    nom: "un `[` seul",
    texte: "- Objet : Budget [ brouillon\n- Agenda : travail",
    garde: "Budget [ brouillon",
  },
  {
    nom: "`[texte` sans fermeture",
    texte: "- Objet : Budget [brouillon\n- Agenda : travail",
    garde: "Budget [brouillon",
  },
  {
    nom: "`[texte](` coupé",
    texte: "- Objet : voir [le compte rendu](\n- Agenda : travail",
    garde: "voir [le compte rendu](",
  },
] as const;

/**
 * Les mêmes, avec un gras et un code non fermés, que la réparation fermait aussi. `attente` est le
 * dernier mot du texte : à l'écran, le dévoilement a rattrapé la réponse. Le lien coupé vient en
 * dernier : pendant le tour, la réparation avale ce qui le suit.
 */
const CAS_FIN_DE_TOUR = [
  { ...CAS[0], attente: "travail" },
  { ...CAS[1], attente: "travail" },
  {
    nom: "`[texte](` coupé",
    texte: "- Agenda : travail\n- Objet : voir [le compte rendu](",
    garde: "voir [le compte rendu](",
    attente: "compte rendu",
  },
  {
    attente: "travail",
    nom: "`**` non fermé",
    texte: "- Objet : **gras non fermé\n- Agenda : travail",
    garde: "**gras non fermé",
  },
  {
    attente: "travail",
    nom: "`` ` `` non fermé",
    texte: "- Objet : `code non fermé\n- Agenda : travail",
    garde: "`code non fermé",
  },
] as const;

const VRAI_LIEN = "Le [compte rendu](https://exemple.fr/cr) est prêt.";

function sansAjout(conteneur: HTMLElement, garde: string) {
  const texte = conteneur.textContent ?? "";
  expect(texte).not.toContain("streamdown:");
  expect(texte).toContain(garde);
  // Le dernier élément affiché reste tel quel.
  expect(texte).toContain("Agenda : travail");
  // Rien n'y est ajouté : ni `](streamdown:incomplete-link)`, ni un `**` ou un `` ` `` de fermeture.
  expect(texte).not.toMatch(/travail[\]*`]/);
  expect(conteneur.querySelector("a")).toBeNull();
  // Ni lien inachevé dessiné comme tel.
  expect(conteneur.querySelector("[data-incomplete]")).toBeNull();
}

function lienGarde(conteneur: HTMLElement) {
  const lien = conteneur.querySelector("a");
  expect(lien?.textContent).toBe("compte rendu");
  expect(lien?.getAttribute("href")).toBe("https://exemple.fr/cr");
}

describe("un résultat d'outil terminé", () => {
  function ligneServeur(resultat: string) {
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <ServerToolLine
          args="{}"
          name="mcp__agenda__list_events"
          result={resultat}
        />
      </QueryClientProvider>,
    );
  }

  for (const { nom, texte, garde } of CAS) {
    test(`affichage brut d'un outil du serveur : ${nom} n'ajoute rien`, () => {
      const vue = ligneServeur(texte);
      sansAjout(vue.container, garde);
    });

    test(`étape d'un groupe d'outils : ${nom} n'ajoute rien`, () => {
      const vue = render(<StepOutput output={texte} />);
      sansAjout(vue.container, garde);
    });
  }

  test("un vrai lien reste un lien, dans les deux affichages", () => {
    lienGarde(ligneServeur(VRAI_LIEN).container);
    cleanup();
    lienGarde(render(<StepOutput output={VRAI_LIEN} />).container);
  });
});

describe("une réponse finie dans le fil", () => {
  const question: Message = { id: "u1", role: "user", content: "Mon agenda ?" };
  const reponse = (contenu: string): Message => ({
    id: "a1",
    role: "assistant",
    content: contenu,
  });

  function fil(messages: Message[], busy: boolean) {
    return (
      <QueryClientProvider client={new QueryClient()}>
        <CopilotKitProvider>
          <ChatTranscript busy={busy} messages={messages} restoring={false} />
        </CopilotKitProvider>
      </QueryClientProvider>
    );
  }

  /** La réponse arrive sous les yeux de la personne, en flux, puis le tour se termine. */
  async function reponseArriveeEnDirect(contenu: string) {
    const vue = render(fil([question], true));
    vue.rerender(fil([question, reponse(contenu.slice(0, 4))], true));
    vue.rerender(fil([question, reponse(contenu)], false));
    const corps = () =>
      vue.container.querySelector<HTMLElement>(".conversation-reply");
    await waitFor(
      () => {
        expect(corps()?.textContent).toContain("travail");
      },
      { timeout: 5_000 },
    );
    const element = corps();
    if (!element) throw new Error("la réponse n'est pas affichée");
    return element;
  }

  for (const { nom, texte, garde } of CAS) {
    test(`${nom} dans une réponse finie n'ajoute rien`, async () => {
      sansAjout(await reponseArriveeEnDirect(texte), garde);
    });
  }

  test("un vrai lien reste un lien dans une réponse finie", async () => {
    const element = await reponseArriveeEnDirect(
      `${VRAI_LIEN}\n\n- Agenda : travail`,
    );
    lienGarde(element);
  });

  /**
   * Le cas courant, relevé par la revue de la PR 1677 : la réponse arrive entière pendant le tour,
   * le dévoilement la rattrape, puis le tour se termine sans texte nouveau. Le `memo` de Streamdown
   * ne compare pas `parseIncompleteMarkdown` : seule, l'option qui tombe ne redessinait rien.
   */
  for (const { nom, texte, garde, attente } of CAS_FIN_DE_TOUR) {
    test(`${nom} : le tour qui se termine sans texte nouveau retire la réparation`, async () => {
      const messages = [question, reponse(texte)];
      const vue = render(fil([question], true));
      vue.rerender(fil(messages, true));
      const corps = () =>
        vue.container.querySelector<HTMLElement>(".conversation-reply");
      // Le dévoilement a rattrapé le texte, encore réparé pendant le tour.
      await waitFor(
        () => {
          expect(corps()?.textContent).toContain(attente);
        },
        { timeout: 5_000 },
      );
      vue.rerender(fil(messages, false));
      await waitFor(() => {
        const element = corps();
        if (!element) throw new Error("la réponse n'est pas affichée");
        sansAjout(element, garde);
      });
    });
  }

  test("une réponse encore en flux garde son rendu progressif : un lien coupé ne s'affiche pas en crochets", async () => {
    const vue = render(fil([question], true));
    vue.rerender(
      fil([question, reponse("Voir [le compte rendu](https://exem")], true),
    );
    const corps = () =>
      vue.container.querySelector(".conversation-reply")?.textContent ?? "";
    await waitFor(
      () => {
        expect(corps()).toContain("compte rendu");
      },
      { timeout: 5_000 },
    );
    expect(corps()).not.toContain("[le compte rendu");
  });
});

/**
 * Les autres textes qui arrivent en flux : la fin du flux, sans texte nouveau, retire la réparation.
 * Chacun passe la même condition à `isAnimating`, que le `memo` de Streamdown compare.
 */
describe("les autres textes en flux, une fois finis", () => {
  const TEXTE = "- Objet : Budget [brouillon\n- Agenda : travail";
  const GARDE = "Budget [brouillon";

  test("le raisonnement de la page /bot", () => {
    const raisonnement = (enCours: boolean) => (
      <BotReasoningContent hasContent isStreaming={enCours}>
        {TEXTE}
      </BotReasoningContent>
    );
    const vue = render(raisonnement(true));
    expect(vue.container.textContent).toContain("streamdown:");
    vue.rerender(raisonnement(false));
    sansAjout(vue.container, GARDE);
  });

  test("le texte d'une carte de la galerie", () => {
    const carte = (enCours: boolean) => (
      <GalleryStreamingContext.Provider value={enCours}>
        <GalleryMarkdown>{TEXTE}</GalleryMarkdown>
      </GalleryStreamingContext.Provider>
    );
    const vue = render(carte(true));
    expect(vue.container.textContent).toContain("streamdown:");
    vue.rerender(carte(false));
    sansAjout(vue.container, GARDE);
  });

  test("la réponse de la page /bot", async () => {
    const messages: Message[] = [
      { id: "u1", role: "user", content: "Mon agenda ?" },
      { id: "a1", role: "assistant", content: TEXTE },
    ];
    const page = (enCours: boolean) => (
      <CopilotKitProvider enableInspector={false}>
        <CopilotChatConfigurationProvider threadId="fil-1674">
          <CopilotChatMessageView
            messages={messages}
            isRunning={enCours}
            {...BOT_MESSAGE_VIEW}
          />
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    );
    const vue = render(page(true));
    const corps = () =>
      vue.container.querySelector<HTMLElement>(".conversation-reply");
    await waitFor(() => {
      expect(corps()?.textContent).toContain("streamdown:");
    });
    vue.rerender(page(false));
    await waitFor(() => {
      const element = corps();
      if (!element) throw new Error("la réponse n'est pas affichée");
      sansAjout(element, GARDE);
    });
  });
});
