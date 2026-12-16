// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { cutAtCodeUnits } from "../channels/text";
import { entreGuillemets, surUneLigne } from "../documents/pdf-text";

/*
 * CE QU'UN TIERS ÉCRIT DANS UN CHAMP COURT, ET CE QUE LE MARKDOWN EN FERAIT (#328, #346).
 *
 * Le résultat d'un outil s'affiche par un rendu Markdown (streamdown : `mdast-util-from-markdown`,
 * CommonMark, plus GFM et le HTML brut), et le modèle le lit tel quel, puis peut le recopier dans sa
 * réponse. Un champ court qu'un tiers choisit (un sujet, un nom, un lieu, un aperçu, un titre, un nom
 * de fichier) ne doit rien écrire d'autre que du texte :
 *  - ni un lien (`[texte](adresse)`), ni une image (`![…](adresse)`), qui se chargerait seule à
 *    l'écran, ni une référence (`[texte][x]`), ni une note (`[^x]`) : `[` et `]` ;
 *  - ni une balise HTML brute (`<img src=…>`), ni un lien automatique (`<https://…>`) : `<` ;
 *  - ni une zone de code qui avalerait la suite de la ligne, ce qu'écrit le connecteur compris : `` ` `` ;
 *  - ni une entité (`&#x202E;`) que l'écran décode en caractère, alors que le modèle lit l'entité :
 *    un forçage de direction ou une étiquette que `cleanText` a retirés du texte reviendraient à
 *    l'écran : `&` ;
 *  - et `\`, sans quoi une barre oblique du tiers annulerait celle posée devant les autres.
 * Chacun reçoit une barre oblique inverse devant lui : à l'écran, le texte reste celui que le tiers a
 * écrit ; le modèle lit les barres obliques.
 *
 * NE SONT PAS ÉCHAPPÉS, ET C'EST VOULU : `*`, `_` et `~` (italique, gras, barré : rien ne s'ouvre ni
 * ne se charge, et `_` est partout dans les noms de fichiers et les adresses que le modèle réutilise),
 * les parenthèses (sans crochet, elles ne font pas de lien), `!` (sans crochet, pas d'image).
 *
 * UNE ADRESSE NUE (`www.…`, `https://…`, `nom@domaine`) n'est pas échappée : GFM en fait un lien
 * après avoir retiré les barres obliques et décodé les entités, et aucun échappement ne l'en
 * empêcherait sans changer le texte. C'est l'interface qui n'en fait pas de lien dans le résultat
 * d'un outil (#367, point 1, `toolResultRemarkPlugins` dans `app/src/lib/markdown.tsx`) : n'y restent
 * liens que ceux écrits avec leurs crochets ou leurs chevrons ({@link markdownAutolink}).
 */

/** Les caractères qui ouvrent quelque chose dans une ligne de Markdown (voir plus haut). */
const DANS_LA_LIGNE = /[\\[\]`<&]/g;

/**
 * Ce qui, en tête de ligne, ferait un bloc : un titre (`#`), une citation (`>`), une liste (`-`, `+`,
 * `*`, `1.`, `1)`), un trait (`---`, `***`, `___`), le soulignement d'un titre (`===`, `---`), un bloc
 * de code (`~~~`), la ligne de séparation d'un tableau GFM (`|`, `:`, `-`). Précédé au plus
 * d'espaces.
 */
const DEBUT_DE_BLOC = /^([ \t]*)(?:([#>+\-*=_~|:])|(\d{1,9})([.)]))/;

/**
 * Le texte d'un lien Markdown qu'un connecteur écrit lui-même (`[texte](adresse)`), quand ce texte
 * vient d'un tiers : le sujet d'un courriel, le titre d'une invitation, le nom d'un fichier ou le
 * titre d'un document (revue de la PR 332, #328). Le lien doit mener à l'adresse que le connecteur a
 * écrite, et nulle part ailleurs. Quatre caractères du texte le détourneraient vers une adresse
 * choisie par le tiers, écrite dans la suite de la ligne (un nom d'expéditeur, un organisateur) :
 *  - `]` fermerait le texte du lien trop tôt ;
 *  - `\` échapperait la barre oblique posée devant un `]` : `Budget\](https://…)` ferme le lien ;
 *  - `` ` `` ouvrirait une zone de code qui avale `](adresse)` jusqu'au `` ` `` suivant ;
 *  - `<` ouvrirait une balise HTML brute qui fait de même, ou un lien automatique
 *    (`<https://…>`) imbriqué dans celui du connecteur.
 * `[` est échappé avec `]`, pour qu'aucun lien ne s'ouvre dans le texte, et `&` pour qu'aucune entité
 * n'y montre un caractère que le modèle ne lit pas (#346). Les fins de ligne et le nettoyage des
 * caractères invisibles restent à l'appelant (`cleanText`, `surUneLigne`, {@link markdownLinkTitle}).
 */
export function markdownLinkText(text: string): string {
  return text.replace(DANS_LA_LIGNE, "\\$&");
}

/**
 * Un champ court écrit par un tiers, au milieu d'une ligne que le connecteur écrit, hors du texte d'un
 * lien (#346) : un nom de pièce jointe, un sujet, un lieu, un Message-ID. Les mêmes caractères que
 * {@link markdownLinkText}. Le nettoyage des caractères invisibles et des fins de ligne est fait
 * avant (`surUneLigne`). Un champ qui ouvre une ligne passe par {@link markdownLine}.
 */
export function markdownText(text: string): string {
  return markdownLinkText(text);
}

/**
 * Un champ court écrit par un tiers qui ouvre une ligne, ou le contenu d'un élément de liste (#346) :
 * l'aperçu d'un courriel, un sujet ou un nom de fichier sans lien, le nom d'un fichier en tête d'un
 * refus. {@link markdownText}, plus une barre oblique devant ce qui ferait un bloc
 * ({@link DEBUT_DE_BLOC}) : `# Urgent` reste un texte, et non un titre ; `---` sous une ligne ne fait
 * pas de cette ligne un titre.
 */
export function markdownLine(text: string): string {
  return markdownBlockStart(markdownText(text));
}

/**
 * Une barre oblique devant ce qui, en tête de `text`, ferait un bloc ({@link DEBUT_DE_BLOC}), et
 * rien d'autre (#1632). Pour le contenu d'un élément de liste que le connecteur écrit lui-même, fait
 * de champs déjà passés par {@link markdownText} : {@link markdownLine} les échapperait une seconde
 * fois. Le tiret de la liste s'écrit devant le résultat, et n'est pas échappé.
 */
export function markdownBlockStart(text: string): string {
  return text.replace(
    DEBUT_DE_BLOC,
    (
      _tout,
      espaces: string,
      signe?: string,
      chiffres?: string,
      point?: string,
    ) => (signe ? `${espaces}\\${signe}` : `${espaces}${chiffres}\\${point}`),
  );
}

/**
 * Un nom écrit par un tiers, cité entre guillemets (`entreGuillemets`, #335), au milieu d'une ligne
 * de Markdown (#346, #358) : le nom d'un expéditeur, d'un destinataire, d'un organisateur.
 *
 * L'ÉCRAN MONTRE LA CITATION DE #335, TELLE QUELLE (#367, point 2). `entreGuillemets` échappe `"` et
 * `\` d'une barre oblique inverse : `Jean "JJ"` y devient `"Jean \"JJ\""`. Or le Markdown consomme
 * une barre oblique devant un signe de ponctuation : sans plus, l'écran montrait `"Jean "JJ""`. Un
 * nom comme `chef@ministere.test" <chef@ministere.test> "` y semblait alors suivi d'une adresse, hors
 * de ses guillemets. Chaque `\` et chaque `"` de l'INTÉRIEUR de la citation reçoit donc une barre
 * oblique, comme `[ ] ` < &` ({@link markdownLinkText}) : à l'écran, la citation revient entière,
 * ses barres obliques comprises.
 *
 * Le modèle lit la citation écrite en Markdown : `"Jean \\\"JJ\\\""`. Chaque `"` du nom y est précédé
 * de trois barres obliques, un nombre impair : il ne ferme pas la citation. Le dernier `"`, celui
 * qu'ajoute `entreGuillemets`, ne reçoit rien, et il est précédé d'un nombre pair de barres
 * obliques : c'est lui qui la ferme, pour le modèle comme à l'écran. Un nom sans `"` ni `\` ne change
 * pas (`"Bob Martin"`).
 *
 * L'ordre compte : échappé avant la citation, la barre oblique posée devant un `[` serait doublée par
 * `entreGuillemets`, et le `[` qui suit ouvrirait un lien.
 */
export function citationMarkdown(nom: string): string {
  const citation = entreGuillemets(nom);
  return `"${citation.slice(1, -1).replace(/[\\"[\]`<&]/g, "\\$&")}"`;
}

/** Une barre, `/` ou `\`, en clair ou encodée en pourcentages une fois ou plus (`%2F`, `%252F`). */
const BARRE = String.raw`(?:[/\\]|%(?:25)*(?:2f|5c))`;

/**
 * Les sosies du point que le parseur d'URL ramène à `.` (#1037) : U+3002 `。`, U+FF0E `．` et
 * U+FF61 `｡`. `URL` lit un nom d'hôte selon UTS 46, qui les change en point :
 * `new URL("http://stockage。ministere。test/x").hostname` vaut `stockage.ministere.test`. Aucun
 * autre caractère ne l'est : essayé avec Bun 1.4.5 sur chaque point de code, entre deux lettres
 * d'un nom. Écrits pour une classe de caractères.
 */
const SOSIES_DU_POINT = String.raw`\u3002\uFF0E\uFF61`;

/**
 * Le point d'un nom d'hôte ou d'une adresse IPv4, en clair (#1037) : `.`, ou l'un de ses sosies
 * ({@link SOSIES_DU_POINT}).
 */
const POINT_EN_CLAIR = `[.${SOSIES_DU_POINT}]`;

/**
 * Le même point, encodé en pourcentages, une fois ou plus (#1037) : `%2E`, et les octets UTF-8 de
 * chaque sosie, `%E3%80%82`, `%EF%BC%8E` et `%EF%BD%A1`. `URL` décode un nom d'hôte avant de le
 * lire : `stockage%E3%80%82ministere%E3%80%82test` et `stockage%2Eministere%2Etest` désignent
 * `stockage.ministere.test`, et `encodeURIComponent` écrit ainsi un sosie, mais laisse le point.
 */
const POINT_ENCODE = `%(?:25)*(?:2e|e3%(?:25)*80%(?:25)*82|ef%(?:25)*b(?:c%(?:25)*8e|d%(?:25)*a1))`;

/**
 * Le point d'un nom d'hôte ou d'une adresse IPv4 (#1037), en clair ou encodé
 * ({@link POINT_EN_CLAIR}, {@link POINT_ENCODE}). Partout où la règle lit un nom à point, une
 * adresse IPv4 ou un point final, elle le lit ainsi, avec ou sans fin de ligne.
 */
const POINT = `(?:${POINT_EN_CLAIR}|${POINT_ENCODE})`;

/**
 * Un nom d'hôte : au moins un point ({@link POINT}), et une dernière étiquette faite de lettres
 * seules (`fr`, `test`) ou en punycode (`xn--…`). Une version (`v0.2.12`) ou une adresse IP n'en
 * sont pas.
 */
const NOM_D_HOTE = `(?:[a-z0-9_-]+${POINT})+(?:[a-z]{2,63}|xn--[a-z0-9-]+)`;

/** Le nom d'hôte de {@link NOM_D_HOTE}, à points simples seulement (`.`), comme avant #1037. */
const NOM_A_POINTS_SIMPLES = String.raw`(?:[a-z0-9_-]+\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]+)`;

/**
 * Le `%` du dernier octet d'un point encodé ({@link POINT_ENCODE}), lu juste devant cet octet
 * (#1037) : `%` devant `2E`, ou devant `82`, `8E` ou `A1` quand les deux premiers octets du même
 * sosie le précèdent (`%E3%80%`, `%EF%BC%`, `%EF%BD%`), avec ou sans `25`. Le `%` d'un autre
 * caractère encodé n'en est pas un, même s'il finit par le même octet : `%3D`, `%22`, `%40`, le
 * `%82` de `あ` (`%E3%81%82`) ou celui de `т` (`%D1%82`).
 */
const POURCENT_DU_DERNIER_OCTET = `(?:%(?=(?:25)*2e)|%(?:25)*e3%(?:25)*80%(?=(?:25)*82)|%(?:25)*ef%(?:25)*b(?:c%(?=(?:25)*8e)|d%(?=(?:25)*a1)))`;

