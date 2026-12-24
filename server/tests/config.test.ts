import { describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { signInAllowedEmailsLine } from "../src/auth/email-domain";
import {
  configuredAuthProviders,
  intelligenceLeftovers,
  loadConfig,
  MISSING_KEY_MESSAGE,
  PLACEHOLDER_KEY_MESSAGE,
} from "../src/config";

// Le minimum pour qu'un déploiement démarre. Escouade n'a plus de variable CopilotKit : le seul mode
// est THREAD_STORE=postgres, le défaut.
// La clé d'exemple n'est admise que sous `NODE_ENV=test` (Escouade #179) : la base le pose.
const baseEnvironment = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://openbot:openbot@localhost:5432/openbot",
  KEY_ENCRYPTION_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
  GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
  BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
  BETTER_AUTH_URL: "http://localhost:3001",
  INITIAL_ADMIN_EMAILS: "admin@openbot.test",
  MANAGED_AGENT_AG_UI_URL: " http://localhost:4200/ag-ui ",
  MANAGED_AGENT_TOKEN: "managed-agent-token",
};

/** Les variables d'un ancien déploiement Intelligence, qui ne doivent plus rien changer. */
const oldIntelligenceVariables = {
  INTELLIGENCE_API_URL: "https://api.intelligence.copilotkit.ai",
  INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.copilotkit.ai",
  INTELLIGENCE_API_KEY: "tenant-api-key",
  CPK_INTELLIGENCE_API_KEY: "cpk-project-key",
  COPILOTKIT_LICENSE_TOKEN: "license-token",
  INTELLIGENCE_SERVICE_TOKEN: "synthetic-token",
  INTELLIGENCE_PROJECT_ID: "7",
  CPK_INTELLIGENCE_LEARNING_CONTAINER_ID: "support",
  OPENBOT_LEARNING_AUTO_ASSIGN: "false",
  OPENBOT_SELF_HOST_BANNER: "true",
};

/**
 * The same deployment with nothing signing anybody in.
 *
 * `baseEnvironment` ships Google and a session secret because most tests want authentication on.
 * The provider tests need the opposite starting point, or "Microsoft is configured" cannot be told
 * apart from "Microsoft and the Google that was already there".
 */
/**
 * A deployment that is actually deployed.
 *
 * `baseEnvironment` carries the example encryption key, which is refused outside
 * `NODE_ENV=test` — so a production case built on it fails on the key before it reaches
 * whatever it meant to test. A real key here keeps each production test about its own subject.
 */
const productionEnvironment = {
  ...baseEnvironment,
  NODE_ENV: "production",
  KEY_ENCRYPTION_KEY: "b3BlbmJvdC1wcm9kdWN0aW9uLXRlc3Qta2V5LTMyMzI=",
};

const {
  GOOGLE_OAUTH_CLIENT_ID: _googleId,
  GOOGLE_OAUTH_CLIENT_SECRET: _googleSecret,
  BETTER_AUTH_SECRET: _authSecret,
  BETTER_AUTH_URL: _authUrl,
  INITIAL_ADMIN_EMAILS: _adminEmails,
  ...withoutSignIn
} = baseEnvironment;

