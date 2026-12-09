<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 28 · Des collègues IA vivants dans la barre de gauche

Statut : proposée. Écrite le 9 décembre 2026
([#862](https://github.com/wevalue-consulting/escouade/issues/862)) à la demande de Yacine,
mainteneur : animer les têtes des collègues IA de la barre de gauche, « un peu comme sur le site »,
« qu'on les sente vivants », avec le petit mouvement « en 3D » des têtes du site. Les faits sur le
code sont relevés sur `main` au commit `0247fab4`. Les numéros de ligne renvoient à ce commit.

Révision du 9 décembre 2026 ([#865](https://github.com/wevalue-consulting/escouade/issues/865)),
décision de Yacine le même jour : les têtes bougent d'elles-mêmes quand leur collègue IA travaille
ou attend une validation, **pas au repos**. La vie au repos de la première version est écartée. La
décision de Félix dans la spec 07, « au repos, rien ne bouge », tient. La partie 2 nuance en revanche
l'arbitrage du pilotage après la revue de la PR 545 (`07-visuels.md:273-274`), qui ne laissait
bouger pendant le travail que la tête de l'en-tête : des rappels espacés, une tête à la fois, pas une
boucle. La session de pilotage peut le revoir.

Dans la barre de gauche, une tête n'est jamais « réfléchit » : la ligne ne passe pas ce signal à
`useColleagueState` (`colleague-row.tsx:79-82`), et une tête qui travaille y est « au travail ».

Palier : C, ce que les agents et les Valuers voient chaque jour (proposé). Étape : v1 (proposée),
pour les deux parties. Lot : hors lot.

Mots de cette spec :

- **Tête** : le dessin d'un collègue IA, direction « Regard » (spec 07, révision du 7 décembre ;
  `app/src/components/agents/colleague-face.tsx`). Une pastille à deux yeux, une teinte, une
  silhouette.
- **Pose** : où regardent les yeux selon l'état (repos, réfléchit, au travail, attend, a fini).
  Une position, pas un mouvement : elle reste sous « mouvement réduit ».
- **Geste** : un mouvement court qui ne change ni la pose ni le marqueur, et revient à la pose :
  un clin, un tour de tête, un hochement, un rappel (§8). Moins de 1,5 s.
- **Réaction** : un geste, ou deux à la suite, déclenché par quelque chose qui arrive (la personne
  survole une ligne, un message arrive, l'état change). Moins de 2,5 s.
- **Rappel** : un geste qui vient de lui-même, sans rien qui arrive, joué par une tête dont le
  collègue IA travaille ou attend une validation. Jamais au repos.
- **Métronome** : l'unique minuteur de la barre de gauche qui décide quelle tête fait un rappel, et
  quand.

## Pourquoi

Le site montre des têtes qui bougent : au chargement, chacune joue le mouvement de son état, et
toutes clignent quand on survole leur ligne (`escouade-site`, `public/escouade.css:158-169`). Dans
l'application, la barre de gauche est le seul endroit où l'agent voit tous ses collègues IA à la
fois, toute la journée. Elle est aussi l'endroit où ils paraissent le plus figés :

- au repos, rien ne bouge. C'est une décision de la révision « Regard » (spec 07,
  `docs/produit/07-visuels.md:263`) : avant, la tête clignait sans fin, et Félix l'a retiré. Cette
  spec la garde : au repos, une tête ne réagit qu'à ce qui arrive (partie 1) ;
- une animation d'état s'arrête au bout de 5 s au plus, puis la tête garde sa pose et son
  marqueur (`app/src/theme.css:396-408`). Un collègue IA qui travaille dix minutes paraît figé
  pendant neuf minutes cinquante-cinq ;
- le clin au survol ne se déclenche qu'au survol de la tête elle-même, 32 pixels, pas de la ligne
  entière (`app/src/theme.css:486`). Sur le site, toute la ligne le déclenche.

Un collègue qu'on sent vivant se lit comme un collègue, pas comme une icône : c'est le pari de
« Regard » (« tout le soin passe dans le mouvement »). La barre de gauche est l'endroit où ce soin se
voit le plus souvent.

Ce qu'on prend pour de la 3D sur le site est un effet de parallaxe : les yeux glissent sur le corps
(`cf-ponder`, `cf-scan`), alors que le corps ne bouge pas ou se tasse (`cf-hop`, `cf-boing`), sous
un dégradé éclairé en haut à gauche. L'œil lit une tête ronde qui tourne. Cette spec garde cet effet
et l'appuie (§3).

## Objectifs et non-objectifs

Objectifs :

- Les têtes de la barre de gauche réagissent à ce qui arrive : la personne qui survole ou atteint
  une ligne au clavier, un message qui arrive, un état qui change, le retour sur l'onglet (partie 1).
- Un collègue IA qui travaille longtemps ou attend une validation le rappelle par un
  geste de temps en temps, au lieu de rester figé après 5 s, sans que deux têtes bougent ensemble
  (partie 2).
- Le tour de tête « en 3D » du site, en mieux : parallaxe des yeux, corps qui se resserre, reflet
  qui glisse (§3).
- Rien de tout cela ne gêne : aucun mouvement sous `prefers-reduced-motion`, un bouton visible pour
  figer les têtes (WCAG 2.2.2, RGAA 13.8), aucun coût mesurable sur une barre de 40 lignes.

Non-objectifs :

- Faire bouger d'elle-même une tête au repos : elle ne réagit qu'à ce qui arrive (partie 1).
- Animer les têtes ailleurs que dans la barre de gauche : la conversation, les listes, le profil
  gardent leur comportement (§13).
- De nouvelles poses ou de nouveaux états. Un geste ne dit rien : l'état reste dit par la pose, le
  marqueur et le texte alternatif.
- Un vrai rendu 3D (WebGL, `perspective` CSS) : voir « Autres voies écartées ».
- Changer le dessin des têtes, leurs teintes ou leurs silhouettes.
- Un nouveau signal côté serveur. Tout ce que la barre sait déjà suffit (§4).

## Ce qui existe déjà

### La tête et ses mouvements

- `ColleagueFace` (`app/src/components/agents/colleague-face.tsx:431`) dessine la tête en SVG,
  dans un carré de 48 unités : un corps (`.cf-figure`, `.cf-body`), les yeux (`.cf-eyes`, deux
  `.cf-eye`), le sourire (`.cf-smile`), les lunettes et la mèche de Dr Éclosion (`.cf-glasses`,
  `.cf-hair`), le marqueur d'état en bas à droite.
- Les poses et les animations sont dans `app/src/theme.css:396-620`. Toute animation attend
  `@media (prefers-reduced-motion: no-preference)` (`theme.css:470`). Les animations d'état se
  jouent un nombre fini de fois, sous 5 s (`--colleague-*-loops`, `theme.css:402-408`). Seule la
  tête de l'en-tête de la conversation ouverte boucle (`[data-colleague-live]`, `theme.css:414-420`,
  posé par `conversation-avatar.tsx:58`).
- Le clin d'un changement d'état passe par l'API Web Animations, sans re-rendu ni classe retirée
  puis remise (`blink`, `colleague-face.tsx:227-246`, appelé à `colleague-face.tsx:447-451`). Il
  vérifie lui-même `prefers-reduced-motion`.
- Le clin au survol est une règle CSS sur la tête seule :
  `[data-colleague-state]:hover > .colleague-face .cf-eye` (`theme.css:485-488`).

### La barre de gauche

- Une ligne par collègue IA (`ColleagueRow`, `app/src/components/app-sidebar/colleague-row.tsx`,
  spec 15) : un lien (`colleague-row.tsx:92-116`) qui contient `ChannelItemContent`, la tête à
  32 pixels (`ChannelAvatar`, `channel-item-content.tsx:38-46`), le nom, l'heure ou « En cours », le
  point des non-lus. Les groupes ont leur propre ligne (`ChannelRow`, `channel.tsx`), avec deux têtes
  sans marqueur et un marqueur commun (`app/src/components/channels/avatar.tsx`).
- Les lignes portent `content-visibility: auto` (`colleague-row.tsx:98`, `channel.tsx:122`) : le
  navigateur ne dessine pas les lignes hors de l'écran.
- L'état d'une ligne vient du serveur (`working`, `waiting` de `GET /api/channels/colleagues`), et
  « a fini » est calculé dans le navigateur pendant 30 s (`useColleagueState`,
  `app/src/lib/agents/colleague-state.ts`). Les non-lus arrivent par le socket
  (`app/src/lib/channels/use-channel-events.ts`).

### Les préférences

- Les préférences d'une personne sont enregistrées sur son compte (`UserPreferences`,
  `shared/user-preferences.ts:28-54`) et se règlent dans Réglages, section Apparence
  (`app/src/routes/_authed/settings/index.tsx:76`).

## Ce qu'on ajoute

Deux parties, livrables séparément. Dans la partie 1, chaque réaction dure moins de 5 s et suit
quelque chose qui arrive. Dans la partie 2, les têtes au travail ou qui attendent font des rappels
d'elles-mêmes ; les têtes au repos ne bougent pas.

### Partie 1 · Des têtes qui réagissent

#### 1. Le survol et le clavier, sur toute la ligne

Quand le pointeur entre sur une ligne de collègue IA, ou que le focus clavier l'atteint, sa tête
cligne et vous regarde : les yeux reviennent au centre et grandissent un peu, à 1,08 fois leur taille,
ou gardent la leur si elle est déjà plus grande (1,16 pour une tête qui attend), en 360 ms avec le
ressort de la tête (`--colleague-spring`). Le focus tombe sur le lien, à l'intérieur du déclencheur du
menu contextuel (`colleague-row.tsx:119-120`) : la règle lit donc `:focus-within`, ou
`:has(:focus-visible)` sur la ligne, pas `:focus-visible` sur la ligne elle-même. La pose revient
quand le pointeur ou le focus repart. Le clin actuel, limité à la tête, s'étend à la ligne entière,
comme sur le site.

Une tête au travail ou qui réfléchit garde sa pose : elle cligne seulement. Elle est occupée, elle
ne lève pas les yeux de son travail.

Une tête qui a fini n'a pas d'yeux à faire cligner : ses yeux sont à l'opacité 0 et son sourire, qui
n'est pas dans le groupe des yeux, les remplace (`theme.css:463-468`). Partout dans cette spec, là où
une tête cligne ou tourne les yeux, une tête qui a fini fait un **hochement** à la place : le corps
descend d'une unité et se tasse un peu (`translateY(1px) scaleY(0.95)`, autour du bas du
corps), puis revient, en 400 ms. Une tête plate ne penche pas « vers l'avant » : un `rotate` la
pencherait sur le côté. Elle ne regarde pas la ligne survolée (§2).

