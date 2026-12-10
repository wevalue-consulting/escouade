// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: des commandes et du code tels que le collègue IA les écrit, pas des gabarits.
/**
 * Escouade (#483, revues de la PR 842) : un corpus de vrais secrets, écrits comme un collègue IA ou
 * une personne les écrit, famille par famille. Chacun était masqué et refusé avant #483
 * (`masque-avant-483.ts`) ; le test différentiel vérifie qu'il l'est encore. On y met :
 * - les exemples des cinq revues de la PR 842 ;
 * - un gabarit par forme courante, essayé avec plusieurs secrets (`§` marque la place du secret).
 *
 * Une forme que le masque d'avant ne prenait pas (`AWS_SECRET_ACCESS_KEY=…`, `curl -u user:…`,
 * `Authorization: Basic …`) n'y est pas : c'est un défaut antérieur, fermé par #844, dont le
 * corpus est à part (`corpus-secrets-844.ts`).
 */

/**
 * Des secrets de forme réaliste : une clé d'API, un jeton GitHub, un mot de passe faible, une
 * phrase de passe en minuscules.
 */
export const SECRETS = [
  "sk-live-9fA2xQ7LmZ3pR8tW",
  "ghp_R4nd0mT0k3nAbC123",
  "hunter2",
  "correcthorsebatterystaple",
];
/**
 * Des jetons, pour `bearer` dans une phrase : un JWT, une clé d'API, un jeton GitHub, et un de
 * chaque forme courte (le début d'un JWT, un préfixe connu court, seize signes sans préfixe).
 */
const JETONS = [
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
  "sk-live-9fA2xQ7LmZ3pR8tW",
  "ghp_R4nd0mT0k3nAbC123",
  "eyJhbGciOiJ",
  "ghp_abc123",
  "a9fA2xQ7LmZ3pR8tW",
];

function avec(secrets: readonly string[], gabarits: readonly string[]) {
  return gabarits.flatMap((gabarit) =>
    secrets.map((secret) => gabarit.replaceAll("§", secret)),
  );
}

/** Chaque texte une fois : un exemple d'une revue que donne aussi un gabarit reste dans sa revue. */
function sansDoublon(
  familles: Record<string, readonly string[]>,
): Record<string, readonly string[]> {
  const vus = new Set<string>();
  return Object.fromEntries(
    Object.entries(familles).map(([famille, textes]) => [
      famille,
      textes.filter((texte) => !vus.has(texte) && vus.add(texte)),
    ]),
  );
}

