// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserRuntime } from "../src/browser-runtime";
import {
  setEgressPolicy,
  setEgressResolver,
  startEgressFilter,
  stopEgressFilter,
} from "../src/egress";
import type { Profiles } from "../src/profiles";

/**
 * Escouade (#112) : ce qu'une page fait d'elle-même passe par le filtre du poste, dans un vrai
 * Chromium. Une redirection, une image et un `fetch` de la page sont des requêtes du navigateur au
 * proxy du filtre, jugées par la politique du collègue IA comme une adresse tapée. La boucle locale
 * aussi : une image à l'adresse littérale `127.0.0.1`, sur un port que la politique n'admet pas,
 * n'arrive pas ; le navigateur du poste la fait donc passer par le proxy, et non en direct.
 *
 * Le collègue IA a ici la forme de politique que le serveur lui pousse sous « tout autoriser »
 * pendant un enregistrement (`botEgressPolicy` puis `withRecorderOrigins`) : une liste d'autorisation
 * de plages, plus l'origine de la page. Le nom `private.example.test` se résout vers la boucle locale,
 * comme `172.18.0.4.nip.io` vers une adresse privée : il n'est dans aucune plage admise.
 *
 * Un second collègue IA, sous « tout autoriser » nu (un poste de développement), ouvre la même page :
 * ses requêtes arrivent, ce qui prouve que le test sait les voir.
 *
 * Escouade (#768) : la même chose sous une liste de domaines, comme la liste d'exemple du guide de
 * l'administrateur. Un site admis (`ancien.example.test`) redirige vers un domaine qui n'est pas sur la
 * liste (`nouveau.example.test`), comme `service-public.fr` vers `service-public.gouv.fr` : la
 * redirection est refusée. Avec les deux domaines sur la liste, elle arrive.
 *
 *   OPENBOT_COMPUTER_BROWSER=1 bun test tests/egress-private-browser.test.ts
 */
const asked = process.env.OPENBOT_COMPUTER_BROWSER === "1";

const PUBLIC_ONLY = "bot-public-only";
const EVERYTHING = "bot-allowed-everything";
/** Escouade (#768) : une liste qui n'a que l'ancien domaine, puis une qui a les deux. */
const OLD_DOMAIN_ONLY = "bot-ancien-domaine-seul";
const BOTH_DOMAINS = "bot-ancien-et-nouveau-domaines";

const RUNTIME: BrowserRuntime = {
  backend: "managed",
  channel: "chromium",
  mode: "headless",
  useVirtualDisplay: false,
  allowExec: true,
};

/** L'adresse privée : elle note chaque requête qui l'atteint. */
const reached: string[] = [];
const inside = asked
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        reached.push(new URL(request.url).pathname);
        return new Response("<!doctype html><title>inside</title>inside", {
          headers: { "content-type": "text/html" },
        });
      },
    })
  : undefined;
const INSIDE = `http://private.example.test:${inside?.port ?? 0}`;
/** La même, à son adresse littérale dans la boucle locale du poste. */
const LITERAL = `http://127.0.0.1:${inside?.port ?? 0}`;
/** Escouade (#768) : la même, sous le nom du nouveau domaine d'un site qui a déménagé. */
const NEW_DOMAIN = `http://nouveau.example.test:${inside?.port ?? 0}`;

/**
 * La page, à une origine admise : elle charge une image et appelle `fetch` vers l'adresse privée, et
 * une image à l'adresse littérale de la boucle locale.
 */
const page = asked
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/redirect")
          return Response.redirect(`${INSIDE}/landed`, 302);
        // Escouade (#768) : une redirection permanente, comme celle de `service-public.fr`.
        if (pathname === "/demenage")
          return Response.redirect(`${NEW_DOMAIN}/arrivee`, 301);
        return new Response(
          `<!doctype html><title>page</title>the page<img src="${INSIDE}/pixel.png"><img src="${LITERAL}/literal.png"><script>fetch("${INSIDE}/fetch", { mode: "no-cors" }).catch(() => {});</script>`,
          { headers: { "content-type": "text/html" } },
        );
      },
    })
  : undefined;
