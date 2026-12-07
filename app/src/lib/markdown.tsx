import {
  IconFile,
  IconFileText,
  IconPresentation,
  IconTable,
} from "@tabler/icons-react";
import type { ComponentProps } from "react";
import {
  type CodeHighlighterPlugin,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type StreamdownProps,
} from "streamdown";
import { t } from "@/lib/i18n";

/**
 * Shared markdown rendering for Bot prose and tool results.
 *
 * Links open in a new tab with `noreferrer` because content can come from a model or remote MCP
 * server.
 */

/**
 * A document this deployment can recognise, drawn as a chip rather than as underlined text.
 *
 * WHY A CHIP. A knowledge answer is mostly a claim plus the thing it came from, and those two want
 * to look different. Underlined blue text in the middle of a sentence reads as "more about this";
 * a chip with the file's own type on it reads as "this is the document", which is the whole point of
 * a connector that answers from a live system. It also survives the model's phrasing: whether it
 * writes "I found it in X" or lists three files, each one is drawn the same way.
 *
 * Recognition is by URL, and only document hosts this deployment knows about. Anything else is an
 * ordinary link, because a chip asserts "this is a file in a system you have connected" and that
 * is not something to claim about a URL a model wrote.
 */
const DRIVE_KINDS = [
  { match: "/document/", icon: IconFileText, label: "Doc" },
  { match: "/spreadsheets/", icon: IconTable, label: "Sheet" },
  { match: "/presentation/", icon: IconPresentation, label: "Slides" },
] as const;

export function documentChipKind(href: string | undefined) {
  if (!href) return null;

  let url: URL;
  try {
    url = new URL(href);
  } catch {
    // A relative or malformed href is not a recognised document, and is not worth throwing over.
    return null;
  }

  /*
   * Exact hosts, never a suffix test. `docs.google.com.evil.test` ends with the string and is
   * somebody else's domain, and a chip is a statement that this is a real file in a real connected
   * system — the one kind of link where dressing up an impostor does actual harm.
   */
  if (url.protocol !== "https:") return null;
  if (url.hostname === "docs.google.com") {
    const kind = DRIVE_KINDS.find((entry) =>
      url.pathname.includes(entry.match),
    );
    // A docs.google.com URL of some other shape is still a Drive document, just not one of the three.
    return kind ?? { match: "", icon: IconFile, label: "Drive" };
  }
  if (url.hostname === "drive.google.com") {
    return { match: "", icon: IconFile, label: "Drive" };
  }
  /*
   * Same exact-host rule as Drive: a chip asserts "this is a document in a system you have
   * connected", and notion.so.evil.test is somebody else's domain wearing the name.
   */
  if (url.hostname === "notion.so" || url.hostname === "www.notion.so") {
    return { match: "", icon: IconFileText, label: "Notion" };
  }
  return null;
}

export const markdownComponents = {
  a: ({ href, children, ...rest }: ComponentProps<"a">) => {
    const kind = documentChipKind(href);

    if (kind) {
      const Icon = kind.icon;
      return (
        <a
          {...rest}
          /*
           * `align-middle` and the tighter line height keep a chip from pushing the line it sits in
           * taller than its neighbours, which is what turns a paragraph with three citations in it
           * into a ragged block.
           */
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-1.5 py-0.5 align-middle text-xs leading-tight no-underline transition-colors hover:bg-muted"
          href={href}
          rel="noreferrer noopener"
          target="_blank"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" />
          {/* Truncated rather than wrapped: a long file name should not reflow the sentence around it. */}
          <span className="truncate">{children}</span>
          {/*
           * The type, after the name. It answers "can I open this, and with what" without the reader
           * hovering to read a URL, and it is the part a file name often leaves out.
           */}
          <span className="shrink-0 text-muted-foreground">{kind.label}</span>
        </a>
      );
    }

    return (
      <a
        {...rest}
        className="underline underline-offset-2 hover:no-underline"
        href={href}
        rel="noreferrer noopener"
        target="_blank"
      >
        {children}
      </a>
    );
  },
};

