// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : l'isolement par le noyau du processus qui lit un document joint (PDF, Word,
 * OpenDocument, classeur). `closeTheNetwork` (`pdf-child-sandbox.ts`) l'appelle en premier : chaque
 * enfant de lecture (`pdf-text-child.ts`, `office-text-child.ts`) est donc isolé avant de lire un
 * octet du document et avant de charger son lecteur.
 *
 * CE QUI EST GARANTI, SOUS LINUX. Le processus qui lit ne peut plus :
 *  - ouvrir une socket : ni `node:net`, ni `node:http`, ni `Bun.fetch`, ni `Bun.connect`, ni une
 *    requête DNS. `socket`, `connect`, `bind`, `listen` et `accept` sont refusés par seccomp, et,
 *    depuis Landlock 4 (Linux 6.7), toute connexion TCP l'est aussi par Landlock ;
 *  - lancer un programme ni créer un processus : `execve`, `execveat`, `fork`, `vfork` et `clone`
 *    hors d'un fil d'exécution sont refusés par seccomp (`clone3` répond « absent », et la
 *    bibliothèque C se rabat sur `clone`, que le filtre lit) ;
 *  - lire un fichier hors de ce qu'il lui faut pour démarrer : Bun et ses bibliothèques (`/usr`),
 *    le code du serveur (`server/src`, les `node_modules`), son propre `/proc/<pid>` et quelques
 *    fichiers du système sans secret (`landlockRules`). Ni `/proc/<pid du serveur>/environ`, ni
 *    les fichiers du serveur (`.env`, secrets montés, jetons), ni ceux des ordinateurs des Bots ;
 *  - écrire, créer, renommer ou supprimer un fichier, où que ce soit : il n'a aucun dossier où
 *    écrire, pas même temporaire, et n'en a pas besoin. Les changements de droits, de propriétaire,
 *    d'attributs étendus et de dates, que Landlock ne sait pas refuser, le sont par seccomp ;
 *  - lire la mémoire ou l'environnement d'un autre processus (`ptrace`, `process_vm_readv`,
 *    `/proc/<pid>/environ`, `/proc/<pid>/mem`) : le domaine Landlock l'interdit pour tout processus
 *    hors de lui, et seccomp refuse ces appels ;
 *  - envoyer un signal à un autre processus, ni changer ses limites, sa priorité ou ses processeurs
 *    (`kill`, `tgkill`, `prlimit64`, `sched_setaffinity` ne visent que lui-même ; `setpriority` est
 *    refusé) : le serveur, qui a le même utilisateur, ne peut pas être ralenti par lui ;
 *  - entrer dans un autre espace de noms, ni passer par `io_uring`, qui contournerait seccomp.
 *
 * SANS DROIT AJOUTÉ AU CONTENEUR. Ni `CAP_SYS_ADMIN`, ni `--privileged`, ni seccomp relâché :
 * Landlock et un filtre seccomp se posent sans privilège, une fois `no_new_privs` levé, et les
 * profils seccomp par défaut de Docker et de containerd laissent passer leurs appels. Essayés et
 * écartés (le détail est dans la PR de #609) : les espaces de noms (`unshare`, bubblewrap), que le
 * profil par défaut de Docker refuse sans `CAP_SYS_ADMIN` ; un utilisateur distinct, qui demande
 * `CAP_SETUID` ou un binaire setuid, que `no-new-privileges` désactive ; un conteneur lecteur à
 * part, qui n'existe pas dans l'image tout-en-un.
 *
 * DEUX TEMPS, PARCE QUE BUN A PLUSIEURS FILS. Landlock ne s'applique qu'au fil qui le pose et à ce
 * qu'il crée ensuite (sauf Landlock 8, `LANDLOCK_RESTRICT_SELF_TSYNC`, que les noyaux d'aujourd'hui
 * n'ont pas). Or Bun a déjà ses fils (ramasse-miettes, compilateur, réserve de tâches) quand le code
 * de l'enfant tourne, et une lecture asynchrone (`Bun.file().text()`) passe par l'un d'eux. Donc :
 *  1. Premier temps, avant toute lecture : l'enfant se désigne au noyau comme le premier à tuer en
 *     cas de manque de mémoire (`oom_score_adj`), pose `no_new_privs` et Landlock sur son fil, puis
 *     se relance lui-même (`execve`), avec la même commande et le même environnement, plus
 *     `ESCOUADE_LECTEUR_CONFINE=1`. Le nouveau programme n'a qu'un fil, déjà dans le domaine
 *     Landlock : tous ceux qu'il crée y sont.
 *  2. Second temps : l'enfant relancé vérifie que Landlock tient (le `/proc` de son parent ne se lit
 *     plus), retire la marque de son environnement, puis pose le filtre seccomp sur tous ses fils
 *     (`SECCOMP_FILTER_FLAG_TSYNC`) et vérifie qu'il est posé.
 * L'entrée standard n'est pas lue avant la relance : le document arrive intact au second temps.
 *
 * REFUSER PLUTÔT QUE LIRE SANS ISOLEMENT. Sous Linux, si Landlock manque (noyau antérieur à 5.13,
 * ou Landlock absent de la liste `lsm=` du noyau), si seccomp ne se pose pas ou si l'architecture
 * n'est ni x86-64 ni arm64, la fonction lève une erreur : l'enfant s'arrête sans avoir lu le
 * document, et le serveur répond « n'a pas pu être lu ». Hors de Linux (macOS, poste de
 * développement), il n'y a ni Landlock ni seccomp : rien n'est isolé, et `readerConfinement` le dit.
 * `server/scripts/verifier-lecture-isolee.ts` dit, sur une instance, ce qui est fermé.
 *
 * Les appels au noyau passent par `bun:ffi` et la fonction `syscall` de la bibliothèque C : ni Bun
 * ni Node n'exposent Landlock ni seccomp. Ce module n'est chargé que par les enfants de lecture,
 * jamais par le serveur.
 */

