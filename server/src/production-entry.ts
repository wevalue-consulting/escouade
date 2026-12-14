/*
 * Escouade (#994) : les réglages du fork d'abord, comme dans index.ts, avant tout autre module. Rien
 * ne s'y oppose. `eventsource` (3.0.7) et `eventsource-parser` ne lisent rien de l'environnement à
 * leur chargement : ni `process.env` ni `Bun.env`, et `globalThis` (`fetch`, `DOMException`,
 * `document`) seulement dans leurs fonctions, à l'usage. `sovereign-defaults` n'importe que
 * `fonctions-non-retenues`, qui n'importe rien : il n'atteint pas le transport SSE du SDK MCP avant
 * `eventsource`, qui reste chargé avant `index`. `server/tests/sovereign-defaults.test.ts` garde cet
 * ordre.
 *
 * Bun resolves eventsource@3 through its `bun` export before its `require` export. The MCP SDK's
 * CommonJS SSE transport still requires eventsource, so the production process evaluates the ESM
 * module once before the runtime can reach that CJS require.
 */
import "./sovereign-defaults";
import "eventsource";

await import("./index");