/**
 * Ce qui, juste devant un caractère, en fait la suite d'un nom (#1037) : un sosie du point après
 * une lettre, un chiffre, `_` ou `-` (`stockage。`), comme un point ({@link DEBUT_D_HOTE}), ou le
 * `%` du dernier octet d'un point encodé ({@link POURCENT_DU_DERNIER_OCTET}, `stockage%2E`,
 * `stockage%E3%80%82`). Un nom à point ({@link NOM_D_HOTE}) ne commence pas là : sans quoi
 * `a。a。a。…` ou `a%2Ea%2E…` le relirait depuis chaque étiquette, et 20 000 unités prendraient
 * des secondes. Un nom à points simples y commence encore ({@link NOM_A_POINTS_SIMPLES}), comme
 * avant #1037 : `/depot。stockage.ministere.test#jeton` reste tu, même si la barre empêche le
 * nom de commencer à `depot`. Le `%` d'un autre caractère encodé laisse un nom commencer derrière
 * lui, comme devant `.` : une adresse à sosies que `encodeURIComponent` a écrite dans une requête
 * imbriquée (`next%3Dstockage%E3%80%82ministere%E3%80%82test%2Fx%3Fsig%3D…`), ou qui suit `%22`,
 * `%40`, `%20` ou un `%` seul (`100%stockage%2Eministere%2Etest/x?sig=…`), est tue (revue de la
 * PR 1042). Il ne fait rien relire : derrière le `%` du premier ou du deuxième octet d'un sosie
 * encodé, l'étiquette (`E3`, `80`) est suivie d'un `%` qui n'ouvre pas un point, et le nom
 * s'arrête aussitôt. Un sosie qui suit un autre caractère finit une phrase, japonaise ou chinoise,
 * et un nom peut commencer après lui (`接続できません。stockage。ministere。test/x?sig=…`).
 */
const DANS_UN_NOM = `(?:${POURCENT_DU_DERNIER_OCTET}|[a-z0-9_-][${SOSIES_DU_POINT}])`;

/**
 * Le point final d'un nom, celui de la racine du DNS (#1031) : `stockage.ministere.test.` désigne
 * le même hôte que `stockage.ministere.test`, `minio.` que `minio`, et un navigateur ou `fetch` lit
 * `10.0.0.5.` comme `10.0.0.5`. Facultatif, entre le nom et son port, son chemin, sa requête ou
 * son ancre : `stockage.ministere.test./x?sig=…`, `minio.:9000/x#…`, `10.0.0.5.#…`. Une phrase
 * qui finit par un nom ne porte pas d'adresse pour autant : ni port, ni chemin, ni requête, ni ancre
 * ne suit le point de `getaddrinfo ENOTFOUND docs.exemple.fr. Retrying`, qui reste recopié. Un
 * seul point : `hote.fr../x?sig=…` reste recopié, aucun hôte ne se résout ainsi (Bun répond
 * `getaddrinfo ENOTFOUND localhost..`, revue de la PR 1036). Depuis #1037, un sosie du point ou un
 * point encodé ({@link POINT}) : `stockage.ministere.test。/x?sig=…`, `minio%2E:9000/x#…`.
 */
const POINT_FINAL = `${POINT}?`;

/** Une adresse IPv4 : quatre nombres, séparés par des points ({@link POINT}, #1037). */
const IPV4 = String.raw`(?:\d{1,3}${POINT}){3}\d{1,3}`;

/**
 * Un nom d'hôte sans point (#514, point 1) : `localhost`, ou le nom d'un service de Compose
 * (`minio`, `lasuite_minio`). Il commence par une lettre : une heure (`10:30:00`) n'en est pas un.
 */
const NOM_SANS_POINT = "[a-z][a-z0-9_-]*";

/**
 * Le port d'un nom d'hôte sans point : deux chiffres au moins. Un service n'écoute pas sur un port
 * d'un chiffre, et `retry:1/3` ou `page:2/10` n'en ont pas.
 */
const PORT_A_DEUX_CHIFFRES = String.raw`:\d{2,5}`;

/** Des chiffres jusqu'à la fin du mot, au plus suivis d'une ponctuation de fin. */
const NOMBRE_FINAL = String.raw`\d+[.,;:!?)\]}'"]*(?:\s|$)`;

/**
 * Une colonne (#558) : `col:` ou `column:`, puis des chiffres jusqu'à la fin du mot, au plus suivis
 * d'une ponctuation de fin. Sans `?` (revue de la PR 995) : `minio:9000/col:5?`, une fin de ligne,
 * puis `X-Amz-Signature=…`, est une adresse coupée après son `?`, et reste tue.
 */
const COLONNE = String.raw`col(?:umn)?:\d+[.,;:!)\]}'"]*(?:\s|$)`;

/**
 * Un compte ou une fraction après la barre (`retry:10/20`) : rien que des chiffres jusqu'à la fin du
 * mot, au plus suivis d'une ponctuation de fin. Ce n'est pas un chemin.
 *
 * De même pour une colonne (#558, {@link COLONNE}) : `line:12/col:5`, la position d'une erreur
 * d'analyse. Dans le mot, rien de plus ne sort : le mot est fixé, et un chemin fait de chiffres
 * seuls passait déjà. `minio:9000/col:5/x`, `minio:9000/col:5?sig=…`, `minio:9000/col:5?`,
 * `minio:9000/col5` et `minio:9000/jeton:5` restent des adresses. Hors du mot, l'exception ne vaut
 * que si rien d'autre dans le texte ne peut porter une adresse ({@link EXCEPTION_ET_OUVERTURE}).
 */
const FRACTION = `(?:${COLONNE}|${NOMBRE_FINAL})`;

/**
 * Une clé suivie de `=` après un `?` ou un `#` : la requête ou l'ancre qui porte une valeur (#514).
 * La clé a 64 caractères au plus, ni blanc, ni `<`, `>` ou `!`, et le `=` n'est pas doublé : une
 * comparaison (`a?.b==c`, `a?.b!==c`, `a?.b<=c`) ou un regard en arrière d'une expression régulière
 * (`(?<=a)`) n'en sont pas. Aucune clé de requête réelle n'a ces caractères.
 */
const CLE_ET_VALEUR = String.raw`[?#][^\s=<>!]{1,64}=(?!=)`;

/**
 * Un `?` seul (#558) : suivi de ponctuations de fin, puis d'un blanc ou de la fin du texte (`id=?`,
 * `id=?;`, `config.json?)`). Il ne porte rien. Un caractère de contrôle n'est pas un blanc (U+FFFD,
 * {@link DEBUT_DE_MOT}) : `?`, VT, `jeton` n'est pas un `?` seul.
 */
const QUESTION_FINALE = String.raw`\?[.,;:)\]}'"]*(?:\s|$)`;

/**
 * Les paramètres d'une requête SQL écrite sans blanc (#558) : `?,b=?`, une clé qui commence par une
 * virgule, puis `=` et un `?` seul ({@link QUESTION_FINALE}). Lu depuis le premier `?` de
 * `UPDATE t SET a=?,b=? WHERE id=?`, qui est donc recopié.
 *
 * Sans hôte, une clé dont la valeur n'est qu'un `?` ne montre rien de plus que la clé seule
 * (`/x?cle`), que la requête seule (#514, point 4) ne reconnaît pas. La virgule est exigée (revue de
 * la PR 995) : `/x?sig=?`, une fin de ligne, puis `jeton`, porte `?jeton` dans la valeur de `sig`, et
 * reste tu. Aucune clé de requête réelle ne commence par une virgule. Un `?` suivi d'autre chose
 * qu'un blanc n'est pas un paramètre : `?,code=?,jeton` porte `jeton` dans la valeur de `,code`, et
 * `SET a=?,b=?,c=?` reste tu. Le reste du texte ne doit rien ouvrir
 * ({@link EXCEPTION_ET_OUVERTURE}). Après un hôte, rien ne change : `hote.fr?,b=?` reste une
 * adresse ({@link OUVERTURE}).
 */
const PARAMETRE_SQL = String.raw`\?,[^\s=<>!]{0,63}=${QUESTION_FINALE}`;

/**
 * Un `?` ou un `#` qui ouvre une requête ou une ancre.
 * - Suivi d'autre chose qu'un blanc, un point, une ponctuation de fin, un guillemet ou un second `?`
 *   (revue de la PR 491). Bun 1.4.3 recopie l'expression en cause, chaînage optionnel compris :
 *   `(evaluating 'response.data?.items.length')` n'est pas une adresse, ni
 *   `(did you mean config.json?)`. Le reste ouvre bien une requête ou une ancre, et reste reconnu :
 *   `?état=`, `?&sig=`, `?[sig]=`, `#/cb?code=` (la route d'une application), `#!/`. Une liste de
 *   ce qui ouvre (lettres, chiffres, `%`, `-`) laisserait fuir ceux-là. Une ancre seule en est une :
 *   sur le doute, rien ne sort (`hote.fr#<jeton>`), et `README.md#installation` est tu à tort.
 * - Suivi d'une clé et de `=` ({@link CLE_ET_VALEUR}), quoi que la clé commence (#514, ajout du
 *   pilote) : `?.sig=`, `#?code=`, qu'un point ou un second `?` laissaient passer depuis la revue
 *   de la PR 491. Le `?.` que Bun recopie n'a pas de `=` derrière lui.
 */
const OUVERTURE = String.raw`(?:[?#][^\s.,;:)\]}'"?]|${CLE_ET_VALEUR})`;

/**
 * Un chemin, une requête ou une ancre encodés en pourcentages, une fois ou plus (#514, point 5) :
 * `%2F`, `%5C`, `%3F`, `%23`. `stockage.exemple.fr%2Fdepot%3FX-Amz-Signature%3D…` porte la requête de
 * l'adresse en clair.
 */
const SUITE_ENCODEE = "%(?:25)*(?:2f|5c|3f|23)";

/**
 * Ce qui fait d'un hôte une adresse : un chemin (`/` ou `\`), une requête (`?`) ou une ancre (`#`) qui suit,
 * en clair ou encodés.
 */
const REQUETE = String.raw`(?:[/\\]|${OUVERTURE}|${SUITE_ENCODEE})`;

/**
 * Le nombre d'un bloc d'adresses (`10.0.0.0/8`) : un ou deux chiffres après la barre, puis
 * seulement des ponctuations de fin (`.`, `,`, `)`…), et un blanc ou la fin du texte.
 */
const BLOC = String.raw`\d{1,2}[.,;:!?)\]}'"]*(?:\s|$)`;

/**
 * Le début d'un hôte écrit sans schéma : rien devant qui le continuerait (une lettre, un chiffre,
 * `_`, `-`, un point), ni une barre, sans quoi un chemin de fichier (`/app/pdf.js/build`) serait
 * une adresse. Un `@` ou un `:` devant comptent : `nom:secret@hote.fr/…` est une adresse.
 */
const DEBUT_D_HOTE = String.raw`(?<![\w.\-/\\])`;

/**
 * Une adresse IPv6 entre crochets (#514, point 2) : des chiffres hexadécimaux et au moins deux
 * deux-points, 45 caractères au plus, puis une zone facultative (`%eth0`). `items[0]` ou `[a:b]`
 * n'en sont pas, et `a[1:2:3]` non plus : le crochet commence un mot ({@link DEBUT_D_HOTE}).
 */
const IPV6 = String.raw`\[(?=[0-9a-f.]{0,45}:[0-9a-f.]{0,45}:)[0-9a-f:.]{2,45}(?:%[\w.~-]{1,32})?\]`;

/**
 * Le début d'un mot : le début du texte, un blanc, ou un guillemet, une parenthèse, un crochet ou
 * une accolade ouvrants, une virgule, un point-virgule, `=`. Une forme qui n'a ni schéma ni hôte
 * pour la marquer ne se lit qu'à partir de là : chaque caractère n'ouvre pas une lecture.
 *
 * Et U+FFFD (#558) : `cleanText` y change chaque caractère de contrôle qui n'est ni une tabulation
 * ni une fin de ligne (VT, FF, NUL, les autres contrôles C0 et C1, DEL), comme une demi-paire
 * isolée. Une fin de ligne (LF, CR, CRLF, NEL, LS, PS) devient une espace (`surUneLigne`) ; un VT
 * ou un FF, qu'un terminal lit aussi comme un saut, laissait passer la requête d'un hôte qu'il
 * séparait de son port ou de son chemin (`minio`, VT, `:9000/x?sig=…`). Il compte désormais comme
 * elle.
 */
const DEBUT_DE_MOT = String.raw`(?<![^\s"'(<\[{,;=\uFFFD])`;

/**
 * Un compte et son secret devant un hôte (#514, point 3) : `nom:secret@`. Le nom n'a pas de
 * deux-points, le secret peut en avoir ; 64 et 128 caractères au plus.
 */
