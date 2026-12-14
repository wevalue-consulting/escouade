// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : les mutants des gardes de la lecture des documents et des classeurs Word, Excel et
 * OpenDocument. Un
 * mutant par garde, comme le demande l'issue (taille, temps, réseau, macro), et ceux des autres
 * bornes que le lecteur tient :
 *  - taille : le fichier trop gros est refusé avant tout processus ; une entrée qui annonce plus que
 *    la borne est refusée sur l'annonce ; une bombe est arrêtée par zlib à la borne ;
 *  - temps, mémoire, sortie : l'enfant qui ne répond pas, qui gonfle ou qui inonde est tué ;
 *  - réseau : l'enfant ferme le réseau avant de lire, et ne reçoit pas l'environnement du serveur ;
 *    une relation déclarée externe n'est jamais suivie ;
 *  - macro : seules les parties XML d'un document sont décompressées, jamais `vbaProject.bin` ;
 *  - contenu non fiable : le texte d'un document joint arrive dans l'enveloppe ; le texte masqué
 *    n'est pas lu, qu'il le soit directement ou par un style, et aux bornes de la résolution des
 *    styles le passage est tenu pour masqué ; un document chiffré est refusé ;
 *  - la voie de la personne, à l'envoi, au tour et dans `read_file`, et les refus définitifs d'un
 *    connecteur ;
 *  - le tableur : une feuille masquée lue et dite masquée, une feuille de macros ou un graphique
 *    jamais ouverts, les liens vers d'autres fichiers dits, une cellule masquée dite (ligne,
 *    colonne, format `;;;`), une cellule couverte qui ne décale rien, la note de coupe sans nom de
 *    feuille (revérifiée par le serveur) et qui ne dit jamais « tout lu » à tort ;
 *  - la suite d'un classeur (#658) : rien d'avant le départ n'est écrit (valeurs, titres, commentaires,
 *    fusions), une feuille d'avant n'est pas ouverte, une ligne répétée d'avant ne fait pas tourner la
 *    lecture, le départ et le compte des feuilles revérifiés par le serveur, la note qui dit ce qui
 *    précède le départ et comment lire la suite, et les trois connecteurs qui passent le départ ou
 *    refusent un fichier qui n'est pas un classeur ;
 *  - un classeur joint relu (#1316) : l'outil ne relit que les pièces du tour, dans son fil, et des
 *    classeurs seulement ; son refus reste enveloppé ; ni un spécialiste consulté, ni un point de
 *    suivi, ni une note sans outil n'en parlent ; un collègue IA intégré ou distant le reçoit ;
 *  - la restriction de modification d'un document Word (#1077) : une protection sans
 *    `w:enforcement`, une protection en écriture sans attribut, des paramètres non reliés, d'un autre
 *    espace de noms ou illisibles ne passent jamais pour « aucune restriction » ; le serveur revérifie
 *    ce que l'enfant en dit ; la note la dit au modèle ; un doute ou une lecture refusée suspend la
 *    copie modifiée ;
 *  - les droits de la personne sur le fichier source (#1381) : la copie modifiée les regarde ; un
 *    champ absent, un refus de Fichiers ou de Google Drive (la cible d'un raccourci comprise), une
 *    réponse pour un autre élément ne valent jamais un droit de modifier ; la restriction de contenu
 *    en lecture seule compte ; un raccourci se juge sur sa cible ; les droits et le contenu viennent
 *    du même fichier, lus par son connecteur (#1400) ;
 *  - les présentations (#1407) : une forme masquée, un pied de page, une date ou un numéro de
 *    diapositive ne sont pas lus ; une diapositive masquée est dite masquée ; le contenu de repli
 *    n'est pas lu en double ; une diapositive hors de la liste, ou nommée deux fois, n'est pas lue
 *    (ou l'est une fois) ; les notes de l'orateur sont dites comme telles ; une page ou une forme
 *    OpenDocument masquées sont dites ou tues, jusque dans les notes ; un commentaire « moderne »
 *    garde son texte quand il a des réponses ; l'ancien PowerPoint est refusé sur son type ;
 *  - l'inventaire avant traitement d'un lot (#1401) : un doublon, la mention déjà présente, un texte
 *    lu en partie, un numéro ambigu ou vide, une mention vide ne passent jamais pour « à traiter ».
 *
 *   cd server && bun scripts/mutants-lecture-bureautique.ts        # tous
 *   cd server && bun scripts/mutants-lecture-bureautique.ts 2 5    # les numéros donnés
 *
 * Le banc est commun (`support/mutants.ts`) : un mutant est tué quand un test nommé de ses suites
 * échoue. La suite de la route d'envoi demande une base (`TEST_DATABASE_URL`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const OFFICE_TEXT = "server/src/documents/office-text.ts";
const OFFICE_CHILD = "server/src/documents/office-text-child.ts";
const OFFICE_MARKDOWN = "server/src/documents/office-markdown.ts";
const OFFICE_RESULT = "server/src/documents/office-result.ts";
const ZIP = "server/src/documents/zip-archive.ts";
const PARTS = "server/src/channels/attachment-parts.ts";
const ROUTE = "server/src/channels/attachments.ts";
const GRAPH = "server/src/plugins/microsoft-graph.ts";
const MIME = "server/src/channels/attachment-mime.ts";
const LASUITE_DRIVE = "server/src/plugins/lasuite-drive.ts";
const GOOGLE_DRIVE = "server/src/plugins/google-drive-rest.ts";
const CLASSEUR_JOINT = "server/src/channels/classeur-joint.ts";
const RESTRICTION = "server/src/documents/restriction-modification.ts";
const COPIE_MODIFIEE = "server/src/documents/copie-modifiee.ts";
const COPILOT = "server/src/copilot.ts";
const DROITS_SOURCE = "server/src/documents/droits-source.ts";
const INVENTAIRE = "server/src/documents/inventaire-lot.ts";

const OFFICE_TEXT_SUITE = "server/tests/office-text.test.ts";
const ZIP_SUITE = "server/tests/zip-archive.test.ts";
const ATTACHMENTS_SUITE = "server/tests/office-attachments.test.ts";
const ROUTES_SUITE = "server/tests/office-attachments-routes.test.ts";
const TURN_SUITE = "server/tests/office-turn-reader.test.ts";
const GRAPH_SUITE = "server/tests/microsoft-graph-office.test.ts";
const MIME_SUITE = "server/tests/attachment-mime.test.ts";
const SHEETS_SUITE = "server/tests/office-sheets.test.ts";
const LASUITE_DRIVE_SUITE = "server/tests/lasuite-drive.test.ts";
const GOOGLE_DRIVE_SUITE = "server/tests/google-drive-rest.test.ts";
const CLASSEUR_JOINT_SUITE = "server/tests/classeur-joint.test.ts";
const RESTRICTION_SUITE = "server/tests/restriction-modification.test.ts";
const DROITS_SOURCE_SUITE = "server/tests/droits-source.test.ts";
const PRESENTATIONS_SUITE = "server/tests/office-presentations.test.ts";
const INVENTAIRE_SUITE = "server/tests/inventaire-lot.test.ts";

const MUTANTS: Mutant[] = [
  {
    name: "un document trop gros est confié à l'enfant au lieu d'être refusé sur sa taille",
    group: "taille",
    file: OFFICE_TEXT,
    from: '    if (bytes.byteLength > limits.maxBytes)\n      return { ok: false, reason: "too-large" };',
    to: '    if (false)\n      return { ok: false, reason: "too-large" };',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "zlib décompresse une entrée sans borne : une bombe se décompresse en entier",
    group: "taille",
    file: ZIP,
    from: "        content = inflateRawSync(data, { maxOutputLength: room });",
    to: "        content = inflateRawSync(data);",
    suites: [ZIP_SUITE, OFFICE_TEXT_SUITE],
  },
  {
    name: "une entrée qui annonce plus que la borne est décompressée quand même",
    group: "taille",
    file: ZIP,
    from: '    if (entry.uncompressedSize > room) throw new ZipRefusal("too-large");',
    to: "",
    suites: [ZIP_SUITE],
  },
  {
    name: "une entrée stockée plus grande que la borne est rendue",
    group: "taille",
    file: ZIP,
    from: '      if (data.length > room) throw new ZipRefusal("too-large");',
    to: "",
    suites: [ZIP_SUITE],
  },
  {
    name: "un document joint coûte au budget du tour ses seuls octets, pas le plafond de caractères",
    group: "taille",
    file: PARTS,
    from: "    return Math.max(storedBytes, OFFICE_LIMITS.maxCharacters);",
    to: "    return storedBytes;",
    suites: [ATTACHMENTS_SUITE],
  },
  {
    name: "l'enfant qui ne répond pas n'est pas tué au bout du délai",
    group: "temps",
    file: OFFICE_TEXT,
    from: '  const timer = setTimeout(() => kill("timeout"), limits.timeoutMs);',
    to: '  const timer = setTimeout(() => kill("timeout"), limits.timeoutMs * 100);',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "l'enfant qui gonfle n'est pas tué au-delà du plafond de mémoire",
    group: "temps",
    file: OFFICE_TEXT,
    from: '      if (resident !== null && resident > limits.maxMemoryBytes) kill("memory");',
    to: '      if (false) kill("memory");',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "l'enfant qui inonde sa sortie n'est pas tué au plafond",
    group: "temps",
    file: OFFICE_TEXT,
    from: "      if (received > outputCeiling(limits)) {",
    to: "      if (false) {",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "l'enfant lit le document sans avoir fermé le réseau",
    group: "réseau",
    file: OFFICE_CHILD,
    from: "\ncloseTheNetwork();\n",
    to: "\n",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "l'enfant reçoit l'environnement du serveur, secrets compris",
    group: "réseau",
    file: OFFICE_TEXT,
    from: '      env: { DO_NOT_TRACK: "1" },',
    to: '      env: { ...process.env, DO_NOT_TRACK: "1" },',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "une relation déclarée externe est suivie comme une partie de l'archive",
    group: "réseau",
    file: OFFICE_MARKDOWN,
    from: '      if ((attributes.TargetMode ?? "").toLowerCase() === "external") return;\n',
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "une relation qui désigne la macro la fait décompresser",
    group: "macro",
    file: OFFICE_MARKDOWN,
    from: "  if (!/\\.(?:xml|rels)$/i.test(name)) return null;\n",
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le texte d'un document joint arrive au modèle hors de l'enveloppe des contenus non fiables",
    group: "non-fiable",
    file: PARTS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    from: '${markUntrusted(read.value.text, "document attachment")}',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le code source muté, écrit tel quel.
    to: "${read.value.text}",
    suites: [ATTACHMENTS_SUITE, TURN_SUITE],
  },
  {
    name: "le texte masqué d'un document Word est lu",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: '      if (name === "w:vanish" && this.run) this.run.direct = !off;\n',
    to: '      if (name === "w:vanish" && this.run) this.run.direct = false;\n',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le masquage porté par un style Word (caractère, paragraphe, tableau) est ignoré",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "        if (current) current.hidden = true;\n",
    to: "        if (current) current.hidden = false;\n",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le style de caractère d'un passage Word n'est pas lu : son masquage non plus",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: '      else if (name === "w:rStyle" && this.run) this.run.style = value;\n',
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le masquage hérité d'un style de base Word est ignoré",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "    for (const base of style.bases) queue.push(base);\n",
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "w:docDefaults masqué n'empêche pas de lire le document",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "          styles.hiddenByDefault = true;\n",
    to: "          styles.hiddenByDefault = false;\n",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: 'text:display="none" dans un style OpenDocument est ignoré',
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "        if (style) style.hidden = true;\n",
    to: "        if (style) style.hidden = false;\n",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "une section OpenDocument masquée est lue",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: '      case "text:section":\n        if (odfDisplayHides(attributes["text:display"])) {',
    to: '      case "text:section":\n        if (false) {',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "les propriétés de la marque de paragraphe Word ouvrent un compteur qui ne se ferme pas",
    group: "lecture",
    file: OFFICE_MARKDOWN,
    from: '      if (name === "w:rPr") {\n        this.skip = 1;\n        return;\n      }\n      this.inPPr++;',
    to: '      this.inPPr++;\n      if (name === "w:rPr") {\n        this.skip = 1;\n        return;\n      }',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "un document que le poste n'a pas typé est refusé sans être lu",
    group: "lecture",
    file: MIME,
    from: "  return mayBeUntypedOffice(claimed, name) && hasZipSignature(bytes);",
    to: "  return false && hasZipSignature(bytes);",
    suites: [MIME_SUITE],
  },
  {
    name: "un document OpenDocument chiffré n'est pas reconnu comme tel",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: '      if (name === "manifest:encryption-data") encrypted = true;\n',
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "l'envoi d'un document ne le lit pas dans la voie de la personne",
    group: "voie",
    file: ROUTE,
    from: "      const read = await readAttachedOffice(bytes, extractOfficeText, actor.id);",
    to: "      const read = await readAttachedOffice(bytes, extractOfficeText);",
    suites: [ROUTES_SUITE],
  },
  {
    name: "un tour ne relit pas un document dans la voie de sa personne",
    group: "voie",
    file: PARTS,
    from: "    read = await officeTextFor(id, attachment.bytes, undefined, budget?.reader);",
    to: "    read = await officeTextFor(id, attachment.bytes, undefined, undefined);",
    suites: [TURN_SUITE],
  },
  {
    name: "read_file lit un document sans personne",
    group: "voie",
    file: GRAPH,
    from: "    if (office && !pdfReader(connection)) {",
    to: "    if (false) {",
    suites: [GRAPH_SUITE],
  },
  {
    name: "read_file ne lit pas un document dans la voie de sa personne",
    group: "voie",
    file: GRAPH,
    from: '          reader: pdfReader(connection) ?? "",',
    to: '          reader: "",',
    suites: [GRAPH_SUITE],
  },
  {
    name: "le refus d'un document lu par un connecteur n'est pas marqué définitif : il est relancé",
    group: "relances",
    file: OFFICE_RESULT,
    from: "  truncated: false,\n  definitive: true,\n});",
    to: "  truncated: false,\n});",
    suites: [GRAPH_SUITE],
  },
  {
    name: "à la borne de la chaîne des styles, le passage est tenu pour visible",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "  return queue.some((at) => !seen.has(at));",
    to: "  return false;",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "au-delà de la borne des définitions d'un style, ses bases sont perdues et le passage lu",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "  else style.hidden = true;\n",
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "au-delà de seize noms de classe, les suivants sont ignorés et le passage lu",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: "  if (classes.length > CLASS_NAMES_LIMIT) return true;",
    to: "  classes.splice(CLASS_NAMES_LIMIT);",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "les noms de classe d'un passage OpenDocument (text:class-names) sont ignorés",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: '[attributes["text:style-name"], ...classes].some(',
    to: '[attributes["text:style-name"]].some(',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le style d'un lien OpenDocument (text:a) est ignoré",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: 'case "text:a":\n        if (this.styleHides(name, attributes)) {',
    to: 'case "text:a":\n        if (name !== "text:a" && this.styleHides(name, attributes)) {',
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le style conditionnel d'un paragraphe OpenDocument (text:cond-style-name) est ignoré",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: 'styleHides(styles.paragraph, attributes["text:cond-style-name"])',
    to: "false",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le style par défaut de la sorte text d'un document OpenDocument est ignoré",
    group: "non-fiable",
    file: OFFICE_MARKDOWN,
    from: 'styles.hiddenDefaults.has("text") ||',
    to: "false ||",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "une feuille Excel masquée (hidden, veryHidden) est lue sans être dite masquée",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: '    const hiddenSheet =\n      sheet.state === "hidden" || sheet.state === "veryHidden";',
    to: "    const hiddenSheet = false;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "une feuille OpenDocument masquée par son style est lue sans être dite masquée",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "    if (hiddenStyles.has(table.style)) hidden.add(position);\n",
    to: "",
    suites: [SHEETS_SUITE],
  },
  {
    name: "un graphique, une feuille de macros ou de dialogue est ouvert comme une feuille de valeurs",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: '    if (relation?.type !== "worksheet") {',
    to: "    if (false) {",
    suites: [SHEETS_SUITE],
  },
  {
    name: "les liens d'un classeur Excel vers d'autres fichiers ne sont pas dits",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: '      } else if (name === "x:externalReference") links++;',
    to: '      } else if (name === "x:externalReference") links += 0;',
    suites: [SHEETS_SUITE],
  },
  {
    name: "les liens d'un classeur OpenDocument vers d'autres fichiers ne sont pas dits",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "      if (ODS_LINKS.has(name)) links++;\n",
    to: "",
    suites: [SHEETS_SUITE],
  },
  {
    name: "une cellule d'une ligne ou d'une colonne masquée, ou au format « ;;; », n'est pas dite masquée",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: '        this.hidden(cell.column) || kind === "hidden",',
    to: "        false,",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le format « ;;; », qui ne montre rien, n'est pas reconnu",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: '  if (/^\\s*;\\s*;\\s*;\\s*$/.test(code)) return "hidden";\n',
    to: "",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le texte masqué par un style dans une cellule OpenDocument est lu",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "        if (odfStyleHides(this.styles, name, attributes)) {\n          this.hiddenText++;",
    to: "        if (false) {\n          this.hiddenText++;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le serveur croit la cellule de coupe que l'enfant annonce, nom de feuille compris",
    group: "tableur",
    file: OFFICE_TEXT,
    from: "    !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(cell)",
    to: "    false",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "les copies d'une cellule OpenDocument comptent pour une : commentaires et fusions décalés",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "    this.column += repeat;\n  }",
    to: "    this.column += 1;\n  }",
    suites: [SHEETS_SUITE],
  },
  {
    name: "les copies d'une cellule couverte par une fusion sont ignorées : la suite de la ligne est décalée",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "            : coveredCellAttributes(attributes);",
    to: "            : {};",
    suites: [SHEETS_SUITE],
  },
  {
    name: "la place manque entre deux feuilles Excel : la note dit pourtant que toutes les valeurs ont été lues",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "    if (writer.full)\n      return {\n        cut: sheetPercent(done + 1, output.count, 0),\n        stop: null,\n        next: output.next,\n        count,\n      };",
    to: "    if (writer.full) break;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le format « ;;; » d'un classeur OpenDocument n'est pas reconnu : la cellule n'est pas dite masquée",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "      if (!data || data.shows) return false;",
    to: "      return false;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le format par défaut d'une colonne OpenDocument est ignoré : ses cellules « ;;; » ne sont pas dites masquées",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: '        if (this.formatHides(attributes["table:default-cell-style-name"]))\n          this.formatColumns.add(first, this.columnCursor);\n',
    to: "",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le commentaire Excel d'une cellule d'une feuille masquée perd la marque de sa feuille",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "            mark: cellMark(sheetHidden, false),",
    to: "            mark: null,",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le commentaire OpenDocument d'une cellule d'une feuille masquée perd la marque de sa feuille",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    from: "          mark: cellMark(this.sheetHidden, false),",
    to: "          mark: null,",
    suites: [SHEETS_SUITE],
  },
  {
    name: "la marque d'une cellule est en fin de ligne : une ligne coupée par la place la perd",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  const parts = [`${markedReference(reference, mark)} = ${value}`];\n  if (formula !== null) parts.push(`(formule : ${formula})`);",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "  const parts = [`${reference} = ${value}`];\n  if (formula !== null) parts.push(`(formule : ${formula})`);\n  if (mark !== null) parts.push(mark);",
    suites: [SHEETS_SUITE],
  },
  {
    name: "une formule partagée recopiée ne dit pas que ses références relatives se décalent",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: " et recopiée ici, ses références relatives se décalent de ${origin.at} à ${at} ; en ${origin.at} : =",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: " et recopiée ici ; en ${origin.at} : =",
    suites: [SHEETS_SUITE],
  },
  {
    name: "toutes les valeurs lues, la note dit que seuls les commentaires manquent, même quand ce sont les fusions",
    group: "tableur",
    file: OFFICE_TEXT,
    from: "Toutes les valeurs ont été lues, mais pas tout ce qui les suit : la liste des cellules fusionnées, les commentaires ou la note sur le texte masqué peuvent manquer.`;",
    to: "Toutes les valeurs ont été lues, mais la fin de leurs commentaires manque.`;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "la provenance d'une formule partagée suit son texte : une ligne coupée dans la formule la perd",
    group: "tableur",
    file: OFFICE_MARKDOWN,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "        return `écrite en ${origin.at} et recopiée ici, ses références relatives se décalent de ${origin.at} à ${at} ; en ${origin.at} : =${oneLineValue(origin.formula, 1_000)}`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "        return `=${oneLineValue(origin.formula, 1_000)}, écrite en ${origin.at} et recopiée ici : ses références relatives se décalent de ${origin.at} à ${at}`;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "la suite d'un classeur écrit aussi les cellules qui précèdent son départ",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    if (this.writer.full || this.before(column, row)) return;",
    to: "    if (this.writer.full) return;",
    suites: [SHEETS_SUITE, GRAPH_SUITE],
  },
  {
    name: "le titre d'une feuille d'avant le départ est écrit",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    this.index++;\n    if (this.skipping) return;\n",
    to: "    this.index++;\n",
    suites: [SHEETS_SUITE],
  },
  {
    name: "une feuille Excel d'avant le départ est ouverte et lue",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    if (output.skipping) continue;\n",
    to: "",
    suites: [SHEETS_SUITE],
  },
  {
    name: "les lignes OpenDocument d'avant le départ sont parcourues : une ligne pleine répétée mène la lecture au délai",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "      let row = Math.max(top + 1, this.output.firstRow);",
    to: "      let row = top + 1;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "les commentaires des cellules d'avant le départ sont donnés",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    if (!this.before(column, row)) this.comments.push(comment);",
    to: "    this.comments.push(comment);",
    suites: [SHEETS_SUITE],
  },
  {
    name: "les cellules fusionnées d'une feuille d'avant le départ sont listées",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    if (total === 0 || this.skipping) return;",
    to: "    if (total === 0) return;",
    suites: [SHEETS_SUITE],
  },
  {
    name: "le serveur passe à l'enfant un départ qu'il n'a pas revérifié",
    group: "suite",
    file: OFFICE_TEXT,
    from: '      start = sheetStart(options.start.index, options.start.cell);\n      if (start === null) return { ok: false, reason: "failed" };',
    to: "      start = options.start;",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "le serveur croit le compte de feuilles que l'enfant annonce, et le répète hors de l'enveloppe",
    group: "suite",
    file: OFFICE_TEXT,
    from: '      sheets > MAX_SHEETS\n    )\n      return { ok: false, reason: "failed" };\n    value.start = { ...start, count: sheets };',
    to: "      sheets > MAX_SHEETS\n    ) {\n    }\n    value.start = { ...start, count: sheets as number };",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "la note d'une lecture partie d'une cellule ne dit pas ce qui précède le départ",
    group: "suite",
    file: OFFICE_TEXT,
    from: "    const from = read.start ? startSentence(read.start) : null;",
    to: "    const from = null;",
    suites: [SHEETS_SUITE, GRAPH_SUITE],
  },
  {
    name: "un départ au-delà de la dernière feuille : la note dit aussi que tout ce qui suit a été lu",
    group: "suite",
    file: OFFICE_TEXT,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "    if (read.start && read.start.index > read.start.count) return `[${from}]`;\n",
    to: "",
    suites: [SHEETS_SUITE, GRAPH_SUITE],
  },
  {
    name: "la note d'un outil coupé ne dit pas comment en lire la suite",
    group: "suite",
    file: OFFICE_TEXT,
    from: "    sheet && limits.resumable\n",
    to: "    false\n",
    suites: [SHEETS_SUITE, GRAPH_SUITE],
  },
  {
    name: "un connecteur ne passe pas le départ au lecteur : il relit toujours le classeur depuis le début",
    group: "suite",
    file: OFFICE_RESULT,
    from: "    ...(start === undefined ? {} : { start }),\n",
    to: "",
    suites: [GRAPH_SUITE, LASUITE_DRIVE_SUITE, GOOGLE_DRIVE_SUITE],
  },
  {
    name: "startSheet et startCell illisibles sont admis tels quels",
    group: "suite",
    file: OFFICE_RESULT,
    from: "  const start = sheetStart(index, cell);",
    to: "  const start = { index: Number(index) || 1, cell: String(cell) };",
    suites: [SHEETS_SUITE, GRAPH_SUITE],
  },
  {
    name: "un document lu malgré un départ ne dit pas qu'il l'a été depuis son début",
    group: "suite",
    file: OFFICE_RESULT,
    from: '      ? "[startSheet et startCell ne valent que pour un classeur : ce document a été lu depuis son début.]"',
    to: '      ? ""',
    suites: [GRAPH_SUITE],
  },
  {
    name: "un classeur sans valeur après le départ est dit sans texte, et la note est perdue",
    group: "suite",
    file: OFFICE_RESULT,
    from: '      : note === "" || !isSpreadsheet(read.value.format)\n        ? "Ce document ne contient aucun texte."\n        : "";',
    to: '      : "Ce document ne contient aucun texte.";',
    suites: [GRAPH_SUITE],
  },
  {
    name: "Microsoft 365 télécharge un fichier qui ne se dit pas classeur malgré startSheet",
    group: "suite",
    file: GRAPH,
    from: "    if (\n      asked.start !== undefined &&\n      !(office && claimsToBeSpreadsheet(file.file.mimeType, name))\n    )\n      return { ...sheetStartRefusal(inline), identifiers };\n",
    to: "",
    suites: [GRAPH_SUITE],
  },
  {
    name: "Fichiers télécharge un fichier qui ne se dit pas classeur malgré startSheet",
    group: "suite",
    file: LASUITE_DRIVE,
    from: "      if (\n        asked.start !== undefined &&\n        !(office && claimsToBeSpreadsheet(mimeType, name))\n      )\n        return { ...sheetStartRefusal(inline), identifiers };\n",
    to: "",
    suites: [LASUITE_DRIVE_SUITE],
  },
  {
    name: "Google Drive télécharge ou exporte un fichier qui ne se dit pas classeur malgré startSheet",
    group: "suite",
    file: GOOGLE_DRIVE,
    from: '    if (\n      asked.start !== undefined &&\n      !(office && claimsToBeSpreadsheet(file.mimeType, file.name ?? ""))\n    )\n      return sheetStartRefusal(shownName);\n',
    to: "",
    suites: [GOOGLE_DRIVE_SUITE],
  },
  {
    name: "la note ne dit pas que la ligne de la cellule de coupe est coupée : un montant tronqué passe pour entier",
    group: "suite",
    file: OFFICE_TEXT,
    from: ". La ligne de cette cellule, en fin de texte, est coupée ou absente : sa valeur n'y est pas entière`",
    to: "`",
    suites: [SHEETS_SUITE, GRAPH_SUITE],
  },
  {
    name: "un document Word ou OpenDocument passe pour un classeur : il est téléchargé malgré startSheet, au lieu d'être refusé",
    group: "suite",
    file: OFFICE_TEXT,
    from: "    type === XLSX_MIME || type === ODS_MIME || /\\.(?:xlsx|ods)$/i.test(name)",
    to: "    claimsToBeOffice(claimedType, name)",
    suites: [GRAPH_SUITE, LASUITE_DRIVE_SUITE, GOOGLE_DRIVE_SUITE],
  },
  {
    name: "la note d'un classeur lu par un connecteur retombe dans l'enveloppe, où une cellule peut l'imiter",
    group: "suite",
    file: OFFICE_RESULT,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: '    text: [`${head}\\n(${label})`, body]\n      .filter((part) => part !== "")\n      .join("\\n\\n"),\n    isError: false,\n    truncated: read.value.truncated !== false,\n    ...(note === "" ? {} : { note }),',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: '    text: [`${head}\\n(${label})`, body, note]\n      .filter((part) => part !== "")\n      .join("\\n\\n"),\n    isError: false,\n    truncated: read.value.truncated !== false,',
    suites: [GRAPH_SUITE],
  },
  {
    name: "l'en-tête dit « lues » les feuilles masquées d'avant le départ, et sa liste mange la place d'un départ explicite (revue de la PR 674)",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    if (hiddenSheet && readable.length + 1 >= (start?.index ?? 1))\n      hidden.push(sheet.name);",
    to: "    if (hiddenSheet) hidden.push(sheet.name);",
    suites: [SHEETS_SUITE],
  },
  {
    name: "la liste des feuilles de l'en-tête n'est pas bornée : 540 feuilles masquées remplissent la place (revue de la PR 674)",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    if (shown.length > 0 && size + item.length > MAX_SHEET_LIST_CHARS) break;\n",
    to: "",
    suites: [SHEETS_SUITE],
  },
  {
    name: "OpenDocument : l'en-tête dit « lues » les feuilles masquées d'avant le départ",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "        hidden.has(position) && position + 1 >= (start?.index ?? 1),",
    to: "        hidden.has(position),",
    suites: [SHEETS_SUITE],
  },
  {
    name: "une coupe entre deux feuilles ne donne pas où reprendre (revue de la PR 674)",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "              : next !== null\n                ? { readPercent: Math.max(0, cut), next }\n                : { readPercent: Math.max(0, cut) },",
    to: "              : { readPercent: Math.max(0, cut) },",
    suites: [SHEETS_SUITE],
  },
  {
    name: "Excel : la reprise après les fusions d'une feuille relit cette feuille au lieu de la suivante",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "    output.sheetDone();\n    const comments = readRelations(",
    to: "    const comments = readRelations(",
    suites: [SHEETS_SUITE],
  },
  {
    name: "OpenDocument : la reprise après une feuille entière relit cette feuille au lieu de la suivante",
    group: "suite",
    file: OFFICE_MARKDOWN,
    from: "        this.output.sheetDone();\n        this.output.merges(this.merges, this.mergeCount);",
    to: "        this.output.merges(this.merges, this.mergeCount);",
    suites: [SHEETS_SUITE],
  },
  {
    name: "la reprise que l'enfant annonce est crue sans être relue : un nom de feuille passerait dans la note",
    group: "suite",
    file: OFFICE_TEXT,
    from: '      const resume = sheetStop(next);\n      if (resume === null) return { ok: false, reason: "failed" };\n      cut.next = resume;',
    to: "      cut.next = next as OfficeSheetStop;",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "l'enfant annonce à la fois une cellule coupée et une reprise : il est cru",
    group: "suite",
    file: OFFICE_TEXT,
    from: '    if (sheet !== undefined && next !== undefined)\n      return { ok: false, reason: "failed" };\n',
    to: "",
    suites: [OFFICE_TEXT_SUITE],
  },
  {
    name: "la note d'une coupe entre deux feuilles ne dit pas comment lire la suite",
    group: "suite",
    file: OFFICE_TEXT,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "      ? ` Pour lire la suite : startSheet ${next.index} et startCell ${next.cell}.`",
    to: '      ? ""',
    suites: [SHEETS_SUITE],
  },
  {
    name: "une valeur plus longue que sa borne est coupée sans le dire, et passe pour entière (revue de la PR 674)",
    group: "suite",
    file: OFFICE_MARKDOWN,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "  return `${cutAt(line, max)}… [valeur coupée : ${max} caractères sur ${line.length}]`;",
    to: "  return cutAt(line, max);",
    suites: [SHEETS_SUITE],
  },
  {
    name: "l'outil d'un classeur joint relit une pièce que les messages du tour ne nomment pas (#1316)",
    group: "classeur joint",
    file: CLASSEUR_JOINT,
    from: "  if (!known.has(asked)) return refusal(UNKNOWN);\n",
    to: "",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "l'outil d'un classeur joint ne charge pas la pièce dans le fil du tour : une autre conversation passe (#1316)",
    group: "classeur joint",
    file: CLASSEUR_JOINT,
    from: "            load: (id) => load(id, threadId),",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "            load: (id) => load(id, `${threadId}-sans-sujet`),",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "l'outil d'un classeur joint relit un document qui n'est pas un classeur (#1316)",
    group: "classeur joint",
    file: CLASSEUR_JOINT,
    from: "  if (attachment.mimeType !== XLSX_MIME && attachment.mimeType !== ODS_MIME) {",
    to: "  if (false) {",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "le refus de l'outil d'un classeur joint, qui cite le nom du fichier, sort de l'enveloppe (#1316)",
    group: "classeur joint",
    file: CLASSEUR_JOINT,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "    return `The attached spreadsheet was not read:\\n${markUntrusted(result.text, `${SOURCE} error`)}`;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    to: "    return `The attached spreadsheet was not read:\\n${result.text}`;",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "un spécialiste consulté reçoit l'outil d'un classeur joint (#1316)",
    group: "classeur joint",
    file: CLASSEUR_JOINT,
    from: "    isConsultationInitiator(run.initiator) ||\n",
    to: "",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "un point de suivi reçoit l'outil d'un classeur joint (#1316)",
    group: "classeur joint",
    file: CLASSEUR_JOINT,
    from: "    isProactiveInitiator(run.initiator)\n  )\n    return [];",
    to: "    false\n  )\n    return [];",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "la note d'un classeur joint promet une suite à un tour qui n'a pas l'outil (#1316)",
    group: "classeur joint",
    file: COPILOT,
    from: "  if (relitLesClasseurs) budget.classeurRelisible = attachedSpreadsheetNote;",
    to: "  budget.classeurRelisible = attachedSpreadsheetNote;",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "un collègue IA intégré sans relais ni sélection ne reçoit jamais l'outil d'un classeur joint (#1316)",
    group: "classeur joint",
    file: COPILOT,
    from: "    !loadAttachment &&\n",
    to: "",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  {
    name: "un collègue IA distant ne reçoit pas l'outil d'un classeur joint (#1316)",
    group: "classeur joint",
    file: COPILOT,
    from: "                  return [...offered, ...coordinationTools, ...relire];",
    to: "                  return [...offered, ...coordinationTools];",
    suites: [CLASSEUR_JOINT_SUITE],
  },
  // Escouade (#1077) : la restriction de modification d'un document Word, vérifiée avant toute copie
  // modifiée. Chaque garde fait suspendre en cas de doute : aucune ne doit pouvoir le changer en
  // « aucune restriction » ni en « copie permise ».
  {
    name: "une protection du document sans w:enforcement est tenue pour inactive",
    group: "restriction",
    file: OFFICE_MARKDOWN,
    from: '  if (enforcement === false) return { state: "inactive" };',
    to: '  if (enforcement !== true) return { state: "inactive" };',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "une protection en écriture sans attribut ne demande plus de mot de passe",
    group: "restriction",
    file: OFFICE_MARKDOWN,
    from: "  if (hasPasswordHash(attributes) || recommended === undefined)",
    to: "  if (hasPasswordHash(attributes))",
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "des paramètres que rien ne relie au document passent pour une absence de protection",
    group: "restriction",
    file: OFFICE_MARKDOWN,
    from: '        ? { state: "unknown", doubt: "settings-unlinked" }',
    to: '        ? { state: "none" }',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "des paramètres dont la racine est d'un autre espace de noms passent pour sans protection",
    group: "restriction",
    file: OFFICE_MARKDOWN,
    from: '    if (root !== "w:settings")\n      return { state: "unknown", doubt: "settings-unreadable" };',
    to: "",
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "des paramètres illisibles (bornes, entrée abîmée) passent pour une absence de protection",
    group: "restriction",
    file: OFFICE_MARKDOWN,
    from: '    // abîmée : le texte, lui, a été lu.\n    return { state: "unknown", doubt: "settings-unreadable" };',
    to: '    // abîmée : le texte, lui, a été lu.\n    return { state: "none" };',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "le serveur croit la restriction que l'enfant annonce sans la revérifier",
    group: "restriction",
    file: OFFICE_TEXT,
    from: "    value.restriction = checkedRestriction(reply.restriction);",
    to: '    value.restriction = (reply.restriction ?? { state: "none" }) as typeof value.restriction;',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "une réponse de l'enfant qui ne se revérifie pas vaut « aucune restriction »",
    group: "restriction",
    file: RESTRICTION,
    from: '  const unverified: WordEditRestriction = {\n    state: "unknown",\n    doubt: "unverified",\n  };',
    to: '  const unverified: WordEditRestriction = { state: "none" };',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "la restriction active d'un document lu n'est plus dite au modèle",
    group: "restriction",
    file: OFFICE_TEXT,
    from: "  return [officeTextCutNote(read, limits), rights]",
    to: "  return [officeTextCutNote(read, limits)]",
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "une restriction indéterminée permet la copie modifiée",
    group: "restriction",
    file: COPIE_MODIFIEE,
    from: '    case "unknown":\n      return {\n        copie: "suspendue",',
    to: '    case "unknown":\n      return {\n        copie: "permise" as "suspendue",',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "une vérification interrompue (lecture refusée, enfant tué) permet la copie modifiée",
    group: "restriction",
    file: COPIE_MODIFIEE,
    from: '  if (!lecture.ok)\n    return {\n      copie: "suspendue",',
    to: '  if (!lecture.ok)\n    return {\n      copie: "permise" as "suspendue",',
    suites: [RESTRICTION_SUITE],
  },
  {
    name: "la copie modifiée ne regarde pas les droits de la personne sur le fichier source",
    group: "droits-source",
    file: COPIE_MODIFIEE,
    from: '  if (droits.etat !== "modifiable")',
    to: "  if ((false as boolean) && droits.etat)",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "un élément de Fichiers sans `abilities.update` passe pour modifiable",
    group: "droits-source",
    file: DROITS_SOURCE,
    from: '  if (update === true) return { etat: "modifiable", service: "fichiers" };',
    to: '  if (update !== false) return { etat: "modifiable", service: "fichiers" };',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "la restriction de contenu en lecture seule de Google Drive est ignorée",
    group: "droits-source",
    file: DROITS_SOURCE,
    from: "      if (readOnly === true)",
    to: "      if ((false as boolean) && readOnly)",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "un fichier Google Drive sans `canModifyContent` booléen passe pour modifiable",
    group: "droits-source",
    file: DROITS_SOURCE,
    from: "  if (canModifyContent === true)",
    to: "  if (canModifyContent !== false)",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "un refus de Fichiers vaut un droit de modifier",
    group: "droits-source",
    file: LASUITE_DRIVE,
    from: '  if (!read.ok) return nonLu(droitsIllisibles("fichiers"));',
    to: '  if (!read.ok) return nonLu({ etat: "modifiable", service: "fichiers" });',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "un refus de Google Drive vaut un droit de modifier",
    group: "droits-source",
    file: GOOGLE_DRIVE,
    from: '  let file = await lire(fileId);\n  if (file === null) return nonLu(droitsIllisibles("google-drive"));',
    to: '  let file = await lire(fileId);\n  if (file === null) return nonLu({ etat: "modifiable", service: "google-drive" });',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "un raccourci Google Drive est jugé sur ses propres droits, pas sur ceux de sa cible",
    group: "droits-source",
    file: GOOGLE_DRIVE,
    from: "    if (!targetId) return nonLu(droitsGoogleDrive(null));\n    file = await lire(targetId);",
    to: "    if (!targetId) return nonLu(droitsGoogleDrive(null));\n    if (targetId) return nonLu(droitsGoogleDrive(file));\n    file = await lire(targetId);",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "la cible refusée d'un raccourci Google Drive vaut un droit de modifier",
    group: "droits-source",
    file: GOOGLE_DRIVE,
    from: '    file = await lire(targetId);\n    if (file === null) return nonLu(droitsIllisibles("google-drive"));',
    to: '    file = await lire(targetId);\n    if (file === null) return nonLu({ etat: "modifiable", service: "google-drive" });',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "Fichiers peut répondre pour un autre élément que celui demandé",
    group: "droits-source",
    file: LASUITE_DRIVE,
    from: "  if (item?.id !== id) return nonLu(droitsFichiers(null));",
    to: "",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "une source recopiée ou mêlée, que le connecteur n'a pas fabriquée, passe à la décision",
    group: "droits-source",
    file: COPIE_MODIFIEE,
    from: "  const lu = SOURCES_LUES.get(source);",
    to: "  const lu = SOURCES_LUES.get(source) ?? { droits: source.droits, contenu: source.contenu };",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "Google Drive télécharge le raccourci, pas la cible dont il vient de lire les droits",
    group: "droits-source",
    file: GOOGLE_DRIVE,
    from: "    contenu: await contenuPourCopie(connection, readId),",
    to: "    contenu: await contenuPourCopie(connection, fileId),",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "un contenu que Fichiers refuse de servir passe pour lu",
    group: "droits-source",
    file: LASUITE_DRIVE,
    from: '    if (!response.ok) {\n      await response.body?.cancel().catch(() => {});\n      return { ok: false, refus: "failed" };',
    to: '    if ((false as boolean) && !response.ok) {\n      await response.body?.cancel().catch(() => {});\n      return { ok: false, refus: "failed" };',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "la décision lit l'objet rendu, qu'un appelant peut modifier, et non sa copie gardée",
    group: "droits-source",
    file: COPIE_MODIFIEE,
    from: "  SOURCES_LUES.set(source, gardee);",
    to: "  SOURCES_LUES.set(source, rendue);",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "Fichiers suit une redirection de l'adresse du contenu",
    group: "droits-source",
    file: LASUITE_DRIVE,
    from: '      redirect: "manual",\n      signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),\n    });\n    if (!response.ok) {',
    to: '      redirect: "follow",\n      signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),\n    });\n    if (!response.ok) {',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "Google Drive télécharge un contenu sans limite de taille",
    group: "droits-source",
    file: GOOGLE_DRIVE,
    from: "    const octets = await readBytesAtMost(content.response, MAX_OFFICE_BYTES);",
    to: "    const octets = await readBytesAtMost(content.response, Number.POSITIVE_INFINITY);",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "la vérification rend les octets de l'objet rendu, que l'appelant a pu réécrire",
    group: "droits-source",
    file: COPIE_MODIFIEE,
    from: "        ? new Uint8Array(lu.contenu.octets)\n        : null,",
    to: "        ? source.contenu.ok\n          ? source.contenu.octets\n          : null\n        : null,",
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "Fichiers télécharge le contenu à toute adresse que l'élément annonce",
    group: "droits-source",
    file: LASUITE_DRIVE,
    from: "  const target = contentUrlAdmitted(url, origin, id);",
    to: '  const target = typeof url === "string" && URL.canParse(url) ? new URL(url) : null;',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "Fichiers ne vérifie que l'origine de l'adresse du contenu, pas qu'elle nomme cet élément",
    group: "droits-source",
    file: LASUITE_DRIVE,
    from: "  const target = contentUrlAdmitted(url, origin, id);",
    to: '  const target = typeof url === "string" && URL.canParse(url) && new URL(url).origin === origin ? new URL(url) : null;',
    suites: [DROITS_SOURCE_SUITE],
  },
  {
    name: "une forme masquée d'une diapositive PowerPoint est lue",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: "        if (this.shapes.length > 0 && ooxmlTrue(attributes.hidden)) {",
    to: "        if ((false as boolean) && ooxmlTrue(attributes.hidden)) {",
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "un pied de page, une date ou un numéro de diapositive sont lus",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: "        if (SKIPPED_PLACEHOLDERS.has(shape.placeholder))\n          this.closedAt = this.shapes.length;",
    to: "        if ((false as boolean) && shape.placeholder)\n          this.closedAt = this.shapes.length;",
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "une diapositive PowerPoint masquée n'est pas dite masquée",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: "      this.sink.add(slideHeading(index, count, ooxmlFalse(attributes.show)));",
    to: "      this.sink.add(slideHeading(index, count, false));",
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "le contenu de repli d'une diapositive (mc:Fallback) est lu en double",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: 'const SLIDE_SKIPPED: ReadonlySet<string> = new Set([\n  "mc:Fallback",',
    to: "const SLIDE_SKIPPED: ReadonlySet<string> = new Set([",
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "une diapositive que p:sldIdLst nomme deux fois est lue deux fois",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: "      if (!entry || seen.has(entry)) return;",
    to: "      if (!entry) return;",
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "les notes de l'orateur arrivent sans dire qu'elles en sont",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "    sink.add({ text: `Notes de l'orateur : ${notes}`, list: false });",
    to: "    sink.add({ text: notes, list: false });",
    suites: [PRESENTATIONS_SUITE, GRAPH_SUITE],
  },
  {
    name: "une page OpenDocument masquée n'est pas dite masquée",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: '      attributes["presentation:visibility"] === "hidden"',
    to: '      attributes["presentation:visibility"] === "jamais"',
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: 'une forme OpenDocument draw:display="none" est lue',
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: '  return display === "none" || display === "printer";',
    to: '  return display === "printer";',
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "l'ancien PowerPoint n'est pas reconnu à son type",
    group: "présentations",
    file: OFFICE_TEXT,
    from: '  // Escouade (#1407) : l\'ancien PowerPoint (`.ppt`).\n  "application/vnd.ms-powerpoint",',
    to: "  // Escouade (#1407) : l'ancien PowerPoint (`.ppt`).",
    suites: [PRESENTATIONS_SUITE, GRAPH_SUITE],
  },
  {
    name: 'une forme OpenDocument draw:display="printer", jamais montrée à l\'écran, est lue',
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: '  return display === "none" || display === "printer";',
    to: '  return display === "none";',
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "une forme masquée dans les notes d'une page OpenDocument est lue",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: "    if (this.page || this.sub) {",
    to: "    if (this.page && !this.sub) {",
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "un commentaire PowerPoint « moderne » est écrit dès qu'une réponse s'ouvre, sans son texte",
    group: "présentations",
    file: OFFICE_MARKDOWN,
    from: '      if (name === "p188:reply" && comment) {',
    to: '      if (name === "p188:reply" && !comment) {',
    suites: [PRESENTATIONS_SUITE],
  },
  {
    name: "un doublon (les mêmes octets) est inventorié deux fois",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    if (retenu !== undefined) {",
    to: "    if ((false as boolean) && retenu !== undefined) {",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "la mention déjà présente n'est pas cherchée",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    if (texteComparable(lecture.value.text).includes(mention)) {",
    to: "    if ((false as boolean) && texteComparable(lecture.value.text).includes(mention)) {",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "un texte lu en partie passe pour un texte sans la mention",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    if (lecture.value.truncated) {",
    to: "    if ((false as boolean) && lecture.value.truncated) {",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "deux numéros pour un même nom : le dernier est pris",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    numeros.set(nom, deja === undefined || deja === numero ? numero : null);",
    to: "    numeros.set(nom, deja === undefined || deja === numero || true ? numero : null);",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "une ligne sans numéro vaut un numéro vide",
    group: "inventaire",
    file: INVENTAIRE,
    from: '    if (nom === "" || numero === "") continue;',
    to: '    if (nom === "") continue;',
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "une mention vide passe, et se trouve dans tout document",
    group: "inventaire",
    file: INVENTAIRE,
    from: '  if (mention === "")\n    throw new RangeError("Le libellé de la mention est vide.");',
    to: "",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "un ancien format (ou un mot de passe) passe pour une copie suspendue ordinaire",
    group: "inventaire",
    file: INVENTAIRE,
    from: '        (lecture.reason === "not-office" || lecture.reason === "legacy")',
    to: '        lecture.reason === "not-office"',
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "les noms ne sont pas ramenés à la même forme Unicode",
    group: "inventaire",
    file: INVENTAIRE,
    from: 'const cleDeNom = (nom: string) => nom.normalize("NFC").trim();',
    to: "const cleDeNom = (nom: string) => nom.trim();",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "le même document reçu deux fois rend la table ambiguë, et n'est traité aucune fois",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    contenus.add(empreintesLues[i] ?? ",
    to: "    contenus.add(String(i) + ",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "un saut de ligne dans un nom fabrique une ligne du récapitulatif",
    group: "inventaire",
    file: INVENTAIRE,
    from: '    .replace(/[\\p{Cc}\\u2028\\u2029]+/gu, " ")',
    to: '    .replace(/[\\u2028\\u2029]+/gu, " ")',
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "un exemplaire écarté retient le contenu : le suivant, traitable, passe pour son doublon",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    const retenu = empreinte === null ? undefined : retenus.get(empreinte);",
    to: "    const retenu = empreinte === null ? undefined : retenus.get(empreinte);\n    if (empreinte !== null && !retenus.has(empreinte)) retenus.set(empreinte, nom);",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "un nom porté par deux documents de contenus différents n'est pas ambigu",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    if (numero === null || (contenusParNom.get(cle)?.size ?? 0) > 1) {",
    to: "    if (numero === null) {",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "les guillemets que Word écrit ne sont pas ramenés au guillemet droit",
    group: "inventaire",
    file: INVENTAIRE,
    from: "    .replace(/«\\s*|\\s*»|[“”„]/gu, '\"')",
    to: "",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "les tirets que Word écrit ne sont pas ramenés au trait d'union",
    group: "inventaire",
    file: INVENTAIRE,
    from: '    .replace(/[–—]/g, "-")',
    to: "",
    suites: [INVENTAIRE_SUITE],
  },
  {
    name: "les points de suspension que Word écrit ne sont pas ramenés à trois points",
    group: "inventaire",
    file: INVENTAIRE,
    from: '    .replace(/…/g, "...")',
    to: "",
    suites: [INVENTAIRE_SUITE],
  },
];

await jouerLesMutants(MUTANTS, {
  needsDatabase: new Set([ROUTES_SUITE, CLASSEUR_JOINT_SUITE]),
});
