#!/usr/bin/env python3
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
"""Sauvegarde et restauration des données de Grist, dans le conteneur de Grist.

Lancé par ../sauvegarder.sh et ../restaurer.sh (docs/grist.md) :

  python3 /opt/escouade/grist.py sauvegarder
      Grist en service. Copie cohérente de la base d'accueil et de chaque document par l'API de
      sauvegarde de SQLite, vérification de chaque copie (PRAGMA integrity_check), archive dans
      /sauvegardes, puis purge des archives de plus de SAUVEGARDE_JOURS jours (30 par défaut).
      La copie se fait dans le conteneur de Grist, à côté de lui : les verrous de SQLite y sont
      vus des deux côtés, quel que soit le runtime du conteneur.
      Le nom de l'archive va sur la sortie standard, le reste sur la sortie d'erreur.

  python3 /opt/escouade/grist.py verifier grist-AAAAMMJJTHHMMSSZ.tar.gz
      Vérifie l'archive sans rien toucher : contenu attendu, empreintes, intégrité de chaque base,
      version de Grist pas plus récente que celle de l'image.

  python3 /opt/escouade/grist.py restaurer grist-AAAAMMJJTHHMMSSZ.tar.gz
      Grist arrêté. Vérifie l'archive comme `verifier`, met les données en place de côté dans
      /persist/avant-restauration-<date>, puis installe celles de l'archive.

  python3 /opt/escouade/grist.py lister
"""

import contextlib
import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import tarfile
import tempfile

try:
    import fcntl
except ImportError:  # pas sous Linux : seulement pour essayer le script hors conteneur
    fcntl = None

PERSIST = os.environ.get("GRIST_INST_DIR", "/persist")
DOCS = os.environ.get("GRIST_DATA_DIR", os.path.join(PERSIST, "docs"))
ACCUEIL = os.environ.get("TYPEORM_DATABASE", os.path.join(PERSIST, "home.sqlite3"))
SAUVEGARDES = os.environ.get("SAUVEGARDE_DOSSIER", "/sauvegardes")
UTILISATEUR = os.environ.get("GRIST_DOCKER_USER", "grist")

NOM_ARCHIVE = re.compile(r"grist-(\d{8}T\d{6}Z)\.tar\.gz")
# Un document, ou une copie de travail (fork) : <document>~<copie>[~<personne>].grist.
NOM_DOCUMENT = re.compile(r"[A-Za-z0-9_~-]+\.grist")
FORMAT_DATE = "%Y%m%dT%H%M%SZ"
MANIFESTE = "MANIFESTE.json"
ACCUEIL_ARCHIVE = "home.sqlite3"


class Erreur(Exception):
    pass


def dire(message):
    print(message, file=sys.stderr, flush=True)


def jours():
    valeur = (os.environ.get("SAUVEGARDE_JOURS") or "30").strip()
    if not valeur.isdigit() or int(valeur) < 1:
        raise Erreur(f"SAUVEGARDE_JOURS doit être un nombre de jours, pas {valeur!r}")
    return int(valeur)


def devenir_grist(*dossiers):
    """Lancé en root : donne les dossiers à l'utilisateur de Grist, puis devient cet utilisateur.

    Une base SQLite ouverte par root peut laisser un fichier -journal ou -wal à root, que Grist ne
    pourrait plus écrire. Comme le point d'entrée de l'image, on rend à Grist ce qui ne lui
    appartient pas, puis on travaille sous son nom.
    """
    if getattr(os, "geteuid", lambda: 1)() != 0:
        return
    import pwd

    compte = pwd.getpwnam(UTILISATEUR)
    for dossier in dossiers:
        os.makedirs(dossier, exist_ok=True)
        for racine, sous_dossiers, fichiers in os.walk(dossier):
            for chemin in [racine] + [os.path.join(racine, n) for n in sous_dossiers + fichiers]:
                if os.lstat(chemin).st_uid != compte.pw_uid:
                    os.lchown(chemin, compte.pw_uid, compte.pw_gid)
    os.setgroups([])
    os.setgid(compte.pw_gid)
    os.setuid(compte.pw_uid)


def empreinte(chemin):
    calcul = hashlib.sha256()
    with open(chemin, "rb") as fichier:
        for bloc in iter(lambda: fichier.read(1 << 20), b""):
            calcul.update(bloc)
    return calcul.hexdigest()


def verifier_base(connexion, nom):
    resultat = connexion.execute("PRAGMA integrity_check").fetchall()
    if resultat != [("ok",)]:
        raise Erreur(f"{nom} : intégrité en défaut ({resultat[:3]})")


def copier_base(source, cible):
    """Copie cohérente d'une base SQLite que Grist peut écrire au même moment.

    Par pas de 1024 pages, avec une pause de 10 ms, comme Grist copie ses propres bases : entre
    deux pas, Grist peut écrire (il attend au plus une seconde un verrou). Si la base change
    pendant la copie, SQLite la reprend du début.
    """
    if not os.path.isfile(source):
        raise Erreur(f"Base absente : {source}")
    with contextlib.closing(sqlite3.connect(source, timeout=60)) as depuis:
        with contextlib.closing(sqlite3.connect(cible)) as vers:
            depuis.backup(vers, pages=1024, sleep=0.01)
            verifier_base(vers, os.path.basename(source))


