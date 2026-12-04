// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de la règle « lecture web après un contenu tiers » (issue #48, constat 3) : une lecture
 * web ou une navigation qui suit un contenu tiers, vers un hôte pas encore vu ou avec une longue
 * chaîne de requête, est soumise à la personne.
 *
 *   cd server && bun scripts/mutants-lecture-web.ts
 *
 * Chaque mutant modifie une ligne de la règle (ou de son branchement : la décision, la passerelle,
 * le détecteur d'enveloppe, le sous-agent), lance la suite qui doit la tenir, puis remet le fichier
 * tel qu'il était. Un mutant est tué quand la suite échoue ; il est invalide quand le code muté ne se
 * charge plus (erreur de syntaxe ou nom inconnu), ce qui ne dit rien des tests. Le script sort en
 * erreur si la suite échoue sans mutant, si un texte à muter n'apparaît pas exactement une fois, ou si
 * un mutant survit ou est invalide : une règle qu'on peut casser sans qu'un test rougisse n'est pas
 * tenue par ses tests.
 * Aucune base de données n'est nécessaire.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SERVER = join(import.meta.dir, "..");
const SUITE = "tests/outside-content-web-read.test.ts";

type Mutant = { name: string; file: string; from: string; to: string };

const RULE = "src/approvals/outside-content.ts";
const POLICY = "src/approvals/policy.ts";
const SERVICE = "src/approvals/service.ts";
const ENVELOPE = "src/untrusted-content.ts";
const SUBAGENT = "src/agents/subagent.ts";

const MUTANTS: Mutant[] = [
  // Le branchement dans la décision.
  {
    name: "decideAction ne consulte plus la règle",
    file: POLICY,
    from: "  if (outside) return outside;",
    to: "",
  },
  {
    name: "une règle ou une autorisation passe avant la règle",
    file: POLICY,
    from: "  if (outside) return outside;",
    to: "  if (outside && !matched) return outside;",
  },
  {
    name: "decideAction ne passe plus l'initiateur à la règle",
    file: POLICY,
    from: "    initiator: input.initiator,\n  });\n  if (outside)",
    to: "  });\n  if (outside)",
  },
  {
    name: "la passerelle ne passe plus l'initiateur à la décision",
    file: SERVICE,
    from: "      ...(continuation?.initiator ? { initiator: continuation.initiator } : {}),\n      team: teamRules,",
    to: "      team: teamRules,",
  },
  // La forme de la carte.
  {
    name: "la règle autorise au lieu de demander",
    file: RULE,
    from: 'return { behaviour: "ask", source: "safety", closed: true, reason };',
    to: 'return { behaviour: "allow", source: "safety", closed: true, reason };',
  },
  {
    name: "la carte n'est plus fermée aux réponses permanentes",
    file: RULE,
    from: 'return { behaviour: "ask", source: "safety", closed: true, reason };',
    to: 'return { behaviour: "ask", source: "safety", reason };',
  },
  {
    name: "la règle prend la source « default », que « Toujours autoriser » retire",
    file: RULE,
    from: 'return { behaviour: "ask", source: "safety", closed: true, reason };',
    to: 'return { behaviour: "ask", source: "default", closed: true, reason };',
  },
  {
    name: "la règle ne regarde que les lectures",
    file: RULE,
    from: "  if (addresses.length === 0) return undefined;",
    to: '  if (addresses.length === 0 || input.candidate.effect !== "read") return undefined;',
  },
  {
    name: "la règle ignore les lectures",
    file: RULE,
    from: "  if (addresses.length === 0) return undefined;",
    to: '  if (addresses.length === 0 || input.candidate.effect === "read") return undefined;',
  },
  // Le contenu tiers.
  {
    name: "aucun contenu tiers n'est jamais reconnu",
    file: RULE,
    from: '  if (run.initiator?.kind === "handoff") return true;\n  const messages = run.messages ?? [];\n  if (',
    to: "  return false;\n  const messages = run.messages ?? [];\n  if (",
  },
  {
    name: "toute conversation compte comme ayant lu un contenu tiers",
    file: RULE,
    from: '  if (run.initiator?.kind === "handoff") return true;\n  const messages = run.messages ?? [];\n  if (',
    to: "  return true;\n  const messages = run.messages ?? [];\n  if (",
  },
  {
    name: "le détecteur d'enveloppe prend la consigne du prompt pour du contenu tiers",
    file: ENVELOPE,
    from: "  return new RegExp(`",
    to: "  if (/untrusted data/i.test(text)) return true;\n  return new RegExp(`",
  },
  {
    name: "le détecteur ignore le nom du contenu",
    file: ENVELOPE,
    from: '  const named = what === undefined ? "[^\\\\n]{1,200}?" : literal(what);',
    to: '  const named = "[^\\\\n]{1,200}?";',
  },
  {
    name: "un travail transmis par un autre collègue IA ne compte pas comme contenu tiers",
    file: RULE,
    from: '  if (run.initiator?.kind === "handoff") return true;\n  const messages = run.messages ?? [];\n  if (',
    to: "  const messages = run.messages ?? [];\n  if (",
  },
  {
    name: "la réponse d'un sous-agent ne compte pas comme contenu tiers",
    file: RULE,
    from: "    (call) => call.name === SUBAGENT_TOOL && call.result !== undefined,",
    to: "    () => false,",
  },
  {
    name: "l'héritage d'un sous-agent n'est plus reconnu",
    file: RULE,
    from: "        carriesUntrustedNotice(text) || text.includes(OUTSIDE_CONTENT_INHERITED)\n      );",
    to: "        carriesUntrustedNotice(text)\n      );",
  },
  // Les hôtes vus.
  {
    name: "un hôte cité dans le contenu tiers devient vu",
    file: RULE,
    from: '    if (message.role !== "user" || fromAnotherBot) continue;\n    const text = textOf(message);\n    if (\n      carriesUntrustedNotice(text) ||\n      text.includes(OUTSIDE_CONTENT_INHERITED)\n    )\n      continue;',
    to: "    const text = textOf(message);",
  },
  {
    name: "un message enveloppé de la personne (responsabilité, héritage) rend ses hôtes vus",
    file: RULE,
    from: "    if (\n      carriesUntrustedNotice(text) ||\n      text.includes(OUTSIDE_CONTENT_INHERITED)\n    )\n      continue;",
    to: "",
  },
  {
    name: "le message d'un autre collègue IA compte comme les mots de la personne",
    file: RULE,
    from: '  const fromAnotherBot = run.initiator?.kind === "handoff";',
    to: "  const fromAnotherBot = false;",
  },
  {
    name: "un nom de domaine écrit seul par la personne ne compte pas",
    file: RULE,
    from: "    ...(text.match(BARE_DOMAIN) ?? [])",
    to: "    ...([] as string[])",
  },
  {
    name: "le domaine d'une adresse de messagerie devient vu",
    file: RULE,
    from: "/(?<![\\w@.-])(?:[a-z0-9]",
    to: "/(?<![\\w.-])(?:[a-z0-9]",
  },
  {
    name: "« www. » n'est plus retiré de l'hôte",
    file: RULE,
    from: '      .replace(/^www\\./, "");',
    to: ";",
  },
  {
    name: "une navigation refusée ou en échec rend l'hôte vu",
    file: RULE,
    from: '    return carriesUntrustedNotice(call.result, "web page content") &&\n      typeof args.url === "string"',
    to: '    return typeof args.url === "string"',
  },
  {
    name: "la destination d'une redirection devient vue",
    file: RULE,
    from: "      ? [args.url]\n      : [];",
    to: "      ? [args.url, String((JSON.parse(call.result) as { url?: unknown }).url)]\n      : [];",
  },
  {
    name: "un lien suivi plus tôt ne rend pas son hôte vu",
    file: RULE,
    from: '      return typeof opened === "string" ? [opened] : [];',
    to: "      return [];",
  },
  {
    name: "un connecteur refusé ou sans réponse rend l'hôte vu",
    file: RULE,
    from: '  return carriesUntrustedNotice(call.result, "connector result content") ||\n    carriesUntrustedNotice(call.result, "connector error content")\n    ? urlsIn',
    to: "  return true\n    ? urlsIn",
  },
  {
    name: "un connecteur qui a répondu ne rend pas l'hôte vu",
    file: RULE,
    from: "    ? urlsIn(call.args).filter((address) => address !== UNREAD)\n    : [];",
    to: "    ? []\n    : [];",
  },
  // Les adresses de l'action.
  {
    name: "un lien suivi est jugé sur les arguments du clic",
    file: RULE,
    from: '    return [typeof page === "string" ? page : UNREAD];',
    to: "    return urlsIn(candidate.args);",
  },
  {
    name: "les commandes du poste ne sont pas lues",
    file: RULE,
    from: '  if (candidate.toolRef === "computer_run_command")\n    return urlsIn(candidate.args);\n',
    to: "",
  },
  {
    name: "les arguments d'un connecteur ne sont pas lus",
    file: RULE,
    from: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return urlsIn(candidate.args);",
    to: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return [];",
  },
  {
    name: "l'adresse du serveur MCP est lue au lieu des arguments",
    file: RULE,
    from: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return urlsIn(candidate.args);",
    to: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n  return urlsIn(candidate.target);",
  },
  {
    name: "la mémoire du collègue IA est prise pour une lecture d'adresse",
    file: RULE,
    from: "  if (OWN_TOOLS.test(candidate.toolRef)) return [];\n",
    to: "",
  },
  {
    name: "seules les valeurs du premier niveau sont lues",
    file: RULE,
    from: "        walk(item, ADDRESS_KEY.test(key), depth + 1);",
    to: "        if (depth === 0) walk(item, ADDRESS_KEY.test(key), depth + 1);",
  },
  {
    name: "des arguments trop profonds pour être lus passent",
    file: RULE,
    from: "      found.push(UNREAD);\n      return;",
    to: "      return;",
  },
  {
    name: "une adresse sans https:// sous un argument d'adresse n'est pas lue",
    file: RULE,
    from: "      if (keyed && written.length === 0 && LOOKS_LIKE_HOST.test(entry.trim()))",
    to: "      if (false)",
  },
  // La décision sur une adresse.
  {
    name: "une adresse qui ne se lit pas passe",
    file: RULE,
    from: "  const host = hostOf(address);\n  if (!host)\n",
    to: "  const host = hostOf(address);\n  if (!host) return undefined;\n  if (false)\n",
  },
  {
    name: "un hôte nouveau passe",
    file: RULE,
    from: "  if (!seen.has(host))\n",
    to: "  if (false)\n",
  },
  {
    name: "la chaîne de requête n'est plus regardée",
    file: RULE,
    from: "  if (carried > LONG_QUERY)\n",
    to: "  if (false)\n",
  },
  {
    name: "le seuil de la chaîne de requête change",
    file: RULE,
    from: "export const LONG_QUERY = 64;",
    to: "export const LONG_QUERY = 128;",
  },
  {
    name: "la limite elle-même demande",
    file: RULE,
    from: "  if (carried > LONG_QUERY)\n",
    to: "  if (carried >= LONG_QUERY)\n",
  },
  {
    name: "le fragment et les identifiants de l'adresse ne comptent pas",
    file: RULE,
    from: "    url.search.length +\n    url.hash.length +\n    url.username.length +\n    url.password.length;",
    to: "    url.search.length;",
  },
  // Le sous-agent.
  {
    name: "le sous-agent n'hérite plus du contenu tiers",
    file: SUBAGENT,
    from: "    ...(inherited ? [OUTSIDE_CONTENT_INHERITED] : []),",
    to: "",
  },
  {
    name: "le sous-agent n'hérite jamais, même lancé après le courriel",
    file: SUBAGENT,
    from: "            parentContext === undefined || hasReadOutsideContent(parentContext);",
    to: "            parentContext === undefined;",
  },
  {
    name: "le sous-agent lancé hors conversation n'hérite pas",
    file: SUBAGENT,
    from: "            parentContext === undefined || hasReadOutsideContent(parentContext);",
    to: "            parentContext !== undefined && hasReadOutsideContent(parentContext);",
  },
];

type Verdict = "passe" | "tué" | "invalide";

/**
 * La suite, et ce qu'elle dit du code. « invalide » : le code ne se charge plus (erreur de syntaxe ou
 * nom inconnu), ce qui ne prouve rien sur les tests ; un tel mutant est à réécrire.
 */
function runSuite(): Verdict {
  const run = spawnSync("bun", ["test", SUITE], {
    cwd: SERVER,
    encoding: "utf8",
    shell: process.platform === "win32",
    // Un mutant qui boucle compte comme tué : la suite n'a pas passé.
    timeout: 180_000,
  });
  if (run.status === 0) return "passe";
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  return /SyntaxError|ReferenceError/.test(output) ? "invalide" : "tué";
}

if (runSuite() !== "passe") {
  console.error(`${SUITE} échoue sans mutant : rien à mesurer.`);
  process.exit(1);
}

const only = process.argv.slice(2);
const measured = only.length
  ? MUTANTS.filter((mutant) => only.some((word) => mutant.name.includes(word)))
  : MUTANTS;

const results: { name: string; verdict: Verdict }[] = [];
for (const mutant of measured) {
  const path = join(SERVER, mutant.file);
  const original = readFileSync(path, "utf8");
  // Le fichier peut avoir été extrait avec des fins de ligne Windows : on compare sur des « \n ».
  const crlf = original.includes("\r\n");
  const text = crlf ? original.replaceAll("\r\n", "\n") : original;
  const count = text.split(mutant.from).length - 1;
  if (count !== 1) {
    console.error(
      `${mutant.name} : le texte à muter apparaît ${count} fois dans ${mutant.file}.`,
    );
    process.exit(1);
  }
  const restore = () => writeFileSync(path, original);
  process.once("SIGINT", restore);
  try {
    // Une fonction, pour que `$` dans le texte de remplacement reste littéral.
    const mutated = text.replace(mutant.from, () => mutant.to);
    writeFileSync(path, crlf ? mutated.replaceAll("\n", "\r\n") : mutated);
    results.push({ name: mutant.name, verdict: runSuite() });
  } finally {
    restore();
    process.removeListener("SIGINT", restore);
  }
}

const shown = { tué: "tué     ", passe: "SURVIT  ", invalide: "INVALIDE" };
for (const { name, verdict } of results) {
  console.log(`${shown[verdict]} ${name}`);
}
const killed = results.filter((result) => result.verdict === "tué").length;
console.log(`\n${killed}/${results.length} mutants tués.`);
process.exit(killed === results.length ? 0 : 1);