#### 2. Les autres têtes regardent la ligne survolée

Quand une ligne est survolée, les têtes au repos des autres lignes tournent les yeux vers elle : vers
le bas pour les lignes au-dessus, vers le haut pour celles en dessous (2 unités sur 48). C'est une
pose, déclenchée par la personne : elle n'a pas de durée et s'arrête quand le pointeur quitte la
liste. En CSS seul, avec `:has()` sur la section (Chrome 105, Firefox 121, Safari 15.4 : dans notre
plancher, Firefox pile à son minimum) :

```css
/* Au-dessus de la ligne survolée : on regarde vers le bas. */
.colleague-line:has(~ .colleague-line:hover) .colleague-face.idle :is(.cf-eyes, .cf-glasses) {
  translate: 0 2px;
}
/* En dessous : vers le haut. */
.colleague-line:hover ~ .colleague-line .colleague-face.idle :is(.cf-eyes, .cf-glasses) {
  translate: 0 -2px;
}
```

Les lunettes de Dr Éclosion suivent ses yeux, comme dans toutes ses poses. Le nom de classe
`colleague-line` est à poser sur l'élément de plus haut niveau de chaque ligne, frères dans la
section. À vérifier : `ContextMenuTrigger` enveloppe le lien
(`colleague-row.tsx:119-120`), et une ligne peut être suivie de son message d'erreur d'épingle.

