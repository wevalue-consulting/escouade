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
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import { type LiveSource, liveDictationSource } from "@/lib/dictation/live";
import { dictationMode } from "@/lib/dictation/mode";
import { queryClient } from "@/query-client";
import { installChrome } from "./browser-narration.fixture";
import {
  installDesktopShell,
  removeDesktopShell,
} from "./desktop-shell.fixture";
import { onDeviceModel } from "./on-device-speech.fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * LA DICTÉE DU NAVIGATEUR (#110). Sans fournisseur de transcription, le composeur ne propose la dictée
 * « live » que si le déploiement la permet (`browserDictation` sur /api/capabilities, coupé par
 * défaut sous le profil souverain), et, dans un navigateur, seulement là où la parole reste sur
 * l'appareil : chaque reconnaissance pose `processLocally`, et le micro n'apparaît pas ailleurs.
 *
 * Le Chrome de ces tests rejoue une vraie session (browser-narration.fixture.ts) et son côté « sur
 * l'appareil » suit la spécification et Chromium 151 (on-device-speech.fixture.ts).
 */

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const realFetch = globalThis.fetch;

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://127.0.0.1/",
    settings: { navigator: { userAgent: MAC } },
  }),
);
afterEach(() => {
  cleanup();
  queryClient.clear();
  removeDesktopShell();
  globalThis.fetch = realFetch;
  const speech = globalThis as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  delete speech.SpeechRecognition;
  delete speech.webkitSpeechRecognition;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Ce que le serveur annonce, déjà lu. */
function announce(capabilities: Record<string, unknown>) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: false,
    transcription: false,
    ...capabilities,
  });
}

/** Ce que le serveur répond à /api/capabilities, lu par la vraie requête du composeur. */
function serve(answer: () => Response) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    if (url === "/api/capabilities") return answer();
    return Response.json({});
  }) as unknown as typeof fetch;
  return asked;
}

function renderComposer() {
  const sent: string[] = [];
  const view = render(
    <Composer
      compact
      initialValue="Brouillon"
      onSubmit={(draft) => {
        sent.push(draft.text);
      }}
    />,
  );
  const box = () => view.getByRole("textbox", { name: "Message" });
  const enter = () => fireEvent.keyDown(box(), { key: "Enter" });
  return { view, box, enter, sent };
}

