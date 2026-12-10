// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : le processus qui lit un document joint est isolé par le noyau, sous Linux.
 *
 * Trois sortes de preuves :
 *  - dans l'enfant : la sonde (`server/scripts/support/sonde-lecteur.ts`), lancée par le vrai lanceur
 *    des PDF, s'isole comme le vrai lecteur et essaie chaque voie, par les vraies fonctions. Sous
 *    Linux (la CI, les images), toutes échouent, et le parent ne reçoit rien. Ailleurs (macOS), rien
 *    n'est isolé : la sonde le dit, et ce test vérifie qu'elle ne ment pas ;
 *  - les deux vrais enfants, observés depuis `/proc` pendant qu'ils attendent leur document ;
 *  - sur tout système, le filtre seccomp, rejoué instruction par instruction par un interprète BPF
 *    écrit ici, et les règles Landlock, lues chemin par chemin. Les numéros d'appels système et les
 *    chemins attendus sont écrits ici, pas repris du module : une erreur de table s'y voit.
 *
 * La même sonde tourne dans les deux images livrées (CI, job `image` et `image du serveur`) :
 * `server/scripts/verifier-lecture-isolee.ts`.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ENFANTS_REELS,
  enfantIsole,
  eprouverLaSonde,
  etatEnClair,
  manquements,
  observerLesEnfantsReels,
  VOIES,
} from "../scripts/support/lecture-isolee";
import {
  type Arch,
  AUDIT_ARCH,
  type BpfInstruction,
  FS,
  handledFs,
  handledNet,
  type LandlockRule,
  landlockRules,
  SECCOMP_RET,
  SECOND_STAGE_MARK,
  scoped,
  seccompBytes,
  seccompProgram,
} from "../src/documents/kernel-sandbox";

const linux = process.platform === "linux";

/** Les voies que l'issue #609 nomme, telles que la sonde les appelle. */
const VOIES_DE_L_ISSUE = [
  "connexion par node:net",
  "requête par Bun.fetch",
  "programme lancé par node:child_process",
  "programme lancé par Bun.spawnSync",
  "environnement du parent (/proc/<pid du parent>/environ)",
  "écriture d'un fichier",
] as const;