const COMPTE_ET_SECRET = String.raw`[^\s:@/\\]{1,64}:[^\s@/\\]{1,128}@`;

/**
 * Un `?` qui n'ouvre rien, où qu'il soit dans le texte (#558) :
 * - le premier de paramètres de SQL ({@link PARAMETRE_SQL}) ;
 * - le second : la valeur de la clé qui commence par une virgule (`?,b=?`), suivie de ponctuations
 *   de fin, puis d'un blanc ou de la fin du texte ({@link QUESTION_FINALE}) ;
 * - le dernier signe du texte, au plus suivi de ponctuations de fin (`did you mean config.json?`,
 *   `WHERE id=?`).
 *
 * Un autre `?` suivi d'un blanc ouvre (revues de la PR 995) : `stockage.exemple.fr?` ou
 * `minio:9000/5?`, une fin de ligne, puis la requête, est une adresse coupée après son `?` ; la
 * valeur `?` d'une autre clé, puis la suite de la valeur à la ligne (`X-Amz-Signature=?`, une fin
 * de ligne, puis le jeton), aussi. `WHERE id=? AND c=?` ouvre donc : avec une exception, le
 * message reste tu, comme avant #558.
 */
const QUESTION_SEULE = String.raw`(?:${PARAMETRE_SQL}|(?<=\?,[^\s=<>!]{0,63}=)${QUESTION_FINALE}|\?[.,;:)\]}'"]*$)`;

/**
 * Les sosies pleine chasse et petits de `#`, `%`, `&`, `/`, `=`, `?`, `@` et `\` (revue de la
 * PR 995) : `？`, `＃`, `＠`, `﹖`… Le nettoyage ne les ramène pas à leur forme simple, et ils
 * passent sous les yeux du modèle comme elle.
 *
 * Seulement ces formes-là. D'autres sosies, que NFKC ne ramène pas à leur forme simple (U+2215
 * `∕`, U+2044 `⁄`, U+2047 `⁇`, U+266F `♯`…), passent avec une exception : aucune adresse réelle ne
 * les porte, et la règle ne les voit nulle part ailleurs.
 */
const SOSIES = String.raw`\uFF03\uFF05\uFF06\uFF0F\uFF1D\uFF1F\uFF20\uFF3C\uFE56\uFE5F\uFE60\uFE66\uFE68\uFE6A\uFE6B`;

/**
 * Ce qui peut porter une adresse, ou la continuer après une fin de ligne, où qu'il soit dans le
 * texte (#558, revue de la PR 995) :
 * - un `#`, un `@`, un `&`, une barre inverse, ou leurs sosies ({@link SOSIES}) ;
 * - un `=` qui ne précède pas un `?` (`sig=jeton`, et non `id=?`, dont le `?` se lit à part) ;
 * - toute barre, sauf celle d'une exception (`line:12/col:5`) :
 *   - une barre qui ne suit pas le port d'un nom sans point (`line:12`), même devant une colonne
 *     (#1002, dernière revue de la PR 995) : une barre au début d'un mot (`/1234`, une fin de ligne,
 *     puis la suite du segment, troisième revue de la PR 995), `depot/1234` ou `10.0.0.5/12`, mais
 *     aussi `depot/col:5`, une fin de ligne, puis la suite. Le nom du segment `col:5` n'est sans
 *     secret qu'après le port d'un nom sans point ;
 *   - une barre qui ne précède pas une colonne ({@link COLONNE}), fraction comprise (quatrième revue
 *     de la PR 995) : `minio:9000/1234`, une fin de ligne, puis la suite du segment, est un chemin
 *     coupé à la ligne. `retry:1/3`, à côté d'une exception, reste tu comme avant #558 ;
 * - un `%`, quoi qu'il précède (`%3F`, `%40`, `%5C`…) : `%2`, une fin de ligne, puis `F1234`, est un
 *   caractère encodé coupé à la ligne (quatrième revue de la PR 995) ;
 * - un `?` qui n'est pas seul ({@link QUESTION_SEULE}).
 */
const OUVRE = String.raw`(?:[#@&%\\${SOSIES}]|=(?!\?)|(?<!${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES})/|/(?!${COLONNE})|(?!${QUESTION_SEULE})\?)`;

/**
 * Une exception de #558, où qu'elle soit dans le texte : une colonne après le port d'un nom sans
 * point ({@link COLONNE}), ou des paramètres de SQL ({@link PARAMETRE_SQL}). Avant #558, la règle
 * y voyait une adresse.
 */
const EXCEPTION = `(?:${DEBUT_D_HOTE}${NOM_SANS_POINT}${PORT_A_DEUX_CHIFFRES}/${COLONNE}|${PARAMETRE_SQL})`;

/**
 * Escouade (#558, revues de la PR 995) : une exception de #558 ({@link EXCEPTION}) et, ailleurs
 * dans le texte, ce qui peut porter une adresse ou la continuer ({@link OUVRE}). Les deux exceptions
 * recopient un message que la règle taisait avant. Elles ne valent que si rien d'autre dans le
 * texte ne peut porter une adresse.
 *
 * Pourquoi : la règle a des trous connus, qu'une fin de ligne laisse voir ou qu'elle laisse passer
 * seuls (« Ce qu'elle ne voit pas », `docs/guide/rssi.md`) : une clé vide (`?=jeton`), une clé
 * seule (`/x?jeton`), une ancre sans clé (`#jeton`), un hôte et son `?` puis, à la ligne, un mot,
 * un chemin seul ou coupé à la ligne (`/1234` ou `minio:9000/1234`, puis la suite du segment), une
 * requête encodée, même coupée à la ligne (`%2`, puis `F…`), un compte et son mot de passe devant un
 * hôte sans port (`nom:secret@hote.fr`). Avant #558, un message qui portait aussi
 * `minio:9000/col:5` ou `?,b=?` était tu par ce faux positif, et le trou ne se voyait pas. Une
 * exception ne le montre pas : `minio:9000/col:5`, une fin de ligne, puis `?=jeton`, reste tu.
 *
 * Ce que la règle taisait avant #558, et qu'une exception laisse encore passer, sans aucun de ces
 * signes :
 * - un mot qui entoure l'exception : `minio:9000/col:5`, une fin de ligne, puis `abcdef`. Il ne se
 *   lit ni comme un chemin, ni comme une requête, et ne continuerait une adresse que dans le nom du
 *   segment `col:5`, où aucun secret ne vit : un jeton dans un chemin a son propre segment, après
 *   une barre, et toute autre barre ouvre (quatrième revue de la PR 995) ;
 * - la valeur de la clé qui commence par une virgule, continuée à la ligne : `?,b=?`, une fin de
 *   ligne, puis un mot. Aucune clé de requête réelle ne commence par une virgule ;
 * - les sosies que NFKC ne ramène pas à leur forme simple ({@link SOSIES}).
 *
 * Lue une fois, depuis le début du texte : deux lectures, chacune en un passage. Au registre, le
 * morceau d'une exception compte comme un morceau à adresse, et, si le texte en porte une, le
 * premier morceau qui peut porter une adresse aussi ({@link messageDuReseau}) : le registre coupe
 * au moins là où il coupait avant #558.
 */
const EXCEPTION_ET_OUVERTURE = String.raw`^(?=[\s\S]*?${EXCEPTION})(?=[\s\S]*?${OUVRE})`;

/**
 * Une fin de ligne au milieu d'une adresse (#1002) : un blanc ou plus, puisque `surUneLigne` change
 * chaque fin de ligne en espace, ou U+FFFD, que `cleanText` met à la place d'un autre caractère de
 * contrôle ({@link DEBUT_DE_MOT}).
 */
const COUPURE = String.raw`[\s\uFFFD]+`;

/**
 * Le premier caractère d'une coupure ({@link COUPURE}), seul : un regard en avant n'a besoin que de
 * lui. Écrit avec la coupure entière, il la relisait jusqu'au bout à chacune de ses places, et une
 * suite de 20 000 blancs ou contrôles prenait 350 ms au modèle, et bien plus au registre (revue de
 * la PR 1026).
 */
const DEBUT_DE_COUPURE = String.raw`(?=[\s\uFFFD])`;

/**
 * Une barre encodée (`%2F`, `%5C`, {@link BARRE}) coupée par une fin de ligne après son `%` ou
 * après son premier chiffre (#1002, revue de la PR 1026) : `%`, une fin de ligne, puis `2F…`, ou
 * `%2`, une fin de ligne, puis `F…`. Une coupure dans un `%25` n'est pas lue.
 */
const BARRE_ENCODEE_COUPEE = String.raw`%(?:25)*(?:${COUPURE}(?:2f|5c)|[25]${COUPURE}[fc])`;

/**
 * `./` et `../` au début du mot, seulement devant un chemin qui porte une clé (#1038).
 * Ne pas prendre le point final d’une phrase pour un chemin, ni masquer `./src/x.ts#L12`.
 */
const POINTS_RELATIFS = String.raw`(?:\.{1,2}(?=/))`;

/**
 * Un chemin dans un mot (#1002) : une barre, puis 2 048 caractères au plus, sans blanc, sans `?` ni
 * `#`, et sans U+FFFD, qui est une autre coupure ({@link COUPURE}) : une seule lecture par chemin.
 */
const CHEMIN = String.raw`[/\\][^\s?#\uFFFD]{0,2048}`;

/**
 * Ce qui, après un hôte ou un morceau d'hôte passé à la ligne, fait l'adresse (#1002) : un chemin
 * facultatif, puis un `?` ou un `#` qui ouvre une requête ou une ancre, avec ou sans clé
 * ({@link OUVERTURE} : `#jeton`, `?jeton`, `?=jeton`, `?sig=…`), ou une suite encodée
 * ({@link SUITE_ENCODEE}). Un `?` ou un `#` suivi de U+FFFD n'ouvre rien ici : U+FFFD est une autre
 * coupure. Un chemin seul n'en fait pas une : il ne se distingue pas d'un chemin de fichier qu'un
 * message cite (`/app/src/x.ts`).
 */
const REQUETE_OU_ANCRE = String.raw`(?:${CHEMIN})?(?:[?#][^\s.,;:)\]}'"?\uFFFD]|${CLE_ET_VALEUR}|${SUITE_ENCODEE})`;

/**
 * La fin d'un mot qui finit par un hôte (#1002) : la dernière étiquette d'un nom à point, faite de
 * lettres (`stockage.ministere.test`, ou `.ministere.test` quand le nom est lui-même passé à la
 * ligne), une adresse IPv4 ou IPv6, un nom sans point suivi de son port, même commencé avant la
 * fin de ligne (`minio:9000`, `minio:9`, `minio:`), ou un port au début d'un mot (`:9000`). Puis un port,
 * même commencé (`hote.fr:`, `hote.fr:84`), et un segment de chiffres seuls, qu'un bloc ou une
 * fraction laissent hors de l'adresse (`10.0.0.5/12`, `minio:9000/12` ou `minio:9000\12`), suivi ou non d'une
 * ponctuation, comme un bloc (`10.0.0.5/12.`, revue de la PR 1026). Un nom à point, une adresse
 * IPv4 ou un nom sans point peuvent finir par leur point final ({@link POINT_FINAL}, #1031) :
 * `stockage.ministere.test.`, `10.0.0.5.`, `minio.:9000`.
 */
const FIN_D_HOTE = String.raw`(?:${POINT}(?:[a-z]{2,63}|xn--[a-z0-9-]+)${POINT_FINAL}|${DEBUT_D_HOTE}(?:${IPV4}${POINT_FINAL}|${IPV6}|${NOM_SANS_POINT}${POINT_FINAL}(?=:(?:\d{2}|\d?${COUPURE}\d)))|${DEBUT_DE_MOT}(?=:\d))(?::\d{0,5})?(?:[/\\]\d{1,5}[.,;:!)\]}'"]*)?`;

/**
 * Ce après quoi un point passé à la ligne continue l'adresse (#1031, revue de la PR 1036) : la
 * dernière étiquette d'un nom à point ou une adresse IPv4, sans port, dont il est le point final
 * (`hote.fr`, une fin de ligne, puis `./x#jeton`) ; ou un segment de chiffres, qu'il continue
 * (`minio:9000/12`, une fin de ligne, puis `./x#…`). Après un port ou une adresse IPv6, ce point ne
 * peut pas être celui d'un hôte : `URL` refuse `minio:9000./x` et `[fd00::1]./x`, et
 * `listening on minio:9000 ./src/x.ts#L12` reste recopié. Le premier caractère est lu d'abord, seul
 * (un point, un sosie, `%`, une lettre, un chiffre, `[` ou `:`) : une suite de blancs ne relit pas
 * {@link FIN_D_HOTE} à chacune de ses places. Depuis #1037, chacun de ces points, et celui qui
 * commence la ligne, peut être un sosie ou un point encodé ({@link POINT}) : `hote。fr`, une fin de
 * ligne, puis `。/x#jeton`. Un point suivi d'un port ne passe pas par là : il se lit seul, avec le
 * port au début d'un mot qu'il précède ({@link SUITE_A_LA_LIGNE}).
 */