type Highlighted = Parameters<
  NonNullable<Parameters<CodeHighlighterPlugin["highlight"]>[1]>
>[0];

/** [light, dark]: Streamdown colours each token with both and OpenBot's `.dark` class picks one. */
const CODE_THEMES: ["github-light", "github-dark"] = [
  "github-light",
  "github-dark",
];

let codePlugin: Promise<CodeHighlighterPlugin> | undefined;

/** Streamdown's code plugin, fetched the first time a code block is drawn and kept from then on. */
function loadCodePlugin(): Promise<CodeHighlighterPlugin> {
  codePlugin ??= import("@streamdown/code").then(({ createCodePlugin }) =>
    createCodePlugin({ themes: CODE_THEMES }),
  );
  return codePlugin;
}

let loadedCodePlugin: CodeHighlighterPlugin | undefined;

/**
 * Syntax highlighting for fenced code, through Streamdown's own code plugin (Shiki), on every surface
 * that draws a Bot's markdown, so a code block follows the theme switch without being redrawn.
 *
 * LOADED WITH THE FIRST CODE BLOCK, NOT WITH THE CHAT. `@streamdown/code` imports Shiki's full entry
 * and its JavaScript regex engine at the top, so importing it here statically put Shiki's core in the
 * chunk every conversation loads, highlighted code or not. Shiki's grammars and themes were already
 * separate chunks, fetched per language. This stands in for the plugin with the same interface,
 * answers "not ready yet" to the first code block (Streamdown draws the plain code and waits for the
 * callback, exactly as it does while a grammar loads) and hands every call on once the plugin is in.
 */
export const markdownPlugins: { code: CodeHighlighterPlugin } = {
  code: {
    name: "shiki",
    type: "code-highlighter",
    getThemes: () => CODE_THEMES,
    supportsLanguage: (language) =>
      loadedCodePlugin?.supportsLanguage(language) ?? true,
    getSupportedLanguages: () =>
      loadedCodePlugin?.getSupportedLanguages() ?? [],
    highlight(options, callback) {
      if (loadedCodePlugin)
        return loadedCodePlugin.highlight(options, callback);
      loadCodePlugin()
        .then((plugin) => {
          loadedCodePlugin = plugin;
          const highlighted: Highlighted | null = plugin.highlight(
            options,
            callback,
          );
          if (highlighted) callback?.(highlighted);
        })
        .catch((error: unknown) => {
          // The code stays drawn, unhighlighted; say why rather than leave it plain for no reason.
          console.error("Couldn't load syntax highlighting:", error);
          codePlugin = undefined;
        });
      return null;
    },
  },
};

/** The part of a markdown tree this reads: a node, its text if it is text, and what it contains. */
type MarkdownNode = {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  /** Where the parser found it in the text it read; absent on a node a transform made. */
  position?: { start?: { offset?: number } };
};

const LINE_ENDING = /\r\n|\r|\n/;

/**
 * Every line ending inside running text becomes a line break, the way a chat shows what was typed.
 *
 * Only `text` nodes are split. Fenced and inline code, and raw HTML, keep their text in `value` with
 * no children, so their line endings are never touched; a line ending inside a list item, a quote, a
 * link or emphasis is a break where the Bot put it.
 */
function breakLineEndings(node: MarkdownNode) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (
      child.type !== "text" ||
      !child.value ||
      !LINE_ENDING.test(child.value)
    ) {
      breakLineEndings(child);
      return [child];
    }
    return child.value
      .split(LINE_ENDING)
      .flatMap((line, index): MarkdownNode[] => [
        ...(index > 0 ? [{ type: "break" }] : []),
        ...(line ? [{ type: "text", value: line }] : []),
      ]);
  });
}

