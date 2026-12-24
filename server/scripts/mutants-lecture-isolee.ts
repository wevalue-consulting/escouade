// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : les mutants de l'isolement par le noyau du lecteur de documents
 * (`server/src/documents/kernel-sandbox.ts`). Un mutant par voie qu'un oubli rouvrirait :
 *  - l'oubli : la fermeture n'isole plus, l'enfant des PDF lit sans s'être isolé (celui des documents
 *    bureautiques a le sien dans `mutants-lecture-bureautique.ts`) ;
 *  - sans isolement : l'enfant sort en erreur ou lit quand même, au lieu de rendre `unconfined` ; un
 *    lanceur prend ce refus pour un échec, ou n'écrit rien au journal ; la personne n'est pas envoyée
 *    vers un administrateur ; la vérification que Landlock est en place au second temps
 *    (`landlockHolds`) se contente d'une marque ;
 *  - seccomp : une socket, une paire de sockets en datagramme ou d'une autre famille qu'`AF_UNIX`, un
 *    programme lancé, un processus créé par `clone`, la mémoire ou un signal d'un autre processus,
 *    un appel de l'ABI x32 ou d'une autre architecture, `io_uring`, un changement de droits (par
 *    `chmod`, `fchmod` ou `fchmodat`) ou d'attributs (par `ioctl` ou `file_setattr`), un fichier
 *    rendu immuable, un sous-volume btrfs, le trousseau de l'utilisateur. Chaque règle a de plus sa
 *    ligne dans le test, qui échoue si une règle n'en a pas : retirer n'importe quelle règle de
 *    `SECCOMP_RULES` la fait échouer ;
 *  - seccomp, pour un noyau où Landlock ne couvre pas tout : tronquer (`truncate`, `ftruncate`,
 *    `creat`, `O_TRUNC` par `open` et `openat`, `openat2`), désigner le serveur pour les signaux d'un
 *    descripteur (`fcntl` `F_SETOWN`, `F_SETSIG`, `F_SETOWN_EX`, `ioctl` `FIOSETOWN`) ;
 *  - fils et capacités : le filtre posé sans `SECCOMP_FILTER_FLAG_TSYNC`, sur le seul fil qui le
 *    demande ; un fil sans le filtre, sans `no_new_privs` ou avec des capacités qui passe pour isolé
 *    au second temps ; des capacités gardées à la relance ;
 *  - Landlock : un droit d'écrire, la racine lisible, tout `/proc` lisible, la racine du dépôt lisible
 *    par le dossier du script, TCP ou les renommages hors de sa prise en charge.
 *
 *   cd server && bun scripts/mutants-lecture-isolee.ts        # tous
 *   cd server && bun scripts/mutants-lecture-isolee.ts 2 5    # les numéros donnés
 *
 * Tous sont tués sur tout système, macOS compris : le filtre est rejoué par un interprète BPF, les
 * règles lues chemin par chemin, `landlockHolds` joué avec chaque issue, la pose du filtre et le
 * retrait des capacités joués avec une bibliothèque C factice, la vérification des fils avec des
 * `status` écrits à la main, et un enfant dont l'isolement échoue
 * (`tests/fixtures/pdf-children/unconfined.ts`) lancé par les deux lanceurs, dans
 * `lecture-isolee.test.ts`. Sous Linux, `TSYNC` retiré est tué deux fois de plus : le second temps
 * trouve un fil sans filtre et rend `unconfined`, et l'observation des vrais enfants, fil par fil
 * (au moins deux), voit ce fil.
 *
 * Quatre lignes de `kernel-sandbox.ts` n'ont pas de mutant ici :
 *  - l'appel de `landlockHolds` au second temps. Seul un noyau Linux le met à l'épreuve, par le test
 *    « une marque de relance posée sans Landlock », qui lance l'enfant avec `no_new_privs` déjà posé
 *    (`setpriv`) : sans l'appel, seccomp s'y poserait, et l'enfant lirait. Sous macOS, le mutant
 *    survivrait sans rien dire du code ;
 *  - l'appel de `threadsNotConfined` au second temps : une garde derrière `TSYNC`. Tant que le
 *    drapeau est là, chaque fil a le filtre, et rien ne la met à l'épreuve ; sans les deux,
 *    l'observation des vrais enfants échoue sous Linux ;
 *  - l'appel de `dropCapabilities` au premier temps : la CI et les images ne tournent pas en root,
 *    et l'enfant n'y a aucune capacité à retirer. Sans l'appel, un serveur lancé en root ne lirait
 *    plus : la vérification des fils au second temps rendrait `unconfined` ;
 *  - la taille passée à `landlock_create_ruleset` (8, 16 ou 24 octets selon la version) : fixée à 8,
 *    elle ferait perdre sans bruit le TCP et la portée des signaux de Landlock, que le filtre seccomp
 *    refuse aussi. Aucun test ne la lit.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const KERNEL = "server/src/documents/kernel-sandbox.ts";