Seules les têtes au repos regardent : une tête au travail, qui attend ou qui a fini garde sa pose,
pour que l'état reste lisible.

#### 3. Le tour de tête « en 3D »

Un nouveau geste, `colleague-turn`, qui reprend la parallaxe du site et l'appuie. En 1,1 s : la tête
tourne d'un côté, tient 300 ms, revient.

- Les yeux et les lunettes glissent de 3,2 unités vers le côté (comme `colleague-scan`).
- Le corps se resserre un peu (`scaleX(0.96)`), avec l'origine du côté où la tête tourne : le bord
  qui s'éloigne paraît fuir. Ce resserrement se joue sur `.cf-body`, dont l'origine se pose sur ce
  côté ; la bascule ci-dessous se joue sur `.cf-figure`, qui le contient : un `transform` n'a qu'une
  origine, deux éléments en donnent deux.
- Un reflet, nouvelle forme `.cf-shine` (une ellipse blanche, en haut à gauche du corps), apparaît
  pendant le geste seulement : il monte de 0 à 18 % d'opacité, glisse de 2 unités dans l'autre sens
  que les yeux, et s'efface au retour. La lumière reste, la tête tourne dessous.
- La tête penche de 3 degrés vers le côté où elle regarde, autour du bas du corps (l'origine de
  `.cf-figure`, `transform-origin: 50% 92%`).
