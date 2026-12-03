#!/usr/bin/env python3
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
"""
Génère les schémas de la documentation d'Escouade (docs/assets/*.svg), en version claire et sombre.

    python3 scripts/schemas-doc.py

Style du site : blanc, bleu #000091, rouge réservé aux refus, vert aux actions exécutées, angles
droits, titres en Archivo Black (incorporé en sous-ensemble si fontTools est installé, sinon repli
sur Arial Black). Chaque SVG est autonome : aucun script, aucune ressource externe.

Le script mesure chaque texte et s'arrête si l'un dépasse de sa boîte.
"""
from __future__ import annotations

import base64
import io
import os
import sys
from html import escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "assets")

TITLE_TTF = "/usr/share/fonts/truetype/google-fonts/ofl/archivoblack/ArchivoBlack-Regular.ttf"
BODY_TTF = "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"
BODY_BOLD_TTF = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"

PALETTES = {
    "light": {
        "bg": "#ffffff", "ink": "#161616", "muted": "#5e5e6e", "faint": "#929292",
        "blue": "#000091", "bluesoft": "#f5f5fe", "blueline": "#cacafb",
        "solid": "#000091", "solidline": "#000091", "onsolid": "#ffffff", "onsolid2": "#cacafb",
        "card": "#ffffff", "panel": "#f6f6f6", "border": "#dddddd",
        "red": "#e1000f", "redsoft": "#fff4f3", "redline": "#fcbfbf",
        "green": "#18753c", "greensoft": "#e9f8ee", "greenline": "#b8e6ca",
    },
    "dark": {
        "bg": "#0d1117", "ink": "#ececf4", "muted": "#a3a3b5", "faint": "#6e7681",
        "blue": "#8f8ff8", "bluesoft": "#14173a", "blueline": "#2e3480",
        "solid": "#000091", "solidline": "#8f8ff8", "onsolid": "#ffffff", "onsolid2": "#cacafb",
        "card": "#161b22", "panel": "#161b22", "border": "#30363d",
        "red": "#ff6b6b", "redsoft": "#2b1416", "redline": "#6b2a2e",
        "green": "#3fb96d", "greensoft": "#10241a", "greenline": "#22553a",
    },
}

BODY = "Arial, Helvetica, 'Liberation Sans', sans-serif"
MONO = "'DejaVu Sans Mono', Menlo, Consolas, 'Liberation Mono', monospace"
MONO_TTF = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
TITLE = "EscouadeTitre, 'Archivo Black', 'Arial Black', Arial, sans-serif"

# --- Mesure du texte -----------------------------------------------------------------------------
try:
    from PIL import ImageFont

    _FONTS: dict = {}

    def _font(kind: str, size: float):
        key = (kind, round(size * 4))
        if key not in _FONTS:
            path = {"title": TITLE_TTF, "bold": BODY_BOLD_TTF, "mono": MONO_TTF}.get(kind, BODY_TTF)
            _FONTS[key] = ImageFont.truetype(path, int(round(size * 4)))
        return _FONTS[key]

    def measure(s: str, size: float, kind: str, ls: float = 0) -> float:
        return _font(kind, size).getlength(s) / 4 + ls * max(len(s) - 1, 0)
except Exception:  # pragma: no cover
    def measure(s: str, size: float, kind: str, ls: float = 0) -> float:
        k = {"title": 0.72, "bold": 0.58}.get(kind, 0.53)
        return len(s) * size * k + ls * max(len(s) - 1, 0)

PROBLEMS: list[str] = []
TITLE_CHARS: set[str] = set()


