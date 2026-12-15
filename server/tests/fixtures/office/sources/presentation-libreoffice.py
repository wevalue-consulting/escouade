# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Escouade (#1454) : la macro qui fait écrire `presentation-libreoffice.odp` par LibreOffice Impress
# lui-même, depuis `presentation-libreoffice.fodp`. LibreOffice la lance sans interface, avec un
# profil neuf où elle est rangée (`<profil>/user/Scripts/python/`). Voir `../PROVENANCE.md`.
#
# Elle fait par l'API de LibreOffice ce que l'OpenDocument plat ne garde pas au chargement :
# - la forme « Forme masquée… » devient invisible (`Visible`) ; LibreOffice l'écrit
#   `drawooo:display="none"` ;
# - chaque page de notes affiche un en-tête ; LibreOffice écrit `presentation:header-decl`.
#
# Les chemins viennent de l'environnement : ESCOUADE_SOURCE (le .fodp), ESCOUADE_CIBLE (le .odp),
# ESCOUADE_JOURNAL (un fichier où la macro dit ce qu'elle a fait).

import os

import uno
from com.sun.star.beans import PropertyValue


def prop(name, value):
    p = PropertyValue()
    p.Name, p.Value = name, value
    return p


def main(*args):
    log = open(os.environ["ESCOUADE_JOURNAL"], "w")
    desktop = None
    try:
        ctx = XSCRIPTCONTEXT.getComponentContext()  # noqa: F821 (fourni par LibreOffice)
        desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
        source = uno.systemPathToFileUrl(os.environ["ESCOUADE_SOURCE"])
        doc = desktop.loadComponentFromURL(source, "_blank", 0, (prop("Hidden", True),))
        pages = doc.getDrawPages()
        hidden = 0
        for i in range(pages.getCount()):
            page = pages.getByIndex(i)
            for j in range(page.getCount()):
                shape = page.getByIndex(j)
                if shape.supportsService("com.sun.star.drawing.Text") and shape.getString().startswith(
                    "Forme masquée"
                ):
                    shape.setPropertyValue("Visible", False)
                    hidden += 1
        log.write(f"formes masquées : {hidden}\n")
        headers = 0
        for i in range(pages.getCount()):
            notes = pages.getByIndex(i).getNotesPage()
            notes.setPropertyValue("IsHeaderVisible", True)
            notes.setPropertyValue("HeaderText", "En-tête fictif des notes du comité")
            headers += 1
        log.write(f"en-têtes de notes : {headers}\n")
        target = uno.systemPathToFileUrl(os.environ["ESCOUADE_CIBLE"])
        doc.storeToURL(target, (prop("FilterName", "impress8"),))
        doc.close(True)
        log.write("enregistré\n")
    except Exception as error:
        log.write(f"erreur : {error!r}\n")
    finally:
        log.close()
        if desktop is not None:
            desktop.terminate()
