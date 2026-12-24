import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  providerName,
  signInWith,
  signInWithEmailDomain,
} from "@/lib/auth/client";
import { setLocale } from "@/lib/i18n";

/*
 * A browser origin, which the sign-in call needs for its callback URL and this environment has no
 * window to supply. Stubbed rather than designed around: where the browser sends somebody back to
 * is the browser's own business, and threading it through as an argument would only move the same
 * value to the caller.
 */
let originalWindow: PropertyDescriptor | undefined;
beforeAll(() => {
  originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    writable: true,
    value: { location: { origin: "http://localhost:3010" } },
  });
});
afterAll(() => {
  if (originalWindow)
    Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

afterEach(() => setLocale("en"));

/** L'erreur levée, pour lire sa phrase et sa cause. */
async function refusal(attempt: Promise<void>): Promise<Error> {
  try {
    await attempt;
  } catch (error) {
    return error as Error;
  }
  throw new Error("La connexion aurait dû être refusée.");
}

/**
 * Starting sign-in, for each provider a deployment can configure.
 *
 * The point of these is that all three go the same way. Okta is served by the generic OAuth plugin
 * rather than as a named provider, and it would have been easy to give it its own call; it does not
 * have one because the browser should not know which kind of provider it is asking for, so that a
 * deployment can gain one without the app being rebuilt.
 */
describe("signInWith", () => {
  test.each(["google", "microsoft", "okta"] as const)(
    "starts %s through the same call",
    async (provider) => {
      const asked: string[] = [];

      await signInWith(provider, async (input) => {
        asked.push(input.provider);
        return {};
      });

      expect(asked).toEqual([provider]);
    },
  );

  test("sends the browser back where it started", async () => {
    let callbackURL = "";

    await signInWith("google", async (input) => {
      callbackURL = input.callbackURL;
      return {};
    });

    expect(callbackURL).toBe("http://localhost:3010");
  });

  /**
   * A callbackURL that was asked for is the one that gets used.
   *
   * THE DEFAULT ABOVE IS NOT THE PROPERTY. Pinning only the no-argument case leaves the whole
   * resume mechanism untested: a body that builds `window.location.origin` for itself and never
   * reads its third parameter passes "sends the browser back where it started" exactly as this
   * one does, and the brokered flow somebody was signing back in to resume ends at the home
   * screen with the verifier never asked for. The URL asserted here is the shape
   * `resumeUrlFor` produces, since that is the only caller that passes one.
   */
  test("carries the callbackURL it was given, not the origin", async () => {
    const resume = "http://localhost:3010/api/plugins/arcade/verify?flow_id=h1";
    let asked = "";

    await signInWith(
      "google",
      async (input) => {
        asked = input.callbackURL;
        return {};
      },
      resume,
    );

    expect(asked).toBe(resume);
  });

  /*
   * Escouade (#510) : refusée au retour du fournisseur, la personne revient à la page de connexion
   * avec son handle. L'adresse n'est envoyée que si l'appelant en donne une : sans elle, Better Auth
   * prend l'adresse de la configuration, comme avant.
   */
  test("Escouade (#510) : carries the refusal return it was given, and sends none without one", async () => {
    const sent: Record<string, unknown>[] = [];
    const start = async (input: Record<string, unknown>) => {
      sent.push(input);
      return {};
    };
    await signInWith(
      "google",
      start as never,
      "http://localhost:3010",
      "http://localhost:3010/sign?flow_id=h1",
    );
    await signInWith("google", start as never, "http://localhost:3010");
    expect(sent).toHaveLength(2);
    expect(sent[0]?.errorCallbackURL).toBe(
      "http://localhost:3010/sign?flow_id=h1",
    );
    expect(Object.keys(sent[1] ?? {}).sort()).toEqual(
      ["callbackURL", "provider"].sort(),
    );
  });

  /*
   * Escouade (#2027) : le message de Better Auth est en anglais et parle au développeur. Il
   * s'affichait tel quel ; il reste en `cause`, et la personne lit une phrase de l'interface.
   */
  test("Escouade (#2027) : le message reçu ne s'affiche jamais, il reste en cause", async () => {
    setLocale("fr");
    const error = { status: 500, message: "MARQUEUR-2027 provider exploded" };
    const thrown = await refusal(signInWith("okta", async () => ({ error })));
    expect(thrown.message).toBe(
      "Impossible de commencer la connexion avec Okta. Réessayez ; si cela recommence, adressez-vous à votre administrateur.",
    );
    expect(thrown.cause).toBe(error);
  });

  test("Escouade (#2027) : trop de connexions à la fois, la personne lit d'attendre", async () => {
    setLocale("fr");
    const thrown = await refusal(
      signInWith("proconnect", async () => ({
        error: {
          status: 429,
          message: "Too many requests. Please try again later.",
        },
      })),
    );
    expect(thrown.message).toBe(
      "Trop de connexions ont été demandées en même temps. Attendez quelques secondes, puis réessayez.",
    );
  });

  test("Escouade (#2027) : réseau coupé, la phrase du navigateur ne s'affiche pas", async () => {
    setLocale("fr");
    const cut = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect((await refusal(signInWith("google", cut))).message).toBe(
      "Le serveur n'a pas pu être joint. Vérifiez votre connexion, puis réessayez.",
    );
    expect((await refusal(signInWithEmailDomain("a@b.fr", cut))).message).toBe(
      "Le serveur n'a pas pu être joint. Vérifiez votre connexion, puis réessayez.",
    );
  });

  test("Escouade (#2027) : hors ligne, la personne lit qu'elle l'est", async () => {
    setLocale("fr");
    const real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { onLine: false },
    });
    try {
      const thrown = await refusal(
        signInWith("google", async () => {
          throw new TypeError("Failed to fetch");
        }),
      );
      expect(thrown.message).toBe(
        "Vous êtes hors ligne. Réessayez au retour du réseau.",
      );
    } finally {
      if (real) Object.defineProperty(globalThis, "navigator", real);
      else Reflect.deleteProperty(globalThis, "navigator");
    }
  });

  test("Escouade (#2027) : une autre erreur levée donne la phrase de l'interface", async () => {
    const thrown = await refusal(
      signInWith("google", async () => {
        throw new Error("MARQUEUR-2027");
      }),
    );
    expect(thrown.message).toBe(
      "Could not start Google sign-in. Try again, and ask your admin if it happens again.",
    );
  });

  /**
   * A refusal with nothing to say still has to name the provider.
   *
   * With one button this did not matter. With three, "Could not start sign-in" leaves somebody
   * looking at three buttons with no idea which one failed.
   */
  test("names the provider when the client says nothing", async () => {
    const refuse = async () => ({ error: {} });

    expect(signInWith("microsoft", refuse)).rejects.toThrow("Microsoft");
  });

  test("resolves quietly when the redirect is under way", async () => {
    expect(
      signInWith("google", async () => ({ error: null })),
    ).resolves.toBeUndefined();
  });
});