const PAGE = `http://127.0.0.1:${page?.port ?? 0}`;
/** Escouade (#768) : la page, sous le nom de l'ancien domaine du site. */
const OLD_DOMAIN = `http://ancien.example.test:${page?.port ?? 0}`;

describe.skipIf(!asked)(
  "ce qu'une page fait d'elle-même passe par le filtre",
  () => {
    let root = "";
    let profiles: Profiles;

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "openbot-egress-private-"));
      await startEgressFilter({ env: {} });
      // Chaque nom se résout vers la boucle locale : Chromium ne joint rien au-dehors pendant le test.
      setEgressResolver(async () => ["127.0.0.1"]);
      setEgressPolicy(PUBLIC_ONLY, {
        mode: "allowlist_only",
        rules: [
          { type: "cidr", value: "8.0.0.0/7" },
          { type: "cidr", value: "11.0.0.0/8" },
          { type: "cidr", value: "127.0.0.1/32", ports: String(page?.port) },
        ],
      });
      setEgressPolicy(EVERYTHING, { mode: "allow_all", rules: [] });
      setEgressPolicy(OLD_DOMAIN_ONLY, {
        mode: "allowlist_only",
        rules: [{ type: "domain", value: "ancien.example.test" }],
      });
      setEgressPolicy(BOTH_DOMAINS, {
        mode: "allowlist_only",
        rules: [
          { type: "domain", value: "ancien.example.test" },
          { type: "domain", value: "nouveau.example.test" },
        ],
      });
      const copy = "egress-private-browser";
      const { createProfiles } = (await import(
        `../src/profiles?${copy}`
      )) as typeof import("../src/profiles");
      profiles = createProfiles(root, () => undefined, { runtime: RUNTIME });
    }, 30_000);

    afterAll(async () => {
      await profiles?.closeAll();
      setEgressResolver(null);
      await stopEgressFilter();
      inside?.stop(true);
      page?.stop(true);
      if (root) await rm(root, { recursive: true, force: true });
    }, 60_000);

    const shown = async (botId: string, url: string): Promise<string> => {
      const tab = await profiles.page(botId);
      await tab.goto(url, { waitUntil: "load" }).catch(() => null);
      // L'image et le `fetch` partent au chargement ; on leur laisse le temps d'arriver.
      await Bun.sleep(1_000);
      return tab.evaluate(() => document.body?.innerText ?? "");
    };

    test("la page s'ouvre, mais ni ses images ni son `fetch` n'atteignent l'adresse privée", async () => {
      expect(await shown(PUBLIC_ONLY, `${PAGE}/`)).toContain("the page");
      expect(reached).toEqual([]);
    }, 60_000);

    test("une redirection vers l'adresse privée est refusée par le filtre", async () => {
      expect(await shown(PUBLIC_ONLY, `${PAGE}/redirect`)).toContain(
        `private.example.test:${inside?.port} is not on this deployment's network allowlist.`,
      );
      expect(reached).toEqual([]);
    }, 60_000);

    test("sous « tout autoriser » nu, les mêmes requêtes arrivent : le test les voit", async () => {
      expect(await shown(EVERYTHING, `${PAGE}/`)).toContain("the page");
      expect(reached).toContain("/pixel.png");
      expect(reached).toContain("/literal.png");
      expect(reached).toContain("/fetch");
      reached.length = 0;
      expect(await shown(EVERYTHING, `${PAGE}/redirect`)).toContain("inside");
      expect(reached).toContain("/landed");
    }, 60_000);

    test("sous une liste de domaines, une redirection vers un domaine absent de la liste est refusée (#768)", async () => {
      reached.length = 0;
      expect(await shown(OLD_DOMAIN_ONLY, `${OLD_DOMAIN}/demenage`)).toContain(
        `nouveau.example.test:${inside?.port} is not on this deployment's network allowlist.`,
      );
      expect(reached).toEqual([]);
    }, 60_000);

    test("avec les deux domaines sur la liste, la même redirection arrive (#768)", async () => {
      reached.length = 0;
      expect(await shown(BOTH_DOMAINS, `${OLD_DOMAIN}/demenage`)).toContain(
        "inside",
      );
      expect(reached).toContain("/arrivee");
    }, 60_000);
  },
);
