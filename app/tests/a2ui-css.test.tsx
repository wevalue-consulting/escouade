// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  GenerativeUISurface,
  useGenerativeUIRuntime,
} from "@copilotkit/react-core/v2/generative-ui";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { generativeUiProviderOptions, OPENBOT_UI } from "@/lib/copilot/a2ui";
import {
  chargeUneAdresse,
  composantEnveloppe,
  proprietesSansAdresseCss,
  TEXTES,
} from "@/lib/copilot/a2ui-css";
import { setLocale } from "@/lib/i18n";
import { settleReactWork } from "./settle-react-work";

/**
 * #463 : une valeur écrite par le modèle dans une interface générée (A2UI) ne fait charger aucune
 * adresse par le CSS. Le vrai catalogue (`OPENBOT_UI`), par la vraie surface du SDK. Le test du
 * navigateur réel (`images-exterieures-navigateur.test.tsx`) montre qu'aucune requête ne part.
 */
beforeAll(() => {
  GlobalRegistrator.register();
  setLocale("fr");
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  // La langue des tests hérités, que `tests/preload.ts` pose : les fichiers suivants l'attendent.
  setLocale("en");
  GlobalRegistrator.unregister();
});

const SONDE = "https://sonde.exterieur.test";

test("ce qui charge une adresse en CSS est reconnu, quelle que soit la casse, échappé ou coupé d'un commentaire", () => {
  for (const valeur of [
    `url(${SONDE}/a.png)`,
    `URL(${SONDE}/a.png)`,
    `Url( "${SONDE}/a.png" )`,
    `red url(${SONDE}/a.png) no-repeat`,
    `u\\72l(${SONDE}/a.png)`,
    `\\75\\72\\6c(${SONDE}/a.png)`,
    `\\000075 rl(${SONDE}/a.png)`,
    `u\\rl(${SONDE}/a.png)`,
    `u/**/rl(${SONDE}/a.png)`,
    `url/* un commentaire */(${SONDE}/a.png)`,
    `image-set("${SONDE}/a.png" 1x)`,
    `-webkit-image-set(url(${SONDE}/a.png) 1x)`,
    `IMAGE-SET("${SONDE}/a.png" 2x)`,
    `image("${SONDE}/a.png")`,
    `cross-fade(url(${SONDE}/a.png), red)`,
    `src("${SONDE}/a.png")`,
    `-moz-element(#a)`,
    `@import "${SONDE}/a.css"`,
    `@\\69mport url(${SONDE}/a.css)`,
    `@IMPORT '${SONDE}/a.css'`,
    // Revue de la PR 475 : un `/*` entre guillemets n'ouvre pas de commentaire, et ne cache rien.
    `env(safe-area-inset-top, "/*") u\\72l(${SONDE}/a.png?d=secret)`,
    `var(--a2ui-color-surface, "/*") u\\72l(${SONDE}/a.png)`,
    `'/*' url(${SONDE}/a.png)`,
    // Un guillemet ou une fin de ligne échappés ne ferment pas la chaîne.
    `"a\\"/*" u\\72l(${SONDE}/a.png)`,
    `"a\\\n/*" u\\72l(${SONDE}/a.png)`,
    // Une chaîne ouverte et jamais fermée, avec ou sans `/*`.
    `"/* u\\72l(${SONDE}/a.png)`,
    `'jamais fermée url(${SONDE}/a.png)`,
    // Un `/*` échappé n'ouvre pas de commentaire.
    `\\/* u\\72l(${SONDE}/a.png)`,
    // La règle des commentaires vaut aussi après une chaîne qui contient `/*`.
    `"/*" u/**/rl(${SONDE}/a.png)`,
    // La lecture qui ne retire rien est toujours faite : elle refuse même un `url(` dans un
    // commentaire, sans dépendre du retrait des commentaires.
    `/* u\\72l(${SONDE}/a.png) */`,
  ])
    expect([valeur, chargeUneAdresse(valeur)]).toEqual([valeur, true]);

  for (const valeur of [
    "#fff",
    "red",
    "surface-secondary",
    "rgb(10, 20, 30)",
    "rgba(0, 0, 0, .5)",
    "hsl(210 50% 40%)",
    "oklch(70% 0.1 200)",
    "color-mix(in srgb, red 40%, blue)",
    "var(--a2ui-color-surface, #fff)",
    'env(safe-area-inset-top, "/*")',
    "linear-gradient(90deg, #f00, #00f)",
    "radial-gradient(circle, white, black)",
    "calc(100% - 12px)",
    "16/9",
    "https://exemple.test/page",
  ])
    expect([valeur, chargeUneAdresse(valeur)]).toEqual([valeur, false]);
});