/**
 * Starting sign-in through whichever identity provider covers an address.
 *
 * The SSO leg had no test of its own, and the screen test that drives it replaces this module, so
 * everything below was unpinned: the address could have been dropped, the callbackURL discarded,
 * the refusal swallowed. It is the same call as `signInWith` with a different first argument, and
 * it carries the resume URL for the same reason — somebody whose session lapsed mid-authorization
 * signs back in through their company's IdP and has to land on the verifier, not on the home
 * screen.
 */
describe("signInWithEmailDomain", () => {
  test("hands the address to the starter", async () => {
    let asked = "";

    await signInWithEmailDomain("someone@company.com", async (input) => {
      asked = input.email;
      return {};
    });

    expect(asked).toBe("someone@company.com");
  });

  test("sends the browser back where it started", async () => {
    let callbackURL = "";

    await signInWithEmailDomain("someone@company.com", async (input) => {
      callbackURL = input.callbackURL;
      return {};
    });

    expect(callbackURL).toBe("http://localhost:3010");
  });

  /** The resume half, for the reason given over the same test for `signInWith`. */
  test("carries the callbackURL it was given, not the origin", async () => {
    const resume = "http://localhost:3010/api/plugins/arcade/verify?flow_id=h1";
    let asked = "";

    await signInWithEmailDomain(
      "someone@company.com",
      async (input) => {
        asked = input.callbackURL;
        return {};
      },
      resume,
    );

    expect(asked).toBe(resume);
  });

  /*
   * Escouade (#510) : refusée au retour du fournisseur, la personne revient à la page de connexion
   * avec son handle. L'adresse n'est envoyée que si l'appelant en donne une : sans elle, Better Auth
   * prend l'adresse de la configuration, comme avant.
   */
  test("Escouade (#510) : carries the refusal return it was given, and sends none without one", async () => {
    const sent: Record<string, unknown>[] = [];
    const start = async (input: Record<string, unknown>) => {
      sent.push(input);
      return {};
    };
    await signInWithEmailDomain(
      "someone@company.com",
      start as never,
      "http://localhost:3010",
      "http://localhost:3010/sign?flow_id=h1",
    );
    await signInWithEmailDomain(
      "someone@company.com",
      start as never,
      "http://localhost:3010",
    );
    expect(sent).toHaveLength(2);
    expect(sent[0]?.errorCallbackURL).toBe(
      "http://localhost:3010/sign?flow_id=h1",
    );
    expect(Object.keys(sent[1] ?? {}).sort()).toEqual(
      ["callbackURL", "email"].sort(),
    );
  });

  test("says no provider is registered when none covers the address", async () => {
    // Ce que Better Auth 1.7.1 répond à `/sign-in/sso` (#2027).
    const refuse = async () => ({
      error: { status: 404, message: "No provider found for the issuer" },
    });
    expect(
      (await refusal(signInWithEmailDomain("someone@company.com", refuse)))
        .message,
    ).toBe(
      "No identity provider is registered for that address. Check it, or ask your admin.",
    );
    setLocale("fr");
    expect(
      (await refusal(signInWithEmailDomain("someone@company.com", refuse)))
        .message,
    ).toBe(
      "Cette adresse n'est reliée à aucune organisation connue ici. Vérifiez-la, ou adressez-vous à votre administrateur.",
    );
  });

  test.each([
    ["une panne", { status: 502, message: "MARQUEUR-2027" }],
    ["un refus sans statut ni message", {}],
  ])(
    "Escouade (#2027) : %s ne fait pas croire que l'adresse est inconnue",
    async (_, error) => {
      setLocale("fr");
      const thrown = await refusal(
        signInWithEmailDomain("someone@company.com", async () => ({ error })),
      );
      expect(thrown.message).toBe(
        "Impossible de commencer la connexion avec votre compte professionnel. Réessayez ; si cela recommence, adressez-vous à votre administrateur.",
      );
    },
  );

  test("resolves quietly when the redirect is under way", async () => {
    expect(
      signInWithEmailDomain("someone@company.com", async () => ({
        error: null,
      })),
    ).resolves.toBeUndefined();
  });
});

describe("providerName", () => {
  test("gives each provider the name people call it", () => {
    expect(providerName("google")).toBe("Google");
    expect(providerName("microsoft")).toBe("Microsoft");
    expect(providerName("okta")).toBe("Okta");
  });
});