describe("deployment configuration", () => {
  test("organization authority disables the standalone actor without requiring local provider secrets", () => {
    const config = loadConfig({
      ...withoutSignIn,
      OPENBOT_SINGLE_USER: "true",
      OPENBOT_ORGANIZATION_AUTH_URL: "https://openbot.company.example",
    });
    expect(config.singleUser).toBe(false);
    expect(config.auth).toBeUndefined();
    expect(config.organizationAuthUrl).toBe("https://openbot.company.example");
  });

  test("resolves the managed agent and the tenant package", () => {
    const config = loadConfig(baseEnvironment);

    expect(config.runtime).toEqual({ mode: "postgres", durableHistory: true });
    expect(config.managedAgent).toEqual({
      endpoint: new URL("http://localhost:4200/ag-ui"),
      token: "managed-agent-token",
    });
    expect(config.tenantPackageDirectory).toBe("../examples/service-public");
  });

  test("allows deployment without an authentication provider, when asked to", () => {
    const config = loadConfig({
      NODE_ENV: baseEnvironment.NODE_ENV,
      DATABASE_URL: baseEnvironment.DATABASE_URL,
      KEY_ENCRYPTION_KEY: baseEnvironment.KEY_ENCRYPTION_KEY,
      MANAGED_AGENT_AG_UI_URL: baseEnvironment.MANAGED_AGENT_AG_UI_URL,
      MANAGED_AGENT_TOKEN: baseEnvironment.MANAGED_AGENT_TOKEN,
      // Explicit, because no provider means every visitor is the administrator and a deployment has
      // to say it meant that. See single-user.test.ts.
      OPENBOT_SINGLE_USER: "true",
    });

    expect(config.auth).toBeUndefined();
  });

  test("tient les conversations dans la base : c'est le seul mode", () => {
    expect(loadConfig(baseEnvironment).runtime).toEqual({
      mode: "postgres",
      durableHistory: true,
    });
    expect(
      loadConfig({ ...baseEnvironment, THREAD_STORE: "postgres" }).runtime,
    ).toEqual({ mode: "postgres", durableHistory: true });
  });

  test("les variables d'un ancien déploiement Intelligence ne changent rien", () => {
    const config = loadConfig({
      ...baseEnvironment,
      ...oldIntelligenceVariables,
    });
    expect(config).toEqual(loadConfig(baseEnvironment));
    expect(JSON.stringify(config)).not.toContain("copilotkit.ai");
  });

  test("les variables d'un ancien déploiement Intelligence sont nommées pour l'avertissement du démarrage", () => {
    expect(
      intelligenceLeftovers({
        ...baseEnvironment,
        ...oldIntelligenceVariables,
      }),
    ).toEqual([
      "COPILOTKIT_LICENSE_TOKEN",
      "CPK_INTELLIGENCE_API_KEY",
      "CPK_INTELLIGENCE_LEARNING_CONTAINER_ID",
      "INTELLIGENCE_API_KEY",
      "INTELLIGENCE_API_URL",
      "INTELLIGENCE_GATEWAY_WS_URL",
      "INTELLIGENCE_PROJECT_ID",
      "INTELLIGENCE_SERVICE_TOKEN",
      "OPENBOT_LEARNING_AUTO_ASSIGN",
    ]);
    expect(intelligenceLeftovers(baseEnvironment)).toEqual([]);
    // Une ligne `X=` laissée dans un `.env` compte comme absente ; les noms voisins ne comptent pas.
    expect(
      intelligenceLeftovers({
        ...baseEnvironment,
        INTELLIGENCE_API_URL: " ",
        COPILOTKIT_TELEMETRY_DISABLED: "1",
        OPENBOT_SELF_HOST_BANNER: "true",
      }),
    ).toEqual([]);
  });

  // Escouade (#175) : une clé de modèle posée par variable sans l'adresse de son fournisseur.
  test("une clé de modèle sans son adresse refuse de démarrer et dit quoi écrire", () => {
    for (const [key, address, examples] of [
      [
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
        "Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1",
      ],
      [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_BASE_URL",
        "Anthropic : https://api.anthropic.com/v1",
      ],
    ] as const) {
      for (const blank of [undefined, "", "   "]) {
        expect(() =>
          loadConfig({ ...baseEnvironment, [key]: "cle", [address]: blank }),
        ).toThrow(
          `${key} est posée, mais pas ${address} : Escouade n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans ${address} (${examples}), puis redémarrez Escouade.`,
        );
      }
      // L'adresse écrite, la clé passe ; l'adresse de l'autre fournisseur ne compte pas.
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          [key]: "cle",
          [address]: "https://modele.test/v1",
        }),
      ).not.toThrow();
    }
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        ANTHROPIC_API_KEY: "cle",
        OPENAI_BASE_URL: "https://albert.test/v1",
      }),
    ).toThrow("ANTHROPIC_API_KEY est posée, mais pas ANTHROPIC_BASE_URL");
    // Sans clé ni adresse, le serveur démarre ; une clé vide compte comme absente.
    expect(() => loadConfig(baseEnvironment)).not.toThrow();
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        OPENAI_API_KEY: " ",
        ANTHROPIC_API_KEY: "",
      }),
    ).not.toThrow();
  });

  // Escouade (#438) : la clé de Google, que Compose passe aux harnais, suit la même règle.
  test("une clé Google sans son adresse refuse de démarrer et dit quoi écrire", () => {
    for (const blank of [undefined, "", "   "]) {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          GOOGLE_API_KEY: "cle",
          GOOGLE_GENERATIVE_AI_BASE_URL: blank,
          OPENAI_BASE_URL: "https://albert.test/v1",
        }),
      ).toThrow(
        "GOOGLE_API_KEY est posée, mais pas GOOGLE_GENERATIVE_AI_BASE_URL : Escouade n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans GOOGLE_GENERATIVE_AI_BASE_URL, puis redémarrez Escouade.",
      );
    }
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        GOOGLE_API_KEY: "cle",
        GOOGLE_GENERATIVE_AI_BASE_URL: "https://modele.test/v1beta",
      }),
    ).not.toThrow();
    expect(() =>
      loadConfig({ ...baseEnvironment, GOOGLE_API_KEY: " " }),
    ).not.toThrow();
  });

  // Escouade (#486) : une adresse d'Anthropic ou de Google sans hôte, que Compose passerait telle
  // quelle aux harnais, refuse de démarrer, clé ou pas clé.
  test("une adresse d'Anthropic ou de Google sans hôte refuse de démarrer et dit quoi écrire", () => {
    for (const [variable, cle, exemple] of [
      [
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_API_KEY",
        "Anthropic : https://api.anthropic.com/v1",
      ],
      [
        "GOOGLE_GENERATIVE_AI_BASE_URL",
        "GOOGLE_API_KEY",
        "Google : https://generativelanguage.googleapis.com/v1beta",
      ],
    ] as const) {
      for (const valeur of ["/v1beta", "/v1", "/", "//", "modele.test/v1"]) {
        for (const avecCle of [{}, { [cle]: "cle" }]) {
          expect(() =>
            loadConfig({ ...baseEnvironment, ...avecCle, [variable]: valeur }),
          ).toThrow(
            `${variable} ne peut pas servir : ce n'est pas une adresse entière, avec http:// ou https:// et un hôte. Escouade n'envoie pas les conversations à une adresse que personne n'a écrite. Écrivez dans ${variable} l'adresse entière du fournisseur (${exemple}), puis redémarrez Escouade.`,
          );
        }
      }
      for (const valeur of [
        "https://modele.test/v1?cle=1",
        "https://modele.test/#x",
      ])
        expect(() =>
          loadConfig({ ...baseEnvironment, [variable]: valeur }),
        ).toThrow(
          `${variable} ne peut pas servir : elle porte une requête ou un fragment (? ou #).`,
        );
      for (const valeur of [
        "https://modele.test",
        "https://modele.test/passerelle/",
        "http://127.0.0.1:9000/v1",
      ])
        expect(() =>
          loadConfig({ ...baseEnvironment, [cle]: "cle", [variable]: valeur }),
        ).not.toThrow();
      // Vide, l'adresse est absente : sans clé, rien ne refuse.
      for (const valeur of ["", "  "])
        expect(() =>
          loadConfig({ ...baseEnvironment, [variable]: valeur }),
        ).not.toThrow();
    }
  });

  test("THREAD_STORE=intelligence refuse de démarrer et dit quoi faire", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        ...oldIntelligenceVariables,
        THREAD_STORE: "intelligence",
      }),
    ).toThrow(
      "THREAD_STORE=intelligence n'existe plus : Escouade garde les conversations dans Postgres, et seulement là. Retirez THREAD_STORE ou mettez « postgres ».",
    );
  });

  test("refuse une valeur de THREAD_STORE inconnue", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, THREAD_STORE: "sqlite" }),
    ).toThrow("THREAD_STORE n'accepte que « postgres ».");
  });

  // Escouade (#303) : les ordinateurs en Sandbox sont retirés. Un déploiement qui les demande encore
  // ne démarre pas, plutôt que de tourner sans ordinateur, ou sur l'ordinateur partagé, sans le savoir.
  const sansSandbox =
    "Les ordinateurs en Sandbox sont retirés d'Escouade, qui se déploie en un conteneur, avec un seul serveur.";

  test("COMPUTER_PROVIDER=sandbox refuse de démarrer et dit quoi poser à la place", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, COMPUTER_PROVIDER: "sandbox" }),
    ).toThrow(
      `${sansSandbox} Retirez COMPUTER_PROVIDER=sandbox, puis donnez un ordinateur aux collègues IA par COMPUTER_SUPERVISOR_URL (un par personne) ou AGENT_COMPUTER_URL (un pour tous).`,
    );
  });

  // #321 : la comparaison tenait compte de la casse, et `Sandbox` démarrait sans rien dire.
  test("COMPUTER_PROVIDER=Sandbox est refusée aussi, quelle que soit la casse, et nommée telle qu'écrite", () => {
    for (const [value, named] of [
      ["Sandbox", "COMPUTER_PROVIDER=Sandbox"],
      ["SANDBOX", "COMPUTER_PROVIDER=SANDBOX"],
      [" sandBox ", "COMPUTER_PROVIDER=sandBox"],
    ]) {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          AGENT_COMPUTER_URL: "http://localhost:4100",
          COMPUTER_PROVIDER: value,
        }),
      ).toThrow(`${sansSandbox} Retirez ${named}, puis`);
    }
  });

  test("COMPUTER_SANDBOX_NAMESPACE refuse de démarrer, seul ou à côté d'un autre ordinateur", () => {
    for (const computer of [
      {},
      { AGENT_COMPUTER_URL: "http://localhost:4100" },
      { COMPUTER_SUPERVISOR_URL: "http://localhost:4000" },
    ]) {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          ...computer,
          COMPUTER_SANDBOX_NAMESPACE: "openbot",
        }),
      ).toThrow(`${sansSandbox} Retirez COMPUTER_SANDBOX_NAMESPACE,`);
    }
  });

  test("le refus nomme chaque variable des ordinateurs en Sandbox encore posée", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        COMPUTER_PROVIDER: "sandbox",
        COMPUTER_SANDBOX_NAMESPACE: "openbot",
        COMPUTER_SANDBOX_IDLE_AFTER: "30m",
        COMPUTER_SANDBOX_TEMPLATE_FILE: "/etc/openbot/sandbox-template.json",
      }),
    ).toThrow(
      "Retirez COMPUTER_PROVIDER=sandbox, COMPUTER_SANDBOX_NAMESPACE, COMPUTER_SANDBOX_IDLE_AFTER, COMPUTER_SANDBOX_TEMPLATE_FILE, puis",
    );
  });

  test("COMPUTER_SANDBOX=on, le bac à sable de Chromium, et une ligne vide ne sont pas refusés", () => {
    const config = loadConfig({
      ...baseEnvironment,
      AGENT_COMPUTER_URL: "http://localhost:4100",
      // Escouade (#180) : Google configuré, l'ordinateur partagé doit être accepté.
      OPENBOT_SHARED_COMPUTER: "true",
      COMPUTER_SANDBOX: "on",
      COMPUTER_SANDBOX_NAMESPACE: " ",
      COMPUTER_PROVIDER: "",
    });
    expect(config.computer?.provider).toBe("shared");
  });
  test("rejects incomplete OAuth client configuration", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
        GOOGLE_OAUTH_CLIENT_SECRET: "",
      }),
    ).toThrow(
      "GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET must be set together",
    );
  });

  test("starts without a managed Bot when neither half is set", () => {
    const environment: Record<string, string | undefined> = {
      ...baseEnvironment,
    };
    delete environment.MANAGED_AGENT_AG_UI_URL;
    delete environment.MANAGED_AGENT_TOKEN;

    expect(loadConfig(environment).managedAgent).toBeUndefined();
  });

  test("refuses a URL with no token", () => {
    const environment: Record<string, string | undefined> = {
      ...baseEnvironment,
    };
    delete environment.MANAGED_AGENT_TOKEN;

    expect(() => loadConfig(environment)).toThrow(
      "MANAGED_AGENT_TOKEN must be set when MANAGED_AGENT_AG_UI_URL is set",
    );
  });

  test("ignores a leftover token when no URL is set", () => {
    const environment: Record<string, string | undefined> = {
      ...baseEnvironment,
    };
    delete environment.MANAGED_AGENT_AG_UI_URL;

    expect(loadConfig(environment).managedAgent).toBeUndefined();
  });

  test("refuses a non-HTTP MANAGED_AGENT_AG_UI_URL", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        MANAGED_AGENT_AG_UI_URL: "ftp://localhost:4200/ag-ui",
      }),
    ).toThrow("MANAGED_AGENT_AG_UI_URL");
  });

  test("requires a base64-encoded 32-byte key-encryption key", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        KEY_ENCRYPTION_KEY: "local-development-key",
      }),
    ).toThrow("KEY_ENCRYPTION_KEY n'est pas une clé valide");
  });

  /*
   * Escouade (#179) : la clé que `.env.example` livrait, refusée partout sauf dans la suite de tests.
   *
   * C'est une clé valide — bonne longueur, bon encodage — : rien d'autre n'y échoue. Avant, elle
   * n'était refusée que sous `NODE_ENV=production` ; `scripts/start.sh` et le service `server` de
   * `docker-compose.yml`, qui ne posent pas `NODE_ENV`, démarraient avec un simple avertissement un
   * coffre chiffré par une clé publiée dans le dépôt.
   */
  test.each([
    ["production", "production"],
    ["production with whitespace", "production "],
    ["development", "development"],
    ["unset", undefined],
    ["empty", ""],
    ["anything else", "staging"],
  ])(
    "refuses the example encryption key when NODE_ENV is %s",
    (_label, nodeEnv) => {
      const environment: Record<string, string | undefined> = {
        ...baseEnvironment,
        NODE_ENV: nodeEnv,
      };
      expect(() => loadConfig(environment)).toThrow(PLACEHOLDER_KEY_MESSAGE);
    },
  );

  test("the refusal of the example key is the spec's text", () => {
    expect(PLACEHOLDER_KEY_MESSAGE).toBe(
      "KEY_ENCRYPTION_KEY est la clé d'exemple de .env.example, publiée dans le dépôt : quiconque a lu le dépôt pourrait lire le coffre. Générez-en une avec openssl rand -base64 32, écrivez-la dans .env, puis redémarrez Escouade.",
    );
  });

  // La suite de tests, seule exception (spec 08, question 7) : elle démarre, sans avertissement.
  test.each(["test", " test "])(
    "accepts the example key in the test suite, NODE_ENV=%p, without a warning",
    (nodeEnv) => {
      const consoleWarn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        expect(
          loadConfig({ ...baseEnvironment, NODE_ENV: nodeEnv })
            .keyEncryptionKey,
        ).toBe(baseEnvironment.KEY_ENCRYPTION_KEY);
        const warning = consoleWarn.mock.calls
          .map(([first]) => String(first))
          .find((line) => line.includes("KEY_ENCRYPTION_KEY"));
        expect(warning).toBeUndefined();
      } finally {
        consoleWarn.mockRestore();
      }
    },
  );

  // Une clé générée démarre partout, la suite de tests comprise.
  test.each(["production", "development", undefined, "test"])(
    "accepts a generated key when NODE_ENV is %p",
    (nodeEnv) => {
      const generated = randomBytes(32).toString("base64");
      expect(
        loadConfig({
          ...baseEnvironment,
          NODE_ENV: nodeEnv,
          KEY_ENCRYPTION_KEY: generated,
        }).keyEncryptionKey,
      ).toBe(generated);
    },
  );

  // Escouade (#179) : une clé absente refusait déjà le démarrage, en anglais ; le texte est celui de
  // la spec, sous production comme dans la suite de tests.
  test.each([
    ["absent", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("refuses a missing key (%s) with the spec's text", (_label, key) => {
    for (const nodeEnv of ["production", "test", undefined]) {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          NODE_ENV: nodeEnv,
          KEY_ENCRYPTION_KEY: key,
        }),
      ).toThrow(MISSING_KEY_MESSAGE);
    }
  });

  test("the refusal of a missing key is the spec's text", () => {
    expect(MISSING_KEY_MESSAGE).toBe(
      "KEY_ENCRYPTION_KEY manque : c'est la clé qui chiffre le coffre d'Escouade. Générez-la avec openssl rand -base64 32, écrivez-la dans .env et gardez-en une copie hors de la machine : sans elle, le coffre est illisible.",
    );
  });

  test("enables Google authentication when its complete deployment contract is present", () => {
    const config = loadConfig({
      ...baseEnvironment,
      GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
      GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
      BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
      BETTER_AUTH_URL: "http://localhost:3001",
      INITIAL_ADMIN_EMAILS: "admin@openbot.test, owner@openbot.test",
    });

    expect(config.auth).toEqual({
      baseUrl: "http://localhost:3001",
      secret: "a-long-enough-local-development-auth-secret",
      google: {
        clientId: "google-client-id",
        clientSecret: "google-client-secret",
      },
      trustedOrigins: [
        "http://127.0.0.1:3010",
        "http://[::1]:3010",
        "http://localhost:3010",
      ],
      initialAdminEmails: ["admin@openbot.test", "owner@openbot.test"],
      // Nothing set, so no opinion and everybody is admitted: the shape a deployment that has not
      // heard of SIGNIN_ALLOWED_EMAIL_DOMAINS has, which is every deployment running today.
      allowedEmailDomains: [],
      // Escouade (#633) : pas de liste d'adresses non plus, donc rien ne change.
      allowedEmails: [],
    });
  });

  test("names domains the way somebody writes them", () => {
    const config = loadConfig({
      ...baseEnvironment,
      SIGNIN_ALLOWED_EMAIL_DOMAINS: " @Example.COM. , ,  foo.TEST ",
    });

    expect(config.auth?.allowedEmailDomains).toEqual([
      "example.com",
      "foo.test",
    ]);
  });

  // A non-empty list that names nothing refuses every sign-in, and `commaSeparated` drops blanks
  // before this normalisation rather than after it, so these three survive it.
  test.each(["@", ".", "@."])(
    "refuses to start when the domain list is just %p",
    (value) => {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          SIGNIN_ALLOWED_EMAIL_DOMAINS: value,
        }),
      ).toThrow("names no domain");
    },
  );

  // The list is checked against an address the signing-in tenant writes for itself, so under
  // `common` it refuses the honest and admits the rest. Refused because the operator DID say what
  // they wanted; the warning case below is the one that has said nothing.
  test("refuses a domain list combined with the multi-tenant Entra default", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        MICROSOFT_OAUTH_CLIENT_ID: "microsoft-client-id",
        MICROSOFT_OAUTH_CLIENT_SECRET: "a-long-enough-microsoft-client-secret",
        SIGNIN_ALLOWED_EMAIL_DOMAINS: "example.com",
      }),
    ).toThrow("names no directory");
  });

  /*
   * THE AUDIENCES A LITERAL "common" CHECK WALKS PAST. Microsoft describes `organizations` as
   * admitting any work or school account in any directory, so a domain list is exactly as
   * unenforceable there as under `common`, and `consumers` is every personal account. A check
   * written against one spelling is a check that refuses the careless and admits the specific.
   */
  test.each(["organizations", "consumers", "Common", "  COMMON  "])(
    "refuses a domain list against the non-directory audience %p",
    (tenantId) => {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          MICROSOFT_OAUTH_CLIENT_ID: "microsoft-client-id",
          MICROSOFT_OAUTH_CLIENT_SECRET:
            "a-long-enough-microsoft-client-secret",
          MICROSOFT_OAUTH_TENANT_ID: tenantId,
          SIGNIN_ALLOWED_EMAIL_DOMAINS: "example.com",
        }),
      ).toThrow("names no directory");
    },
  );

  test("accepts the same list against a named directory", () => {
    const config = loadConfig({
      ...baseEnvironment,
      MICROSOFT_OAUTH_CLIENT_ID: "microsoft-client-id",
      MICROSOFT_OAUTH_CLIENT_SECRET: "a-long-enough-microsoft-client-secret",
      MICROSOFT_OAUTH_TENANT_ID: "9188040d-6c67-4c5b-b112-36a304b66dad",
      SIGNIN_ALLOWED_EMAIL_DOMAINS: "example.com",
    });

    expect(config.auth?.allowedEmailDomains).toEqual(["example.com"]);
  });

  /*
   * Escouade (#633, spec 17, question 17) : la liste d'adresses admises à la connexion. Chaque
   * réglage qui ne peut pas tenir est refusé au démarrage, et les messages ne citent aucune adresse.
   */
  describe("Escouade (#633) : SIGNIN_ALLOWED_EMAILS", () => {
    test("absente ou vide, aucune liste : rien ne change", () => {
      for (const value of [undefined, "", " , , "]) {
        const config = loadConfig({
          ...baseEnvironment,
          SIGNIN_ALLOWED_EMAILS: value,
        });
        expect(config.auth?.allowedEmails).toEqual([]);
      }
    });

    test("les adresses sont lues comme on les écrit, ramenées à une écriture, sans doublon", () => {
      const config = loadConfig({
        ...baseEnvironment,
        SIGNIN_ALLOWED_EMAIL_DOMAINS: "openbot.test, finances.test",
        SIGNIN_ALLOWED_EMAILS:
          " Admin@OpenBot.test , alice@Finances.TEST., , alice@finances.test ",
      });
      expect(config.auth?.allowedEmails).toEqual([
        "admin@openbot.test",
        "alice@finances.test",
      ]);
    });

    test.each([
      "finances.test",
      "admin@openbot.test, alice",
      "admin@openbot.test, @finances.test",
      "admin@openbot.test, a@b@finances.test",
    ])(
      "refuse de démarrer avec une entrée qui n'est pas une adresse : %p",
      (value) => {
        let message = "";
        try {
          loadConfig({ ...baseEnvironment, SIGNIN_ALLOWED_EMAILS: value });
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message).toContain("is not an email address");
        expect(message).not.toContain("admin@openbot.test");
      },
    );

    test("refuse de démarrer quand un administrateur de INITIAL_ADMIN_EMAILS n'est pas dans la liste", () => {
      let message = "";
      try {
        loadConfig({
          ...baseEnvironment,
          INITIAL_ADMIN_EMAILS: "admin@openbot.test, chef@openbot.test",
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test, alice@openbot.test",
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(
        "INITIAL_ADMIN_EMAILS entry 2 is not in SIGNIN_ALLOWED_EMAILS",
      );
      expect(message).not.toContain("chef@openbot.test");
    });

    test("refuse de démarrer quand une adresse de la liste est hors des domaines admis", () => {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          SIGNIN_ALLOWED_EMAIL_DOMAINS: "openbot.test",
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test, alice@ailleurs.test",
        }),
      ).toThrow(
        "SIGNIN_ALLOWED_EMAILS entry 2 is at a domain SIGNIN_ALLOWED_EMAIL_DOMAINS does not admit",
      );
    });

    /*
     * Le rang est celui de l'entrée telle que l'exploitant l'a écrite : un doublon placé avant
     * l'entrée fautive, qui ne diffère que par la casse, ne décale pas le compte.
     */
    test("donne le rang écrit d'une adresse hors des domaines, après un doublon", () => {
      let message = "";
      try {
        loadConfig({
          ...baseEnvironment,
          SIGNIN_ALLOWED_EMAIL_DOMAINS: "openbot.test",
          SIGNIN_ALLOWED_EMAILS:
            "admin@openbot.test, Admin@OpenBot.test, zoe@ailleurs.test",
        });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(
        "SIGNIN_ALLOWED_EMAILS entry 3 is at a domain SIGNIN_ALLOWED_EMAIL_DOMAINS does not admit",
      );
      expect(message).not.toContain("zoe@ailleurs.test");
    });

    /*
     * Une entrée vide ne se garde pas, mais elle compte dans le rang : c'est celui qu'on trouve en
     * comptant les virgules de la variable.
     */
    test("compte les entrées vides dans le rang des messages", () => {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test,,pas-une-adresse",
        }),
      ).toThrow("SIGNIN_ALLOWED_EMAILS entry 3 is not an email address");
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          SIGNIN_ALLOWED_EMAIL_DOMAINS: "openbot.test",
          SIGNIN_ALLOWED_EMAILS: " , admin@openbot.test, zoe@ailleurs.test",
        }),
      ).toThrow(
        "SIGNIN_ALLOWED_EMAILS entry 3 is at a domain SIGNIN_ALLOWED_EMAIL_DOMAINS does not admit",
      );
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          INITIAL_ADMIN_EMAILS: "admin@openbot.test, , chef@openbot.test",
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test",
        }),
      ).toThrow("INITIAL_ADMIN_EMAILS entry 3 is not in SIGNIN_ALLOWED_EMAILS");
    });

    test.each(["common", "organizations", "consumers", " Common "])(
      "refuse de démarrer avec le locataire Microsoft %p, qui ne nomme aucun annuaire",
      (tenantId) => {
        expect(() =>
          loadConfig({
            ...baseEnvironment,
            MICROSOFT_OAUTH_CLIENT_ID: "microsoft-client-id",
            MICROSOFT_OAUTH_CLIENT_SECRET:
              "a-long-enough-microsoft-client-secret",
            MICROSOFT_OAUTH_TENANT_ID: tenantId,
            SIGNIN_ALLOWED_EMAILS: "admin@openbot.test",
          }),
        ).toThrow("names no directory");
      },
    );

    test("accepte la liste avec un annuaire nommé", () => {
      const config = loadConfig({
        ...baseEnvironment,
        MICROSOFT_OAUTH_CLIENT_ID: "microsoft-client-id",
        MICROSOFT_OAUTH_CLIENT_SECRET: "a-long-enough-microsoft-client-secret",
        MICROSOFT_OAUTH_TENANT_ID: "9188040d-6c67-4c5b-b112-36a304b66dad",
        SIGNIN_ALLOWED_EMAILS: "admin@openbot.test",
      });
      expect(config.auth?.allowedEmails).toEqual(["admin@openbot.test"]);
    });

    test("refuse de démarrer en mode organisation, où la liste de cette instance n'est pas lue", () => {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          OPENBOT_ORGANIZATION_AUTH_URL: "https://openbot.company.example",
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test",
        }),
      ).toThrow("OPENBOT_ORGANIZATION_AUTH_URL hands sign-in");
      // La forme ordinaire du mode organisation : aucun fournisseur local, donc pas de `auth`.
      expect(() =>
        loadConfig({
          ...withoutSignIn,
          OPENBOT_ORGANIZATION_AUTH_URL: "https://openbot.company.example",
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test",
        }),
      ).toThrow("OPENBOT_ORGANIZATION_AUTH_URL hands sign-in");
      // Sans liste, le mode organisation démarre comme avant.
      expect(
        loadConfig({
          ...baseEnvironment,
          OPENBOT_ORGANIZATION_AUTH_URL: "https://openbot.company.example",
        }).organizationAuthUrl,
      ).toBe("https://openbot.company.example");
    });

    test("refuse de démarrer sans fournisseur d'identité, où personne ne se connecte", () => {
      expect(() =>
        loadConfig({
          ...withoutSignIn,
          OPENBOT_SINGLE_USER: "true",
          SIGNIN_ALLOWED_EMAILS: "admin@openbot.test",
        }),
      ).toThrow("no identity provider is");
      // Sans liste, le mode à une personne démarre comme avant.
      expect(
        loadConfig({ ...withoutSignIn, OPENBOT_SINGLE_USER: "true" })
          .singleUser,
      ).toBe(true);
    });
  });

  /**
   * Sign-in with more than one identity provider.
   *
   * A company mid-migration has some people on Entra and some still on Okta, so more than one at a
   * time is the normal shape rather than a corner. These assert the shape the sign-in screen reads
   * and every arrangement that cannot work refusing at start-up, which is the only moment a
   * misconfiguration is cheap to find.
   */
  const SESSION = {
    BETTER_AUTH_SECRET: "a-long-enough-local-development-auth-secret",
    BETTER_AUTH_URL: "http://localhost:3001",
    INITIAL_ADMIN_EMAILS: "admin@openbot.test",
  };

  /** What a deployment with no provider has to say before it is allowed to come up. */
  const OPEN = { OPENBOT_SINGLE_USER: "true" };

  test("enables Microsoft, and admits any account until told a directory", () => {
    const config = loadConfig({
      ...withoutSignIn,
      ...SESSION,
      MICROSOFT_OAUTH_CLIENT_ID: "entra-client-id",
      MICROSOFT_OAUTH_CLIENT_SECRET: "entra-client-secret",
    });

    // `common` is Microsoft's own default and admits personal accounts as well as work ones. A
    // deployment that means "our staff" has to say so with a directory GUID.
    expect(config.auth?.microsoft).toEqual({
      clientId: "entra-client-id",
      clientSecret: "entra-client-secret",
      tenantId: "common",
      apiScope: "api://entra-client-id/.default",
      // No app may call OpenBot with a person's token until one is named.
      allowedClients: [],
    });
    expect(configuredAuthProviders(config.auth)).toEqual(["microsoft"]);
  });

  test("takes the apps that may call with a person's Entra token by client id, and refuses anything else", () => {
    const entra = {
      ...withoutSignIn,
      ...SESSION,
      MICROSOFT_OAUTH_CLIENT_ID: "entra-client-id",
      MICROSOFT_OAUTH_CLIENT_SECRET: "entra-client-secret",
      MICROSOFT_OAUTH_TENANT_ID: "8f2c1e40-0000-0000-0000-000000000000",
    };
    // Compared as Entra writes `azp`, lower case, whatever case the portal was copied in.
    expect(
      loadConfig({
        ...entra,
        MICROSOFT_OAUTH_ALLOWED_CLIENTS:
          "6E74172B-BE56-4843-9FF4-E66A39BB12E3, 1b4f7c2d-0000-4000-8000-000000000001",
      }).auth?.microsoft?.allowedClients,
    ).toEqual([
      "6e74172b-be56-4843-9ff4-e66a39bb12e3",
      "1b4f7c2d-0000-4000-8000-000000000001",
    ]);
    // The app's API URI is the likely paste, and no token's `azp` is ever one.
    expect(() =>
      loadConfig({
        ...entra,
        MICROSOFT_OAUTH_ALLOWED_CLIENTS: "api://hr-portal",
      }),
    ).toThrow("MICROSOFT_OAUTH_ALLOWED_CLIENTS names `api://hr-portal`");
  });

  test("narrows Microsoft to one directory when given a tenant", () => {
    const config = loadConfig({
      ...withoutSignIn,
      ...SESSION,
      MICROSOFT_OAUTH_CLIENT_ID: "entra-client-id",
      MICROSOFT_OAUTH_CLIENT_SECRET: "entra-client-secret",
      MICROSOFT_OAUTH_TENANT_ID: "8f2c1e40-0000-0000-0000-000000000000",
    });

    expect(config.auth?.microsoft?.tenantId).toBe(
      "8f2c1e40-0000-0000-0000-000000000000",
    );
  });

  test("enables Okta against its issuer", () => {
    const config = loadConfig({
      ...withoutSignIn,
      ...SESSION,
      OKTA_OAUTH_CLIENT_ID: "okta-client-id",
      OKTA_OAUTH_CLIENT_SECRET: "okta-client-secret",
      OKTA_OAUTH_ISSUER: "https://example.okta.com/oauth2/default",
    });

    expect(config.auth?.okta).toEqual({
      clientId: "okta-client-id",
      clientSecret: "okta-client-secret",
      issuer: "https://example.okta.com/oauth2/default",
    });
  });

  test("refuses Okta without an issuer, which names no particular Okta", () => {
    expect(() =>
      loadConfig({
        ...withoutSignIn,
        ...SESSION,
        OKTA_OAUTH_CLIENT_ID: "okta-client-id",
        OKTA_OAUTH_CLIENT_SECRET: "okta-client-secret",
      }),
    ).toThrow("OKTA_OAUTH_ISSUER");
  });

  test("refuses an Okta issuer with no credentials behind it", () => {
    expect(() =>
      loadConfig({
        ...withoutSignIn,
        ...SESSION,
        OKTA_OAUTH_ISSUER: "https://example.okta.com/oauth2/default",
      }),
    ).toThrow("OKTA_OAUTH_CLIENT_ID");
  });

  test("carries all three at once, in a fixed order", () => {
    const config = loadConfig({
      ...withoutSignIn,
      ...SESSION,
      GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
      GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
      MICROSOFT_OAUTH_CLIENT_ID: "entra-client-id",
      MICROSOFT_OAUTH_CLIENT_SECRET: "entra-client-secret",
      OKTA_OAUTH_CLIENT_ID: "okta-client-id",
      OKTA_OAUTH_CLIENT_SECRET: "okta-client-secret",
      OKTA_OAUTH_ISSUER: "https://example.okta.com/oauth2/default",
    });

    // The order the buttons appear in, fixed here so it cannot change with how a .env was written.
    expect(configuredAuthProviders(config.auth)).toEqual([
      "google",
      "microsoft",
      "okta",
    ]);
  });

  /**
   * Somebody has to be an administrator.
   *
   * The role is written from this list and no route anywhere changes one, so a deployment that
   * configures sign-in without it admits everybody as a plain user and can never promote anyone.
   * Start-up is the only cheap moment to notice.
   */
  test("refuses sign-in with nobody named as an administrator", () => {
    const { INITIAL_ADMIN_EMAILS: _none, ...withoutAdmins } = baseEnvironment;

    expect(() => loadConfig(withoutAdmins)).toThrow("INITIAL_ADMIN_EMAILS");
  });

  test("asks for no administrator when nothing signs anybody in", () => {
    // One administrator either way, and no list to write. Requiring one here as well would mean a
    // deployment had to name an administrator for a mode that has exactly one.
    expect(() => loadConfig({ ...withoutSignIn, ...OPEN })).not.toThrow();
  });

  test("refuses to start with no provider and nothing saying that was meant", () => {
    // The whole of the sign-in story in one line. This used to come up open, and `NODE_ENV` was the
    // only thing standing between a bare-VM deployment and serving every visitor as an
    // administrator, which is unset by default on exactly that deployment.
    expect(() => loadConfig(withoutSignIn)).toThrow(
      "Aucun fournisseur d'identité n'est configuré",
    );
  });

  // One administrator and no sign-in is a thing you run where only you can reach it. NOT gated on
  // NODE_ENV: the image and the chart both set it to production for every deployment, the local
  // trial included, so it says nothing about who can reach this.
  test.each([
    ["a public URL", { OPENBOT_PUBLIC_URL: "https://openbot.example.com" }],
    ["an app URL", { OPENBOT_APP_URL: "https://openbot.example.com" }],
    ["a trusted origin", { TRUSTED_ORIGINS: "https://openbot.example.com" }],
    [
      "one published origin among loopback ones",
      { TRUSTED_ORIGINS: "http://localhost:3010,https://openbot.example.com" },
    ],
    ["an address that is not a URL at all", { OPENBOT_PUBLIC_URL: "openbot" }],
    [
      "a public URL missing its scheme",
      { OPENBOT_PUBLIC_URL: "example.com:3010" },
    ],
    ["an app URL missing its scheme", { OPENBOT_APP_URL: "example.com:3010" }],
    [
      "a trusted origin missing its scheme",
      { TRUSTED_ORIGINS: "http://localhost:3010,example.com:3010" },
    ],
  ])("refuses no sign-in combined with %s", (_label, published) => {
    expect(() =>
      loadConfig({ ...withoutSignIn, ...OPEN, ...published }),
    ).toThrow("OPENBOT_SINGLE_USER");
  });

  /*
   * THE DEPLOYMENTS THE FLAG EXISTS FOR, WHICH ARE NOT LOOPBACK. A home server, a Tailnet, a VPN
   * address, an mDNS name: none of these is a stranger's to reach, and refusing them would refuse
   * this feature's own audience. They are allowed and warned about, not refused.
   */
  test.each([
    ["a home LAN address", { OPENBOT_PUBLIC_URL: "http://192.168.1.10:3001" }],
    ["a 10/8 address", { OPENBOT_PUBLIC_URL: "http://10.0.0.5:3001" }],
    ["a 172.16/12 address", { OPENBOT_PUBLIC_URL: "http://172.20.1.4:3001" }],
    ["a Tailscale address", { OPENBOT_PUBLIC_URL: "http://100.101.102.103" }],
    ["a unique-local IPv6 address", { OPENBOT_PUBLIC_URL: "http://[fd00::1]" }],
    ["an mDNS name", { TRUSTED_ORIGINS: "http://openbot.local:3010" }],
    ["a single-label LAN name", { TRUSTED_ORIGINS: "http://nas:3010" }],
  ])("still runs with no sign-in on %s", (_label, reachable) => {
    expect(() =>
      loadConfig({ ...withoutSignIn, ...OPEN, ...reachable }),
    ).not.toThrow();
  });

  // 172.32 is outside 172.16/12, and 100.128 is outside 100.64/10. The near miss is the case a
  // hand-written range check gets wrong, so both are pinned as refused.
  test.each([
    ["just outside 172.16/12", { OPENBOT_PUBLIC_URL: "http://172.32.0.1" }],
    ["just outside 100.64/10", { OPENBOT_PUBLIC_URL: "http://100.128.0.1" }],
  ])("refuses no sign-in on %s", (_label, published) => {
    expect(() =>
      loadConfig({ ...withoutSignIn, ...OPEN, ...published }),
    ).toThrow("OPENBOT_SINGLE_USER");
  });

  // A name that merely starts with 127. is a public name, not loopback. Only a whole 127.x.x.x
  // address is.
  test.each([
    [
      "a public name starting 127.",
      { OPENBOT_PUBLIC_URL: "https://127.example.com" },
    ],
    [
      "a wildcard DNS name that starts 127.",
      { TRUSTED_ORIGINS: "https://127.0.0.1.nip.io" },
    ],
  ])("refuses no sign-in on %s", (_label, published) => {
    expect(() =>
      loadConfig({ ...withoutSignIn, ...OPEN, ...published }),
    ).toThrow("OPENBOT_SINGLE_USER");
  });

  // The local workflow the flag exists for, and the two addresses the quick start hands out.
  test.each([
    {},
    { TRUSTED_ORIGINS: "http://localhost:3010" },
    { TRUSTED_ORIGINS: "http://127.0.0.1:3010,http://[::1]:3010" },
    { OPENBOT_PUBLIC_URL: "http://127.0.0.1:3001" },
    // The chart and the image both set this for every install; it must decide nothing. A real key
    // comes with it because the gate beside this one refuses the example key under production, and
    // this case is about sign-in rather than about that.
    {
      NODE_ENV: "production",
      KEY_ENCRYPTION_KEY: productionEnvironment.KEY_ENCRYPTION_KEY,
      TRUSTED_ORIGINS: "http://localhost:3010",
    },
  ])("still runs with no sign-in on loopback: %j", (loopback) => {
    expect(() =>
      loadConfig({ ...withoutSignIn, ...OPEN, ...loopback }),
    ).not.toThrow();
  });

  test("is off, and lists nothing, when no provider is configured", () => {
    const config = loadConfig({ ...withoutSignIn, ...OPEN });

    expect(config.auth).toBeUndefined();
    expect(configuredAuthProviders(config.auth)).toEqual([]);
  });

  test("refuses a session secret with no provider to use it", () => {
    expect(() => loadConfig({ ...withoutSignIn, ...SESSION })).toThrow(
      "aucun fournisseur d'identité",
    );
  });

  test("rejects incomplete Google authentication deployment settings", () => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
        GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
        BETTER_AUTH_SECRET: "",
        BETTER_AUTH_URL: "http://localhost:3001",
      }),
    ).toThrow("BETTER_AUTH_SECRET manque");
  });

  // A turn that is ended is a turn somebody loses, so an unset variable leaves every stream alone
  // rather than acquiring a timeout the deployment never asked for. `.env.example` ships a value.
  test("leaves the stall watchdog off when nothing is configured", () => {
    expect(loadConfig(baseEnvironment).agentStallTimeoutMs).toBe(0);
  });

  test("le silence du modèle intégré a sa propre limite, désactivable", () => {
    const lire = (valeur?: string) =>
      loadConfig({
        ...baseEnvironment,
        AGENT_STALL_TIMEOUT_MS: "5678",
        MODEL_STALL_TIMEOUT_MS: valeur,
      }).modelStallTimeoutMs;
    expect(lire()).toBe(60_000);
    expect(lire(" ")).toBe(60_000);
    expect(lire("1200")).toBe(1200);
    expect(lire("0")).toBe(0);
    for (const valeur of ["-1", "1.5", "non", "2147483648"])
      expect(() => lire(valeur)).toThrow("MODEL_STALL_TIMEOUT_MS");
  });

  test("la durée cumulée reste facultative et indépendante du silence", () => {
    const lire = (valeur?: string) =>
      loadConfig({
        ...baseEnvironment,
        MODEL_STALL_TIMEOUT_MS: "0",
        MODEL_TURN_TIMEOUT_MS: valeur,
      }).modelTurnTimeoutMs;
    expect(lire()).toBe(0);
    expect(lire(" ")).toBe(0);
    expect(lire("90000")).toBe(90_000);
    expect(lire("0")).toBe(0);
    for (const valeur of ["-1", "1.5", "non", "2147483648"])
      expect(() => lire(valeur)).toThrow("MODEL_TURN_TIMEOUT_MS");
  });

  test("le délai des consultations est facultatif et indépendant du modèle", () => {
    const lire = (valeur?: string) =>
      loadConfig({
        ...baseEnvironment,
        MODEL_TURN_TIMEOUT_MS: "456",
        CONSULTATION_TURN_TIMEOUT_MS: valeur,
      }).consultationTurnTimeoutMs;
    expect(lire()).toBe(0);
    expect(lire(" ")).toBe(0);
    expect(lire("0")).toBe(0);
    expect(lire("123")).toBe(123);
    for (const valeur of ["-1", "1.5", "non", "2147483648"])
      expect(() => lire(valeur)).toThrow("CONSULTATION_TURN_TIMEOUT_MS");
  });

  test("takes a timeout in milliseconds, and zero as switching it off", () => {
    expect(
      loadConfig({ ...baseEnvironment, AGENT_STALL_TIMEOUT_MS: "120000" })
        .agentStallTimeoutMs,
    ).toBe(120_000);
    expect(
      loadConfig({ ...baseEnvironment, AGENT_STALL_TIMEOUT_MS: "0" })
        .agentStallTimeoutMs,
    ).toBe(0);
  });

  // Refused rather than defaulted, for the same reason a malformed policy is: an operator who meant
  // to write a boundary and mistyped it would otherwise get a deployment enforcing something else.
  test.each(["two minutes", "-1", "1.5"])(
    "refuses to start on AGENT_STALL_TIMEOUT_MS=%p",
    (value) => {
      expect(() =>
        loadConfig({ ...baseEnvironment, AGENT_STALL_TIMEOUT_MS: value }),
      ).toThrow("AGENT_STALL_TIMEOUT_MS");
    },
  );

  /*
   * AND THE EMPTY STRING IS NOT ONE OF THEM, which is why it is not a row of the list above.
   *
   * It rode along in that `test.each` behind an `if` that returned early, so the generated case was
   * named "refuses to start on AGENT_STALL_TIMEOUT_MS=\"\"" over a body asserting that it STARTS.
   * A reader picking a failure out of a run would have been told the opposite of what was checked,
   * and either half could have been changed to agree with the other — a config that began refusing
   * an empty value would have gone on passing under a name that said it should.
   *
   * OFF RATHER THAN REFUSED IS THE BEHAVIOUR, and it is the same one `PORT` has for the same
   * reason: `optional` trims and coerces empty to undefined, so an unset variable declared in a
   * compose file or left as `AGENT_STALL_TIMEOUT_MS=` in a `.env` arrives here as absent, which it
   * is. Refusing it would fail a deployment for writing down the default.
   */
  test("reads an empty AGENT_STALL_TIMEOUT_MS as the absent one, and starts", () => {
    expect(
      loadConfig({ ...baseEnvironment, AGENT_STALL_TIMEOUT_MS: "" })
        .agentStallTimeoutMs,
    ).toBe(0);
    expect(
      loadConfig({ ...baseEnvironment, AGENT_STALL_TIMEOUT_MS: "   " })
        .agentStallTimeoutMs,
    ).toBe(0);
  });

  test("listens on 3001 when neither PORT nor SERVER_PORT is set", () => {
    expect(loadConfig(baseEnvironment).port).toBe(3001);
  });

  test("moves the server by either name", () => {
    expect(loadConfig({ ...baseEnvironment, PORT: "3005" }).port).toBe(3005);
    expect(loadConfig({ ...baseEnvironment, SERVER_PORT: "3005" }).port).toBe(
      3005,
    );
    expect(
      loadConfig({ ...baseEnvironment, PORT: " 3005 ", SERVER_PORT: "3005" })
        .port,
    ).toBe(3005);
  });

  /*
   * An unset variable declared in a compose file, or left as `PORT=` in a `.env`, arrives as an
   * empty string rather than as absent. `process.env.PORT ?? process.env.SERVER_PORT` saw the empty
   * string and never reached the second name, and `Number.parseInt("")` handed `Bun.serve` a NaN,
   * which it answers by binding an ephemeral port nobody asked for.
   */
  test("reads SERVER_PORT when PORT is declared but empty, and the other way round", () => {
    expect(
      loadConfig({ ...baseEnvironment, PORT: "", SERVER_PORT: "3005" }).port,
    ).toBe(3005);
    expect(
      loadConfig({ ...baseEnvironment, PORT: "3005", SERVER_PORT: "" }).port,
    ).toBe(3005);
    expect(
      loadConfig({ ...baseEnvironment, PORT: "", SERVER_PORT: "" }).port,
    ).toBe(3001);
  });

  test("refuses to start when PORT and SERVER_PORT disagree", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, PORT: "3001", SERVER_PORT: "3005" }),
    ).toThrow("PORT (3001) and SERVER_PORT (3005) disagree");
  });

  // `Number.parseInt("30o1")` is 30, and the server used to come up there. Refused instead, the way
  // a mistyped cap is: a port has to fail at start-up, where somebody is looking.
  test.each(["30o1", "three", "0", "65536", "1.5", "-1"])(
    "refuses to start on PORT=%p",
    (value) => {
      expect(() => loadConfig({ ...baseEnvironment, PORT: value })).toThrow(
        "PORT must be a whole number between 1 and 65535",
      );
      expect(() =>
        loadConfig({ ...baseEnvironment, SERVER_PORT: value }),
      ).toThrow("SERVER_PORT must be a whole number between 1 and 65535");
    },
  );

  test("configures Docker as the per-Bot computer provider", () => {
    const config = loadConfig({
      ...baseEnvironment,
      COMPUTER_SUPERVISOR_URL: "http://localhost:4000",
      SUPERVISOR_TOKEN: "supervisor-token",
      COMPUTER_TOKEN: "computer-token",
    });

    expect(config.computer?.provider).toBe("docker");
    expect(config.computer).toEqual({
      provider: "docker",
      baseUrl: "http://localhost:4000",
      supervisorToken: "supervisor-token",
      token: "computer-token",
      allowPrivateHosts: false,
    });
  });

  test("configures one shared computer", () => {
    const config = loadConfig({
      ...baseEnvironment,
      AGENT_COMPUTER_URL: "http://localhost:4100",
      OPENBOT_SHARED_COMPUTER: "true",
      COMPUTER_TOKEN: "computer-token",
    });

    expect(config.computer?.provider).toBe("shared");
    expect(config.computer).toEqual({
      provider: "shared",
      baseUrl: "http://localhost:4100",
      token: "computer-token",
      allowPrivateHosts: false,
    });
  });

  test("leaves computers off when no provider address is configured", () => {
    expect(loadConfig(baseEnvironment).computer).toBeUndefined();
  });

  // `.env.example` used to ship AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true, and copying that file is the
  // ordinary way a deployment gets its environment. So the way a hosted deployment ends up reaching
  // its own network is not forgetting to set something, it is inheriting something. Refused in
  // production for the same reason the example encryption key is: convenient locally, and an opening
  // anywhere else.
  test("refuses to start when a production deployment allows private hosts", () => {
    expect(() =>
      loadConfig({
        ...productionEnvironment,
        AGENT_COMPUTER_URL: "http://localhost:4100",
        AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: "true",
      }),
    ).toThrow("AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS");
  });

  // Both sides of the comparison come out of the same env file, and the switch is read through
  // `optional`, which trims. Comparing NODE_ENV raw would mean a trailing space typed into that file
  // slipped past the refusal while the switch beside it still counted as set.
  test("refuses a production deployment whose NODE_ENV carries whitespace", () => {
    expect(() =>
      loadConfig({
        ...productionEnvironment,
        NODE_ENV: "production ",
        AGENT_COMPUTER_URL: "http://localhost:4100",
        AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: "true",
      }),
    ).toThrow("AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS");
  });

  // The refusal has to name the way out, because the person reading it at boot is looking at a file
  // they copied and does not necessarily know which line is the problem.
  test("says to remove the line, and that it is local only", () => {
    const attempt = () =>
      loadConfig({
        ...productionEnvironment,
        AGENT_COMPUTER_URL: "http://localhost:4100",
        AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: "true",
      });

    expect(attempt).toThrow("local development only");
    expect(attempt).toThrow("Remove it");
  });

  // The half of the matrix that was always right and has to stay right: absent means off, including
  // in the environment where the new refusal lives.
  test("starts in production when nothing asked for private hosts", () => {
    const config = loadConfig({
      ...productionEnvironment,
      AGENT_COMPUTER_URL: "http://localhost:4100",
      OPENBOT_SHARED_COMPUTER: "true",
      COMPUTER_TOKEN: "computer-token",
    });

    expect(config.computer?.allowPrivateHosts).toBe(false);
  });

  // The local workflow is the reason the flag exists, so outside production it still does exactly
  // what it did. Warned about, because a laptop is where a deployment is configured and the warning
  // is the only chance to say this line does not travel.
  test.each(["development", undefined])(
    "warns and still allows private hosts under NODE_ENV=%p",
    (nodeEnv) => {
      const consoleWarn = spyOn(console, "warn").mockImplementation(() => {});

      try {
        const config = loadConfig({
          ...baseEnvironment,
          NODE_ENV: nodeEnv,
          // Escouade (#179) : hors de la suite de tests, la clé d'exemple refuse le démarrage.
          KEY_ENCRYPTION_KEY: productionEnvironment.KEY_ENCRYPTION_KEY,
          AGENT_COMPUTER_URL: "http://localhost:4100",
          OPENBOT_SHARED_COMPUTER: "true",
          AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: "true",
        });

        expect(config.computer?.allowPrivateHosts).toBe(true);
        // Searched rather than indexed: other gates may warn first.
        const warning = consoleWarn.mock.calls
          .map(([first]) => String(first))
          .find((line) => line.includes("AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS"));

        expect(warning).toBeDefined();
        expect(warning).toContain("local development only");
        expect(warning).toContain("Remove it before deploying");
      } finally {
        consoleWarn.mockRestore();
      }
    },
  );

  // The refusal above only helps a deployment that reads it. The reason there was anything to refuse
  // is that the file everybody copies arrived with the switch on, so the file is worth asserting
  // about directly: a live line here is the regression, whatever the code does afterwards.
  test("the shipped example does not turn private hosts on", () => {
    const example = readFileSync(
      new URL("../../.env.example", import.meta.url),
      "utf8",
    );

    // Commented-out mentions are wanted — that is how the switch stays discoverable for a laptop.
    const live = example
      .split("\n")
      .filter((line) =>
        /^\s*AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS\s*=/.test(line),
      );

    expect(live).toEqual([]);
  });

  // Anything that is not the exact opt-in is not an opt-in, so it is not the thing being refused
  // either. A deployment that wrote something else has private hosts off and starts.
  test.each(["false", "1", "yes", ""])(
    "starts in production on AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=%p",
    (value) => {
      const config = loadConfig({
        ...productionEnvironment,
        AGENT_COMPUTER_URL: "http://localhost:4100",
        OPENBOT_SHARED_COMPUTER: "true",
        AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS: value,
      });

      expect(config.computer?.allowPrivateHosts).toBe(false);
    },
  );

  test.each([
    ["Docker", "COMPUTER_SUPERVISOR_URL"],
    ["shared", "AGENT_COMPUTER_URL"],
  ] as const)("refuses an invalid %s computer provider URL", (_, urlName) => {
    expect(() =>
      loadConfig({
        ...baseEnvironment,
        [urlName]: "not a URL",
      }),
    ).toThrow(`${urlName} n'est pas une adresse valide`);
  });
});