import { dlopen, FFIType, ptr, read } from "bun:ffi";
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Les architectures dont le filtre est écrit : celles des images (amd64, arm64). */
export type Arch = "x64" | "arm64";

/** La marque du second temps, posée par le premier dans l'environnement du programme relancé. */
export const SECOND_STAGE_MARK = "ESCOUADE_LECTEUR_CONFINE";

const EPERM = 1;
const EACCES = 13;
const ENOSYS = 38;

/**
 * Les numéros des appels système, `[x86-64, arm64]`. `null` : l'appel n'existe pas sur cette
 * architecture (arm64 n'a que les formes `…at`, et ni `fork` ni `vfork`).
 */
const SYSCALLS = {
  // Ce qui pose l'isolement.
  openat: [257, 56],
  close: [3, 57],
  execve: [59, 221],
  prctl: [157, 167],
  seccomp: [317, 277],
  landlock_create_ruleset: [444, 444],
  landlock_add_rule: [445, 445],
  landlock_restrict_self: [446, 446],
  // Le réseau.
  socket: [41, 198],
  connect: [42, 203],
  accept: [43, 202],
  bind: [49, 200],
  listen: [50, 201],
  accept4: [288, 242],
  // Les processus.
  execveat: [322, 281],
  fork: [57, null],
  vfork: [58, null],
  clone: [56, 220],
  clone3: [435, 435],
  // Les autres processus.
  ptrace: [101, 117],
  process_vm_readv: [310, 270],
  process_vm_writev: [311, 271],
  kcmp: [312, 272],
  pidfd_getfd: [438, 438],
  process_madvise: [440, 440],
  pidfd_send_signal: [424, 424],
  kill: [62, 129],
  tkill: [200, 130],
  tgkill: [234, 131],
  rt_sigqueueinfo: [129, 138],
  rt_tgsigqueueinfo: [297, 240],
  prlimit64: [302, 261],
  // La priorité et les processeurs d'un autre processus.
  setpriority: [141, 140],
  ioprio_set: [251, 30],
  sched_setparam: [142, 118],
  sched_setscheduler: [144, 119],
  sched_setaffinity: [203, 122],
  sched_setattr: [314, 274],
  // Les espaces de noms.
  unshare: [272, 97],
  setns: [308, 268],
  // Les droits, propriétaires, attributs et dates des fichiers, que Landlock ne refuse pas.
  chmod: [90, null],
  fchmod: [91, 52],
  fchmodat: [268, 53],
  fchmodat2: [452, 452],
  chown: [92, null],
  fchown: [93, 55],
  lchown: [94, null],
  fchownat: [260, 54],
  setxattr: [188, 5],
  lsetxattr: [189, 6],
  fsetxattr: [190, 7],
  removexattr: [197, 14],
  lremovexattr: [198, 15],
  fremovexattr: [199, 16],
  setxattrat: [463, 463],
  removexattrat: [466, 466],
  utime: [132, null],
  utimes: [235, null],
  futimesat: [261, null],
  utimensat: [280, 88],
  // Ce qui contournerait le filtre, ou ouvrirait le noyau plus que la lecture ne le demande.
  io_uring_setup: [425, 425],
  io_uring_enter: [426, 426],
  io_uring_register: [427, 427],
  keyctl: [250, 219],
  add_key: [248, 217],
  request_key: [249, 218],
  bpf: [321, 280],
  perf_event_open: [298, 241],
  userfaultfd: [323, 282],
} as const satisfies Record<string, readonly [number | null, number | null]>;

