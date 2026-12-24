/// <reference types="vite/client" />

// Vite's own ambient types, which is where `import.meta.glob` is declared. Needed because the
// component gallery discovers its files rather than listing them (see lib/copilot/gallery-registry).

/** Escouade (#2128) : les attributs de toute icône de Tabler, sans type dans le paquet. */
declare module "@tabler/icons-react/dist/esm/defaultAttributes.mjs" {
  const attributs: Record<"outline" | "filled", Record<string, unknown>>;
  export default attributs;
}

/** Une icône prise dans la variante que Vite embarque (`tests/icones-decoratives.test.tsx`). */
declare module "@tabler/icons-react/dist/esm/icons/*" {
  const Icone: import("@tabler/icons-react").TablerIcon;
  export default Icone;
}
