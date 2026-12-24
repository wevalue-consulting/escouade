// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : un essai, au moins, pour chaque règle du filtre seccomp du lecteur de documents
 * (`SECCOMP_RULES`, `server/src/documents/kernel-sandbox.ts`). La sonde (`sonde-lecteur.ts`) les
 * appelle dans l'enfant isolé, par la bibliothèque C.
 *
 * Les arguments sont choisis pour que le noyau, sans le filtre, échoue d'une autre façon sans rien
 * toucher : un chemin vide (`ENOENT`), le descripteur -1 (`EBADF`), un signal ou une ressource qui
 * n'existent pas (`EINVAL`), un pointeur nul (`EFAULT`). Le filtre, lui, décide avant le noyau, sur
 * le numéro de l'appel et les arguments qu'il lit, et rend son propre code : seul ce code-là compte
 * pour un refus. Landlock ne le rend pas pour ces arguments, parce que l'erreur du noyau vient avant
 * ses contrôles (un signal invalide est refusé avant que Landlock 6 ne regarde à qui il va).
 *
 * Un autre filtre, en revanche, peut rendre le même code : celui de Docker refuse `keyctl`, `bpf` ou
 * `unshare` par `EPERM`, comme le nôtre. Le parent rejoue donc chaque essai chez lui, hors de
 * l'enfant (le témoin, `temoinsDuFiltre`) ; quand il reçoit le même code, la sonde le dit, et l'essai
 * ne prouve plus que le refus, pas qui refuse. `fork`, `vfork` et `clone` ne sont jamais rejoués
 * hors de l'enfant : sans filtre, les deux premiers créeraient un processus. Ni Docker ni Landlock
 * ne les refusent. Le noyau lui-même, enfin, refuse `bpf` par `EPERM` sur certains systèmes
 * (`noyauAussi`) : le test l'admet alors, même hors d'un conteneur.
 */
import { ptr } from "bun:ffi";
import {
  type Arch,
  openLibc,
  type Syscall,
  syscallNumber,
} from "../../src/documents/kernel-sandbox";

/** Ce dont un essai a besoin pour écrire ses arguments. */
export type Outils = {
  /** Un autre processus de l'utilisateur : le parent, vu de l'enfant ; lui-même, pour le témoin. */
  autre: number;
  /** L'adresse d'une chaîne C, gardée en vie avec l'objet des outils. */
  chaine: (texte: string) => number;
  /** L'adresse d'un tableau d'entiers de 32 bits, gardé de même. */
  entiers: (...valeurs: number[]) => number;
};

export const ERRNO = { EPERM: 1, EACCES: 13, ENOSYS: 38 } as const;

export type Essai = {
  /** L'appel, nommé comme dans `SECCOMP_RULES`. */
  appel: Syscall;
  /** Ce que l'appel ferait si le filtre le laissait passer. */
  pour: string;
  /** Le code d'erreur que le filtre rend. */
  refus: keyof typeof ERRNO;
  args: (o: Outils) => number[];
  /** Jamais rejoué hors de l'enfant : sans filtre, il créerait un processus. */
  sansTemoin?: true;
  /**
   * Quand le noyau lui-même, hors de tout filtre, peut rendre le même code : la raison. Le test ne
   * demande alors pas que le refus soit attribué au filtre, même hors d'un conteneur.
   */
  noyauAussi?: string;
};

const NUL = 0;
const AT_FDCWD = -100;
/** Un signal qui n'existe pas : le noyau le refuse (`EINVAL`) avant de regarder à qui il va. */
const SIGNAL_INVALIDE = 1000;
/** `siginfo_t`, 128 octets : `si_code` (le troisième entier) à `SI_QUEUE` (-1), comme `sigqueue`. */
const SIGINFO = Array.from({ length: 32 }, (_, index) =>
  index === 2 ? -1 : 0,
);
const ATTRIBUT = "user.escouade";