export type Syscall = keyof typeof SYSCALLS;

export function syscallNumber(name: Syscall, arch: Arch): number | null {
  return SYSCALLS[name][arch === "x64" ? 0 : 1];
}

/**
 * Une règle du filtre seccomp :
 *  - `refuse` : l'appel est refusé avec ce code d'erreur ;
 *  - `self` : l'appel n'est permis que s'il vise le processus lui-même (son premier argument est
 *    son pid, ou 0 quand `orZero` le dit) ;
 *  - `threadsOnly` : `clone` n'est permis que pour créer un fil d'exécution (`CLONE_THREAD`).
 * Tout appel que le filtre ne nomme pas est permis : la lecture se fait par `read`, `mmap`, `futex`
 * et le reste, que Landlock borne pour les fichiers.
 */
export type SeccompRule =
  | { syscall: Syscall; refuse: number }
  | { syscall: Syscall; self: true; orZero?: true }
  | { syscall: "clone"; threadsOnly: true };

export const SECCOMP_RULES: readonly SeccompRule[] = [
  // Le réseau : aucune socket ne se crée, et une socket héritée ne se connecte, ne s'attache ni
  // n'écoute. `socketpair` reste permis : une paire locale ne mène nulle part.
  { syscall: "socket", refuse: EACCES },
  { syscall: "connect", refuse: EACCES },
  { syscall: "bind", refuse: EACCES },
  { syscall: "listen", refuse: EACCES },
  { syscall: "accept", refuse: EACCES },
  { syscall: "accept4", refuse: EACCES },
  // Aucun programme lancé, aucun processus créé. `clone3` passe ses drapeaux dans une structure
  // que le filtre ne lit pas : « absent », et la bibliothèque C se rabat sur `clone`.
  { syscall: "execve", refuse: EACCES },
  { syscall: "execveat", refuse: EACCES },
  { syscall: "fork", refuse: EPERM },
  { syscall: "vfork", refuse: EPERM },
  { syscall: "clone", threadsOnly: true },
  { syscall: "clone3", refuse: ENOSYS },
  // Rien sur un autre processus : ni sa mémoire, ni ses descripteurs, ni un signal, ni ses limites.
  { syscall: "ptrace", refuse: EPERM },
  { syscall: "process_vm_readv", refuse: EPERM },
  { syscall: "process_vm_writev", refuse: EPERM },
  { syscall: "kcmp", refuse: EPERM },
  { syscall: "pidfd_getfd", refuse: EPERM },
  { syscall: "process_madvise", refuse: EPERM },
  { syscall: "pidfd_send_signal", refuse: EPERM },
  { syscall: "tkill", refuse: EPERM },
  { syscall: "kill", self: true },
  { syscall: "tgkill", self: true },
  { syscall: "rt_sigqueueinfo", self: true },
  { syscall: "rt_tgsigqueueinfo", self: true },
  { syscall: "prlimit64", self: true, orZero: true },
  // Ni la priorité ni les processeurs du serveur, qui a le même utilisateur : `setpriority` et
  // `ioprio_set` désignent aussi « tous les processus de l'utilisateur », ils sont refusés.
  { syscall: "setpriority", refuse: EPERM },
  { syscall: "ioprio_set", refuse: EPERM },
  { syscall: "sched_setparam", self: true, orZero: true },
  { syscall: "sched_setscheduler", self: true, orZero: true },
  { syscall: "sched_setaffinity", self: true, orZero: true },
  { syscall: "sched_setattr", self: true, orZero: true },
  // Aucun autre espace de noms.
  { syscall: "unshare", refuse: EPERM },
  { syscall: "setns", refuse: EPERM },
  // Ni droits, ni propriétaire, ni attributs, ni dates : Landlock ne les couvre pas.
  { syscall: "chmod", refuse: EPERM },
  { syscall: "fchmod", refuse: EPERM },
  { syscall: "fchmodat", refuse: EPERM },
  { syscall: "fchmodat2", refuse: EPERM },
  { syscall: "chown", refuse: EPERM },
  { syscall: "fchown", refuse: EPERM },
  { syscall: "lchown", refuse: EPERM },
  { syscall: "fchownat", refuse: EPERM },
  { syscall: "setxattr", refuse: EPERM },
  { syscall: "lsetxattr", refuse: EPERM },
  { syscall: "fsetxattr", refuse: EPERM },
  { syscall: "removexattr", refuse: EPERM },
  { syscall: "lremovexattr", refuse: EPERM },
  { syscall: "fremovexattr", refuse: EPERM },
  { syscall: "setxattrat", refuse: EPERM },
  { syscall: "removexattrat", refuse: EPERM },
  { syscall: "utime", refuse: EPERM },
  { syscall: "utimes", refuse: EPERM },
  { syscall: "futimesat", refuse: EPERM },
  { syscall: "utimensat", refuse: EPERM },
  // `io_uring` ouvrirait des sockets et des fichiers sans passer par ce filtre.
  { syscall: "io_uring_setup", refuse: ENOSYS },
  { syscall: "io_uring_enter", refuse: ENOSYS },
  { syscall: "io_uring_register", refuse: ENOSYS },
  { syscall: "keyctl", refuse: EPERM },
  { syscall: "add_key", refuse: EPERM },
  { syscall: "request_key", refuse: EPERM },
  { syscall: "bpf", refuse: EPERM },
  { syscall: "perf_event_open", refuse: EPERM },
  { syscall: "userfaultfd", refuse: EPERM },
];

