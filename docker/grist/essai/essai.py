#!/usr/bin/env python3
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
"""Client de l'essai de docker/grist, lancé par ../essai.sh dans le service `essai`.

  preparer  connexion OIDC de l'administrateur ; clé de démarrage du journal (/boot et en-tête
            X-Boot-Key), puis son retrait ;
            organisation réservée « escouade » et une autre ; compte de service membre de la
            seule « escouade » ; document ; bac à sable des formules, réseau et REQUEST ;
            isolement ; changement de clé. Écrit l'état dans /etat/essai.json.
  modifier  ajoute un enregistrement après la sauvegarde.
  verifier  après la restauration : l'enregistrement d'après la sauvegarde a disparu, le reste
            est là, le bac à sable et la connexion marchent encore, /boot et l'en-tête
            X-Boot-Key refusent l'ancienne clé de démarrage, /boot refuse une clé vide.

Chaque vérification affiche « OK : … » ; la première qui échoue arrête l'essai (code 1).
"""

import datetime
import html.parser
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

GRIST = os.environ.get("ESSAI_GRIST", "http://grist:8484").rstrip("/")
COURRIEL = os.environ.get("ESSAI_COURRIEL", "admin@essai.test")
MOT_DE_PASSE = os.environ.get("ESSAI_MOT_DE_PASSE", "essai-admin")
CLE_DEMARRAGE = os.environ.get("ESSAI_CLE_DEMARRAGE", "")
ETAT = "/etat/essai.json"
TABLE = "Suivi"


class Echec(Exception):
    pass


def ok(message):
    print(f"OK : {message}", flush=True)


def exiger(condition, message, detail=None):
    if not condition:
        raise Echec(message if detail is None else f"{message} ({detail})")
    ok(message)


class PolitiqueEssai(http.cookiejar.DefaultCookiePolicy):
    """Le réseau d'essai est en http : un cookie marqué Secure doit quand même repartir."""

    def return_ok_secure(self, cookie, request):
        return True


class Suivi(urllib.request.HTTPRedirectHandler):
    """Garde les adresses des redirections, pour voir par où passe la connexion."""

    def __init__(self):
        super().__init__()
        self.adresses = []

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self.adresses.append(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class FormulaireKeycloak(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.action = None

    def handle_starttag(self, tag, attrs):
        attributs = dict(attrs)
        if tag == "form" and attributs.get("id") == "kc-form-login":
            self.action = attributs.get("action")


def connecter():
    """Connexion par OIDC comme le ferait un navigateur : Grist, Keycloak, retour sur Grist."""
    jarre = http.cookiejar.CookieJar(policy=PolitiqueEssai())
    suivi = Suivi()
    navigateur = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jarre), suivi)
    with navigateur.open(f"{GRIST}/login", timeout=30) as reponse:
        page = reponse.read().decode("utf-8", "replace")
    autorisation = next((a for a in suivi.adresses if "/protocol/openid-connect/auth" in a), None)
    exiger(autorisation, "Grist envoie la personne au fournisseur d'identité", suivi.adresses)
    parametres = urllib.parse.parse_qs(urllib.parse.urlsplit(autorisation).query)
    attendus = ("client_id", "redirect_uri", "state", "nonce", "code_challenge")
    manquants = [nom for nom in attendus if nom not in parametres]
    exiger(not manquants, "Demande d'autorisation avec state, nonce et PKCE", f"manquent {manquants}")

    formulaire = FormulaireKeycloak()
    formulaire.feed(page)
    exiger(formulaire.action, "Page de connexion du fournisseur reçue", page[:300])
    suivi.adresses.clear()
    champs = {"username": COURRIEL, "password": MOT_DE_PASSE, "credentialId": ""}
    with navigateur.open(formulaire.action, data=urllib.parse.urlencode(champs).encode(), timeout=60) as reponse:
        page = reponse.read().decode("utf-8", "replace")
    retour = any("/oauth2/callback" in adresse for adresse in suivi.adresses)
    exiger(retour, "Retour du fournisseur sur /oauth2/callback", page[:300])
    return navigateur