- Le marqueur ne bouge pas.

Les poses sont posées par les propriétés `translate` et `scale` (« au travail » : `translate: 0
3.4px` sur les yeux ; le regard du §2). Les gestes, eux, animent `transform`, comme les `@keyframes`
existants (`colleague-scan`, `colleague-ponder`, `colleague-hop`) : le navigateur applique `translate`
et `scale`, puis `transform`, et le geste s'ajoute ainsi à la pose sans la remplacer. Un geste qui
animerait `translate` ferait sauter les yeux au centre le temps du geste. Dans un geste, seuls
`transform` et `opacity` bougent : le travail reste au compositeur (Modern Web Guidance, guide
`motion`). Au repos, le reflet est à l'opacité 0 : le dessin des têtes ne change
pas. Sous le thème à contraste élevé (`forced-colors: active`), il ne s'affiche jamais.

Une tête qui a fini ne fait pas de tour de tête, ses yeux étant cachés : elle hoche la tête (§1).

Le tour de tête se fait à hauteur des yeux, jamais vers le haut : « lever les yeux » est la pose de
« réfléchit », un geste ne doit pas s'y confondre.

La partie 1 l'utilise pour un message qui arrive (§4). La partie 2 ne l'utilise pas : ses rappels
sont propres à chaque état (§8).

#### 4. Un message qui arrive

Quand un message d'un collègue IA arrive dans un de ses sujets qui n'est pas à l'écran (ce qui pose
le point des non-lus), sa tête fait un petit sursaut (`colleague-hop`, une fois au lieu de deux),
puis un tour de tête vers son nom : il vient de vous écrire. Environ 2 s (0,9 s, puis 1,1 s), en
même temps que le point apparaît. Une tête qui a fini sursaute puis hoche la tête : 1,3 s.

Pas de geste pour un message dans le sujet à l'écran : on le lit déjà.

#### 5. Un état qui change