const SANDBOX = "server/src/documents/pdf-child-sandbox.ts";
const PDF_CHILD = "server/src/documents/pdf-text-child.ts";
const PDF_TEXT = "server/src/documents/pdf-text.ts";
const OFFICE_TEXT = "server/src/documents/office-text.ts";

const SUITE = "server/tests/lecture-isolee.test.ts";
const PDF_TEXT_SUITE = "server/tests/pdf-text.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "la fermeture du réseau n'isole plus le lecteur par le noyau",
    group: "oubli",
    file: SANDBOX,
    from: "  try {\n    confine();\n  } catch {\n    refuseUnconfined();\n  }\n  closeTheWebApis();\n",
    to: "  closeTheWebApis();\n",
    suites: [SUITE],
  },
  {
    name: "un isolement impossible fait sortir l'enfant en erreur, et la personne lit « sans doute endommagé »",
    group: "sans isolement",
    file: SANDBOX,
    from: "  try {\n    confine();\n  } catch {\n    refuseUnconfined();\n  }\n",
    to: "  confine();\n",
    suites: [SUITE],
  },
  {
    name: "un isolement impossible est passé sous silence, et l'enfant lit quand même",
    group: "sans isolement",
    file: SANDBOX,
    from: "  } catch {\n    refuseUnconfined();\n  }\n",
    to: "  } catch {}\n",
    suites: [SUITE],
  },
  {
    name: "le lanceur des PDF prend « unconfined » pour un échec de lecture",
    group: "sans isolement",
    file: PDF_TEXT,
    from: '  "scanned",\n  "unconfined",\n]);',
    to: '  "scanned",\n]);',
    suites: [SUITE],
  },
  {
    name: "le lanceur des documents prend « unconfined » pour un échec de lecture",
    group: "sans isolement",
    file: OFFICE_TEXT,
    from: '  "malformed",\n  "unconfined",\n]);',
    to: '  "malformed",\n]);',
    suites: [SUITE],
  },
  {
    name: "le lanceur des PDF n'écrit rien au journal quand l'enfant n'a pas pu s'isoler",
    group: "sans isolement",
    file: PDF_TEXT,
    from: '    if (reply.reason === "unconfined") logUnconfinedReader("pdf");\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lanceur des documents n'écrit rien au journal quand l'enfant n'a pas pu s'isoler",
    group: "sans isolement",
    file: OFFICE_TEXT,
    from: '    if (reply.reason === "unconfined") logUnconfinedReader("office");\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "la personne lit que le PDF n'a pas pu être lu, sans être envoyée vers un administrateur",
    group: "sans isolement",
    file: PDF_TEXT,
    from: '  unconfined: "attachment.reader_unconfined",',
    to: '  unconfined: "attachment.pdf_failed",',
    suites: [SUITE],
  },
  {
    name: "une marque de relance suffit : Landlock compte pour en place sur toute erreur",
    group: "sans isolement",
    file: KERNEL,
    from: '    return (error as { code?: unknown }).code === "EACCES";',
    to: "    return true;",
    suites: [SUITE],
  },
  {
    name: "une marque de relance suffit : Landlock compte pour en place quand le parent se lit",
    group: "sans isolement",
    file: KERNEL,
    from: '    return (error as { code?: unknown }).code === "EACCES";\n  }\n  return false;\n}',
    to: '    return (error as { code?: unknown }).code === "EACCES";\n  }\n  return true;\n}',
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
    name: "le lecteur change les droits d'un fichier par chmod (x86-64, celui de la bibliothèque C), que Landlock ne refuse jamais",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "chmod", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change les droits d'un fichier ouvert en lecture seule (fchmod)",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "fchmod", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur lit le trousseau de l'utilisateur, qu'il partage avec le serveur (keyctl)",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "keyctl", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur agit sur la mémoire d'un autre processus (process_madvise)",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "process_madvise", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "une paire de sockets en datagramme se crée : elle enverrait à toute socket Unix nommée",
    group: "seccomp",
    file: KERNEL,
    from: "      { arg: 1, hasNoBit: SOCK_DGRAM },\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une paire de sockets d'une autre famille qu'AF_UNIX se crée (TIPC)",
    group: "seccomp",
    file: KERNEL,
    from: "      { arg: 0, equals: AF_UNIX },\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "une valeur attendue par une condition refuse, et toute autre passe",
    group: "seccomp",
    file: KERNEL,
    from: "            ? [JEQ_K, 0, toRefusal, condition.equals]",
    to: "            ? [JEQ_K, toRefusal, 0, condition.equals]",
    suites: [SUITE],
  },
  {
    name: "une valeur attendue par une condition est lue bit à bit : toute famille impaire passe",
    group: "seccomp",
    file: KERNEL,
    from: "            ? [JEQ_K, 0, toRefusal, condition.equals]",
    to: "            ? [JSET_K, 0, toRefusal, condition.equals]",
    suites: [SUITE],
  },
  {
    name: "une règle à conditions saute mal : les appels qui la suivent tombent sur son refus",
    group: "seccomp",
    file: KERNEL,
    from: "      program.push([JEQ_K, 0, 2 * count + 2, nr]);",
    to: "      program.push([JEQ_K, 0, 2 * count + 1, nr]);",
    suites: [SUITE],
  },
  {
    name: "un bit interdit par une condition laisse passer au lieu de refuser",
    group: "seccomp",
    file: KERNEL,
    from: "            : [JSET_K, toRefusal, 0, condition.hasNoBit],",
    to: "            : [JSET_K, 0, toRefusal, condition.hasNoBit],",
    suites: [SUITE],
  },
  {
    name: "une condition manquée saute au-delà du refus, dans la règle suivante",
    group: "seccomp",
    file: KERNEL,
    from: "        const toRefusal = 2 * (count - index) - 1;",
    to: "        const toRefusal = 2 * (count - index);",
    suites: [SUITE],
  },
  {
    name: "le lecteur tronque un fichier par son chemin (avant Landlock 3)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  { syscall: "truncate", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur tronque un descripteur",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  { syscall: "ftruncate", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur crée ou vide un fichier par creat (x86-64)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  { syscall: "creat", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur ouvre avec O_TRUNC, même en lecture seule",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: "const O_WRITE_OR_TRUNCATE = 0o1 | 0o2 | 0o1000;",
    to: "const O_WRITE_OR_TRUNCATE = 0o1 | 0o2;",
    suites: [SUITE],
  },
  {
    name: "openat n'est plus lu : O_TRUNC passe",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  {\n    syscall: "openat",\n    refuse: EPERM,\n    whenArg: 2,\n    hasAnyBit: O_WRITE_OR_TRUNCATE,\n  },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "open n'est plus lu : O_TRUNC passe (x86-64)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  {\n    syscall: "open",\n    refuse: EPERM,\n    whenArg: 1,\n    hasAnyBit: O_WRITE_OR_TRUNCATE,\n  },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "openat lit l'argument du chemin au lieu des drapeaux",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '    syscall: "openat",\n    refuse: EPERM,\n    whenArg: 2,',
    to: '    syscall: "openat",\n    refuse: EPERM,\n    whenArg: 1,',
    suites: [SUITE],
  },
  {
    name: "un drapeau d'écriture ou O_TRUNC laisse passer au lieu de refuser",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: "        [JSET_K, 0, 1, rule.hasAnyBit],",
    to: "        [JSET_K, 1, 0, rule.hasAnyBit],",
    suites: [SUITE],
  },
  {
    name: "openat2 passe, ses drapeaux hors de portée du filtre",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  { syscall: "openat2", refuse: ENOSYS },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur désigne le serveur pour SIGIO (fcntl F_SETOWN, avant Landlock 6)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: "const F_SIGNAL_OWNER = [8, 10, 15] as const;",
    to: "const F_SIGNAL_OWNER = [10, 15] as const;",
    suites: [SUITE],
  },
  {
    name: "le lecteur choisit le signal envoyé au serveur (fcntl F_SETSIG)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: "const F_SIGNAL_OWNER = [8, 10, 15] as const;",
    to: "const F_SIGNAL_OWNER = [8, 15] as const;",
    suites: [SUITE],
  },
  {
    name: "le lecteur désigne le serveur pour SIGIO (fcntl F_SETOWN_EX)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: "const F_SIGNAL_OWNER = [8, 10, 15] as const;",
    to: "const F_SIGNAL_OWNER = [8, 10] as const;",
    suites: [SUITE],
  },
  {
    name: "le lecteur désigne le serveur pour SIGIO sur une socket locale (ioctl FIOSETOWN)",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: '  {\n    syscall: "ioctl",\n    refuse: EPERM,\n    whenArg: 1,\n    isOneOf: [\n      ...IOCTL_SIGNAL_OWNER,\n      ...IOCTL_FILE_ATTRIBUTES,\n      ...IOCTL_FILE_CHANGES,\n    ],\n  },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change les attributs d'un fichier par ioctl (chattr), que Landlock ne refuse jamais",
    group: "seccomp",
    file: KERNEL,
    from: "const IOCTL_FILE_ATTRIBUTES = [0x40086602, 0x40046602, 0x401c5820] as const;",
    to: "const IOCTL_FILE_ATTRIBUTES = [] as const;",
    suites: [SUITE],
  },
  {
    name: "le lecteur rend immuable un fichier qu'il peut écrire (ioctl FS_IOC_ENABLE_VERITY)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x40806685, // FS_IOC_ENABLE_VERITY\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur crée un sous-volume btrfs dans un dossier qu'il peut écrire, sans Landlock",
    group: "seccomp",
    file: KERNEL,
    from: "  0x5000940e, // BTRFS_IOC_SUBVOL_CREATE\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change les attributs d'un sous-volume btrfs (ioctl BTRFS_IOC_SUBVOL_SETFLAGS)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x4008941a, // BTRFS_IOC_SUBVOL_SETFLAGS\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur chiffre un dossier vide (ioctl FS_IOC_SET_ENCRYPTION_POLICY)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x800c6613, // FS_IOC_SET_ENCRYPTION_POLICY\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change la génération d'un fichier (ioctl FS_IOC_SETVERSION)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x40087602, // FS_IOC_SETVERSION\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change la génération d'un fichier, forme 32 bits (ioctl FS_IOC32_SETVERSION)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x40047602, // FS_IOC32_SETVERSION\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change la génération d'un fichier sur ext4 (ioctl EXT4_IOC_SETVERSION)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x40086604, // EXT4_IOC_SETVERSION\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change la génération d'un fichier sur ext4, forme 32 bits (ioctl EXT4_IOC32_SETVERSION)",
    group: "seccomp",
    file: KERNEL,
    from: "  0x40046604, // EXT4_IOC32_SETVERSION\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur marque un sous-volume btrfs comme reçu (ioctl BTRFS_IOC_SET_RECEIVED_SUBVOL)",
    group: "seccomp",
    file: KERNEL,
    from: "  0xc0c89425, // BTRFS_IOC_SET_RECEIVED_SUBVOL\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur marque un sous-volume btrfs comme reçu, forme 32 bits (ioctl BTRFS_IOC_SET_RECEIVED_SUBVOL_32)",
    group: "seccomp",
    file: KERNEL,
    from: "  0xc0c09425, // BTRFS_IOC_SET_RECEIVED_SUBVOL_32\n",
    to: "",
    suites: [SUITE],
  },
  {
    name: "le lecteur change les attributs d'un fichier par son chemin (file_setattr, Linux 6.17)",
    group: "seccomp",
    file: KERNEL,
    from: '  { syscall: "file_setattr", refuse: EPERM },\n',
    to: "",
    suites: [SUITE],
  },
  {
    name: "une commande nommée par le filtre est permise au lieu d'être refusée",
    group: "seccomp, noyau ancien",
    file: KERNEL,
    from: "      rule.isOneOf.forEach((value, index) => {\n        program.push([JEQ_K, count - index, 0, value]);",
    to: "      rule.isOneOf.forEach((value, index) => {\n        program.push([JEQ_K, count - index - 1, 0, value]);",
    suites: [SUITE],
  },
  {
    name: "le filtre ne se pose que sur le fil qui le demande : les fils que Bun a déjà n'ont que Landlock",
    group: "fils et capacités",
    file: KERNEL,
    from: "    SECCOMP_SET_MODE_FILTER,\n    SECCOMP_FILTER_FLAG_TSYNC,\n    ptr(program),",
    to: "    SECCOMP_SET_MODE_FILTER,\n    0,\n    ptr(program),",
    suites: [SUITE],
  },
  {
    name: "un fil qui n'a que les filtres d'avant la pose passe pour isolé",
    group: "fils et capacités",
    file: KERNEL,
    from: '    if (field("Seccomp") !== "2" || !(count >= filters)) {',
    to: '    if (field("Seccomp") !== "2" || !(count >= filters - 1)) {',
    suites: [SUITE],
  },
  {
    name: "un fil sans no_new_privs passe pour isolé",
    group: "fils et capacités",
    file: KERNEL,
    from: '    if (field("NoNewPrivs") !== "1") {',
    to: '    if (field("NoNewPrivs") === "?") {',
    suites: [SUITE],
  },
  {
    name: "un fil qui garde ses capacités (serveur lancé en root) passe pour isolé",
    group: "fils et capacités",
    file: KERNEL,
    from: '    for (const set of ["CapPrm", "CapEff"]) {',
    to: "    for (const set of [] as string[]) {",
    suites: [SUITE],
  },
  {
    name: "une liste de fils qui ne contient pas celui qui a posé le filtre passe pour une preuve",
    group: "fils et capacités",
    file: KERNEL,
    from: "  if (!threads.some(({ tid }) => tid === String(main))) {",
    to: "  if (threads.length === 0 && main < 0) {",
    suites: [SUITE],
  },
  {
    name: "le retrait des capacités garde les effectives et les permises",
    group: "fils et capacités",
    file: KERNEL,
    from: "  const data = new Uint32Array(6);",
    to: "  const data = new Uint32Array([~0, ~0, 0, ~0, ~0, 0]);",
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
