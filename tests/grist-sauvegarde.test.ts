// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// La sauvegarde de Grist chiffrée par age (#153) : docker/grist/sauvegarder.sh et
// docker/grist/sauvegarde/s3.sh, les vrais scripts, devant un faux `docker`, un faux `rclone` et un
// faux `age`. Le faux docker joue le conteneur de Grist sur un dossier (le volume des sauvegardes)
// et lance le vrai s3.sh pour le service `sauvegarde` ; le faux rclone joue le bucket sur un autre
// dossier. L'essai de bout en bout, avec le vrai age et un vrai S3, est docker/grist/essai.sh.

const DOSSIER = resolve(import.meta.dir, "..", "docker", "grist");
const SAUVEGARDER = join(DOSSIER, "sauvegarder.sh");
const S3 = join(DOSSIER, "sauvegarde", "s3.sh");
const CLE_A = `age1${"q".repeat(58)}`;
const CLE_B = `age1${"z".repeat(58)}`;

const FAUX_DOCKER = `#!/bin/sh
echo "docker $*" >> "$FAUX_JOURNAL"
[ "$1" = compose ] || exit 90
shift
case "$1" in
  exec)
    shift
    [ "$1" = -T ] && shift
    [ "$1" = grist ] || exit 91
    shift
    case "$*" in
      "python3 /opt/escouade/grist.py sauvegarder")
        nom="grist-$FAUX_DATE.tar.gz"
        printf '\\037\\213contenu en clair de %s, avec des clés d API' "$nom" > "$FAUX_VOLUME/$nom"
        echo "$nom"
        ;;
      "python3 /opt/escouade/grist.py lister")
        [ -n "\${FAUX_LISTER_KO:-}" ] && exit 1
        for f in "$FAUX_VOLUME"/grist-*.tar.gz; do
          [ -e "$f" ] || continue
          printf '%s\\t%s octets\\n' "$(basename "$f")" "$(wc -c < "$f" | tr -d ' ')"
        done
        ;;
      "stat -c %s "*) wc -c < "$FAUX_VOLUME/\${4#/sauvegardes/}" | tr -d ' ' ;;
      "cat "*)
        if [ -n "\${FAUX_LECTURE_COUPEE:-}" ]; then head -c 4 "$FAUX_VOLUME/\${2#/sauvegardes/}"; exit 1; fi
        cat "$FAUX_VOLUME/\${2#/sauvegardes/}"
        ;;
      *) exit 92 ;;
    esac
    ;;
  run)
    shift
    while [ "\${1#-}" != "$1" ]; do shift; done
    [ "$1" = sauvegarde ] || exit 93
    shift
    SAUVEGARDE_DOSSIER="$FAUX_VOLUME" exec sh "$FAUX_S3_SH" "$@"
    ;;
  *) exit 94 ;;
esac
`;

const FAUX_RCLONE = `#!/bin/sh
echo "rclone $*" >> "$FAUX_JOURNAL"
distant() {
  p="\${1#dest:$SAUVEGARDE_S3_BUCKET/\${SAUVEGARDE_S3_PREFIXE:-grist}}"
  printf '%s' "$FAUX_S3/\${p#/}"
}
commande="$1"
shift
case "$commande" in
  lsf)
    [ -n "\${FAUX_LSF_KO:-}" ] && exit 1
    shift
    motifs=""
    while [ $# -gt 0 ]; do
      [ "$1" = --include ] && motifs="$motifs $2" && shift
      shift
    done
    for f in "$FAUX_S3"/*; do
      [ -e "$f" ] || continue
      n="$(basename "$f")"
      for m in $motifs; do
        case "$n" in $m) echo "$n"; break ;; esac
      done
    done
    ;;
  copyto)
    case "$1" in
      dest:*) cp "$(distant "$1")" "$2" ;;
      *)
        cible="$(distant "$2")"
        [ -n "\${FAUX_DEPOT_PERDU:-}" ] && exit 0
        if [ -e "$cible" ]; then echo "existe déjà" >&2; exit 1; fi
        cp "$1" "$cible"
        ;;
    esac
    ;;
  copy)
    for f in "$1"/grist-*.tar.gz; do
      [ -e "$f" ] || continue
      [ -e "$FAUX_S3/$(basename "$f")" ] || cp "$f" "$FAUX_S3/"
    done
    ;;
  cat) cat "$(distant "$1")" ;;
  *) exit 95 ;;
esac
`;