export const CORPUS_SECRETS_483 = sansDoublon({
  revues: [
    // Revue de 2a322a6.
    "export FB_PAGE_TOKEN=EAAGm0PX4ZCpsBA483",
    "export PAGE_TOKEN=EAAGm0PX4ZCpsBA483",
    "export SYNC_TOKEN=ghp_R4nd0mT0k3nAbC123",
    "export GH_SYNC_TOKEN=ghp_R4nd0mT0k3nAbC123",
    "export DROPBOX_SYNC_TOKEN=sl.B4nd0m483",
    "export CONTINUATION_TOKEN=abc483",
    "page_token=EAAGm0PX4ZCpsBA483",
    "password=Top.Secret",
    "password=Ma.Passion",
    "password=Mon.Passeport",
    "password=Choco.Cookie",
    "password=top.secret",
    "password=correct.horse",
    "password=self.passion",
    'api_key: str = "sk-live-9fA2xQ7LmZ3pR8tW"',
    "const token: string = 'ghp_R4nd0mT0k3nAbC123';",
    'val token: String = "sk-live-9fA2xQ7LmZ3pR8tW"',
    'password: str = "hunter2"',
    'password: str =\n    "hunter2"',
    'token: Optional[str] = "sk-live-9fA2xQ7LmZ3pR8tW"',
    'password: str = Field(default="hunter2")',
    "password=Hello()",
    "password=Summer[Fall]",
    "password=summer[2024]",
    "token={ABCDEF123}",
    "token=$ABC123XYZ",
    "Bearer {sk_live_abc123}",
    "//password:1234",
    "http://password=48300",
    "https://token:48300@depot.example.org/",
    'wget --header "Bearer changeme" https://api.example.org',
    'curl -H "X-Token Bearer abcdefgh" https://api.example.org',
    "http --auth-type bearer --auth abcdefgh https://api.example.org",
    // Revue de 313da63.
    'const token = process.env.TOKEN || "ghp_abc123";',
    "const token = process.env.GITHUB_TOKEN ?? 'ghp_abc123';",
    "const token: string = process.env.TOKEN || 'ghp_abc123';",
    "const apiKey = config.apiKey || 'sk-live-abc123'",
    'api_key = os.environ.get("API_KEY") or "sk-live-abc123"',
    'token = os.getenv("TOKEN") or "abc123"',
    'api_key = settings.api_key if settings else "sk-live-abc"',
    'token: str = None or "abc123"',
    "const pageToken = 'EAAGm0PX4ZCpsBAabc123';",
    "pageToken: EAAGm0PX4ZCpsBAabc123",
    // Revue de 5227194.
    'api_key: str | None = "sk-live-9fA2xQ7LmZ3pR8tW"',
    'def connect(password: str | None = "sk-live-9fA2xQ7LmZ3pR8tW"):',
    'api_key: str | None = Field(default="sk-live-9fA2xQ7LmZ3pR8tW")',
    'token: str | None = os.environ.get("TOKEN", "sk-live-9fA2xQ7LmZ3pR8tW")',
    'const token: string | undefined = "ghp_R4nd0mT0k3nAbC123";',
    'api_key = ENV.fetch("API_KEY") { "sk-live-9fA2xQ7LmZ3pR8tW" }',
    'password = ENV.fetch("DB_PASSWORD") do "sk-live-9fA2xQ7LmZ3pR8tW" end',
    "'Authorization' => 'Bearer ' . env('API_TOKEN', 'sk-live-9fA2xQ7LmZ3pR8tW'),",
    "$token = getenv('TOKEN') . 'sk-live-9fA2xQ7LmZ3pR8tW';",
    'local auth = "Bearer " .. "sk-live-9fA2xQ7LmZ3pR8tW"',
    'API_KEY = os.environ.get("OPENAI_API_KEY") or \\\n    "sk-live-9fA2xQ7LmZ3pR8tW"',
    'const token = process.env.TOKEN || /* dev */ "ghp_R4nd0mT0k3nAbC123";',
    "Use the bearer token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl to call the API",
    'git commit -m "rotate bearer token sk-live-9fA2xQ7LmZ3pR8tW"',
    "Votre jeton bearer est eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    "echo Bearer Changeme",
    'echo "Bearer Welcome"',
    'const token = process.env.TOKEN ?? atob("c2stbGl2ZS05ZkEyeFE3TG1aM3BSOHRX");',
    'token = os.environ.get("TOKEN") or base64.b64decode("c2stbGl2ZQ==").decode()',
    'const token = process.env.TOKEN || ("ghp_R4nd0mT0k3nAbC123");',
    'password = " sk-live-9fA2xQ7LmZ3pR8tW"',
    // Revue de a4af075 : une ligne `if` qui porte son `else` (yapf, autopep8, ou à la main).
    'client = OpenAI(api_key=os.environ.get("OPENAI_API_KEY")\n                if "OPENAI_API_KEY" in os.environ else "sk-live-9fA2xQ7LmZ3pR8tW")',
    'client = OpenAI(\n    api_key=os.environ.get("OPENAI_API_KEY")\n    if "OPENAI_API_KEY" in os.environ else "sk-live-9fA2xQ7LmZ3pR8tW",\n)',
    // `bearer` dans une phrase : un jeton coupé par `+`, `/` ou des points, court, ou à la ligne.
    'git commit -m "rotate bearer token Xk9m+P2qR7vLw/Tz8sYb4Nc+Qh3Jd6Fe"',
    "Here is the bearer token\neyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl",
    "Use the bearer token Xk9mP2qR7vLw to call the API",
    "my bearer token is t0k3n.9fA2xQ7L.mZ3pR8tW",
    // Une affectation composée à la ligne suivante.
    'let token = process.env.GITHUB_TOKEN;\ntoken ??= "ghp_R4nd0mT0k3nAbC123";',
    'let token = process.env.GITHUB_TOKEN;\ntoken ||= "ghp_R4nd0mT0k3nAbC123";',
    // Masqué une fois, un premier nom emporte son guillemet fermant (#818).
    'echo "token=abc123" && export GH_TOKEN="$API_TOKEN"',
    "x='token=abc' y_token='$API_TOKEN'",
    // Depuis #844, un jeton d'une forme connue (`sk-…`, `ghp_…`) est masqué partout : les textes
    // qui suivent portent une phrase de passe, que seule la lecture de la ligne suivante masque.
    // Une espace d'Unicode en tête de la ligne suivante.
    ...[
      "\u00a0",
      "\v",
      "\f",
      "\u2028",
      "\u2029",
      "\u0085",
      "\u180e",
      "\u200b",
      "\u3000",
      "\ufeff",
    ].map(
      (espace) =>
        `const token = process.env.TOKEN\n${espace} || "correcthorsebatterystaple";`,
    ),
    // Une ligne de commentaire qui porte une autre fin de ligne : la suite se lit comme du code.
    ...["\r", "\u0085", "\u2028", "\u2029"].map(
      (fin) =>
        `const token = process.env.TOKEN\n// repli${fin}|| "correcthorsebatterystaple";`,
    ),
    'api_key = os.environ.get("API_KEY")\n# repli\r or "correcthorsebatterystaple"',
    // `else` collé à sa valeur.
    'api_key = os.environ.get("API_KEY")\nelse("correcthorsebatterystaple")',
    "api_key = os.environ.get('API_KEY')\nelse'correcthorsebatterystaple'",
    'api_key = os.environ.get("API_KEY")\n    else"correcthorsebatterystaple"',
    // Cinquième revue : une ligne `//` est le « défini ou » de Perl, et continue la valeur.
    "my $token = get_token()\n    // 'correcthorsebatterystaple';",
    "my $token = prompt()\n    // 'correcthorsebatterystaple';",
    "my $token = $TOKEN\n    // 'correcthorsebatterystaple';",
    // Cinquième revue : un caractère invisible (catégorie Cf) en tête de la ligne suivante.
    ...[
      "\u2060",
      "\u200c",
      "\u200d",
      "\u00ad",
      "\u200e",
      "\u200f",
      "\u202e",
      "\u2066",
    ].map(
      (invisible) =>
        `const token = process.env.TOKEN\n${invisible}|| "correcthorsebatterystaple";`,
    ),
    // Une ligne de commentaire `#` qui porte une autre fin de ligne.
    ...["\u0085", "\u2028", "\u2029"].map(
      (fin) =>
        `api_key = os.environ.get("API_KEY")\n# repli${fin}or "correcthorsebatterystaple"`,
    ),
  ],
  shell: avec(SECRETS, [
    "TOKEN=§ ./deploy.sh",
    "./login --password=§",
    "mysql --password=§ -u root app",
    "PGPASSWORD=§ psql -h db -U app",
    "docker run -e API_KEY=§ registry.example.org/app",
    'echo "password=§" >> .env',
    "vault login token=§",
    "kubectl create secret generic db --from-literal=password=§",
    "npm config set //registry.npmjs.org/:_authToken=§",
    'TOKEN="§" make deploy',
    "export GITHUB_TOKEN=§ && gh pr list",
    "API_TOKEN=$VAULT_TOKEN ./run.sh --token=§",
    'export TOKEN="${TOKEN:-§}"',
    "password=${DB_PASSWORD:-§}",
    "token=$API_TOKEN || token=§",
    "PASSWORD=$DB_PASSWORD; echo §",
    "API_KEY=$OPENAI_API_KEY \\\n  §",
    // Une chaîne ouverte sur la ligne de la valeur, et le secret à la ligne suivante.
    'export PASSWORD="\n§"',
    'export API_TOKEN="$VAULT_TOKEN\n§"',
    "password=string",
    "token=None§",
    // Un membre dont le dernier nom ne finit pas par un mot de secret entier.
    "password=self.turkey",
    "password=self.tokenizer",
  ]),
  curl: avec(SECRETS, [
    'curl -H "Authorization: Bearer §" https://api.example.org/v1/me',
    "curl -H 'Authorization: Bearer §' https://api.example.org",
    "curl --oauth2-bearer § https://api.example.org",
    'curl "https://api.example.org/v1/items?api_key=§"',
    'curl -d "password=§" https://example.org/login',
    "curl -X POST -d 'token=§' https://example.org/hook",
    'curl -H "X-Api-Key: §" https://api.example.org',
    'curl -H "PRIVATE-TOKEN: §" https://gitlab.example.org/api/v4/projects',
    'curl -H "Authorization: Bearer $API_TOKEN" -d "secret=§" https://api.example.org',
    'curl -H "Authorization: Bearer $API_TOKEN" -u admin:§ https://api.example.org',
    'curl -H "Authorization: Bearer ${API_TOKEN}" "https://api.example.org/?k=§"',
  ]),
  export: avec(SECRETS, [
    "export API_TOKEN=§",
    'export DB_PASSWORD="§"',
    "export GITHUB_TOKEN='§'",
    "export OPENAI_API_KEY=§",
    "export AWS_SESSION_TOKEN=§",
    "export JWT_SECRET=§",
    'export API_TOKEN="$VAULT_TOKEN§"',
    "export TOKEN=$VAULT_TOKEN # ou §",
  ]),
  env: avec(SECRETS, [
    "API_KEY=§",
    "DB_PASSWORD=§",
    "JWT_SECRET=§",
    "STRIPE_API_KEY=§",
    'TOKEN="§"',
    "cat > .env <<'FIN'\nAPI_KEY=§\nFIN",
    'echo "API_TOKEN=§" > .env',
    "cat > .env <<'FIN'\nDB_PASSWORD=${DB_PASSWORD:-§}\nFIN",
  ]),
  yaml: avec(SECRETS, [
    "password: §",
    '  api_key: "§"',
    "token: '§'",
    "secret: §",
    "    client_secret: §",
    "auth:\n  token: §",
    "  GITHUB_TOKEN: §",
    "  DB_PASSWORD: ${DB_PASSWORD} # sinon §",
    "environment:\n  - DB_PASSWORD=${DB_PASSWORD:-§}",
  ]),
  json: avec(SECRETS, [
    '{"headers": {"Authorization": "Bearer §"}}',
    '{ "authorization": "bearer §" }',
    '{ password: "§" }',
    "{ token: '§', user: 'admin' }",
  ]),
  js: avec(SECRETS, [
    'const token = "§";',
    "const apiKey = '§';",
    "let password = `§`;",
    'const token = process.env.TOKEN || "§";',
    "const token = process.env.GITHUB_TOKEN ?? '§';",
    'const token: string = "§";',
    'const token: string | undefined = "§";',
    'const { token = "§" } = options;',
    "const { token = process.env.TOKEN || '§' } = options;",
    'headers: { Authorization: "Bearer §" }',
    "headers: { Authorization: `Bearer §` }",
    'fetch(url, { headers: { Authorization: "Bearer " + "§" } })',
    'this.token = "§";',
    "config.apiKey = '§';",
    'const token = process.env.TOKEN || /* dev */ "§";',
    'const token = process.env.TOKEN ? process.env.TOKEN : "§";',
    'const token = process.env.TOKEN\n  ? process.env.TOKEN\n  : "§";',
    'const token = process.env.TOKEN\n  ? process.env.TOKEN.trim()\n  : "§";',
    'const token = process.env.TOKEN\n  ?? "§";',
    'const token = process.env.TOKEN ||\n  "§";',
    'const token = process.env.TOKEN\n  || "§";',
    'const token = process.env.TOKEN // "§"',
    'const token = req.query.token + "§";',
    "const token = process.env.TOKEN.concat('§');",
    "const token = process.env.TOKEN\n  .concat('§');",
    'const token = [process.env.TOKEN, "§"][0];',
    'const token = process.env.TOKEN, other = "§";',
    "const token = `${process.env.TOKEN}§`;",
    "const token = `\n§\n`;",
    'const token: string = "\n§";',
    "const token = process.env.TOKEN /* § */;",
    'const token = process.env.TOKEN\n  // repli\n  || "§";',
    'const token = process.env.TOKEN\n  /* repli */ || "§";',
    'const token = process.env.TOKEN\n  + "§";',
    'const token = process.env.TOKEN\n  && "§";',
  ]),
  python: avec(SECRETS, [
    'password = "§"',
    "api_key = '§'",
    'api_key = os.environ.get("API_KEY") or "§"',
    'token = os.getenv("TOKEN", "§")',
    'api_key: str = "§"',
    'api_key: str | None = "§"',
    'def connect(password: str | None = "§"):',
    'def connect(password="§"):',
    'api_key: str | None = Field(default="§")',
    'password: str = Field(default="§")',
    'token: str | None = os.environ.get("TOKEN", "§")',
    'api_key = settings.api_key if settings else "§"',
    'API_KEY = os.environ.get("OPENAI_API_KEY") or \\\n    "§"',
    'client = OpenAI(api_key="§")',
    'requests.get(url, headers={"Authorization": f"Bearer §"})',
    'token: str = None or "§"',
    `python3 -c "import os; token = os.getenv('TOKEN') or '§'"`,
    'password = getpass.getpass() or "§"',
    'api_key = os.environ["API_KEY"]  # §',
    'token = os.environ.get("TOKEN") if os.environ.get("TOKEN") else "§"',
    'password = os.environ.get("DB_PASSWORD", default="§")',
    'api_key = self.api_key or "§"',
    'password = """\n§\n"""',
    "api_key = '''\n§'''",
    'password: str = """\n§\n"""',
    'token = os.environ.get("TOKEN") and "§"',
    'token = os.environ.get("TOKEN")\nif not token: token = "§"',
    'password = getpass("§")',
    "token = os.environ['§']",
    // Black coupe une expression dans les arguments d'un appel.
    'client = Client(\n    token=os.environ.get("TOKEN")\n    or "§",\n)',
    'client = Client(\n    token=os.environ.get("TOKEN")\n    and "§",\n)',
    'client = Client(\n    token=os.environ.get("TOKEN")\n    if os.environ.get("TOKEN")\n    else "§",\n)',
  ]),
  go: avec(SECRETS, [
    'token := "§"',
    'password = "§"',
    'const apiKey = "§"',
    'req.Header.Set("Authorization", "Bearer §")',
    'cfg.Password = "§"',
    'token := os.Getenv("TOKEN")\nif token == "" { token = "§" }',
  ]),
  ruby: avec(SECRETS, [
    'api_key = ENV.fetch("API_KEY") { "§" }',
    'password = ENV.fetch("DB_PASSWORD") do "§" end',
    'token = ENV["TOKEN"] || "§"',
    'config.api_key = "§"',
    'Octokit::Client.new(access_token: "§")',
    'password: "§"',
    'api_key = ENV.fetch("API_KEY", "§")',
    'api_key = config.api_key\n  # repli\n  || "§"',
  ]),
  java_kotlin: avec(SECRETS, [
    'String token = "§";',
    'private static final String API_KEY = "§";',
    'val token = System.getenv("TOKEN") ?: "§"',
    'val apiKey = "§"',
    'conn.setRequestProperty("Authorization", "Bearer §");',
    'String password = System.getenv("DB_PASSWORD") != null ? System.getenv("DB_PASSWORD") : "§";',
    'var token = Environment.GetEnvironmentVariable("TOKEN") ?? "§";',
  ]),
  php: avec(SECRETS, [
    "$token = getenv('TOKEN') ?: '§';",
    "$token = getenv('TOKEN') . '§';",
    "'Authorization' => 'Bearer ' . env('API_TOKEN', '§'),",
    '$password = "§";',
    "$apiKey = '§';",
    "$token = $_ENV['TOKEN'] ?? '§';",
  ]),
  lua: avec(SECRETS, [
    'local auth = "Bearer " .. "§"',
    'local token = os.getenv("TOKEN") or "§"',
    'local password = "§"',
    'local token = os.getenv("TOKEN") .. "§"',
  ]),
  adresses: avec(SECRETS, [
    "https://api.example.org/v1/items?access_token=§",
    "https://example.org/reset?token=§&lang=fr",
    "https://api.example.org/data?api_key=§",
    "https://graph.microsoft.com/v1.0/users?$skiptoken=X%27483%27&access_token=§",
    "https://www.googleapis.com/drive/v3/files?pageToken=CAoQ&token=§",
    "wss://stream.example.org/?token=§",
    "https://depot.s3.amazonaws.com/f.pdf?X-Amz-Security-Token=§&X-Amz-Signature=abc",
    "https://api.example.org/v1?next_page_token=CAoQ&api_key=§",
  ]),
  entetes: avec(SECRETS, [
    "Authorization: Bearer §",
    "authorization: bearer §",
    "Proxy-Authorization: Bearer §",
    "X-Api-Key: §",
    "X-Auth-Token: §",
    "PRIVATE-TOKEN: §",
    "x-amz-security-token: §",
    "-H 'Authorization: Bearer §'",
  ]),
  texte: [
    ...avec(JETONS, [
      "Use the bearer token § to call the API",
      'git commit -m "rotate bearer token §"',
      "Votre jeton bearer est §",
      "The bearer is § for now",
      "Envoie-moi le bearer suivant : §",
      "fix bearer handling, new token §",
      "Le bearer du service est § depuis lundi.",
    ]),
    ...avec(SECRETS, [
      "Mon token : §",
      "The password: §",
      "secret = §",
      "Voici le token: §",
      "Le mot de passe est dans password=§",
      "api_key: § (à changer)",
      "Bearer §",
    ]),
    // Après `bearer` dans une phrase, un mot avec un chiffre, ou plus long qu'un mot.
    'git commit -m "rotate bearer a1b2c3d4e5"',
    "the bearer abcdefghijklmnopqrstuvwxyz is valid",
    // `Bearer` en tête d'une ligne, même après un mot et un espace en fin de ligne d'avant.
    "Voici l'en-tête à envoyer \nBearer changeme",
  ],
});

/**
 * Des affectations composées sous un nom de secret (quatrième revue de la PR 842). Le masque d'avant
 * ne les prenait pas, faute d'un `=` collé au nom : elles ne sont pas dans le corpus différentiel,
 * mais elles sont masquées et refusées, comme `=`.
 */
export const AFFECTATIONS_COMPOSEES = avec(SECRETS, [
  'token ??= "§";',
  'token ||= "§";',
  'token &&= "§";',
  'token += "§";',
  "token -= '§'",
  "$token .= '§';",
  "$password //= '§';",
  "API_TOKEN ?= §",
  "api_key **= §",
  "secret <<= §",
  "secret >>= §",
  "secret >>>= §",
  "password *= §",
  "password /= §",
  "password %= §",
  "password &= §",
  "password |= §",
  "password ^= §",
]);