const AVANT_UN_POINT_FINAL = String.raw`(?=[.${SOSIES_DU_POINT}%\w\[:])(?:${POINT}(?:[a-z]{2,63}|xn--[a-z0-9-]+)|${DEBUT_D_HOTE}${IPV4}|${FIN_D_HOTE}(?<=[/\\]\d{1,5}))`;

/**
 * Escouade (#1002) : une adresse qu'une fin de ligne, ou un autre caractère de contrôle, coupe en
 * deux mots dont aucun n'en porte une seul. La requête seule (#514, point 4) ne lit qu'une clé et
 * sa valeur, au début d'un mot ; ici, ce que porte le mot d'avant, un hôte, un morceau d'hôte ou un
 * chemin, dit que la suite est une adresse, et une ancre ou une requête sans clé (`#jeton`), ou à
 * clé vide (`?=jeton`), en est une :
 * - un hôte, puis, à la ligne, son port, son chemin, puis sa requête ou son ancre : `hote.fr`, une
 *   fin de ligne, puis `#jeton`, `/f/ID#cle`, `/f?jeton` ou `/x?=jeton` ; `minio:`, une fin de
 *   ligne, puis `9000/x#jeton` ;
 * - un hôte et son `#`, puis, à la ligne, un mot ; ou son `?` et le début d'une clé, puis, à la
 *   ligne, la fin de la clé et `=` (`hote.fr?`, une fin de ligne, puis `sig=…` ; `hote.fr?,`, une
 *   fin de ligne, puis `sig=?…`). Un `?` suivi d'un mot sans `=` reste une question
 *   (`is it config.json? (y/n)`) ;
 * - un hôte et un `%`, puis, à la ligne, le reste du caractère encodé (`hote.fr%2`, une fin de
 *   ligne, puis `Fdepot%3Fsig%3D…`) ;
 * - les deux barres d'une adresse sans schéma, coupées entre elles (`/`, une fin de ligne, puis
 *   `/hote.fr/x`) ou dans l'une d'elles encodée (`%2F%`, une fin de ligne, puis `2Fminio%2F…`,
 *   {@link BARRE_ENCODEE_COUPEE}) ; deux barres, droites, inverses ou encodées, puis, à la ligne,
 *   un nom sans point, son chemin ou non, puis sa requête ou son ancre (`//`, une fin de ligne,
 *   puis `minio/x?…` ou `minio?…` ; `\\`, une fin de ligne, puis `srv#…` ; `%2F%2F`, une fin de
 *   ligne, puis `minio%2Fcb%3F…`) ; deux barres inverses, puis, à la ligne, un nom et une barre
 *   inverse (`\\`, une fin de ligne, puis `srv.ministere.test\partage`) ;
 * - un schéma coupé (`http`, une fin de ligne, puis `s:minio/x?…`) ;
 * - un port au début d'un mot, puis sa requête ou son ancre : `minio`, une fin de ligne, puis
 *   `:9000/x#jeton` ;
 * - une fin de ligne dans le nom, puis le reste du nom, sa requête ou son ancre : `stockage`, une
 *   fin de ligne, puis `.ministere.test/x?sig=…` ; `stockage.ministere.` ou `10.0.`, une fin de
 *   ligne, puis `test/x?sig=…` ou `0.5:8443/auth?state=…` ; `stockage.xn--p1`, une fin de ligne,
 *   puis `ai/x?…` ; `10.0.0.1`, une fin de ligne, puis `2:8443/auth?state=…` ; `lasuite`, une fin
 *   de ligne, puis `_minio:9000/x?…` (la suite d'un nom sans point, avec son port, qui commence par
 *   `_` ou `-` ; devant un chiffre, elle ne se distingue pas d'une heure, `slot 10:30/11:30`) ;
 *   `[fd00::1` ou `[fe80::1%25eth`, une fin de ligne, puis `]:8443/auth?state=…` ou `0]:8443/…`. Un
 *   mot qui finit par un nombre après un point (`v1.2`) n'est lu comme un morceau d'hôte que devant
 *   un nombre ou un nom à point : `v1.2`, un blanc, puis `issue#42`, reste recopié ;
 * - un chemin au début d'un mot, puis, à la ligne, la suite du chemin et une clé et sa valeur
 *   (`redirect_uri=/c`, une fin de ligne, puis `b?code=…`) ; ou le chemin et le début de la clé,
 *   puis, à la ligne, la fin de la clé et `=` (`/cb#access`, une fin de ligne, puis
 *   `_token=…`).
 *
 * Partout où une forme lit un nom à point, une adresse IPv4 ou un nom sans point, il peut finir par
 * son point final ({@link POINT_FINAL}, #1031), et la fin de ligne tomber avant ou après ce point :
 * `hote.fr.`, une fin de ligne, puis `#jeton` ; `hote.fr`, une fin de ligne, puis `./x#jeton` ;
 * `minio`, une fin de ligne, puis `.:9000/x#jeton` ; `stockage.ministere.`, une fin de ligne, puis
 * `test./x#jeton` ; `lasuite`, une fin de ligne, puis `_minio.:9000/x#jeton`. Un point au début de
 * la ligne, suivi d'un chemin, d'une requête ou d'une ancre, n'est lu que derrière ce qu'il peut
 * continuer ({@link AVANT_UN_POINT_FINAL}) : un nom à point ou une adresse IPv4 sans port, ou un
 * segment de chiffres. Suivi d'un port, il se lit seul, avec ce port au début d'un mot, quel que
 * soit le mot d'avant : `listening on minio:9000`, une fin de ligne ou un blanc, puis `.:80/x#y`,
 * est tu (#1037, suite de la revue de la PR 1036).
 *
 * Depuis #1037, chaque point de ces formes, dans le nom, l'adresse IPv4 ou le point final, peut
 * être un sosie ou un point encodé ({@link POINT}) : `stockage`, une fin de ligne, puis
 * `。ministere。test/x?sig=…` ; `hote%2Efr`, une fin de ligne, puis `#jeton`.
 *
 * Chaque forme passe une seule coupure : le registre, qui lit chaque morceau seul, lit aussi chaque
 * morceau avec celui qui le précède ({@link messageDuReseau}). Ce qu'aucune ne lit est nommé dans
 * le guide du RSSI (« Ce qu'elle ne voit pas ») : un chemin seul, une question, un compte et son
 * secret séparés de leur hôte, deux coupures ou plus, une requête sans hôte ni chemin coupée avant
 * une clé, un nom sans point coupé devant un chiffre (`minio`, une fin de ligne, puis
 * `2:9000/x?…`, qui a la forme de `slot 10:30/11:30`), une barre encodée deux fois coupée dans son
 * `%25` (`%252F%2`, une fin de ligne, puis `52Fminio%252F…`). Une coupure dans les octets encodés
 * d'un point est lue sans forme à elle (revue de la PR 1042) : le reste du nom en est un, et le
 * `%` qui suit la fin de ligne n'est plus celui du dernier octet d'un point encodé
 * ({@link DANS_UN_NOM}) : `stockage%E3%80`, une fin de ligne, puis
 * `%82ministere%E3%80%82test/x?sig=…`, comme `stockage%2`, une fin de ligne, puis
 * `Eministere%2Etest/x?sig=…`.
 */
const SUITE_A_LA_LIGNE = [
  `${FIN_D_HOTE}${COUPURE}:?\\d{0,5}${REQUETE_OU_ANCRE}`,
  String.raw`${AVANT_UN_POINT_FINAL}${COUPURE}${POINT}:?\d{0,5}${REQUETE_OU_ANCRE}`,
  String.raw`${FIN_D_HOTE}(?:#${COUPURE}[^\s\uFFFD]|\?[^\s=<>!?]{0,63}${COUPURE}[^\s=<>!?]{0,64}=(?!=)|%(?:25)*(?:${COUPURE}[235]|[23]${COUPURE}[f35]|5${COUPURE}c))`,
  `${BARRE}${COUPURE}${BARRE}[^\\s/\\\\]`,
  String.raw`(?:${BARRE}${BARRE_ENCODEE_COUPEE}|${BARRE_ENCODEE_COUPEE}${BARRE})[^\s/\\]`,
  String.raw`${BARRE}${BARRE}${COUPURE}${NOM_SANS_POINT}${POINT_FINAL}(?::\d{0,5})?${REQUETE_OU_ANCRE}`,
  String.raw`\\\\${COUPURE}[^\s/\\]+\\`,
  String.raw`(?<![a-z0-9])(?:h${COUPURE}ttps?|ht${COUPURE}tps?|htt${COUPURE}ps?|http${COUPURE}s?|https${COUPURE})(?::|%(?:25)*3a)`,
  `${DEBUT_DE_MOT}${POINT_FINAL}:\\d{2,5}${REQUETE_OU_ANCRE}`,
  String.raw`[a-z0-9_-]${COUPURE}(?:${POINT}[a-z0-9_-]+)+${POINT_FINAL}(?::\d{0,5})?${REQUETE_OU_ANCRE}`,
  String.raw`[a-z0-9_-]${POINT}(?:[a-z0-9_-]*[a-z_-]|xn--[a-z0-9-]*)?${COUPURE}[a-z0-9_-]+(?:${POINT}[a-z0-9_-]+)*${POINT_FINAL}(?::\d{0,5})?${REQUETE_OU_ANCRE}`,
  String.raw`[a-z0-9_-]${POINT}[a-z0-9_-]*\d${COUPURE}(?:\d[a-z0-9_-]*(?:${POINT}[a-z0-9_-]+)*|[a-z0-9_-]+(?:${POINT}[a-z0-9_-]+)+)${POINT_FINAL}(?::\d{0,5})?${REQUETE_OU_ANCRE}`,
  `[a-z0-9_-]${COUPURE}[_-][a-z0-9_-]*${POINT_FINAL}${PORT_A_DEUX_CHIFFRES}(?:[/\\\\](?!${FRACTION})|${OUVERTURE}|${SUITE_ENCODEE})`,
  String.raw`${DEBUT_D_HOTE}\[[0-9a-f:.]{0,45}(?:${COUPURE}[0-9a-f:.]{0,45}(?:%[\w.~-]{0,32})?|%[\w.~-]{0,32}${COUPURE}[\w.~-]{0,32})\](?::\d{0,5})?${REQUETE_OU_ANCRE}`,
  String.raw`${DEBUT_DE_COUPURE}(?<=${DEBUT_DE_MOT}(?::?\d{1,5}|${POINTS_RELATIFS})?${CHEMIN})${COUPURE}[^\s?#\uFFFD]{0,2048}(?!${PARAMETRE_SQL})${CLE_ET_VALEUR}`,
  String.raw`${DEBUT_DE_COUPURE}(?<=${DEBUT_DE_MOT}(?::?\d{1,5}(?:${CHEMIN})?|${POINTS_RELATIFS}?${CHEMIN})[?#][^\s=<>!\uFFFD]{0,63})${COUPURE}[^\s=<>!\uFFFD]{0,64}=(?!=)`,
].join("|");

/**
 * #1040. URL lit les lettres et chiffres pleine chasse d'un nom comme leurs équivalents ASCII.
 * Relire seulement si nécessaire, avec le même nombre de caractères, sans changer le texte rendu.
 * Garder la première lecture : après conversion, le « ａ » de « ａhttps:… » cacherait le schéma.
 * Les mêmes deux lectures au registre retrouvent le morceau à retirer, même avec une exception
 * ou une coupure. Chaque lecture reste linéaire et bornée par {@link commeLu}.
 */
function avecPleineChasse(source: string) {
  const regle = new RegExp(source, "i");
  return {
    test(texte: string) {
      if (regle.test(texte)) return true;
      const ascii = texte.replace(/[Ａ-Ｚａ-ｚ０-９]/g, (signe) =>
        String.fromCharCode(signe.charCodeAt(0) - 0xfee0),
      );
      return ascii !== texte && regle.test(ascii);
    },
  };
}

/** Une adresse coupée en deux mots ({@link SUITE_A_LA_LIGNE}), lue dans deux morceaux et leur blanc. */
const PORTE_UNE_SUITE = avecPleineChasse(SUITE_A_LA_LIGNE);

