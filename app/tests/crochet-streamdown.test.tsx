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
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import {
  ChatTranscript,
  ServerToolLine,
} from "../src/components/channels/chat-transcript";
import { StepOutput } from "../src/components/channels/tool-activity";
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

const VRAI_LIEN = "Le [compte rendu](https://exemple.fr/cr) est prêt.";

function sansAjout(conteneur: HTMLElement, garde: string) {
  const texte = conteneur.textContent ?? "";
  expect(texte).not.toContain("streamdown:");
  expect(texte).toContain(garde);
  // Le dernier élément affiché reste tel quel.
  expect(texte).toContain("Agenda : travail");
  expect(texte).not.toContain("travail]");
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