def version_grist():
    try:
        with open("/grist/package.json", encoding="utf-8") as fichier:
            return json.load(fichier).get("version")
    except (OSError, ValueError):
        return None


def numeros(version):
    """« 1.7.23 » en (1, 7, 23) ; None si la version est absente ou d'une autre forme."""
    if not isinstance(version, str) or not re.fullmatch(r"\d+(\.\d+)*", version):
        return None
    return tuple(int(n) for n in version.split("."))


def date_archive(nom):
    correspondance = NOM_ARCHIVE.fullmatch(nom)
    if not correspondance:
        return None
    date = datetime.datetime.strptime(correspondance.group(1), FORMAT_DATE)
    return date.replace(tzinfo=datetime.timezone.utc)


def verrouiller():
    """Une sauvegarde à la fois dans ce conteneur (cron et lancement à la main)."""
    verrou = open(os.path.join(SAUVEGARDES, ".verrou"), "w")
    if fcntl is not None:
        try:
            fcntl.flock(verrou, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Erreur("Une sauvegarde est déjà en cours") from None
    return verrou


def sauvegarder():
    devenir_grist(SAUVEGARDES)
    os.umask(0o077)  # l'archive contient les documents et les clés d'API : à lire par son seul propriétaire
    verrou = verrouiller()
    for nom in os.listdir(SAUVEGARDES):
        if nom.startswith(".en-cours-"):  # reste d'une sauvegarde interrompue
            shutil.rmtree(os.path.join(SAUVEGARDES, nom), ignore_errors=True)
        elif nom.startswith(".depot-"):  # reste d'un dépôt interrompu (s3.sh deposer)
            with contextlib.suppress(OSError):
                os.remove(os.path.join(SAUVEGARDES, nom))

    maintenant = datetime.datetime.now(datetime.timezone.utc)
    nom = f"grist-{maintenant.strftime(FORMAT_DATE)}.tar.gz"
    final = os.path.join(SAUVEGARDES, nom)
    if os.path.exists(final):
        raise Erreur(f"{nom} existe déjà")

    travail = tempfile.mkdtemp(prefix=".en-cours-", dir=SAUVEGARDES)
    try:
        os.mkdir(os.path.join(travail, "docs"))
        copier_base(ACCUEIL, os.path.join(travail, ACCUEIL_ARCHIVE))
        contenus = [ACCUEIL_ARCHIVE]
        documents = sorted(os.listdir(DOCS)) if os.path.isdir(DOCS) else []
        for document in documents:
            if not document.endswith(".grist"):
                continue
            if not NOM_DOCUMENT.fullmatch(document):
                dire(f"Ignoré, nom inattendu : {document}")
                continue
            copier_base(os.path.join(DOCS, document), os.path.join(travail, "docs", document))
            contenus.append(f"docs/{document}")

        fichiers = {}
        for contenu in contenus:
            chemin = os.path.join(travail, contenu)
            fichiers[contenu] = {"octets": os.path.getsize(chemin), "sha256": empreinte(chemin)}
        manifeste = {
            "date": maintenant.strftime(FORMAT_DATE),
            "grist": version_grist(),
            "fichiers": fichiers,
        }
        with open(os.path.join(travail, MANIFESTE), "w", encoding="utf-8") as sortie:
            json.dump(manifeste, sortie, indent=2, ensure_ascii=False)

        partielle = os.path.join(travail, nom)
        with tarfile.open(partielle, "w:gz") as archive:
            archive.add(os.path.join(travail, MANIFESTE), arcname=MANIFESTE)
            for contenu in contenus:
                archive.add(os.path.join(travail, contenu), arcname=contenu)
        os.replace(partielle, final)
    finally:
        shutil.rmtree(travail, ignore_errors=True)

    dire(f"Sauvegarde : {nom}, {len(contenus) - 1} document(s), {os.path.getsize(final)} octets")
    purger(maintenant)
    verrou.close()
    print(nom)


def purger(maintenant):
    limite = maintenant - datetime.timedelta(days=jours())
    for nom in sorted(os.listdir(SAUVEGARDES)):
        date = date_archive(nom)
        if date is not None and date < limite:
            with contextlib.suppress(OSError):
                os.remove(os.path.join(SAUVEGARDES, nom))
            dire(f"Purgée, plus de {jours()} jours : {nom}")


def lire_archive(chemin, cible):
    """Vérifie l'archive et l'extrait dans `cible`. Refuse tout ce qui n'est pas attendu."""
    with tarfile.open(chemin, "r:gz") as archive:
        membres = archive.getmembers()
        noms = [membre.name for membre in membres]
        if len(set(noms)) != len(noms):
            raise Erreur("Archive refusée : un nom y figure deux fois")
        for membre in membres:
            attendu = membre.name in (MANIFESTE, ACCUEIL_ARCHIVE) or (
                membre.name.startswith("docs/") and NOM_DOCUMENT.fullmatch(membre.name[len("docs/") :])
            )
            if not attendu or not membre.isfile():
                raise Erreur(f"Archive refusée : élément inattendu {membre.name!r}")
        if MANIFESTE not in noms:
            raise Erreur(f"Archive refusée : {MANIFESTE} absent")
        manifeste = json.load(archive.extractfile(MANIFESTE))
        presents = set(noms) - {MANIFESTE}
        if set(manifeste.get("fichiers", {})) != presents or ACCUEIL_ARCHIVE not in presents:
            raise Erreur("Archive refusée : son contenu ne suit pas son manifeste")
        de_l_archive, de_l_image = numeros(manifeste.get("grist")), numeros(version_grist())
        if de_l_archive and de_l_image and de_l_archive > de_l_image:
            raise Erreur(
                f"Archive refusée : faite par Grist {manifeste.get('grist')}, plus récent que celui "
                f"de l'image ({version_grist()})"
            )
        if not (de_l_archive and de_l_image):
            dire(
                f"Attention : version de Grist illisible (archive : {manifeste.get('grist')!r}, image : "
                f"{version_grist()!r}) ; versions non comparées"
            )

        os.mkdir(os.path.join(cible, "docs"))
        for membre in membres:
            if membre.name == MANIFESTE:
                continue
            destination = os.path.join(cible, membre.name)
            with archive.extractfile(membre) as source, open(destination, "wb") as sortie:
                shutil.copyfileobj(source, sortie)
            if empreinte(destination) != manifeste["fichiers"][membre.name]["sha256"]:
                raise Erreur(f"Archive refusée : empreinte fausse pour {membre.name}")
            with contextlib.closing(sqlite3.connect(destination)) as base:
                verifier_base(base, membre.name)
    return manifeste


def chemin_archive(nom):
    if date_archive(nom or "") is None:
        raise Erreur("Nom attendu : grist-AAAAMMJJTHHMMSSZ.tar.gz, sans dossier")
    chemin = os.path.join(SAUVEGARDES, nom)
    if not os.path.isfile(chemin):
        raise Erreur(f"{nom} absente de {SAUVEGARDES}")
    return chemin


def verifier(nom):
    chemin = chemin_archive(nom)
    devenir_grist(SAUVEGARDES)
    os.umask(0o077)
    # Sur le volume des sauvegardes, pas dans /tmp, qui peut être en mémoire.
    attente = tempfile.mkdtemp(prefix=".verification-", dir=SAUVEGARDES)
    try:
        manifeste = lire_archive(chemin, attente)
    finally:
        shutil.rmtree(attente, ignore_errors=True)
    dire(
        f"Archive vérifiée : {nom} (Grist {manifeste.get('grist') or 'version inconnue'}, "
        f"{len(manifeste['fichiers']) - 1} document(s))"
    )


def restaurer(nom):
    chemin = chemin_archive(nom)
    accueil = os.path.relpath(ACCUEIL, PERSIST)
    docs = os.path.relpath(DOCS, PERSIST)
    for relatif in (accueil, docs):
        if relatif.startswith("..") or os.sep in relatif:
            raise Erreur(f"Restauration prévue pour {PERSIST}/{relatif} seulement")

    devenir_grist(PERSIST)
    os.umask(0o077)
    attente = tempfile.mkdtemp(prefix=".restauration-", dir=PERSIST)
    try:
        manifeste = lire_archive(chemin, attente)
        maintenant = datetime.datetime.now(datetime.timezone.utc).strftime(FORMAT_DATE)
        de_cote = os.path.join(PERSIST, f"avant-restauration-{maintenant}")
        os.mkdir(de_cote)
        for relatif in (accueil, f"{accueil}-journal", f"{accueil}-wal", f"{accueil}-shm", docs):
            source = os.path.join(PERSIST, relatif)
            if os.path.lexists(source):
                os.replace(source, os.path.join(de_cote, relatif))
        os.replace(os.path.join(attente, ACCUEIL_ARCHIVE), ACCUEIL)
        os.replace(os.path.join(attente, "docs"), DOCS)
    finally:
        shutil.rmtree(attente, ignore_errors=True)
    dire(
        f"Restaurée : {nom} (Grist {manifeste.get('grist') or 'version inconnue'}, "
        f"{len(manifeste['fichiers']) - 1} document(s)). Anciennes données : {de_cote}"
    )


def lister():
    for nom in sorted(os.listdir(SAUVEGARDES)):
        if date_archive(nom) is not None:
            print(f"{nom}\t{os.path.getsize(os.path.join(SAUVEGARDES, nom))} octets")


def main(arguments):
    commande = arguments[0] if arguments else ""
    try:
        if commande == "sauvegarder" and len(arguments) == 1:
            sauvegarder()
        elif commande == "verifier" and len(arguments) == 2:
            verifier(arguments[1])
        elif commande == "restaurer" and len(arguments) == 2:
            restaurer(arguments[1])
        elif commande == "lister" and len(arguments) == 1:
            lister()
        else:
            dire(__doc__)
            return 2
    except Erreur as erreur:
        dire(f"ÉCHEC : {erreur}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