// Un chiffrement pour de faux, mais qui ne laisse rien en clair : en-tête de age, destinataires,
// puis le contenu transformé (rot13 et octets en hexadécimal).
const FAUX_AGE = `#!/bin/sh
echo "age $*" >> "$FAUX_JOURNAL"
printf 'age-encryption.org/v1\\n'
if [ -n "\${FAUX_AGE_COURT:-}" ]; then cat > /dev/null; exit 0; fi
while [ $# -gt 0 ]; do
  [ "$1" = -r ] && printf -- '-> X25519 %s\\n' "$2"
  shift
done
printf -- '---\\n'
tr 'a-z' 'n-za-m' | od -An -tx1
`;

let racine = "";
let volume = "";
let bucket = "";
let journal = "";
let outils = "";

function ecrire(chemin: string, contenu: string) {
  writeFileSync(chemin, contenu);
  chmodSync(chemin, 0o755);
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), "grist-sauvegarde-"));
  volume = join(racine, "volume");
  bucket = join(racine, "s3");
  journal = join(racine, "journal");
  outils = join(racine, "outils");
  for (const d of [volume, bucket, outils]) mkdirSync(d);
  writeFileSync(journal, "");
  ecrire(join(outils, "docker"), FAUX_DOCKER);
  ecrire(join(outils, "rclone"), FAUX_RCLONE);
  ecrire(join(outils, "age"), FAUX_AGE);
});

afterEach(() => {
  rmSync(racine, { recursive: true, force: true });
});

/** Le PATH du système, sans un age qui y serait installé : seul le faux répond, ou aucun. */
function chemin(avecAge: boolean) {
  const systeme = "/usr/bin:/bin:/usr/sbin:/sbin";
  if (avecAge) return `${outils}:${systeme}`;
  rmSync(join(outils, "age"), { force: true });
  return `${outils}:${systeme}`;
}

function lancer(
  commande: string[],
  env: Record<string, string>,
  options: { avecAge?: boolean; entree?: Uint8Array | string } = {},
) {
  const resultat = Bun.spawnSync(commande, {
    env: {
      PATH: chemin(options.avecAge ?? true),
      FAUX_JOURNAL: journal,
      FAUX_VOLUME: volume,
      FAUX_S3: bucket,
      FAUX_S3_SH: S3,
      FAUX_DATE: "20261205T031500Z",
      SAUVEGARDE_S3_BUCKET: "grist-sauvegardes",
      ...env,
    },
    stdin:
      options.entree === undefined
        ? "ignore"
        : typeof options.entree === "string"
          ? new TextEncoder().encode(options.entree)
          : options.entree,
  });
  return {
    code: resultat.exitCode,
    sortie: resultat.stdout.toString(),
    erreur: resultat.stderr.toString(),
  };
}

const sauvegarder = (
  env: Record<string, string> = {},
  options: { avecAge?: boolean } = {},
) => lancer(["sh", SAUVEGARDER], env, options);

const s3 = (
  arguments_: string[],
  env: Record<string, string> = {},
  entree?: Uint8Array | string,
) =>
  lancer(
    ["sh", S3, ...arguments_],
    { SAUVEGARDE_DOSSIER: volume, ...env },
    { entree },
  );

const surS3 = () => readdirSync(bucket).sort();