describe("accessibility", () => {
  test("is on when nothing is set", () => {
    expect(loadConfig(baseEnvironment).accessibility).toBe(true);
  });

  test.each(["true", "1"])(
    "is off on OPENBOT_ACCESSIBILITY_DISABLED=%p",
    (value) => {
      expect(
        loadConfig({
          ...baseEnvironment,
          OPENBOT_ACCESSIBILITY_DISABLED: value,
        }).accessibility,
      ).toBe(false);
    },
  );

  // Anything else is not a way of saying off. A deployment that typed something
  // else has not opted out, and silently treating it as opt-out would be a
  // setting that appears to work and does not.
  test.each(["false", "no", "", "yes"])(
    "stays on for OPENBOT_ACCESSIBILITY_DISABLED=%p",
    (value) => {
      expect(
        loadConfig({
          ...baseEnvironment,
          OPENBOT_ACCESSIBILITY_DISABLED: value,
        }).accessibility,
      ).toBe(true);
    },
  );
});

/**
 * Whether a Bot may answer with an interface it wrote itself.
 *
 * Same shape as accessibility above, and tested to the same bar for the same reason: the off switch
 * has a second reader. It is projected on /api/capabilities so the browser stops offering the tool
 * too, so a value that silently failed to mean "off" would leave Bots generating interfaces nothing
 * renders rather than merely leaving a capability on.
 */