class Diagram:
    def __init__(self, name: str, w: int, h: int, title: str, desc: str):
        self.name, self.w, self.h, self.title, self.desc = name, w, h, title, desc
        self.items: list[str] = []
        self.markers: set[str] = set()

    # Primitives ---------------------------------------------------------------------------------
    def rect(self, x, y, w, h, fill="card", stroke=None, sw=1, dash=None, rx=0):
        f_ = "none" if fill is None else f"§{fill}§"
        a = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{f_}"'
        if stroke:
            a += f' stroke="§{stroke}§" stroke-width="{sw}"'
            if dash:
                a += f' stroke-dasharray="{dash}"'
        self.items.append(a + "/>")

    def text(self, x, y, s, size=13, kind="body", fill="ink", anchor="start", ls=0, italic=False,
             maxw=None, where=""):
        weight = {"bold": 700, "title": 400}.get(kind, 400)
        family = TITLE if kind == "title" else MONO if kind == "mono" else BODY
        if kind == "title":
            TITLE_CHARS.update(s)
        width = measure(s, size, kind, ls)
        if maxw is not None and width > maxw + 0.5:
            PROBLEMS.append(f"{self.name}: « {s} » mesure {width:.0f}px pour {maxw:.0f}px {where}")
        attrs = f'x="{x}" y="{y}" font-family="{family}" font-size="{size}" fill="§{fill}§"'
        if weight != 400:
            attrs += f' font-weight="{weight}"'
        if anchor != "start":
            attrs += f' text-anchor="{anchor}"'
        if ls:
            attrs += f' letter-spacing="{ls}"'
        if italic:
            attrs += ' font-style="italic"'
        self.items.append(f"<text {attrs}>{escape(s)}</text>")
        return width

    def caps(self, x, y, s, fill="blue", anchor="start", maxw=None, size=11.5):
        return self.text(x, y, s.upper(), size=size, kind="bold", fill=fill, anchor=anchor, ls=1.6,
                         maxw=maxw)

    def path(self, d, color="blue", sw=1.6, dash=None, end=True, start=False):
        a = f'<path d="{d}" fill="none" stroke="§{color}§" stroke-width="{sw}"'
        a += ' stroke-linecap="square" stroke-linejoin="miter"'
        if dash:
            a += f' stroke-dasharray="{dash}"'
        if end:
            self.markers.add(color)
            a += f' marker-end="url(#fl-{color})"'
        if start:
            self.markers.add(color)
            a += f' marker-start="url(#fl-{color})"'
        self.items.append(a + "/>")

    def line(self, pts, **kw):
        d = "M" + " L".join(f"{x} {y}" for x, y in pts)
        self.path(d, **kw)

    def cross(self, x, y, color="red", r=7):
        self.items.append(
            f'<path d="M{x-r} {y-r} L{x+r} {y+r} M{x+r} {y-r} L{x-r} {y+r}" stroke="§{color}§" '
            f'stroke-width="3" stroke-linecap="square"/>')

    def dot(self, x, y, color="green", r=4):
        self.items.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="§{color}§"/>')

    def check(self, x, y, color="green"):
        self.items.append(f'<path d="M{x-6} {y} L{x-2} {y+4} L{x+6} {y-5}" fill="none" '
                          f'stroke="§{color}§" stroke-width="2.4" stroke-linecap="square"/>')

    # Composants ---------------------------------------------------------------------------------
    STYLES = {
        "card": ("card", "blueline", "ink", "muted", 1.2, None),
        "edge": ("card", "blue", "ink", "muted", 1.6, None),
        "solid": ("solid", "solidline", "onsolid", "onsolid2", 1.6, None),
        "soft": ("bluesoft", "blueline", "ink", "muted", 1, None),
        "state": ("card", "blue", "blue", "muted", 1.6, "6 4"),
        "red": ("redsoft", "red", "red", "ink", 1.6, None),
        "green": ("greensoft", "green", "green", "ink", 1.6, None),
        "off": ("panel", "border", "faint", "faint", 1, None),
    }

    def box(self, x, y, w, h, title, lines=(), kind="card", caps=None, tsize=15, lsize=12.5,
            pad=16, tkind="bold", gap=None, title_y=None):
        fill, stroke, tfill, lfill, sw, dash = self.STYLES[kind]
        self.rect(x, y, w, h, fill, stroke, sw, dash)
        cy = y + pad + 2
        if caps:
            self.caps(x + pad, cy + 8, caps, fill=("onsolid2" if kind == "solid" else
                                                   "red" if kind == "red" else
                                                   "green" if kind == "green" else "blue"),
                      maxw=w - 2 * pad)
            cy += 20
        ty = title_y if title_y is not None else cy + tsize
        self.text(x + pad, ty, title, tsize, tkind, tfill, maxw=w - 2 * pad, where=f"({title})")
        ly = ty + (gap if gap is not None else lsize + 9)
        for ln in lines:
            self.text(x + pad, ly, ln, lsize, "body", lfill, maxw=w - 2 * pad, where=f"({title})")
            ly += lsize + 6
        last = ly - lsize - 6 if lines else ty
        if last + 3 > y + h - 2:
            PROBLEMS.append(f"{self.name}: la boîte « {title} » déborde en hauteur")

    def pill(self, cx, cy, s, size=12, fill="card", stroke="blueline", color="muted"):
        w = measure(s, size, "body") + 24
        self.rect(cx - w / 2, cy - 12, w, 24, fill, stroke, 1, rx=12)
        self.text(cx, cy + 4.3, s, size, "body", color, anchor="middle")

    def label(self, x, y, s, anchor="start", size=12, fill="muted", bg=True, kind="body"):
        w = measure(s, size, kind)
        if bg:
            x0 = x if anchor == "start" else x - w / 2 if anchor == "middle" else x - w
            self.rect(x0 - 4, y - size + 1, w + 8, size + 5, "bg")
        self.text(x, y, s, size, kind, fill, anchor=anchor)

    # Rendu --------------------------------------------------------------------------------------
    def svg(self, theme: str, font_css: str) -> str:
        p = PALETTES[theme]
        defs = [f"<style>{font_css}</style>"] if font_css else []
        for c in sorted(self.markers):
            defs.append(
                f'<marker id="fl-{c}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" '
                f'markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">'
                f'<path d="M0 0 L10 5 L0 10 z" fill="§{c}§"/></marker>')
        body = "\n".join(self.items)
        out = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" '
            f'width="{self.w}" height="{self.h}" role="img" aria-labelledby="t d">\n'
            f'<title id="t">{escape(self.title)}</title>\n<desc id="d">{escape(self.desc)}</desc>\n'
            f'<!-- Généré par scripts/schemas-doc.py. Titres : Archivo Black (SIL Open Font License). -->\n'
            f'<defs>{"".join(defs)}</defs>\n'
            f'<rect width="{self.w}" height="{self.h}" fill="§bg§"/>\n{body}\n</svg>\n'
        )
        for k, v in p.items():
            out = out.replace(f"§{k}§", v)
        assert "§" not in out, out[out.index("§") - 40: out.index("§") + 40]
        return out

    def heading(self, x, y, title, subtitle=None, size=24):
        self.text(x, y, title, size, "title", "blue")
        if subtitle:
            self.text(x, y + 24, subtitle, 13.5, "body", "muted")