describe("sauvegarder.sh : chiffrement par age", () => {
  test("sans destinataire, l'archive part en clair, comme avant", () => {
    const r = sauvegarder();
    expect(r.code).toBe(0);
    expect(surS3()).toEqual(["grist-20261205T031500Z.tar.gz"]);
    expect(readFileSync(journal, "utf8")).not.toMatch(/^age /m);
  });

  test("avec des destinataires, l'archive part chiffrée vers chacun, jamais en clair", () => {
    const r = sauvegarder({
      SAUVEGARDE_AGE_DESTINATAIRES: `${CLE_A}, ${CLE_B}`,
    });
    expect(r.code).toBe(0);
    expect(r.sortie).toContain("chiffrée vers S3");
    expect(surS3()).toEqual(["grist-20261205T031500Z.tar.gz.age"]);
    const objet = readFileSync(
      join(bucket, "grist-20261205T031500Z.tar.gz.age"),
      "utf8",
    );
    expect(objet.startsWith("age-encryption.org/v1\n")).toBe(true);
    expect(objet).not.toContain("clés d API");
    expect(readFileSync(journal, "utf8")).toContain(
      `age -r ${CLE_A} -r ${CLE_B}`,
    );
    // Le volume local garde l'archive en clair, et elle seule : rien de chiffré n'y traîne.
    expect(readdirSync(volume)).toEqual(["grist-20261205T031500Z.tar.gz"]);
  });

  test("rattrape une archive locale qui n'est pas encore sur S3, sans renvoyer celles qui y sont", () => {
    writeFileSync(
      join(volume, "grist-20261203T031500Z.tar.gz"),
      "\x1f\x8bancienne",
    );
    writeFileSync(
      join(volume, "grist-20261204T031500Z.tar.gz"),
      "\x1f\x8bmanquée",
    );
    writeFileSync(
      join(bucket, "grist-20261203T031500Z.tar.gz.age"),
      "age-encryption.org/v1\ndéjà là",
    );
    const r = sauvegarder({ SAUVEGARDE_AGE_DESTINATAIRES: CLE_A });
    expect(r.code).toBe(0);
    expect(surS3()).toEqual([
      "grist-20261203T031500Z.tar.gz.age",
      "grist-20261204T031500Z.tar.gz.age",
      "grist-20261205T031500Z.tar.gz.age",
    ]);
    expect(
      readFileSync(join(bucket, "grist-20261203T031500Z.tar.gz.age"), "utf8"),
    ).toBe("age-encryption.org/v1\ndéjà là");
  });

  test("age absent de l'hôte : rien ne part, ni en clair ni chiffré", () => {
    const r = sauvegarder(
      { SAUVEGARDE_AGE_DESTINATAIRES: CLE_A },
      { avecAge: false },
    );
    expect(r.code).not.toBe(0);
    expect(r.erreur).toContain("age n'est pas installé");
    expect(surS3()).toEqual([]);
  });

  test("un destinataire qui n'est pas une clé publique age : rien ne part", () => {
    for (const faux of [
      "AGE-SECRET-KEY-1QQQQ",
      "ssh-ed25519",
      "age1",
      "age1ABC",
    ]) {
      const r = sauvegarder({
        SAUVEGARDE_AGE_DESTINATAIRES: `${CLE_A},${faux}`,
      });
      expect(r.code, faux).not.toBe(0);
      expect(r.erreur).toContain("n'est pas une clé publique age");
      expect(surS3()).toEqual([]);
    }
  });

  test("une lecture interrompue dans le conteneur : rien ne part", () => {
    const r = sauvegarder({
      SAUVEGARDE_AGE_DESTINATAIRES: CLE_A,
      FAUX_LECTURE_COUPEE: "1",
    });
    expect(r.code).not.toBe(0);
    expect(surS3()).toEqual([]);
  });

  // Revue de la PR 215 : `lister` dans un tube, son échec passait pour une liste vide, et le
  // script annonçait le succès avec le code 0, rien n'étant parti.
  test("la liste des archives locales en échec : code non nul, rien n'est annoncé réussi", () => {
    const r = sauvegarder({
      SAUVEGARDE_AGE_DESTINATAIRES: CLE_A,
      FAUX_LISTER_KO: "1",
    });
    expect(r.code).not.toBe(0);
    expect(r.sortie).not.toContain("Sauvegarde terminée");
    expect(surS3()).toEqual([]);
  });

  test("une sortie de age pas plus grande que l'archive : rien ne part", () => {
    const r = sauvegarder({
      SAUVEGARDE_AGE_DESTINATAIRES: CLE_A,
      FAUX_AGE_COURT: "1",
    });
    expect(r.code).not.toBe(0);
    expect(r.erreur).toContain("incomplet");
    expect(surS3()).toEqual([]);
  });

  test("l'archive du jour absente de S3 après l'envoi : code non nul", () => {
    const r = sauvegarder({
      SAUVEGARDE_AGE_DESTINATAIRES: CLE_A,
      FAUX_DEPOT_PERDU: "1",
    });
    expect(r.code).not.toBe(0);
    expect(r.erreur).toContain("absente de S3 après l'envoi");
    expect(r.sortie).not.toContain("Sauvegarde terminée");
  });

  test("S3 qui ne répond pas à la liste : code non nul, rien n'est annoncé réussi", () => {
    const r = sauvegarder({
      SAUVEGARDE_AGE_DESTINATAIRES: CLE_A,
      FAUX_LSF_KO: "1",
    });
    expect(r.code).not.toBe(0);
    expect(r.sortie).not.toContain("Sauvegarde terminée");
    expect(surS3()).toEqual([]);
  });

  test("sans destination S3, rien ne part, même avec des destinataires", () => {
    const r = sauvegarder({
      SAUVEGARDE_S3_BUCKET: "",
      SAUVEGARDE_AGE_DESTINATAIRES: CLE_A,
    });
    expect(r.code).toBe(0);
    expect(r.erreur).toContain("restent sur le volume local");
    expect(surS3()).toEqual([]);
  });
});

