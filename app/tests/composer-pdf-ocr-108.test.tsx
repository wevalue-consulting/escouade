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
import { QueryClient } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  AttachmentStrip,
  type StagedFile,
} from "@/components/channels/composer/attachment-strip";
import { Composer } from "@/components/channels/composer/composer";
import { readsScannedPdf } from "@/components/channels/composer/pdf-ocr-hint";
import {
  deploymentCapabilitiesQueryOptions,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#108) : sur une instance qui lit les PDF scannés par OCR, la tuile d'un PDF en cours
 * d'envoi dit « Envoi et lecture… » : l'envoi peut durer jusqu'à une minute. Ailleurs, rien ne
 * change. Le harnais est celui de `composer-attachment-strip.test.tsx`.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type Staged = Parameters<typeof readsScannedPdf>[0];

const pdf = (overrides: Partial<Staged> = {}): Staged => ({
  status: "uploading",
  filename: "contrat.pdf",
  source: { type: "data", value: "", mimeType: "application/pdf" },
  ...overrides,
});

describe("quand la tuile prévient", () => {
  test("un PDF en cours d'envoi, l'OCR posé : oui", () => {
    expect(readsScannedPdf(pdf(), true)).toBe(true);
  });

  test("reconnu à son nom quand le navigateur ne donne pas de type", () => {
    expect(
      readsScannedPdf(
        pdf({ source: { type: "data", value: "", mimeType: "" } }),
        true,
      ),
    ).toBe(true);
    expect(
      readsScannedPdf(
        pdf({
          filename: "SCAN.PDF",
          source: {
            type: "data",
            value: "",
            mimeType: "application/octet-stream",
          },
        }),
        true,
      ),
    ).toBe(true);
  });

  test("l'OCR coupé : jamais", () => {
    expect(readsScannedPdf(pdf(), false)).toBe(false);
  });

  test("une fois envoyé : plus", () => {
    expect(readsScannedPdf(pdf({ status: "ready" }), true)).toBe(false);
  });

  test("un fichier qui n'est pas un PDF : jamais", () => {
    expect(
      readsScannedPdf(
        pdf({
          filename: "notes.txt",
          source: { type: "data", value: "", mimeType: "text/plain" },
        }),
        true,
      ),
    ).toBe(false);
  });
});

describe("ce que dit la tuile", () => {
  const uploading: StagedFile = {
    id: "1",
    name: "contrat.pdf",
    size: 4096,
    loading: true,
  };

  test("un PDF que l'OCR peut lire : « Uploading and reading… », et pourquoi dans la bulle", () => {
    const { getByText, queryByText } = render(
      <AttachmentStrip
        files={[{ ...uploading, readsScanned: true }]}
        images={[]}
        onRemove={() => {}}
      />,
    );

    const line = getByText("Uploading and reading…");
    expect(line.getAttribute("title")).toBe(
      "If this PDF is scanned, its text is read by OCR. Uploading can take up to a minute.",
    );
    expect(queryByText("Uploading…")).toBeNull();
  });

  test("sans OCR, la tuile dit ce qu'elle a toujours dit", () => {
    const { getByText, queryByText } = render(
      <AttachmentStrip files={[uploading]} images={[]} onRemove={() => {}} />,
    );

    expect(getByText("Uploading…")).toBeTruthy();
    expect(queryByText("Uploading and reading…")).toBeNull();
  });
});

describe("ce que l'app lit du serveur", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function capabilitiesFrom(body: Record<string, unknown>) {
    globalThis.fetch = (async () =>
      Response.json(body)) as unknown as typeof fetch;
    return await new QueryClient().fetchQuery(
      deploymentCapabilitiesQueryOptions(),
    );
  }

  test("pdfOcr: true seulement si le serveur le dit", async () => {
    expect((await capabilitiesFrom({ pdfOcr: true })).pdfOcr).toBe(true);
    expect((await capabilitiesFrom({ pdfOcr: "true" })).pdfOcr).toBe(false);
    expect((await capabilitiesFrom({})).pdfOcr).toBe(false);
  });
});

describe("le composeur lit pdfOcr et le donne à la tuile", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    queryClient.removeQueries({ queryKey: deploymentKeys.capabilities() });
  });

  /** Un envoi qui reste en cours jusqu'à `release()`, pour regarder la tuile pendant ce temps. */
  function holdUploads() {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    globalThis.fetch = (async (_path: string, init: RequestInit) => {
      const file = (init.body as FormData).get("file") as File;
      await held;
      return Response.json(
        { id: "attachment-id", name: file.name, mimeType: "application/pdf" },
        { status: 201 },
      );
    }) as unknown as typeof fetch;
    return () => release();
  }

  async function dropPdfWith(pdfOcr: boolean) {
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: false,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      pdfOcr,
    });
    const release = holdUploads();
    const view = render(
      <Composer channelId="channel-1" compact onSubmit={() => {}} />,
    );
    const form = view.container.querySelector("form") as Element;
    fireEvent.drop(form, {
      dataTransfer: {
        files: [
          new File(["%PDF-1.7"], "scan.pdf", { type: "application/pdf" }),
        ],
        items: [],
        types: ["Files"],
      },
    });
    await waitFor(() =>
      expect(view.queryByLabelText("Remove scan.pdf")).not.toBeNull(),
    );
    return { view, release };
  }

  /** L'envoi répondu, et le composeur redessiné sur la réponse (voir `uploaded` ailleurs). */
  async function finish(view: ReturnType<typeof render>, release: () => void) {
    release();
    await waitFor(() =>
      expect(
        (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
  }

  test("l'OCR posé : « Uploading and reading… » pendant l'envoi du PDF", async () => {
    const { view, release } = await dropPdfWith(true);
    expect(view.getByText("Uploading and reading…")).toBeTruthy();
    expect(view.queryByText("Uploading…")).toBeNull();
    await finish(view, release);
    expect(view.queryByText("Uploading and reading…")).toBeNull();
  });

  test("l'OCR coupé : « Uploading… », comme avant", async () => {
    const { view, release } = await dropPdfWith(false);
    expect(view.getByText("Uploading…")).toBeTruthy();
    expect(view.queryByText("Uploading and reading…")).toBeNull();
    await finish(view, release);
  });
});