/** Une instruction BPF classique : `[code, saut si vrai, saut si faux, k]`. */
export type BpfInstruction = readonly [
  code: number,
  jt: number,
  jf: number,
  k: number,
];

export const BPF = {
  LD_W_ABS: 0x20,
  JEQ_K: 0x15,
  JGE_K: 0x35,
  JSET_K: 0x45,
  RET_K: 0x06,
} as const;

export const SECCOMP_RET = {
  KILL_PROCESS: 0x80000000,
  ALLOW: 0x7fff0000,
  errno: (code: number) => (0x00050000 | (code & 0xffff)) >>> 0,
} as const;

/** `struct seccomp_data` : le numéro, l'architecture, puis les six arguments de 64 bits. */
export const SECCOMP_DATA = {
  nr: 0,
  arch: 4,
  /** Les 32 bits de poids faible de l'argument `index` (petit-boutiste sur les deux architectures). */
  argLow: (index: number) => 16 + 8 * index,
} as const;

export const AUDIT_ARCH: Record<Arch, number> = {
  x64: 0xc000003e,
  arm64: 0xc00000b7,
};

/** x86-64 : les appels de l'ABI x32 portent ce bit, et passeraient à côté des numéros ci-dessus. */
const X32_SYSCALL_BIT = 0x40000000;
const CLONE_THREAD = 0x10000;

/**
 * Le programme du filtre, instruction par instruction. Une autre architecture que celle attendue
 * (un appel 32 bits par `int 0x80`, par exemple) tue le processus : elle contournerait les numéros.
 * Chaque règle est un bloc qui finit par un retour sur chacune de ses branches ; quand le numéro ne
 * correspond pas, le saut passe le bloc entier, l'accumulateur tient encore le numéro.
 */