def appel(methode, chemin, cle=None, corps=None, navigateur=None, attendus=(200,), brut=False, entetes=None):
    donnees = None if corps is None else json.dumps(corps).encode()
    requete = urllib.request.Request(GRIST + chemin, data=donnees, method=methode)
    # Grist exige l'un de ces en-têtes pour une écriture authentifiée par le seul cookie de session.
    requete.add_header("X-Requested-With", "XMLHttpRequest")
    if donnees is not None:
        requete.add_header("Content-Type", "application/json")
    if cle:
        requete.add_header("Authorization", f"Bearer {cle}")
    for nom, valeur in (entetes or {}).items():
        requete.add_header(nom, valeur)
    ouvreur = navigateur or urllib.request.build_opener()
    try:
        with ouvreur.open(requete, timeout=60) as reponse:
            statut, texte = reponse.status, reponse.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as erreur:
        statut, texte = erreur.code, erreur.read().decode("utf-8", "replace")
    if statut not in attendus:
        raise Echec(f"{methode} {chemin} : {statut}, attendu {attendus} ({texte[:300]})")
    if brut or not texte:
        return statut, texte
    try:
        return statut, json.loads(texte)
    except ValueError:
        return statut, texte


def enregistrements(document, cle):
    _, reponse = appel("GET", f"/api/docs/{document}/tables/{TABLE}/records", cle)
    return sorted(reponse["records"], key=lambda r: r["id"])


def intitules(document, cle):
    return [r["fields"].get("Intitule") for r in enregistrements(document, cle)]


def valeurs(document, cle, colonne):
    return [r["fields"].get(colonne) for r in enregistrements(document, cle)]


def attendre_derniere(document, cle, colonne, condition, delai=60):
    """La valeur de la colonne dans la dernière ligne, dès qu'elle remplit la condition.

    Une formule qui appelle REQUEST est calculée en deux temps : la valeur peut manquer, ou
    être une erreur en attente, avant le résultat."""
    fin = time.monotonic() + delai
    while True:
        valeur = valeurs(document, cle, colonne)[-1]
        if condition(valeur) or time.monotonic() > fin:
            return valeur
        time.sleep(2)


# Ce que rend la formule Reseau quand le bac à sable n'a pas de réseau : une erreur de
# résolution ou de connexion. HTTPError voudrait dire qu'un serveur a répondu.
ERREURS_RESEAU = {
    "URLError",
    "gaierror",
    "OSError",
    "TimeoutError",
    "timeout",
    "ConnectionRefusedError",
    "ConnectionResetError",
    "PermissionError",
}


def sans_reseau(valeur):
    return isinstance(valeur, str) and valeur.split(":", 1)[0] in ERREURS_RESEAU


def requete_coupee(valeur):
    return isinstance(valeur, str) and valeur.startswith("HTTPError:") and "REQUEST is not enabled" in valeur


def par_en_tete(cle):
    """Ce que l'API répond à une clé de démarrage passée dans l'en-tête X-Boot-Key."""
    return appel("GET", "/api/orgs", entetes={"X-Boot-Key": cle}, attendus=(200, 401, 403))


def cle_demarrage_acceptee(cle):
    """Ce que /boot répond à une clé de démarrage : le statut, et si elle ouvre la session."""
    statut, corps = appel("POST", "/boot/verify-boot-key", corps={"bootKey": cle}, attendus=(200, 401, 403, 404))
    return statut, statut == 200 and isinstance(corps, dict) and "adminEmail" in corps


def domaines(cle):
    _, organisations = appel("GET", "/api/orgs", cle)
    return sorted(o.get("domain") for o in organisations)


def charger():
    with open(ETAT, encoding="utf-8") as fichier:
        return json.load(fichier)


FORMULE_ETC = "len(__import__('glob').glob('/etc/*'))"
FORMULE_RESEAU = """import urllib.request
try:
  return urllib.request.urlopen('http://grist:8484/status', timeout=5).status
except Exception as e:
  return type(e).__name__ + ': ' + str(getattr(e, 'reason', e))"""
FORMULE_REQUETE = """try:
  return REQUEST('http://grist:8484/status').status_code
except Exception as e:
  if type(e).__name__ != 'HTTPError':
    raise
  return 'HTTPError: ' + str(e)"""


def verifier_bac_a_sable(document, cle, quand):
    etc = valeurs(document, cle, "Etc")[-1]
    exiger(etc == 0, f"{quand} : une formule ne voit aucun fichier de /etc", etc)
    reseau = attendre_derniere(document, cle, "Reseau", sans_reseau, delai=20)
    exiger(sans_reseau(reseau), f"{quand} : une formule n'atteint pas le réseau ({reseau})", reseau)
    requete = attendre_derniere(document, cle, "Requete", requete_coupee)
    exiger(requete_coupee(requete), f"{quand} : REQUEST coupée ({requete})", requete)


