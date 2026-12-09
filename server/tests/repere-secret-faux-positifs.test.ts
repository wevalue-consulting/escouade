// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#483, suite de #232) : les faux positifs du repérage d'un secret sur la carte de
 * validation. Depuis #721, #794 et #800, ce que la carte masquerait est refusé avant elle : une frappe,
 * une adresse ou une commande de l'ordinateur d'un collègue IA, un envoi reconnu par une application.
 * Un faux positif bloquait donc l'action sans recours : `git commit -m "fix bearer handling"`, un
 * heredoc qui écrit `password = getpass.getpass()`, une page de résultats de Microsoft Graph
 * (`$skiptoken=…`), un champ `max_tokens` ou `passengers`.
 *
 * Chaque assouplissement a ses vrais secrets proches, toujours masqués et refusés : `Authorization:
 * Bearer <jeton>`, `token=…`, une clé dans une commande `curl`, `export X_TOKEN=…`. Le masque du
 * registre et le refus lisent le même repérage (`repere-secret.ts`) : ce qui passe n'est pas masqué,
 * ce qui est masqué est refusé, et le masque reste idempotent (#818).
 */
import { describe, expect, test } from "bun:test";
import {
  approvalPreview,
  hidesSecret,
  maskSecretsInText,
} from "../src/approvals/types";

/** Des textes qui ont la forme d'un secret sans en porter un : la carte les montre tels quels. */
const FAUX_POSITIFS = {
  // Relevés sur #483 et par les revues des PR 797 et 813.
  commandes: [
    'git commit -m "fix bearer handling"',
    "cat > app.py <<'FIN'\nimport getpass\npassword = getpass.getpass()\nFIN",
    "cat > server.js <<'FIN'\nconst token = req.query.token;\nFIN",
    "cat > client.py <<'FIN'\napi_key = settings.api_key\nFIN",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: une commande telle que le collègue IA l'écrit, pas un gabarit.
    "cat > compose.yaml <<'FIN'\nenvironment:\n  DB_PASSWORD: ${DB_PASSWORD}\nFIN",
    "cat > types.ts <<'FIN'\ninterface Login { user: string; password: string; }\nFIN",
    // Une déclaration typée dont la valeur, après le `=`, ne porte qu'un nom ou du code.
    "cat > server.ts <<'FIN'\nconst token: string = req.query.token;\nFIN",
    "cat > reglages.py <<'FIN'\npassword: str = None\nFIN",
    `python3 -c "import os; token = os.environ['TOKEN']"`,
    `python3 -c "import os; token = os.getenv('GITHUB_TOKEN')"`,
    'curl -H "Authorization: Bearer $API_TOKEN" https://api.example.org/rapport',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: une commande telle que le collègue IA l'écrit, pas un gabarit.
    'curl -H "Authorization: Bearer ${API_TOKEN}" https://api.example.org/rapport',
    'grep -rn "password=" config/',
    'grep -r "token:" .',
    'cat > client.py <<\'FIN\'\nheaders = {"Authorization": f"Bearer {token}"}\nFIN',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: une commande telle que le collègue IA l'écrit, pas un gabarit.
    "cat > client.js <<'FIN'\nconst headers = { Authorization: `Bearer ${this.token}` };\nFIN",
    'export API_TOKEN="$VAULT_TOKEN"',
    // Une valeur de repli qui n'est qu'un nom ou du code, et une commande du shell après `||`
    // (revue de la PR 842).
    "cat > client.js <<'FIN'\nconst token = process.env.TOKEN || '';\nconst apiKey = config.apiKey ?? null;\nFIN",
    "cat > client.py <<'FIN'\napi_key = os.getenv('API_KEY') or getpass.getpass()\nFIN",
    'grep -rn "password=" config/ || echo "absent"',
    'curl -H "Authorization: Bearer $API_TOKEN" https://api.example.org/rapport || echo "échec"',
  ],
  adresses: [
    "https://graph.microsoft.com/v1.0/users?$top=100&$skiptoken=X%274453707402000100000017%27",
    "https://graph.microsoft.com/v1.0/users?%24skiptoken=X%274453707402000100000017%27",
    "https://www.googleapis.com/drive/v3/files?pageSize=10&pageToken=CAoQAA483",
    "https://api.example.org/v1/items?next_page_token=CAoQAA483",
    "http://vault-token:8200/ui/vault/secrets",
  ],
  textes: [
    "the bearer of good news",
    'He called himself the "bearer of good news".',
    "Fix: the bearer token is now refreshed every hour.",
    "Le correctif touche la lecture du bearer dans l'en-tête.",
  ],
};

/**
 * Des vrais secrets, chacun proche d'un faux positif ci-dessus, et ce que la carte et le registre en
 * montrent.
 */
const VRAIS_SECRETS = [
  // `Authorization: Bearer <jeton>` : après l'en-tête, même un mot ordinaire est un jeton.
  [
    'curl -H "Authorization: Bearer zz483jeton" https://api.example.org/rapport',
    'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
  ],
  [
    'curl -H "Authorization: Bearer changeme" https://api.example.org/rapport',
    'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
  ],
  [
    'fetch(url, { headers: { "Authorization": "bearer zz483jeton" } })',
    'fetch(url, { headers: { "Authorization": "Bearer [private value] } })',
  ],
  // En tête du texte, `Bearer` annonce un jeton : la valeur d'un en-tête donné à part.
  ["Bearer changeme", "Bearer [private value]"],
  ["Authorization Bearer changeme", "Authorization Bearer [private value]"],
  [
    "Bearer tokens are refreshed every hour.",
    "Bearer [private value] are refreshed every hour.",
  ],
  [
    "curl --oauth2-bearer changeme https://api.example.org",
    "curl --oauth2-Bearer [private value] https://api.example.org",
  ],
  // `bearer` dans une phrase, suivi d'autre chose qu'un mot ordinaire.
  [
    "Le jeton est bearer zz483jeton, à garder.",
    "Le jeton est Bearer [private value] à garder.",
  ],
  [
    "Pour l'API, l'en-tête est Bearer eyJ483.secret.jeton",
    "Pour l'API, l'en-tête est Bearer [private value]",
  ],
  // `token=…`, dans une adresse ou une commande, même à côté d'un nom connu sans secret.
  [
    "https://api.example.org/rapport?token=zz483",
    "https://api.example.org/rapport?token=[private value]",
  ],
  [
    "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483%27&access_token=zz483",
    "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483%27&access_token=[private value]",
  ],
  [
    "http://vault-token:8200/v1/rapport?token=zz483",
    "http://vault-token:8200/v1/rapport?token=[private value]",
  ],
  // Un port ne se lit qu'après `//`, et seul : un code tapé ou un mot de passe en chiffres reste un secret.
  ["https://token:48300@depot.example.org/", "https://token:[private value]"],
  ["password:48300", "password:[private value]"],
  ["page_token_secret=zz483", "page_token_secret=[private value]"],
  ["bypass_token=zz483", "bypass_token=[private value]"],
  ["AWS_SESSION_TOKEN=zz483", "AWS_SESSION_TOKEN=[private value]"],
  // Une clé dans une commande `curl`.
  [
    "curl 'https://api.example.org/v1/export?api_key=zz483cle'",
    "curl 'https://api.example.org/v1/export?api_key=[private value]",
  ],
  [
    "curl -d password=zz483 -d user=agent https://api.example.org/login",
    "curl -d password=[private value] -d user=agent https://api.example.org/login",
  ],
  // `export X_TOKEN=…`, et le code qui porte la valeur elle-même.
  [
    "export X_TOKEN=zz483 && ./deploy.sh",
    "export X_TOKEN=[private value] && ./deploy.sh",
  ],
  [
    "export X_TOKEN=changeme && ./deploy.sh",
    "export X_TOKEN=[private value] && ./deploy.sh",
  ],
  ['password = "hunter"', "password = [private value]"],
  ["const token = 'zz483';", "const token = [private value];"],
  ["DB_PASSWORD: zz483", "DB_PASSWORD: [private value]"],
  // Ce qui ressemble à une variable ou à du code sans en être.
  ["password=$Summer2024", "password=[private value]"],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: une commande telle que le collègue IA l'écrit, pas un gabarit.
  ["token=${TOKEN:-zz483}", "token=[private value]"],
  ['password = getpass("zz483")', "password = [private value]"],
  ['token = os.getenv("TOKEN", "zz483")', 'token = [private value] "zz483")'],
  ["password=correct.horse", "password=[private value]"],
  ["password=Summer[2024]", "password=[private value]"],
  // Un nom de code, mais un indice en chiffres.
  ["password=summer[2024]", "password=[private value]"],
  [
    "token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0ODMifQ.c2lnbmF0dXJl",
    "token=[private value]",
  ],
  // Revue de la PR 842, premier bloquant : un nom connu ne vaut que pour le nom entier, et jamais
  // tout en capitales (une variable d'environnement). Un jeton de page Facebook ou de synchronisation.
  ["export FB_PAGE_TOKEN=EAAG483", "export FB_PAGE_TOKEN=[private value]"],
  ["export PAGE_TOKEN=EAAG483", "export PAGE_TOKEN=[private value]"],
  ["page_token=EAAG483", "page_token=[private value]"],
  ["export SYNC_TOKEN=ghp_483", "export SYNC_TOKEN=[private value]"],
  ["export GH_SYNC_TOKEN=ghp_483", "export GH_SYNC_TOKEN=[private value]"],
  ["CONTINUATION_TOKEN=zz483", "CONTINUATION_TOKEN=[private value]"],
  ["NEXT_PAGE_TOKEN=EAAG483", "NEXT_PAGE_TOKEN=[private value]"],
  [
    "https://api.example.org/v1/items?fb_next_page_token=EAAG483",
    "https://api.example.org/v1/items?fb_next_page_token=[private value]",
  ],
  // Le jeton de session d'un lien S3 pré-signé : avec la signature de l'adresse, le lien ouvre le
  // fichier jusqu'à son expiration (décision du pilote sur la PR 842).
  [
    "https://depot.s3.eu-west-3.amazonaws.com/rapport.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Security-Token=IQoJb3JpZ2luX2VjEJr483&X-Amz-Signature=5f2c483",
    "https://depot.s3.eu-west-3.amazonaws.com/rapport.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Security-Token=[private value]",
  ],
  ["x-amz-security-token: IQoJ483", "x-amz-security-token: [private value]"],
  // Deuxième bloquant : un mot de passe pointé n'est pas un membre. La racine doit être une racine de
  // code, et le dernier nom finir par un mot de secret entier.
  ["password=Top.Secret", "password=[private value]"],
  ["password=Ma.Passion", "password=[private value]"],
  ["password=Mon.Passeport", "password=[private value]"],
  ["password=Choco.Cookie", "password=[private value]"],
  ["password=top.secret", "password=[private value]"],
  ["password=self.passion", "password=[private value]"],
  ["password=zz483.req.token", "password=[private value]"],
  // Troisième bloquant : un type suivi d'un `=` sur la ligne. Ce qui suit le `=` se juge.
  ['api_key: str = "sk-live-483"', 'api_key: [private value] = "sk-live-483"'],
  [
    "const token: string = 'ghp_483';",
    "const token: [private value] = 'ghp_483';",
  ],
  ['val token: String = "zz483"', 'val token: [private value] = "zz483"'],
  ['password: str = "hunter"', 'password: [private value] = "hunter"'],
  ["password: str =\n  'hunter'", "password: [private value] =\n  'hunter'"],
  // `Bearer` en tête d'une ligne, après un nom d'option ou d'en-tête, ou suivi d'autre chose qu'un
  // mot ordinaire : plus de vingt-cinq lettres, ou une capitale après la première.
  [
    "cat > t <<EOF\nBearer abcdefgh\nEOF",
    "cat > t <<EOF\nBearer [private value]\nEOF",
  ],
  [
    'wget --header "Bearer changeme" https://api.example.org',
    'wget --header "Bearer [private value] https://api.example.org',
  ],
  [
    'curl -H "X-Token Bearer abcdefgh" https://api.example.org',
    'curl -H "X-Token Bearer [private value] https://api.example.org',
  ],
  [
    "Le jeton est bearer abcdefghijklmnopqrstuvwxyz, à garder.",
    "Le jeton est Bearer [private value] à garder.",
  ],
  [
    "Le jeton est bearer AbCdEfGhIj, à garder.",
    "Le jeton est Bearer [private value] à garder.",
  ],
  // Du code qui n'en est pas : un appel en capitale sans point, un indice de mots, des chiffres
  // dans une variable ; et un port qui ne suit ni `://` ni un `:` collé au nom.
  ["password=Hello()", "password=[private value]"],
  ["password=Summer[Fall]", "password=[private value]"],
  ["token={ABCDEF123}", "token=[private value]"],
  ["Bearer {sk_live_abc123}", "Bearer [private value]"],
  ["token=$ABC123XYZ", "token=[private value]"],
  ["//password:1234", "//password:[private value]"],
  ["http://password=48300", "http://password=[private value]"],
  // Une valeur de repli après du code : c'est ce qui suit l'opérateur sur la ligne qui se juge
  // (revue de la PR 842). Un opérateur par texte.
  [
    'const token = process.env.TOKEN || "ghp_abc123";',
    'const token = [private value] || "ghp_abc123";',
  ],
  [
    "const token = process.env.GITHUB_TOKEN ?? 'ghp_abc123';",
    "const token = [private value] ?? 'ghp_abc123';",
  ],
  [
    'val token = System.getenv("TOKEN") ?: "abc123"',
    'val token = [private value] ?: "abc123"',
  ],
  [
    'api_key = os.environ.get("API_KEY") or "sk-live-abc123"',
    'api_key = [private value] or "sk-live-abc123"',
  ],
  [
    'api_key = settings.api_key if settings else "sk-live-abc"',
    'api_key = [private value] if settings else "sk-live-abc"',
  ],
  [
    'const token = process.env.TOKEN ? "ghp_abc123" : null;',
    'const token = [private value] ? "ghp_abc123" : null;',
  ],
  [
    'const token = process.env.GITHUB_TOKEN ? process.env.GITHUB_TOKEN.trim() : "ghp_abc123";',
    'const token = [private value] ? process.env.GITHUB_TOKEN.trim() : "ghp_abc123";',
  ],
  [
    'const token = process.env.CI_TOKEN && "ghp_abc123";',
    'const token = [private value] && "ghp_abc123";',
  ],
  [
    'token = os.getenv("TOKEN") and "abc123"',
    'token = [private value] and "abc123"',
  ],
  [
    'const token = process.env.PREFIX_TOKEN + "ghp_abc123";',
    'const token = [private value] + "ghp_abc123";',
  ],
  // Après le `=` d'une déclaration typée, dans un paramètre, dans une déstructuration.
  [
    'token: str = None or "abc123"',
    'token: [private value] = None or "abc123"',
  ],
  [
    'def connecter(token=os.environ["TOKEN"] or "abc123"):',
    'def connecter(token=[private value] or "abc123"):',
  ],
  [
    "const { token = process.env.TOKEN || 'ghp_abc123' } = options;",
    "const { token = [private value] || 'ghp_abc123' } = options;",
  ],
  // La valeur à la ligne suivante : rien après l'opérateur, ou une ligne qui commence par un
  // opérateur, comme Prettier coupe une condition.
  [
    'const token = process.env.TOKEN ||\n  "ghp_abc123";',
    'const token = [private value] ||\n  "ghp_abc123";',
  ],
  [
    'const token = process.env.GITHUB_TOKEN\n  ? process.env.GITHUB_TOKEN.trim()\n  : "ghp_abc123";',
    'const token = [private value]\n  ? process.env.GITHUB_TOKEN.trim()\n  : "ghp_abc123";',
  ],
  // Un nombre, une chaîne préfixée ; et `Bearer` suivi d'une valeur de repli.
  [
    'password = os.getenv("PIN") or 482913',
    "password = [private value] or 482913",
  ],
  [
    'api_key = os.getenv("API_KEY") or f"sk-live-{suffixe}"',
    'api_key = [private value] or f"sk-live-{suffixe}"',
  ],
  [
    'headers["Authorization"] = "Bearer " + (process.env.TOKEN || "ghp_abc123");',
    'headers["Authorization"] = "Bearer [private value] + (process.env.TOKEN || "ghp_abc123");',
  ],
  // `pageToken` dans du code : l'écriture en JavaScript de `page_token`, le jeton d'une page
  // Facebook. Il n'est un nom connu que dans la requête d'une adresse (revue de la PR 842).
  [
    "const pageToken = 'EAAGm0PX4ZCpsBAabc123';",
    "const pageToken = [private value];",
  ],
  ["pageToken: EAAGm0PX4ZCpsBAabc123", "pageToken: [private value]"],
] as const;

/**
 * Ce qui reste refusé sans porter de secret : les contreparties, documentées dans
 * `docs/approvals.md`. Le collègue IA peut reformuler, ou laisser la personne faire.
 */
const RESTENT_REFUSES = {
  textes: [
    'git commit -m "Bearer handling: accept a lowercase scheme"',
    "Le secret : on part vendredi",
    "https://lettre.example.org/desinscription?token=zz483",
    "cat > reglages.py <<'FIN'\npassword: Optional[str] = None\nFIN",
    "cat > client.js <<'FIN'\nconst token = process.env.TOKEN || 'dev';\nFIN",
  ],
  noms: [
    "page_token",
    "syncToken",
    "continuationToken",
    "bypass_cache",
    "bypassCache",
    "secretary_name",
    "MAX_TOKENS",
    "passport",
  ],
};

describe("ce qui a seulement la forme d'un secret n'est plus masqué ni refusé (#483)", () => {
  test("les noms de champ relevés sur l'issue : max_tokens, next_page_token, passengers, bypass", () => {
    const envoi = {
      text: "Bonjour, voici le résumé.",
      max_tokens: 400,
      next_page_token: "CAoQAA483",
      passengers: 2,
      bypass: true,
    };
    expect(hidesSecret(envoi)).toBe(false);
    expect(approvalPreview(envoi)).toEqual(envoi);
  });

  test("leurs variantes : l'écriture du nom ne compte pas, seuls ses mots", () => {
    for (const nom of [
      "maxTokens",
      "max-tokens",
      "max_completion_tokens",
      "max_output_tokens",
      "max_new_tokens",
      "budget_tokens",
      "prompt_tokens",
      "total_tokens",
      "token_count",
      "tokens_used",
      "nextPageToken",
      "next-page-token",
      "pageToken",
      "prevPageToken",
      "previous_page_token",
      "$skiptoken",
      "passenger",
      "Passengers",
      "compass",
      "passage",
      "secretary",
    ])
      expect({ nom, cache: hidesSecret({ [nom]: "CAoQAA483" }) }).toEqual({
        nom,
        cache: false,
      });
  });

  for (const [genre, textes] of Object.entries(FAUX_POSITIFS))
    test(`les ${genre} : la carte et le registre les montrent tels quels`, () => {
      for (const texte of textes) {
        expect(maskSecretsInText(texte)).toBe(texte);
        expect({ texte, cache: hidesSecret({ text: texte }) }).toEqual({
          texte,
          cache: false,
        });
      }
    });
});

describe("un vrai secret proche est toujours masqué et refusé (#483)", () => {
  test("chaque texte : la carte et le registre le masquent, et le refus le voit, comme avant #483", () => {
    for (const [texte, masque] of VRAIS_SECRETS) {
      expect({ texte, avant: masqueDAvant(texte) !== texte }).toEqual({
        texte,
        avant: true,
      });
      expect(maskSecretsInText(texte)).toBe(masque);
      expect({ texte, cache: hidesSecret({ command: texte }) }).toEqual({
        texte,
        cache: true,
      });
    }
  });

  test("un nom qui garde un mot de secret hors d'un nom connu reste un secret", () => {
    for (const nom of [
      "password",
      "pass",
      "PGPASSWORD",
      "access_token",
      "accessToken",
      "api_token",
      "refresh_token",
      "page_token_secret",
      "bypass_token",
      "passenger_password",
      "input_token",
      "new_token",
      "client_secret",
      "secrets",
      "Authorization",
      "cookie",
      "credentials",
      "aws_session_token",
      "tokens",
      "api_tokens",
    ])
      expect({ nom, cache: hidesSecret({ [nom]: "zz483" }) }).toEqual({
        nom,
        cache: true,
      });
  });

  test("un nom connu ne vaut que pour le nom entier : un mot de plus en fait un secret (revue de la PR 842)", () => {
    for (const nom of [
      "bypassword",
      "subpage_token",
      "x_amz_security_tokens",
      "fb_next_page_token",
      "x-vercel-protection-bypass",
      "bypass_code",
      "bypass_codes",
      "bypassKey",
      "passage_key",
      "passengers_password",
      "page_token",
      "FbPageToken",
      "sync_token",
      "dropbox_sync_token",
      "continuation_token",
    ])
      expect({ nom, cache: hidesSecret({ [nom]: "zz483" }) }).toEqual({
        nom,
        cache: true,
      });
  });

  test("un nom tout en capitales est une variable d'environnement : il porte un secret", () => {
    for (const nom of [
      "FB_PAGE_TOKEN",
      "PAGE_TOKEN",
      "SYNC_TOKEN",
      "GH_SYNC_TOKEN",
      "DROPBOX_SYNC_TOKEN",
      "CONTINUATION_TOKEN",
      "NEXT_PAGE_TOKEN",
      "MAX_TOKENS",
      "X_AMZ_SECURITY_TOKEN",
      "PASSENGERS",
      "BYPASS",
    ])
      expect({ nom, cache: hidesSecret({ [nom]: "zz483" }) }).toEqual({
        nom,
        cache: true,
      });
  });

  test("un champ nommé comme un secret, dans un envoi par ailleurs assoupli, est masqué sur la carte", () => {
    const envoi = { text: "Bonjour", max_tokens: 400, access_token: "zz483" };
    expect(hidesSecret(envoi)).toBe(true);
    expect(approvalPreview(envoi)).toEqual({
      text: "Bonjour",
      max_tokens: 400,
      access_token: "[private value]",
    });
  });
});

describe("ce qui reste refusé sans porter de secret : les contreparties (#483)", () => {
  test("ces textes restent masqués et refusés", () => {
    for (const texte of RESTENT_REFUSES.textes) {
      expect(maskSecretsInText(texte)).not.toBe(texte);
      expect({ texte, cache: hidesSecret({ command: texte }) }).toEqual({
        texte,
        cache: true,
      });
    }
  });

  test("ces noms de champ restent des secrets", () => {
    for (const nom of RESTENT_REFUSES.noms)
      expect({ nom, cache: hidesSecret({ [nom]: "CAoQAA483" }) }).toEqual({
        nom,
        cache: true,
      });
  });
});

/** Le masque d'avant #483, tel que #818 l'a laissé : la référence sur ce que #483 ne touche pas. */
function masqueDAvant(texte: string): string {
  return texte
    .replace(
      /((?:password|token|secret|api[_-]?key)\s*[=:]\s*)(?!\[private value\](?:[\s;]|$))[^\s;]+/gi,
      "$1[private value]",
    )
    .replace(
      /Bearer\s+(?!\[private value\](?:\s|$))\S+/gi,
      "Bearer [private value]",
    );
}

/** Des textes tirés au hasard, toujours les mêmes, faits de morceaux donnés. */
function tirages(morceaux: readonly string[], nombre: number): string[] {
  let graine = 483;
  const hasard = () => {
    graine = (graine * 1103515245 + 12345) % 2147483648;
    return graine / 2147483648;
  };
  return Array.from({ length: nombre }, () => {
    let texte = "";
    for (let i = 1 + Math.floor(hasard() * 12); i > 0; i--)
      texte += morceaux[Math.floor(hasard() * morceaux.length)];
    return texte;
  });
}

describe("le repérage se lit de même partout, et le masque reste idempotent (#483, #818)", () => {
  const TOUS = [
    ...Object.values(FAUX_POSITIFS).flat(),
    ...VRAIS_SECRETS.flat(),
  ];

  // La règle des noms de champ (`approvalPreview`) et celle des textes (`masquerApresUnNom`) sont
  // deux chemins : un nom connu doit passer par l'un comme par l'autre, et un secret être pris par
  // les deux.
  test("un nom se juge de même en nom de champ et devant = dans la requête d'une adresse", () => {
    for (const nom of [
      "next_page_token",
      "nextPageToken",
      "pageToken",
      "$skiptoken",
      "X-Amz-Security-Token",
      "page_token",
      "fb_next_page_token",
      "NEXT_PAGE_TOKEN",
      "FB_PAGE_TOKEN",
      "SYNC_TOKEN",
      "syncToken",
      "access_token",
      "bypass_token",
      "page_token_secret",
      "client_secret",
      "db_password",
      "PGPASSWORD",
    ]) {
      const texte = `https://api.example.org/v1/liste?${nom}=zz483`;
      expect({ nom, champ: hidesSecret({ [nom]: "zz483" }) }).toEqual({
        nom,
        champ: maskSecretsInText(texte) !== texte,
      });
    }
  });

  test("masqué deux fois, un texte est masqué comme une fois", () => {
    for (const texte of TOUS) {
      const une = maskSecretsInText(texte);
      expect(maskSecretsInText(une)).toBe(une);
    }
  });

  test("tirés au hasard parmi les morceaux d'un secret, d'un nom connu et du code : idempotent", () => {
    const morceaux = [
      "token",
      "Token",
      "password",
      "secret",
      "api_key",
      "Bearer",
      "bearer",
      "=",
      ":",
      ";",
      " ",
      " ",
      "\n",
      "[private value]",
      "[private",
      "$",
      "{",
      "}",
      "(",
      ")",
      "[",
      "]",
      ".",
      '"',
      "'",
      "//",
      "8200",
      "/",
      "&",
      "page",
      "skip",
      "X-Amz-Security-",
      "zz483",
      "req.query.",
      "getpass",
      "Authorization",
      ",",
      "-",
      "string",
      "API_TOKEN",
      "fix ",
      "of",
      "max_",
      "s",
      "http:",
      " = ",
      "self.",
      "PAGE_",
      "next_",
      "\t",
      " || ",
      " ?? ",
      " or ",
      " else ",
      " ? ",
      " : ",
      " + ",
      "''",
      "1",
      "f",
      "pageToken",
      "?",
      "process.env.TOKEN",
    ];
    for (const texte of tirages(morceaux, 20_000)) {
      const une = maskSecretsInText(texte);
      expect(maskSecretsInText(une)).toBe(une);
    }
  });

  test("hors de ce que #483 assouplit, le masque est celui d'avant", () => {
    // Pas de nom connu, de code, de port ni de `bearer` après un mot : rien ne doit changer.
    const morceaux = [
      "TOKEN=",
      "PASSWORD:",
      "SECRET =",
      "API_KEY=",
      ": Bearer ",
      "=BEARER  ",
      "zz483",
      "9",
      ";",
      " ",
      " ",
      "\n",
      "[private value]",
      "[private",
      "&",
      "?",
      "-",
      "=",
      ":",
      "AUTHORIZATION: ",
      "X_",
      "_9",
    ];
    for (const texte of tirages(morceaux, 20_000))
      expect(maskSecretsInText(texte)).toBe(masqueDAvant(texte));
  });
});

describe("le masque reste linéaire sur un long texte (#483)", () => {
  // Un nom sauté (`$skiptoken`, le port d'une adresse) faisait relire la suite du texte jusqu'au
  // prochain espace, à chaque nom : 18 secondes pour 200 000 caractères sans espace, mesurées avant
  // la correction, et une action qui les porte bloquait le serveur autant. Linéaire, c'est quelques
  // millisecondes : la marge couvre une machine lente.
  test.each([
    ["des pages de résultats", "$skiptoken=a&"],
    ["des ports d'adresse", "http://token:8200/"],
    ["des repères de page", "&pageToken=abc"],
    ["des valeurs de repli", "token=$A || b "],
    ["des lignes qui continuent", "token=$A\n || b"],
    ["des repères de page suivante", "next_page_token=a&"],
  ])("%s mis bout à bout", (_genre, morceau) => {
    const texte = morceau.repeat(Math.ceil(200_000 / morceau.length));
    const debut = performance.now();
    expect(maskSecretsInText(texte)).toBe(texte);
    expect(hidesSecret({ texte })).toBe(false);
    expect(performance.now() - debut).toBeLessThan(2_000);
  });
});
