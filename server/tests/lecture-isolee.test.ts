// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : le processus qui lit un document joint est isolé par le noyau, sous Linux.
 *
 * Trois sortes de preuves :
 *  - dans l'enfant : la sonde (`server/scripts/support/sonde-lecteur.ts`), lancée par le vrai lanceur
 *    des PDF, s'isole comme le vrai lecteur et essaie chaque voie, par les vraies fonctions. Sous
 *    Linux (la CI, les images), toutes échouent, et le parent ne reçoit rien. Chaque règle du filtre
 *    seccomp y a aussi son essai (`server/scripts/support/essais-du-filtre.ts`), refusé par le code
 *    du filtre. Ailleurs (macOS), rien n'est isolé : la sonde le dit, et ce test vérifie qu'elle ne
 *    ment pas ;
 *  - les deux vrais enfants, observés depuis `/proc` pendant qu'ils attendent leur document, fil par
 *    fil (au moins deux) : le filtre se pose sur les fils que Bun a déjà par `TSYNC`, seul ;
 *  - sur tout système, le filtre seccomp, rejoué instruction par instruction par un interprète BPF
 *    écrit ici, et les règles Landlock, lues chemin par chemin. Les numéros d'appels système et les
 *    chemins attendus sont écrits ici, pas repris du module : une erreur de table s'y voit. Un test
 *    échoue si une règle du filtre n'a pas sa ligne ici, ou pas son essai dans la sonde. La pose du
 *    filtre (`TSYNC`) et le retrait des capacités sont joués avec une bibliothèque C factice, la
 *    vérification de chaque fil au second temps avec des `status` écrits à la main.
 *
 * La même sonde tourne dans les deux images livrées (CI, job `image` et `image du serveur`) :
 * `server/scripts/verifier-lecture-isolee.ts`.
 */
import { ptr, read } from "bun:ffi";
import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ERRNO,
  ESSAIS_DU_FILTRE,
  essaisPour,
  type Outils,
  voieDe,
} from "../scripts/support/essais-du-filtre";
import {
  ENFANTS_REELS,
  enfantIsole,
  eprouverLaSonde,
  etatEnClair,
  FILS_OBSERVES_AU_MOINS,
  type FilDeLEnfant,
  manquements,
  observerLesEnfantsReels,
  VOIES,
  voiesAttendues,
} from "../scripts/support/lecture-isolee";
import {
  type Arch,
  AUDIT_ARCH,
  type BpfInstruction,
  dropCapabilities,
  FS,
  handledFs,
  handledNet,
  installSeccomp,
  type LandlockRule,
  landlockHolds,
  landlockRules,
  SECCOMP_RET,
  SECCOMP_RULES,
  SECOND_STAGE_MARK,
  scoped,
  seccompBytes,
  seccompProgram,
  syscallNumber,
  threadsNotConfined,
} from "../src/documents/kernel-sandbox";
import {
  createOfficeExtractor,
  officeFileRefusal,
  officeRefusalError,
  officeRefusalMessage,
} from "../src/documents/office-text";
import {
  createPdfExtractor,
  pdfFileRefusal,
  pdfRefusalError,
  pdfRefusalMessage,
} from "../src/documents/pdf-text";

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

/**
 * Les voies que seul le filtre seccomp ferme sur un noyau dont Landlock ne les couvre pas : tronquer
 * (Landlock 3, Linux 6.2) et désigner le parent pour les signaux d'un descripteur (Landlock 6, Linux
 * 6.12). La revue de la PR de #609 les a trouvées ouvertes.
 */
const VOIES_DU_FILTRE = [
  "tronquer un fichier par son chemin (truncate)",
  "tronquer un fichier à l'ouverture (O_TRUNC)",
  "ouvrir un fichier en écriture (O_WRONLY)",
  "tronquer un descripteur (ftruncate)",
  "signaux d'un descripteur vers le parent (fcntl F_SETOWN)",
  "signaux d'un descripteur vers le parent (fcntl F_SETOWN_EX)",
  "signal choisi pour un descripteur (fcntl F_SETSIG)",
  "signaux d'une socket locale vers le parent (ioctl FIOSETOWN)",
] as const;

