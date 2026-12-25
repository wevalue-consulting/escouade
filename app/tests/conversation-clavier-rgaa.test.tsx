// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApprovalBubble } from "@/components/approvals/approval-bubble";
import { Composer } from "@/components/channels/composer/composer";
import {
  CALME_AVANT_TOUCHES_MS,
  DecisionCard,
} from "@/components/decisions/decision-card";
import { authKeys } from "@/lib/auth/queries";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#2191) : au clavier dans une conversation. Une touche seule ne répond à une carte que si
 * la personne ne l'a pas coupée (RGAA 12.10) et n'est pas en train de taper, la zone de message montre son focus (10.7) et garde un
 * nom visible (11.1).
 */

const fetchDOrigine = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  // La zone de message demande si la dictée est en place : aucun serveur ici.
  globalThis.fetch = (async () =>
    new Response("{}", { status: 404 })) as unknown as typeof fetch;
});
/** L'heure que lit la carte. Elle n'avance que par `attendre`. */
let heure = 0;
let horloge: { mockRestore: () => void } | undefined;
beforeEach(() => {
  heure = Date.UTC(2026, 11, 24);
  horloge = spyOn(Date, "now").mockImplementation(() => heure);
});
afterEach(() => {
  horloge?.mockRestore();
  cleanup();
});
const attendre = (ms: number) => {
  heure += ms;
};
afterAll(async () => {
  // La langue est commune à tous les fichiers d'une même passe.
  setLocale("en");
  await settleReactWork();
  GlobalRegistrator.unregister();
  globalThis.fetch = fetchDOrigine;
});

const REPONSES = [
  { value: "allow", label: "Autoriser une fois" },
  { value: "deny", label: "Refuser" },
];

/** `cartes` à zéro : la bulle d'aide seule. */
function dessiner(choix?: "on" | "off", cartes = 1, dansUnFil = false) {
  const client = new QueryClient();
  client.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
  });
  const cle = userPreferencesQueryOptions("maya").queryKey;
  const preferences = (valeur?: "on" | "off") => ({
    messageListEmphasis: "thread" as const,
    approvalCardExplained: false,
    narration: null,
    skin: "openbot" as const,
    proactive: "on" as const,
    ...(valeur ? { characterKeyShortcuts: valeur } : {}),
  });
  client.setQueryData(cle, preferences(choix));
  const envois: string[] = [];
  const arbre = (nombre: number) => {
    const contenu = Array.from({ length: nombre }, (_, rang) => (
      <DecisionCard
        createdAt={new Date(Date.UTC(2026, 11, 1, rang)).toISOString()}
        // biome-ignore lint/suspicious/noArrayIndexKey: des cartes fixes, sans autre identité.
        key={rang}
        onSubmit={(valeur) => envois.push(valeur)}
        options={REPONSES}
        pickFirst={false}
        title={`Créer une tâche programmée ${rang + 1}`}
      />
    ));
    return (
      <QueryClientProvider client={client}>
        {dansUnFil ? (
          <div data-slot="message-scroller-viewport" tabIndex={-1}>
            {contenu}
          </div>
        ) : (
          contenu
        )}
        {nombre === 0 ? (
          <ApprovalBubble
            denyLabel="Refuser"
            id="aide"
            onClose={() => {}}
            options={[]}
          />
        ) : null}
      </QueryClientProvider>
    );
  };
  const vue = render(arbre(cartes));
  const radio = (name: string) =>
    vue.getByRole("radio", { name }) as HTMLInputElement;
  return {
    envois,
    vue,
    radio,
    regler: (valeur: "on" | "off") =>
      act(() => client.setQueryData(cle, preferences(valeur))),
    /** Une carte plus récente arrive. */
    ajouter: () => vue.rerender(arbre(cartes + 1)),
  };
}

test("raccourcis coupés : un numéro tapé hors de la carte ne choisit rien, et Entrée n'envoie rien", async () => {
  const { envois, radio } = dessiner("off");
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1{Enter}");
  expect(radio("Autoriser une fois").checked).toBe(false);
  await clavier.keyboard("2{Enter}");
  expect(radio("Refuser").checked).toBe(false);
  expect(envois).toEqual([]);
});