def preparer():
    navigateur = connecter()
    _, profil = appel("GET", "/api/profile/user", navigateur=navigateur)
    courriel = profil.get("email") if isinstance(profil, dict) else profil
    exiger(courriel == COURRIEL, "Connexion par OIDC : Grist reconnaît la personne", courriel)
    _, cle_admin = appel("POST", "/api/profile/apikey", corps={"force": True}, navigateur=navigateur, brut=True)
    cle_admin = cle_admin.strip().strip('"')
    exiger(len(cle_admin) >= 20, "Clé d'API de l'administrateur créée")

    # Clé de démarrage (guide RSSI) : celle du journal ouvre /boot et, par l'en-tête X-Boot-Key,
    # l'API en administrateur, en service et sans OIDC. Puis l'administrateur la retire de la
    # base ; verifier() la voit refusée après le redémarrage.
    exiger(CLE_DEMARRAGE, "essai.sh a relevé la clé de démarrage du journal")
    statut, acceptee = cle_demarrage_acceptee(CLE_DEMARRAGE)
    exiger(acceptee, "La clé de démarrage du journal ouvre /boot en service, sans OIDC", statut)
    statut, reponse = par_en_tete(CLE_DEMARRAGE)
    exiger(
        statut == 200 and isinstance(reponse, list),
        "La clé de démarrage, dans l'en-tête X-Boot-Key, ouvre l'API en administrateur",
        statut,
    )
    appel("PATCH", "/api/install/prefs", cle_admin, {"envVars": {"GRIST_BOOT_KEY": None}})
    ok("Clé de démarrage retirée de la base par l'administrateur")

    # L'espace réservé à Escouade est une organisation (site d'équipe). Une autre organisation
    # tient lieu de ce qu'Escouade ne doit pas voir.
    _, org = appel("POST", "/api/orgs", cle_admin, {"name": "Escouade", "domain": "escouade"})
    _, autre = appel("POST", "/api/orgs", cle_admin, {"name": "Autre service", "domain": "autre"})
    exiger(isinstance(org, int) and isinstance(autre, int), "Organisations créées par l'administrateur")
    _, dossier = appel("POST", f"/api/orgs/{org}/workspaces", cle_admin, {"name": "Essai"})
    _, document = appel("POST", f"/api/workspaces/{dossier}/docs", cle_admin, {"name": "Suivi"})
    _, dossier_autre = appel("POST", f"/api/orgs/{autre}/workspaces", cle_admin, {"name": "Interne"})
    _, document_autre = appel("POST", f"/api/workspaces/{dossier_autre}/docs", cle_admin, {"name": "Confidentiel"})
    table = {"tables": [{"id": TABLE, "columns": [{"id": "Intitule"}]}]}
    appel("POST", f"/api/docs/{document}/tables", cle_admin, table)
    appel("POST", f"/api/docs/{document_autre}/tables", cle_admin, table)
    ok("Documents créés dans les deux organisations")

    # Le compte Grist dédié : un compte de service, membre de la seule organisation réservée.
    dans_un_an = (datetime.date.today() + datetime.timedelta(days=365)).isoformat()
    _, compte = appel(
        "POST",
        "/api/service-accounts",
        cle_admin,
        {"label": "Escouade", "description": "Clé de service d'Escouade (essai)", "expiresAt": dans_un_an},
    )
    exiger(
        str(compte.get("login", "")).endswith("@serviceaccounts.invalid") and compte.get("key"),
        "Compte de service créé avec sa clé",
        compte.get("login"),
    )
    appel("PATCH", f"/api/orgs/{org}/access", cle_admin, {"delta": {"users": {compte["login"]: "editors"}}})
    cle = compte["key"]
    exiger(domaines(cle) == ["escouade"], "La clé du compte de service ne voit que l'organisation réservée", domaines(cle))
    refus = [
        appel("GET", f"/api/docs/{document_autre}", cle, attendus=(403, 404))[0],
        appel("GET", f"/api/docs/{document_autre}/tables/{TABLE}/records", cle, attendus=(403, 404))[0],
    ]
    ok(f"Un document d'une autre organisation lui est refusé ({refus})")

    corps = {"records": [{"fields": {"Intitule": "avant sauvegarde"}}]}
    appel("POST", f"/api/docs/{document}/tables/{TABLE}/records", cle, corps)
    exiger(intitules(document, cle) == ["avant sauvegarde"], "Le compte de service écrit dans l'organisation réservée")

    # Bac à sable : une formule ne voit pas les fichiers du conteneur, n'a pas de réseau, et
    # REQUEST est coupée. Sans bac à sable, /etc n'est pas vide et grist:8484 répond 200 ; une
    # REQUEST ouverte répondrait 200 aussi. Reseau rend le nom de l'erreur ; Requete ne rattrape
    # que l'HTTPError de REQUEST et laisse passer le reste, dont l'exception interne par laquelle
    # Grist fait la requête en deux temps.
    colonnes = {
        "columns": [
            {"id": "Etc", "fields": {"isFormula": True, "formula": FORMULE_ETC}},
            {"id": "Reseau", "fields": {"isFormula": True, "formula": FORMULE_RESEAU}},
            {"id": "Requete", "fields": {"isFormula": True, "formula": FORMULE_REQUETE}},
        ]
    }
    appel("POST", f"/api/docs/{document}/tables/{TABLE}/columns", cle_admin, colonnes)
    verifier_bac_a_sable(document, cle_admin, "Bac à sable")

    # Changement de la clé du compte de service (guide RSSI).
    _, nouveau = appel("POST", f"/api/service-accounts/{compte['id']}/apikey", cle_admin)
    nouvelle = nouveau.get("key")
    exiger(nouvelle and nouvelle != cle, "Clé du compte de service changée")
    appel("GET", "/api/orgs", cle, attendus=(401, 403))
    ok("L'ancienne clé est refusée")
    exiger(domaines(nouvelle) == ["escouade"], "La nouvelle clé est acceptée")

    with open(ETAT, "w", encoding="utf-8") as fichier:
        json.dump({"document": document, "cle": nouvelle}, fichier)


