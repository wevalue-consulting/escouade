// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : les mutants de l'isolement par le noyau du lecteur de documents
 * (`server/src/documents/kernel-sandbox.ts`). Un mutant par voie qu'un oubli rouvrirait :
 *  - l'oubli : la fermeture n'isole plus, l'enfant des PDF lit sans s'être isolé (celui des documents
 *    bureautiques a le sien dans `mutants-lecture-bureautique.ts`) ;
 *  - seccomp : une socket, un programme lancé, un processus créé par `clone`, la mémoire ou un signal
 *    d'un autre processus, un appel de l'ABI x32 ou d'une autre architecture, `io_uring`, un
 *    changement de droits ;
 *  - Landlock : un droit d'écrire, la racine lisible, tout `/proc` lisible, la racine du dépôt lisible
 *    par le dossier du script, TCP ou les renommages hors de sa prise en charge.
 *
 *   cd server && bun scripts/mutants-lecture-isolee.ts        # tous
 *   cd server && bun scripts/mutants-lecture-isolee.ts 2 5    # les numéros donnés
 *
 * Tous sont tués sur tout système, macOS compris : le filtre est rejoué par un interprète BPF et les
 * règles lues chemin par chemin dans `lecture-isolee.test.ts`. Un seul garde n'a pas de mutant ici :
 * la vérification, au second temps, que Landlock est en place (`parentReadable`). Seul un noyau Linux
 * la met à l'épreuve (le test « une marque de relance posée sans Landlock ») : sous macOS, le mutant
 * survivrait sans rien dire du code.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const KERNEL = "server/src/documents/kernel-sandbox.ts";
const SANDBOX = "server/src/documents/pdf-child-sandbox.ts";
const PDF_CHILD = "server/src/documents/pdf-text-child.ts";

const SUITE = "server/tests/lecture-isolee.test.ts";
const PDF_TEXT_SUITE = "server/tests/pdf-text.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "la fermeture du réseau n'isole plus le lecteur par le noyau",
    group: "oubli",
    file: SANDBOX,
    from: "  confineTheReader();\n  closeTheWebApis();\n",
    to: "  closeTheWebApis();\n",
    suites: [SUITE],
  },
  {
    name: "l'enfant des PDF lit le document sans s'être isolé",
    group: "oubli",
    file: PDF_CHILD,
    from: "\ncloseTheNetwork();\n",
    to: "\n",
    suites: [PDF_TEXT_SUITE, SUITE],
  },
  {
    name: "le lecteur crée une socket",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "socket", refuse: EACCES },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur lance un programme",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "execve", refuse: EACCES },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "clone crée un processus, pas seulement un fil",
    group: "seccomp",
    file: KERNEL,
    from: "        [JSET_K, 1, 0, CLONE_THREAD],",
    to: "        [JSET_K, 1, 1, CLONE_THREAD],",
    suites: [SUITE],
  },
  {
    name: "le lecteur lit la mémoire d'un autre processus par ptrace",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "ptrace", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur envoie un signal à n'importe quel processus",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "kill", self: true },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur envoie un signal à tout son groupe (kill de 0)",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "kill", self: true },\n',
    to: '  { syscall: "kill", self: true, orZero: true },\n',
    suites: [SUITE],
  },
  {
    name: "un appel de l'ABI x32 passe à côté des numéros du filtre",
    group: "seccomp",
    file: KERNEL,
    from: "      [JGE_K, 0, 1, X32_SYSCALL_BIT],",
    to: "      [JGE_K, 0, 1, 0xffffffff],",
    suites: [SUITE],
  },
  {
    name: "un appel d'une autre architecture n'est pas tué",
    group: "seccomp",
    file: KERNEL,
    from: "    [JEQ_K, 1, 0, AUDIT_ARCH[arch]],",
    to: "    [JEQ_K, 1, 1, AUDIT_ARCH[arch]],",
    suites: [SUITE],
  },
  {
    name: "io_uring ouvre des sockets et des fichiers sans passer par le filtre",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "io_uring_setup", refuse: ENOSYS },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change les droits d'un fichier, que Landlock ne refuse pas",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "fchmodat", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur écrit dans le code du serveur",
    group: "Landlock",
    file: KERNEL,
    from: "    ...code.map((path) => ({ path, access: READ })),",
    to: "    ...code.map((path) => ({ path, access: READ | FS.WRITE_FILE | FS.MAKE_REG })),",
    suites: [SUITE],
  },
  {
    name: "tout le système de fichiers se lit depuis la racine",
    group: "Landlock",
    file: KERNEL,
    from: '    { path: "/", access: FS.READ_DIR },',
    to: '    { path: "/", access: READ },',
    suites: [SUITE],
  },
  {
    name: "le /proc de tous les processus se lit, environnement du serveur compris",
    group: "Landlock",
    file: KERNEL,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "    { path: `/proc/${places.pid}`, access: READ, pin: true },",
    to: '    { path: "/proc", access: READ, pin: true },',
    suites: [SUITE],
  },
  {
    name: "le dossier du script ouvre la racine du dépôt ou server/, .env compris",
    group: "Landlock",
    file: KERNEL,
    from: '  if (scriptDir !== root && scriptDir !== server && scriptDir !== "/") {',
    to: '  if (scriptDir !== "/") {',
    suites: [SUITE],
  },
  {
    name: "Landlock ne prend pas en charge TCP : une connexion passerait sans seccomp",
    group: "Landlock",
    file: KERNEL,
    from: "  return abi >= 4 ? 0b11n : 0n;",
    to: "  return 0n;",
    suites: [SUITE],
  },
  {
    name: "Landlock ne prend pas en charge les renommages entre dossiers (REFER)",
    group: "Landlock",
    file: KERNEL,
    from: "  if (abi >= 2) rights |= FS.REFER;\n",
    to: "",
    suites: [SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