export function seccompProgram(arch: Arch, pid: number): BpfInstruction[] {
  const { LD_W_ABS, JEQ_K, JGE_K, JSET_K, RET_K } = BPF;
  const program: BpfInstruction[] = [
    [LD_W_ABS, 0, 0, SECCOMP_DATA.arch],
    [JEQ_K, 1, 0, AUDIT_ARCH[arch]],
    [RET_K, 0, 0, SECCOMP_RET.KILL_PROCESS],
    [LD_W_ABS, 0, 0, SECCOMP_DATA.nr],
  ];
  if (arch === "x64") {
    program.push(
      [JGE_K, 0, 1, X32_SYSCALL_BIT],
      [RET_K, 0, 0, SECCOMP_RET.errno(ENOSYS)],
    );
  }
  for (const rule of SECCOMP_RULES) {
    const nr = syscallNumber(rule.syscall, arch);
    if (nr === null) continue;
    if ("refuse" in rule) {
      program.push(
        [JEQ_K, 0, 1, nr],
        [RET_K, 0, 0, SECCOMP_RET.errno(rule.refuse)],
      );
    } else if ("threadsOnly" in rule) {
      program.push(
        [JEQ_K, 0, 4, nr],
        [LD_W_ABS, 0, 0, SECCOMP_DATA.argLow(0)],
        [JSET_K, 1, 0, CLONE_THREAD],
        [RET_K, 0, 0, SECCOMP_RET.errno(EPERM)],
        [RET_K, 0, 0, SECCOMP_RET.ALLOW],
      );
    } else {
      const allowed = rule.orZero ? [pid, 0] : [pid];
      const count = allowed.length;
      program.push(
        [JEQ_K, 0, count + 3, nr],
        [LD_W_ABS, 0, 0, SECCOMP_DATA.argLow(0)],
      );
      allowed.forEach((value, index) => {
        program.push([JEQ_K, count - index, 0, value]);
      });
      program.push(
        [RET_K, 0, 0, SECCOMP_RET.errno(EPERM)],
        [RET_K, 0, 0, SECCOMP_RET.ALLOW],
      );
    }
  }
  program.push([RET_K, 0, 0, SECCOMP_RET.ALLOW]);
  return program;
}

/** `struct sock_filter[]`, huit octets par instruction. */
export function seccompBytes(program: readonly BpfInstruction[]): Uint8Array {
  const bytes = new Uint8Array(program.length * 8);
  const view = new DataView(bytes.buffer);
  program.forEach(([code, jt, jf, k], index) => {
    view.setUint16(index * 8, code, true);
    view.setUint8(index * 8 + 2, jt);
    view.setUint8(index * 8 + 3, jf);
    view.setUint32(index * 8 + 4, k >>> 0, true);
  });
  return bytes;
}

/** Les droits de Landlock sur les fichiers, dans l'ordre de `include/uapi/linux/landlock.h`. */
export const FS = {
  EXECUTE: 1n << 0n,
  WRITE_FILE: 1n << 1n,
  READ_FILE: 1n << 2n,
  READ_DIR: 1n << 3n,
  REMOVE_DIR: 1n << 4n,
  REMOVE_FILE: 1n << 5n,
  MAKE_CHAR: 1n << 6n,
  MAKE_DIR: 1n << 7n,
  MAKE_REG: 1n << 8n,
  MAKE_SOCK: 1n << 9n,
  MAKE_FIFO: 1n << 10n,
  MAKE_BLOCK: 1n << 11n,
  MAKE_SYM: 1n << 12n,
  /** Landlock 2. */
  REFER: 1n << 13n,
  /** Landlock 3. */
  TRUNCATE: 1n << 14n,
  /** Landlock 5. */
  IOCTL_DEV: 1n << 15n,
} as const;

const READ = FS.READ_FILE | FS.READ_DIR;
const RUN = READ | FS.EXECUTE;
/** Les seuls droits qu'une règle peut donner sur un fichier (et non un dossier). */
const FILE_RIGHTS =
  FS.EXECUTE | FS.WRITE_FILE | FS.READ_FILE | FS.TRUNCATE | FS.IOCTL_DEV;

/**
 * Tous les droits sur les fichiers que cette version de Landlock sait refuser : tous sont pris en
 * charge, si bien qu'un droit qu'aucune règle ne donne est refusé partout.
 */
export function handledFs(abi: number): bigint {
  let rights = (1n << 13n) - 1n;
  if (abi >= 2) rights |= FS.REFER;
  if (abi >= 3) rights |= FS.TRUNCATE;
  if (abi >= 5) rights |= FS.IOCTL_DEV;
  return rights;
}

/** Landlock 4 : attacher et connecter une socket TCP. Aucune règle ne les donne. */
export function handledNet(abi: number): bigint {
  return abi >= 4 ? 0b11n : 0n;
}

/** Landlock 6 : les sockets abstraites et les signaux, bornés au domaine. */
export function scoped(abi: number): bigint {
  return abi >= 6 ? 0b11n : 0n;
}

/**
 * Une règle Landlock : ce chemin, et ce qui est en dessous, avec ces droits. `pin` garde ouvert,
 * à travers la relance, le descripteur qui le désigne : une entrée de `/proc` peut sinon être
 * recréée sous un autre inœud, et la règle ne la reconnaîtrait plus.
 */
export type LandlockRule = { path: string; access: bigint; pin?: true };