Inchangé : un clin, puis l'animation de l'état, sous 5 s. Quand un collègue IA passe à « a fini »,
le clin se joue avant que ses yeux ne s'effacent, puis son rebond (`colleague-boing`, 0,68 s) : rien
de plus, ses yeux étant cachés.

#### 6. L'arrivée et le retour

- **L'arrivée.** Au premier dessin de la barre, après la connexion ou un rechargement, les têtes
  visibles clignent l'une après l'autre (une tête qui a fini hoche la tête), de haut en bas, à
  80 ms d'écart, douze au plus : la douzième part à 880 ms, et la vague finit avant 1,3 s (un
  hochement de 400 ms). C'est la vague du site (`.acts li`, `escouade-site`,
  `public/escouade.css:136-140`), sans le mouvement de la ligne.
- **Le retour.** Quand l'onglet redevient visible après au moins deux minutes caché
  (`visibilitychange`), la même vague.

#### 7. Comment c'est fait

- Les gestes d'un seul coup (clin, sursaut, tour de tête) passent par l'API Web Animations, comme
  `blink` : pas de re-rendu React, pas d'état, pas de classe retirée puis remise. Une petite
  bibliothèque de gestes à côté de `blink`, dans `colleague-face.tsx` ou un module voisin, chacun
  vérifiant `prefers-reduced-motion`. Une animation `@keyframes` de `theme.css` ne se rejoue pas par
  son nom depuis l'API : les images clés dont un geste a besoin (le sursaut de `colleague-hop`, par
  exemple) sont recopiées dans la bibliothèque, avec un test qui vérifie qu'elles restent égales.
- Les poses déclenchées par le survol (§1, §2) sont en CSS seul, dans `theme.css`, sous
  `@media (prefers-reduced-motion: no-preference)` pour leurs transitions ; la pose elle-même suit la
  règle des poses existantes.
- Un geste ne se joue pas sur une tête qui bouge déjà, geste ou animation d'état (`colleague-boing`,
  `colleague-hop`…) : quand `getAnimations()` sur sa figure (`.cf-figure`), son groupe d'yeux
  (`.cf-eyes`) ou un œil (`.cf-eye`) rend une animation en cours qui n'est pas une transition CSS
  (`CSSTransition`), il est ignoré. Les transitions de pose de 360 ms ne l'empêchent pas. Deux
  mouvements ne s'additionnent jamais. L'enchaînement d'une réaction (§4) attend la fin du premier
  geste.

### Partie 2 · Ils bougent quand ils travaillent

#### 8. Le métronome

Un seul minuteur pour toute la barre de gauche, pas un par tête : deux têtes ne bougent jamais
ensemble, et le coût ne croît pas avec le nombre de lignes.

- Il ne tourne que si au moins une tête à l'écran (un `IntersectionObserver` sur les lignes) est au
  travail ou attend une validation (§9).
- Toutes les 4 à 9 secondes (tirage uniforme), il choisit une tête parmi celles qui sont à l'écran,
  dans l'un de ces deux états, et dont le dernier rappel est assez ancien ; jamais la même deux fois
  de suite quand il y en a plusieurs. Si aucune n'est due, il attend le tour suivant.
- Il lui fait faire le rappel de son état :

  | État | Rappel | Au plus |
  |---|---|---|
  | au travail | un balayage : les yeux vont d'un côté puis de l'autre et reviennent, le corps bat deux fois la mesure (1,2 s) | une fois toutes les 20 s par tête |
  | attend une validation | un sautillement (le sursaut de `colleague-hop`, une fois, 0,9 s), sans toucher au marqueur : le « ! » ne bat qu'au changement d'état | une fois toutes les 30 s par tête |

  Une tête au repos ou qui a fini n'a pas de rappel. « A fini » dure 30 s et s'est déjà dit par son
  rebond (§5).

  Les rappels sont des gestes comme les autres : moins de 1,5 s, et ils finissent sur la pose. Ce ne
  sont pas des extraits des animations d'état, qu'on couperait en milieu de cycle et qui feraient
  sauter la tête.

