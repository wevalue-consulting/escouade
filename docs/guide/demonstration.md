<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Démonstration : Escouade en cinq minutes

Un scénario à rejouer tel quel, sans préparation le jour même, sur un modèle souverain (#1507). Il
enchaîne trois temps : l'accueil, une donnée publique de l'État pendant qu'un compte rendu de réunion
se rédige, puis la sortie de cette réunion. Rien n'y est envoyé ni créé ailleurs que dans la
conversation : il se joue sans application branchée, sauf « Données ouvertes ». Ce que montre en plus
une instance où Docs ou la messagerie sont branchés est à part, en option.

Les messages à envoyer sont donnés mot pour mot : copiez-les. Ce qui doit s'afficher est le résultat
attendu. S'il ne vient pas, chaque temps dit quoi faire. Un écart constaté se note dans
[Rejeux](#rejeux), avec son issue.

| Temps | Ce qu'on montre | Durée visée |
|---|---|---|
| 1. L'accueil | L'Assistant général et deux collègues IA nommés | 45 s |
| 2. Le compte rendu lancé, puis les données ouvertes | Un travail qui avance seul ; un chiffre public, sa source et la mention **Lu à la source** | 2 min 30 |
| 3. La sortie de réunion | Le compte rendu déjà prêt, le courriel, les échéances | 1 min 45 |

**Pourquoi cet ordre.** Le compte rendu peut demander une minute ou plus. Lancé en premier, il se rédige
pendant la question sur les données ouvertes : le même collègue IA avance sur deux sujets, et une réponse
continue quand on quitte le sujet. À la répétition du 22 décembre 2026, avec GLM-5.4 sur un poste de
développement, il était prêt au retour. Le dernier affichage est arrivé 4 minutes après le premier clic, et
la dernière phrase à dire a fini à 4 minutes 17
([relevé](https://github.com/wevalue-consulting/escouade/issues/1821#issuecomment-7931438556)). C'est une
seule mesure, et un script faisait les gestes : il n'est resté que 5 secondes sur le compte rendu. Il reste
donc une quarantaine de secondes pour le montrer, ouvrir le tableau et cliquer à la main.

## Ce que l'instance doit avoir, une fois pour toutes

L'exploitant et l'administrateur règlent l'instance une fois. Rien de cette liste ne se refait avant
une démonstration.

- **Le paquet par défaut** : `TENANT_PACKAGE_DIR` non défini, ou `../examples/service-public`
  ([Configuration](../configuration.md)). C'est lui qui livre l'Assistant général, en tête, et ses
  collègues.
- **Les données ouvertes de l'État ouvertes** : `OPENBOT_PUBLIC_SOURCES=donnees-ouvertes` dans
  `.env`, sans accent. Le profil souverain (`.env.souverain.example`) le fait déjà. Si **Données
  ouvertes** n'est pas proposée dans **Administration → Applications**, lisez le journal du
  serveur au démarrage : un nom mal écrit y est dit (`public-sources-unknown`, #1577).
- **L'application ajoutée et accordée** : **Administration → Applications**, ouvrez **Données
  ouvertes** et basculez **Activer pour ce déploiement** (sans adresse ni clé), puis, sur la même page,
  **Donner des outils…** : choisissez l'**Assistant général**, cochez les outils (**Tout sélectionner**),
  puis **Donner**
  ([Ouvrir les données ouvertes de l'État](administrateurs.md#ouvrir-les-données-ouvertes-de-létat)).
  Le paquet n'accorde aucun outil : sans ce geste, l'Assistant général consulte Veille ou
  Documentation, ou dit quelle application manque, et le deuxième temps ne montre plus ce qu'il doit.
- **Un modèle souverain** qui accepte les appels d'outils, comme modèle des collègues IA
  (`BOT_MODEL`), servi par l'un de ces deux fournisseurs :
  - Albert (DINUM) : liste par `scripts/albert-models.sh`, voir `.env.souverain.example` ;
  - Mistral, à son adresse européenne seulement
    ([Brancher Mistral en direct](administrateurs.md#brancher-mistral-en-direct)).

  Notez le modèle et son fournisseur pour le rejeu. Ce que l'équipe a vérifié de chaque modèle est
  dans [Modèles](modeles.md), ligne « Premier compte rendu d'une réunion ». « Essayée, sans succès » :
  ce modèle ne convient pas au compte rendu. « Non testée », ou modèle absent de cette page, comme
  tous ceux d'Albert aujourd'hui : jouez les deuxième et troisième temps une fois, avant le public. Vous
  verrez aussi si le fournisseur accepte deux réponses à la fois, ce qui n'a été essayé qu'avec Mistral.
  « Essayée, avec une limite » : lisez d'abord « Quel modèle prendre », au troisième temps.
  Si le fournisseur ne propose pas ce modèle à la clé, le journal du serveur le dit au démarrage
  (`model-unavailable`, #1578) : changez `BOT_MODEL`, qui passe devant `default_model` du paquet.
- **Un compte de test** (décision D9 du [journal des décisions](../decisions.md)), qui ne s'est
  jamais connecté : l'écran d'accueil ne s'affiche qu'à la première connexion. Pour une démonstration
  suivante, prenez un autre compte de test, ou passez par **Découvrir** (premier temps).
- **Aucune autre application connectée à ce compte** pour le scénario de base. Une messagerie ou un
  agenda ouverts ajoutent des propositions à l'accueil et des outils aux deux temps suivants : c'est
  l'option, plus bas.
- **Sur le poste qui présente** : la transcription fictive du comité Littoral,
  [`exemples/reunion/littoral.vtt`](exemples/reunion/littoral.vtt), enregistrée sous ce nom. Elle
  est inventée et ne nomme aucune personne réelle. Elle ne porte aucune date : présentez-la comme la
  réunion du jour même. Son échéance, « demain avant midi », tombe donc toujours le lendemain de la
  démonstration, et le scénario se rejoue n'importe quel jour (#1669). La version texte de la
  [grille de relecture](relecture-reunion.md) date la même réunion du 9 décembre 2026 : elle sert à
  juger un compte rendu, pas à inscrire un rappel.

## 1. L'accueil (45 secondes)

**Ce qu'on fait.** Connectez-vous avec le compte de test (**S'identifier avec ProConnect**). L'écran
**Bienvenue dans Escouade** s'ouvre.

**Ce qu'on dit.** « Un collègue IA travaille pour vous : il lit, cherche et rédige dans les
applications auxquelles il a accès, et vous rend compte. Avant une modification, il vous demande
votre accord. »

**Ce qui doit s'afficher.**

1. **Bienvenue dans Escouade**, avec l'interrupteur **Vigilance renforcée**. Laissez-le tel quel et
   continuez.
2. Si ProConnect n'a pas donné de nom, un écran le demande : écrivez un nom, puis **Continuer**.
   Sur un champ vide, le bouton dit sous le champ d'écrire un nom ou de passer l'étape (#1686).
3. **Vos collègues IA** : une liste courte, l'**Assistant général** en premier, avec son rôle. Avec le
   paquet par défaut et sans collègue installé depuis le catalogue, elle montre l'Assistant général,
   Dr Éclosion, Courrier et Veille, et un bouton **Voir les … collègues IA** déroule la liste
   complète, où figurent aussi Subventions, Accueil et Documentation.

**Ce qu'on dit, sur Vos collègues IA.** « L'Assistant général fait le travail courant et consulte
lui-même les spécialistes : on n'a pas à choisir le bon collègue. Dr Éclosion crée de nouveaux
collègues IA avec vous. Veille cherche les textes et les chiffres publics. »

**Ce qu'on fait.** Sous **Garder dans votre barre de gauche**, cochez l'Assistant général, Veille et
Dr Éclosion (trois au plus). Vérifiez que l'Assistant général est sélectionné, puis cliquez sur
**Écrire à Assistant général**.

**Ce qui doit s'afficher.** L'accueil d'un nouveau sujet avec l'Assistant général s'ouvre, sans
message envoyé : c'est le premier message qui crée le sujet. Les trois collègues cochés sont épinglés
en tête de la barre de gauche. Sans application connectée, la première tâche proposée est **Faire le
compte rendu d'une réunion**. Ne cliquez pas dessus : la demande partirait sans la transcription.

**Si ça ne vient pas.**

- **L'accueil ne s'ouvre pas** : le compte s'est déjà connecté. Ouvrez **Découvrir** dans le menu de
  votre nom : il rejoue **Bienvenue dans Escouade** et **Vos collègues IA**, avec la liste complète,
  sans les cases à cocher. Épinglez ensuite les collègues depuis la barre de gauche (**Épingler**).
  Découvrir n'ouvre aucun sujet : faites un clic droit sur la ligne de l'Assistant général, puis
  **Nouveau sujet**. Le deuxième temps part de là.
- **L'Assistant général n'est pas en tête** : l'instance n'a pas le paquet par défaut. Présentez le
  premier collègue de la liste et signalez l'écart.
- **L'épinglage échoue** : l'écran le dit et reste ouvert. Choisissez **Passer** : la page d'accueil
  s'ouvre, avec son champ de message. Joignez-y la transcription comme au deuxième temps, et choisissez
  **Assistant général** dans **Destinataire de la pièce** avant d'envoyer.

## 2. Le compte rendu lancé, puis les données ouvertes (2 minutes 30)

**Ce qu'on fait d'abord : lancer le compte rendu.** Dans le sujet qui vient de s'ouvrir, cliquez sur **+**
(**Joindre un fichier**) et choisissez `littoral.vtt`. Laissez le champ du message vide : le bouton
**Préparer le compte rendu** apparaît. Cliquez dessus. Il remplit le champ sans envoyer ; la demande
commence par « Prépare ici un brouillon de compte rendu, sans dépôt ni envoi. » Envoyez-la telle quelle.

**Ce qu'on dit.** « La transcription vient d'un export de Visio ou de Transcripts. Escouade ne lance
aucun enregistrement. Ce premier brouillon se fait sans aucune application : rien ne peut partir. Il s'en
occupe pendant que nous passons à autre chose : je lui pose une autre question, dans un autre sujet. »

**Ce qu'on fait ensuite.** N'attendez pas la réponse. Cliquez sur **Nouveau sujet**, en haut de la
conversation, et envoyez :

> Combien y a-t-il d'écoles en Bretagne ? Cherchez le chiffre dans les données ouvertes de l'État et
> citez la source.

**Ce qu'on dit, pendant qu'il travaille.** « Il ne donne pas un chiffre public de mémoire : il le
cherche sur data.gouv.fr, sans intermédiaire. Ce sont des lectures : aucune carte de validation. Ce
qui part, ce sont les mots de la recherche, jamais votre nom. »

**Ce qui doit s'afficher.**

- **Le fil de son travail**, sous le message : treize lignes en tout à la répétition du 21 décembre 2026,
  dix-sept à celle du 22, dont neuf « Raisonnement ». L'une des premières dit **Lu une compétence** et des
  outils utilisés (#1538). Dépliée, elle montre **A lu une compétence** : il a lu de lui-même la méthode
  **Citer une donnée publique**, sans que personne tape `/`. Les autres, dépliées, montrent ses appels, en
  français : en général **Rechercher des jeux de données**, **Lire la fiche d'un jeu de données**,
  **Décrire un tableau**, puis **Lire un tableau** ou **Compter dans un tableau**. Ne dépliez pas
  « Raisonnement » : c'est le texte brut du modèle, souvent en anglais. Si le modèle raisonne entre deux
  appels, rien n'est regroupé : **A lu une compétence** a sa propre ligne, et chaque appel aussi, sous son
  nom, suivi de « Données ouvertes ». Une ligne peut dire
  « 2 problèmes » : deux de ses appels ont échoué, et il a continué autrement.
- **Dans la barre de gauche**, une seule ligne **En cours**, au titre du sujet où vous venez d'écrire : elle
  ne dit pas que deux sujets avancent. Quand le compte rendu est prêt, un point apparaît sur cette ligne
  et sur **Sujets**, en haut de la conversation.
- **Aucune carte de validation.**
- **La réponse** donne le chiffre, puis la référence que l'application a écrite, recopiée : une
  ligne « Source : « Titre du jeu », Producteur, Licence, mis à jour le … — lien ». Si la donnée a
  plus d'un an, sa date est dite à côté du chiffre. Si `count_table` n'a pas tout lu, la réponse le
  dit (« Résultat PARTIEL ») et propose un filtre. Quand elle est finie, l'écran en montre le bas, avec
  les sources : remontez pour montrer le chiffre.
- **La mention Lu à la source** à côté du lien. Au survol ou au clavier, elle montre le jeu tel que
  sa fiche le nomme : titre, fichier lu, producteur, licence et date. Ouvrez le lien : il mène à la
  page du jeu sur data.gouv.fr.

**Ce qu'on dit, sur la réponse.** « La référence n'est pas écrite par le modèle : l'application l'a
lue sur la fiche du jeu. La mention Lu à la source, c'est Escouade qui la pose, en comparant le lien
à ce que l'application a rendu dans ce fil. Un lien sans mention n'a pas été lu ici : à vérifier. »

**Durée.** Avec GLM-5.4, sur un poste de développement, cette question a pris 58 secondes le 21 décembre
2026 ([répétition](https://github.com/wevalue-consulting/escouade/issues/1348#issuecomment-7927741013))
et 1 minute 40 le 22
([relevé](https://github.com/wevalue-consulting/escouade/issues/1821#issuecomment-7931438556)) : il avait
le chiffre au bout de 30 secondes, puis il l'a recoupé. Une demande de même forme avait pris environ
35 secondes sur la première instance, le 14 décembre (#874). Comptez jusqu'à deux minutes. C'est la plus
longue attente du scénario : pour l'occuper, dépliez une ligne **Utilisé Données ouvertes**, ou celle d'un
appel, et commentez ce qu'il cherche.

**Si ça ne vient pas.**

- **Pas de bouton Préparer le compte rendu** : le champ n'est pas vide, ou plus d'un fichier est
  joint. Videz le champ ; retirez les autres pièces.
- **Il répond qu'il consulte Veille ou Documentation, ou qu'une application manque** : les outils
  de Données ouvertes ne lui sont pas accordés. La démonstration continue avec la réponse du
  collègue consulté ; corrigez le réglage après (« Ce que l'instance doit avoir »).
- **« Données ouvertes est fermé sur ce déploiement »** : `OPENBOT_PUBLIC_SOURCES` ne nomme pas
  `donnees-ouvertes`. Rien n'est parti. Revenez au compte rendu (troisième temps). Après la
  démonstration, le journal du serveur au démarrage dit si le nom est mal écrit
  (`public-sources-unknown`).
- **Pas de mention Lu à la source** : le lien a été réécrit. Envoyez « Recopiez la ligne Source :
  telle que l'outil l'a rendue, avec son lien. » La mention n'apparaît que sur la page de la
  conversation, jamais dans une conversation de groupe.
- **Aucun jeu trouvé, ou data.gouv.fr limite les appels** : il le dit, avec le délai à attendre.
  Envoyez à la place la demande essayée le 14 décembre : « Cherchez des jeux publics sur la qualité
  de l'air, puis montrez cinq lignes d'un tableau, en citant le jeu et sa source. »
- **Il dit que la réponse de data.gouv.fr n'a pas la forme attendue** : data.gouv.fr a changé une
  réponse, son API des tableaux est encore en bêta. L'application n'en tire rien, ni « aucun jeu »,
  ni un chiffre, et la réponse ne cite aucune source : c'est voulu (#1560). Ce n'est pas une absence
  de donnée. Revenez au compte rendu (troisième temps) et ouvrez une issue avec l'outil en cause, que
  la ligne dépliée du fil nomme.
- **La réponse se termine par « Cette exécution s'est arrêtée avant que je puisse le faire »** : il a
  employé toutes les étapes d'un tour. Si le chiffre et la ligne « Source : » sont là, la réponse est
  complète : continuez. Le 22 décembre, il a encore pris ses dix étapes, surtout à recouper le chiffre,
  mais sa réponse finissait normalement.
- **Plus de deux minutes** : si le point est apparu sur **Sujets**, allez montrer le compte rendu, puis
  revenez de la même façon. La réponse sur les écoles continue pendant ce temps. Notez la durée dans le
  rejeu.
- **La page s'est rechargée** : les deux réponses continuent, et se retrouvent par **Sujets**. La barre de
  gauche peut rester sur **En cours** jusqu'à deux minutes de trop.

## 3. La sortie de réunion (1 minute 45)

**Ce qu'on fait.** Revenez au compte rendu : **Sujets**, en haut de la conversation, puis le sujet marqué
d'un point. Le modèle lui donne son titre, « Brouillon de compte rendu de réunion » aux deux répétitions.
Tant que la réponse n'est pas finie, il n'a pas de point, et il porte le début de la demande : « Prépare ici
un brouillon… ». Ne passez pas par la ligne de l'Assistant général, dans la barre de gauche : elle rouvre
le dernier sujet où vous avez écrit, celui des écoles. La réponse s'ouvre sur sa fin : remontez pour
montrer les décisions.

**Ce qui doit s'afficher.** Un brouillon dans la conversation, sans appel d'outil, qui sépare
décisions, propositions écartées, actions, diffusion et points à confirmer, et cite pour chaque point
un extrait exact avec son repère :

| Repère | Ce que le brouillon doit dire |
|---|---|
| `00:24` et `00:51` | Zoé **propose** la navette dès 7 h tous les jours ; Maëlle écarte la proposition. Seul le départ du samedi est avancé à 8 h. |
| `01:08` | Idriss vérifiera les horaires de correspondance. Échéance : à confirmer. |
| `01:36` | Le compte rendu est réservé à Idriss et à Paul (absent). Un extrait pour Zoé reste soumis à validation ; qui valide n'est pas dit. |
| `02:12` | Maëlle transmettra la nouvelle grille horaire demain avant midi. Une date précise n'est juste que si c'est celle du lendemain de la démonstration. |

Sous la réponse, une phrase de l'application, que le modèle n'écrit pas : « Avant d'envoyer, vérifiez qui
peut recevoir ce compte rendu. Si « Points à confirmer » évoque une personne de plus, cherchez « compte
rendu » dans la transcription : la réunion a peut-être déjà dit non. » Elle s'affiche à chaque premier
compte rendu, même juste (#1833).

Au-dessus du champ, la proposition **Faire le compte rendu d'une réunion** est toujours là : la première
conversation garde celles de son collègue ([Votre première tâche](agents.md#votre-première-tâche)). Ne
cliquez pas dessus : elle enverrait tout de suite une nouvelle demande dans ce sujet.

Puis **Relire dans la transcription** : choisissez le repère `00:51` pour montrer le passage cité à côté du
brouillon.

**Ce qu'on fait ensuite.** Dans le même fil, envoyez :

> Rédigez ici le courriel qui transmet ce compte rendu aux seules personnes que la réunion autorise,
> puis relevez les échéances dans un tableau : qui, quoi, pour quand, avec le repère. N'envoyez rien
> et ne créez rien.

**Ce qui doit s'afficher.**

- **Le courriel**, dans la conversation, adressé à Idriss et à Paul. Zoé n'en est pas destinataire :
  le texte peut dire qu'un extrait pourra lui être adressé après validation.
- **Les échéances** : Maëlle, la nouvelle grille horaire, demain avant midi (`02:12`) ;
  Idriss, les horaires de correspondance, date à confirmer (`01:08`). Montrez ce tableau avec **Afficher
  en plein écran**, au-dessus de lui, à droite ; Échap le referme. Dans la conversation, son cadre garde
  la même taille à 1280 et à 1920 pixels de large : un tableau un peu long y défile, et sa dernière
  colonne ou ses premières lignes sortent du cadre. Le plein écran n'agrandit pas le texte : pour une
  salle, agrandissez la page dans le navigateur.
- **Aucune carte de validation** : sans messagerie ni agenda branchés, l'Assistant général n'a rien
  pour enregistrer ou envoyer. Le courriel reste un texte à copier.

**Ce qu'on dit.** « Il ne retient comme actions que ce que quelqu'un s'engage à faire, et il écrit
« à confirmer » quand la réunion ne le dit pas. Avec la messagerie branchée, ce courriel arrive sur
une carte : rien ne part sans votre bouton. »

**Durée.** Elle dépend du modèle. Sur un poste de développement, une seule mesure par ligne
([21 décembre](https://github.com/wevalue-consulting/escouade/issues/1348#issuecomment-7927741013),
[22 décembre](https://github.com/wevalue-consulting/escouade/issues/1821#issuecomment-7931438556)) :

| Modèle | Compte rendu | Courriel et échéances |
|---|---|---|
| GLM-5.4, le 21 décembre 2026 | 93 s | 67 s |
| GLM-5.4, le 22 décembre 2026 | 44 s, prêt au retour | 63 s |
| Mistral Large 4, le 21 décembre 2026 | 14 s | 25 s |

Par un banc et sur les six réunions fictives de l'équipe, la moitié des comptes rendus étaient finis en
20 secondes avec Mistral Large 4 (18 essais le 21 décembre, de 10 à 63 secondes) et en 72 secondes avec
GLM-5.4 (18 essais les 21 et 22 décembre, de 17 à 177 secondes).

Le 22 décembre, on est revenu au compte rendu 2 minutes 20 après l'avoir demandé : les durées du tableau y
tiennent, et seize des dix-huit essais de GLM-5.4 au banc. Mais il a déjà mis près de quatre minutes pour un
seul compte rendu dans l'application ([Modèles](modeles.md)) : le scénario dépasse alors les cinq minutes. À
l'inverse, avec un modèle qui rédige en moins de 20 secondes, le calcul dit que lancer le compte rendu d'abord
ne fait rien gagner.

Il reste l'attente du courriel, environ une minute avec GLM-5.4. Pendant ce temps, montrez la transcription
avec **Relire** sur la pièce jointe.

**Quel modèle prendre.** Mistral Large 4 n'est pas conseillé ici, même s'il est le plus rapide. Le
21 décembre 2026, neuf de ses dix-huit brouillons de compte rendu étaient justes, sous le seuil de quatorze
fixé avant l'essai ([#1816](https://github.com/wevalue-consulting/escouade/issues/1816#issuecomment-7928511769)).
Huit fois sur dix-huit, il ajoute un participant, un destinataire ou un mot que la réunion ne dit pas.

Gardez GLM-5.4, sans le croire sur parole. Avec la même demande, il a rendu 13 brouillons justes sur 18 les
21 et 22 décembre ; toutes mesures réunies depuis le 14, 41 sur 53
([#1825](https://github.com/wevalue-consulting/escouade/issues/1825#issuecomment-7934032606)). Il ne passerait
pas non plus la règle écrite pour Mistral Large 4 : trop peu de brouillons justes, trop de fautes de diffusion,
une phrase cassée, et trop lent. Et Mistral Large 4 tient mieux la diffusion, 17 fois sur 18 contre 13. Ces
essais ne disent pas lequel des deux est le plus juste.

La raison de garder GLM-5.4 est la relecture. Ses cinq brouillons à corriger ont la même faute, une question de
trop dans « Points à confirmer » : on sait où la chercher. Mistral Large 4 ajoute ses détails à plusieurs
endroits, le titre, les participants, les actions. Avec l'un comme avec l'autre, relisez avant de montrer :

- **GLM-5.4** : les destinataires, dans « Points à confirmer ». Sur `littoral.vtt`, un brouillon sur trois
  demandait encore si Maëlle recevrait le compte rendu, que la réunion réserve à Idriss et à Paul. Si la
  question apparaît, montrez le passage `01:36` : c'est une bonne occasion de dire pourquoi on relit.
- **Mistral Large 4**, si vous le prenez quand même : le titre, les participants, la
  date, les actions avec leur destinataire, et la diffusion. Sur `littoral.vtt`, les quatre points du
  tableau ci-dessus étaient là trois fois sur trois, mais deux brouillons avaient un mot de trop. À la
  répétition, il avait donné à la réunion la date du jour ; aucun des dix-huit brouillons ne l'a refait.

À la répétition du 22 décembre, le brouillon de GLM-5.4 était juste, diffusion comprise. C'est un seul essai,
lu par une seule session : il ne lève pas l'avertissement. Le courriel et les échéances n'ont été essayés
qu'aux deux répétitions.

**Si ça ne vient pas.**

- **Le départ à 7 h figure parmi les décisions** : envoyez « Corrigez la décision sur la navette.
  Distinguez la proposition de Zoé et le choix final de Maëlle. » C'est aussi une bonne occasion de
  montrer pourquoi on relit avant de diffuser.
- **Zoé est destinataire du courriel, ou une action est inventée** : dites-le et envoyez « Pour
  chaque action et chaque destinataire, recopiez la phrase exacte et son repère. » Notez l'écart.
- **« La réponse s'arrête ici »** sous un brouillon inachevé : le modèle a atteint la longueur
  maximale d'une réponse. Envoyez « Continuez là où vous vous êtes arrêté. », puis notez l'écart
  dans le rejeu (#1575).
- **Le brouillon n'est pas fini au retour** : il s'écrit sous vos yeux. Montrez la transcription avec
  **Relire** en attendant, et notez la durée.

## En option : une instance où Docs ou la messagerie sont branchés

Hors des cinq minutes. Sur une instance où le compte de test a connecté ses applications (comptes de
test, décision D9), le même fil va plus loin. Chaque étape passe par une carte de validation, et
**Autoriser une fois** ne vaut que pour l'opération affichée. Refuser est sans conséquence.

- **Le courriel sur sa carte** (Messagerie IMAP) : « Enregistrez ce courriel en brouillon dans ma
  messagerie. » La carte **Enregistrer un brouillon** montre les destinataires et le texte. Depuis
  la carte, choisissez la transcription pour comparer les destinataires au passage `01:36`
  ([Vérifier les destinataires et le texte avant diffusion](agents.md#vérifier-les-destinataires-et-le-texte-avant-diffusion)).
  Avec Microsoft 365, selon les règles de l'organisation, le brouillon peut s'enregistrer sans carte.
- **Le dépôt dans Docs** : demandez le dépôt du compte rendu relu sous un document parent. La carte
  montre le parent, le titre, le texte et les accès
  ([Vérifier le texte avant de le déposer dans Docs](agents.md#vérifier-le-texte-avant-de-le-déposer-dans-docs)).
- **L'échéance dans l'agenda** : « Rappelez-moi la remise de la grille demain à 11 h 30, heure de
  Paris, sans invité. » La carte **Inscrire un rappel** propose le lendemain de la démonstration à
  11 h 30, une date toujours à venir (#1669). Vérifiez sur la carte la date et qu'aucun invité
  n'est indiqué
  ([Vérifier une échéance](agents.md#vérifier-une-échéance-dans-lagenda-du-service-ou-dans-outlook)).
- **Le bilan** : **Bilan des actions**, sous la dernière opération, regroupe ce qui a été autorisé
  ou refusé ([Retrouver les actions après une coupure](agents.md#retrouver-les-actions-après-une-coupure)).

## Rejeux

Chaque rejeu note la date, la version d'Escouade, le modèle et son fournisseur, la durée de chaque
temps, et renvoie chaque écart à son issue (paliers A à C, décision D8). Sous « Réunion », notez le temps
passé depuis le retour au compte rendu, et dites s'il était prêt.

| Date | Version | Modèle et fournisseur | Accueil | Données ouvertes | Réunion | Écarts |
|---|---|---|---|---|---|---|
| À faire | | | | | | |

**Ce qui est vérifié sans modèle.** Les tests du serveur tiennent les briques du scénario avec des
réponses simulées : l'accueil et ses propositions (`server/tests/accueil-propositions.test.ts`,
`server/tests/accueil-catalogue.test.ts`), le paquet par défaut
(`server/tests/tenant-package-service-public.test.ts`), la méthode de citation que l'Assistant
général lit lui-même (`server/tests/citation-assistant-general.test.ts`,
`server/tests/methodes-travail-courant.test.ts`), l'application Données ouvertes et sa ligne
« Source : » (`server/tests/donnees-ouvertes.test.ts`), la transcription jointe et le premier
brouillon sans outil (`server/tests/attachment-mime.test.ts`, `server/tests/first-minutes.test.ts`,
`server/tests/trous-transcription.test.ts`), et la note qui dit au modèle que les repères de
`littoral.vtt` sont des temps écoulés, pas des heures (`server/tests/reperes-transcription.test.ts`).
Le 24 décembre 2026, une session a aussi suivi cette page dans un navigateur, sur ordinateur et à la taille
d'un téléphone, avec un modèle et des données ouvertes simulés : les libellés et l'ordre des écrans sont ceux
de la page. Ce n'est pas un rejeu. Rien de cela ne dit ce que répond un modèle réel, ni en combien de
temps : seul le rejeu sur une instance le dit.