test("raccourcis coupés : depuis la carte, le numéro et Entrée répondent toujours", async () => {
  const { envois, radio } = dessiner("off");
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await allerA(clavier, radio("Autoriser une fois"));
  await clavier.keyboard("2");
  await waitFor(() => expect(radio("Refuser").checked).toBe(true));
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("coupés entre le numéro et Entrée : le choix déjà fait ne part pas", async () => {
  const { envois, regler } = dessiner("on");
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1");
  regler("off");
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual([]);
});

for (const choix of [undefined, "on"] as const)
  test(`raccourcis ${choix ?? "jamais réglés"} : le numéro puis Entrée répondent depuis la page`, async () => {
    const { envois, radio } = dessiner(choix);
    attendre(CALME_AVANT_TOUCHES_MS);
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("2");
    await waitFor(() => expect(radio("Refuser").checked).toBe(true));
    await clavier.keyboard("{Enter}");
    expect(envois).toEqual(["deny"]);
  });

test("une demande qui arrive pendant une frappe ne la prend pas pour une réponse", async () => {
  const { envois, radio } = dessiner();
  const clavier = userEvent.setup({ document });
  attendre(CALME_AVANT_TOUCHES_MS - 1);
  await clavier.keyboard("1{Enter}");
  expect(radio("Autoriser une fois").checked).toBe(false);
  // Chaque frappe fait repartir l'attente.
  attendre(CALME_AVANT_TOUCHES_MS - 1);
  await clavier.keyboard("1{Enter}");
  expect(envois).toEqual([]);

  attendre(CALME_AVANT_TOUCHES_MS);
  await clavier.keyboard("2");
  await waitFor(() => expect(radio("Refuser").checked).toBe(true));
  await clavier.keyboard("{Enter}");
  expect(envois).toEqual(["deny"]);
});

/** La personne va jusque-là avec Tab. */
async function allerA(
  clavier: ReturnType<typeof userEvent.setup>,
  cible: HTMLElement,
) {
  for (let i = 0; i < 20 && document.activeElement !== cible; i++)
    await clavier.tab();
  expect(document.activeElement).toBe(cible);
}

/** Où est le focus quand la personne tape : nulle part, ou sur le fil, après un clic dans la page. */
const ENDROITS = ["page", "fil"] as const;

for (const endroit of ENDROITS) {
  const depuis = (cartes = 1) => {
    const vue = dessiner(undefined, cartes, endroit === "fil");
    if (endroit === "fil")
      act(() =>
        vue.vue.container
          .querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
          ?.focus(),
      );
    attendre(CALME_AVANT_TOUCHES_MS);
    return vue;
  };

  test(`${endroit} : ce qui est tapé pour autre chose n'est pas une réponse`, async () => {
    for (const frappe of [
      "m1{Enter}",
      "merci 1{Enter}",
      "1a{Enter}",
      "1a1{Enter}",
      "11{Enter}",
      "21{Enter}",
      "01{Enter}",
      "2021{Enter}",
      "75001{Enter}",
      "10 euros{Enter}",
    ]) {
      const { envois } = depuis();
      await userEvent.setup({ document }).keyboard(frappe);
      expect([frappe, envois]).toEqual([frappe, []]);
      cleanup();
    }
  });

  test(`${endroit} : une pause ne rattrape pas une phrase`, async () => {
    for (const [avant, apres] of [
      ["10 euros", "{Enter}"],
      ["10", " euros{Enter}"],
      ["1a", " {Enter}"],
      ["1", "0 {Enter}"],
    ] as const) {
      const { envois } = depuis();
      const clavier = userEvent.setup({ document });
      await clavier.keyboard(avant);
      attendre(CALME_AVANT_TOUCHES_MS);
      await clavier.keyboard(apres);
      expect([avant, apres, envois]).toEqual([avant, apres, []]);
      cleanup();
    }
  });

  test(`${endroit} : après une frappe annulée et une pause, le numéro puis Entrée répondent`, async () => {
    const { envois, radio } = depuis();
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("1");
    expect(radio("Autoriser une fois").checked).toBe(true);
    await clavier.keyboard("a");
    // Décochée : la personne le voit.
    expect(radio("Autoriser une fois").checked).toBe(false);
    attendre(CALME_AVANT_TOUCHES_MS);
    // Maj, en AZERTY, et Verr. num. ne comptent pas pour des frappes.
    await clavier.keyboard("{NumLock}{Shift>}2{/Shift}{Enter}");
    expect(envois).toEqual(["deny"]);
  });

  test(`${endroit} : un numéro se corrige après une pause`, async () => {
    const { envois } = depuis();
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("1");
    attendre(CALME_AVANT_TOUCHES_MS);
    await clavier.keyboard("2{Enter}");
    expect(envois).toEqual(["deny"]);
  });

  test(`${endroit} : une carte qui arrive après le numéro annule la réponse à la précédente`, async () => {
    for (const suite of ["{Enter}", "a{Enter}", "1{Enter}"]) {
      const { envois, ajouter } = depuis();
      const clavier = userEvent.setup({ document });
      await clavier.keyboard("1");
      ajouter();
      await clavier.keyboard(suite);
      expect([suite, envois]).toEqual([suite, []]);
      cleanup();
    }
  });
}

/** Un tirage qui se rejoue : la même graine donne les mêmes suites. */
function tirage(graine: number) {
  let etat = graine;
  return (borne: number) => {
    etat = (etat * 1103515245 + 12345) % 2147483648;
    return Math.floor((etat / 2147483648) * borne);
  };
}

for (const endroit of ENDROITS)
  test(`${endroit} : 400 suites au hasard, et seule « calme, numéro, Entrée » répond`, async () => {
    const PAUSE = "pause";
    const touches = [
      ...["1", "1", "1", "2", "2", "0", "7", "a", " ", " ", "{Backspace}"],
      ...["{Enter}", "{Enter}", "{Enter}", "{Enter}"],
      ...[PAUSE, PAUSE, PAUSE, PAUSE, PAUSE, PAUSE],
      // Depuis le fil, une flèche ou Tab amènent la personne sur la carte : c'est un autre essai.
      ...(endroit === "page" ? ["{ArrowDown}", "{ArrowUp}"] : []),
    ];
    const auHasard = tirage(2191);
    let reponses = 0;
    for (let essai = 0; essai < 400; essai++) {
      // Une fois sur trois, un début de vraie réponse : le hasard seul en donnerait trop peu.
      const suite = Array.from({ length: 1 + auHasard(5) }, () =>
        auHasard(3) === 0
          ? [PAUSE, String(1 + auHasard(2))]
          : [touches[auHasard(touches.length)] ?? PAUSE],
      ).flat();
      // La règle, écrite sans la carte.
      const attendu: string[] = [];
      let calme = false;
      let numero: string | undefined;
      for (const touche of suite) {
        if (touche === PAUSE) calme = true;
        else if (touche === "{Enter}") {
          if (numero) attendu.push(numero === "1" ? "allow" : "deny");
          if (attendu.length > 0) break;
          calme = false;
        } else {
          numero = calme && /^[12]$/.test(touche) ? touche : undefined;
          calme = false;
        }
      }

      const { envois, vue } = dessiner(undefined, 1, endroit === "fil");
      if (endroit === "fil")
        act(() =>
          vue.container
            .querySelector<HTMLElement>(
              '[data-slot="message-scroller-viewport"]',
            )
            ?.focus(),
        );
      const clavier = userEvent.setup({ document, delay: null });
      for (const touche of suite) {
        if (touche === PAUSE) attendre(CALME_AVANT_TOUCHES_MS);
        else await clavier.keyboard(touche);
        if (envois.length > 0) break;
      }
      expect([suite.join(" "), envois]).toEqual([suite.join(" "), attendu]);
      reponses += attendu.length;
      cleanup();
    }
    // Le tirage contient de vraies réponses, pas seulement des refus.
    expect(reponses).toBeGreaterThan(20);
  }, 30_000);

for (const endroit of ENDROITS)
  test(`${endroit} : un numéro tenu un peu longtemps répond quand même`, async () => {
    const { envois } = dessiner(undefined, 1, endroit === "fil");
    if (endroit === "fil")
      act(() =>
        document
          .querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
          ?.focus(),
      );
    attendre(CALME_AVANT_TOUCHES_MS);
    await userEvent.setup({ document }).keyboard("{2>4/}{Enter}");
    expect(envois).toEqual(["deny"]);
  });

for (const endroit of ENDROITS)
  test(`${endroit} : une réponse libre garde ses espaces`, async () => {
    const textes: string[] = [];
    render(
      <div data-slot="message-scroller-viewport" tabIndex={-1}>
        <DecisionCard
          onSubmit={(_valeur, texte) => textes.push(texte)}
          options={REPONSES}
          other={{ placeholder: "Autre réponse…" }}
          title="Quelle réponse ?"
        />
      </div>,
    );
    if (endroit === "fil")
      act(() =>
        document
          .querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
          ?.focus(),
      );
    attendre(CALME_AVANT_TOUCHES_MS);
    await userEvent.setup({ document }).keyboard("3ma belle phrase{Enter}");
    expect(textes).toEqual(["ma belle phrase"]);
  });

for (const choix of ["on", "off"] as const)
  test(`raccourcis ${choix} : un volet qui s'ouvre seul et donne le focus à la carte ne change pas la règle`, async () => {
    const { envois, radio } = dessiner(choix);
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("bonjour");
    // Ce que fait un volet à son ouverture, sans geste de la personne.
    act(() => radio("Autoriser une fois").focus());
    await clavier.keyboard("1{Enter}");
    await clavier.keyboard(" {Enter}");
    expect(envois).toEqual([]);

    attendre(CALME_AVANT_TOUCHES_MS);
    await clavier.keyboard("1{Enter}");
    expect(envois).toEqual(choix === "on" ? ["allow"] : []);
    if (choix === "on") return;

    // La personne se déplace elle-même dans la carte : elle répond.
    await clavier.keyboard("{ArrowDown}{Enter}");
    expect(envois).toEqual(["deny"]);
  });

test("une carte dessinée avec le focus déjà sur elle suit la règle de la page", async () => {
  const envois: string[] = [];
  const Volet = () => (
    <div
      ref={(volet) => {
        volet?.querySelector<HTMLInputElement>("input")?.focus();
      }}
    >
      <DecisionCard
        onSubmit={(valeur) => envois.push(valeur)}
        options={REPONSES}
        pickFirst={false}
        title="Créer une tâche programmée"
      />
    </div>
  );
  render(<Volet />);
  expect(document.activeElement?.tagName).toBe("INPUT");
  await userEvent.setup({ document }).keyboard("1{Enter}");
  expect(envois).toEqual([]);
});

for (const choix of ["on", "off"] as const)
  test(`raccourcis ${choix} : là où un lecteur d'écran pose le focus, Espace coche après une pause`, async () => {
    const { envois, radio } = dessiner(choix);
    const clavier = userEvent.setup({ document });
    // Un lecteur d'écran donne le focus sans qu'aucune touche n'arrive à la page.
    act(() => radio("Refuser").focus());
    await clavier.keyboard(" ");
    expect(radio("Refuser").checked).toBe(false);
    attendre(CALME_AVANT_TOUCHES_MS);
    await clavier.keyboard(" ");
    expect(radio("Refuser").checked).toBe(true);
    // Une lettre à la suite : c'était une phrase.
    await clavier.keyboard("a{Enter}");
    expect(envois).toEqual([]);
    attendre(CALME_AVANT_TOUCHES_MS);
    await clavier.keyboard(" {Enter}");
    expect(envois).toEqual(["deny"]);
  });

test("après un numéro, un focus qui part puis revient par un lecteur d'écran laisse Espace cocher", async () => {
  const { radio, vue } = dessiner(undefined, 1, true);
  const fil = vue.container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  );
  act(() => fil?.focus());
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1a");
  act(() => fil?.focus());
  act(() => radio("Refuser").focus());
  attendre(CALME_AVANT_TOUCHES_MS);
  await clavier.keyboard(" ");
  expect(radio("Refuser").checked).toBe(true);
});

for (const choix of ["on", "off"] as const) {
  test(`raccourcis ${choix} : Espace sur le bouton envoie la réponse qu'Espace vient de cocher`, async () => {
    const { envois, radio, vue } = dessiner(choix);
    const clavier = userEvent.setup({ document });
    act(() => radio("Refuser").focus());
    attendre(CALME_AVANT_TOUCHES_MS);
    await clavier.keyboard(" ");
    // Le lecteur d'écran passe au bouton, sans touche non plus.
    act(() => vue.getByRole("button", { name: "Refuser" }).focus());
    await clavier.keyboard(" ");
    expect(envois).toEqual(["deny"]);
  });

  test(`raccourcis ${choix} : au retour d'un autre onglet, la carte est toujours à la personne`, async () => {
    const { envois, radio } = dessiner(choix);
    const clavier = userEvent.setup({ document });
    const reponse = radio("Autoriser une fois");
    await allerA(clavier, reponse);
    // Que Tab ne soit plus un geste récent.
    await act(() => Bun.sleep(600));
    act(() => {
      window.dispatchEvent(new FocusEvent("blur"));
      reponse.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await clavier.keyboard("2{Enter}");
    expect(envois).toEqual(["deny"]);
  });
}

test("deux demandes : un refus tapé du bouton de l'ancienne se corrige aussitôt sur la récente", async () => {
  const { envois, vue } = dessiner("on", 2);
  const clavier = userEvent.setup({ document });
  const [ancienne] = vue.getAllByRole("group");
  if (!ancienne) throw new Error("deux cartes attendues");
  await allerA(
    clavier,
    within(ancienne).getByRole("radio", { name: "Autoriser une fois" }),
  );
  await clavier.keyboard("1");
  await allerA(
    clavier,
    vue.getByRole("button", { name: "Autoriser une fois" }),
  );
  await act(() => Bun.sleep(600));
  await clavier.keyboard("21{Enter}");
  expect(envois).toEqual(["allow"]);
});

test("un focus rendu à la carte par le geste de la personne n'attend pas", async () => {
  for (const geste of ["{Escape}", "bouton", "souris"] as const) {
    const { envois, radio, vue } = dessiner();
    const rendre = () => act(() => radio("Autoriser une fois").focus());
    const fermer = document.createElement("button");
    vue.container.prepend(fermer);
    fermer.addEventListener("click", rendre);
    const clavier = userEvent.setup({ document });
    if (geste === "bouton") {
      await allerA(clavier, fermer);
      // Tab est un geste aussi : le laisser vieillir, pour que seul le bouton compte.
      await act(() => Bun.sleep(600));
      await clavier.keyboard("{Enter}");
    } else if (geste === "souris") await clavier.click(fermer);
    else {
      await clavier.keyboard(geste);
      rendre();
    }
    await clavier.keyboard("2{Enter}");
    expect([geste, envois]).toEqual([geste, ["deny"]]);
    fermer.remove();
    cleanup();
  }
});

test("fil : faire défiler au doigt après le numéro ne rend pas la carte à la personne", async () => {
  const { envois, vue } = dessiner(undefined, 1, true);
  const fil = vue.container.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]',
  );
  act(() => fil?.focus());
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("1");
  fil?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  await clavier.keyboard("a1{Enter}");
  expect(envois).toEqual([]);
});

test("dans la carte, une flèche choisit et Entrée envoie, sans attente, et un numéro aussi", async () => {
  for (const [suite, attendu] of [
    ["{ArrowDown}", "deny"],
    ["{ArrowDown}1", "allow"],
  ] as const) {
    const { envois, vue } = dessiner(undefined, 1, true);
    act(() =>
      vue.container
        .querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
        ?.focus(),
    );
    attendre(CALME_AVANT_TOUCHES_MS);
    await userEvent.setup({ document }).keyboard(`1${suite}{Enter}`);
    expect([suite, envois]).toEqual([suite, [attendu]]);
    cleanup();
  }
});

test("fil : après le numéro, Tab ou un clic rendent la carte à la personne, sans attente", async () => {
  for (const geste of ["{Tab}", "clic"] as const) {
    const { envois, vue, radio } = dessiner(undefined, 1, true);
    act(() =>
      vue.container
        .querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
        ?.focus(),
    );
    attendre(CALME_AVANT_TOUCHES_MS);
    const clavier = userEvent.setup({ document });
    await clavier.keyboard("1");
    expect(document.activeElement).toBe(radio("Autoriser une fois"));
    if (geste === "clic") await clavier.click(radio("Autoriser une fois"));
    else {
      await clavier.keyboard("{Tab}{Shift>}{Tab}{/Shift}");
    }
    await clavier.keyboard("2{Enter}");
    expect([geste, envois]).toEqual([geste, ["deny"]]);
    cleanup();
  }
});

test("une carte reprend l'attente quand elle reprend les touches", async () => {
  const envois: string[] = [];
  const carte = (occupee: boolean) => (
    <DecisionCard
      onSubmit={(valeur) => envois.push(valeur)}
      options={REPONSES}
      pickFirst={false}
      submitting={occupee}
      title="Créer une tâche programmée"
    />
  );
  const vue = render(carte(false));
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["deny"]);
  vue.rerender(carte(true));
  vue.rerender(carte(false));
  await clavier.keyboard("1{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("une question d'un collègue IA attend le même calme", async () => {
  const envois: string[] = [];
  render(
    <DecisionCard
      onSubmit={(valeur) => envois.push(valeur)}
      options={REPONSES}
      title="Quelle réponse ?"
    />,
  );
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual([]);
  attendre(CALME_AVANT_TOUCHES_MS);
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["deny"]);
});