- Le tirage est fait par une fonction pure qui reçoit son générateur de hasard : testable sans
  écran. Rien n'accorde deux onglets ouverts côte à côte : ils peuvent bouger en même temps, sans
  effet sur le sens.

#### 9. Quand le métronome s'arrête

- Quand aucune tête à l'écran n'est au travail ni n'attend : rien ne bouge, aucun minuteur ne
  tourne.
- Sous `prefers-reduced-motion: reduce` : il ne démarre pas.
- Quand la personne a figé les têtes (§10).
- Quand l'onglet est caché (`document.hidden`) ou que la barre de gauche est repliée ou fermée (sur
  téléphone).
- Après dix minutes sans geste de la personne (pointeur, clavier, toucher) dans la fenêtre : les
  têtes restent dans leur pose. Il repart au premier geste. Une barre qui bouge pour personne ne sert
  à rien et consomme ; un travail de fond (spec 20) peut durer des heures.

#### 10. Figer les têtes

Le métronome fait bouger du contenu de lui-même, par intervalles, plus de 5 s en tout, à côté
d'autre contenu : WCAG 2.2.2 (RGAA 13.8) demande un moyen visible de l'arrêter, et
`prefers-reduced-motion` n'en tient pas lieu (Modern Web Guidance, guide `motion`, « Provide a pause
mechanism »). Ne bouger que pendant le travail ne dispense pas du bouton : un travail dure souvent
plus de 5 s.

- Un bouton dans le titre de la section « Conversations » de la barre de gauche, à droite : une
  icône, avec un nom accessible qui dit ce qu'il fait, « Figer les têtes » ou « Animer les têtes »
  (`t("Figer les têtes", "Stop the faces moving")`, `t("Animer les têtes", "Let the faces move")`).
  Son libellé change ; il ne porte donc pas `aria-pressed`. Il s'atteint au clavier. Il reste à sa
  place même quand aucun collègue IA ne travaille : un bouton qui apparaît et disparaît se cherche.
- Le choix est enregistré sur le compte : une nouvelle préférence `faceMotion: "lively" | "still"`
  dans `UserPreferences`, réglable aussi dans Réglages, section Apparence (« Têtes des collègues IA :
  vivantes, figées »).
- Figées, les têtes ne font plus de rappel et gardent la partie 1 : les réactions durent moins de 5
  s et suivent ce qui arrive. La personne qui ne veut aucun mouvement règle « mouvement réduit »
  dans son système, qui arrête tout. Le texte du réglage le dit.
- Sous `prefers-reduced-motion: reduce`, le bouton est masqué : il n'aurait rien à figer.

Les mots du bouton et du réglage passent par le skill `openbot-copy` et le glossaire de l'interface
avant la PR.

#### 11. Les groupes

Les lignes de groupe ne changent pas : ni réaction de la partie 1, ni rappel. Leur état se dit par un
marqueur commun, pas par chaque tête (`avatar.tsx`), et à 19 pixels (`ORB_PAIR`, `avatar.tsx:104`)
un geste ne se lit pas. Le survol d'une ligne de groupe ne fait regarder personne (§2).

#### 12. Le défaut

Vivantes : décision de Yacine. Modern Web Guidance conseille d'envisager un défaut immobile
(« Default to static views ») ; ici, rien ne bouge au repos, les rappels sont espacés, et le bouton
est à portée de main.

### 13. Ce qui ne change pas

- Les poses, les marqueurs, les états, le texte alternatif (`colleagueLabel`) : un geste n'est pas
  annoncé aux lecteurs d'écran, il ne dit rien qu'ils n'aient déjà.
- Au repos, rien ne bouge de soi-même (spec 07).
- La tête de l'en-tête de la conversation ouverte, seule à boucler pendant le travail.
- Les têtes de la conversation, des listes, du profil, de l'accueil.
- Dr Éclosion : ses lunettes suivent ses yeux et sa mèche suit son corps, dans les gestes aussi.