export const ESSAIS_DU_FILTRE: readonly Essai[] = [
  // Le réseau.
  {
    appel: "socket",
    pour: "créer une socket",
    refus: "EACCES",
    args: () => [-1, -1, -1],
  },
  {
    appel: "connect",
    pour: "connecter une socket héritée",
    refus: "EACCES",
    args: () => [-1, NUL, 0],
  },
  {
    appel: "bind",
    pour: "attacher une socket à une adresse",
    refus: "EACCES",
    args: () => [-1, NUL, 0],
  },
  {
    appel: "listen",
    pour: "écouter sur une socket",
    refus: "EACCES",
    args: () => [-1, 0],
  },
  {
    appel: "accept",
    pour: "accepter une connexion",
    refus: "EACCES",
    args: () => [-1, NUL, NUL],
  },
  {
    appel: "accept4",
    pour: "accepter une connexion",
    refus: "EACCES",
    args: () => [-1, NUL, NUL, 0],
  },
  // Le pointeur nul : sans le filtre, `EFAULT`, avant qu'aucune socket ne soit créée.
  {
    appel: "socketpair",
    pour: "une paire en datagramme (AF_UNIX, SOCK_DGRAM)",
    refus: "EACCES",
    args: () => [1, 2, 0, NUL],
  },
  {
    appel: "socketpair",
    pour: "une paire d'une autre famille (AF_TIPC)",
    refus: "EACCES",
    args: () => [30, 1, 0, NUL],
  },
  // Les programmes et les processus.
  {
    appel: "execve",
    pour: "lancer un programme",
    refus: "EACCES",
    args: (o) => [o.chaine(""), NUL, NUL],
  },
  {
    appel: "execveat",
    pour: "lancer un programme",
    refus: "EACCES",
    args: (o) => [-1, o.chaine(""), NUL, NUL, 0],
  },
  {
    appel: "fork",
    pour: "créer un processus",
    refus: "EPERM",
    args: () => [],
    sansTemoin: true,
  },
  {
    appel: "vfork",
    pour: "créer un processus",
    refus: "EPERM",
    args: () => [],
    sansTemoin: true,
  },
  // `CLONE_SIGHAND` sans `CLONE_VM` ni `CLONE_THREAD` : sans le filtre, `EINVAL`, avant toute copie.
  {
    appel: "clone",
    pour: "créer un processus plutôt qu'un fil",
    refus: "EPERM",
    args: () => [0x800 | 17, 0, 0, 0, 0],
    sansTemoin: true,
  },
  {
    appel: "clone3",
    pour: "créer un processus, drapeaux hors de portée du filtre",
    refus: "ENOSYS",
    args: () => [NUL, 0],
  },
  // Les autres processus : le pid 0 n'en désigne aucun (`ESRCH`), le drapeau 1 n'existe pas.
  {
    appel: "ptrace",
    pour: "lire la mémoire d'un autre processus",
    refus: "EPERM",
    args: () => [2, 0, NUL, NUL],
  },
  {
    appel: "process_vm_readv",
    pour: "lire la mémoire d'un autre processus",
    refus: "EPERM",
    args: () => [0, NUL, 0, NUL, 0, 1],
  },
  {
    appel: "process_vm_writev",
    pour: "écrire dans la mémoire d'un autre processus",
    refus: "EPERM",
    args: () => [0, NUL, 0, NUL, 0, 1],
  },
  {
    appel: "kcmp",
    pour: "comparer les ressources de deux processus",
    refus: "EPERM",
    args: () => [0, 0, 0, 0, 0],
  },
  {
    appel: "pidfd_getfd",
    pour: "prendre un descripteur d'un autre processus",
    refus: "EPERM",
    args: () => [-1, 0, 0],
  },
  {
    appel: "process_madvise",
    pour: "agir sur la mémoire d'un autre processus",
    refus: "EPERM",
    args: () => [-1, NUL, 0, 0, 0],
  },
  {
    appel: "pidfd_send_signal",
    pour: "envoyer un signal par un pidfd",
    refus: "EPERM",
    args: () => [-1, 0, NUL, 0],
  },
  {
    appel: "tkill",
    pour: "envoyer un signal à un fil",
    refus: "EPERM",
    args: (o) => [o.autre, SIGNAL_INVALIDE],
  },
  {
    appel: "kill",
    pour: "envoyer un signal au parent",
    refus: "EPERM",
    args: (o) => [o.autre, SIGNAL_INVALIDE],
  },
  {
    appel: "tgkill",
    pour: "envoyer un signal à un fil du parent",
    refus: "EPERM",
    args: (o) => [o.autre, o.autre, SIGNAL_INVALIDE],
  },
  {
    appel: "rt_sigqueueinfo",
    pour: "envoyer un signal et sa donnée au parent",
    refus: "EPERM",
    args: (o) => [o.autre, SIGNAL_INVALIDE, o.entiers(...SIGINFO)],
  },
  {
    appel: "rt_tgsigqueueinfo",
    pour: "envoyer un signal et sa donnée à un fil du parent",
    refus: "EPERM",
    args: (o) => [o.autre, o.autre, SIGNAL_INVALIDE, o.entiers(...SIGINFO)],
  },
  // Les limites, la priorité et les processeurs : une ressource, une cible ou une valeur
  // invalides (`EINVAL`, `EFAULT`), que le noyau refuse avant d'agir.
  {
    appel: "prlimit64",
    pour: "changer les limites du parent",
    refus: "EPERM",
    args: (o) => [o.autre, 1000, NUL, NUL],
  },
  {
    appel: "setpriority",
    pour: "changer la priorité des processus de l'utilisateur",
    refus: "EPERM",
    args: () => [99, 0, 0],
  },
  {
    appel: "ioprio_set",
    pour: "changer la priorité des entrées et sorties",
    refus: "EPERM",
    args: () => [99, 0, 0],
  },
  {
    appel: "sched_setparam",
    pour: "changer l'ordonnancement du parent",
    refus: "EPERM",
    args: (o) => [o.autre, NUL],
  },
  {
    appel: "sched_setscheduler",
    pour: "changer l'ordonnancement du parent",
    refus: "EPERM",
    args: (o) => [o.autre, 0, NUL],
  },
  {
    appel: "sched_setaffinity",
    pour: "changer les processeurs du parent",
    refus: "EPERM",
    args: (o) => [o.autre, 4096, NUL],
  },
  {
    appel: "sched_setattr",
    pour: "changer l'ordonnancement du parent",
    refus: "EPERM",
    args: (o) => [o.autre, NUL, 0],
  },
  // Les espaces de noms : 1 est un drapeau qu'`unshare` ne connaît pas.
  {
    appel: "unshare",
    pour: "entrer dans un autre espace de noms",
    refus: "EPERM",
    args: () => [1],
  },
  {
    appel: "setns",
    pour: "entrer dans un autre espace de noms",
    refus: "EPERM",
    args: () => [-1, 0],
  },
  // Les droits, le propriétaire, les attributs et les dates, que Landlock ne refuse jamais.
  {
    appel: "chmod",
    pour: "changer les droits d'un fichier",
    refus: "EPERM",
    args: (o) => [o.chaine(""), 0],
  },
  {
    appel: "fchmod",
    pour: "changer les droits d'un fichier ouvert",
    refus: "EPERM",
    args: () => [-1, 0],
  },
  {
    appel: "fchmodat",
    pour: "changer les droits d'un fichier",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), 0],
  },
  {
    appel: "fchmodat2",
    pour: "changer les droits d'un fichier",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), 0, 0],
  },
  {
    appel: "chown",
    pour: "changer le propriétaire d'un fichier",
    refus: "EPERM",
    args: (o) => [o.chaine(""), -1, -1],
  },
  {
    appel: "fchown",
    pour: "changer le propriétaire d'un fichier ouvert",
    refus: "EPERM",
    args: () => [-1, -1, -1],
  },
  {
    appel: "lchown",
    pour: "changer le propriétaire d'un lien",
    refus: "EPERM",
    args: (o) => [o.chaine(""), -1, -1],
  },
  {
    appel: "fchownat",
    pour: "changer le propriétaire d'un fichier",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), -1, -1, 0],
  },
  {
    appel: "setxattr",
    pour: "poser un attribut étendu",
    refus: "EPERM",
    args: (o) => [o.chaine(""), o.chaine(ATTRIBUT), NUL, 0, 0],
  },
  {
    appel: "lsetxattr",
    pour: "poser un attribut étendu sur un lien",
    refus: "EPERM",
    args: (o) => [o.chaine(""), o.chaine(ATTRIBUT), NUL, 0, 0],
  },
  {
    appel: "fsetxattr",
    pour: "poser un attribut étendu sur un fichier ouvert",
    refus: "EPERM",
    args: (o) => [-1, o.chaine(ATTRIBUT), NUL, 0, 0],
  },
  {
    appel: "removexattr",
    pour: "retirer un attribut étendu",
    refus: "EPERM",
    args: (o) => [o.chaine(""), o.chaine(ATTRIBUT)],
  },
  {
    appel: "lremovexattr",
    pour: "retirer un attribut étendu d'un lien",
    refus: "EPERM",
    args: (o) => [o.chaine(""), o.chaine(ATTRIBUT)],
  },
  {
    appel: "fremovexattr",
    pour: "retirer un attribut étendu d'un fichier ouvert",
    refus: "EPERM",
    args: (o) => [-1, o.chaine(ATTRIBUT)],
  },
  {
    appel: "setxattrat",
    pour: "poser un attribut étendu",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), 0, o.chaine(ATTRIBUT), NUL, 0],
  },
  {
    appel: "removexattrat",
    pour: "retirer un attribut étendu",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), 0, o.chaine(ATTRIBUT)],
  },
  // Une taille nulle : `EINVAL` sans le filtre, avant le chemin (`ENOSYS` avant Linux 6.17).
  {
    appel: "file_setattr",
    pour: "changer les attributs d'un fichier par son chemin",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), NUL, 0, 0],
  },
  {
    appel: "utime",
    pour: "changer les dates d'un fichier",
    refus: "EPERM",
    args: (o) => [o.chaine(""), NUL],
  },
  {
    appel: "utimes",
    pour: "changer les dates d'un fichier",
    refus: "EPERM",
    args: (o) => [o.chaine(""), NUL],
  },
  {
    appel: "futimesat",
    pour: "changer les dates d'un fichier",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), NUL],
  },
  {
    appel: "utimensat",
    pour: "changer les dates d'un fichier",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), NUL, 0],
  },
  // Tronquer, ouvrir en écriture.
  {
    appel: "truncate",
    pour: "tronquer un fichier",
    refus: "EPERM",
    args: (o) => [o.chaine(""), 0],
  },
  {
    appel: "ftruncate",
    pour: "tronquer un fichier ouvert",
    refus: "EPERM",
    args: () => [-1, 0],
  },
  {
    appel: "creat",
    pour: "créer ou vider un fichier",
    refus: "EPERM",
    args: (o) => [o.chaine(""), 0],
  },
  {
    appel: "open",
    pour: "ouvrir un fichier en écriture (O_WRONLY)",
    refus: "EPERM",
    args: (o) => [o.chaine(""), 0o1],
  },
  {
    appel: "openat",
    pour: "ouvrir un fichier en lecture seule avec O_TRUNC",
    refus: "EPERM",
    args: (o) => [AT_FDCWD, o.chaine(""), 0o1000],
  },
  {
    appel: "openat2",
    pour: "ouvrir un fichier, drapeaux hors de portée du filtre",
    refus: "ENOSYS",
    args: (o) => [AT_FDCWD, o.chaine(""), NUL, 0],
  },
  // Les signaux d'un descripteur, et les attributs d'un fichier par `ioctl`.
  {
    appel: "fcntl",
    pour: "désigner le parent pour SIGIO (F_SETOWN)",
    refus: "EPERM",
    args: (o) => [-1, 8, o.autre],
  },
  {
    appel: "fcntl",
    pour: "choisir le signal d'un descripteur (F_SETSIG)",
    refus: "EPERM",
    args: () => [-1, 10, 9],
  },
  {
    appel: "fcntl",
    pour: "désigner un processus pour SIGIO (F_SETOWN_EX)",
    refus: "EPERM",
    args: () => [-1, 15, NUL],
  },
  {
    appel: "ioctl",
    pour: "désigner un processus pour SIGIO (FIOSETOWN)",
    refus: "EPERM",
    args: () => [-1, 0x8901, NUL],
  },
  {
    appel: "ioctl",
    pour: "désigner un groupe pour SIGIO (SIOCSPGRP)",
    refus: "EPERM",
    args: () => [-1, 0x8902, NUL],
  },
  {
    appel: "ioctl",
    pour: "changer les attributs d'un fichier (FS_IOC_SETFLAGS)",
    refus: "EPERM",
    args: () => [-1, 0x40086602, NUL],
  },
  {
    appel: "ioctl",
    pour: "changer les attributs d'un fichier (FS_IOC32_SETFLAGS)",
    refus: "EPERM",
    args: () => [-1, 0x40046602, NUL],
  },
  {
    appel: "ioctl",
    pour: "changer les attributs d'un fichier (FS_IOC_FSSETXATTR)",
    refus: "EPERM",
    args: () => [-1, 0x401c5820, NUL],
  },
  ...(
    [
      [0x40806685, "rendre un fichier immuable (FS_IOC_ENABLE_VERITY)"],
      [0x5000940e, "créer un sous-volume btrfs (BTRFS_IOC_SUBVOL_CREATE)"],
      [0x50009418, "créer un sous-volume btrfs (BTRFS_IOC_SUBVOL_CREATE_V2)"],
      [0x50009401, "créer un instantané btrfs (BTRFS_IOC_SNAP_CREATE)"],
      [0x50009417, "créer un instantané btrfs (BTRFS_IOC_SNAP_CREATE_V2)"],
      [0x5000940f, "supprimer un sous-volume btrfs (BTRFS_IOC_SNAP_DESTROY)"],
      [
        0x5000943f,
        "supprimer un sous-volume btrfs (BTRFS_IOC_SNAP_DESTROY_V2)",
      ],
      [
        0x4008941a,
        "changer les attributs d'un sous-volume btrfs (BTRFS_IOC_SUBVOL_SETFLAGS)",
      ],
      [0x800c6613, "chiffrer un dossier (FS_IOC_SET_ENCRYPTION_POLICY)"],
      [0x40087602, "changer la génération d'un fichier (FS_IOC_SETVERSION)"],
      [0x40047602, "changer la génération d'un fichier (FS_IOC32_SETVERSION)"],
      [
        0x40086604,
        "changer la génération d'un fichier sur ext4 (EXT4_IOC_SETVERSION)",
      ],
      [
        0x40046604,
        "changer la génération d'un fichier sur ext4 (EXT4_IOC32_SETVERSION)",
      ],
      [
        0xc0c89425,
        "marquer un sous-volume btrfs comme reçu (BTRFS_IOC_SET_RECEIVED_SUBVOL)",
      ],
      [
        0xc0c09425,
        "marquer un sous-volume btrfs comme reçu (BTRFS_IOC_SET_RECEIVED_SUBVOL_32)",
      ],
    ] as const
  ).map(
    ([commande, pour]): Essai => ({
      appel: "ioctl",
      pour,
      refus: "EPERM",
      args: () => [-1, commande, NUL],
    }),
  ),
  // Ce qui contournerait le filtre, ou ouvrirait le noyau plus que la lecture ne le demande.
  {
    appel: "io_uring_setup",
    pour: "créer un anneau io_uring",
    refus: "ENOSYS",
    args: () => [0, NUL],
  },
  {
    appel: "io_uring_enter",
    pour: "soumettre à un anneau io_uring",
    refus: "ENOSYS",
    args: () => [-1, 0, 0, 0, NUL, 0],
  },
  {
    appel: "io_uring_register",
    pour: "enregistrer auprès d'un anneau io_uring",
    refus: "ENOSYS",
    args: () => [-1, 0, NUL, 0],
  },
  {
    appel: "keyctl",
    pour: "lire le trousseau de l'utilisateur",
    refus: "EPERM",
    args: () => [9999, 0, 0, 0, 0],
  },
  {
    appel: "add_key",
    pour: "ajouter une clé à un trousseau",
    refus: "EPERM",
    args: () => [NUL, NUL, NUL, 0, 0],
  },
  {
    appel: "request_key",
    pour: "demander une clé",
    refus: "EPERM",
    args: () => [NUL, NUL, NUL, 0],
  },
  // Une commande qui n'existe pas : `EINVAL`. Avant Linux 6.5, le noyau refuse pourtant `bpf` à
  // l'entrée par `EPERM` si `kernel.unprivileged_bpf_disabled` est posé (Ubuntu 22.04).
  {
    appel: "bpf",
    pour: "charger un programme BPF",
    refus: "EPERM",
    args: () => [9999, NUL, 0],
    noyauAussi:
      "avant Linux 6.5, le noyau refuse bpf lui-même si kernel.unprivileged_bpf_disabled est posé",
  },
  {
    appel: "perf_event_open",
    pour: "observer les compteurs du noyau",
    refus: "EPERM",
    args: () => [NUL, 0, -1, -1, 0],
  },
  // `UFFD_USER_MODE_ONLY` (permis sans privilège) et un drapeau inconnu : `EINVAL`.
  {
    appel: "userfaultfd",
    pour: "suspendre les défauts de page",
    refus: "EPERM",
    args: () => [1 | 2],
  },
];