// Escouade : fermées par défaut, et ouvertes par `true` seul. Une faute de frappe laisse fermé.
describe("generated interfaces", () => {
  test("are off when nothing is set", () => {
    expect(loadConfig(baseEnvironment).generativeUi).toBe(false);
  });

  test.each(["true", " true "])(
    "are on for OPENBOT_GENERATIVE_UI=%p",
    (value) => {
      expect(
        loadConfig({ ...baseEnvironment, OPENBOT_GENERATIVE_UI: value })
          .generativeUi,
      ).toBe(true);
    },
  );

  test.each(["false", "0", "no", "", "off", "yes", "TRUE", "True", "on", "1"])(
    "stay off for OPENBOT_GENERATIVE_UI=%p",
    (value) => {
      expect(
        loadConfig({ ...baseEnvironment, OPENBOT_GENERATIVE_UI: value })
          .generativeUi,
      ).toBe(false);
    },
  );

  // The old spelling was a disable switch. It must not still work, or a deployment that set it
  // would read as having made a choice it has not made under the new name.
  test("ignore the disable switch this replaced", () => {
    expect(
      loadConfig({
        ...baseEnvironment,
        OPENBOT_GENERATIVE_UI_DISABLED: "false",
      }).generativeUi,
    ).toBe(false);
    expect(
      loadConfig({
        ...baseEnvironment,
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_DISABLED: "true",
      }).generativeUi,
    ).toBe(true);
  });
});