### 14. Les documents

- Le guide : la section « La barre de gauche » de `docs/guide/agents.md` (ligne 1363) dit les
  gestes en une phrase,
  et le réglage « Têtes des collègues IA » (partie 2), dans le même commit que la fonction.
- La spec 07 : une ligne dans sa révision du 7 décembre renvoie à cette spec, pour les rappels de la
  barre de gauche, dans la PR de la partie 2.

## Autres voies écartées

- **Une vraie rotation en 3D** (`rotateY` avec `perspective` sur la tête). Le SVG ne prend pas la
  perspective sur ses éléments internes ; sur la tête entière, la rotation emporterait le marqueur,
  aplatirait la pastille en ovale au bord, et brouillerait une tête de 32 pixels. La parallaxe donne
  la même lecture pour un coût nul.
- **Une vie au repos** (première version de cette spec) : une tête au repos qui cligne, jette un
  coup d'œil ou tourne la tête toutes les quelques secondes. Écartée par Yacine le 9 décembre 2026 :
  les têtes bougent quand elles travaillent, pas au repos, comme le veut la spec 07.
- **WebGL ou une bibliothèque d'animation** (Lottie, Rive). Une dépendance, un poids, et un rendu
  qui ne prend pas les jetons de teinte ni le thème DSFR. Les têtes sont du SVG et du CSS ; elles le
  restent.
- **Un minuteur par tête**, avec un intervalle tiré de sa graine. Plus simple à écrire, mais deux
  têtes finissent par bouger ensemble, et quarante minuteurs pour quarante lignes.
- **Des animations CSS infinies avec de longs repos** (un clin à 97 % d'un cycle de 11 s, une durée
  par tête). Sans JavaScript, mais impossible à arrêter quand la personne est partie, et les têtes se
  synchronisent à l'ouverture.
- **Les yeux qui suivent le pointeur partout dans la barre.** Très vivant, mais un écouteur
  `pointermove` et un calcul de position par tête, à chaque image ; et quarante têtes qui fixent le
  pointeur mettent mal à l'aise. Le regard vers la ligne survolée (§2) en garde l'idée en CSS seul.
- **Laisser boucler l'animation d'état dans la barre pendant tout le travail.** Écarté par
  l'arbitrage du pilotage après la revue de la PR 545 (spec 07, `07-visuels.md:273-274`) : seule la
  tête de l'en-tête boucle. Plusieurs têtes qui bougent sans fin dans la marge distrairaient de la
  conversation. Le rappel du §8 en garde l'information, une tête à la fois.
- **Animer aussi les têtes de la conversation.** Elles sont à côté du texte qu'on lit. Hors de cette
  spec.

## Risques et mesures

| Risque | Mesure |
|---|---|
| La barre distrait pendant que la personne lit ou écrit. | Rien au repos ; une seule tête à la fois, au plus toutes les 4 s, chacune au plus toutes les 20 ou 30 s, des gestes de moins de 1,5 s ; le bouton « Figer les têtes » ; l'arrêt après dix minutes sans geste. |
| Un geste se lit comme un état (un collègue IA qui « réfléchit »). | Aucun geste ne lève les yeux ; aucun ne touche au marqueur ; un geste revient toujours à la pose. |
| Un auditeur RGAA juge le bouton insuffisant. | Le bouton est visible, nommé, au clavier, à côté du contenu qui bouge (critère 13.8). Les réactions de la partie 1 restent sous 5 s et suivent ce qui arrive. |
| Le coût : batterie, image saccadée sur un poste lent. | Un minuteur, des animations au compositeur (`transform`, `opacity`), les lignes hors de l'écran ignorées, l'arrêt onglet caché. Mesure : profil Chrome d'une barre de 40 lignes pendant 2 minutes, aucune tâche longue (plus de 50 ms) due aux têtes. |
| Deux onglets côte à côte bougent en même temps. | Accepté : le tirage est propre à chaque onglet, rien ne les accorde, et deux gestes ensemble ne disent rien de faux. |
| Un clin lu comme un clignotement dangereux (WCAG 2.3.1). | Un clin couvre une très petite surface, une fois : loin des trois éclairs par seconde. |
| `:has()` et les lignes qui ne sont pas sœurs (§2). | Vérifié dans la PR de la partie 1 ; sinon, la classe se pose sur l'enveloppe qui l'est. |

