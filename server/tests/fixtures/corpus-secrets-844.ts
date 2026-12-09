// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: des commandes telles que le collègue IA les écrit, pas des gabarits.
/**
 * Escouade (#844) : les trous du masque des secrets, antérieurs à #483, relevés sur l'issue 844 et
 * par les revues de la PR 842. Chaque texte porte un secret que le masque laissait lisible, au
 * registre comme sur la carte, et que le refus avant la carte ne voyait pas toujours. Il est écrit
 * avec le secret qu'il porte : le masque doit le cacher en entier.
 *
 * Ces textes ne vont pas dans `corpus-secrets-483.ts` : le test différentiel y demande que le
 * repérage d'avant #483 (`masque-avant-483.ts`) les voie, et ce sont justement ceux qu'il manquait.
 */

/** Un texte, et le secret qu'il porte. */
export type SecretDansUnTexte = readonly [texte: string, secret: string];

export const CORPUS_SECRETS_844: Record<string, readonly SecretDansUnTexte[]> =
  {
    // Le corps de l'issue.
    issue: [
      ['{"password": "hunter2"}', "hunter2"],
      [
        `curl -d '{"password":"hunter2"}' https://api.example.org/login`,
        "hunter2",
      ],
      ["https://admin:hunter2@depot.example.org/", "hunter2"],
      [
        "git clone https://admin:Sup3rS3cret@git.example.org/depot.git",
        "Sup3rS3cret",
      ],
      [
        "curl -H Authorization:\\ Bearer\\ zz844abc https://api.example.org",
        "zz844abc",
      ],
      ['token = os.getenv("TOKEN", "zz844abc")', "zz844abc"],
      ["Bearer Bearer zz844abc", "zz844abc"],
      [
        "Authorization: Bearer Bearer ghp_R4nd0mT0k3nAbC123",
        "ghp_R4nd0mT0k3nAbC123",
      ],
      [
        "http --auth-type bearer --auth zz844abc https://api.example.org",
        "zz844abc",
      ],
    ],
    // Troisième revue de la PR 842 : le mot de secret n'est pas le dernier du nom, ou le nom est court.
    noms: [
      [
        "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYzz844",
        "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzz844",
      ],
      [
        "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYzz844",
        "wJalrXUtnFEMI/K7MDENG/bPxRfiCYzz844",
      ],
      ["access_key=AKIAZZ844EXAMPLE", "AKIAZZ844EXAMPLE"],
      [
        "private_key=MIIEvQIBADANBgkqhkiG9w0zz844",
        "MIIEvQIBADANBgkqhkiG9w0zz844",
      ],
      ["passwd=hunter2", "hunter2"],
      ["pwd=hunter2", "hunter2"],
      ["DB_PASS=hunter2", "hunter2"],
      ["export DB_PASSWORD_PROD=hunter2", "hunter2"],
      ["mot_de_passe=hunter2", "hunter2"],
      ["mdp: hunter2", "hunter2"],
      ["APP_KEY=base64:zz844abcdef", "base64:zz844abcdef"],
    ],
    // Une valeur séparée de son option par une espace.
    options: [
      ["docker login --password hunter2 registry.example.org", "hunter2"],
      ["docker login -u admin -p hunter2 registry.example.org", "hunter2"],
      ["sshpass -p hunter2 ssh admin@hote", "hunter2"],
      ["mysql -u root -phunter2 base", "hunter2"],
      ["mariadb -u root -phunter2 base", "hunter2"],
      ["curl -u user:hunter2 https://api.example.org", "hunter2"],
      ["curl -su user:hunter2 https://api.example.org", "hunter2"],
      ["curl --user user:hunter2 https://api.example.org", "hunter2"],
      ["curl --user=user:hunter2 https://api.example.org", "hunter2"],
      ["curl -b session=zz844abc https://example.org", "zz844abc"],
      ["redis-cli -a hunter2 ping", "hunter2"],
      ["mongosh -u admin -p hunter2", "hunter2"],
      ["http -a user:hunter2 https://api.example.org", "hunter2"],
      [
        "gh auth login --with-token < jeton.txt && tool --api-key zz844abc",
        "zz844abc",
      ],
      ["vault login --client-secret zz844abc", "zz844abc"],
      // Une valeur jamais fermée emporte la suite : dans le doute, elle est masquée.
      ["curl -u(x --password zz844abc", "zz844abc"],
      ['curl -b "x --password zz844abc', "zz844abc"],
    ],
    // Un `@` non encodé dans le mot de passe d'une adresse.
    adresses: [
      ["postgres://app:P@ssw0rd@db/app", "ssw0rd"],
      [
        "git clone https://admin:Sup3r@S3cret@git.example.org/depot.git",
        "S3cret",
      ],
    ],
    // Les autres schémas d'un en-tête.
    entetes: [
      ["Authorization: Basic dXNlcjpodW50ZXIy", "dXNlcjpodW50ZXIy"],
      ["Authorization: token zz844tok", "zz844tok"],
      [
        'curl -H "Authorization: token zz844abc" https://api.github.com/user',
        "zz844abc",
      ],
      ["Authorization: zz844abcdef", "zz844abcdef"],
      ["Proxy-Authorization: Basic dXNlcjpodW50ZXIy", "dXNlcjpodW50ZXIy"],
      ["Authorization: Basic 'dXNlcjpodW50ZXIy'", "dXNlcjpodW50ZXIy"],
      ['Authorization: Basic "dXNlcjpodW50ZXIy" suite', "dXNlcjpodW50ZXIy"],
      ["Cookie: session=8f2a9c1e4b7d", "8f2a9c1e4b7d"],
      [
        'curl -H "Cookie: theme=sombre; session=8f2a9c1e4b7d" https://example.org',
        "8f2a9c1e4b7d",
      ],
      ["Set-Cookie: sid=8f2a9c1e4b7d; HttpOnly", "8f2a9c1e4b7d"],
      ["Authorization: Bearer token=zz844a;zz844b", "zz844b"],
    ],
    // Un nom entre guillemets ou entre crochets.
    guillemets: [
      ['os.environ["API_KEY"] = "sk-live-zz844abc"', "sk-live-zz844abc"],
      ['ENV["TOKEN"] = "zz844abc"', "zz844abc"],
      ["'api_key' => 'sk-live-zz844abc'", "sk-live-zz844abc"],
      ['{"api_key": "sk-live-zz844abc", "model": "x"}', "sk-live-zz844abc"],
      ["define('DB_PASSWORD', 'hunter2');", "hunter2"],
      ['os.environ.setdefault("TOKEN", "zz844abc")', "zz844abc"],
    ],
    // Les affectations composées, fermées par la PR 842 : elles restent masquées.
    composees: [
      ['token ||= "zz844abc"', "zz844abc"],
      ['token += "zz844abc"', "zz844abc"],
    ],
    // Go typé, et les autres déclarations et opérateurs qui laissaient la valeur lisible.
    code: [
      ['var token string = "zz844abc"', "zz844abc"],
      ['token := "zz844abc"', "zz844abc"],
      ['password: str = "hunter2"', "hunter2"],
      ['password: Optional[str] = "hunter2"', "hunter2"],
      ['let token: &str = "zz844abc";', "zz844abc"],
      ['password: str =\n    "hunter2"', "hunter2"],
      ['if password == "hunter2":', "hunter2"],
      ["$password => 'hunter2',", "hunter2"],
      ['password = "correct horse battery staple"', "horse battery staple"],
      ['echo "password=correct horse"', "horse"],
      ['PASSWORD="\nhunter2"', "hunter2"],
      ['password = """\nhunter2\n"""', "hunter2"],
      ['const token = process.env.TOKEN || "zz844abc";', "zz844abc"],
      [
        'api_key = os.environ.get("API_KEY") or "sk-live-zz844abc"',
        "sk-live-zz844abc",
      ],
      [
        'const token = process.env.GITHUB_TOKEN\n  ? process.env.GITHUB_TOKEN.trim()\n  : "zz844abc";',
        "zz844abc",
      ],
      [
        'client = OpenAI(api_key=os.environ.get("OPENAI_API_KEY")\n    if "OPENAI_API_KEY" in os.environ else "sk-live-zz844abc")',
        "sk-live-zz844abc",
      ],
      ['token = a || password = "hunter2"', "hunter2"],
      ["export TOKEN=$VAULT_TOKEN # ou zz844abc", "zz844abc"],
      ["token: Bearer zz844abc", "zz844abc"],
      ["password: |\n  hunter2\n  zz844abc\nuser: admin", "zz844abc"],
      ['headers["Authorization"] = "Bearer " + "zz844abc"', "zz844abc"],
      ["pwd=\n  password: hunter2", "hunter2"],
      // Une autre fin de ligne qu'un `\n` : un retour chariot seul, U+2028, puis le repli.
      ['const token = process.env.TOKEN\r|| "zz844abc"', "zz844abc"],
      ['const token = process.env.TOKEN\u2028  || "zz844abc"', "zz844abc"],
      [
        'api_key = os.environ.get("API_KEY")\n# repli\ror "zz844abc"',
        "zz844abc",
      ],
      ["my $token = get_token()\n    // 'zz844abc';", "zz844abc"],
    ],
    // Texte libre, en français ou en anglais.
    phrases: [
      ["mon mot de passe est hunter2", "hunter2"],
      ["Mon mot de passe est « correct horse »", "horse"],
      ["le jeton : zz844abc", "zz844abc"],
      ["la clé d'API : sk-live-zz844abc", "sk-live-zz844abc"],
      ["My password is hunter2", "hunter2"],
      ["The API key is zz844abc, keep it safe.", "zz844abc"],
      ["Le code secret est le suivant : 4829", "4829"],
    ],
    // Des jetons de forme connue, sans nom de secret devant eux.
    jetons: [
      [
        "git push https://ghp_R4nd0mT0k3nAbC123@github.com/org/depot.git",
        "ghp_R4nd0mT0k3nAbC123",
      ],
      ["voici ghp_R4nd0mT0k3nAbC123 pour le dépôt", "ghp_R4nd0mT0k3nAbC123"],
      ["clé : AKIAZZ844ZZ844ZZ844Z", "AKIAZZ844ZZ844ZZ844Z"],
      [
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6ejg0NCJ9.c2lnbmF0dXJl",
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6ejg0NCJ9.c2lnbmF0dXJl",
      ],
      ["xoxb-1234567890-zz844abcdef", "xoxb-1234567890-zz844abcdef"],
      ["glpat-zz844abcdefghijklmnopq", "glpat-zz844abcdefghijklmnopq"],
      ["sk-proj-Zz844AbCdEfGhIjKlMnOpQr", "sk-proj-Zz844AbCdEfGhIjKlMnOpQr"],
      ["sk_live_zz844abcdefghij", "sk_live_zz844abcdefghij"],
      [
        "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEzz844\n-----END OPENSSH PRIVATE KEY-----",
        "b3BlbnNzaC1rZXktdjEzz844",
      ],
    ],
  };