/*
 * Escouade (#490) : l'interface écrite en HTML a son propre interrupteur. Son cadre charge ce que le
 * modèle a écrit (CDN, images, `fetch`, navigation) : elle ne s'ouvre pas avec les interfaces A2UI,
 * et seulement par deux `true`.
 */
describe("interfaces générées en HTML (#490)", () => {
  const html = (environment: Record<string, string>) =>
    loadConfig({ ...baseEnvironment, ...environment }).generativeHtml;

  test("fermées quand rien n'est écrit", () => {
    expect(loadConfig(baseEnvironment).generativeHtml).toBe(false);
  });

  test("ne s'ouvrent pas avec les interfaces A2UI", () => {
    expect(html({ OPENBOT_GENERATIVE_UI: "true" })).toBe(false);
    expect(
      loadConfig({ ...baseEnvironment, OPENBOT_GENERATIVE_UI: "true" })
        .generativeUi,
    ).toBe(true);
  });

  test("ne s'ouvrent pas sans les interfaces A2UI", () => {
    expect(html({ OPENBOT_GENERATIVE_UI_HTML: "true" })).toBe(false);
    expect(
      html({
        OPENBOT_GENERATIVE_UI: "false",
        OPENBOT_GENERATIVE_UI_HTML: "true",
      }),
    ).toBe(false);
  });

  test.each(["true", " true "])(
    "s'ouvrent par OPENBOT_GENERATIVE_UI_HTML=%p avec OPENBOT_GENERATIVE_UI=true",
    (value) => {
      expect(
        html({
          OPENBOT_GENERATIVE_UI: "true",
          OPENBOT_GENERATIVE_UI_HTML: value,
        }),
      ).toBe(true);
    },
  );

  test.each(["false", "0", "", "off", "yes", "TRUE", "True", "on", "1"])(
    "restent fermées pour OPENBOT_GENERATIVE_UI_HTML=%p",
    (value) => {
      expect(
        html({
          OPENBOT_GENERATIVE_UI: "true",
          OPENBOT_GENERATIVE_UI_HTML: value,
        }),
      ).toBe(false);
    },
  );
});