/** Le composeur est dessiné, ses réponses sont arrivées, et il n'a pas de micro. */
async function expectNoMicrophone(view: ReturnType<typeof render>) {
  await view.findByRole("button", { name: "Send message" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(view.queryByRole("button", { name: "Dictate a message" })).toBeNull();
}

/**
 * Le micro, une fois que React a fini tout ce que son apparition déclenche (#145).
 *
 * Il apparaît quand le navigateur a répondu à `available()`, et le rendu qui le montre laisse des effets
 * à passer ensuite. L'un d'eux est le nettoyage de l'effet d'avant, celui du mode encore nul, qui arrête
 * la dictée (use-dictation.ts). Un clic arrivé entre ce rendu et ses effets était donc annulé aussitôt,
 * sans message : une fois en CI, et 8 fois sur 300 au banc d'essai, à côté d'un autre essai. Une
 * personne ne clique pas si vite ; un test qui clique dès que `findByRole` voit le bouton, si.
 *
 * `settleReactWork` attend que React n'ait plus rien à faire, la réponse d'`available()` et ces effets
 * compris, sans délai à deviner : le micro est alors là, ou le test le dit.
 */
async function settledMicrophone(view: ReturnType<typeof render>) {
  await settleReactWork();
  return view.getByRole("button", { name: "Dictate a message" });
}

/** Combien de fois le navigateur a été interrogé sur la reconnaissance sur l'appareil. */
function countAvailability() {
  const Recognition = (globalThis as { SpeechRecognition?: unknown })
    .SpeechRecognition as { available: (...args: never[]) => unknown };
  const available = Recognition.available;
  const calls: unknown[] = [];
  Recognition.available = (...args: never[]) => {
    calls.push(args);
    return available.apply(Recognition, args);
  };
  return calls;
}

describe("le calcul du mode", () => {
  const browser = { platform: "browser" } as LiveSource;
  const desktop = { platform: "mac" } as LiveSource;

  test("un fournisseur de transcription l'emporte, quel que soit le réglage", () => {
    for (const browserDictation of [true, false, undefined])
      expect(
        dictationMode(
          { transcription: true, browserDictation },
          browser,
          undefined,
        ),
      ).toBe("recording");
  });

  test("le réglage coupé : aucun micro « live », même sur l'appareil", () => {
    for (const source of [browser, desktop])
      expect(
        dictationMode(
          { transcription: false, browserDictation: false },
          source,
          "available",
        ),
      ).toBeNull();
  });

  test("une capacité non annoncée, ou un serveur illisible, vaut coupé", () => {
    for (const source of [browser, desktop]) {
      expect(
        dictationMode({ transcription: false }, source, "available"),
      ).toBeNull();
      expect(dictationMode(undefined, source, "available")).toBeNull();
    }
  });

  test("permise : dans un navigateur, seulement si la langue est ou sera sur l'appareil", () => {
    const allowed = { transcription: false, browserDictation: true };
    for (const status of ["available", "downloadable", "downloading"] as const)
      expect(dictationMode(allowed, browser, status)).toBe("live");
    for (const status of ["unavailable", "unsupported", undefined] as const)
      expect(dictationMode(allowed, browser, status)).toBeNull();
    expect(dictationMode(allowed, null, "available")).toBeNull();
    expect(dictationMode(allowed, desktop, undefined)).toBe("live");
  });
});

describe("le réglage du déploiement", () => {
  test("coupé : Chrome, qui sait dicter sur l'appareil, n'a pas de micro et n'est même pas interrogé", async () => {
    announce({ browserDictation: false });
    const recognitions = installChrome();
    const asked = countAvailability();
    const { view } = renderComposer();
    await expectNoMicrophone(view);
    expect(asked).toEqual([]);
    expect(recognitions).toEqual([]);
  });

  test("coupé : la fenêtre OpenBot Desktop n'a pas de micro non plus", async () => {
    announce({ browserDictation: false });
    const { calls } = installDesktopShell();
    const { view } = renderComposer();
    await expectNoMicrophone(view);
    expect(calls).toEqual([]);
  });

  test("non annoncé par le serveur : pas de micro", async () => {
    const asked = serve(() =>
      Response.json({ generativeUi: false, transcription: false }),
    );
    installDesktopShell();
    const { view } = renderComposer();
    await waitFor(() =>
      expect(
        queryClient.getQueryState(deploymentKeys.capabilities())?.status,
      ).toBe("success"),
    );
    expect(asked).toContain("/api/capabilities");
    await expectNoMicrophone(view);
  });

  test("illisible : pas de micro", async () => {
    serve(() => Response.json({ error: "indisponible" }, { status: 503 }));
    installDesktopShell();
    const { view } = renderComposer();
    await waitFor(
      () =>
        expect(
          queryClient.getQueryState(deploymentKeys.capabilities())?.status,
        ).toBe("error"),
      { timeout: 4_000 },
    );
    await expectNoMicrophone(view);
    // La requête est rejouée une fois (query-client.ts) : l'erreur arrive au bout d'une seconde.
  }, 8_000);

  test("annoncé permis par le serveur : le micro est là", async () => {
    serve(() =>
      Response.json({
        generativeUi: false,
        transcription: false,
        browserDictation: true,
      }),
    );
    installDesktopShell();
    const { view } = renderComposer();
    await view.findByRole("button", { name: "Dictate a message" });
  });

  test("un fournisseur de transcription garde son micro quand la dictée du navigateur est coupée", async () => {
    announce({ transcription: true, browserDictation: false });
    installChrome();
    const { view } = renderComposer();
    await view.findByRole("button", { name: "Dictate a message" });
  });
});

describe("permise : sur l'appareil, ou pas de micro", () => {
  test("la reconnaissance de Chrome pose processLocally, et les mots arrivent", async () => {
    announce({ browserDictation: true });
    const recognitions = installChrome();
    const { view, box } = renderComposer();
    fireEvent.click(await settledMicrophone(view));
    await waitFor(() =>
      expect(box().textContent).toBe(
        "Brouillon I am opening the expenses page",
      ),
    );
    expect(recognitions).toHaveLength(1);
    expect(recognitions[0]?.processLocally).toBe(true);
  });

  test("un navigateur sans reconnaissance sur l'appareil (ancien Chrome, Edge sans son modèle) n'a pas de micro", async () => {
    announce({ browserDictation: true });
    const recognitions = installChrome(null);
    expect(liveDictationSource()).toBeNull();
    const { view } = renderComposer();
    await expectNoMicrophone(view);
    expect(recognitions).toEqual([]);
  });

  test("une langue que cet appareil ne sait pas reconnaître : pas de micro", async () => {
    announce({ browserDictation: true });
    // Rien sur l'appareil : `available()` répond `unavailable` pour toute langue.
    installChrome(onDeviceModel({}));
    expect(liveDictationSource()?.platform).toBe("browser");
    const { view } = renderComposer();
    await expectNoMicrophone(view);
  });

  test("une langue à télécharger : le clic la demande, et rien n'écoute avant qu'elle soit là", async () => {
    announce({ browserDictation: true });
    const model = onDeviceModel({ "*": "downloadable" });
    const recognitions = installChrome(model);
    const { view, box } = renderComposer();
    const microphone = await settledMicrophone(view);
    // Le clic de la personne, que seul install() peut employer à télécharger.
    model.activation = true;
    fireEvent.click(microphone);
    expect(model.installs).toEqual([navigator.language]);
    await view.findByText(
      "Your browser is getting speech recognition for your language ready on this device. The first time, it downloads it.",
    );
    expect(recognitions).toEqual([]);
    model.finishDownloads();
    await waitFor(() =>
      expect(box().textContent).toBe(
        "Brouillon I am opening the expenses page",
      ),
    );
    expect(recognitions).toHaveLength(1);
    expect(recognitions[0]?.processLocally).toBe(true);
  });

  test("un téléchargement refusé par le navigateur : un message, et rien n'écoute", async () => {
    announce({ browserDictation: true });
    const model = onDeviceModel({ "*": "downloadable" });
    const recognitions = installChrome(model);
    const { view, box } = renderComposer();
    const microphone = await settledMicrophone(view);
    // Sans le clic reconnu par le navigateur, install() est refusé (NotAllowedError). Le test attend ce
    // refus lui-même, puis qu'act ait laissé React dessiner ce qui en suit : pas de délai à deviner.
    let refused: unknown;
    await act(async () => {
      fireEvent.click(microphone);
      refused = await model.answers[0]?.catch((error: unknown) => error);
    });
    expect(refused).toMatchObject({ name: "NotAllowedError" });
    const alert = view.getByRole("alert");
    expect(alert.textContent).toContain(
      "The browser couldn't get dictation ready on this device.",
    );
    expect(recognitions).toEqual([]);
    expect(box().textContent).toBe("Brouillon");
  });

  test("Entrée juste après le clic, pendant que le navigateur cherche la langue : rien n'est envoyé, et rien n'écoute", async () => {
    announce({ browserDictation: true });
    const model = onDeviceModel({ "*": "downloadable" });
    const recognitions = installChrome(model);
    const { view, enter, sent } = renderComposer();
    const microphone = await settledMicrophone(view);
    model.activation = true;
    fireEvent.click(microphone);
    // Le clic a demandé la langue au navigateur, qui ne l'a pas encore : Entrée arrête la dictée.
    enter();
    await view.findByRole("button", { name: "Dictate a message" });
    model.finishDownloads();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sent).toEqual([]);
    expect(recognitions).toEqual([]);
    expect(view.queryByRole("button", { name: "Stop dictation" })).toBeNull();
  });

  test("Stop pendant le téléchargement : la langue arrive ensuite, et rien n'écoute", async () => {
    announce({ browserDictation: true });
    const model = onDeviceModel({ "*": "downloadable" });
    const recognitions = installChrome(model);
    const { view, box } = renderComposer();
    model.activation = true;
    fireEvent.click(await settledMicrophone(view));
    await view.findByText(
      "Your browser is getting speech recognition for your language ready on this device. The first time, it downloads it.",
    );
    fireEvent.click(view.getByRole("button", { name: "Stop dictation" }));
    await view.findByRole("button", { name: "Dictate a message" });
    model.finishDownloads();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(recognitions).toEqual([]);
    expect(view.queryByRole("button", { name: "Stop dictation" })).toBeNull();
    expect(box().textContent).toBe("Brouillon");
  });
});