/** Ce dont les règles dépendent : rien d'autre ne les change. */
export type ReaderPlaces = {
  pid: number;
  /** Le binaire de Bun. */
  execPath: string;
  /** Le script lancé (`Bun.main`). */
  main: string;
  /** Le dossier `server/`. */
  server: string;
  /** La racine du dépôt, ou `/app` dans l'image. */
  root: string;
};

/**
 * Tout ce que le processus qui lit peut ouvrir. Rien en écriture. Le reste du système de fichiers
 * se liste (`/`, en lecture de dossier, pour la résolution des modules de Bun) mais ne se lit pas :
 * ni `/proc` d'un autre processus, ni `/run`, `/var`, `/tmp`, `/home`, `/workspace`, ni la racine du
 * dépôt (`.env`, `.openbot/`), ni `server/` hors de `src` et `node_modules`.
 */
export function landlockRules(places: ReaderPlaces): LandlockRule[] {
  const { server, root } = places;
  const code = [
    join(server, "src"),
    join(server, "node_modules"),
    join(root, "node_modules"),
  ];
  // Le dossier du script lancé, s'il n'est ni la racine ni `server/` : les enfants de production
  // sont dans `server/src`, la sonde de l'isolement dans `server/scripts/support`, les enfants de
  // test dans `server/tests/fixtures`.
  const scriptDir = dirname(places.main);
  if (scriptDir !== root && scriptDir !== server && scriptDir !== "/") {
    code.push(scriptDir);
  }
  return [
    { path: "/", access: FS.READ_DIR },
    ...["/usr", "/lib", "/lib64", "/lib32", "/libx32", "/bin", "/sbin"].map(
      (path) => ({ path, access: RUN }),
    ),
    { path: places.execPath, access: FS.READ_FILE | FS.EXECUTE },
    ...["/etc/ld.so.cache", "/etc/localtime", "/etc/passwd", "/etc/group"].map(
      (path) => ({ path, access: FS.READ_FILE }),
    ),
    { path: `/proc/${places.pid}`, access: READ, pin: true },
    ...[
      "/proc/meminfo",
      "/proc/stat",
      "/proc/cpuinfo",
      "/proc/loadavg",
      "/proc/uptime",
    ].map((path) => ({ path, access: FS.READ_FILE })),
    { path: "/proc/sys", access: READ, pin: true },
    ...[
      "/sys/fs/cgroup",
      "/sys/devices/system/cpu",
      "/sys/kernel/mm/transparent_hugepage",
    ].map((path) => ({ path, access: READ })),
    ...[
      "/dev/null",
      "/dev/zero",
      "/dev/full",
      "/dev/random",
      "/dev/urandom",
    ].map((path) => ({ path, access: FS.READ_FILE })),
    ...code.map((path) => ({ path, access: READ })),
    ...[
      join(server, "package.json"),
      join(server, "tsconfig.json"),
      join(root, "package.json"),
      join(root, "tsconfig.base.json"),
    ].map((path) => ({ path, access: FS.READ_FILE })),
  ];
}

/** Ce que l'isolement a posé, pour la sonde et les tests. */
export type ReaderConfinement =
  | { kernel: false; platform: string }
  | { kernel: true; landlockAbi: number; seccomp: true };

let confinement: ReaderConfinement | null = null;

/** L'isolement posé par `confineTheReader`, ou `null` s'il n'a pas été demandé. */
export function readerConfinement(): ReaderConfinement | null {
  return confinement;
}

const AT_FDCWD = -100;
const O_RDONLY = 0;
const O_CLOEXEC = 0o2000000;
const O_PATH = 0o10000000;
const PR_SET_NO_NEW_PRIVS = 38;
const PR_GET_NO_NEW_PRIVS = 39;
const PR_GET_SECCOMP = 21;
const SECCOMP_MODE_FILTER = 2;
const SECCOMP_SET_MODE_FILTER = 1;
const SECCOMP_FILTER_FLAG_TSYNC = 1;
const LANDLOCK_CREATE_RULESET_VERSION = 1;
const LANDLOCK_RULE_PATH_BENEATH = 1;

type Libc = {
  call: (name: Syscall, ...args: Array<number | bigint>) => number;
  /** Le dernier `errno`, pour un message seulement : rien n'en dépend. */
  errno: () => number;
};