def modifier():
    etat = charger()
    corps = {"records": [{"fields": {"Intitule": "après sauvegarde"}}]}
    appel("POST", f"/api/docs/{etat['document']}/tables/{TABLE}/records", etat["cle"], corps)
    exiger(
        intitules(etat["document"], etat["cle"]) == ["avant sauvegarde", "après sauvegarde"],
        "Enregistrement ajouté après la sauvegarde",
    )


def verifier():
    etat = charger()
    avant = intitules(etat["document"], etat["cle"])
    exiger(avant == ["avant sauvegarde"], "Après la restauration, le document est revenu à l'état de la sauvegarde", avant)
    exiger(domaines(etat["cle"]) == ["escouade"], "Le compte de service n'a toujours que l'organisation réservée")
    # Une ligne nouvelle fait calculer ses formules par le Grist redémarré.
    corps = {"records": [{"fields": {"Intitule": "après restauration"}}]}
    appel("POST", f"/api/docs/{etat['document']}/tables/{TABLE}/records", etat["cle"], corps)
    verifier_bac_a_sable(etat["document"], etat["cle"], "Après le redémarrage")
    navigateur = connecter()
    _, profil = appel("GET", "/api/profile/user", navigateur=navigateur)
    exiger(isinstance(profil, dict) and profil.get("email") == COURRIEL, "Connexion par OIDC après la restauration")
    exiger(CLE_DEMARRAGE, "essai.sh a transmis la clé de démarrage d'avant")
    for nom, essai in (("l'ancienne clé de démarrage", CLE_DEMARRAGE), ("une clé vide", "")):
        statut, acceptee = cle_demarrage_acceptee(essai)
        exiger(statut == 401 and not acceptee, f"Après son retrait et le redémarrage, /boot refuse {nom}", statut)
    statut, reponse = par_en_tete(CLE_DEMARRAGE)
    exiger(
        statut == 401 and "invalid Boot key" in str(reponse),
        "Après son retrait et le redémarrage, l'en-tête X-Boot-Key refuse l'ancienne clé",
        statut,
    )


def main():
    phases = {"preparer": preparer, "modifier": modifier, "verifier": verifier}
    if len(sys.argv) != 2 or sys.argv[1] not in phases:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        phases[sys.argv[1]]()
    except (Echec, urllib.error.URLError, OSError, KeyError, ValueError) as erreur:
        print(f"ÉCHEC : {erreur}", file=sys.stderr)
        return 1
    print(f"Phase {sys.argv[1]} réussie.", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