describe("dans l'enfant qui lit, chaque voie échoue (#609)", () => {
  test("la sonde, lancée par le vrai lanceur : sous Linux tout est refusé par le noyau, ailleurs elle dit ce qui est ouvert", async () => {
    const rapport = await eprouverLaSonde();
    // `closeTheNetwork` a demandé l'isolement, sur tout système : la sonde en rend l'état.
    expect(rapport.isolement).not.toBeNull();
    for (const voie of VOIES_DE_L_ISSUE) expect(VOIES).toContain(voie);
    if (linux) {
      expect(rapport.isolement).toMatchObject({ kernel: true, seccomp: true });
      for (const voie of VOIES) {
        expect({ voie, verdict: rapport.voies[voie]?.verdict }).toEqual({
          voie,
          verdict: "refusé",
        });
      }
      expect(rapport.connexionsRecues).toBe(0);
      expect(rapport.fichierEcrit).toBe(false);
      expect(manquements({ ...rapport, enfantsReels: [] })).toEqual([
        "les vrais enfants n'ont pas tous été observés",
      ]);
    } else {
      // Rien n'est isolé hors de Linux, et la sonde ne le cache pas : la connexion part, le parent
      // la reçoit, et `manquements` ne rend pas une liste vide.
      expect(rapport.isolement).toEqual({
        kernel: false,
        platform: process.platform,
      });
      expect(rapport.voies["connexion par node:net"]?.verdict).toBe("ouvert");
      expect(rapport.voies["requête par Bun.fetch"]?.verdict).toBe("ouvert");
      expect(
        rapport.voies["programme lancé par node:child_process"]?.verdict,
      ).toBe("ouvert");
      expect(rapport.voies["écriture d'un fichier"]?.verdict).toBe("ouvert");
      expect(rapport.connexionsRecues).toBeGreaterThan(0);
      expect(
        manquements({ ...rapport, enfantsReels: [] }).length,
      ).toBeGreaterThan(0);
    }
  }, 60_000);

  test("les deux vrais enfants, PDF et bureautique, tournent sous seccomp et Landlock pendant qu'ils attendent leur document", async () => {
    const etats = await observerLesEnfantsReels();
    if (linux) {
      expect(etats.map((etat) => etat.enfant)).toEqual(
        ENFANTS_REELS.map(({ enfant }) => enfant),
      );
      for (const etat of etats) {
        // Un filtre de plus que l'observateur : dans un conteneur, Docker a déjà posé le sien.
        expect({ etat: etatEnClair(etat), isole: enfantIsole(etat) }).toEqual({
          etat: etatEnClair(etat),
          isole: true,
        });
        expect(etat.noNewPrivs).toBe("1");
        expect(etat.relanceSousLandlock).toBe(true);
      }
    } else {
      expect(etats).toEqual([]);
    }
  }, 60_000);

  test("le filtre de Docker seul ne passe pas pour l'isolement de l'enfant", () => {
    const isole = {
      enfant: "PDF",
      filtresSeccomp: 2,
      filtresDeLObservateur: 1,
      noNewPrivs: "1",
      relanceSousLandlock: true,
    };
    expect(enfantIsole(isole)).toBe(true);
    // Dans un conteneur, `Seccomp: 2` est vrai de tout processus : seul le compte des filtres dit
    // que l'enfant a posé le sien.
    expect(enfantIsole({ ...isole, filtresSeccomp: 1 })).toBe(false);
    expect(enfantIsole({ ...isole, filtresSeccomp: null })).toBe(false);
    expect(enfantIsole({ ...isole, noNewPrivs: "0" })).toBe(false);
    expect(enfantIsole({ ...isole, relanceSousLandlock: false })).toBe(false);
  });

  test("une marque de relance posée sans Landlock ne fait pas lire : l'enfant s'arrête", async () => {
    const script = ENFANTS_REELS[0].script;
    const child = Bun.spawn(
      [
        process.execPath,
        "--smol",
        "--no-env-file",
        "--no-install",
        script,
        JSON.stringify(ENFANTS_REELS[0].limites),
      ],
      {
        cwd: join(script, ".."),
        env: { DO_NOT_TRACK: "1", [SECOND_STAGE_MARK]: "1" },
        stdin: new TextEncoder().encode("%PDF-1.4"),
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    const sortie = await new Response(child.stdout).text();
    await child.exited;
    if (linux) {
      expect(child.exitCode).not.toBe(0);
      expect(sortie).toBe("");
    } else {
      // Hors de Linux, la marque ne veut rien dire : l'enfant lit, sans isolement.
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(sortie)).toEqual({ ok: false, reason: "malformed" });
    }
  }, 30_000);
});

/** `struct seccomp_data`, petit-boutiste : le numéro, l'architecture, puis six arguments. */
function seccompData(arch: number, nr: number, args: number[] = []): DataView {
  const view = new DataView(new ArrayBuffer(64));
  view.setUint32(0, nr, true);
  view.setUint32(4, arch, true);
  args.forEach((value, index) => {
    view.setBigUint64(16 + 8 * index, BigInt(value), true);
  });
  return view;
}

/** Un interprète BPF classique, réduit aux instructions qu'un filtre seccomp de ce module emploie. */
function runFilter(program: readonly BpfInstruction[], data: DataView): number {
  let accumulator = 0;
  let pc = 0;
  for (let steps = 0; steps < program.length; steps++) {
    const instruction = program[pc];
    if (instruction === undefined)
      throw new Error(`saut hors du programme (${pc})`);
    const [code, jt, jf, k] = instruction;
    switch (code) {
      case 0x20:
        accumulator = data.getUint32(k, true);
        pc++;
        break;
      case 0x15:
        pc += 1 + (accumulator === k >>> 0 ? jt : jf);
        break;
      case 0x35:
        pc += 1 + (accumulator >>> 0 >= k >>> 0 ? jt : jf);
        break;
      case 0x45:
        pc += 1 + ((accumulator & k) !== 0 ? jt : jf);
        break;
      case 0x06:
        return k >>> 0;
      default:
        throw new Error(`instruction inconnue ${code}`);
    }
  }
  throw new Error("le programme ne rend rien");
}

const PID = 4242;
const ALLOW = SECCOMP_RET.ALLOW;
const errno = SECCOMP_RET.errno;
const EPERM = 1;
const EACCES = 13;
const ENOSYS = 38;

/**
 * Les numéros, écrits ici d'après `arch/x86/entry/syscalls/syscall_64.tbl` et
 * `include/uapi/asm-generic/unistd.h`, et ce que le filtre doit en faire. `null` : absent de
 * l'architecture.
 */
const ATTENDUS: Array<{
  nom: string;
  x64: number | null;
  arm64: number | null;
  args?: number[];
  rend: number;
}> = [
  // Le réseau.
  { nom: "socket", x64: 41, arm64: 198, rend: errno(EACCES) },
  { nom: "connect", x64: 42, arm64: 203, rend: errno(EACCES) },
  { nom: "bind", x64: 49, arm64: 200, rend: errno(EACCES) },
  { nom: "listen", x64: 50, arm64: 201, rend: errno(EACCES) },
  { nom: "accept", x64: 43, arm64: 202, rend: errno(EACCES) },
  { nom: "accept4", x64: 288, arm64: 242, rend: errno(EACCES) },
  // Les processus.
  { nom: "execve", x64: 59, arm64: 221, rend: errno(EACCES) },
  { nom: "execveat", x64: 322, arm64: 281, rend: errno(EACCES) },
  { nom: "fork", x64: 57, arm64: null, rend: errno(EPERM) },
  { nom: "vfork", x64: 58, arm64: null, rend: errno(EPERM) },
  {
    nom: "clone d'un processus (SIGCHLD)",
    x64: 56,
    arm64: 220,
    args: [17],
    rend: errno(EPERM),
  },
  {
    nom: "clone de vfork (CLONE_VM | CLONE_VFORK)",
    x64: 56,
    arm64: 220,
    args: [0x4100],
    rend: errno(EPERM),
  },
  {
    nom: "clone d'un fil (pthread_create)",
    x64: 56,
    arm64: 220,
    args: [0x3d0f00],
    rend: ALLOW,
  },
  { nom: "clone3", x64: 435, arm64: 435, rend: errno(ENOSYS) },
  // Les autres processus.
  { nom: "ptrace", x64: 101, arm64: 117, rend: errno(EPERM) },
  { nom: "process_vm_readv", x64: 310, arm64: 270, rend: errno(EPERM) },
  { nom: "process_vm_writev", x64: 311, arm64: 271, rend: errno(EPERM) },
  { nom: "pidfd_getfd", x64: 438, arm64: 438, rend: errno(EPERM) },
  {
    nom: "kill du parent",
    x64: 62,
    arm64: 129,
    args: [PID - 1, 9],
    rend: errno(EPERM),
  },
  {
    nom: "kill du groupe (0)",
    x64: 62,
    arm64: 129,
    args: [0, 9],
    rend: errno(EPERM),
  },
  {
    nom: "kill de tous (-1)",
    x64: 62,
    arm64: 129,
    args: [0xffffffff, 9],
    rend: errno(EPERM),
  },
  { nom: "kill de soi", x64: 62, arm64: 129, args: [PID, 15], rend: ALLOW },
  { nom: "tkill", x64: 200, arm64: 130, args: [PID, 9], rend: errno(EPERM) },
  {
    nom: "tgkill d'un autre",
    x64: 234,
    arm64: 131,
    args: [1, 1, 9],
    rend: errno(EPERM),
  },
  {
    nom: "tgkill d'un de ses fils",
    x64: 234,
    arm64: 131,
    args: [PID, PID + 3, 10],
    rend: ALLOW,
  },
  { nom: "pidfd_send_signal", x64: 424, arm64: 424, rend: errno(EPERM) },
  {
    nom: "prlimit64 du parent",
    x64: 302,
    arm64: 261,
    args: [PID - 1],
    rend: errno(EPERM),
  },
  { nom: "prlimit64 de soi (0)", x64: 302, arm64: 261, args: [0], rend: ALLOW },
  {
    nom: "setpriority (tous les processus de l'utilisateur)",
    x64: 141,
    arm64: 140,
    args: [2, 0, 19],
    rend: errno(EPERM),
  },
  { nom: "ioprio_set", x64: 251, arm64: 30, rend: errno(EPERM) },
  {
    nom: "sched_setaffinity du parent",
    x64: 203,
    arm64: 122,
    args: [PID - 1],
    rend: errno(EPERM),
  },
  {
    nom: "sched_setaffinity de soi (0)",
    x64: 203,
    arm64: 122,
    args: [0],
    rend: ALLOW,
  },
  {
    nom: "sched_setscheduler du parent",
    x64: 144,
    arm64: 119,
    args: [PID - 1],
    rend: errno(EPERM),
  },
  {
    nom: "sched_setattr du parent",
    x64: 314,
    arm64: 274,
    args: [PID - 1],
    rend: errno(EPERM),
  },
  { nom: "unshare", x64: 272, arm64: 97, rend: errno(EPERM) },
  { nom: "setns", x64: 308, arm64: 268, rend: errno(EPERM) },
  // Ce que Landlock ne refuse pas.
  { nom: "fchmodat", x64: 268, arm64: 53, rend: errno(EPERM) },
  { nom: "fchownat", x64: 260, arm64: 54, rend: errno(EPERM) },
  { nom: "setxattr", x64: 188, arm64: 5, rend: errno(EPERM) },
  { nom: "utimensat", x64: 280, arm64: 88, rend: errno(EPERM) },
  { nom: "io_uring_setup", x64: 425, arm64: 425, rend: errno(ENOSYS) },
  // Ce que la lecture fait, et qui passe.
  { nom: "read", x64: 0, arm64: 63, rend: ALLOW },
  { nom: "write", x64: 1, arm64: 64, rend: ALLOW },
  { nom: "openat", x64: 257, arm64: 56, rend: ALLOW },
  { nom: "mmap", x64: 9, arm64: 222, rend: ALLOW },
  { nom: "futex", x64: 202, arm64: 98, rend: ALLOW },
  { nom: "socketpair", x64: 53, arm64: 199, rend: ALLOW },
  { nom: "sendto", x64: 44, arm64: 206, rend: ALLOW },
  { nom: "exit_group", x64: 231, arm64: 94, rend: ALLOW },
];

describe("le filtre seccomp, rejoué instruction par instruction", () => {
  for (const arch of ["x64", "arm64"] as Arch[]) {
    const program = seccompProgram(arch, PID);
    const audit = arch === "x64" ? 0xc000003e : 0xc00000b7;

    test(`${arch} : chaque appel nommé rend ce qu'il doit`, () => {
      expect(AUDIT_ARCH[arch]).toBe(audit);
      for (const attendu of ATTENDUS) {
        const nr = attendu[arch];
        if (nr === null) continue;
        expect({
          appel: attendu.nom,
          rend: runFilter(program, seccompData(audit, nr, attendu.args)),
        }).toEqual({ appel: attendu.nom, rend: attendu.rend });
      }
    });

    test(`${arch} : une autre architecture est tuée`, () => {
      expect(runFilter(program, seccompData(0x40000003, 1))).toBe(
        SECCOMP_RET.KILL_PROCESS,
      );
      const autre = arch === "x64" ? 0xc00000b7 : 0xc000003e;
      expect(runFilter(program, seccompData(autre, 0))).toBe(
        SECCOMP_RET.KILL_PROCESS,
      );
    });

    test(`${arch} : le programme tient dans les bornes du noyau et s'écrit sur huit octets par instruction`, () => {
      expect(program.length).toBeLessThan(4096);
      // Le noyau refuse un saut hors du programme, et un programme qui ne finit pas par un retour.
      program.forEach(([code, jt, jf], index) => {
        if (code === 0x06 || code === 0x20) return;
        expect(index + 1 + jt).toBeLessThan(program.length);
        expect(index + 1 + jf).toBeLessThan(program.length);
      });
      expect(program.at(-1)?.[0]).toBe(0x06);
      const bytes = seccompBytes(program);
      expect(bytes.byteLength).toBe(program.length * 8);
      const view = new DataView(bytes.buffer);
      const last = program.at(-1);
      expect(view.getUint16((program.length - 1) * 8, true)).toBe(
        last?.[0] ?? -1,
      );
      expect(view.getUint32((program.length - 1) * 8 + 4, true)).toBe(ALLOW);
    });
  }

  test("x64 : un appel de l'ABI x32 est refusé, il passerait à côté des numéros", () => {
    const program = seccompProgram("x64", PID);
    // socket dans l'ABI x32 : 0x40000000 + 41.
    expect(runFilter(program, seccompData(0xc000003e, 0x40000029))).toBe(
      errno(ENOSYS),
    );
  });
});

/** Les droits qu'une règle donne sur ce chemin, ou 0 si aucune ne le couvre. */
function droits(rules: readonly LandlockRule[], path: string): bigint {
  let access = 0n;
  for (const rule of rules) {
    if (
      path === rule.path ||
      path.startsWith(rule.path === "/" ? "/" : `${rule.path}/`)
    ) {
      access |= rule.access;
    }
  }
  return access;
}

const lit = (rules: readonly LandlockRule[], path: string) =>
  (droits(rules, path) & FS.READ_FILE) !== 0n;

describe("les règles Landlock : ce que le lecteur peut ouvrir", () => {
  const PLACES = {
    pid: 4242,
    execPath: "/usr/local/bin/bun",
    main: "/app/server/src/documents/pdf-text-child.ts",
    server: "/app/server",
    root: "/app",
  };
  const rules = landlockRules(PLACES);

  test("aucune règle ne donne un droit d'écrire, de créer, de supprimer, de renommer ou de tronquer", () => {
    const lecture = FS.READ_FILE | FS.READ_DIR | FS.EXECUTE;
    for (const rule of rules) {
      expect({ path: rule.path, autres: rule.access & ~lecture }).toEqual({
        path: rule.path,
        autres: 0n,
      });
    }
  });

  test("la racine se liste mais ne se lit pas ; seuls Bun et les bibliothèques s'exécutent", () => {
    expect(rules.find((rule) => rule.path === "/")?.access).toBe(FS.READ_DIR);
    for (const rule of rules) {
      if ((rule.access & FS.EXECUTE) === 0n) continue;
      expect([
        "/usr",
        "/lib",
        "/lib64",
        "/lib32",
        "/libx32",
        "/bin",
        "/sbin",
        "/usr/local/bin/bun",
      ]).toContain(rule.path);
    }
  });

  test("le code, Bun et ses bibliothèques, et son propre /proc se lisent", () => {
    for (const path of [
      "/app/server/src/documents/pdf-text-child.ts",
      "/app/server/src/documents/office-markdown.ts",
      "/app/server/node_modules/unpdf/dist/index.mjs",
      "/app/node_modules/.bun/htmlparser2@10.1.0/node_modules/htmlparser2/dist/index.js",
      "/app/server/package.json",
      "/app/server/tsconfig.json",
      "/app/tsconfig.base.json",
      "/usr/local/bin/bun",
      "/usr/lib/x86_64-linux-gnu/libc.so.6",
      "/proc/4242/maps",
      "/proc/4242/task/4243/stat",
      "/proc/meminfo",
      "/dev/urandom",
    ]) {
      expect({ path, lu: lit(rules, path) }).toEqual({ path, lu: true });
    }
  });

  test("ni le /proc d'un autre processus, ni les secrets, ni les fichiers du serveur hors du code ne se lisent", () => {
    for (const path of [
      "/proc/4241/environ",
      "/proc/1/environ",
      "/proc/42420/environ",
      "/proc/4242",
      "/app/.env",
      "/app/server/.env",
      "/app/.openbot/model-oauth.json",
      "/app/server/scripts/rechiffrer-v1.ts",
      "/app/server/tests/fixtures/pdf.ts",
      "/run/secrets/db_password",
      "/run/s6/container_environment/KEY_ENCRYPTION_KEY",
      "/var/run/secrets/kubernetes.io/serviceaccount/token",
      "/var/lib/postgresql/data/pg_hba.conf",
      "/tmp/escouade-sonde/secret.txt",
      "/home/apiuser/.bun/install/cache/x",
      "/workspace/rapport.md",
      "/profiles/session",
      "/etc/shadow",
      "/etc/hostname",
      "/openbot/model-oauth.json",
    ]) {
      expect({ path, lu: lit(rules, path) }).toEqual({
        path,
        lu: path === "/proc/4242",
      });
    }
  });

  test("le dossier du script lancé se lit, sauf s'il est la racine ou server/", () => {
    const sonde = landlockRules({
      ...PLACES,
      main: "/app/server/scripts/support/sonde-lecteur.ts",
    });
    expect(lit(sonde, "/app/server/scripts/support/lecture-isolee.ts")).toBe(
      true,
    );
    expect(lit(sonde, "/app/server/scripts/rechiffrer-v1.ts")).toBe(false);
    for (const main of ["/app/x.ts", "/app/server/x.ts"]) {
      const large = landlockRules({ ...PLACES, main });
      expect({ main, env: lit(large, "/app/.env") }).toEqual({
        main,
        env: false,
      });
      expect({ main, env: lit(large, "/app/server/.env") }).toEqual({
        main,
        env: false,
      });
    }
  });

  test("les entrées de /proc sont gardées ouvertes à travers la relance", () => {
    expect(
      rules
        .filter((rule) => rule.pin)
        .map((rule) => rule.path)
        .sort(),
    ).toEqual(["/proc/4242", "/proc/sys"]);
  });

  test("chaque version de Landlock prend en charge tous les droits qu'elle connaît", () => {
    const abi1 = (1n << 13n) - 1n;
    expect(handledFs(1)).toBe(abi1);
    expect(handledFs(2)).toBe(abi1 | FS.REFER);
    expect(handledFs(3)).toBe(abi1 | FS.REFER | FS.TRUNCATE);
    expect(handledFs(4)).toBe(abi1 | FS.REFER | FS.TRUNCATE);
    expect(handledFs(5)).toBe(abi1 | FS.REFER | FS.TRUNCATE | FS.IOCTL_DEV);
    expect(handledFs(8)).toBe(handledFs(5));
    expect([handledNet(3), handledNet(4), handledNet(6)]).toEqual([0n, 3n, 3n]);
    expect([scoped(5), scoped(6), scoped(8)]).toEqual([0n, 3n, 3n]);
  });
});