function openLibc(arch: Arch): Libc {
  const { symbols } = dlopen("libc.so.6", {
    syscall: {
      args: [
        FFIType.i64,
        FFIType.i64,
        FFIType.i64,
        FFIType.i64,
        FFIType.i64,
        FFIType.i64,
        FFIType.i64,
      ],
      returns: FFIType.i64,
    },
    __errno_location: { args: [], returns: FFIType.ptr },
  });
  return {
    call(name, ...args) {
      const nr = syscallNumber(name, arch);
      if (nr === null) throw new Error(`${name} n'existe pas sur ${arch}.`);
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args;
      return Number(symbols.syscall(nr, a, b, c, d, e, f));
    },
    errno() {
      const where = symbols.__errno_location();
      return where === null ? 0 : read.i32(where, 0);
    },
  };
}

function cString(text: string, keep: unknown[]): number {
  // Un tableau neuf, à lui seul : `Buffer.from` puiserait dans une réserve partagée.
  const bytes = new TextEncoder().encode(`${text}\0`);
  keep.push(bytes);
  return ptr(bytes);
}

/** Un tableau de chaînes C terminé par un pointeur nul (`argv`, `envp`). */
function cStrings(items: readonly string[], keep: unknown[]): number {
  const vector = new BigUint64Array(items.length + 1);
  items.forEach((item, index) => {
    vector[index] = BigInt(cString(item, keep));
  });
  keep.push(vector);
  return ptr(vector);
}

/** Les champs d'un fichier de `/proc` séparés par des octets nuls (`cmdline`, `environ`). */
function nulSeparated(path: string): string[] {
  const fields = readFileSync(path, "utf8").split("\0");
  if (fields.at(-1) === "") fields.pop();
  return fields;
}

function fail(step: string, libc: Libc): never {
  throw new Error(
    `Isolement de la lecture impossible : ${step} (errno ${libc.errno()}).`,
  );
}

function places(): ReaderPlaces {
  const server = resolve(import.meta.dir, "..", "..");
  return {
    pid: process.pid,
    execPath: process.execPath,
    main: Bun.main,
    server,
    root: resolve(server, ".."),
  };
}

/** Premier temps : Landlock sur ce fil, puis la relance. Ne revient pas. */
function firstStage(libc: Libc): never {
  try {
    // Le premier processus que le noyau tue s'il manque de mémoire : celui-ci, pas le serveur. La
    // valeur passe la relance ; après elle, `/proc/self` ne s'écrit plus.
    // Escouade (#609) : posé ici, avant l'isolement, plutôt que par l'enfant lui-même.
    writeFileSync("/proc/self/oom_score_adj", "1000");
  } catch {
    // Un noyau qui refuse ne change rien au reste : le plafond du parent s'applique quand même.
  }
  const argv = nulSeparated("/proc/self/cmdline");
  const envp = nulSeparated("/proc/self/environ").filter(
    (entry) => !entry.startsWith(`${SECOND_STAGE_MARK}=`),
  );
  envp.push(`${SECOND_STAGE_MARK}=1`);

  const abi = libc.call(
    "landlock_create_ruleset",
    0,
    0,
    LANDLOCK_CREATE_RULESET_VERSION,
  );
  if (abi < 1) fail("Landlock absent de ce noyau", libc);
  const handled = handledFs(abi);
  const attr = Buffer.alloc(24);
  attr.writeBigUInt64LE(handled, 0);
  attr.writeBigUInt64LE(handledNet(abi), 8);
  attr.writeBigUInt64LE(scoped(abi), 16);
  const size = abi >= 6 ? 24 : abi >= 4 ? 16 : 8;
  const ruleset = libc.call("landlock_create_ruleset", ptr(attr), size, 0);
  if (ruleset < 0) fail("création des règles Landlock", libc);

  const keep: unknown[] = [];
  for (const rule of landlockRules(places())) {
    if (!existsSync(rule.path)) continue;
    const access =
      (statSync(rule.path).isDirectory()
        ? rule.access
        : rule.access & FILE_RIGHTS) & handled;
    if (access === 0n) continue;
    const flags = O_PATH | (rule.pin ? 0 : O_CLOEXEC);
    const fd = libc.call(
      "openat",
      AT_FDCWD,
      cString(rule.path, keep),
      flags,
      0,
    );
    // Un chemin que cet utilisateur ne peut pas ouvrir n'a pas de règle : ce n'est qu'un droit de
    // moins, et le processus le prendrait de toute façon.
    if (fd < 0) continue;
    const beneath = Buffer.alloc(12);
    beneath.writeBigUInt64LE(access, 0);
    beneath.writeInt32LE(fd, 8);
    const added = libc.call(
      "landlock_add_rule",
      ruleset,
      LANDLOCK_RULE_PATH_BENEATH,
      ptr(beneath),
      0,
    );
    if (!rule.pin) libc.call("close", fd);
    if (added !== 0) fail(`règle Landlock sur ${rule.path}`, libc);
  }

  if (libc.call("prctl", PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) !== 0) {
    fail("no_new_privs", libc);
  }
  if (libc.call("landlock_restrict_self", ruleset, 0) !== 0) {
    fail("Landlock sur le processus", libc);
  }
  libc.call("close", ruleset);
  libc.call(
    "execve",
    cString(process.execPath, keep),
    cStrings(argv, keep),
    cStrings(envp, keep),
  );
  return fail(`relance de ${process.execPath}`, libc);
}

