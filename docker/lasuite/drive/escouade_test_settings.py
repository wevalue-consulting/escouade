# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
"""Réglages de la pile de test d'Escouade pour Fichiers (Drive).

La configuration Production de Drive v1.2.0, servie en http sur localhost : sans redirection vers
https et sans cookies réservés à https. Pour un essai local seulement, jamais pour une instance
exposée.
"""

from drive.settings import Production


class EscouadeTest(Production):
    """Production de Drive, sans https."""

    SECURE_SSL_REDIRECT = False
    SECURE_PROXY_SSL_HEADER = None
    SECURE_HSTS_SECONDS = 0
    SECURE_HSTS_PRELOAD = False
    SECURE_HSTS_INCLUDE_SUBDOMAINS = False
    SESSION_COOKIE_SECURE = False
    CSRF_COOKIE_SECURE = False