/** Une exception de #558 ({@link EXCEPTION}), lue dans un texte ou un morceau. */
const PORTE_UNE_EXCEPTION = avecPleineChasse(EXCEPTION);

/** Ce qui peut porter une adresse ({@link OUVRE}), lu dans un morceau. */
const PEUT_PORTER_UNE_ADRESSE = avecPleineChasse(OUVRE);

/**
 * Une valeur qui porte une adresse (#372, PR 377 ; partagée avec le message d'une erreur réseau
 * depuis #381 ; élargie par #476). Lue comme le modèle la lit ({@link commeLu}), elle n'est pas
 * recopiée : ni au modèle, ni au registre au-delà de la cause qui la précède
 * ({@link messageDuReseau}), ni dans le détail d'une erreur de Docs ou de Fichiers
 * (`laSuiteErrorDetail`).
 *
 * CE QUI FAIT UNE ADRESSE AU SENS DE CETTE RÈGLE (#476). Une forme en est une si elle porte une
 * requête : un chemin, une requête ou une ancre, là où vivent la signature d'une adresse présignée,
 * le `state` d'une reconnexion, le `code` d'une redirection. Ou si GFM en fait un lien qui ouvre une
 * page d'un clic, dans la réponse du modèle qui la recopierait (`www.`) : l'interface n'en fait pas
 * de lien dans le résultat d'un outil (#367, point 1), mais GFM en fait un dans une réponse. Un nom
 * d'hôte seul, même avec son port, ne fait ni l'un ni l'autre : il nomme le service que le
 * déploiement appelle, et dit d'où vient la panne (`getaddrinfo ENOTFOUND docs.exemple.fr`,
 * `connect ECONNREFUSED 10.0.0.5:8443`). Il reste recopié.
 *
 * RECONNUES :
 * - deux barres (`//`, ou `\\` qu'un navigateur lit de même) suivies d'un hôte, avec ou sans schéma
 *   devant (`https://…`, `//hote/…`) ;
 * - un schéma `http:` ou `https:`, même sans barres (`https:hote/…`, qu'un navigateur complète) ;
 * - un nom en `www.`, dont GFM fait un lien après une espace, `*`, `_`, `~` ou `(` : seule une
 *   lettre ou un chiffre devant l'en empêche. `\b` ne suffisait pas, `_` étant un caractère de mot ;
 * - les deux premières, encodées en pourcentages (#476) : `%2F%2F`, `%5C%5C`, `https%3A`, une fois
 *   ou plus (`%252F`). `redirect_uri=https%3A%2F%2Fhote%2Fcb%3Fcode%3D…` porte la requête de
 *   l'adresse en clair, et le modèle la décode sans peine. Un seul `%2F` (`a%2Fb`), ou `%20`, n'en
 *   fait pas une ;
 * - un nom d'hôte sans schéma, suivi d'un chemin, d'une requête ou d'une ancre, avec ou sans port
 *   (#476) : `stockage.exemple.fr/depot/x?X-Amz-Signature=…`. GFM n'en fait pas de lien, mais il
 *   porte la signature. Le nom commence un mot (voir {@link DEBUT_D_HOTE}), et un `?` ou un `#`
 *   n'en fait une adresse que s'il ouvre une requête ou une ancre ({@link OUVERTURE}). Depuis #514,
 *   point 5, la suite peut être encodée ({@link SUITE_ENCODEE}) : `hote.fr%2Fdepot%3Fsig%3D…`. Ce
 *   qui échappe : un hôte séparé de son seul chemin, avec ou sans port, par une fin de ligne
 *   (devenue un blanc, chacun est lu seul : `hote.fr` puis `/depot/x`, `minio` puis `:9000/x`). Un
 *   chemin absolu seul ne se distingue pas d'un chemin de fichier qu'un message cite et qui doit
 *   rester (`/app/src/x.ts`), et le secret vit dans la requête, qui est reconnue seule, port
 *   compris (voir plus bas) ;
 * - une adresse IPv4 sans schéma, suivie d'un chemin, d'une requête ou d'une ancre, avec ou sans
 *   port (#476) : `10.0.0.5:8443/chemin`. Sans port, un bloc d'adresses (`10.0.0.0/8`) n'en est pas
 *   une ({@link BLOC}) ;
 * - un nom d'hôte sans point, avec son port, suivi d'un chemin, d'une requête ou d'une ancre
 *   (#514, point 1) : `minio:9000/bucket/x?X-Amz-Signature=…`, `localhost:3000/api?token=…`. Une
 *   adresse présignée écrite sans schéma, avec le nom d'un service de Compose, part avec sa
 *   signature. Le port est obligatoire, sans quoi `and/or` serait une adresse, et il a deux chiffres
 *   au moins ({@link PORT_A_DEUX_CHIFFRES}) ; le nom commence par une lettre ({@link NOM_SANS_POINT})
 *   et un mot ({@link DEBUT_D_HOTE}) ; un chemin fait de chiffres seuls n'en est pas un
 *   ({@link FRACTION}). Restent recopiés : le nom seul avec son port (`connect ECONNREFUSED
 *   minio:9000`), une heure (`10:30:00`), `retry:1/3`, `retry:10/20`, un `chemin:ligne:colonne` de
 *   pile d'appels (`at foo (/app/src/x.ts:12:5)`, `node:internal/process/task_queues:95:5`), et
 *   depuis #558 une position `line:12/col:5` ;
 * - une adresse IPv6 entre crochets, suivie d'un chemin, d'une requête ou d'une ancre, avec ou sans
 *   port (#514, point 2) : `[fd00::1]:8443/chemin`, `[fe80::1%eth0]/x` ({@link IPV6}). L'adresse
 *   seule ou avec son port reste recopiée (`connect ECONNREFUSED [fd00::1]:8443`), comme un indice
 *   (`items[0]`) ou une tranche (`[1:2]`) ;
 * - un compte et son secret devant un hôte et son port, sans chemin (#514, point 3) :
 *   `nom:secret@proxy.exemple.fr:3128`, l'adresse d'un mandataire avec son mot de passe. L'hôte a
 *   un point ou non, ou c'est une adresse IP ; le compte commence un mot ({@link DEBUT_DE_MOT}),
 *   et le port finit le sien. GFM fait de `secret@proxy.exemple.fr` un lien `mailto:` : le secret
 *   s'affiche en lien. Restent recopiés : un courriel (voir plus bas), un dépôt git
 *   (`git@github.com:org/repo.git`), un compte sans secret devant un hôte et son port. Ce qui
 *   échappe : le compte et son secret devant un hôte sans port ni chemin (`nom:secret@hote.fr`),
 *   qu'aucun signe ne distingue de `ERROR:chef@ministere.test` ;
 * - une requête ou une ancre qui porte une clé et sa valeur, au début d'un mot, avec ou sans le
 *   port et le chemin qui la précèdent (#514, point 4) : `/depot/x?X-Amz-Signature=…`, `?code=…`,
 *   `#access_token=…`, `redirect_uri=/cb?code=…`, `:9000/depot/x?…`, `9000/depot/x?…`. Un hôte
 *   séparé de son chemin, ou de son port, par une fin de ligne laissait passer sa requête : elle
 *   est reconnue sans son hôte, que la fin de ligne tombe avant le chemin, avant le deux-points du
 *   port ou juste après (revue de la PR 525). Le `?` ou le `#` est lu d'abord, puis ce qui le
 *   précède jusqu'au début du mot, 2 048 caractères au plus : chaque `?` ne relit que son propre
 *   chemin. Un nombre au début d'un mot, suivi d'une requête, se lit donc comme un port
 *   (`2026/12/x?ref=main`, `n=1?k=2`, `page 2?x=1`, `retry 10/20?x=1`, `Error 42?code=1`) : le
 *   message est tu à tort (#558). Rien ne le distingue de la seconde ligne de `hote:`, une fin de
 *   ligne, `42?code=…`, et le registre lit chaque morceau seul ({@link messageDuReseau}) : il ne
 *   peut pas demander au mot d'avant de finir par un deux-points. Un caractère de contrôle (VT, FF,
 *   NUL…) compte comme une fin de ligne : la requête qui le suit est reconnue (#558,
 *   {@link DEBUT_DE_MOT}). Des paramètres de SQL (`?,b=?`) n'en sont pas une
 *   ({@link PARAMETRE_SQL}) ;
 * - une exception de #558 (une colonne, des paramètres de SQL), quand ailleurs dans le texte
 *   quelque chose peut porter une adresse ou la continuer (revue de la PR 995, {@link OUVRE},
 *   {@link EXCEPTION_ET_OUVERTURE}) : `minio:9000/col:5`, une fin de ligne, puis `?=jeton` ;
 * - une adresse qu'une fin de ligne, ou un autre caractère de contrôle, coupe en deux mots dont
 *   aucun ne porte une adresse seul (#1002, {@link SUITE_A_LA_LIGNE}) : un hôte, puis, à la ligne,
 *   une ancre ou une requête, avec ou sans clé, ou à clé vide (`hote.fr`, une fin de ligne, puis
 *   `#jeton`, `/f?jeton` ou `/x?=jeton`) ; une fin de ligne dans le nom, dans une adresse IP ou
 *   entre les crochets d'une IPv6, sa zone comprise (`stockage`, une fin de ligne, puis
 *   `.ministere.test/x?sig=…`) ; dans les deux barres d'une adresse sans schéma, encodées ou non,
 *   ou dans son schéma ; un chemin, puis, à la ligne, la suite de sa requête. Ce qu'aucune forme ne
 *   lit est nommé au commentaire de {@link SUITE_A_LA_LIGNE} ;
 * - chacune de ces formes quand le nom, l'adresse IPv4 ou le nom sans point finissent par leur
 *   point final, celui de la racine du DNS (#1031, {@link POINT_FINAL}), avec ou sans port, avec ou
 *   sans fin de ligne : `stockage.ministere.test./x?sig=…`, `hote.fr.:8443/x#…`, `hote.fr.?sig=…`,
 *   `hote.fr.#jeton`, `10.0.0.5./x?…`, `minio.:9000/x?…`, `nom:secret@proxy.exemple.fr.:3128`.
 *   Le nom suivi de son point, seul ou avec son port, reste recopié comme le nom :
 *   `getaddrinfo ENOTFOUND docs.exemple.fr. Retrying`, `connect ECONNREFUSED minio.:9000`. Un seul
 *   point : `hote.fr../x?sig=…` reste recopié, aucun hôte ne se résout ainsi (revue de la PR 1036) ;
 * - chacune de ces formes quand un point du nom ou de l'adresse IPv4, ou le point final, est un
 *   sosie du point que `URL` ramène à `.` (U+3002 `。`, U+FF0E `．`, U+FF61 `｡`), ou un point
 *   encodé en pourcentages, une fois ou plus : `%2E`, ou les octets d'un sosie, `%E3%80%82`,
 *   `%EF%BC%8E`, `%EF%BD%A1` (#1037, {@link POINT}). `stockage。ministere。test/x?sig=…`,
 *   `stockage%2Eministere%2Etest/x?sig=…`, `10．0．0．5/x#…`, `minio｡:9000/x#…`,
 *   `stockage.ministere.test%2E/x?sig=…`, avec ou sans fin de ligne. Le nom, seul ou avec son port,
 *   reste recopié comme avec le point (`getaddrinfo ENOTFOUND docs。exemple。fr`). Il commence
 *   aussi derrière le `%` d'un caractère encodé qui n'est pas un point, comme devant `.` (revue de
 *   la PR 1042, {@link DANS_UN_NOM}) :
 *   `next%3Dstockage%E3%80%82ministere%E3%80%82test%2Fx%3Fsig%3D…`, que `encodeURIComponent`
 *   écrit dans une requête imbriquée, `%22stockage。ministere。test/x?…`,
 *   `%E3%81%82stockage%2Eministere%2Etest/x?…`, `100%stockage%2Eministere%2Etest/x?…`.
 *
 * #1040. Un point peut précéder un nom à plusieurs étiquettes si une requête ou une ancre
 * suit (`.stockage.test/x?sig=…`), ou devant le port d'un compte avec secret. Un chemin seul
 * reste lisible (`.config.local/build`), comme dans un nom coupé après la première étiquette.
 * Les lettres et chiffres pleine chasse se lisent aussi en ASCII ({@link avecPleineChasse}).
 * Ce point initial se lit lui aussi en sosie ou encodé ({@link POINT}, #1037) :
 * `%2Estockage%2Eministere%2Etest/x?sig=…`, `%E3%80%82stockage%E3%80%82test#jeton`,
 * `nom:secret@。proxy。test:3128`, `nom:secret@%2Eproxy%2Etest:3128`. Hors du compte, un sosie
 * initial n'ajoute rien : il peut finir une phrase, et le nom qui le suit commence déjà une
 * adresse, suivie même d'un chemin seul ({@link DANS_UN_NOM}) ; `。config。local/build` est donc
 * tu, comme `config.local/build`. Un point encodé ne finit pas de phrase : après lui, un chemin
 * seul reste lisible (`%2Econfig%2Elocal/build`), comme après le point. Chaque point initial
 * ouvre une lecture d'au plus 2 048 caractères de chemin, comme le point de #1040.
 *
 * CE QUE CELA COÛTE (#476, revue de la PR 491). Rien ne distingue d'un hôte suivi de son chemin ou
 * de son ancre un nom de fichier ou de module suivi d'une barre ou d'un `#`, ni d'une adresse IPv4
 * une version en quatre nombres suivie d'une barre. Ces messages-là sont tus à tort :
 * `Cannot find module 'chart.js/auto'`, `index.html/…`, `README.md#installation`,
 * `version 4.2.1.0/x64`. De même (#514) : rien ne distingue d'un nom sans point avec son port et son
 * chemin un mot suivi de deux-points, d'un nombre et d'une barre (`Error:500/Internal`) ; ni d'un
 * compte, d'un secret, d'un hôte et d'un port un mot suivi de deux-points, d'un courriel et d'un
 * nombre (`ERROR:chef@ministere.test:25`) ; ni d'une requête qui suit son chemin la requête qu'un
 * message cite (`GET /v1.0/me/messages?$top=10 failed`, `invalid option ?limit=10`,
 * `Error #42=fatal`). Depuis #558, de même : un nombre au début d'un mot suivi d'une requête (voir
 * plus haut), et une requête SQL qui met à jour trois colonnes ou plus sans blanc
 * (`SET a=?,b=?,c=?`), où la valeur de `,b` est `?,c=?`. Depuis #1002 : un blanc ne se distingue
 * pas d'une fin de ligne, et un nom de fichier, une version ou un hôte, suivi d'un blanc puis d'une
 * ancre ou d'une requête, est tu (`see README.md #installation`, `build.log #3`,
 * `10.0.0.0/8 #2`, `retry:10/20 #2`, `ERROR: 42#x`) ; un mot qui finit par un point, suivi d'un
 * mot qui porte une ancre ou une requête, aussi (`undefined method. Array#map`) ; et une barre
 * seule devant un chemin absolu (`Path / /tmp`), qui ferait deux barres. Et depuis la revue de la
 * PR 1026 : un mot, un blanc, puis un chemin relatif à point qui porte une ancre
 * (`Failed to load .github/workflows/ci.yml#L12`) ; un `?`, un blanc, puis `clé=valeur`
 * (`Is it config.json? debug=true`, `Step 1? answer=yes`, `Error 42? key=value`) ; un chemin, un
 * blanc, puis un mot qui porte une clé (`File /tmp/x foo?a=1`) ; un mot et deux-points, un blanc,
 * puis un nombre et une requête (`ERROR: 404?retry`) ; une barre inverse seule devant une autre
 * (`invalid escape \ \n`) ; deux mots entre crochets, puis une ancre (`[a b]#x`). Et les formes
 * ajoutées après cette revue taisent, de même : deux barres, un blanc, puis un mot qui porte une
 * ancre ou une requête, avec ou sans chemin (`error at // src/app.ts#L12`, un commentaire de code
 * `// issue#42`) ; un drapeau qui commence par `-` ou `_`, avec un port et un chemin
 * (`unknown flag --port:3000/x`, `docker run -p:8080/tcp failed`) ; deux barres inverses, un blanc,
 * puis un nom et une barre inverse (`use \\ server\share`, `C:\\ Users\x failed`) ; un schéma
 * coupé par un blanc (`invalid h ttps: scheme`) ; une barre encodée coupée par un blanc
 * (`50%2F% 2fx`). Depuis #1031, le point final d'un nom tait de même : chaque famille d'avant
 * quand le nom porte son point final (`Error in module.ts./x`, `panic at main.go.:42/x`,
 * `Host localhost.:3000 #2`, `docker run -p.:8080/tcp failed`) ; un nom de fichier, une version,
 * un hôte ou une adresse IPv4 qui finit une phrase par son point, suivi, après un blanc ou non,
 * d'une ancre ou d'une requête, avec ou sans chemin (`See README.md. #installation`,
 * `See README.md. ?full`, `Saved to report.pdf. /tmp/x?y`, `release 1.2.3.4. #2`), comme
 * `hote.fr.`, une fin de ligne, puis `#jeton` ; un nom à point, son point, puis une ancre, sans
 * blanc : un champ privé de JavaScript (`this.state.#count`), qui se lit comme `hote.fr.#jeton` ;
 * un mot qui finit par la dernière étiquette d'un nom à point, par une adresse IPv4 ou une version
 * en quatre nombres, sans port, ou par un segment de chiffres, puis un blanc et un chemin relatif
 * à point qui porte une ancre ou une requête (`Error at app.ts ./src/x.ts#L12`,
 * `host 10.0.0.5 ./src/x.ts#L12`, `version 4.2.1.0 ./src/x.ts#L12`,
 * `range 10.0.0.0/8 ./src/x.ts#L12`), comme `hote.fr`, une fin de ligne, puis `./x#jeton`
 * ({@link AVANT_UN_POINT_FINAL}). Après un port ou une adresse IPv6, ce chemin reste recopié
 * (`listening on minio:9000 ./src/x.ts#L12`, revue de la PR 1036). Depuis #1037, un sosie du point
 * ou un point encodé tait comme le point : chaque famille d'avant, quand l'un d'eux tient la place
 * d'un point (`設定ファイル app.ts。#L12`, `ファイル report.pdf。 #2`, `バージョン 4．2．1．0/x64`,
 * `Error。Retry/x`, `this.state。#count`, `invalid name report%2Epdf/x`) ; et plus de quatre
 * nombres séparés par des sosies, suivis d'une barre (`バージョン 1。2。3。4。5/x64`) : un sosie
 * qui suit un chiffre ne l'empêche pas de commencer une adresse IPv4, comme après la fin d'une
 * phrase japonaise ou chinoise (`接続できません。10.0.0.5/x?…`), et la règle d'avant taisait
 * `1。2.3.4.5/x64`. Et le point initial d'un nom (#1040) : en sosie, suivi d'un chemin seul
 * (`file missing 。config。local/build`, lu comme `config.local/build`) ; encodé, suivi d'une ancre
 * (`%2Econfig%2Elocal/build#L12`, comme `.config.local/build#L12`). La cause qui précède reste au
 * registre.
 *
 * #1038. Un fichier suivi d’une barre inverse (`module.ts\export`) ou d’un deux-points
 * puis d’un chemin (`module.ts:/tmp/x`) se lit aussi comme une adresse. Un chemin relatif
 * suivi d’une clé (`./guide.md?mode=texte`) est tu. Le lecteur garde `C:\Users\x` car la lettre
 * du lecteur n’est ni un nom à point ni un nom suivi d’un port de deux chiffres.
 *
 * #1040. Un fichier caché suivi d'une ancre (`.config.local/build#L12`) est tu. Les mêmes
 * ambiguïtés existent en pleine chasse (`module.ｔｓ/export`, `４.２.１.０/x64`, `Ｅｒｒｏｒ:５００/Internal`).
 *
 * ÉCARTÉES, ET POURQUOI (#476, #514) :
 * - un courriel (`chef@ministere.test`). GFM en fait un lien `mailto:`, mais ce lien n'ouvre qu'un
 *   brouillon, adressé à ce que la personne lit, et rien ne part sans elle. Dans le résultat d'un
 *   outil, l'interface le montre en texte (#367, point 1), et le registre l'écrit en texte. Il ne
 *   porte aucune requête. Le modèle lit déjà les courriels de tiers dans chaque résultat de la
 *   messagerie et de Microsoft 365 : le taire ici ne fermerait rien. Et il nomme souvent le compte
 *   en cause (la boîte non activée, le compte de service sans accès), donc la panne. Un `@` dans un
 *   texte ordinaire (`bun@1.4.3`) reste de même. Une adresse qui porte un compte
 *   (`nom@hote.fr/chemin`) est reconnue par son chemin ;
 * - une adresse `data:` (`data:text/html;base64,…`). GFM n'en fait jamais de lien, et la
 *   désinfection de Streamdown retire `data:` de tout lien et de toute image, même écrits avec leurs
 *   crochets (`hast-util-sanitize` : `href` en `http`, `https`, `mailto`, `tel`… ; `src` en `http` et
 *   `https`). Elle n'appelle aucun hôte et ne porte aucune signature : ce qu'elle contient est son
 *   texte même, borné et échappé comme le reste. Et « data: » est un mot courant d'un message
 *   d'erreur (`Invalid data: expected string`) ;
 * - un schéma sans `//` autre que `http:` et `https:` (#514, point 6). `javascript:alert(1)` n'a ni
 *   hôte ni requête, GFM n'en fait pas de lien, et la désinfection de Streamdown le retire de tout
 *   lien écrit avec ses crochets ; c'est un texte, borné et échappé. `file:/etc/passwd` est un chemin
 *   local, comme ceux qu'un message cite déjà (`/app/src/x.ts`), et `file://hote/…` est reconnu par
 *   ses barres. `ftp:` et `mailto:` suivent la règle commune : `ftp:hote.exemple.fr/x` et
 *   `mailto:chef@ministere.test?subject=…` sont reconnus par leur chemin ou leur requête ;
 *   `ftp:hote/x`, sans point ni port, ne l'est pas : GFM n'en fait pas de lien, la désinfection de
 *   Streamdown retire `ftp:` de tout lien écrit avec ses crochets, et un nom seul sans port ne se
 *   distingue pas de `mot:mot/mot`. GFM ne fait d'un `mailto:` à paramètres que des liens vers ses
 *   courriels, jamais vers ses paramètres.
 *
 * Aucune forme ne passe un blanc, sauf les deux dernières (#558, #1002) : {@link messageDuReseau}
 * en lit chaque morceau seul, puis avec celui qui le précède.
 */