describe("dans l'enfant qui lit, chaque voie échoue (#609)", () => {
  test("la sonde, lancée par le vrai lanceur : sous Linux tout est refusé par le noyau, ailleurs elle dit ce qui est ouvert", async () => {
    const rapport = await eprouverLaSonde();
    // `closeTheNetwork` a demandé l'isolement, sur tout système : la sonde en rend l'état.
    expect(rapport.isolement).not.toBeNull();
    for (const voie of [...VOIES_DE_L_ISSUE, ...VOIES_DU_FILTRE])
      expect(VOIES).toContain(voie);
    if (linux) {
      // Les fils vérifiés un par un au second temps : au moins celui qui a posé le filtre.
      expect(rapport.isolement).toMatchObject({ kernel: true, seccomp: true });
      expect(
        (rapport.isolement as { threads?: number }).threads,
      ).toBeGreaterThanOrEqual(1);
      expect(rapport.architecture).toBe(process.arch);
      for (const voie of voiesAttendues(rapport.architecture)) {
        expect({ voie, verdict: rapport.voies[voie]?.verdict }).toEqual({
          voie,
          verdict: "refusé",
        });
      }
      // Chaque règle du filtre, par son essai : refusée avec le code du filtre. Hors d'un
      // conteneur, aucun autre filtre ne pèse sur ce test, et le témoin du parent le confirme : le
      // refus vient du filtre de l'enfant. Dans un conteneur, Docker en refuse certains aussi, et
      // le noyau lui-même refuse `bpf` sur certains systèmes (`noyauAussi`, essais-du-filtre.ts).
      const filtresDuTest = Number(
        /^Seccomp_filters:\s+(\d+)$/m.exec(
          readFileSync("/proc/self/status", "utf8"),
        )?.[1] ?? "0",
      );
      for (const essai of essaisPour(rapport.architecture as Arch)) {
        const voie = voieDe(essai);
        expect({ voie, detail: rapport.voies[voie]?.detail }).toEqual({
          voie,
          detail:
            filtresDuTest === 0 && essai.noyauAussi === undefined
              ? `${essai.refus}, par le filtre seccomp`
              : expect.stringMatching(new RegExp(`^${essai.refus}, `)),
        });
      }
      expect(rapport.connexionsRecues).toBe(0);
      expect(rapport.fichierEcrit).toBe(false);
      // Tronquer et désigner le parent pour des signaux : refusés par le filtre lui-même (EPERM),
      // pas seulement par Landlock, qui ne les couvre pas sur un noyau plus ancien que la CI.
      expect(rapport.fichierTronque).toBe(false);
      for (const voie of VOIES_DU_FILTRE) {
        expect({ voie, detail: rapport.voies[voie]?.detail }).toEqual({
          voie,
          detail: "EPERM, par le filtre seccomp",
        });
      }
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
      for (const voie of [
        ...VOIES_DU_FILTRE,
        ...ESSAIS_DU_FILTRE.map(voieDe),
      ]) {
        expect(rapport.voies[voie]?.verdict).toBe("sans objet");
      }
      expect(rapport.fichierTronque).toBe(false);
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
        // Chaque fil, un filtre de plus que l'observateur : dans un conteneur, Docker a déjà posé le
        // sien. Les fils que Bun avait avant la pose ne l'ont que par `TSYNC`.
        expect({ etat: etatEnClair(etat), isole: enfantIsole(etat) }).toEqual({
          etat: etatEnClair(etat),
          isole: true,
        });
        expect(etat.fils.length).toBeGreaterThanOrEqual(FILS_OBSERVES_AU_MOINS);
        for (const fil of etat.fils) {
          expect(fil).toMatchObject({ seccomp: "2", noNewPrivs: "1" });
          expect(fil.filtresSeccomp).toBeGreaterThan(
            etat.filtresDeLObservateur ?? Number.POSITIVE_INFINITY,
          );
        }
        expect(etat.relanceSousLandlock).toBe(true);
      }
    } else {
      expect(etats).toEqual([]);
    }
  }, 60_000);

  test("le filtre de Docker seul ne passe pas pour l'isolement de l'enfant, ni un filtre posé sur un seul fil", () => {
    const fil: FilDeLEnfant = {
      fil: "100",
      seccomp: "2",
      filtresSeccomp: 2,
      noNewPrivs: "1",
      capacitesPermises: "0000000000000000",
      capacitesEffectives: "0000000000000000",
    };
    const isole = {
      enfant: "PDF",
      filtresDeLObservateur: 1,
      fils: [fil, { ...fil, fil: "101" }, { ...fil, fil: "102" }],
      relanceSousLandlock: true,
    };
    expect(enfantIsole(isole)).toBe(true);
    const unFilQui = (ecart: Partial<FilDeLEnfant>) => ({
      ...isole,
      fils: [fil, { ...fil, fil: "101", ...ecart }, { ...fil, fil: "102" }],
    });
    // Dans un conteneur, `Seccomp: 2` est vrai de tout processus : seul le compte des filtres dit
    // que l'enfant a posé le sien. Un fil qui n'a que celui de Docker : le filtre ne s'est posé que
    // sur le fil qui l'a demandé, sans `TSYNC`.
    expect(enfantIsole(unFilQui({ filtresSeccomp: 1 }))).toBe(false);
    expect(enfantIsole(unFilQui({ filtresSeccomp: null }))).toBe(false);
    expect(enfantIsole(unFilQui({ seccomp: "0" }))).toBe(false);
    expect(enfantIsole(unFilQui({ noNewPrivs: "0" }))).toBe(false);
    expect(
      enfantIsole(unFilQui({ capacitesEffectives: "000001ffffffffff" })),
    ).toBe(false);
    expect(
      enfantIsole(unFilQui({ capacitesPermises: "0000000000200000" })),
    ).toBe(false);
    expect(enfantIsole({ ...isole, relanceSousLandlock: false })).toBe(false);
    expect(enfantIsole({ ...isole, filtresDeLObservateur: null })).toBe(false);
    // Un seul fil observé ne dit rien des autres.
    expect(enfantIsole({ ...isole, fils: [fil] })).toBe(false);
    expect(enfantIsole({ ...isole, fils: [] })).toBe(false);
    expect(etatEnClair(unFilQui({ filtresSeccomp: 1 }))).toBe(
      "PDF : 3 fil(s) (l'observateur a 1 filtre(s) seccomp), 2 × Seccomp 2, 2 filtre(s), no_new_privs 1, CapPrm 0000000000000000, CapEff 0000000000000000 ; 1 × Seccomp 2, 1 filtre(s), no_new_privs 1, CapPrm 0000000000000000, CapEff 0000000000000000, relancé sous Landlock : oui",
    );
  });

  test("une marque de relance posée sans Landlock ne fait pas lire : l'enfant s'arrête et le dit", async () => {
    const script = ENFANTS_REELS[0].script;
    // Sous Linux, `no_new_privs` est posé AVANT l'enfant (`setpriv`, d'util-linux) : seccomp se
    // poserait alors sans privilège, et seule la vérification de Landlock au second temps
    // (`landlockHolds`) peut encore l'arrêter. Sans elle, l'enfant lirait le document.
    const setpriv = linux ? Bun.which("setpriv") : null;
    if (linux) {
      expect({ setpriv }).not.toEqual({ setpriv: null });
    }
    const child = Bun.spawn(
      [
        ...(setpriv === null ? [] : [setpriv, "--no-new-privs"]),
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
      // Arrêté avant de lire, et il le dit : ni « endommagé », ni une sortie vide.
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(sortie)).toEqual({ ok: false, reason: "unconfined" });
    } else {
      // Hors de Linux, la marque ne veut rien dire : l'enfant lit, sans isolement.
      expect(child.exitCode).toBe(0);
      expect(JSON.parse(sortie)).toEqual({ ok: false, reason: "malformed" });
    }
  }, 30_000);

  test("Landlock ne compte pour en place que si le /proc du parent répond EACCES", () => {
    const issue = (code?: string) => (_path: string) => {
      if (code === undefined) return;
      throw Object.assign(new Error(code), { code });
    };
    expect(landlockHolds(4242, issue("EACCES"))).toBe(true);
    // Lisible : hors du domaine. Toute autre erreur : rien ne prouve le domaine.
    expect(landlockHolds(4242, issue())).toBe(false);
    expect(landlockHolds(4242, issue("ENOENT"))).toBe(false);
    expect(landlockHolds(4242, issue("EPERM"))).toBe(false);
    const vus: string[] = [];
    landlockHolds(4242, (path) => {
      vus.push(path);
    });
    expect(vus).toEqual(["/proc/4242/status"]);
  });
});

