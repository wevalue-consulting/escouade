export type AgentVisibility = "public" | "private";

export type AgentActor = {
  id: string;
  role: "admin" | "user";
};

export type AgentProfile = {
  id: string;
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  visibility: AgentVisibility;
  ownerUserId: string | null;
  systemOwned: boolean;
  hidden: boolean;
  pinned: boolean;
  /** An administrator assigned this Team Bot to this person; it stays in their sidebar. */
  assignedToMe?: boolean;
  deletedAt: Date | null;
  /** Where this coworker runs. Null for the Bot in the box. */
  endpoint: string | null;
  /** Whether a key is set for it. Never the key. */
  hasAuth: boolean;
  /**
   * Whether this agent holds a credential for calling tools back.
   *
   * A boolean, never the token: the token exists in a readable form once, in the response that issued
   * it. A surface only needs to know whether to offer "generate" or "rotate".
   */
  hasCallbackToken: boolean;
  /**
   * Whether its owner asked for it to have a computer of its own rather than share theirs.
   *
   * What was asked for, not what happens: an administrator can withdraw "Isolated Bots" from the
   * owner, and then the Bot runs on the shared computer while this stays true, so that giving the
   * switch back restores it. `agents/isolation.ts` decides whether it is in effect now.
   */
  isolated: boolean;
  /** Une publication existe, quelle que soit son audience. */
  published?: boolean;
  /**
   * What the personal starter is told, kept apart from `roleDescription`, which says what it does.
   *
   * The starter is the one Bot a person may edit whose instructions are not its description: the
   * package writes a `system_prompt` for the model and a `role_description` for the person, and a
   * conversation's header shows the second. Every other Bot answers null or leaves it out: a Bot a
   * person made runs on its role description, and a package's own Bot keeps its prompt to itself.
   */
  instructions?: string | null;
  /**
   * What runs it, by the name a person reads ("LangChain", "OpenBot"), or absent when
   * OpenBot doesn't know, such as an agent connected by address with no framework named. Read from
   * what runs it, never its subtitle (`frameworkOf`).
   */
  framework?: string;
  /** #1055. Installation homonyme visible. 0 si elle est seule, 1, 2… si plusieurs. */
  rangCatalogue?: number;
  /**
   * Escouade (#98, spec 02 §4) : un collègue installé depuis le catalogue, sa fiche, la version
   * appliquée et ses deux couches de consignes. Absent pour tout autre collègue. La route ne le
   * renvoie qu'à qui peut gérer le collègue : seuls les administrateurs.
   */
  catalogue?: {
    entryId: string;
    version: number;
    /** La couche de la fiche (`configuration.systemPrompt`), qu'une mise à jour remplace. */
    ficheInstructions: string;
    /** La couche de l'administration (`configuration.addedInstructions`), qu'une mise à jour garde. */
    addedInstructions: string;
  };
};

export type CreateAgentInput = Pick<
  AgentProfile,
  "name" | "title" | "roleDescription" | "visibility"
> & {
  /**
   * The AG-UI endpoint this Bot runs on, or undefined for the one in the box.
   *
   * This field is the AG-UI endpoint for a customer-provided agent. Without it the Bot runs on the
   * built-in endpoint.
   */
  endpoint?: string;
  /**
   * A key this agent sits behind, if any.
   *
   * Write-only. It goes to the vault and is never read back to a person: the edit form shows that a
   * key is set, not what it is. Absent on an update means "leave whatever is there alone", which is
   * why it is optional rather than defaulting to empty; a blank field must not drop a key.
   */
  auth?: { header: string; value: string };
  /**
   * Whether this Bot gets a computer of its own.
   *
   * Optional for the reason `auth` is: absent on an update leaves it as it is, so an edit to a
   * Bot's name never moves it between computers, and absent on a create means no. True needs the
   * "Isolated Bots" switch for whoever sends it; false is always allowed.
   */
  isolated?: boolean;
  /**
   * New instructions for the personal starter. Absent leaves them as they are, and any other Bot
   * ignores it: its instructions are its role description.
   */
  instructions?: string;
  /**
   * The framework a person named for an agent they run themselves, by its id in
   * `shared/harnesses.json`. Read at creation only, and kept in its configuration so the Bot is told
   * what runs it whatever its subtitle says (`frameworkOf`).
   */
  harness?: string;
  /**
   * La tête choisie pour ce collègue IA (`tete-01` … `tete-24`, ou toute graine courte). Absente à la
   * création, la graine est l'identifiant ; absente à la modification, la tête ne change pas.
   */
  avatarSeed?: string;
  /**
   * Escouade (#98, spec 02 §4) : les consignes de la fiche d'un collègue installé depuis le
   * catalogue. Absentes, elles ne changent pas ; tout autre collègue les ignore. Les modifier en fait
   * une modification locale, qu'une mise à jour de la fiche montre en conflit.
   */
  ficheInstructions?: string;
  /**
   * Escouade (#98) : les consignes ajoutées par l'administration à un collègue installé depuis le
   * catalogue. Absentes, elles ne changent pas ; vides, elles sont retirées. Une mise à jour les garde.
   */
  addedInstructions?: string;
};