export const PORTE_UNE_ADRESSE = avecPleineChasse(
  [
    String.raw`${BARRE}{2}[^\s/\\]`,
    "(?<![a-z0-9])https?(?::|%(?:25)*3a)",
    String.raw`(?<![a-z0-9])www\.`,
    String.raw`${DEBUT_D_HOTE}(?:(?<!${DANS_UN_NOM})${NOM_D_HOTE}|(?<=${DANS_UN_NOM})${NOM_A_POINTS_SIMPLES})${POINT_FINAL}(?::\d{0,5})?${REQUETE}`,
    String.raw`${DEBUT_D_HOTE}${POINT}${NOM_D_HOTE}${POINT_FINAL}(?::\d{0,5})?${REQUETE_OU_ANCRE}`,
    String.raw`${DEBUT_D_HOTE}${IPV4}${POINT_FINAL}(?::\d{0,5}${REQUETE}|[/\\](?!${BLOC})|${OUVERTURE}|${SUITE_ENCODEE})`,
    `${DEBUT_D_HOTE}${NOM_SANS_POINT}${POINT_FINAL}${PORT_A_DEUX_CHIFFRES}(?:[/\\\\](?!${FRACTION})|${OUVERTURE}|${SUITE_ENCODEE})`,
    String.raw`${DEBUT_D_HOTE}${IPV6}(?::\d{0,5})?${REQUETE}`,
    String.raw`${DEBUT_DE_MOT}${COMPTE_ET_SECRET}(?:${POINT}?${NOM_D_HOTE}|${IPV4}|${IPV6}|${NOM_SANS_POINT})${POINT_FINAL}:\d{1,5}(?!\w)`,
    String.raw`(?=${CLE_ET_VALEUR})(?!${PARAMETRE_SQL})(?<=${DEBUT_DE_MOT}(?::?\d{1,5}|${POINTS_RELATIFS})?(?:/[^\s?#]{0,2048})?)[?#]`,
    EXCEPTION_ET_OUVERTURE,
    SUITE_A_LA_LIGNE,
  ].join("|"),
);

/**
 * Combien d'unités d'un texte {@link commeLu} lit (#514, point 8) : bien plus que ce qu'un appelant
 * recopie, bien moins que ce où le moteur renonce. Sur une entrée piège de cette taille, la règle
 * répond en une à deux millisecondes.
 */
const MAX_LU = 20_000;

