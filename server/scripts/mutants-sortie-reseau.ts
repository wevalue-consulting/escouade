// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des voies de sortie réseau gardées par #51 : chaque garde ajoutée au préchargement du test
 * de sortie (`server/tests/support/egress-recorder.ts`) retirée, ou rendue trop stricte, une à la
 * fois. `egress-recorder.test.ts` doit échouer à chaque fois : l'appel planté pour la voie
 * (`egress-sonde.ts`) n'a plus la trace, l'erreur ou la forme qu'il attend.
 *
 *   bun server/scripts/mutants-sortie-reseau.ts         # depuis la racine
 *   bun server/scripts/mutants-sortie-reseau.ts 1 4     # seulement ces numéros
 *
 * Chaque mutant modifie un passage, lance la suite, puis remet le fichier octet pour octet. Un
 * mutant est tué quand au moins un test de la suite échoue : une erreur d'import ou un plantage ne
 * compte pas. Le script sort en erreur si la suite échoue sans mutant, si un texte à muter
 * n'apparaît pas une fois exactement, si le fichier n'est pas rendu tel quel, ou si un mutant
 * survit. Sans base de données : la suite n'en a pas besoin.
 *
 * Les suites tournent avec le `bun` qui lance ce script (`process.execPath`), pas celui du PATH. À
 * lancer sous Linux, comme la CI : les mesures du préchargement sont celles de l'image
 * `oven/bun:1.4.3`.
 *
 * Sur le modèle de `mutants-identite.ts`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");

const SUITE = "server/tests/egress-recorder.test.ts";
const PRELOAD = "server/tests/support/egress-recorder.ts";

type Mutant = {
  /** Ce que le mutant casse, dit comme une règle enfreinte. */
  name: string;
  from: string;
  to: string;
};

