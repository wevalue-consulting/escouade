// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1063) : ce que l'équipe a réellement vérifié de chaque modèle, sur Escouade, et ce
 * qu'elle n'a pas vérifié.
 *
 * Le fournisseur liste ses modèles par leur identifiant (`zai-glm-5-4`). Mistral ne donne pas de nom
 * d'affichage dans sa liste : sans ce registre, une personne choisit entre des identifiants. Le
 * registre donne, pour chaque modèle essayé, son nom propre, une ligne d'usage tirée des essais, et
 * l'état de chaque capacité, preuve à l'appui. Le sélecteur de la zone de saisie et le dialogue
 * « Modèles autorisés » de l'administration le lisent ; `docs/guide/modeles.md` en donne le détail.
 *
 * TROIS RÈGLES.
 *
 * 1. **Un identifiant exact, jamais un alias qui bouge.** `mistral-small-latest` ou `mistral-large`
 *    désignent demain un autre modèle que celui essayé : ils restent « non vérifiés ». Une forme
 *    d'une passerelle (`mistralai/mistral-large-4-0`) n'entre que si elle a été essayée elle-même.
 * 2. **Une vérification est un essai sur Escouade**, dans l'application ou par un banc qui envoie au
 *    modèle les demandes du produit, daté, sur une version nommée, avec un lien vers sa preuve
 *    publique (un commentaire d'issue ou de PR du dépôt). Ce que le fournisseur annonce
 *    n'en est pas une : c'est « non testée » tant que personne ne l'a essayé.
 * 3. **La ligne d'usage ne promet que ce que les essais montrent** : ni vitesse ni qualité sans
 *    mesure citée. Elle ne change ni le routage ni le modèle par défaut, qui restent à la
 *    configuration.
 *
 * Un modèle absent du registre n'est pas mauvais : il n'a pas été essayé ici. L'interface le dit.
 */

/** Une phrase dans les deux langues de l'interface. */
export type Texte = { fr: string; en: string };

/**
 * L'état d'une capacité pour un modèle :
 * - `verifiee` : essayée sur Escouade, et elle tient ;
 * - `limite` : essayée, elle tient avec une limite écrite à côté ;
 * - `echouee` : essayée, elle ne tient pas ;
 * - `non-testee` : personne ne l'a essayée sur Escouade, quoi qu'en dise le fournisseur ;
 * - `non-disponible` : Escouade ou le fournisseur ne l'offre pas pour ce modèle.
 *
 * « Désactivée sur l'instance » ne s'écrit pas ici : elle dépend du déploiement (un modèle que
 * l'administrateur n'autorise pas, une dictée sans clé). L'administrateur la lit dans Administration.
 */
export type EtatDeCapacite =
  | "verifiee"
  | "limite"
  | "echouee"
  | "non-testee"
  | "non-disponible";

/** Les états tels que le guide les écrit (`docs/guide/modeles.md`). */
export const NOMS_DES_ETATS: Readonly<Record<EtatDeCapacite, Texte>> = {
  verifiee: { fr: "Vérifiée", en: "Checked" },
  limite: { fr: "Essayée, avec une limite", en: "Tried, with a limit" },
  echouee: { fr: "Essayée, sans succès", en: "Tried, did not hold" },
  "non-testee": { fr: "Non testée", en: "Not tested" },
  "non-disponible": { fr: "Non disponible", en: "Not available" },
};

/** Les capacités que l'interface d'Escouade sollicite, dans l'ordre du guide. */
export const CAPACITES = [
  "reponse",
  "outils",
  "raisonnement",
  "reflexion-reglable",
  "pieces-jointes",
  "images",
  "compte-rendu",
  "aiguillage",
] as const;

export type Capacite = (typeof CAPACITES)[number];

export const NOMS_DES_CAPACITES: Readonly<Record<Capacite, Texte>> = {
  reponse: { fr: "Répondre en français", en: "Answer in French" },
  outils: {
    fr: "Utiliser les applications (appels d'outils)",
    en: "Use apps (tool calls)",
  },
  raisonnement: { fr: "Raisonner avant de répondre", en: "Reason first" },
  "reflexion-reglable": {
    fr: "Niveau de réflexion réglable",
    en: "Adjustable thinking",
  },
  "pieces-jointes": {
    fr: "Lire une pièce jointe",
    en: "Read an attachment",
  },
  images: { fr: "Lire une image", en: "Read an image" },
  "compte-rendu": {
    fr: "Premier compte rendu d'une réunion",
    en: "First draft of meeting minutes",
  },
  aiguillage: {
    fr: "Choisir le collègue IA qui répond",
    en: "Pick the Bot that answers",
  },
};

export type Verification = {
  capacite: Capacite;
  etat: EtatDeCapacite;
  /** Le jour de l'essai, `AAAA-MM-JJ`. Absent pour `non-testee`. */
  le?: string;
  /** La version d'Escouade essayée (`v0.2.28`) ou son commit. Absente pour `non-testee`. */
  version?: string;
  /** Le lien public de la preuve. Absent pour `non-testee`. */
  preuve?: string;
  /** Ce qui a été essayé, et la limite constatée s'il y en a une. */
  detail: Texte;
};

export type ModeleVerifie = {
  /** Les identifiants exacts essayés, celui du fournisseur d'abord. */
  ids: readonly string[];
  /** Le nom propre, tel que le fournisseur l'écrit. */
  nom: string;
  /** Une ligne d'usage, tirée des essais. */
  usage: Texte;
  /**
   * Les niveaux de réflexion à proposer (#1837), tels que le fournisseur les écrit (`low`, `high`…) :
   * seulement ceux que l'équipe a essayés par l'application, et qui y changent quelque chose d'utile, la
   * durée ou la justesse. Vide : le sélecteur n'en propose aucun, et le modèle garde son propre réglage.
   * Un niveau du registre que la liste du fournisseur ne donne plus n'est pas proposé non plus.
   */
  niveaux: readonly string[];
  /**
   * Vrai quand le modèle raisonne sans qu'on lui demande un niveau (#1801). Un appel court dont personne
   * ne lit la réponse lui demande alors le niveau le plus bas de la liste de son fournisseur.
   */
  raisonneSansReglage: boolean;
  verifications: readonly Verification[];
};

const DEPOT = "https://github.com/wevalue-consulting/escouade";
/** L'inventaire des essais par modèle au 14 décembre 2026 (#1063), preuve des essais du 4 décembre. */
const INVENTAIRE = `${DEPOT}/issues/1063#issuecomment-7711531547`;
const COMPTE_RENDU_GLM = `${DEPOT}/issues/1292#issuecomment-7707300370`;
const COMPTE_RENDU_DEUX_MODELES = `${DEPOT}/issues/1292#issuecomment-7705865907`;
/** La demande actuelle du bouton, les 21 et 22 décembre 2026, et toutes les mesures réunies (#1825). */
const COMPTE_RENDU_GLM_ACTUEL = `${DEPOT}/issues/1825#issuecomment-7934032606`;
const COMPTE_RENDU_LARGE = `${DEPOT}/issues/1816#issuecomment-7928511769`;
const IMAGES_JOINTES = `${DEPOT}/issues/1831#issuecomment-7934968839`;
const BUDGET_SMALL = `${DEPOT}/issues/1045#issuecomment-7644725074`;
/** Les niveaux de réflexion de Mistral, essayés par l'application, avec la règle qui les retient (#1837). */
const NIVEAUX = `${DEPOT}/issues/1837#issuecomment-7937338068`;

export const MODELES_VERIFIES: readonly ModeleVerifie[] = [
  {
    ids: ["zai-glm-5-4"],
    nom: "GLM-5.4",
    usage: {
      fr: "Essayé sur un premier compte rendu de réunion : environ un brouillon sur quatre était à corriger, souvent sur qui peut le recevoir. Essayé aussi sur un classeur et des images joints, et pour ajouter un rendez-vous à l'agenda après validation. Peut mettre plusieurs minutes à répondre.",
      en: "Tried on a first draft of meeting minutes: about one draft in four needed fixing, often about who may receive it. Also tried on an attached spreadsheet and images, and to add an appointment to the calendar after approval. Can take several minutes to answer.",
    },
    niveaux: [],
    raisonneSansReglage: true,
    verifications: [
      {
        capacite: "reponse",
        etat: "verifiee",
        le: "2026-12-14",
        version: "021f404a",
        preuve: COMPTE_RENDU_GLM,
        detail: {
          fr: "Répond en français sur des réunions fictives, toutes les citations retrouvées.",
          en: "Answers in French on fictitious meetings, every quotation found.",
        },
      },
      {
        capacite: "outils",
        etat: "verifiee",
        le: "2026-12-14",
        version: "v0.2.28",
        preuve: `${DEPOT}/issues/1270#issuecomment-7702022339`,
        detail: {
          fr: "Crée un rendez-vous après une validation, une seule fois, vérifié dans Outlook.",
          en: "Creates an appointment after one approval, once, checked in Outlook.",
        },
      },
      {
        capacite: "raisonnement",
        etat: "limite",
        le: "2026-12-14",
        version: "3457df0e",
        preuve: COMPTE_RENDU_DEUX_MODELES,
        detail: {
          fr: "Raisonne avant de répondre. Avec une consigne détaillée, il peut raisonner jusqu'au plafond du banc, 12 000 jetons, sans écrire de texte.",
          en: "Reasons before answering. With detailed instructions it can reason up to the bench's 12,000-token cap without writing any text.",
        },
      },
      {
        capacite: "reflexion-reglable",
        etat: "non-disponible",
        detail: {
          fr: "Le sélecteur n'en propose pas. La liste de Mistral donne « Faible », « Élevé » et « Maximal ». Le 22 décembre 2026, sur cinq questions courantes posées trois fois, « Faible » a répondu en 9 secondes au lieu de 51, en durée médiane, avec 9 réponses justes sur 15 contre 10. Mais deux courriels sur trois étaient à corriger, contre aucun au réglage par défaut : il n'est pas retenu. Les deux autres niveaux n'ont pas été essayés.",
          en: "The picker offers none. Mistral's list gives Low, High and Max. On 22 December 2026, on five everyday questions asked three times, Low answered in 9 seconds instead of 51, by median, with 9 right answers out of 15 against 10. But two emails out of three needed correcting, against none at the default setting: it is not kept. The other two levels were not tried.",
        },
      },
      {
        capacite: "pieces-jointes",
        etat: "limite",
        le: "2026-12-14",
        version: "9cfbfb4",
        preuve: `${DEPOT}/issues/1316#issuecomment-7704673578`,
        detail: {
          fr: "Lit un classeur joint dès sa première action, avec l'outil prévu pour cela : deux réponses justes sur deux. Un seul classeur essayé, et aucun autre outil n'était offert.",
          en: "Reads an attached spreadsheet from its first action, with the tool made for it: two right answers out of two. One spreadsheet tried, and no other tool was offered.",
        },
      },
      {
        capacite: "images",
        etat: "verifiee",
        le: "2026-12-22",
        version: "a2d4998e",
        preuve: IMAGES_JOINTES,
        detail: {
          fr: "15 réponses justes sur 15 : cinq images inventées, trois essais chacune. Lit une capture d'écran, un tableau de chiffres, un schéma et des notes manuscrites imitées, et dit qu'un numéro flou ne se lit pas. De 6 à 61 secondes.",
          en: "15 right answers out of 15: five made-up images, three tries each. Reads a screenshot, a table of figures, a diagram and imitated handwritten notes, and says that a blurred number cannot be read. From 6 to 61 seconds.",
        },
      },
      {
        capacite: "compte-rendu",
        etat: "limite",
        le: "2026-12-22",
        version: "2c2a72a8",
        preuve: COMPTE_RENDU_GLM_ACTUEL,
        detail: {
          fr: "13 brouillons justes sur 18 avec la demande actuelle du bouton, de 17 à 177 secondes. Les cinq autres demandent si une personne que la réunion n'a pas prévue doit recevoir le compte rendu ou un extrait : vérifier les destinataires avant de diffuser. Toutes mesures réunies depuis le 14 décembre 2026 : 41 sur 53.",
          en: "13 right drafts out of 18 with the button's current request, from 17 to 177 seconds. The other five ask whether someone the meeting did not plan for should receive the minutes or an extract: check the recipients before sharing. All measurements since 14 December 2026: 41 out of 53.",
        },
      },
      {
        capacite: "aiguillage",
        etat: "non-testee",
        detail: {
          fr: "Jamais essayé pour choisir le collègue IA qui répond.",
          en: "Never tried for picking the Bot that answers.",
        },
      },
    ],
  },
  {
    ids: ["mistral-small-2603"],
    nom: "Mistral Small 4",
    usage: {
      fr: "Essayé sur une liste de 20 documents à compléter, collée dans le message sans fichier. Ses comptes rendus et ses préparations de réunion sont à reprendre, et il s'est trompé en lisant un tableau en image. Sur des questions courantes, aucune réponse entièrement juste sur 15, et 5 sur 15 avec la réflexion « Élevé ».",
      en: "Tried on a list of 20 documents to complete, pasted into the message with no file. Its meeting minutes and meeting preparation need rework, and it misread a table in an image. On everyday questions, no fully right answer out of 15, and 5 out of 15 with High thinking.",
    },
    niveaux: ["high"],
    raisonneSansReglage: false,
    verifications: [
      {
        capacite: "reponse",
        etat: "verifiee",
        le: "2026-12-14",
        version: "3457df0e",
        preuve: COMPTE_RENDU_DEUX_MODELES,
        detail: {
          fr: "Répond en français, en quelques secondes sur un compte rendu.",
          en: "Answers in French, in a few seconds on meeting minutes.",
        },
      },
      {
        capacite: "outils",
        etat: "limite",
        le: "2026-12-12",
        version: "b78c03b8",
        preuve: BUDGET_SMALL,
        detail: {
          fr: "Le 4 décembre, banc en cinq étapes juste 15 fois sur 15, sur une version que le relevé ne nomme pas (inventaire de #1063). Le 12 décembre, sur une demande pour la semaine, sans niveau de réflexion, il lit des outils sans utilité et ne répond juste aucune fois sur trois.",
          en: "On 4 December, five-step bench right 15 times out of 15, on a version the record does not name (#1063 inventory). On 12 December, on a request for the week, without a thinking level, it reads tools to no use and answers right none of three times.",
        },
      },
      {
        capacite: "raisonnement",
        etat: "limite",
        le: "2026-12-12",
        version: "b78c03b8",
        preuve: BUDGET_SMALL,
        detail: {
          fr: "Au réglage par défaut, il ne raisonne pas. Il raisonne quand on choisit le niveau de réflexion « Élevé ».",
          en: "At its default setting it does not reason. It does when the High thinking level is chosen.",
        },
      },
      {
        capacite: "reflexion-reglable",
        etat: "limite",
        le: "2026-12-22",
        version: "528bd0ac",
        preuve: NIVEAUX,
        detail: {
          fr: "Le sélecteur propose « Élevé ». Sur cinq questions courantes posées trois fois : 5 réponses entièrement justes sur 15, contre aucune au réglage par défaut, en 5 secondes au lieu de 2, en durée médiane. Dix sur quinze restent à corriger. « Aucun », l'autre niveau de la liste de Mistral, revient au réglage par défaut.",
          en: "The picker offers High. On five everyday questions asked three times: 5 fully right answers out of 15, against none at the default setting, in 5 seconds instead of 2, by median. Ten out of fifteen still need correcting. None, the other level in Mistral's list, amounts to the default setting.",
        },
      },
      {
        capacite: "pieces-jointes",
        etat: "limite",
        le: "2026-12-14",
        version: "3457df0e",
        preuve: COMPTE_RENDU_DEUX_MODELES,
        detail: {
          fr: "Lit la transcription jointe, mais décale des repères horaires.",
          en: "Reads the attached transcript, but shifts timestamps.",
        },
      },
      {
        capacite: "images",
        etat: "echouee",
        le: "2026-12-22",
        version: "a2d4998e",
        preuve: IMAGES_JOINTES,
        detail: {
          fr: "6 réponses justes sur 15, sur les mêmes images que GLM-5.4. Lit le texte d'une capture d'écran, et dit qu'un numéro flou ne se lit pas. Mais, à chaque essai, il se trompe de ligne dans un tableau de chiffres, recopie un passage barré comme s'il était bon, et ajoute au schéma des explications qui n'y sont pas.",
          en: "6 right answers out of 15, on the same images as GLM-5.4. Reads the text of a screenshot, and says that a blurred number cannot be read. But on every try it picks the wrong row in a table of figures, copies a crossed-out passage as if it stood, and adds explanations the diagram does not show.",
        },
      },
      {
        capacite: "compte-rendu",
        etat: "echouee",
        le: "2026-12-14",
        version: "3457df0e",
        preuve: COMPTE_RENDU_DEUX_MODELES,
        detail: {
          fr: "Aucun brouillon juste sur six réunions fictives, avec l'une ou l'autre demande.",
          en: "No right draft on six fictitious meetings, with either request.",
        },
      },
      {
        capacite: "aiguillage",
        etat: "verifiee",
        le: "2026-12-04",
        version: "v0.2.2",
        preuve: INVENTAIRE,
        detail: {
          fr: "Six bons choix sur six, de 0,7 à 1,3 seconde. Pas remesuré depuis.",
          en: "Six right picks out of six, in 0.7 to 1.3 seconds. Not measured again since.",
        },
      },
    ],
  },
  {
    ids: ["mistral-large-4-0"],
    nom: "Mistral Large 4",
    usage: {
      fr: "Essayé sur un premier compte rendu de réunion : un brouillon sur deux était à corriger, souvent pour un détail que la réunion ne dit pas. Essayé aussi pour lire et créer dans Docs et Fichiers, et sur des images jointes : environ une réponse sur quatre était à corriger.",
      en: "Tried on a first draft of meeting minutes: one draft in two needed correcting, often for a detail the meeting does not state. Also tried for reading and creating in Docs and Fichiers, and on attached images: about one answer in four needed correcting.",
    },
    niveaux: [],
    raisonneSansReglage: true,
    verifications: [
      {
        capacite: "reponse",
        etat: "verifiee",
        le: "2026-12-04",
        version: "v0.2.1",
        preuve: INVENTAIRE,
        detail: {
          fr: "Répond en français, servi par Mistral en direct.",
          en: "Answers in French, served by Mistral directly.",
        },
      },
      {
        capacite: "outils",
        etat: "verifiee",
        le: "2026-12-04",
        version: "v0.2.1 et v0.2.2",
        preuve: INVENTAIRE,
        detail: {
          fr: "Banc en cinq étapes juste 15 fois sur 15. Une carte de validation refusée : rien n'est écrit.",
          en: "Five-step bench right 15 times out of 15. One approval card refused: nothing is written.",
        },
      },
      {
        capacite: "raisonnement",
        etat: "verifiee",
        le: "2026-12-04",
        version: "v0.2.2",
        preuve: INVENTAIRE,
        detail: {
          fr: "Raisonne à chaque question. L'affichage de son raisonnement n'a pas été revérifié depuis.",
          en: "Reasons on every question. How its reasoning shows has not been checked since.",
        },
      },
      {
        capacite: "reflexion-reglable",
        etat: "non-disponible",
        detail: {
          fr: "Le sélecteur n'en propose pas. La liste de Mistral donne « Faible », « Moyen » et « Élevé », ce dernier étant son réglage par défaut selon sa documentation. Le 22 décembre 2026, sur cinq questions courantes posées deux fois, « Faible » a répondu en 6 secondes au lieu de 12, en durée médiane, mais avec 5 réponses justes sur 10 contre 8 : il n'est pas retenu. « Moyen » n'a pas été essayé.",
          en: "The picker offers none. Mistral's list gives Low, Medium and High, the last being its default according to its documentation. On 22 December 2026, on five everyday questions asked twice, Low answered in 6 seconds instead of 12, by median, but with 5 right answers out of 10 against 8: it is not kept. Medium was not tried.",
        },
      },
      {
        capacite: "pieces-jointes",
        etat: "limite",
        le: "2026-12-21",
        version: "5aedcea6",
        preuve: COMPTE_RENDU_LARGE,
        detail: {
          fr: "Lit la transcription jointe : 184 citations sur 185 retrouvées mot pour mot, aucun repère décalé. Aucun autre type de pièce essayé.",
          en: "Reads the attached transcript: 184 quotations out of 185 found word for word, no shifted timestamp. No other kind of attachment tried.",
        },
      },
      {
        capacite: "images",
        etat: "limite",
        le: "2026-12-22",
        version: "a2d4998e",
        preuve: IMAGES_JOINTES,
        detail: {
          fr: "11 réponses justes sur 15, sur les mêmes images que GLM-5.4. Tous les chiffres sont justes. Les quatre autres réponses ont une lettre fausse dans un nom, ou un lien que le schéma ne montre pas. De 2 à 8 secondes.",
          en: "11 right answers out of 15, on the same images as GLM-5.4. Every figure is right. The other four answers have one wrong letter in a name, or a link the diagram does not show. From 2 to 8 seconds.",
        },
      },
      {
        capacite: "compte-rendu",
        etat: "limite",
        le: "2026-12-21",
        version: "5aedcea6",
        preuve: COMPTE_RENDU_LARGE,
        detail: {
          fr: "9 brouillons justes sur 18 avec la demande du bouton, de 10 à 63 secondes. Huit sur 18 disent quelque chose que la réunion ne dit pas : relire avant de diffuser. Pas conseillé pour une démonstration.",
          en: "9 right drafts out of 18 with the button's request, from 10 to 63 seconds. Eight out of 18 state something the meeting does not: review before sharing. Not advised for a demonstration.",
        },
      },
      {
        capacite: "aiguillage",
        etat: "limite",
        le: "2026-12-04",
        version: "v0.2.2",
        preuve: INVENTAIRE,
        detail: {
          fr: "Cinq bons choix, mais un délai de 10 secondes dépassé sur six : écarté pour cet usage.",
          en: "Five right picks, but the 10-second limit passed once in six: set aside for this use.",
        },
      },
    ],
  },
];

/** Le modèle du registre qui porte exactement cet identifiant, ou rien. */
export function modeleVerifie(id: string): ModeleVerifie | undefined {
  const exact = id.trim();
  return MODELES_VERIFIES.find((modele) => modele.ids.includes(exact));
}

/** Les niveaux de réflexion à proposer pour cet identifiant exact (#1837) : aucun s'il n'est pas au registre. */
export function niveauxProposes(id: string): readonly string[] {
  return modeleVerifie(id)?.niveaux ?? [];
}

/** Vrai quand cet identifiant exact raisonne sans réglage (#1801) : faux s'il n'est pas au registre. */
export function raisonneSansReglage(id: string): boolean {
  return modeleVerifie(id)?.raisonneSansReglage ?? false;
}