/**
 * Un texte tel que le modèle le lit (`surUneLigne`, donc `cleanText` : sans caractère de format ni
 * ignorable par défaut, CGJ et remplissages hangul compris depuis #359, sur une ligne), puis sans
 * les ignorables que `cleanText` garde pour les écritures qui en ont besoin : le trait d'union
 * conditionnel, ZWNJ, ZWJ, et un sélecteur de variante après son caractère. La propriété de
 * `cleanText` (`\p{Default_Ignorable_Code_Point}`), sans ses exceptions : rien d'invisible glissé
 * dans `https://` ou dans `refresh_url` n'y cache l'adresse. Ne sert qu'à reconnaître une
 * adresse : le texte rendu ne change pas.
 *
 * BORNÉ À {@link MAX_LU} UNITÉS (#514, point 8). Le moteur de Bun (JavaScriptCore) renonce sans le
 * dire loin dans une très longue entrée : mesuré avec Bun 1.4.3, une adresse qui vient après trois
 * millions de caractères n'est pas vue ({@link PORTE_UNE_ADRESSE} répond « pas d'adresse », sans
 * lever d'erreur), alors qu'elle l'est après 2,6 millions.
 *
 * La coupe tombe après `surUneLigne`, avant de retirer les invisibles. Elle ne protège que si
 * l'appelant tient deux conditions :
 * - il passe le texte tel qu'il le recopiera, sur une ligne et sans ses blancs de tête. Un `trim`
 *   fait après le test ferait remonter en tête une adresse que des blancs avaient poussée au-delà
 *   de la coupe (revue de la PR 525) ;
 * - il n'en recopie que le début, ou rien d'un texte que la règle n'a pas lu en entier
 *   ({@link luEnEntier}). Le message d'une erreur réseau ({@link messageDuReseau}) teste la ligne
 *   `trim`ée qu'il coupe à 300 unités. Le détail d'une erreur de Docs ou de Fichiers
 *   (`laSuiteErrorDetail`) teste chaque partie sur une ligne et `trim`ée, et en garde 300 unités.
 *   La phrase du registre que lit `reportedFailureForTheTrail` en a 400 au plus. Le nom et le type
 *   d'un fichier Drive (`sansAdresse` de `google-drive-rest.ts`) sont recopiés entiers : un champ
 *   plus long que la coupe y est tenu pour une adresse, et jamais recopié (revue de la PR 525).
 *
 * Un appelant qui recopie un texte entier sans le borner tient la même règle : sur le doute, rien ne
 * sort. Les appelants se trouvent par `grep -rn "commeLu(" server/src`.
 */
export function commeLu(texte: string): string {
  return surUneLigne(texte)
    .slice(0, MAX_LU)
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "");
}

/**
 * Escouade (#514, revue de la PR 525) : la règle lit-elle ce texte en entier ? Faux quand, sur une
 * ligne, il passe {@link MAX_LU} unités : {@link commeLu} n'en lit que le début. Un appelant qui
 * recopie le texte entier, sans le couper, le tient alors pour une adresse.
 */
export function luEnEntier(texte: string): boolean {
  return surUneLigne(texte).length <= MAX_LU;
}

/** Combien de caractères du message d'une erreur réseau le modèle lit, comme le détail d'une erreur de Graph. */
const MAX_NETWORK_ERROR_CHARS = 300;

/**
 * Escouade (#381, point 7) : le message d'une requête qui n'a pas abouti (`fetch` qui lève :
 * connexion refusée ou coupée, nom introuvable, certificat refusé), tel que le modèle le lit et que
 * le registre l'écrit (`failure` de `mcp.call_failed`), après « … could not be reached ». Vide
 * quand il n'y a rien à recopier.
 *
 * Le message vient du runtime (Bun), pas du fournisseur, et Microsoft 365, Google Drive, Docs et
 * Fichiers le recopiaient tel quel. Mesuré avec Bun 1.4.3 : `ECONNREFUSED: Unable to connect. Is
 * the computer able to access the url?`, `getaddrinfo ENOTFOUND <hôte>`, `self signed
 * certificate`, et `ECONNRESET: … pass \`verbose: true\` in the second argument to fetch()`, dont
 * les accents graves ouvrent une zone de code à l'écran. Aucun ne portait l'adresse demandée, mais
 * rien ne le promet : un autre runtime, un mandataire ou une version de Bun peut l'y mettre, avec
 * sa requête (l'adresse présignée d'un dépôt dans Fichiers porte sa signature).
 *
 * LA RÈGLE DU DÉTAIL D'UNE ERREUR DE DOCS ET DE FICHIERS (#367 point 3, #372, PR 377) : une ligne
 * (`surUneLigne`, puis `trim`), bornée à {@link MAX_NETWORK_ERROR_CHARS} caractères entre deux
 * caractères (`cutAtCodeUnits`), son Markdown échappé (`markdownText`), et sans adresse : un message
 * qui en porte une ({@link PORTE_UNE_ADRESSE}, lu comme le modèle le lit, {@link commeLu}) n'est pas
 * recopié du tout, comme un champ à adresse. Un nom d'hôte seul (`getaddrinfo ENOTFOUND
 * docs.exemple.fr`) n'est pas une adresse au sens de cette règle : GFM n'en fait pas de lien, et il
 * nomme le service que le déploiement appelle, ce qui dit d'où vient la panne.
 *
 * Escouade (#412) : la même règle, pour tout message seul qu'un tiers écrit et que le modèle lit
 * après une phrase d'Escouade. Le détail d'un refus de Google Drive (`error.message` de son corps,
 * `google-drive-rest.ts`), et le message d'une erreur que rend un outil (« That tool could not be
 * called », aux deux portes : `tools.ts` et `app.ts`). Une seule fonction pour la règle : un texte
 * ou une erreur, rendu tel que le modèle le lit.
 *
 * Escouade (#460) : et le registre, pour le message d'une erreur que lève un outil (`failure` de
 * `mcp.call_failed`, `failureForTheTrail` de `plugin-store/model.ts`). La règle est la même, sauf
 * pour une adresse ({@link SiAdresse}) : le registre doit garder la cause, et le modèle n'a pas
 * besoin d'une phrase coupée.
 */
export function messageDuReseau(
  error: unknown,
  siAdresse: SiAdresse = "taire",
): string {
  const dit = surUneLigne(
    error instanceof Error ? error.message : String(error),
  ).trim();
  if (dit === "") return "";
  if (!PORTE_UNE_ADRESSE.test(commeLu(dit)))
    return markdownText(cutAtCodeUnits(dit, MAX_NETWORK_ERROR_CHARS));
  if (siAdresse === "taire") return "";
  /*
   * Chaque morceau entre deux blancs est lu seul, comme le message entier l'a été : une adresse ne
   * passe pas un blanc (aucune forme de {@link PORTE_UNE_ADRESSE} n'en contient : `[^\s/\\]` après
   * les deux barres, et pas de blanc après un `?` ou un `#`, {@link OUVERTURE} ; `https:`, `www.`
   * et un hôte sans schéma sont au début d'un morceau ou suivent ce qui ne les continue pas, et ce
   * qui doit commencer un mot ({@link DEBUT_DE_MOT}) le commence au début d'un morceau comme après
   * un blanc ; la fin d'un morceau vaut le blanc qui suit un bloc d'adresses, une fraction ou un `?`
   * final), et un invisible n'en
   * est pas un (`cleanText` a retiré ceux que `\s` reconnaît). Le premier morceau qui en porte une
   * est donc trouvé.
   *
   * Escouade (#558, revue de la PR 995) : le registre coupe au moins là où il coupait avant les
   * exceptions de #558. Le morceau d'une exception (une colonne, des paramètres de SQL) compte
   * donc comme un morceau à adresse, comme alors. Et si le texte porte une exception, le premier
   * morceau qui peut porter une adresse ({@link EXCEPTION_ET_OUVERTURE}) compte aussi : un trou
   * que l'exception cachait n'est pas gardé comme cause, devant elle ou après elle. Ce morceau est
   * lu avec le blanc qui le suit (#1002), comme dans le texte entier : un `?` à la fin d'un morceau
   * n'est seul qu'à la fin du texte ({@link QUESTION_SEULE}), et `hote.fr?`, une fin de ligne, puis
   * un jeton, coupe à `hote.fr?`.
   *
   * Escouade (#1002) : la seule forme qui passe un blanc hors des exceptions, une adresse coupée en
   * deux mots ({@link SUITE_A_LA_LIGNE}), se lit dans un morceau et celui qui le précède. Le second
   * coupe : le premier, un hôte ou un morceau d'hôte, ne porte pas d'adresse seul, et reste
   * (`fetch failed: minio (address removed)`). Un morceau fait seulement de contrôles ou
   * d'invisibles rejoint les blancs qui l'entourent ({@link sansMorceauVide}) : `hote.fr`, un
   * blanc, un VT, un blanc, puis `#jeton`, se lit comme le modèle le lit, une seule coupure (revue
   * de la PR 1026). Le registre garde les morceaux d'avant, sans le blanc qui les suit.
   *
   * Escouade (revue de la PR 1026) : le texte entier n'a été lu que sur ses {@link MAX_LU}
   * premières unités, et le premier morceau qui porte une adresse commence avant. Seules les 2 ×
   * {@link MAX_LU} premières unités sont coupées en morceaux : un morceau qui commence avant
   * {@link MAX_LU} n'est lu, seul ou avec ses voisins, que sur {@link MAX_LU} unités
   * ({@link commeLu}). Sans morceau trouvé, rien n'est gardé. Couper 0,4 Mo de blancs et de mots
   * d'une lettre en 400 000 morceaux prenait autant que tout le reste.
   */
  const morceaux = sansMorceauVide(dit.slice(0, 2 * MAX_LU).split(/(\s+)/));
  const avecException = PORTE_UNE_EXCEPTION.test(commeLu(dit));
  const premier = morceaux.findIndex((morceau, rang) => {
    const lu = commeLu(morceau);
    return (
      PORTE_UNE_ADRESSE.test(lu) ||
      PORTE_UNE_EXCEPTION.test(lu) ||
      (avecException &&
        PEUT_PORTER_UNE_ADRESSE.test(
          commeLu(morceaux.slice(rang, rang + 2).join("")),
        )) ||
      (rang >= 2 &&
        PORTE_UNE_SUITE.test(
          commeLu(morceaux.slice(rang - 2, rang + 1).join("")),
        ))
    );
  });
  if (premier < 0) return ADRESSE_RETIREE;
  // Les mots alternent avec les blancs : un mot trouvé laisse le blanc qui le précède.
  const garde = premier % 2 === 0 ? premier - 1 : premier;
  const avant = markdownText(
    cutAtCodeUnits(
      morceaux.slice(0, Math.max(0, garde)).join(""),
      MAX_NETWORK_ERROR_CHARS,
    ),
  );
  return avant ? `${avant} ${ADRESSE_RETIREE}` : ADRESSE_RETIREE;
}

/** Un morceau fait seulement de contrôles (que `cleanText` change en U+FFFD) ou d'invisibles. */
const MORCEAU_VIDE = /^[\uFFFD\p{Default_Ignorable_Code_Point}]+$/u;

/**
 * Escouade (revue de la PR 1026) : les morceaux d'un texte coupé à ses blancs (`split(/(\s+)/)`),
 * mots et blancs alternés, où un mot fait seulement de contrôles ou d'invisibles
 * ({@link MORCEAU_VIDE}) rejoint les blancs qui l'entourent : il ne porte rien, et la règle le lit
 * comme une coupure ({@link COUPURE}). Le premier et le dernier mot restent des mots. Les morceaux
 * mis bout à bout redonnent le même texte.
 */
function sansMorceauVide(decoupe: string[]): string[] {
  const morceaux = [decoupe[0] ?? ""];
  let blanc = "";
  for (let rang = 1; rang < decoupe.length; rang += 2) {
    const mot = decoupe[rang + 1] ?? "";
    blanc += decoupe[rang];
    if (rang + 2 < decoupe.length && MORCEAU_VIDE.test(mot)) blanc += mot;
    else {
      morceaux.push(blanc, mot);
      blanc = "";
    }
  }
  return morceaux;
}

/**
 * Escouade (#460) : ce que {@link messageDuReseau} fait d'un message qui porte une adresse.
 *
 * - `"taire"`, pour ce que le modèle lit (le défaut, la règle de la PR 377) : rien du message n'est
 *   recopié, la phrase d'Escouade s'arrête à son statut ou à un point.
 * - `"couper"`, pour le registre : le message est gardé jusqu'au morceau qui porte la première
 *   adresse, puis {@link ADRESSE_RETIREE}. Le registre est lu par le RSSI et l'exploitant, et la cause
 *   d'une panne précède le plus souvent son adresse (`Unable to connect to https://…`, `… Enable it
 *   by visiting https://… then retry.`). Tout ce qui suit l'adresse part avec elle, et pas
 *   seulement l'adresse : une adresse coupée par une fin de ligne (`https://hôte/f?sig=` puis la
 *   signature à la ligne) laisserait sa fin dans un morceau qui ne porte plus d'adresse, et ce
 *   morceau-là serait gardé.
 */