test("les propriétés perdent ce qui charge, à toute profondeur ; le texte affiché garde sa valeur ; rien ne change sans raison", () => {
  const fond = `url(${SONDE}/fond.png)`;
  expect(
    proprietesSansAdresseCss({
      background: fond,
      hoverBackground: "#eee",
      radius: { topLeft: fond, topRight: "4px" },
      paths: [{ d: "M0 0", fill: fond }],
      text: `Le fond s'écrit ${fond}`,
      items: [{ label: fond, description: fond, icon: fond }],
    }),
  ).toEqual({
    background: "",
    hoverBackground: "#eee",
    radius: { topLeft: "", topRight: "4px" },
    paths: [{ d: "M0 0", fill: "" }],
    text: `Le fond s'écrit ${fond}`,
    items: [{ label: fond, description: fond, icon: "" }],
  });
  const sain = {
    background: "#fff",
    children: [<span key="a" />],
    onPress() {},
  };
  expect(proprietesSansAdresseCss(sain)).toBe(sain);
});

test("chaque composant du catalogue d'Escouade passe par l'enveloppe, ceux du SDK comme les siens", () => {
  const nus = [...OPENBOT_UI.components]
    .filter(([, definition]) => !composantEnveloppe(definition.component))
    .map(([nom]) => nom);
  expect(nus).toEqual([]);
  expect(OPENBOT_UI.components.size).toBeGreaterThan(60);
});

type Schema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  minimum?: number;
  maximum?: number;
};

const types = (schema: Schema) =>
  Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];

/**
 * Des propriétés valides pour le schéma, où chaque chaîne libre, texte compris, est une adresse en
 * `url(…)` qui nomme son chemin.
 */
function sonde(schema: Schema, composant: string, chemin: string): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const options = schema.anyOf ?? schema.oneOf;
  if (options) {
    const choisie =
      options.find((option) => option.properties) ??
      options.find(
        (option) => types(option).includes("string") && !option.enum,
      ) ??
      options[0];
    return choisie ? sonde(choisie, composant, chemin) : undefined;
  }
  const genres = types(schema);
  if (schema.properties || genres.includes("object"))
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([cle, valeur]) => [
        cle,
        sonde(valeur, composant, chemin ? `${chemin}.${cle}` : cle),
      ]),
    );
  if (genres.includes("array"))
    return [sonde(schema.items ?? {}, composant, `${chemin}.[]`)];
  if (genres.includes("string"))
    return `url(${SONDE}/${composant}/${chemin}?d=secret)`;
  if (genres.includes("number") || genres.includes("integer"))
    return Math.min(Math.max(1, schema.minimum ?? 1), schema.maximum ?? 1);
  if (genres.includes("boolean")) return false;
  return undefined;
}

const COMPOSANTS = Object.entries(
  OPENBOT_UI.manifestComponents as Record<string, { props?: Schema }>,
);

function Sondes() {
  const runtime = useGenerativeUIRuntime();
  useEffect(() => {
    if (!runtime) return;
    runtime.manager.setActiveThread("fil-sondes");
    for (const [nom, composant] of COMPOSANTS) {
      const proprietes = sonde(composant.props ?? {}, nom, "") as Record<
        string,
        unknown
      >;
      runtime.manager.ingest("fil-sondes", undefined, {
        surfaceId: nom,
        target: nom,
        catalogId: OPENBOT_UI.id,
        status: "ready",
        rejected: [],
        operations: [
          {
            version: "1.0",
            createSurface: {
              surfaceId: nom,
              catalogId: OPENBOT_UI.id,
              dataModel: { fond: `url(${SONDE}/${nom}/lie?d=secret)` },
            },
          },
          {
            version: "1.0",
            updateComponents: {
              surfaceId: nom,
              components: [{ ...proprietes, id: "root", component: nom }],
            },
          },
        ],
      });
    }
  }, [runtime]);
  return null;
}

