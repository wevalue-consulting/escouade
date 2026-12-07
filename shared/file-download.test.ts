import { describe, expect, test } from "bun:test";
import {
  contentDisposition,
  downloadHeaders,
  readBytesAtMost,
} from "./file-download";

describe("workspace download headers", () => {
  test("declares an opaque attachment and its exact byte length", () => {
    const headers = downloadHeaders("report.pdf", 42);

    expect(headers).toMatchObject({
      "Content-Type": "application/octet-stream",
      "Content-Length": "42",
      "Content-Disposition":
        "attachment; filename=\"report.pdf\"; filename*=UTF-8''report.pdf",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    });
  });

  test("keeps a unicode name in filename* and a safe ASCII fallback", () => {
    expect(contentDisposition("报告.pdf")).toBe(
      "attachment; filename=\"__.pdf\"; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf",
    );
  });

  test("neutralises CRLF so a filename cannot add response headers", () => {
    const headers = new Headers(
      downloadHeaders("evil\r\nX-Injected: yes.txt", 4),
    );

    expect(headers.get("content-disposition")).not.toMatch(/[\r\n]/);
    expect(headers.get("x-injected")).toBeNull();
  });
});

describe("lire les octets dans la limite du transfert", () => {
  test("accepte un corps vide et plusieurs blocs jusqu'à la limite exacte", async () => {
    expect(await readBytesAtMost(new Response(null), 0)).toEqual(
      new Uint8Array(),
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(0, 0xff));
        controller.enqueue(Uint8Array.of(0x80));
        controller.close();
      },
    });
    expect(await readBytesAtMost({ body }, 3)).toEqual(
      Uint8Array.of(0, 0xff, 0x80),
    );
  });

  test("arrête la source au bloc qui dépasse la limite des octets reçus", async () => {
    let blocs = 0;
    let arrete = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          blocs++;
          controller.enqueue(Uint8Array.of(1, 2));
          if (blocs === 4) controller.close();
        },
        cancel() {
          arrete = true;
        },
      },
      { highWaterMark: 0 },
    );
    expect(await readBytesAtMost({ body }, 3)).toBeNull();
    expect(blocs).toBe(2);
    expect(arrete).toBe(true);
  });
});