/*
 * Escouade (#1041) : les composants du banc d'essai (`custom_*`) dans les conversations. Leur cadre
 * charge ce que leur code demande, avec des arguments écrits par le modèle : fermés, et ouverts par
 * un `true` seul, quels que soient les interrupteurs des interfaces générées.
 */
describe("composants du banc d'essai dans les conversations (#1041)", () => {
  const composants = (environment: Record<string, string>) =>
    loadConfig({ ...baseEnvironment, ...environment }).sandboxedComponents;

  test("fermés quand rien n'est écrit", () => {
    expect(loadConfig(baseEnvironment).sandboxedComponents).toBe(false);
  });

  test("ne s'ouvrent pas avec les interfaces générées", () => {
    expect(
      composants({
        OPENBOT_GENERATIVE_UI: "true",
        OPENBOT_GENERATIVE_UI_HTML: "true",
      }),
    ).toBe(false);
  });

  test.each(["true", " true "])(
    "s'ouvrent par OPENBOT_SANDBOXED_COMPONENTS=%p, seuls",
    (value) => {
      expect(composants({ OPENBOT_SANDBOXED_COMPONENTS: value })).toBe(true);
      expect(
        loadConfig({
          ...baseEnvironment,
          OPENBOT_SANDBOXED_COMPONENTS: value,
        }).generativeHtml,
      ).toBe(false);
    },
  );

  test.each(["false", "0", "", "off", "yes", "TRUE", "True", "on", "1"])(
    "restent fermés pour OPENBOT_SANDBOXED_COMPONENTS=%p",
    (value) => {
      expect(composants({ OPENBOT_SANDBOXED_COMPONENTS: value })).toBe(false);
    },
  );
});