## Questions ouvertes

1. Où mettre le bouton « Figer les têtes » : dans le titre de la section « Conversations » (proposé),
   ou en bas de la barre, à côté du compte ?
2. Le regard vers la ligne survolée (§2) : charmant ou agité ? À juger dans la PR de la partie 1,
   captures animées à l'appui ; il se retire sans toucher au reste.

## Terminé quand

Partie 1 :

- Survoler une ligne de collègue IA, ou l'atteindre au clavier, fait cligner sa tête, qui vous
  regarde, ou hocher la tête d'un collègue IA qui a fini ; les têtes au repos des autres lignes
  regardent vers elle (si la question 2 le garde).
- Un message qui arrive dans un sujet qui n'est pas à l'écran fait sursauter la tête de son collègue
  IA et la tourne vers son nom (une tête qui a fini sursaute puis hoche la tête) ; « a fini » se joue
  comme aujourd'hui, un clin puis son rebond (§5).
- Au premier dessin de la barre et au retour sur l'onglet après deux minutes, une vague de clins ou
  de hochements parcourt les têtes visibles, en moins de 1,3 s.
- Sous `prefers-reduced-motion: reduce`, aucun de ces gestes ne se joue : `getAnimations()` sur les
  têtes de la barre rend une liste vide, et un test du navigateur réel le vérifie.
- Chaque geste dure moins de 1,5 s et revient à la pose, chaque réaction moins de 2,5 s : un test lit
  la durée de chaque geste de la bibliothèque et de chaque enchaînement.

Partie 2 :

- Une tête au repos ou qui a fini ne fait aucun rappel, et le métronome ne tourne pas quand aucune
  tête à l'écran n'est au travail ni n'attend.
- Le métronome passe toutes les 4 à 9 s ; à chaque passage, il fait jouer au plus une tête parmi
  celles qui sont dues, jamais deux têtes ensemble, jamais la même deux fois de suite quand il y en a
  plusieurs : testé sur sa fonction pure.
- Une tête au travail rappelle son état au plus une fois toutes les 20 s, une tête
  qui attend au plus une fois toutes les 30 s, et aucun rappel ne touche au marqueur.
- Le métronome s'arrête onglet caché, barre fermée, têtes figées, après dix minutes sans geste de la
  personne, et ne démarre pas sous « mouvement réduit » : un test par cas.
- Le bouton « Figer les têtes » est visible, s'atteint au clavier, dit ce qu'il fait, et son choix
  survit à un rechargement et à un autre appareil (préférence du compte, testée côté serveur).
- Le profil d'une barre de 40 lignes pendant 2 minutes ne montre aucune tâche longue due aux têtes.
- Le guide le dit (§14).

## Découpage en issues

1. **Têtes vivantes, partie 1 : elles réagissent** (survol et clavier sur toute la ligne, regard vers
   la ligne survolée, message qui arrive, « a fini », vague d'arrivée et de retour, tour de tête et
   reflet, bibliothèque de gestes). Palier C, v1. Ne dépend de rien.
2. **Têtes vivantes, partie 2 : elles bougent quand elles travaillent** (métronome, rappels du
   travail et de l'attente, arrêts, bouton et préférence `faceMotion`). Palier C, v1.
   Ne dépend que de la bibliothèque de gestes de l'issue 1.