const MUTANTS: Mutant[] = [
  // Une adresse qui change d'une lecture à l'autre : la garde lit la boucle locale, le code natif
  // relirait l'adresse distante.
  {
    name: "net.Socket.connect passe l'objet d'origine : le code natif relit l'hôte",
    from: '  const copy = { ...first } as { lookup?: unknown };\n  if (typeof copy.lookup === "function") {\n    copy.lookup = guardedLookup(\n      "net.Socket.connect.lookup",',
    to: '  const copy = first as { lookup?: unknown };\n  if (typeof copy.lookup === "function") {\n    copy.lookup = guardedLookup(\n      "net.Socket.connect.lookup",',
  },
  {
    name: "Bun.connect passe l'objet d'origine : le code natif relit l'hôte",
    from: "    : { ...given }) as unknown as { unix?: string; hostname?: string };",
    to: "    : given) as unknown as { unix?: string; hostname?: string };",
  },
  {
    name: "Bun.udpSocket passe le connect d'origine : le code natif relit l'hôte",
    from: "      options.connect = { ...options.connect };\n",
    to: "",
  },
  // Un lookup personnalisé.
  {
    name: "net.Socket.connect ne garde plus un lookup personnalisé",
    from: '  if (typeof copy.lookup === "function") {\n    copy.lookup = guardedLookup(\n      "net.Socket.connect.lookup",',
    to: '  if (typeof copy.lookup === "function" && false) {\n    copy.lookup = guardedLookup(\n      "net.Socket.connect.lookup",',
  },
  {
    name: "dgram.createSocket ne garde plus un lookup personnalisé",
    from: "      args[0] = copy;\n",
    to: "",
  },
  {
    name: "le lookup gardé laisse passer toute adresse",
    from: "          if (attempt(api, each)) {",
    to: "          if (attempt(api, each) && false) {",
  },
  // Les résolutions seules.
  {
    name: "les résolutions du module node:dns partent",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: '  refuseResolution(dns, key, `dns.${key}`, "rappel");\n',
    to: "",
  },
  {
    name: "les résolutions d'un dns.Resolver partent",
    from:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      '  refuseResolution(dns.Resolver.prototype, key, `dns.${key}`, "rappel");\n',
    to: "",
  },
  {
    name: "les résolutions de dns.promises partent",
    from:
      // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
      '  refuseResolution(dns.promises, key, `dns.promises.${key}`, "promesse");\n',
    to: "",
  },
  {
    name: "les résolutions d'un dns.promises.Resolver partent",
    from: "  refuseResolution(\n    dns.promises.Resolver.prototype,",
    to: "  refuseResolution(\n    {},",
  },
  {
    name: "Bun.dns.lookup laisse passer tout nom",
    from: '  if (attempt("Bun.dns.lookup", args[0])) {',
    to: '  if (attempt("Bun.dns.lookup", args[0]) && false) {',
  },
  {
    name: "Bun.dns.lookup refuse aussi localhost",
    from: '  if (attempt("Bun.dns.lookup", args[0])) {',
    to: '  if (attempt("Bun.dns.lookup", args[0]) || true) {',
  },
  {
    name: "Bun.dns.prefetch laisse passer tout nom",
    from: '  if (attempt("Bun.dns.prefetch", args[0])) {',
    to: '  if (attempt("Bun.dns.prefetch", args[0]) && false) {',
  },
  {
    name: "les résolutions de Bun.dns partent",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: '  refuseResolution(bunDns, key, `Bun.dns.${key}`, "promesse");\n',
    to: "",
  },
  // Les clients natifs de Bun.
  {
    name: "new Bun.SQL ne juge plus ses hôtes",
    from: '      if (hosts) judgeAll("Bun.SQL", hosts);\n      return Reflect.construct(',
    to: "      return Reflect.construct(",
  },
  {
    name: "Bun.SQL sans new ne juge plus ses hôtes",
    from: '      if (hosts) judgeAll("Bun.SQL", hosts);\n      return Reflect.apply(',
    to: "      return Reflect.apply(",
  },
  {
    name: "new Bun.SQL passe ses arguments d'origine : le code natif relit l'hôte",
    from: "        copies,\n        newTarget,",
    to: "        args,\n        newTarget,",
  },
  {
    name: "Bun.SQL oublie les variables d'environnement",
    from: "  hosts.push(...sqlHostsFromEnvironment());\n",
    to: "",
  },
  {
    name: "Bun.SQL refuse aussi SQLite",
    from: '    options.adapter === "sqlite" ||\n    (address !== undefined && /^(:memory:|sqlite:|file:)/i.test(address))',
    to: "    false",
  },
  {
    name: "Bun.sql ne juge plus les variables d'environnement",
    from: "  apply(target, self, args) {\n    judgeDefaultSql();\n",
    to: "  apply(target, self, args) {\n",
  },
  {
    name: "Bun.S3Client se crée",
    from: 'replace(Bun, "S3Client", refusedClient("Bun.S3Client", bun.S3Client, true));\n',
    to: "",
  },
  {
    name: "les méthodes statiques de Bun.S3Client passent",
    from: "      if (statiques && !Object.hasOwn(target, key)) return value;",
    to: "      if (statiques) return value;",
  },
  {
    name: "Bun.s3 passe",
    from: 'replace(Bun, "s3", refusedClient("Bun.s3", bun.s3, false));\n',
    to: "",
  },
  {
    name: "Bun.RedisClient se crée",
    from: '  refusedClient("Bun.RedisClient", bun.RedisClient, true),',
    to: "  bun.RedisClient,",
  },
  {
    name: "Bun.redis passe",
    from: 'replace(Bun, "redis", refusedClient("Bun.redis", bun.redis, false));\n',
    to: "",
  },
  {
    name: "Bun.file lit un chemin s3://",
    from: '  if (isS3(args[0])) {\n    note({ api: "Bun.file", host: "" });',
    to: '  if (false) {\n    note({ api: "Bun.file", host: "" });',
  },
  {
    name: "Bun.write écrit vers un chemin s3://",
    from: '  if (isS3(args[0])) {\n    note({ api: "Bun.write", host: "" });',
    to: '  if (false) {\n    note({ api: "Bun.write", host: "" });',
  },
  // Bun.WebView.
  {
    name: "Bun.WebView.navigate passe",
    from: '    key === "close" ||\n',
    to: '    key === "close" ||\n    key === "navigate" ||\n',
  },
  {
    name: "Bun.WebView.evaluate passe",
    from: '    key === "close" ||\n',
    to: '    key === "close" ||\n    key === "evaluate" ||\n',
  },
  // Sous-processus et variables de proxy.
  {
    name: "un sous-processus est noté, puis lancé",
    from: "    throw new EgressRefused(api, launched);\n  };\n  return new Proxy(original, {\n    apply: (_target, _self, args) => refuse(args),",
    to: "    return launched as never;\n  };\n  return new Proxy(original, {\n    apply: (_target, self, args) => (refuse(args), Reflect.apply(original as Callable, self, args)),",
  },
  {
    name: "process.env accepte l'écriture d'une variable de proxy",
    from: "  set(target, key, value) {\n    refuseProxyWrite(key);\n",
    to: "  set(target, key, value) {\n",
  },
  {
    name: "process.env accepte l'effacement d'une variable de proxy",
    from: "  deleteProperty(target, key) {\n    refuseProxyWrite(key);\n",
    to: "  deleteProperty(target, key) {\n",
  },
  {
    name: "process.env accepte la redéfinition d'une variable de proxy",
    from: "  defineProperty(target, key, descriptor) {\n    refuseProxyWrite(key);\n",
    to: "  defineProperty(target, key, descriptor) {\n",
  },
  {
    name: "le relevé de sortie ne note plus un changement par Bun.env",
    from: 'process.on("exit", () =>',
    to: 'process.on("beforeExit", () =>',
  },
];

