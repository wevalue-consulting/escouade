import { readdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  CSP_RAPPORT_SEUL,
  CSP_RAPPORT_SEUL_EN_TETE,
} from "@openbot/shared/csp";
import { listenPort } from "@openbot/shared/listen-port";
import { appListenHosts, isLoopbackHost } from "@openbot/shared/this-machine";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { fichiersCompresses } from "./fichiers-compresses";

/*
 * Announce the server's port to the two runtimes that serve the app through Vite, and to no other.
 *
 * The dev server and the desktop's `vite preview` serve the app on APP_PORT and proxy `/api` to the
 * server, but under bun that proxy cannot carry a WebSocket (oven-sh/bun#24127), so the app's
 * sockets address the server directly on this port. `socketUrl` reads it off `window`.
 *
 * It is deliberately kept OUT of the built HTML. In production the server serves that same HTML on
 * its own origin and answers the upgrade there, so the socket is same-origin; a baked port would
 * point it at a container port an ingress terminating TLS on 443 does not expose, which is how a
 * build-time constant broke the fleet. The dev injection is gated on `ctx.server` so it never runs
 * during `vite build`; `vite preview` serves the static build unchanged and so is handled by its
 * own middleware below.
 */
function announceServerPort(port: number): Plugin {
  const tag = `<script>window.__OPENBOT_WS_PORT__=${JSON.stringify(String(port))};</script>`;
  const inject = (html: string) =>
    html.includes("__OPENBOT_WS_PORT__")
      ? html
      : html.replace("</head>", `    ${tag}\n  </head>`);
  return {
    name: "openbot-announce-server-port",
    transformIndexHtml(html, ctx) {
      return ctx.server ? inject(html) : html;
    },
    configurePreviewServer(server) {
      const indexPath = path.resolve(__dirname, "dist", "index.html");
      server.middlewares.use((request, response, next) => {
        const requestPath = (request.url ?? "/").split("?")[0];
        // Only the SPA entry, and this middleware runs before Vite's own — so everything Vite must
        // still handle has to fall through: a non-GET, an `/api` call the proxy carries to the
        // server (extension-less GETs like `/api/bots` included), and an asset with a file
        // extension. What is left is a navigation, which gets the app shell with the port announced.
        if (
          request.method !== "GET" ||
          requestPath.startsWith("/api") ||
          /\.[^/]+$/.test(requestPath)
        ) {
          return next();
        }
        let html: string;
        try {
          html = readFileSync(indexPath, "utf8");
        } catch {
          return next();
        }
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(inject(html));
      });
    },
  };
}

/*
 * The same address and the same proxy whether this is the dev server or the preview of a build.
 *
 * `preview` is a separate config key with its own defaults, so a deployment that serves the built
 * app rather than the dev server gets no `/api` proxy unless it is repeated here. A desktop install
 * serves the build, and without this every call it makes returns the app's own HTML.
 */
const appPort = listenPort(process.env.APP_PORT, 3010);
if (!appPort.ok) {
  throw new Error(appPort.reason.replace(/^PORT /, "APP_PORT "));
}
const apiPort = listenPort(process.env.SERVER_PORT, 3001);
if (!apiPort.ok) {
  throw new Error(apiPort.reason.replace(/^PORT /, "SERVER_PORT "));
}

/**
 * Only this machine, unless the deployment names an address beyond it (`appListenHosts`).
 *
 * The dev server passes `/api` to the server from this machine, and a single-user server admits a
 * caller from this machine as its administrator, so a dev server anybody on the network could open
 * handed them that. Refused here rather than by listening on one loopback, because Vite takes one
 * address and both loopbacks have to answer (see `serving`). Read from the root `.env` as well as the
 * environment, as the server reads it.
 */
export function thisMachineOnly(
  environment: Record<string, string | undefined>,
): Plugin {
  const beyond = appListenHosts(environment)[0] === "::";
  const refuseOthers = (
    request: IncomingMessage,
    response: ServerResponse,
    next: () => void,
  ) => {
    if (beyond || isLoopbackHost(request.socket.remoteAddress ?? "")) {
      next();
      return;
    }
    response.statusCode = 403;
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.end(
      "This deployment only answers on the computer it runs on. Open it there.",
    );
  };
  return {
    name: "openbot-this-machine-only",
    configureServer(server) {
      server.middlewares.use(refuseOthers);
    },
    configurePreviewServer(server) {
      server.middlewares.use(refuseOthers);
    },
  };
}