# =================================================================================================
# 1. Vue d'ensemble
# =================================================================================================
def vue_ensemble() -> Diagram:
    d = Diagram("vue-ensemble", 1040, 690, "Escouade : vue d'ensemble",
                "Les agents publics se connectent par ProConnect et utilisent l'application Escouade. "
                "Dans l'infrastructure de l'administration, le serveur Escouade applique les règles, "
                "les validations et tient le registre d'audit dans PostgreSQL. Il confie le travail à "
                "des collègues IA (protocole AG-UI), chacun sur un poste isolé, et à des outils MCP : "
                "La Suite numérique et la messagerie. Seuls deux services de l'État sont appelés hors "
                "du déploiement : Albert pour les modèles et ProConnect pour l'identité.")
    # Agent
    d.caps(468, 26, "Agents publics", anchor="middle")
    d.box(298, 40, 340, 64, "Agent public", ["navigateur · application Escouade"], kind="edge",
          tsize=16, pad=18)
    # ProConnect
    d.caps(780, 26, "Services de l'État · DINUM", maxw=244)
    d.box(780, 40, 240, 64, "ProConnect", ["identité des agents"], kind="state", tsize=16, pad=18)
    d.line([(638, 72), (776, 72)], color="blue", dash="5 4")
    d.label(707, 64, "connexion", anchor="middle")
    # Infrastructure
    d.rect(16, 142, 730, 532, "bluesoft", "blue", 1.2, "7 5")
    d.caps(40, 172, "Infrastructure de l'administration", maxw=420)
    d.text(722, 172, "cloud qualifié ou datacenter", 12.5, "body", "muted", anchor="end")
    # Agent -> serveur
    d.line([(468, 104), (468, 194)])
    d.label(478, 130, "conversations · validations")
    # Serveur
    d.box(230, 198, 492, 112, "Serveur Escouade",
          ["API · identité · règles et validations · registre", "Chaque action passe une règle avant d'être exécutée"],
          kind="solid", tsize=21, tkind="title", lsize=13, pad=22, title_y=236, gap=26)
    # Base
    d.box(40, 198, 152, 112, "PostgreSQL", ["conversations", "registre d'audit", "secrets chiffrés"],
          kind="card", tsize=15, lsize=12.5)
    d.line([(228, 254), (194, 254)], start=True)
    # Albert
    d.box(780, 214, 240, 80, "Albert", ["modèles de langage · dictée"], kind="state", tsize=16, pad=18)
    d.line([(722, 254), (776, 254)])
    d.line([(900, 104), (900, 150), (760, 150), (760, 206), (724, 206)], dash="5 4")
    d.label(830, 142, "identité vérifiée", anchor="middle", bg=True)
    # Couloirs
    lanes = [
        (40, "Collègues IA", "AG-UI",
         ("Collègues IA intégrés", ["exécutés dans le serveur"]), "ou",
         ("Vos agents", ["LangGraph, Mastra, CrewAI"])),
        (272, "Postes isolés", "gVisor",
         ("Un poste par personne", ["navigateur · fichiers · terminal"]), "chaque sortie filtrée",
         ("Superviseur", ["crée et isole les postes"])),
        (504, "Outils", "MCP",
         ("La Suite numérique", ["Docs · Grist · Fichiers · Tchap"]), "lot 4",
         ("Messagerie", ["IMAP · SMTP · Exchange"])),
    ]
    d.line([(476, 310), (476, 336), (146, 336), (146, 366)], end=True)
    d.line([(476, 336), (378, 336), (378, 366)])
    d.line([(476, 336), (610, 336), (610, 366)])
    for x, cap, proto, b1, mid, b2 in lanes:
        d.rect(x, 370, 212, 280, "card", "blueline", 1.2)
        d.caps(x + 16, 398, cap, maxw=130)
        d.text(x + 196, 398, proto, 13, "bold", "blue", anchor="end")
        d.box(x + 12, 414, 188, 76, b1[0], b1[1], kind="soft", tsize=14, lsize=12, pad=14)
        d.pill(x + 106, 520, mid)
        d.box(x + 12, 550, 188, 76, b2[0], b2[1], kind="soft", tsize=14, lsize=12, pad=14)
    return d