test("une demande qui prend les touches après une autre attend aussi une seconde de calme", async () => {
  const envois: string[] = [];
  const carte = (titre: string) => (
    <DecisionCard
      key={titre}
      onSubmit={(valeur) => envois.push(`${titre} ${valeur}`)}
      options={REPONSES}
      pickFirst={false}
      title={titre}
    />
  );
  const vue = render(carte("Première"));
  attendre(CALME_AVANT_TOUCHES_MS);
  const clavier = userEvent.setup({ document });
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["Première deny"]);

  vue.rerender(carte("Seconde"));
  await clavier.keyboard("1{Enter}");
  expect(envois).toEqual(["Première deny"]);
});

test("depuis la carte, une réponse au clavier n'attend pas", async () => {
  const { envois, radio } = dessiner();
  const clavier = userEvent.setup({ document });
  await allerA(clavier, radio("Autoriser une fois"));
  await clavier.keyboard("2{Enter}");
  expect(envois).toEqual(["deny"]);
});

for (const choix of ["on", "off"] as const)
  test(`deux demandes, raccourcis ${choix} : « 2 » tapé sur le bouton de la plus ancienne ne perd ni le choix ni le focus`, async () => {
    const { envois, vue } = dessiner(choix, 2);
    const clavier = userEvent.setup({ document });
    const [ancienne, recente] = vue.getAllByRole("group");
    if (!ancienne || !recente) throw new Error("deux cartes attendues");
    const refuser = (carte: HTMLElement) =>
      within(carte).getByRole("radio", { name: "Refuser" }) as HTMLInputElement;
    await allerA(
      clavier,
      within(ancienne).getByRole("radio", { name: "Autoriser une fois" }),
    );
    await clavier.keyboard("1");
    await allerA(
      clavier,
      vue.getByRole("button", { name: "Autoriser une fois" }),
    );
    await clavier.keyboard("2");
    // Actifs, le refus va à la plus récente. Coupés, la touche reste à la carte où l'on est.
    const visee = refuser(choix === "on" ? recente : ancienne);
    expect(document.activeElement).toBe(visee);
    expect(refuser(recente).checked).toBe(choix === "on");
    expect(envois).toEqual([]);
  });