/*
 * Escouade (#433) : la politique de sécurité du contenu en rapport seul (`shared/csp.ts`), sur chaque
 * réponse du serveur de développement et de la prévisualisation, comme le serveur la pose sur la page
 * en production. Rien n'est bloqué : le navigateur note dans sa console ce que la règle aurait refusé.
 * Posée sur toute réponse, page comprise, parce qu'un middleware ne sait pas encore ce qu'il sert : le
 * navigateur ne la lit que sur un document. `enforce: "pre"` : elle passe avant le middleware qui sert
 * la page de la prévisualisation (`announceServerPort`), qui répond sans passer la main.
 */
export function cspRapportSeul(): Plugin {
  const pose = (
    _request: IncomingMessage,
    response: ServerResponse,
    next: () => void,
  ) => {
    response.setHeader(CSP_RAPPORT_SEUL_EN_TETE, CSP_RAPPORT_SEUL);
    next();
  };
  return {
    name: "escouade-csp-rapport-seul",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use(pose);
    },
    configurePreviewServer(server) {
      server.middlewares.use(pose);
    },
  };
}

const serving = {
  // Both loopbacks, which is what `::` gets you: Node opens a dual-stack socket, so 127.0.0.1 and
  // ::1 both answer. Left to itself Vite binds whichever one this runtime resolves `localhost`
  // to, which is ::1 under Node and 127.0.0.1 under bun, and the other address is then refused.
  // Whoever is told the URL has no way to know which they were given.
  // Empty APP_PORT=/SERVER_PORT= is unset (compose / leftover .env), not NaN — same trap as Bot PORT.
  host: "::",
  port: appPort.port,
  strictPort: true,
  proxy: {
    "/api": {
      target: `http://localhost:${apiPort.port}`,
    },
  },
};

type RouteSplitGroupings = Array<
  Array<
    "component" | "pendingComponent" | "errorComponent" | "notFoundComponent"
  >
>;

const componentRouteSplit: RouteSplitGroupings = [["component"]];

export function selectedRouteSplitBehavior({
  routeId,
}: {
  routeId: string;
}): RouteSplitGroupings | undefined {
  if (routeId === "/" || routeId.startsWith("/__root")) {
    return undefined;
  }
  return componentRouteSplit;
}

export const routeCodeSplittingOptions = {
  defaultBehavior: [],
  splitBehavior: selectedRouteSplitBehavior,
};

function normalizedModuleId(id: string): string {
  return id.replaceAll("\\", "/");
}

function routeComponentSplitPath(id: string): string | undefined {
  const normalized = normalizedModuleId(id);
  const [filePath, query = ""] = normalized.split("?");
  if (new URLSearchParams(query).get("tsr-split") !== "component") {
    return undefined;
  }
  const routesMarker = "/src/routes/";
  const routesIndex = filePath.lastIndexOf(routesMarker);
  if (routesIndex === -1) {
    return undefined;
  }
  return filePath.slice(routesIndex + routesMarker.length);
}

export function selectOpenBotManualChunk(id: string): string | undefined {
  const routePath = routeComponentSplitPath(id);
  if (!routePath) {
    return undefined;
  }
  if (routePath === "sign.tsx") {
    return "route-sign";
  }
  if (
    routePath === "_authed.tsx" ||
    routePath === "_authed/_app.tsx" ||
    routePath.startsWith("_authed/_app/channel/")
  ) {
    return "route-chat-core";
  }
  if (routePath.startsWith("_authed/admin/")) {
    return "route-admin";
  }
  if (routePath.startsWith("_authed/settings/")) {
    return "route-settings";
  }
  if (
    routePath.startsWith("_authed/_app/") ||
    routePath === "_authed/onboarding.tsx"
  ) {
    return "route-app-secondary";
  }
  return undefined;
}

export const routeBuildRollupOutputOptions = {
  onlyExplicitManualChunks: true,
  manualChunks: selectOpenBotManualChunk,
};