const RUN_TIMEOUT_MS = 5 * 60 * 1000;

function runSuite(): { ok: boolean; failedTests: number } {
  const run = spawnSync(process.execPath, ["test", SUITE], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  const failed = output.match(/^\s*(\d+) fail$/m);
  return {
    ok: run.status === 0,
    failedTests: failed ? Number(failed[1]) : 0,
  };
}

const only = process.argv
  .slice(2)
  .map(Number)
  .filter((n) => Number.isInteger(n) && n > 0);
const chosen = MUTANTS.map((mutant, index) => ({
  ...mutant,
  n: index + 1,
})).filter((mutant) => only.length === 0 || only.includes(mutant.n));

const path = join(ROOT, PRELOAD);
const original = readFileSync(path);

// Chaque texte à muter, une fois exactement, avant de lancer quoi que ce soit.
for (const mutant of chosen) {
  const count = original.toString("utf8").split(mutant.from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.n}. ${mutant.name} : le texte à muter apparaît ${count} fois dans ${PRELOAD}.`,
    );
    process.exit(1);
  }
}

// La suite passe sans mutant : un mutant « tué » par une suite déjà rouge ne prouve rien.
if (!runSuite().ok) {
  console.error(`${SUITE} échoue sans mutant : rien à mesurer.`);
  process.exit(1);
}
console.log(`référence verte : ${SUITE}`);

const results: { n: number; name: string; killed: boolean }[] = [];
for (const mutant of chosen) {
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    writeFileSync(
      path,
      original.toString("utf8").replace(mutant.from, mutant.to),
    );
    const killed = runSuite().failedTests > 0;
    results.push({ n: mutant.n, name: mutant.name, killed });
    // Au fil de l'eau : une série interrompue garde ce qu'elle a déjà mesuré.
    console.log(
      `${killed ? "tué    " : "SURVIT "} ${String(mutant.n).padStart(2)}. ${mutant.name}`,
    );
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
  if (!readFileSync(path).equals(original)) {
    console.error(`${PRELOAD} n'a pas été rendu tel quel.`);
    process.exit(1);
  }
}

const survivors = results.filter((result) => !result.killed);
console.log(
  `\n${results.length - survivors.length}/${results.length} mutants tués.`,
);
process.exit(survivors.length === 0 ? 0 : 1);