# =================================================================================================
# 2. La passerelle (architecture)
# =================================================================================================
def passerelle() -> Diagram:
    d = Diagram("passerelle", 1080, 660, "Escouade : la passerelle",
                "L'agent public envoie un tour au serveur Escouade, qui le transmet à un collègue IA "
                "par AG-UI. Chaque appel d'outil du collègue IA revient par la passerelle, qui résout "
                "la cible, décide selon les règles CEL, inscrit une ligne au registre, puis agit sur le "
                "poste du collègue IA ou refuse en nommant la règle. Le superviseur crée un poste isolé "
                "par personne. Les décisions sont conservées dans PostgreSQL ; les modèles sont servis "
                "par Albert.")
    d.heading(24, 44, "Escouade")
    d.text(24, 70, "Chaque action d'un collègue IA", 13.5, "body", "muted")
    d.text(24, 88, "est décidée avant d'avoir lieu,", 13.5, "body", "muted")
    d.text(24, 106, "et inscrite au registre.", 13.5, "body", "muted")
    # Collègues IA
    d.caps(280, 26, "Collègues IA · AG-UI")
    for x, t, l, k in [(280, "Courrier", "collègue IA intégré", "card"),
                       (430, "agent-langgraph", "LangGraph · 4201", "card"),
                       (580, "Votre agent", "tout endpoint AG-UI", "state")]:
        d.box(x, 40, 140, 64, t, [l], kind=k, tsize=14, lsize=11.5, pad=14)
    d.line([(350, 164), (350, 108)])
    d.label(360, 140, "AG-UI", size=11.5)
    d.line([(500, 104), (500, 160)])
    d.label(510, 140, "appel d'outil", size=11.5)
    d.line([(650, 104), (650, 160)], dash="5 4")
    # Agent public
    d.box(24, 196, 184, 140, "Agent public", ["application · port 3010", "", "conversations",
                                               "écran du poste en direct", "reprendre la main"],
          kind="edge", tsize=16, lsize=12.5)
    d.line([(210, 246), (276, 246)])
    d.label(243, 238, "un tour", anchor="middle", size=11.5, bg=False)
    d.line([(276, 290), (212, 290)])
    d.label(243, 310, "la réponse", anchor="middle", size=11.5, bg=False)
    d.box(24, 400, 184, 128, "Quand il faut l'agent", ["il s'arrête et demande ;",
                                                           "l'agent prend la main dans",
                                                           "son navigateur, puis la rend."],
          kind="soft", tsize=14, lsize=12.5, pad=14)
    # Serveur
    d.rect(280, 164, 440, 330, "card", "blue", 2)
    d.text(304, 196, "Serveur Escouade · port 3001", 17, "bold", "ink")
    d.text(304, 216, "runtime AG-UI · ProConnect · rôles · collègues IA", 12.5, "body", "muted")
    d.rect(304, 234, 392, 236, "solid", "solidline", 1.6)
    d.caps(326, 262, "La passerelle", fill="onsolid2")
    steps = ["Résoudre la cible", "Décider : règles CEL, refus d'abord",
             "Inscrire une ligne au registre", "Agir, ou refuser en nommant la règle"]
    for i, s in enumerate(steps):
        y = 298 + i * 36
        d.rect(326, y - 17, 24, 24, "onsolid", None)
        d.text(338, y, str(i + 1), 13, "bold", "solid", anchor="middle")
        d.text(362, y, s, 14.5, "body", "onsolid", maxw=320)
    d.text(326, 452, "navigateur · fichiers · terminal · outils MCP", 12, "body", "onsolid2")
    # Postes
    d.caps(826, 150, "Un poste par personne")
    for i, (t, ) in enumerate([("Courrier",), ("Subventions",), ("Veille",)]):
        d.box(826, 164 + i * 86, 230, 76, t, ["Chromium · ses propres sessions", "/workspace · ses fichiers"],
              kind="card", tsize=14.5, lsize=12, pad=14, gap=19)
    d.line([(698, 300), (822, 202)], color="green", sw=2)
    d.label(770, 236, "autorisé", anchor="middle", fill="green", kind="bold", size=12)
    d.line([(698, 420), (762, 420)], color="red", sw=2, end=False)
    d.cross(772, 420)
    d.text(772, 448, "refusé, règle", 12, "bold", "red", anchor="middle")
    d.text(772, 464, "nommée", 12, "bold", "red", anchor="middle")
    d.box(826, 452, 230, 72, "Superviseur", ["seul processus qui crée un poste"], kind="soft",
          tsize=14.5, lsize=12, pad=14)
    d.line([(940, 452), (940, 416)])
    d.label(950, 438, "crée chaque poste", size=11.5)
    d.text(826, 552, "Aucun collègue IA ne lit les fichiers", 12, "body", "muted", italic=True)
    d.text(826, 568, "ni les sessions d'un autre.", 12, "body", "muted", italic=True)
    # Base et Albert
    d.line([(400, 494), (400, 544)], color="blue")
    d.label(410, 522, "toujours", size=11.5, fill="blue", kind="bold")
    d.box(280, 548, 210, 96, "PostgreSQL · 5432", ["registre d'audit · règles · droits",
                                                   "identifiants chiffrés"], kind="card",
          tsize=14.5, lsize=12, pad=14)
    d.line([(620, 494), (620, 544)])
    d.box(510, 548, 210, 96, "Albert", ["modèles de langage", "service de l'État · DINUM"],
          kind="state", tsize=14.5, lsize=12, pad=14)
    return d