/** Les filtres seccomp de ce processus (`Seccomp_filters`, Linux 5.9 et suivants). */
function seccompFilterCount(): number {
  const status = readFileSync("/proc/self/status", "utf8");
  const count = /^Seccomp_filters:\s+(\d+)$/m.exec(status)?.[1];
  if (count === undefined) {
    throw new Error(
      "Isolement de la lecture impossible : /proc/self/status ne dit pas les filtres seccomp.",
    );
  }
  return Number(count);
}

/** Second temps : Landlock vérifié, puis seccomp sur tous les fils. */
function secondStage(libc: Libc, arch: Arch): ReaderConfinement {
  delete process.env[SECOND_STAGE_MARK];

  // Le domaine Landlock est-il là ? Hors de lui, le `/proc` du parent se lit ; dedans, non. Une
  // marque posée sans Landlock (par qui que ce soit) s'arrête ici.
  let parentReadable = true;
  try {
    closeSync(openSync(`/proc/${process.ppid}/status`, O_RDONLY));
  } catch (error) {
    parentReadable = (error as { code?: unknown }).code !== "EACCES";
  }
  if (parentReadable) {
    throw new Error(
      "Isolement de la lecture impossible : Landlock n'est pas en place au second temps.",
    );
  }

  // Dans un conteneur, Docker a déjà posé son filtre : `PR_GET_SECCOMP` répondrait 2 avant le
  // nôtre. Le compte des filtres, lui, doit monter d'un.
  const before = seccompFilterCount();
  const filter = seccompBytes(seccompProgram(arch, process.pid));
  const program = Buffer.alloc(16);
  program.writeUInt16LE(filter.length / 8, 0);
  program.writeBigUInt64LE(BigInt(ptr(filter)), 8);
  const installed = libc.call(
    "seccomp",
    SECCOMP_SET_MODE_FILTER,
    SECCOMP_FILTER_FLAG_TSYNC,
    ptr(program),
  );
  if (installed !== 0) fail(`filtre seccomp (${installed})`, libc);
  if (
    libc.call("prctl", PR_GET_SECCOMP, 0, 0, 0, 0) !== SECCOMP_MODE_FILTER ||
    seccompFilterCount() !== before + 1
  ) {
    fail("filtre seccomp absent après la pose", libc);
  }
  if (libc.call("prctl", PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) !== 1) {
    fail("no_new_privs absent après la relance", libc);
  }
  const abi = libc.call(
    "landlock_create_ruleset",
    0,
    0,
    LANDLOCK_CREATE_RULESET_VERSION,
  );
  return { kernel: true, landlockAbi: abi, seccomp: true };
}

/**
 * Isole le processus qui lit, avant qu'il lise. Sous Linux, la première fois, il se relance (et ne
 * revient pas) ; relancé, il pose seccomp et revient. Lève une erreur plutôt que de laisser lire un
 * processus qui n'a pas pu s'isoler. Hors de Linux, ne fait rien et le dit.
 */
export function confineTheReader(): ReaderConfinement {
  if (confinement !== null) return confinement;
  if (process.platform !== "linux") {
    confinement = { kernel: false, platform: process.platform };
    return confinement;
  }
  const arch = process.arch;
  if (arch !== "x64" && arch !== "arm64") {
    throw new Error(
      `Isolement de la lecture impossible : aucun filtre seccomp écrit pour ${arch}.`,
    );
  }
  const libc = openLibc(arch);
  if (process.env[SECOND_STAGE_MARK] === undefined) firstStage(libc);
  confinement = secondStage(libc, arch);
  return confinement;
}