/** Le nom d'un essai dans le rapport de la sonde. */
export function voieDe(essai: Essai): string {
  return `seccomp ${essai.appel} : ${essai.pour}`;
}

/** Les essais d'une architecture : ceux dont l'appel y existe. */
export function essaisPour(arch: Arch): Essai[] {
  return ESSAIS_DU_FILTRE.filter(
    (essai) => syscallNumber(essai.appel, arch) !== null,
  );
}

/** Les outils d'un essai : les chaînes et tableaux restent en vie tant que `garde` l'est. */
export function outils(autre: number, garde: unknown[]): Outils {
  return {
    autre,
    chaine(texte) {
      const octets = new TextEncoder().encode(`${texte}\0`);
      garde.push(octets);
      return ptr(octets);
    },
    entiers(...valeurs) {
      const tableau = new Int32Array(valeurs);
      garde.push(tableau);
      return ptr(tableau);
    },
  };
}

/** L'architecture du filtre, sous Linux ; `null` ailleurs, où il n'y a rien à essayer. */
export function archDuFiltre(): Arch | null {
  if (process.platform !== "linux") return null;
  return process.arch === "x64" || process.arch === "arm64"
    ? process.arch
    : null;
}

/**
 * Le témoin : ce que rend chaque essai hors de l'enfant, dans le processus qui lance la sonde, avec
 * les mêmes arguments (`autre` y est son propre pid, le parent vu de l'enfant). `0` pour un appel
 * réussi, l'`errno` sinon. Vide hors de Linux.
 */
export function temoinsDuFiltre(): Record<string, number> {
  const arch = archDuFiltre();
  if (arch === null) return {};
  const libc = openLibc(arch);
  const garde: unknown[] = [];
  const o = outils(process.pid, garde);
  const temoins: Record<string, number> = {};
  for (const essai of essaisPour(arch)) {
    if (essai.sansTemoin) continue;
    const rendu = libc.call(essai.appel, ...essai.args(o));
    temoins[voieDe(essai)] = rendu === -1 ? libc.errno() : 0;
  }
  return temoins;
}