# =================================================================================================
# 3. Décision d'une action
# =================================================================================================
def decision() -> Diagram:
    d = Diagram("decision", 940, 660, "Escouade : comment une action est décidée",
                "Une action demandée par un collègue IA passe quatre étapes. Si une règle de refus est "
                "vraie, elle est refusée. Si aucune règle d'autorisation n'est vraie, elle est refusée. "
                "Si l'action n'est pas sensible, elle est exécutée. Si elle est sensible (supprimer, "
                "envoyer, partager, publier, payer), l'agent la valide ou la refuse. Tout est inscrit "
                "au registre ; une règle mal écrite refuse aussi.")
    X, W = 210, 290
    cx = X + W / 2
    rows = [
        (24, "Action demandée", "par un collègue IA", None, "solid"),
        (134, "Une règle de refus est vraie ?", "deny · évaluée en premier", "Étape 1 · Règles", "edge"),
        (244, "Une règle l'autorise ?", "allow · rien n'est permis par défaut", "Étape 2 · Règles", "edge"),
        (354, "Action sensible ?", "supprimer · envoyer · partager · payer", "Étape 3 · Catégorie", "edge"),
        (464, "L'agent autorise ?", "une fois · conversation · toujours", "Étape 4 · Validation", "edge"),
    ]
    for y, t, l, c, k in rows:
        h = 64 if c is None else 84
        d.box(X, y, W, h, t, [l], kind=k, caps=c, tsize=15.5 if c else 18,
              tkind="bold" if c else "title", lsize=12)
    d.line([(cx, 88), (cx, 130)])
    d.line([(cx, 218), (cx, 240)])
    d.label(cx + 10, 234, "non", kind="bold", fill="blue", bg=False)
    d.line([(cx, 328), (cx, 350)])
    d.label(cx + 10, 344, "oui", kind="bold", fill="blue", bg=False)
    d.line([(cx, 438), (cx, 460)])
    d.label(cx + 10, 454, "oui", kind="bold", fill="blue", bg=False)
    d.line([(cx, 548), (cx, 580)], color="green", sw=2)
    d.label(cx + 10, 570, "autorise", kind="bold", fill="green", bg=False)
    d.box(X, 584, W, 56, "Exécutée et inscrite", [], kind="green", tsize=16, title_y=618)
    d.check(X + W - 28, 612)
    # Saut : action ordinaire
    d.line([(X, 396), (150, 396), (150, 612), (X - 4, 612)], color="green", sw=2)
    d.text(140, 480, "non :", 12, "bold", "green", anchor="end")
    d.text(140, 496, "action", 12, "bold", "green", anchor="end")
    d.text(140, 512, "ordinaire", 12, "bold", "green", anchor="end")
    # Refus
    d.rect(640, 134, 276, 414, "redsoft", "red", 1.6)
    d.cross(668, 168)
    d.text(690, 175, "Refusée", 20, "title", "red")
    d.text(664, 208, "inscrite au registre,", 13.5, "body", "ink")
    d.text(664, 228, "avec la règle en cause", 13.5, "body", "ink")
    d.text(664, 256, "Le collègue IA est informé", 12.5, "body", "muted")
    d.text(664, 274, "du refus et de sa raison.", 12.5, "body", "muted")
    d.caps(664, 322, "Exemples de règles de refus", fill="red", size=10.5, maxw=230)
    ex = [("pas de terminal la nuit", ['initiator.kind == "routine"', '  && intent == "run_command"']),
          ("pas de curl", ['contains(command, "curl")']),
          ("pas d'exécutable", ['file.extension == "exe"'])]
    yy = 348
    for lab, code in ex:
        d.text(664, yy, lab, 12, "body", "muted")
        yy += 18
        for c in code:
            d.text(664, yy, c, 11.5, "mono", "ink", maxw=236)
            yy += 16
        yy += 8
    d.rect(660, 482, 236, 46, "card", "redline", 1)
    d.text(674, 501, "Une règle mal écrite", 12.5, "bold", "red")
    d.text(674, 518, "refuse aussi : jamais l'inverse.", 12.5, "body", "ink")
    for y, s in [(176, "oui"), (286, "non"), (506, "refuse")]:
        d.line([(X + W + 2, y), (636, y)], color="red", sw=2)
        d.label(X + W + 14, y - 8, s, kind="bold", fill="red", bg=False)
    return d