describe("memory sources and background research", () => {
  test("memory sources are on by default; background research is asked for in a conversation", () => {
    expect(loadConfig(baseEnvironment).memoryDefaults).toEqual({
      sources: true,
      research: false,
    });
  });

  test.each(["false", "0"])("memory sources switch off with %p", (value) => {
    expect(
      loadConfig({ ...baseEnvironment, OPENBOT_MEMORY_SOURCE_DEFAULTS: value })
        .memoryDefaults,
    ).toEqual({ sources: false, research: false });
  });

  test.each(["true", "1"])("memory sources stay on with %p", (value) => {
    expect(
      loadConfig({ ...baseEnvironment, OPENBOT_MEMORY_SOURCE_DEFAULTS: value })
        .memoryDefaults.sources,
    ).toBe(true);
  });

  // Escouade (#178) : `off` laissait les sources ouvertes sans le dire.
  test.each(["off", "no", "FALSE", "True", "oui", "2"])(
    "memory sources refuse to start with %p",
    (value) => {
      expect(() =>
        loadConfig({
          ...baseEnvironment,
          OPENBOT_MEMORY_SOURCE_DEFAULTS: value,
        }),
      ).toThrow(
        `La valeur “${value}” de OPENBOT_MEMORY_SOURCE_DEFAULTS n'est pas reconnue : les valeurs admises sont true, 1, false et 0.`,
      );
    },
  );

  test.each(["true", "1"])(
    "research by default comes back only with %p",
    (value) => {
      expect(
        loadConfig({ ...baseEnvironment, OPENBOT_PROACTIVE_DEFAULTS: value })
          .memoryDefaults,
      ).toEqual({ sources: true, research: true });
    },
  );
});

/**
 * Naming the private addresses an agent may live at.
 *
 * The refusal cases matter as much as the parse: a list written as URLs or with a wildcard is a
 * list somebody believed was working, and finding out at the first registration that silently never
 * matches is worse than being told at boot.
 */
describe("AGENT_ENDPOINT_ALLOWED_HOSTS", () => {
  // The suite's own base, so this describes only its subject rather than re-deriving a whole
  // deployment and failing on whichever requirement it forgot.
  const base = () => ({ ...baseEnvironment });

  test("unset means none, which is the posture that shipped", () => {
    expect(loadConfig(base()).agentEndpointAllowedHosts.size).toBe(0);
  });

  test("a comma-separated list is parsed, lower-cased and trimmed", () => {
    const hosts = loadConfig({
      ...base(),
      AGENT_ENDPOINT_ALLOWED_HOSTS: " Agents.Internal , 10.0.0.42:9000 ",
    }).agentEndpointAllowedHosts;
    expect([...hosts].sort()).toEqual(["10.0.0.42:9000", "agents.internal"]);
  });

  test("an IPv6 address is stored the way the endpoint check spells it", () => {
    // The check compares against `URL.hostname`: compressed, lower-case, in brackets. An entry kept
    // as the operator wrote it was a line that silently never matched.
    const hosts = loadConfig({
      ...base(),
      AGENT_ENDPOINT_ALLOWED_HOSTS:
        "[0:0:0:0:0:0:0:1]:8443, [FE80::1], [::1:8443]",
    }).agentEndpointAllowedHosts;
    expect([...hosts].sort()).toEqual([
      "[::1:8443]",
      "[::1]:8443",
      "[fe80::1]",
    ]);
  });

  test("a bracketed entry that is not an address is refused, naming the entry", () => {
    expect(() =>
      loadConfig({
        ...base(),
        AGENT_ENDPOINT_ALLOWED_HOSTS: "[not-an-address]",
      }),
    ).toThrow(/must be a host/);
    expect(() =>
      loadConfig({ ...base(), AGENT_ENDPOINT_ALLOWED_HOSTS: "[::1]junk" }),
    ).toThrow(/must be a host/);
  });

  test("a URL is refused, naming the entry", () => {
    expect(() =>
      loadConfig({
        ...base(),
        AGENT_ENDPOINT_ALLOWED_HOSTS: "http://agents.internal/ag-ui",
      }),
    ).toThrow(/must be a host/);
  });

  test("a wildcard is refused, naming the entry", () => {
    // A pattern that widens by accident is the usual way a host check fails, so there are no
    // patterns to get wrong.
    expect(() =>
      loadConfig({ ...base(), AGENT_ENDPOINT_ALLOWED_HOSTS: "*.internal" }),
    ).toThrow(/Patterns are not accepted/);
  });
});