/**
 * The remark plugins for a Bot's reply in a conversation: Streamdown's own, plus a single line ending
 * drawn as a line break.
 *
 * WHY. Markdown reads one line ending as a space and wants a blank line or two trailing spaces for a
 * new line. A Bot asked for something "one per line" writes `Red\nGreen\nBlue` and the reader saw
 * "Red Green Blue", while their own message beside it keeps every line they typed. In a chat a line
 * ending is a line ending. Streamdown has no setting for it; its docs point at `remark-breaks`, whose
 * last release was September 2023, so this is the same transform written here in a dozen lines.
 *
 * ONLY FOR REPLIES. A document, a SKILL.md or a tool's answer is markdown written to be read as
 * markdown, where a wrapped line is meant to join the line before it, and keeps Streamdown's
 * defaults. One array for the module, so Streamdown sees the same plugins on every render.
 */
export const replyRemarkPlugins: NonNullable<StreamdownProps["remarkPlugins"]> =
  [
    ...Object.values(defaultRemarkPlugins),
    named(
      "escouadeReplyLineBreaks",
      () => (tree: MarkdownNode) => breakLineEndings(tree),
    ),
  ];

/**
 * Escouade (#367, point 1) : a remark plugin under a name of its own.
 *
 * WHY. Streamdown keeps one processor per list of plugins, keyed by each plugin's function `name`
 * (`generateCacheKey`, Streamdown 2.6.0). An arrow function written inside an array has no name, so
 * two lists that differ only by such a plugin share one processor: whichever renders first serves
 * both. The name is set by hand, not left to a function declaration, because the production build
 * may shorten declared names.
 */
function named<Plugin extends (...args: never[]) => unknown>(
  name: string,
  plugin: Plugin,
): Plugin {
  return Object.defineProperty(plugin, "name", { value: name });
}

/**
 * Whether a link was written with its own brackets: `[text](address)` or `<address>`. A link GFM
 * made of a bare address has neither. GFM makes those two ways: its tokenizer, whose link starts at
 * the address itself, and a transform over the text once it is read (`mdast-util-gfm-autolink-literal`),
 * whose link has no position at all.
 */
function writtenAsALink(node: MarkdownNode, source: string): boolean {
  const offset = node.position?.start?.offset;
  if (offset === undefined) return false;
  const first = source.charAt(offset);
  return first === "[" || first === "<";
}

/** Every link GFM made of a bare address becomes the text it showed: the address, not clickable. */
function unlinkBareAddresses(node: MarkdownNode, source: string) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === "link" && !writtenAsALink(child, source))
      return child.children ?? [];
    unlinkBareAddresses(child, source);
    return [child];
  });
}

/**
 * Escouade (#367, point 1) : the remark plugins for a tool's answer. Streamdown's own, and a bare
 * address (`https://…`, `www.…`, `name@domain`) stays text instead of becoming a link.
 *
 * WHY. A tool's answer carries what somebody else wrote: a subject, a sender's name, a file name, a
 * Grist cell, an email body. The connectors escape the Markdown of the short fields (#346), but GFM
 * reads a link into a bare address after the escapes are resolved, so `https\://…` is a link all the
 * same: no escape on the server side keeps it from being one without changing the text the person
 * reads. A link the connector writes itself has brackets, `[subject](address)` or `<address>`, and
 * stays a link, `mailto:` of a valid address included.
 *
 * ONLY FOR TOOL ANSWERS. A Bot's reply keeps GFM's bare links: the model can write any link it likes
 * with brackets, so taking the bare ones away there would close nothing.
 */
export const toolResultRemarkPlugins: NonNullable<
  StreamdownProps["remarkPlugins"]
> = [
  ...Object.values(defaultRemarkPlugins),
  named(
    "escouadeToolResultBareAddresses",
    () => (tree: MarkdownNode, file: { value?: unknown }) =>
      unlinkBareAddresses(tree, String(file.value ?? "")),
  ),
];

/** Un nœud de l'arbre HTML (hast) : ce que lit et écrit le greffon des images. */
type HtmlNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HtmlNode[];
};

/**
 * Escouade (#387) : ce qu'une image devient, un texte qui dit qu'elle n'est pas affichée, son texte
 * de remplacement et son adresse, en clair. Rien n'y est chargé, et l'adresse ne s'ouvre pas d'un
 * clic.
 */