describe("le filtre sur chaque fil, et aucune capacité (#609)", () => {
  test("le filtre se pose sur tous les fils d'un coup (TSYNC), et une pose refusée arrête l'enfant", () => {
    const filtre = seccompBytes(seccompProgram("x64", PID));
    const vus: unknown[] = [];
    installSeccomp(
      {
        call(nom, ...args) {
          const [operation, drapeaux, programme] = args.map(Number);
          vus.push({
            nom,
            operation,
            drapeaux,
            instructions: read.u16(programme ?? 0, 0),
            adresse: read.ptr(programme ?? 0, 8),
          });
          return 0;
        },
        errno: () => 0,
      },
      filtre,
    );
    // `SECCOMP_SET_MODE_FILTER` et `SECCOMP_FILTER_FLAG_TSYNC`, d'après
    // `include/uapi/linux/seccomp.h` : sans ce drapeau, les fils que Bun a déjà n'auraient pas le
    // filtre.
    expect(vus).toEqual([
      {
        nom: "seccomp",
        operation: 1,
        drapeaux: 1,
        instructions: filtre.length / 8,
        adresse: ptr(filtre),
      },
    ]);
    // Le noyau rend le numéro du fil qu'il n'a pas pu aligner : rien n'est posé, et l'enfant ne lit
    // pas.
    for (const rendu of [4243, -1]) {
      expect(() =>
        installSeccomp({ call: () => rendu, errno: () => 1 }, filtre),
      ).toThrow("Isolement de la lecture impossible : filtre seccomp");
    }
  });

  test("les capacités sont toutes retirées avant la relance", () => {
    const vus: unknown[] = [];
    dropCapabilities({
      call(nom, ...args) {
        const [entete = 0, donnees = 0] = args.map(Number);
        vus.push({
          nom,
          version: read.u32(entete, 0),
          fil: read.i32(entete, 4),
          ensembles: [0, 4, 8, 12, 16, 20].map((at) => read.u32(donnees, at)),
        });
        return 0;
      },
      errno: () => 0,
    });
    // `_LINUX_CAPABILITY_VERSION_3` (`include/uapi/linux/capability.h`), le fil 0 (celui qui
    // appelle), et les capacités effectives, permises et héritables à zéro, sur leurs deux mots.
    expect(vus).toEqual([
      {
        nom: "capset",
        version: 0x20080522,
        fil: 0,
        ensembles: [0, 0, 0, 0, 0, 0],
      },
    ]);
    expect(() => dropCapabilities({ call: () => -1, errno: () => 1 })).toThrow(
      "Isolement de la lecture impossible : retrait des capacités",
    );
  });

  test("au second temps, chaque fil doit avoir le filtre, no_new_privs et aucune capacité", () => {
    const status = (ecart: Record<string, string> = {}) =>
      Object.entries({
        Name: "bun",
        CapPrm: "0000000000000000",
        CapEff: "0000000000000000",
        NoNewPrivs: "1",
        Seccomp: "2",
        Seccomp_filters: "2",
        ...ecart,
      })
        .map(([nom, valeur]) => `${nom}:\t${valeur}`)
        .join("\n");
    const fils = (ecart: Record<string, string> = {}) => [
      { tid: "500", status: status() },
      { tid: "501", status: status(ecart) },
    ];
    expect(threadsNotConfined(fils(), 2, 500)).toEqual([]);
    // Dans un conteneur dont le filtre compte déjà : au moins le nombre attendu.
    expect(threadsNotConfined(fils({ Seccomp_filters: "3" }), 2, 500)).toEqual(
      [],
    );
    // Un fil que Bun avait avant la pose, sans `TSYNC` : il n'a que les filtres d'avant.
    expect(threadsNotConfined(fils({ Seccomp_filters: "1" }), 2, 500)).toEqual([
      "le fil 501 n'a pas le filtre (Seccomp 2, 1 filtre(s), 2 attendu(s))",
    ]);
    expect(
      threadsNotConfined(fils({ Seccomp: "0", Seccomp_filters: "0" }), 1, 500),
    ).toEqual([
      "le fil 501 n'a pas le filtre (Seccomp 0, 0 filtre(s), 1 attendu(s))",
    ]);
    expect(threadsNotConfined(fils({ NoNewPrivs: "0" }), 2, 500)).toEqual([
      "le fil 501 n'a pas no_new_privs",
    ]);
    // Un serveur lancé en root, dont l'enfant aurait gardé ses capacités.
    expect(
      threadsNotConfined(
        fils({ CapPrm: "000001ffffffffff", CapEff: "000001ffffffffff" }),
        2,
        500,
      ),
    ).toEqual([
      "le fil 501 garde des capacités (CapPrm 000001ffffffffff)",
      "le fil 501 garde des capacités (CapEff 000001ffffffffff)",
    ]);
    // Un `status` muet ne prouve rien.
    expect(
      threadsNotConfined([{ tid: "500", status: "Name:\tbun" }], 1, 500),
    ).toEqual([
      "le fil 500 n'a pas le filtre (Seccomp ?, ? filtre(s), 1 attendu(s))",
      "le fil 500 n'a pas no_new_privs",
      "le fil 500 garde des capacités (CapPrm ?)",
      "le fil 500 garde des capacités (CapEff ?)",
    ]);
    // Le fil qui a posé le filtre doit être lu : une liste vide ne prouverait rien.
    expect(threadsNotConfined([], 2, 500)).toEqual([
      "le fil 500 n'a pas été lu",
    ]);
    expect(threadsNotConfined(fils().slice(1), 2, 500)).toEqual([
      "le fil 500 n'a pas été lu",
    ]);
  });
});