describe("s3.sh : ce qui part et ce qui revient", () => {
  test("envoyer refuse le clair quand le chiffrement est demandé", () => {
    writeFileSync(join(volume, "grist-20261205T031500Z.tar.gz"), "\x1f\x8bx");
    const r = s3(["envoyer"], { SAUVEGARDE_AGE_DESTINATAIRES: CLE_A });
    expect(r.code).not.toBe(0);
    expect(r.erreur).toContain("aucune archive en clair");
    expect(surS3()).toEqual([]);
  });

  test("envoyer-chiffre refuse ce qui n'est pas un fichier age, et un nom inattendu", () => {
    const clair = s3(
      ["envoyer-chiffre", "grist-20261205T031500Z.tar.gz.age"],
      {},
      "\x1f\x8bpas chiffrée",
    );
    expect(clair.code).not.toBe(0);
    expect(clair.erreur).toContain("pas un fichier chiffré par age");
    for (const nom of [
      "grist-20261205T031500Z.tar.gz",
      "../grist-20261205T031500Z.tar.gz.age",
      "autre.age",
    ]) {
      expect(
        s3(["envoyer-chiffre", nom], {}, "age-encryption.org/v1\n").code,
        nom,
      ).toBe(2);
    }
    expect(surS3()).toEqual([]);
  });

  test("envoyer-chiffre ne remplace pas une archive déjà sur S3", () => {
    const nom = "grist-20261205T031500Z.tar.gz.age";
    writeFileSync(join(bucket, nom), "age-encryption.org/v1\npremière");
    const r = s3(["envoyer-chiffre", nom], {}, "age-encryption.org/v1\nautre");
    expect(r.code).toBe(0);
    expect(readFileSync(join(bucket, nom), "utf8")).toBe(
      "age-encryption.org/v1\npremière",
    );
  });

  test("envoyer-chiffre : une liste de S3 en échec arrête tout, au lieu de passer pour « absente »", () => {
    const r = s3(
      ["envoyer-chiffre", "grist-20261205T031500Z.tar.gz.age"],
      { FAUX_LSF_KO: "1" },
      "age-encryption.org/v1\nchiffré",
    );
    expect(r.code).not.toBe(0);
    expect(surS3()).toEqual([]);
  });

  test("preparer ne rapporte pas une archive chiffrée : il dit comment la déchiffrer et la déposer", () => {
    const nom = "grist-20261205T031500Z.tar.gz";
    writeFileSync(join(bucket, `${nom}.age`), "age-encryption.org/v1\n");
    const r = s3(["preparer", nom]);
    expect(r.code).toBe(1);
    expect(r.erreur).toContain(`sauvegarde rapporter ${nom}.age`);
    expect(r.erreur).toContain(`sauvegarde deposer ${nom}`);
    expect(existsSync(join(volume, nom))).toBe(false);
  });

  test("preparer rapporte encore une archive en clair", () => {
    const nom = "grist-20261205T031500Z.tar.gz";
    writeFileSync(join(bucket, nom), "\x1f\x8bclair");
    expect(s3(["preparer", nom]).code).toBe(0);
    expect(existsSync(join(volume, nom))).toBe(true);
  });

  test("rapporter rend l'archive chiffrée telle quelle", () => {
    const nom = "grist-20261205T031500Z.tar.gz.age";
    writeFileSync(join(bucket, nom), "age-encryption.org/v1\nchiffré");
    const r = s3(["rapporter", nom]);
    expect(r.code).toBe(0);
    expect(r.sortie).toBe("age-encryption.org/v1\nchiffré");
  });

  test("deposer range une archive gzip, refuse une archive encore chiffrée et ne remplace rien", () => {
    const nom = "grist-20261205T031500Z.tar.gz";
    const chiffree = s3(["deposer", nom], {}, "age-encryption.org/v1\n");
    expect(chiffree.code).toBe(1);
    expect(chiffree.erreur).toContain("pas une archive en clair");
    expect(readdirSync(volume)).toEqual([]);

    const gzip = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x41]);
    expect(s3(["deposer", nom], {}, gzip).code).toBe(0);
    expect(new Uint8Array(readFileSync(join(volume, nom)))).toEqual(gzip);

    const encore = s3(["deposer", nom], {}, gzip);
    expect(encore.code).toBe(1);
    expect(encore.erreur).toContain("rien n'est remplacé");
    expect(s3(["deposer", "../etc/passwd"], {}, gzip).code).toBe(2);
  });

  test("lister montre les archives en clair et chiffrées", () => {
    writeFileSync(join(bucket, "grist-20261204T031500Z.tar.gz"), "x");
    writeFileSync(join(bucket, "grist-20261205T031500Z.tar.gz.age"), "x");
    writeFileSync(join(bucket, "autre.txt"), "x");
    expect(s3(["lister"]).sortie.trim().split("\n")).toEqual([
      "grist-20261204T031500Z.tar.gz",
      "grist-20261205T031500Z.tar.gz.age",
    ]);
  });
});