# =================================================================================================
# 4. Carte de validation (approvals)
# =================================================================================================
def validation() -> Diagram:
    d = Diagram("validation", 980, 400, "Escouade : la carte de validation",
                "Avant une action sensible, le collègue IA affiche une carte de validation. L'ordre de "
                "décision est : catégories d'actions, règles, revue automatique, vigilance renforcée. "
                "L'agent répond : autoriser une fois, pour cette conversation, toujours ici, ou refuser. "
                "Chaque réponse est inscrite au registre.")
    d.caps(24, 34, "Ce qui déclenche une demande, dans l'ordre")
    items = [
        ("Catégories d'actions", "supprimer, envoyer, partager, publier, payer,",
         "modifier un compte : demandent toujours"),
        ("Règles", "de l'agent, de l'organisation, de la conversation :",
         "la plus stricte l'emporte"),
        ("Revue automatique", "si l'agent ou l'administrateur l'active", ""),
        ("Vigilance renforcée", "réglage personnel : demande avant", "toute modification"),
    ]
    for i, (t, a, b) in enumerate(items):
        y = 56 + i * 86
        d.rect(24, y, 40, 40, "solid", "solidline")
        d.text(44, y + 27, str(i + 1), 18, "title", "onsolid", anchor="middle")
        d.text(80, y + 17, t, 15, "bold", "ink")
        d.text(80, y + 37, a, 12.5, "body", "muted", maxw=360)
        if b:
            d.text(80, y + 55, b, 12.5, "body", "muted", maxw=360)
        if i < 3:
            d.line([(44, y + 44), (44, y + 82)], color="blueline", sw=1.4, end=False)
    # Carte
    x, y, w = 500, 40, 452
    d.rect(x + 6, y + 6, w, 332, "blueline")
    d.rect(x, y, w, 332, "card", "blue", 1.6)
    d.rect(x, y, w, 44, "solid", "solidline")
    d.text(x + 20, y + 28, "Courrier demande votre accord", 15, "bold", "onsolid")
    d.caps(x + 20, y + 72, "Envoyer un courriel")
    d.text(x + 20, y + 96, "À : cabinet@ministere.gouv.fr", 13.5, "body", "ink")
    d.text(x + 20, y + 116, "Objet : projet de réponse, dossier 2026-118", 13.5, "body", "ink", maxw=w - 40)
    btns = [("Autoriser une fois", "solid", "onsolid"), ("Pour cette conversation", "card", "blue"),
            ("Toujours autoriser ici", "card", "blue"), ("Refuser", "card", "red")]
    for i, (s, f, c) in enumerate(btns):
        bx = x + 20 + (i % 2) * 210
        by = y + 140 + (i // 2) * 52
        d.rect(bx, by, 200, 40, f, "red" if c == "red" else "blue", 1.6)
        d.text(bx + 100, by + 25, s, 13.5, "bold", c, anchor="middle", maxw=186)
    d.rect(x + 20, y + 254, w - 40, 58, "panel", None)
    d.check(x + 38, y + 276)
    d.text(x + 54, y + 280, "Chaque réponse est inscrite au registre d'audit.", 12.5, "body", "ink", maxw=w - 80)
    d.text(x + 54, y + 298, "L'administration peut imposer « Demander à chaque fois ».", 12.5, "body", "muted", maxw=w - 80)
    return d


# =================================================================================================
# 5. Flux sortants
# =================================================================================================
def flux() -> Diagram:
    d = Diagram("flux", 1000, 470, "Escouade : flux sortants",
                "Restent dans le déploiement : conversations (après le lot 2), registre d'audit, secrets "
                "chiffrés, fichiers des collègues IA. Flux autorisés vers les services de l'État : Albert "
                "pour les modèles, ProConnect pour l'identité. Flux coupés : télémétrie CopilotKit (dans "
                "le code), models.dev et CDN public (profil souverain), courtiers Composio et Arcade, "
                "recherche web tierce (désactivés). CopilotKit Intelligence reste appelé jusqu'au lot 2.")
    d.caps(24, 34, "Services de l'État · autorisés")
    d.box(24, 64, 230, 76, "Albert", ["requêtes aux modèles · dictée"], kind="state", tsize=16)
    d.box(24, 170, 230, 76, "ProConnect", ["connexion des agents"], kind="state", tsize=16)
    # Centre
    d.rect(330, 50, 330, 300, "card", "blue", 2)
    d.rect(330, 50, 330, 64, "solid", "solidline")
    d.text(352, 90, "Déploiement Escouade", 18, "title", "onsolid")
    d.caps(352, 146, "Reste dans le déploiement", fill="green")
    for i, s in enumerate(["Conversations (après le lot 2)", "Registre d'audit", "Secrets chiffrés",
                           "Fichiers des collègues IA", "Mémoire (lot 3)"]):
        d.check(362, 176 + i * 34)
        d.text(380, 181 + i * 34, s, 14, "body", "ink")
    d.line([(328, 102), (258, 102)], color="green", sw=2)
    d.line([(328, 208), (258, 208)], color="green", sw=2)
    # Coupés
    d.caps(740, 34, "Coupés", fill="red")
    cut = [("Télémétrie CopilotKit", "coupée dans le code"),
           ("models.dev", "profil souverain"),
           ("CDN public", "profil souverain"),
           ("Composio · Arcade", "non configurés"),
           ("Recherche web tierce", "désactivée par défaut")]
    for i, (t, s) in enumerate(cut):
        y = 52 + i * 60
        d.rect(740, y, 236, 48, "panel", "border")
        d.text(756, y + 21, t, 14, "bold", "muted", maxw=200)
        d.text(756, y + 38, s, 12, "body", "red")
        d.line([(662, min(max(y + 24, 70), 330)), (712, y + 24)], color="red", sw=1.6, dash="4 4",
               end=False)
        d.cross(724, y + 24, r=6)
    # Intelligence
    d.rect(330, 392, 330, 56, "redsoft", "red", 1.4, "6 4")
    d.text(348, 416, "CopilotKit Intelligence", 14.5, "bold", "red")
    d.text(348, 434, "encore appelé jusqu'à la fin du lot 2", 12.5, "body", "ink")
    d.line([(495, 352), (495, 388)], color="red", sw=1.6, dash="4 4")
    return d


# =================================================================================================
# Diagrammes de séquence
# =================================================================================================
class Seq:
    def __init__(self, d: Diagram, actors, top=24, bottom=None):
        self.d, self.actors = d, actors
        self.x = {k: x for k, x, _, _ in actors}
        self.top, self.bottom = top, bottom or d.h - 20
        for k, x, name, kind in actors:
            w = max(150, measure(name, 14, "bold") + 32)
            style = {"solid": ("solid", "solidline", "onsolid"), "state": ("card", "blue", "blue"),
                     "card": ("card", "blue", "ink")}[kind]
            d.line([(x, top + 44), (x, self.bottom)], color="blueline", sw=1.2, dash="4 5", end=False)
            d.rect(x - w / 2, top, w, 44, style[0], style[1], 1.6, "6 4" if kind == "state" else None)
            d.text(x, top + 27, name, 14, "bold", style[2], anchor="middle")

    def msg(self, a, b, y, s, color="blue", dash=None, sw=1.6):
        xa, xb = self.x[a], self.x[b]
        sgn = 1 if xb > xa else -1
        self.d.line([(xa + 4 * sgn, y), (xb - 3 * sgn, y)], color=color, dash=dash, sw=sw)
        mid = (xa + xb) / 2
        self.d.label(mid, y - 8, s, anchor="middle", size=12.5, fill="ink")

    def note(self, a, y, s, kind="green"):
        x = self.x[a]
        w = measure(s, 12.5, "body") + 40
        fill, stroke, col = {"green": ("greensoft", "green", "green"),
                             "red": ("redsoft", "red", "red"),
                             "blue": ("bluesoft", "blue", "blue")}[kind]
        self.d.rect(x - 10, y - 16, w, 26, fill, stroke, 1.2)
        if kind == "green":
            self.d.check(x + 6, y - 3, color=col)
        elif kind == "red":
            self.d.cross(x + 6, y - 3, color=col, r=5)
        else:
            self.d.dot(x + 6, y - 3, color=col)
        self.d.text(x + 20, y + 1.5, s, 12.5, "body", "ink")


def proconnect() -> Diagram:
    d = Diagram("proconnect", 1000, 610, "Escouade : connexion par ProConnect",
                "L'agent clique sur ProConnect. Escouade envoie une demande d'authentification avec PKCE "
                "et nonce. ProConnect redirige vers le fournisseur d'identité du ministère, puis renvoie "
                "un code. Escouade l'échange contre les jetons, vérifie l'id_token, lit le UserInfo, "
                "vérifie sa signature et ouvre la session.")
    s = Seq(d, [("A", 110, "Agent public", "card"), ("E", 370, "Escouade", "solid"),
                ("P", 630, "ProConnect", "state"), ("F", 880, "Identité du ministère", "card")])
    y = 104
    rows = [
        ("A", "E", "Clic sur « S'identifier avec ProConnect »"),
        ("E", "P", "Demande d'authentification · PKCE, nonce"),
        ("P", "A", "Saisie de l'adresse professionnelle"),
        ("P", "F", "Redirection vers le portail du ministère"),
        ("F", "P", "Agent authentifié"),
        ("P", "E", "Code d'autorisation"),
        ("E", "P", "Échange du code contre les jetons"),
        ("E", None, "Vérifie l'id_token : signature, émetteur, audience, nonce"),
        ("E", "P", "Lecture du UserInfo"),
        ("P", "E", "JWT signé : courriel, nom, SIRET"),
        ("E", None, "Vérifie la signature du UserInfo"),
        ("E", "A", "Session ouverte"),
    ]
    for a, b, t in rows:
        if b is None:
            s.note(a, y, t)
        elif (a, b) == ("E", "A"):
            s.msg(a, b, y, t, color="green", sw=2)
        else:
            s.msg(a, b, y, t)
        y += 40
    return d


def validation_seq() -> Diagram:
    d = Diagram("validation-sequence", 1000, 790, "Escouade : une tâche avec validation",
                "L'agent demande une tâche. Le collègue IA lit le courrier et rédige un projet dans Docs : "
                "chaque action est autorisée par une règle et inscrite au registre. Pour l'envoi au "
                "cabinet, action sensible, Escouade affiche une carte de validation. Si l'agent autorise, "
                "l'envoi est exécuté et inscrit ; s'il refuse, le refus est inscrit et le collègue IA en "
                "est informé.")
    s = Seq(d, [("A", 110, "Agent public", "card"), ("E", 370, "Escouade", "solid"),
                ("C", 630, "Collègue IA", "card"), ("R", 880, "Registre d'audit", "card")],
            bottom=760)
    y = 104
    s.msg("A", "E", y, "« Prépare la réponse au courrier du maire »"); y += 40
    s.msg("E", "C", y, "Tâche"); y += 40
    s.msg("C", "E", y, "Lire le courrier"); y += 40
    s.note("E", y, "Règle : autorisé"); y += 34
    s.msg("E", "R", y, "Action inscrite", color="muted"); y += 40
    s.msg("C", "E", y, "Rédiger le projet dans Docs"); y += 40
    s.note("E", y, "Règle : autorisé"); y += 34
    s.msg("E", "R", y, "Action inscrite", color="muted"); y += 40
    s.msg("C", "E", y, "Envoyer au cabinet"); y += 40
    s.note("E", y, "Action sensible : validation requise", kind="blue"); y += 36
    s.msg("E", "A", y, "Carte de validation"); y += 28
    # Alternative
    top = y
    d.rect(40, top, 920, 270, None, "blue", 1.2)
    lw = measure("SI L'AGENT AUTORISE", 11, "bold", 1) + 24
    d.rect(40, top, lw, 24, "solid", "solidline")
    d.text(52, top + 17, "SI L'AGENT AUTORISE", 11, "bold", "onsolid", ls=1)
    y = top + 52
    s.msg("A", "E", y, "Autoriser", color="green", sw=2); y += 40
    s.msg("E", "R", y, "Envoi exécuté et inscrit, validé par l'agent", color="green"); y += 26
    d.line([(40, y), (960, y)], color="blue", dash="5 4", sw=1.2, end=False)
    d.rect(40, y, measure("S'IL REFUSE", 11, "bold", 1) + 24, 24, "redsoft", "red", 1)
    d.text(52, y + 17, "S'IL REFUSE", 11, "bold", "red", ls=1)
    y += 48
    s.msg("A", "E", y, "Refuser", color="red", sw=2); y += 40
    s.msg("E", "R", y, "Refus inscrit", color="red"); y += 40
    s.msg("E", "C", y, "« L'agent a dit non »", color="red")
    return d


def routines_seq() -> Diagram:
    d = Diagram("routines", 1000, 380, "Escouade : une routine",
                "Le planificateur transmet au serveur les routines arrivées à échéance, avec son secret. "
                "Le serveur exécute le tour avec les droits du créateur de la routine, marqué "
                "initiator = routine. Les actions du collègue IA restent soumises aux règles et aux "
                "validations. La réponse est publiée dans la conversation. Dix échecs de suite "
                "désactivent la routine.")
    s = Seq(d, [("W", 110, "Planificateur", "card"), ("S", 370, "Serveur Escouade", "solid"),
                ("C", 630, "Collègue IA", "card"), ("V", 880, "Conversation", "card")], bottom=290)
    y = 104
    s.msg("W", "S", y, "Routines échues · WORKER_SHARED_SECRET"); y += 40
    s.note("S", y, "Droits du créateur de la routine", kind="blue"); y += 36
    s.msg("S", "C", y, "Tour · initiator = routine"); y += 40
    s.msg("C", "S", y, "Actions, soumises aux règles et validations"); y += 40
    s.msg("S", "V", y, "Réponse publiée", color="green", sw=2); y += 40
    d.rect(40, y, 920, 44, "redsoft", "red", 1.2)
    d.cross(62, y + 22, r=6)
    d.text(80, y + 27, "Dix échecs de suite : la routine est désactivée et l'agent en est informé.",
           13.5, "body", "ink")
    return d


# =================================================================================================
# 6. Déploiement
# =================================================================================================
def deploiement() -> Diagram:
    d = Diagram("deploiement", 1000, 410, "Escouade : formes de déploiement",
                "Un conteneur : application et API sur le port 3001, Chromium non publié, PostgreSQL "
                "facultatif ; les routines et le nettoyage demandent un ordonnanceur externe. "
                "Kubernetes avec le chart Helm : API en plusieurs réplicas, un superviseur qui crée un "
                "poste par personne, PostgreSQL, CronJobs pour les routines, NetworkPolicy.")
    for x, cap, sub in [(24, "Un conteneur", "essai, petite équipe"),
                        (512, "Kubernetes · chart Helm", "production")]:
        d.rect(x, 24, 464, 366, "bluesoft", "blue", 1.2, "7 5")
        d.caps(x + 20, 54, cap)
        d.text(x + 444, 54, sub, 12.5, "body", "muted", anchor="end")
    d.box(44, 74, 424, 84, "Application et API", ["port 3001 · seul port publié"], kind="solid",
          tsize=16)
    d.box(44, 176, 204, 84, "Chromium", ["port 4100", "non publié"], kind="card", tsize=14.5)
    d.box(264, 176, 204, 84, "PostgreSQL", ["facultatif", "EMBEDDED_POSTGRES=on"], kind="card",
          tsize=14.5)
    d.line([(146, 158), (146, 172)], end=True)
    d.line([(366, 158), (366, 172)], end=True)
    d.box(44, 278, 424, 90, "À prévoir hors du conteneur", ["ordonnanceur des routines",
                                                            "nettoyage des pièces jointes"],
          kind="off", tsize=14, lsize=12)
    # Kubernetes
    d.box(532, 74, 424, 84, "API · plusieurs réplicas", ["l'état partagé est dans PostgreSQL"],
          kind="solid", tsize=16)
    d.box(532, 176, 204, 84, "Superviseur", ["un poste par personne", "sous gVisor"],
          kind="card", tsize=14.5)
    d.box(752, 176, 204, 84, "PostgreSQL", ["base gérée", "avec pgvector"], kind="card", tsize=14.5)
    d.line([(634, 158), (634, 172)])
    d.line([(854, 158), (854, 172)])
    d.box(532, 278, 204, 90, "CronJobs", ["routines · pièces jointes"], kind="soft", tsize=14,
          lsize=12)
    d.box(752, 278, 204, 90, "NetworkPolicy", ["bloque les sorties brutes"], kind="soft", tsize=14,
          lsize=12)
    return d


# =================================================================================================
def font_css() -> str:
    try:
        from fontTools import subset
        from fontTools.ttLib import TTFont
    except Exception:
        return ""
    if not os.path.exists(TITLE_TTF):
        return ""
    font = TTFont(TITLE_TTF)
    options = subset.Options()
    options.flavor = "woff"
    options.layout_features = ["kern", "liga"]
    sub = subset.Subsetter(options)
    sub.populate(text="".join(sorted(TITLE_CHARS)))
    sub.subset(font)
    buf = io.BytesIO()
    font.flavor = "woff"
    font.save(buf)
    data = base64.b64encode(buf.getvalue()).decode()
    return ("@font-face{font-family:EscouadeTitre;"
            f"src:url(data:font/woff;base64,{data}) format('woff');}}")


def main() -> int:
    diagrams = [vue_ensemble(), passerelle(), decision(), validation(), flux(), proconnect(),
                validation_seq(), routines_seq(), deploiement()]
    if PROBLEMS:
        print("\n".join(PROBLEMS), file=sys.stderr)
        return 1
    os.makedirs(OUT, exist_ok=True)
    css = font_css()
    for dg in diagrams:
        for theme in ("light", "dark"):
            path = os.path.join(OUT, f"{dg.name}-{'clair' if theme == 'light' else 'sombre'}.svg")
            with open(path, "w", encoding="utf-8") as f:
                f.write(dg.svg(theme, css))
    print(f"{len(diagrams) * 2} schémas écrits dans docs/assets/")
    return 0


if __name__ == "__main__":
    sys.exit(main())