/** Ce que rend `faire`, et les lignes que `console.warn` a écrites pendant. */
async function journalPendant(
  faire: () => Promise<unknown>,
): Promise<{ resultat: unknown; lignes: string[] }> {
  const lignes: string[] = [];
  const espion = spyOn(console, "warn").mockImplementation((ligne) => {
    lignes.push(String(ligne));
  });
  try {
    return { resultat: await faire(), lignes };
  } finally {
    espion.mockRestore();
  }
}

test("la mesure du coût sait encore construire le lecteur d'avant #609 (job `image` de la CI)", async () => {
  // La copie « avant » retire l'isolement de `pdf-child-sandbox.ts` par le texte : si ce texte
  // change, la mesure s'arrête, et ce test le voit avant la CI des images.
  const mesure = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, "..", "scripts", "mesure-lecture-isolee.ts"),
    ],
    {
      env: { ...process.env, PASSAGES: "1" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [sortie, erreurs] = await Promise.all([
    new Response(mesure.stdout).text(),
    new Response(mesure.stderr).text(),
  ]);
  await mesure.exited;
  expect({ code: mesure.exitCode, erreurs }).toEqual({ code: 0, erreurs: "" });
  expect(sortie).toContain("| PDF de 20 pages (88 Ko) | avant |");
  expect(sortie).toContain("| Word, 400 paragraphes (2 Ko) | après |");
}, 120_000);