describe("grist.py sauvegarder : restes d'un passage interrompu", () => {
  // Un `deposer` tué en cours laisse un `.depot-*` partiel, en clair, sur le volume : la sauvegarde
  // suivante le retire, comme les `.en-cours-*`. Le vrai grist.py, hors conteneur, sur une base
  // d'accueil SQLite d'essai.
  test("la sauvegarde suivante retire les .depot-* et les .en-cours-*", () => {
    const persist = join(racine, "persist");
    mkdirSync(join(persist, "docs"), { recursive: true });
    const base = Bun.spawnSync([
      "python3",
      "-c",
      "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('create table t (x)'); c.commit()",
      join(persist, "home.sqlite3"),
    ]);
    expect(base.exitCode).toBe(0);
    writeFileSync(
      join(volume, ".depot-grist-20261201T000000Z.tar.gz"),
      "\x1f\x8bpartiel",
    );
    mkdirSync(join(volume, ".en-cours-abc"));

    const r = Bun.spawnSync(
      ["python3", join(DOSSIER, "sauvegarde", "grist.py"), "sauvegarder"],
      {
        env: {
          PATH: "/usr/bin:/bin",
          GRIST_INST_DIR: persist,
          SAUVEGARDE_DOSSIER: volume,
        },
      },
    );
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    const restes = readdirSync(volume).filter(
      (nom) => nom.startsWith(".depot-") || nom.startsWith(".en-cours-"),
    );
    expect(restes).toEqual([]);
    expect(
      readdirSync(volume).filter((nom) => nom.endsWith(".tar.gz")),
    ).toHaveLength(1);
  });
});