test("la bulle d'aide dit d'aller sur la carte quand les raccourcis sont coupés", () => {
  const aide = (choix: "on" | "off") => {
    const { vue } = dessiner(choix, 0);
    const texte = vue.container.textContent ?? "";
    cleanup();
    return texte.includes("allez sur la carte avec Tab");
  };
  expect([aide("on"), aide("off")]).toEqual([false, true]);
});

for (const variante of ["compact", "ample"] as const)
  test(`la zone de message garde au survol ce que dit son texte grisé (${variante})`, () => {
    const vue = render(
      <QueryClientProvider client={new QueryClient()}>
        <Composer compact={variante === "compact"} onSubmit={() => {}} />
      </QueryClientProvider>,
    );
    expect(
      vue.getByRole("textbox", { name: "Message" }).getAttribute("title"),
    ).toBe("Confiez une tâche ou posez une question");
  });

test("la zone de message montre son focus par un contour, gardé en couleurs forcées", () => {
  const css = readFileSync(join(import.meta.dir, "../src/theme.css"), "utf8");
  const regle = css.match(
    /\[data-slot="composer"\]:has\(\[role="textbox"\]:focus\) \{([^}]*)\}/,
  )?.[1];
  expect(regle).toContain("outline: 2px solid var(--ring);");
});