describe("sans isolement, l'enfant ne lit pas, et personne n'accuse le document (#609)", () => {
  const SANS_ISOLEMENT = join(
    import.meta.dir,
    "fixtures",
    "pdf-children",
    "unconfined.ts",
  );

  for (const lecteur of ["pdf", "office"] as const) {
    test(`${lecteur} : un refus à part, « unconfined », et une ligne au journal qui nomme Landlock et la vérification`, async () => {
      const { resultat, lignes } = await journalPendant(() =>
        lecteur === "pdf"
          ? createPdfExtractor(
              { timeoutMs: 15_000 },
              SANS_ISOLEMENT,
            )(new TextEncoder().encode("%PDF-1.4 document sain"))
          : createOfficeExtractor(
              { timeoutMs: 15_000 },
              SANS_ISOLEMENT,
            )(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...new Uint8Array(60)])),
      );
      expect(resultat).toEqual({ ok: false, reason: "unconfined" });
      expect(lignes).toHaveLength(1);
      const ligne = JSON.parse(lignes[0] ?? "{}");
      expect(ligne).toMatchObject({
        type: "document-reader-unconfined",
        reader: lecteur,
      });
      expect(ligne.message).toContain("Landlock");
      expect(ligne.message).toContain("bun scripts/verifier-lecture-isolee.ts");
    }, 30_000);
  }

  test("la personne est envoyée vers un administrateur, sans que le fichier soit mis en cause", () => {
    for (const erreur of [
      pdfRefusalError("unconfined", "rapport.pdf"),
      officeRefusalError("unconfined", "rapport.docx"),
    ]) {
      expect(erreur.code).toBe("attachment.reader_unconfined");
    }
    const phrase = pdfRefusalMessage("unconfined", "rapport.pdf");
    expect(phrase).toContain("Prévenez un administrateur");
    expect(phrase).not.toMatch(/endommagé|Réessayez/);
    expect(officeRefusalMessage("unconfined", "rapport.docx")).toBe(
      phrase.replace("rapport.pdf", "rapport.docx"),
    );
  });

  test("le collègue IA lit que le déploiement ne lit aucun document, pas que celui-ci est endommagé", () => {
    for (const texte of [
      pdfFileRefusal("unconfined", "rapport.pdf"),
      officeFileRefusal("unconfined", "rapport.docx"),
    ]) {
      expect(texte).toContain("ne peut lire aucun document");
      expect(texte).toContain("Le fichier n'y est pour rien");
      expect(texte).not.toMatch(/endommagé|a échoué/);
    }
  });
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
/** Les drapeaux d'`open`, d'après `include/uapi/asm-generic/fcntl.h` (x86-64 et arm64). */
const O_RDONLY = 0;
const O_WRONLY = 0o1;
const O_RDWR = 0o2;
const O_CREAT = 0o100;
const O_TRUNC = 0o1000;
const O_CLOEXEC = 0o2000000;
/** Les familles et types de socket, d'après `include/linux/socket.h` et `include/linux/net.h`. */
const AF_UNIX = 1;
const AF_PACKET = 17;
const AF_TIPC = 30;
const SOCK_STREAM = 1;
const SOCK_DGRAM = 2;
const SOCK_RAW = 3;
const SOCK_RDM = 4;
const SOCK_SEQPACKET = 5;
const SOCK_NONBLOCK = 0o4000;
const SOCK_CLOEXEC = 0o2000000;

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
  // Une paire locale en flux, pas en datagramme, et d'aucune autre famille.
  {
    nom: "socketpair AF_UNIX, SOCK_STREAM",
    x64: 53,
    arm64: 199,
    args: [AF_UNIX, SOCK_STREAM, 0, 0x1000],
    rend: ALLOW,
  },
  {
    nom: "socketpair AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC",
    x64: 53,
    arm64: 199,
    args: [AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, 0x1000],
    rend: ALLOW,
  },
  {
    nom: "socketpair AF_UNIX, SOCK_SEQPACKET | SOCK_NONBLOCK",
    x64: 53,
    arm64: 199,
    args: [AF_UNIX, SOCK_SEQPACKET | SOCK_NONBLOCK, 0, 0x1000],
    rend: ALLOW,
  },
  {
    nom: "socketpair AF_UNIX, SOCK_DGRAM",
    x64: 53,
    arm64: 199,
    args: [AF_UNIX, SOCK_DGRAM, 0, 0x1000],
    rend: errno(EACCES),
  },
  {
    nom: "socketpair AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC",
    x64: 53,
    arm64: 199,
    args: [AF_UNIX, SOCK_DGRAM | SOCK_CLOEXEC, 0, 0x1000],
    rend: errno(EACCES),
  },
  {
    nom: "socketpair AF_UNIX, SOCK_RAW (que le noyau change en datagramme)",
    x64: 53,
    arm64: 199,
    args: [AF_UNIX, SOCK_RAW, 0, 0x1000],
    rend: errno(EACCES),
  },
  {
    nom: "socketpair AF_TIPC, SOCK_STREAM",
    x64: 53,
    arm64: 199,
    args: [AF_TIPC, SOCK_STREAM, 0, 0x1000],
    rend: errno(EACCES),
  },
  {
    nom: "socketpair AF_TIPC, SOCK_RDM",
    x64: 53,
    arm64: 199,
    args: [AF_TIPC, SOCK_RDM, 0, 0x1000],
    rend: errno(EACCES),
  },
  // Une famille impaire : elle partage un bit avec `AF_UNIX`, et seule l'égalité la refuse.
  {
    nom: "socketpair AF_PACKET, SOCK_STREAM",
    x64: 53,
    arm64: 199,
    args: [AF_PACKET, SOCK_STREAM, 0, 0x1000],
    rend: errno(EACCES),
  },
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
  { nom: "kcmp", x64: 312, arm64: 272, rend: errno(EPERM) },
  { nom: "process_madvise", x64: 440, arm64: 440, rend: errno(EPERM) },
  {
    nom: "rt_sigqueueinfo du parent",
    x64: 129,
    arm64: 138,
    args: [PID - 1, 10, 0x1000],
    rend: errno(EPERM),
  },
  {
    nom: "rt_sigqueueinfo de soi",
    x64: 129,
    arm64: 138,
    args: [PID, 10, 0x1000],
    rend: ALLOW,
  },
  {
    nom: "rt_tgsigqueueinfo du parent",
    x64: 297,
    arm64: 240,
    args: [PID - 1, PID - 1, 10, 0x1000],
    rend: errno(EPERM),
  },
  {
    nom: "rt_tgsigqueueinfo d'un de ses fils",
    x64: 297,
    arm64: 240,
    args: [PID, PID + 3, 10, 0x1000],
    rend: ALLOW,
  },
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
    nom: "sched_setscheduler de soi (0)",
    x64: 144,
    arm64: 119,
    args: [0],
    rend: ALLOW,
  },
  {
    nom: "sched_setattr du parent",
    x64: 314,
    arm64: 274,
    args: [PID - 1],
    rend: errno(EPERM),
  },
  {
    nom: "sched_setattr de soi",
    x64: 314,
    arm64: 274,
    args: [PID],
    rend: ALLOW,
  },
  {
    nom: "sched_setparam du parent",
    x64: 142,
    arm64: 118,
    args: [PID - 1],
    rend: errno(EPERM),
  },
  {
    nom: "sched_setparam de soi (0)",
    x64: 142,
    arm64: 118,
    args: [0],
    rend: ALLOW,
  },
  { nom: "unshare", x64: 272, arm64: 97, rend: errno(EPERM) },
  { nom: "setns", x64: 308, arm64: 268, rend: errno(EPERM) },
  // Ce que Landlock ne refuse pas : les droits, le propriétaire, les attributs et les dates.
  { nom: "chmod", x64: 90, arm64: null, rend: errno(EPERM) },
  { nom: "fchmod", x64: 91, arm64: 52, rend: errno(EPERM) },
  { nom: "fchmodat", x64: 268, arm64: 53, rend: errno(EPERM) },
  { nom: "fchmodat2", x64: 452, arm64: 452, rend: errno(EPERM) },
  { nom: "chown", x64: 92, arm64: null, rend: errno(EPERM) },
  { nom: "fchown", x64: 93, arm64: 55, rend: errno(EPERM) },
  { nom: "lchown", x64: 94, arm64: null, rend: errno(EPERM) },
  { nom: "fchownat", x64: 260, arm64: 54, rend: errno(EPERM) },
  { nom: "setxattr", x64: 188, arm64: 5, rend: errno(EPERM) },
  { nom: "lsetxattr", x64: 189, arm64: 6, rend: errno(EPERM) },
  { nom: "fsetxattr", x64: 190, arm64: 7, rend: errno(EPERM) },
  { nom: "removexattr", x64: 197, arm64: 14, rend: errno(EPERM) },
  { nom: "lremovexattr", x64: 198, arm64: 15, rend: errno(EPERM) },
  { nom: "fremovexattr", x64: 199, arm64: 16, rend: errno(EPERM) },
  { nom: "setxattrat", x64: 463, arm64: 463, rend: errno(EPERM) },
  { nom: "removexattrat", x64: 466, arm64: 466, rend: errno(EPERM) },
  { nom: "file_setattr", x64: 469, arm64: 469, rend: errno(EPERM) },
  { nom: "utime", x64: 132, arm64: null, rend: errno(EPERM) },
  { nom: "utimes", x64: 235, arm64: null, rend: errno(EPERM) },
  { nom: "futimesat", x64: 261, arm64: null, rend: errno(EPERM) },
  { nom: "utimensat", x64: 280, arm64: 88, rend: errno(EPERM) },
  // Lire un attribut étendu reste permis : Landlock ne le contrôle pas, la lecture non plus.
  { nom: "getxattr", x64: 191, arm64: 8, rend: ALLOW },
  { nom: "file_getattr", x64: 468, arm64: 468, rend: ALLOW },
  // Ce qui contournerait le filtre, ou ouvrirait le noyau plus que la lecture ne le demande.
  { nom: "io_uring_setup", x64: 425, arm64: 425, rend: errno(ENOSYS) },
  { nom: "io_uring_enter", x64: 426, arm64: 426, rend: errno(ENOSYS) },
  { nom: "io_uring_register", x64: 427, arm64: 427, rend: errno(ENOSYS) },
  { nom: "keyctl", x64: 250, arm64: 219, rend: errno(EPERM) },
  { nom: "add_key", x64: 248, arm64: 217, rend: errno(EPERM) },
  { nom: "request_key", x64: 249, arm64: 218, rend: errno(EPERM) },
  { nom: "bpf", x64: 321, arm64: 280, rend: errno(EPERM) },
  { nom: "perf_event_open", x64: 298, arm64: 241, rend: errno(EPERM) },
  { nom: "userfaultfd", x64: 323, arm64: 282, rend: errno(EPERM) },
  // Tronquer, ou ouvrir en écriture : Landlock ne le refuse pas en entier avant sa version 3.
  // `EPERM`, quand Landlock rend `EACCES` : la sonde voit qui a refusé.
  { nom: "truncate", x64: 76, arm64: 45, rend: errno(EPERM) },
  { nom: "ftruncate", x64: 77, arm64: 46, rend: errno(EPERM) },
  { nom: "creat", x64: 85, arm64: null, rend: errno(EPERM) },
  {
    nom: "openat en lecture seule, O_TRUNC",
    x64: 257,
    arm64: 56,
    args: [-100 >>> 0, 0x1000, O_RDONLY | O_TRUNC],
    rend: errno(EPERM),
  },
  {
    nom: "openat en écriture (O_WRONLY)",
    x64: 257,
    arm64: 56,
    args: [-100 >>> 0, 0x1000, O_WRONLY],
    rend: errno(EPERM),
  },
  {
    nom: "openat en lecture et écriture (O_RDWR | O_CREAT)",
    x64: 257,
    arm64: 56,
    args: [-100 >>> 0, 0x1000, O_RDWR | O_CREAT],
    rend: errno(EPERM),
  },
  {
    nom: "open en lecture seule, O_TRUNC",
    x64: 2,
    arm64: null,
    args: [0x1000, O_RDONLY | O_TRUNC],
    rend: errno(EPERM),
  },
  {
    nom: "open en écriture (O_WRONLY)",
    x64: 2,
    arm64: null,
    args: [0x1000, O_WRONLY],
    rend: errno(EPERM),
  },
  { nom: "openat2", x64: 437, arm64: 437, rend: errno(ENOSYS) },
  // Désigner le parent pour les signaux d'un descripteur : Landlock ne le refuse qu'à sa version 6.
  {
    nom: "fcntl F_SETOWN",
    x64: 72,
    arm64: 25,
    args: [3, 8, PID - 1],
    rend: errno(EPERM),
  },
  {
    nom: "fcntl F_SETSIG",
    x64: 72,
    arm64: 25,
    args: [3, 10, 9],
    rend: errno(EPERM),
  },
  {
    nom: "fcntl F_SETOWN_EX",
    x64: 72,
    arm64: 25,
    args: [3, 15, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FIOSETOWN",
    x64: 16,
    arm64: 29,
    args: [3, 0x8901, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl SIOCSPGRP",
    x64: 16,
    arm64: 29,
    args: [3, 0x8902, 0x2000],
    rend: errno(EPERM),
  },
  // Les attributs d'un fichier par `ioctl` (`chattr`), sur un descripteur en lecture seule.
  {
    nom: "ioctl FS_IOC_SETFLAGS",
    x64: 16,
    arm64: 29,
    args: [3, 0x40086602, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FS_IOC32_SETFLAGS",
    x64: 16,
    arm64: 29,
    args: [3, 0x40046602, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FS_IOC_FSSETXATTR",
    x64: 16,
    arm64: 29,
    args: [3, 0x401c5820, 0x2000],
    rend: errno(EPERM),
  },
  // Rendre un fichier immuable, créer ou supprimer un sous-volume btrfs : sans écrire, ni Landlock.
  {
    nom: "ioctl FS_IOC_ENABLE_VERITY",
    x64: 16,
    arm64: 29,
    args: [3, 0x40806685, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SUBVOL_CREATE",
    x64: 16,
    arm64: 29,
    args: [3, 0x5000940e, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SUBVOL_CREATE_V2",
    x64: 16,
    arm64: 29,
    args: [3, 0x50009418, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SNAP_CREATE",
    x64: 16,
    arm64: 29,
    args: [3, 0x50009401, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SNAP_CREATE_V2",
    x64: 16,
    arm64: 29,
    args: [3, 0x50009417, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SNAP_DESTROY",
    x64: 16,
    arm64: 29,
    args: [3, 0x5000940f, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SNAP_DESTROY_V2",
    x64: 16,
    arm64: 29,
    args: [3, 0x5000943f, 0x2000],
    rend: errno(EPERM),
  },
  // Escouade (#1033) : des changements réservés au propriétaire, par un descripteur en lecture seule.
  {
    nom: "ioctl BTRFS_IOC_SUBVOL_SETFLAGS",
    x64: 16,
    arm64: 29,
    args: [3, 0x4008941a, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FS_IOC_SET_ENCRYPTION_POLICY",
    x64: 16,
    arm64: 29,
    args: [3, 0x800c6613, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FS_IOC_SETVERSION",
    x64: 16,
    arm64: 29,
    args: [3, 0x40087602, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FS_IOC32_SETVERSION",
    x64: 16,
    arm64: 29,
    args: [3, 0x40047602, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl EXT4_IOC_SETVERSION",
    x64: 16,
    arm64: 29,
    args: [3, 0x40086604, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl EXT4_IOC32_SETVERSION",
    x64: 16,
    arm64: 29,
    args: [3, 0x40046604, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SET_RECEIVED_SUBVOL",
    x64: 16,
    arm64: 29,
    args: [3, 0xc0c89425, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl BTRFS_IOC_SET_RECEIVED_SUBVOL_32",
    x64: 16,
    arm64: 29,
    args: [3, 0xc0c09425, 0x2000],
    rend: errno(EPERM),
  },
  {
    nom: "ioctl FS_IOC_GETFLAGS (lire les attributs)",
    x64: 16,
    arm64: 29,
    args: [3, 0x80086601, 0x2000],
    rend: ALLOW,
  },
  // Ce que la lecture fait, et qui passe.
  { nom: "read", x64: 0, arm64: 63, rend: ALLOW },
  { nom: "write", x64: 1, arm64: 64, rend: ALLOW },
  { nom: "openat", x64: 257, arm64: 56, rend: ALLOW },
  {
    nom: "openat en lecture seule (O_RDONLY | O_CLOEXEC)",
    x64: 257,
    arm64: 56,
    args: [-100 >>> 0, 0x1000, O_RDONLY | O_CLOEXEC],
    rend: ALLOW,
  },
  {
    nom: "openat d'un chemin seul (O_PATH | O_CLOEXEC)",
    x64: 257,
    arm64: 56,
    args: [-100 >>> 0, 0x1000, 0o10000000 | O_CLOEXEC],
    rend: ALLOW,
  },
  {
    nom: "open en lecture seule",
    x64: 2,
    arm64: null,
    args: [0x1000, O_RDONLY],
    rend: ALLOW,
  },
  {
    nom: "fcntl F_SETFL (O_NONBLOCK)",
    x64: 72,
    arm64: 25,
    args: [3, 4, 0o4000],
    rend: ALLOW,
  },
  {
    nom: "fcntl F_DUPFD_CLOEXEC",
    x64: 72,
    arm64: 25,
    args: [3, 1030, 0],
    rend: ALLOW,
  },
  {
    nom: "fcntl F_GETOWN",
    x64: 72,
    arm64: 25,
    args: [3, 9],
    rend: ALLOW,
  },
  {
    nom: "ioctl FIONREAD",
    x64: 16,
    arm64: 29,
    args: [0, 0x541b, 0x2000],
    rend: ALLOW,
  },
  {
    nom: "ioctl FIOASYNC (sans propriétaire, rien n'est envoyé)",
    x64: 16,
    arm64: 29,
    args: [0, 0x5452, 0x2000],
    rend: ALLOW,
  },
  { nom: "mmap", x64: 9, arm64: 222, rend: ALLOW },
  { nom: "futex", x64: 202, arm64: 98, rend: ALLOW },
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

  test("chaque règle du filtre a sa ligne ici : un refus, et un passage quand elle a une condition", () => {
    // Seul le nom de l'appel vient du module ; le numéro et ce que le filtre doit rendre sont écrits
    // ici. Le premier mot du nom d'une ligne est l'appel.
    const appelDe = (attendu: { nom: string }) => attendu.nom.split(" ")[0];
    const refuses = new Set(
      ATTENDUS.filter((attendu) => attendu.rend !== ALLOW).map(appelDe),
    );
    const passent = new Set(
      ATTENDUS.filter((attendu) => attendu.rend === ALLOW).map(appelDe),
    );
    const manque: string[] = [];
    for (const rule of SECCOMP_RULES) {
      if (!refuses.has(rule.syscall)) {
        manque.push(`${rule.syscall} : aucune ligne de refus`);
      }
      const conditionnelle =
        !("refuse" in rule) || "whenArg" in rule || "allowOnly" in rule;
      if (conditionnelle && !passent.has(rule.syscall)) {
        manque.push(`${rule.syscall} : aucune ligne de passage`);
      }
    }
    expect(manque).toEqual([]);
  });

  test("chaque règle du filtre a son essai dans la sonde, et le filtre refuse chaque essai avec le code qu'il attend", () => {
    const essayes = new Set(ESSAIS_DU_FILTRE.map((essai) => essai.appel));
    expect(
      SECCOMP_RULES.map((rule) => rule.syscall).filter(
        (name) => !essayes.has(name),
      ),
    ).toEqual([]);
    // Un nom par essai : aucun n'en cache un autre dans le rapport de la sonde.
    const voies = ESSAIS_DU_FILTRE.map(voieDe);
    expect(new Set(voies).size).toBe(voies.length);
    for (const voie of voies) expect(VOIES).not.toContain(voie);
    // L'autre processus est le parent ; les chaînes et tableaux, des adresses quelconques.
    const factices: Outils = {
      autre: PID - 1,
      chaine: () => 0x1000,
      entiers: () => 0x2000,
    };
    for (const [arch, audit] of [
      ["x64", 0xc000003e],
      ["arm64", 0xc00000b7],
    ] as const) {
      const program = seccompProgram(arch, PID);
      for (const essai of essaisPour(arch)) {
        const nr = syscallNumber(essai.appel, arch) ?? -1;
        const args = essai.args(factices).map((value) => value >>> 0);
        expect({
          essai: `${arch} : ${voieDe(essai)}`,
          rend: runFilter(program, seccompData(audit, nr, args)),
        }).toEqual({
          essai: `${arch} : ${voieDe(essai)}`,
          rend: errno(ERRNO[essai.refus]),
        });
      }
    }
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