/** Les noms de champ que la règle des noms ne masquait pas (`approvalPreview`). */
export const CHAMPS_SECRETS_844 = [
  "api_key",
  "apiKey",
  "x-api-key",
  "X-Api-Key",
  "private_key",
  "access_key",
  "secret_access_key",
  "AWS_SECRET_ACCESS_KEY",
  "passwd",
  "pwd",
  "DB_PASS",
  "mdp",
  "jeton",
  "mot_de_passe",
  "signing_key",
  "encryption_key",
] as const;

/**
 * Ce que #844 laisse passer : ni masqué ni refusé, avant comme après. Un nom qui dit ce qu'est un
 * secret sans le porter, une option qui ne prend pas de valeur, une variable, une phrase ordinaire.
 */
export const SANS_SECRET_844 = [
  "docker login -u admin --password-stdin registry.example.org",
  "echo $REGISTRY_PASSWORD | docker login -u admin --password-stdin registry.example.org",
  "ansible-playbook --ask-pass site.yml",
  "ansible-playbook site.yml --vault-password-file .vault",
  "gpg --passphrase-fd 0 --batch",
  "mysql -u root -p base",
  "psql --password --host db.example.org app",
  "ssh -p 2222 admin@hote",
  "docker run -p 5432:5432 -u 1000 postgres",
  "curl -u $USER:$PASS https://api.example.org",
  'curl -u "$(cat identifiants)" https://api.example.org',
  "ssh://git@depot.example.org:22/depot.git",
  // Un jeton déjà masqué se relit tel quel, avec ses espaces.
  "Bearer\t[private value]",
  "Bearer\n[private value]",
  "Authorization: Bearer  [private value]",
  'curl -H "Authorization: token $GITHUB_TOKEN" https://api.github.com/user',
  'curl -H "Cookie: session=$SESSION" https://example.org',
  'headers = {"Authorization": "Basic " + identifiants}',
  "headers = {'Authorization': 'token ' + jeton}",
  "curl -b cookies.txt https://example.org",
  "psql postgres://app:${DB_PASSWORD}@db:5432/app",
  "git clone https://github.com/org/depot.git",
  "docker build --secret id=npmrc,src=.npmrc .",
  "export PWD=/home/user",
  "primary_key = True",
  "cache_key = f'user:{id}'",
  "public_key = load_pem_public_key(data)",
  "api_key_name = 'X-API-Key'",
  "token_type = 'bearer'",
  "The password is incorrect.",
  "Votre mot de passe est expiré.",
  "Le mot de passe est trop court.",
  "Le token est valide pendant une heure.",
  "La clé d'API est dans le coffre.",
  "Your API key is stored in the vault.",
  "if token is None:",
  "fields = ['username', 'password']",
  'fields = ["password", "username"]',
  'settings.get("api_key", None)',
  "app.use(session({ cookie: { secure: true } }))",
  "curl -s https://api.example.org/sante && docker run -u app:app image",
  "curl -s https://api.example.org/sante\ndocker run -u app:app image",
  "max_tokens=1024",
  "next_page_token=abc",
  "passengers=4",
  "bypass=true",
] as const;