function imageEnTexte(image: HtmlNode): HtmlNode {
  const alt =
    typeof image.properties?.alt === "string"
      ? image.properties.alt.trim()
      : "";
  const adresse =
    typeof image.properties?.src === "string" ? image.properties.src : "";
  const libelle = alt
    ? t(`Image non affichée : ${alt}`, `Image not shown: ${alt}`)
    : t("Image non affichée", "Image not shown");
  return {
    type: "element",
    tagName: "span",
    properties: {
      className: ["text-muted-foreground", "italic", "break-all"],
      dataEscouadeImage: "non-affichee",
    },
    children: [
      { type: "text", value: adresse ? `${libelle} (${adresse})` : libelle },
    ],
  };
}

/** Chaque image devient du texte, et chaque `<source>` (celle d'un `<picture>`) disparaît. */
function imagesEnTexte(node: HtmlNode) {
  if (!node.children) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === "element" && child.tagName === "source") return [];
    if (child.type === "element" && child.tagName === "img")
      return [imageEnTexte(child)];
    imagesEnTexte(child);
    return [child];
  });
}

const { harden: streamdownHarden, ...streamdownAvantHarden } =
  defaultRehypePlugins;

/**
 * Escouade (#387) : les greffons HTML (rehype) de chaque `<Streamdown>` de l'interface. Ceux de
 * Streamdown, et aucune image chargée : une image, écrite en Markdown (`![x](adresse)`) ou en HTML
 * (`<img>`, `<picture>`), s'affiche en texte (`imageEnTexte`).
 *
 * POURQUOI. Une image se charge dès qu'elle est dans la page : le navigateur de la personne demande
 * son adresse, avec ce qu'elle porte (un morceau de la conversation dans la requête, par exemple),
 * sans que personne ait cliqué. Mesuré dans un vrai Chromium (#387) : Streamdown 2.6.0 règle
 * `rehype-harden` avec `allowedImagePrefixes: ["*"]`, et une image d'un résultat d'outil (même sur
 * une ligne encore fermée) ou d'une réponse appelait n'importe quel hôte. Le texte d'un tiers (un
 * courriel, un document, une page) l'écrit, ou le modèle sous son influence. Aucune politique de
 * sécurité du contenu (CSP) ne l'arrêtait : l'application n'en sert pas.
 *
 * AUCUNE IMAGE, MÊME DE L'APPLICATION. Rien n'écrit d'image en Markdown dans Escouade : les pièces
 * jointes, les captures de l'ordinateur et les têtes ont leurs propres composants. Une image vers
 * l'origine de l'application serait une requête GET avec les cookies de la personne. Une image
 * `data:` ou `blob:` n'a jamais été affichée ici : la désinfection de Streamdown
 * (`hast-util-sanitize`) n'admet que `http` et `https` dans `src`.
 *
 * `<source>` AUSSI. La désinfection admet `<picture><source srcset>`, et `rehype-harden` ne lit que
 * le `src` d'une image : le `srcset` d'une source se chargerait à côté d'une image admise.
 *
 * APRÈS LA DÉSINFECTION, AVANT `harden`. Après : le HTML brut est alors un arbre, et ce qui reste
 * est ce que la page recevrait. Avant `harden` : sinon `harden` remplace déjà certaines images
 * (`data:`, sans adresse) par son propre texte, en anglais. `harden` garde son rôle pour les liens.
 *
 * Nommé (`named`) : Streamdown garde un traitement par liste de greffons, retrouvé par le nom de
 * chacun (voir `named`). Sans nom, une autre liste de même forme, dont le greffon n'a pas de nom non
 * plus, partagerait ce traitement : la première affichée servirait les deux, et les images
 * reviendraient selon l'ordre d'affichage.
 */
export const markdownRehypePlugins: NonNullable<
  StreamdownProps["rehypePlugins"]
> = [
  ...Object.values(streamdownAvantHarden),
  named("escouadeImagesEnTexte", () => (tree: HtmlNode) => imagesEnTexte(tree)),
  streamdownHarden,
];
