// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { attachmentUrl, SRT_MIME, VTT_MIME } from "@openbot/shared/attachments";
import { EXPORT_TRANSCRIPTS_HEADER } from "@openbot/shared/export-transcripts";
import {
  MINUTES_REQUEST_EN,
  MINUTES_REQUEST_FR,
  PREVIOUS_MINUTES_REQUESTS,
} from "@openbot/shared/meeting-minutes";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import type { TranscriptSpeaker } from "@/components/channels/speaker";
import { locale, setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1833) : sous le premier compte rendu du sujet, une phrase de l'application dit de vérifier
 * qui peut le recevoir. Ce que seul un vrai navigateur montre (sélection à la souris, arbre
 * d'accessibilité, petit écran) est dans `verifier-diffusion-navigateur.test.tsx`.
 */
const PHRASE =
  /^Avant d'envoyer, vérifiez qui peut recevoir ce compte rendu\. .*« Points à confirmer ».*transcription/;
const BROUILLON =
  "**Diffusion** : Idriss et Paul [01:36].\n\n**Points à confirmer** : Maëlle reçoit-elle le compte rendu ?";
const ASSISTANT: TranscriptSpeaker = {
  id: "general",
  name: "Assistant général",
  mention: "Assistant général",
  avatarSeed: "general",
};

const avant = locale();
let realFetch: typeof fetch;
/** Le type que le serveur donne à chaque pièce, et s'il y reconnaît un export de Transcripts. */
let servi: { type: string; export?: boolean };
let copies: string[] = [];
let client: QueryClient;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "HEAD"
      ? new Response(null, {
          headers: {
            "Content-Type": servi.type,
            ...(servi.export ? { [EXPORT_TRANSCRIPTS_HEADER]: "1" } : {}),
          },
        })
      : Response.json([])) as typeof fetch;
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (texte: string) => {
        copies.push(texte);
      },
    },
  });
});
afterEach(() => {
  cleanup();
  client.clear();
  copies = [];
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  setLocale(avant);
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Une pièce telle que le navigateur et la file du serveur l'envoient. */
const piece = (filename: string, rang = 1) => {
  const attachmentId = `11b84cec-bd3b-41fd-a506-994a95d73db${rang}`;
  return {
    type: "document" as const,
    source: { type: "url" as const, value: attachmentUrl(attachmentId) },
    metadata: { attachmentId, filename },
  };
};
const demande = (
  text: string = MINUTES_REQUEST_FR,
  pieces = [piece("littoral.vtt")],
  id = "demande",
) =>
  ({
    id,
    role: "user",
    content: [{ type: "text", text }, ...pieces],
  }) as Message;
const reponse = (id = "brouillon", content = BROUILLON): Message => ({
  id,
  role: "assistant",
  content,
});

function ouvrir(
  messages: Message[],
  options: { busy?: boolean; speaker?: TranscriptSpeaker } = {},
) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const fil = (suite: Message[], busy = false) => (
    <QueryClientProvider client={client}>
      <ChatTranscript
        busy={busy}
        messages={suite}
        speaker={options.speaker ?? ASSISTANT}
        threadId="fil"
      />
    </QueryClientProvider>
  );
  const vue = render(fil(messages, options.busy));
  return {
    ...vue,
    redessiner: (suite: Message[], busy?: boolean) =>
      vue.rerender(fil(suite, busy)),
  };
}
const attendreRelire = (vue: ReturnType<typeof ouvrir>) =>
  vue.findAllByText("Relire dans la transcription");
const laisserRepondre = () =>
  act(() => new Promise((fini) => setTimeout(fini, 30)));

for (const [cas, nom, type, texte, exporte] of [
  ["un VTT", "littoral.vtt", VTT_MIME, MINUTES_REQUEST_FR],
  ["un SRT", "littoral.srt", SRT_MIME, MINUTES_REQUEST_FR],
  ["l'export .md", "s.md", "text/markdown", MINUTES_REQUEST_FR, true],
  ["l'export .txt", "s.txt", "text/plain", MINUTES_REQUEST_FR, true],
  ["la demande anglaise", "littoral.vtt", VTT_MIME, MINUTES_REQUEST_EN],
  [
    "la demande d'avant",
    "littoral.vtt",
    VTT_MIME,
    PREVIOUS_MINUTES_REQUESTS[0] ?? "",
  ],
  [
    "la mention du collègue IA",
    "littoral.vtt",
    VTT_MIME,
    `@Assistant général ${MINUTES_REQUEST_FR}`,
  ],
] as const) {
  test(`sous le premier compte rendu : ${cas}`, async () => {
    servi = { type, export: exporte };
    const vue = ouvrir([demande(texte, [piece(nom)]), reponse()]);
    const phrase = await vue.findByText(PHRASE);
    // Avant les boutons qui ouvrent la transcription, dans l'ordre de lecture, après le brouillon.
    const [relire] = await attendreRelire(vue);
    expect(
      phrase.compareDocumentPosition(relire as Node) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      phrase.compareDocumentPosition(vue.getByText(/Maëlle reçoit-elle/)) &
        Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
  });
}

test("un homonyme affiché avec « (catalogue) » : la mention garde le nom exact", async () => {
  servi = { type: VTT_MIME };
  const vue = ouvrir(
    [demande(`@Assistant général ${MINUTES_REQUEST_FR}`), reponse()],
    { speaker: { ...ASSISTANT, name: "Assistant général (catalogue)" } },
  );
  expect(await vue.findByText(PHRASE)).toBeTruthy();
});

test("en anglais, la phrase suit la langue de l'interface", async () => {
  servi = { type: VTT_MIME };
  setLocale("en");
  try {
    const vue = ouvrir([demande(MINUTES_REQUEST_EN), reponse()]);
    expect(
      await vue.findByText(/^Before sending, check who may receive/),
    ).toBeTruthy();
  } finally {
    setLocale("fr");
  }
});

test("rien pendant que la réponse arrive ; la phrase vient avec la fin, puis reste sous elle seule", async () => {
  servi = { type: VTT_MIME };
  const debut = [demande(), reponse("brouillon", "**Diffusion** : Idriss")];
  const vue = ouvrir(debut, { busy: true });
  await vue.findByRole("button", { name: /^Relire la transcription/ });
  await laisserRepondre();
  expect(vue.queryByText(PHRASE)).toBeNull();
  const fini = [demande(), reponse()];
  vue.redessiner(fini);
  expect(await vue.findByText(PHRASE)).toBeTruthy();

  // Le message suivant, puis le même bouton sur une autre pièce : une seule phrase, sous la première.
  const suite = [
    ...fini,
    { id: "q2", role: "user", content: "Rédigez le courriel." } as Message,
    reponse("r2", "À : Idriss, Paul"),
    demande(MINUTES_REQUEST_FR, [piece("autre.vtt", 2)], "demande-2"),
    reponse("r3", "Autre brouillon [00:10]."),
  ];
  vue.redessiner(suite, true);
  expect(vue.getAllByText(PHRASE)).toHaveLength(1);
  vue.redessiner(suite);
  await waitFor(() =>
    expect(vue.getAllByText("Relire dans la transcription")).toHaveLength(2),
  );
  const [phrase, ...autres] = vue.getAllByText(PHRASE);
  expect(autres).toEqual([]);
  expect(
    phrase?.closest("[data-message-id]")?.getAttribute("data-message-id"),
  ).toBe("brouillon");
});

test("un sujet rouvert : la phrase est là dès que la pièce est reconnue", async () => {
  servi = { type: VTT_MIME };
  const vue = ouvrir([
    demande(),
    reponse(),
    { id: "q2", role: "user", content: "Merci." } as Message,
    reponse("r2", "Avec plaisir."),
  ]);
  expect(await vue.findByText(PHRASE)).toBeTruthy();
});

test("un message système en tête ne cache pas la demande du bouton", async () => {
  servi = { type: VTT_MIME };
  const vue = ouvrir([
    { id: "systeme", role: "system", content: "Consigne" } as Message,
    demande(),
    reponse(),
  ]);
  expect(await vue.findByText(PHRASE)).toBeTruthy();
});

test("une autre transcription envoyée sans un mot clôt le premier compte rendu", async () => {
  servi = { type: VTT_MIME };
  const vue = ouvrir([
    demande(),
    reponse(),
    {
      id: "q2",
      role: "user",
      content: [piece("autre.vtt", 2)],
    } as Message,
    reponse("r2", "Autre réunion [00:10]."),
  ]);
  await waitFor(() =>
    expect(vue.getAllByText("Relire dans la transcription")).toHaveLength(2),
  );
  expect(vue.getAllByText(PHRASE)).toHaveLength(1);
});

test("nulle part ailleurs", async () => {
  servi = { type: VTT_MIME };
  const bonjour = { id: "q0", role: "user", content: "Bonjour" } as Message;
  for (const messages of [
    // Une demande modifiée, une autre demande, la mention d'un autre collègue IA.
    [demande(`${MINUTES_REQUEST_FR} En dix lignes.`), reponse()],
    [demande("Relevez les échéances."), reponse()],
    [demande(`@Veille ${MINUTES_REQUEST_FR}`), reponse()],
    // La demande du bouton, plus loin dans le sujet.
    [bonjour, reponse("r0", "Bonjour."), demande(), reponse()],
  ]) {
    const vue = ouvrir(messages);
    await attendreRelire(vue);
    expect(vue.queryByText(PHRASE)).toBeNull();
    vue.unmount();
  }
  // Deux pièces, ou un texte qui n'est pas une transcription : rien à relire, donc pas de phrase.
  for (const [type, pieces] of [
    [VTT_MIME, [piece("a.vtt"), piece("b.vtt", 2)]],
    ["text/markdown", [piece("notes.md")]],
  ] as const) {
    servi = { type };
    const vue = ouvrir([demande(MINUTES_REQUEST_FR, [...pieces]), reponse()]);
    await laisserRepondre();
    expect(vue.queryByText(PHRASE)).toBeNull();
    vue.unmount();
  }
});

test("Copier ne prend que la réponse, et la phrase se lit sans rôle ni annonce en plus", async () => {
  servi = { type: VTT_MIME };
  const vue = ouvrir([demande(), reponse()]);
  const phrase = await vue.findByText(PHRASE);
  const ligne = phrase.closest<HTMLElement>("[data-message-id]");
  if (!ligne) throw new Error("ligne absente");
  fireEvent.click(within(ligne).getByRole("button", { name: "Copier" }));
  await waitFor(() => expect(copies).toEqual([BROUILLON]));
  // Un simple paragraphe du journal (`role="log"`), jamais caché, sans seconde région vivante. Le
  // journal se lit au curseur (#2127) : la phrase y est, à sa place, après la réponse.
  expect(phrase.tagName).toBe("P");
  expect(phrase.closest("[aria-hidden]")).toBeNull();
  expect(phrase.closest("[role='log']")).not.toBeNull();
  expect(phrase.closest("[role='status'], [role='alert']")).toBeNull();
});
