<!--
SPDX-License-Identifier: EUPL-1.2
Copyright (c) 2026 WeValue Consulting
-->

# Grist en images figées

Grist pour une administration : image figée, connexion des personnes par OIDC, gVisor, sauvegarde
quotidienne et restauration. Pas de serveur MCP : Escouade appelle l'API de Grist sur le réseau
`grist` de la composition ([Brancher Grist](../../docs/guide/administrateurs.md#brancher-grist)).
Le mode d'emploi est dans
[`docs/grist.md`](../../docs/grist.md), les garanties dans le
[guide du RSSI](../../docs/guide/rssi.md#grist).

| Fichier | Rôle |
|---|---|
| `compose.yaml` | La composition : Grist sur son réseau, et le service de copie vers S3. |
| `.env.example` | Les réglages, à copier en `.env`. |
| `premier-demarrage.yaml` | Le premier démarrage, une seule fois, sur une base neuve. |
| `sauvegarder.sh` | Sauvegarde du jour, par cron. Chiffrée par age vers S3 si `SAUVEGARDE_AGE_DESTINATAIRES` est écrit. |
| `restaurer.sh` | Restauration d'une archive. |
| `sauvegarde/grist.py` | Copie, vérification, archive et restauration, dans le conteneur de Grist. |
| `sauvegarde/s3.sh` | Envoi vers S3 (en clair ou chiffré) et retour, dépôt d'une archive déchiffrée, dans le service `sauvegarde`. |
| `proxy.yaml` | Seulement pour un proxy TLS en conteneur : réseau `proxy`, plus de port sur l'hôte, étiquette d'empreinte. |
| `Caddyfile.exemple` | Exemple de Caddy en conteneur : `/boot` refusé sans `handle`, journal sans la clé de démarrage. |
| `essai.sh`, `essai/` | L'essai de bout en bout, avec un Keycloak et un S3 d'essai. |