/*
 * Escouade (#67) : l'inspecteur de CopilotKit n'est pas livré. `@copilotkit/react-core` le charge
 * par un `import()` dynamique, et il importe ses polices depuis Google Fonts. L'alias le remplace
 * par un module qui refuse de se charger (voir ce module).
 */
export const webInspectorAlias = {
  "@copilotkit/web-inspector": path.resolve(
    __dirname,
    "./src/lib/copilot/web-inspector-absent.ts",
  ),
};

/*
 * Escouade (#67) : les polices sont servies par le déploiement, jamais par Google Fonts. Ce garde
 * fait échouer le build si l'adresse d'un de ces services se retrouve dans un fichier livré, par
 * exemple parce qu'une dépendance en ajoute une ou que l'alias ci-dessus a disparu. Il lit deux
 * fois :
 *  - le bundle, avant son écriture (`generateBundle`) : le code des morceaux et le texte des
 *    fichiers annexes ;
 *  - tout le dossier de sortie, une fois écrit (`writeBundle`) : Vite y copie `app/public/` tel
 *    quel, sans le faire passer par le bundle, et ce dossier livre déjà des fichiers texte
 *    (manifeste, icône SVG, licence de la police).
 * Il lit le texte (CSS, HTML, SVG, JavaScript, JSON, manifeste) ; les polices et images binaires ne
 * portent pas d'adresse.
 */
export const FONT_CDN_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

/** Les fichiers livrés que le garde lit comme du texte. */
const TEXT_FILE = /\.(css|html|svg|js|mjs|json|txt|webmanifest)$/i;

export function fontCdnHits(
  bundle: Record<
    string,
    | { type: "chunk"; code: string }
    | { type: "asset"; source: string | Uint8Array }
  >,
): string[] {
  const hits: string[] = [];
  for (const [fileName, output] of Object.entries(bundle)) {
    let text: string;
    if (output.type === "chunk") {
      text = output.code;
    } else if (typeof output.source === "string") {
      text = output.source;
    } else if (TEXT_FILE.test(fileName)) {
      text = new TextDecoder().decode(output.source);
    } else {
      continue;
    }
    for (const host of FONT_CDN_HOSTS) {
      if (text.includes(host)) {
        hits.push(`${fileName} (${host})`);
      }
    }
  }
  return hits;
}

/** Les mêmes adresses, dans tout un dossier de sortie déjà écrit, `public/` compris. */
export function fontCdnHitsInDirectory(directory: string): string[] {
  const hits: string[] = [];
  const entries = readdirSync(directory, {
    recursive: true,
    withFileTypes: true,
  });
  for (const entry of entries) {
    if (!entry.isFile() || !TEXT_FILE.test(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name);
    const text = readFileSync(file, "utf8");
    for (const host of FONT_CDN_HOSTS) {
      if (text.includes(host)) {
        hits.push(
          `${path.relative(directory, file).split(path.sep).join("/")} (${host})`,
        );
      }
    }
  }
  return hits.sort();
}

export function refuseFontCdn(): Plugin {
  const refuse = (hits: string[]) =>
    `Un fichier livré charge des polices depuis un service extérieur : ${hits.join(", ")}. ` +
    "Escouade sert ses polices elle-même (#67).";
  return {
    name: "escouade-refuse-font-cdn",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const hits = fontCdnHits(bundle);
      if (hits.length > 0) this.error(refuse(hits));
    },
    // Ce que Vite a copié de `public/` sans le faire passer par le bundle.
    writeBundle(options) {
      if (!options.dir) return;
      const hits = fontCdnHitsInDirectory(options.dir);
      if (hits.length > 0) this.error(refuse(hits));
    },
  };
}

export default defineConfig({
  plugins: [
    thisMachineOnly(loadEnv("", path.resolve(__dirname, ".."), "")),
    cspRapportSeul(),
    announceServerPort(apiPort.port),
    tanstackRouter({
      autoCodeSplitting: true,
      codeSplittingOptions: routeCodeSplittingOptions,
    }),
    react(),
    tailwindcss(),
    refuseFontCdn(),
    fichiersCompresses(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      ...webInspectorAlias,
    },
  },
  server: serving,
  preview: serving,
  build: {
    rollupOptions: {
      output: routeBuildRollupOutputOptions,
    },
  },
});