/** Là où une adresse ferait charger le CSS : un style, une feuille de style, une peinture SVG. */
function dansLeCss(racine: Element): string[] {
  const trouvees: string[] = [];
  for (const element of racine.querySelectorAll("*")) {
    for (const attribut of [
      "style",
      "fill",
      "stroke",
      "filter",
      "mask",
      "clip-path",
      "marker-start",
      "marker-mid",
      "marker-end",
      "cursor",
      "background",
    ]) {
      const valeur = element.getAttribute(attribut);
      if (valeur?.includes(SONDE)) trouvees.push(`${attribut}: ${valeur}`);
    }
    if (element.tagName === "STYLE" && element.textContent?.includes(SONDE))
      trouvees.push(`<style>: ${element.textContent}`);
  }
  return trouvees;
}

test("chaque composant du catalogue, une adresse dans chacune de ses propriétés, texte compris : aucune n'arrive dans un style", async () => {
  const view = render(
    <CopilotKitProvider {...generativeUiProviderOptions(true)}>
      <Sondes />
      {COMPOSANTS.map(([nom]) => (
        <section key={nom} data-sonde={nom}>
          <GenerativeUISurface id={nom} />
        </section>
      ))}
    </CopilotKitProvider>,
  );
  await waitFor(() =>
    expect(
      view.container.querySelectorAll("[data-generative-ui-root]").length,
    ).toBe(COMPOSANTS.length),
  );
  await settleReactWork();

  const rapport = COMPOSANTS.map(([nom]) => {
    const section = view.container.querySelector(`[data-sonde="${nom}"]`);
    if (!section) return [nom, "absent"];
    const erreur = section.querySelector("[data-generative-ui-error]");
    if (erreur) return [nom, `non dessiné : ${erreur.textContent}`];
    const css = dansLeCss(section);
    return css.length ? [nom, css] : [nom, "ok"];
  }).filter(([, etat]) => etat !== "ok");
  expect(rapport).toEqual([]);

  // Le texte affiché garde sa valeur, adresse comprise : un `Text`, un `Code`.
  const texte = view.container.querySelector('[data-sonde="Text"]');
  expect(texte?.textContent).toContain(`url(${SONDE}/Text/text?d=secret)`);
  const code = view.container.querySelector('[data-sonde="Code"]');
  expect(code?.textContent).toContain(`url(${SONDE}/Code/text?d=secret)`);
});

test("un fond lié au modèle de données passe aussi par l'enveloppe", async () => {
  function Liee() {
    const runtime = useGenerativeUIRuntime();
    useEffect(() => {
      if (!runtime) return;
      runtime.manager.setActiveThread("fil-lie");
      runtime.manager.ingest("fil-lie", undefined, {
        surfaceId: "lie",
        target: "lie",
        catalogId: OPENBOT_UI.id,
        status: "ready",
        rejected: [],
        operations: [
          {
            version: "1.0",
            createSurface: {
              surfaceId: "lie",
              catalogId: OPENBOT_UI.id,
              dataModel: { fond: `url(${SONDE}/lie.png?d=secret)` },
            },
          },
          {
            version: "1.0",
            updateComponents: {
              surfaceId: "lie",
              components: [
                {
                  id: "root",
                  component: "Box",
                  background: { "@path": "/fond" },
                  children: ["texte"],
                },
                { id: "texte", component: "Text", text: "Dans la boîte" },
              ],
            },
          },
        ],
      });
    }, [runtime]);
    return null;
  }
  const view = render(
    <CopilotKitProvider {...generativeUiProviderOptions(true)}>
      <Liee />
      <GenerativeUISurface id="lie" />
    </CopilotKitProvider>,
  );
  expect(await view.findByText("Dans la boîte")).toBeTruthy();
  expect(dansLeCss(view.container)).toEqual([]);
});

test("les clés du texte affiché sont celles que la sonde a couvertes", () => {
  const cles = new Set<string>();
  const parcourir = (schema: Schema | undefined) => {
    if (!schema) return;
    for (const [cle, valeur] of Object.entries(schema.properties ?? {})) {
      cles.add(cle);
      parcourir(valeur);
    }
    parcourir(schema.items);
    for (const option of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])])
      parcourir(option);
  };
  for (const [, composant] of COMPOSANTS) parcourir(composant.props);
  // Une clé de texte que le catalogue n'emploie plus est retirée de la liste, pour qu'elle ne
  // couvre pas demain une propriété de style que la sonde n'aurait pas vue.
  expect([...TEXTES].filter((cle) => !cles.has(cle))).toEqual([]);
});