/**
 * A cap is a safety number, so a value that is not one has to stop the deployment rather than be
 * quietly replaced by the default. Somebody who typed `two` would otherwise believe they had set a
 * cap, and find out at the first loop.
 */
describe("how far a Bot may hand work on", () => {
  test("defaults to one level and three per run", () => {
    const config = loadConfig({ ...baseEnvironment });
    expect(config.handoff).toEqual({ maxDepth: 1, maxPerRun: 3 });
  });

  test("a deployment can widen or switch it off", () => {
    expect(
      loadConfig({
        ...baseEnvironment,
        BOT_HANDOFF_MAX_DEPTH: "0",
        BOT_HANDOFF_MAX_PER_RUN: "10",
      }).handoff,
    ).toEqual({ maxDepth: 0, maxPerRun: 10 });
  });

  test("refuses a cap that is not a whole number", () => {
    expect(() =>
      loadConfig({ ...baseEnvironment, BOT_HANDOFF_MAX_DEPTH: "two" }),
    ).toThrow("BOT_HANDOFF_MAX_DEPTH");
    expect(() =>
      loadConfig({ ...baseEnvironment, BOT_HANDOFF_MAX_PER_RUN: "-1" }),
    ).toThrow("BOT_HANDOFF_MAX_PER_RUN");
    expect(() =>
      loadConfig({ ...baseEnvironment, BOT_HANDOFF_MAX_PER_RUN: "1.5" }),
    ).toThrow("BOT_HANDOFF_MAX_PER_RUN");
  });
});

/**
 * Composio, which a deployment either bought or did not.
 *
 * Unset is the ordinary state and not a degraded one, so the absence has to read as `undefined`
 * rather than as an empty string that later code would have to keep asking about. Trimmed like
 * every other secret here, because a key pasted into a hosting dashboard arrives with whatever
 * whitespace came with it and the vendor would refuse the padded copy.
 */
test("a Composio key is read when set and absent when not", () => {
  expect(loadConfig(baseEnvironment).composioApiKey).toBeUndefined();
  expect(
    loadConfig({ ...baseEnvironment, COMPOSIO_API_KEY: "  ak_example  " })
      .composioApiKey,
  ).toBe("ak_example");
});

test("an Arcade key and a broker provider are read, and an unknown provider is refused", () => {
  const unset = loadConfig(baseEnvironment);
  expect(unset).toHaveProperty("arcadeApiKey", undefined);
  expect(unset).toHaveProperty("brokerProvider", undefined);
  const set = loadConfig({
    ...baseEnvironment,
    ARCADE_API_KEY: "  arc_example  ",
    OPENBOT_BROKER_PROVIDER: " arcade ",
  });
  expect(set.arcadeApiKey).toBe("arc_example");
  expect(set.brokerProvider).toBe("arcade");
  expect(() =>
    loadConfig({ ...baseEnvironment, OPENBOT_BROKER_PROVIDER: "zapier" }),
  ).toThrow(/OPENBOT_BROKER_PROVIDER must be "composio" or "arcade"/);
});

/**
 * The personal edition: one person on their own machine, with no sign-in and the one shared
 * computer. Each refusal names the variable to change, because the combinations it refuses are the
 * ones somebody gets by copying a team deployment's `.env`.
 */
describe("edition", () => {
  const personalEnvironment = {
    ...withoutSignIn,
    OPENBOT_EDITION: "personal",
    OPENBOT_SINGLE_USER: "true",
    AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
  };

  test("defaults to team", () => {
    expect(loadConfig(baseEnvironment).edition).toBe("team");
    expect(
      loadConfig({ ...baseEnvironment, OPENBOT_EDITION: "" }).edition,
    ).toBe("team");
  });

  test("personal edition loads with single user and a shared computer", () => {
    const config = loadConfig(personalEnvironment);
    expect(config.edition).toBe("personal");
    expect(config.computer?.provider).toBe("shared");
  });

  // What OpenBot Desktop writes, so an app connected over its own OAuth has an address to come
  // back to. Loopback is this machine, so single-user mode stays on and stays this machine's.
  test("personal edition takes the app's own loopback address as its public URL", () => {
    const config = loadConfig({
      ...personalEnvironment,
      OPENBOT_IN_CONTAINER: "true",
      OPENBOT_PUBLIC_URL: "http://127.0.0.1:3010",
      TRUSTED_ORIGINS:
        "http://localhost:3010,http://127.0.0.1:3010,http://[::1]:3010",
    });
    expect(config.publicUrl).toBe("http://127.0.0.1:3010");
    expect(config.singleUser).toBe(true);
    expect(config.edition).toBe("personal");
    expect(config.browserOrigins).toContain("http://127.0.0.1:3010");
    expect(config.browserOrigins).toContain("http://[::1]:3010");
  });

  test("refuses an unknown value", () => {
    expect(() =>
      loadConfig({ ...personalEnvironment, OPENBOT_EDITION: "consumer" }),
    ).toThrow(/OPENBOT_EDITION.*"team".*"personal"/);
  });

  test("personal edition refuses without single-user mode", () => {
    const { OPENBOT_SINGLE_USER: _, ...environment } = personalEnvironment;
    expect(() => loadConfig(environment)).toThrow("OPENBOT_SINGLE_USER=true");
  });

  test("personal edition refuses an identity provider", () => {
    expect(() =>
      loadConfig({
        ...personalEnvironment,
        GOOGLE_OAUTH_CLIENT_ID: "google-client-id",
        GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret",
        BETTER_AUTH_SECRET: baseEnvironment.BETTER_AUTH_SECRET,
        BETTER_AUTH_URL: baseEnvironment.BETTER_AUTH_URL,
        INITIAL_ADMIN_EMAILS: baseEnvironment.INITIAL_ADMIN_EMAILS,
      }),
    ).toThrow("GOOGLE_OAUTH_CLIENT_ID");
  });

  test("personal edition refuses the Docker supervisor", () => {
    expect(() =>
      loadConfig({
        ...personalEnvironment,
        COMPUTER_SUPERVISOR_URL: "http://127.0.0.1:7001",
      }),
    ).toThrow(/COMPUTER_SUPERVISOR_URL.*AGENT_COMPUTER_URL/);
  });

  test("personal edition refuses a deployment with no computer", () => {
    const { AGENT_COMPUTER_URL: _, ...environment } = personalEnvironment;
    expect(() => loadConfig(environment)).toThrow("AGENT_COMPUTER_URL");
  });
});

/*
 * Escouade (#645, suite de #633) : la ligne de démarrage dit si une liste d'adresses admises est
 * posée, et combien d'entrées elle compte, jamais une adresse ni un domaine. Lue sur la configuration
 * que le serveur charge (`index.ts` l'écrit telle quelle, en JSON).
 */
describe("Escouade (#645) : la ligne de démarrage de SIGNIN_ALLOWED_EMAILS", () => {
  const ADRESSES = [
    "admin@openbot.test",
    "alice@finances.test",
    "bob.martin@finances.test",
  ];

  test("posée : la liste et son nombre d'entrées, sans aucune adresse", () => {
    const config = loadConfig({
      ...baseEnvironment,
      SIGNIN_ALLOWED_EMAIL_DOMAINS: "openbot.test, finances.test",
      // Un doublon, écrit autrement : il ne compte qu'une fois.
      SIGNIN_ALLOWED_EMAILS: `${ADRESSES.join(", ")}, Alice@Finances.test`,
    });
    const line = JSON.stringify(
      signInAllowedEmailsLine(config.auth?.allowedEmails ?? []),
    );

    expect(JSON.parse(line)).toMatchObject({
      type: "signin-allowed-emails",
      list: true,
      entries: 3,
    });
    expect(line).not.toContain("@");
    for (const texte of [
      ...ADRESSES,
      "admin",
      "alice",
      "bob",
      "martin",
      "openbot",
      "finances",
    ])
      expect(line.toLowerCase()).not.toContain(texte);
  });

  test("absente : la ligne dit qu'aucune liste n'est posée", () => {
    const config = loadConfig({
      ...baseEnvironment,
      SIGNIN_ALLOWED_EMAIL_DOMAINS: "openbot.test",
    });
    const line = JSON.stringify(
      signInAllowedEmailsLine(config.auth?.allowedEmails ?? []),
    );

    expect(JSON.parse(line)).toEqual({
      type: "signin-allowed-emails",
      list: false,
      entries: 0,
      message:
        "SIGNIN_ALLOWED_EMAILS is not set: every address the identity provider and SIGNIN_ALLOWED_EMAIL_DOMAINS admit may sign in.",
    });
    expect(line).not.toContain("@");
    expect(line).not.toContain("openbot.test");
  });
});