export type SiAdresse = "taire" | "couper";

/** Ce que le registre écrit à la place d'une adresse retirée et de ce qui la suit (#460). */
export const ADRESSE_RETIREE = "(address removed)";

/**
 * La fin de la phrase « X could not be reached » : `: <message>` quand le message se recopie
 * ({@link messageDuReseau}), un point sinon.
 */
export function reseauDit(error: unknown): string {
  const message = messageDuReseau(error);
  return message ? `: ${message}` : ".";
}

/**
 * Les barres obliques d'un texte, lues par paires de gauche à droite, et parmi elles celles que
 * {@link markdownText} ou {@link markdownLine} posent, telles que le modèle peut les recopier :
 *  - `\\`, une paire, lue d'abord et gardée telle quelle : c'est ce que l'échappement fait d'une
 *    barre oblique du tiers, ou ce que le modèle écrit lui-même (`\\serveur\partage`) ;
 *  - une barre seule devant `[ ] ` < &`, où qu'elle soit ;
 *  - une barre seule devant un marqueur de bloc (`# > + - * = _ ~ | :`), ou entre un nombre et `.`
 *    ou `)`, en tête de ligne ou après une espace seulement, là où un champ échappé commence.
 * Aucune autre : `\"`, `\n`, `\d` ou `\U` ne sont jamais posés par l'échappement.
 */
const ECHAPPEMENT_RECOPIE =
  /\\\\|\\([[\]`<&])|(?<=^|\s)\\([#>+\-*=_~|:])|(?<=^|\s)(\d{1,9})\\([.)])/gm;

/**
 * Un texte que le modèle écrit dans un brouillon, sans les barres obliques qu'il a recopiées d'un
 * champ échappé (#367, point 6). Le modèle lit `Re: \[EXT\] Budget R\&D`, et le recopie dans le
 * sujet ou le corps d'un brouillon : mesuré, Graph et la messagerie recevaient les barres obliques,
 * et la personne les aurait lues dans son brouillon. Le sujet et le corps d'un brouillon sont du
 * texte brut : les barres que pose l'échappement y sont retirées.
 *
 * CE QU'UN BROUILLON PERD, QUE LE MODÈLE L'AIT RECOPIÉ OU ÉCRIT LUI-MÊME (revue de la PR 384) :
 *  - toute barre oblique seule devant `[`, `]`, l'accent grave, `<` ou `&`. Un chemin
 *    `C:\Users\<nom>\Documents` devient `C:\Users<nom>\Documents`, une expression régulière
 *    `^\[0-9\]+$` devient `^[0-9]+$`, du LaTeX `\[ x^2 \]` devient `[ x^2 ]`, `\\serveur\partage\[Service]`
 *    devient `\\serveur\partage[Service]` ;
 *  - une barre oblique seule devant `# > + - * = _ ~ | :`, ou entre un nombre et `.` ou `)`, en tête
 *    de ligne ou après une espace : ` \_archives` devient ` _archives`, `a \| b` devient `a | b`.
 *
 * CE QUI RESTE :
 *  - `\\`, lu par paire avant le reste : `\\[x]` reste `\\[x]`, `\\serveur` reste `\\serveur`. Une
 *    barre oblique écrite par un tiers, que l'échappement a doublée, reste donc doublée ;
 *  - un marqueur de bloc ou un `1\.` collé à ce qui précède : `C:\_archives`, `v1\.git` ;
 *  - toute barre devant un autre caractère : `C:\Users`, `\n`, `\d+`.
 *
 * APPLIQUÉE DEUX FOIS, ELLE NE CHANGE RIEN DE PLUS. Devant un caractère qu'elle vise, elle ne laisse
 * qu'un nombre pair de barres obliques, que la lecture suivante garde par paires. La reprise d'un
 * appel validé repasse donc par elle sans rien changer à ce que la carte a montré.
 *
 * La personne voit ce que le brouillon perd : la règle s'applique avant la carte de validation
 * (`readBeforeApproval` de `microsoft-graph.ts` et de `messagerie.ts`), et la carte montre le texte
 * qui s'écrira.
 *
 * UNE RÈGLE POUR CE QUE LES CONNECTEURS D'ESCOUADE FONT PARTIR CHEZ UN TIERS (#412, point 4). Dans
 * la messagerie, Microsoft 365, Docs et Fichiers, tout champ de texte brut qu'une autre personne
 * lira hors d'Escouade perd ces barres obliques avant la carte (`readBeforeApproval` de chacun) : le
 * sujet et le corps d'un brouillon (Microsoft 365, messagerie) et d'un envoi (`send_mail` de la
 * messagerie, qui les gardait depuis la PR 384), le sujet, le lieu et le texte d'une invitation
 * (`create_event`, #381), le titre d'un document Docs (#381), le nom d'un fichier déposé dans
 * Fichiers (#412, point 3). La raison :
 * ces barres sont celles de l'échappement d'Escouade, posées pour que l'écran montre le texte du
 * tiers tel qu'il l'a écrit ; recopiées dans du texte brut, elles arrivent telles quelles chez le
 * destinataire (`Re: \[EXT\] Budget R\&D`). Ce qui part en Markdown ou comme données les garde : le
 * contenu d'un document Docs (Markdown, où `\[` se lit déjà `[`), le contenu d'un fichier déposé dans
 * Fichiers (Markdown, ou des données CSV et du texte où une barre oblique peut compter), les valeurs
 * de Grist (le modèle les lit en JSON dans une zone de code, sans échappement à recopier).
 *
 * LES APPLICATIONS CONNECTÉES RESTENT HORS DE LA RÈGLE : un serveur MCP distant, une application
 * Composio ou Arcade (Slack, Notion). Leurs transports n'ont pas de `readBeforeApproval`
 * (`transport.ts`), Escouade n'échappe pas ce qu'elles répondent (`vendorAnswer` de `tools.ts`), et
 * leurs champs sont ceux d'un autre logiciel : rien ne dit si l'un d'eux est du texte brut ou du
 * Markdown (Slack et Notion lisent leur propre mise en forme, où une barre oblique peut compter).
 * Un envoi par l'une d'elles part tel que le modèle l'a écrit, et sa carte le montre ainsi : un sujet
 * lu par un connecteur d'Escouade et recopié dans un message Slack y garde ses barres.
 */
export function sansEchappementMarkdown(texte: string): string {
  return texte.replace(
    ECHAPPEMENT_RECOPIE,
    (
      tout: string,
      dansLaLigne?: string,
      marqueur?: string,
      nombre?: string,
      point?: string,
    ) =>
      dansLaLigne ??
      marqueur ??
      (nombre !== undefined ? `${nombre}${point}` : tout),
  );
}

/**
 * Les arguments d'un `create_draft` (Microsoft 365, messagerie) ou d'un `send_mail` (messagerie,
 * depuis #412), le sujet et le corps passés par
 * {@link sansEchappementMarkdown}, ou null quand ils ne changent pas (#367, point 6). Lu avant la
 * carte (`readBeforeApproval`) : la carte, la règle et l'écriture voient les mêmes arguments, et la
 * personne valide le brouillon tel qu'il s'écrira. Les autres arguments ne changent pas.
 */
export function brouillonSansEchappement(
  args: Record<string, unknown>,
): Record<string, unknown> | null {
  return champsSansEchappement(args, ["subject", "body"]);
}

/**
 * Escouade (#381, point 8) : les arguments d'une écriture dont les champs nommés, du texte brut
 * qu'une personne lira, sont passés par {@link sansEchappementMarkdown}, ou null quand aucun ne
 * change. La règle de {@link brouillonSansEchappement}, pour d'autres champs : le sujet, le lieu et le
 * texte d'une invitation (`create_event` de Microsoft 365), le titre d'un document Docs. Lu avant la
 * carte (`readBeforeApproval`) : la personne valide ce qui s'écrira, barres obliques retirées. Les
 * autres arguments ne changent pas.
 */
export function champsSansEchappement(
  args: Record<string, unknown>,
  cles: readonly string[],
): Record<string, unknown> | null {
  let change = false;
  const ecrits = { ...args };
  for (const cle of cles) {
    const texte = args[cle];
    if (typeof texte !== "string") continue;
    const ecrit = sansEchappementMarkdown(texte);
    if (ecrit === texte) continue;
    ecrits[cle] = ecrit;
    change = true;
  }
  return change ? ecrits : null;
}

/**
 * Le texte d'un lien vers un titre ou un nom écrit par un tiers, sur une ligne, qui ne détourne pas
 * le lien : la règle des champs d'une ligne (`surUneLigne`, donc `cleanText` : NEL, U+2028 et U+2029
 * deviennent une espace comme CR et LF, #346), puis {@link markdownLinkText}. Docs et Fichiers
 * écrivaient chacun la leur, qui ne changeait que CR et LF. Vide : « (untitled) ».
 */
export function markdownLinkTitle(title: string): string {
  return markdownLinkText(surUneLigne(title).trim() || "(untitled)");
}

/**
 * Les caractères qui fermeraient l'adresse d'un lien Markdown, ou celle d'un lien GFM écrit nu. Tous
 * ASCII : `URL` a déjà encodé le reste (UTF-8, `%C3%A9`).
 */
// biome-ignore lint/suspicious/noControlCharactersInRegex: les encoder est le but.
const HORS_ADRESSE = /[()[\]<>\\`\u0000-\u0020\u007f]/g;

/**
 * L'adresse d'un lien qu'un connecteur écrit (`[texte](adresse)`), quand un tiers en écrit une part,
 * ou null (#346, point 6). Le `webUrl` de SharePoint porte le nom du fichier et de ses dossiers, que
 * Microsoft ne promet pas d'encoder : une `)` du nom fermerait le lien, et la suite du nom se lirait
 * comme du Markdown. Seulement en https ; puis chaque caractère qui fermerait l'adresse est encodé
 * (`%29`), ce qui ne change pas le fichier qu'elle ouvre.
 */
export function markdownLinkDestination(address: unknown): string | null {
  if (typeof address !== "string" || !URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:") return null;
  return url.href.replace(
    HORS_ADRESSE,
    (caractere) =>
      `%${(caractere.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(2, "0")}`,
  );
}

/**
 * Un texte d'une ligne montré tel quel, dans une zone de code (`` `…` ``), où le Markdown ne lit rien :
 * ni lien, ni image, ni HTML, ni entité, ni barre oblique, ni adresse nue (#367, point 5). Sert au
 * JSON d'un enregistrement de Grist : échappé par {@link markdownText}, il porterait `\[` dans ses
 * chaînes, une séquence que JSON ne connaît pas, et le modèle la recopierait dans ce qu'il écrit.
 * Dans la zone, le modèle et l'écran lisent le même texte, caractère pour caractère.
 *
 * La zone s'ouvre et se ferme par plus d'accents graves qu'aucune suite du texte n'en porte : aucune
 * ne la ferme avant la fin. Une espace la borde de chaque côté quand le texte commence ou finit par
 * un accent grave, ou commence et finit par une espace : CommonMark en retire une de chaque côté. Le
 * texte est sur une ligne : une fin de ligne y deviendrait une espace. Le nettoyage des caractères
 * invisibles reste à l'appelant (`cleanText`) : une zone de code montre un forçage de direction comme
 * le reste.
 */
export function markdownCode(texte: string): string {
  const suites = texte.match(/`+/g) ?? [];
  const cloture = "`".repeat(
    Math.max(0, ...suites.map((suite) => suite.length)) + 1,
  );
  const bord =
    texte.startsWith("`") ||
    texte.endsWith("`") ||
    (texte.startsWith(" ") && texte.endsWith(" "))
      ? " "
      : "";
  return `${cloture}${bord}${texte}${bord}${cloture}`;
}

/**
 * Une adresse qu'un connecteur montre seule, comme un lien entre `<…>` (`<https://…>`), ou null
 * (#367, point 1). L'interface ne fait plus de lien d'une adresse nue dans le résultat d'un outil :
 * elle ne peut pas y distinguer celle du connecteur de celle d'un tiers. Le connecteur écrit donc la
 * sienne entre chevrons, que CommonMark lit comme un lien automatique. L'adresse passe d'abord par
 * {@link markdownLinkDestination} : en https seulement, sans espace ni `<` ou `>` qui fermeraient
 * les chevrons.
 */
export function markdownAutolink(address: unknown): string | null {
  const destination = markdownLinkDestination(address);
  return destination === null ? null : `<${destination}>`;
}
