import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import {
  IconAlertTriangle,
  IconBolt,
  IconDeviceDesktop,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import {
  ClearBrowserDialog,
  useClearBrowserData,
} from "@/components/browser/browser-bar";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { StaggerItem } from "@/components/layout/stagger";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useBotNames } from "@/lib/agents/bot-names";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { clearBrowserMutationOptions } from "@/lib/browser/mutations";
import {
  type HostAccessPendingOperation,
  type HostFolderGrant,
  hostAccessQueryOptions,
  requestHostFolderGrantMutationOptions,
  revokeHostFolderGrantMutationOptions,
  stopHostAccessMutationOptions,
} from "@/lib/computers/host-access";
import { setComputerStateMutationOptions } from "@/lib/computers/mutations";
import {
  type ComputerProfile,
  computerFleetQueryOptions,
} from "@/lib/computers/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { intlLocale, plural, t } from "@/lib/i18n";
import { useManagePaths } from "@/lib/manage-paths";
import { PRODUCT } from "@/lib/product-name";

/** One row's identity: the computer, and on a shared computer the Bot's seat on it. */
function rowId(computer: ComputerProfile): string {
  return `${computer.computer}|${computer.botId ?? ""}`;
}

/**
 * A person's own OpenBot browser, the one Teach a Bot records in. It is listed beside the Bots' browsers, under an id
 * that is no Bot's, so it read "A Bot no longer here" until it was named for what it is.
 */
function isOwnBrowser(computer: ComputerProfile): boolean {
  return computer.botId !== undefined && isPersonBrowserId(computer.botId);
}

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none.
 *
 * In the personal edition this is one person's one computer. What only a team can act on goes: the
 * notice about giving each person a computer of their own, whose seat a row is, and where its
 * traffic leaves. Each Bot's browser stays, with Stop and Reset, because this is the one place the
 * person can sign a Bot out of everything.
 */
export function ComputersPage({ children }: { children?: ReactNode } = {}) {
  const paths = useManagePaths();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  /** The row currently running a stop/reset request. */
  const [busy, setBusy] = useState<string | null>(null);
  /** Reset deletes the browser profiles, so it requires confirmation. */
  const [confirming, setConfirming] = useState<ComputerProfile | null>(null);
  /** Updating restarts a running computer mid-task, so it is confirmed too. */
  const [confirmingUpdate, setConfirmingUpdate] =
    useState<ComputerProfile | null>(null);
  const queryClient = useQueryClient();
  const nameFor = useBotNames();
  /*
   * The person's own OpenBot browser is cleared the way Teach a Bot clears it: a recording in it ends first, and its
   * Recorder connection ends with the profile. A Bot's Reset does neither.
   */
  const clearOwnBrowser = useMutation(clearBrowserMutationOptions(queryClient));
  const clearing = useClearBrowserData(clearOwnBrowser);

  const fleet = useQuery(computerFleetQueryOptions());
  const hostAccess = useQuery(hostAccessQueryOptions());
  const agents = useQuery(agentListQueryOptions());
  const setState = useMutation(setComputerStateMutationOptions(queryClient));
  const requestGrant = useMutation(
    requestHostFolderGrantMutationOptions(queryClient),
  );
  const revokeGrant = useMutation(
    revokeHostFolderGrantMutationOptions(queryClient),
  );
  const stopHostAccess = useMutation(
    stopHostAccessMutationOptions(queryClient),
  );

  const computers = fleet.data?.computers ?? null;
  const isolation = fleet.data?.isolation ?? null;
  /*
   * A list that could not be read. A refused stop, reset or update is said beside the buttons
   * instead, because the top of this page is a long scroll away from them.
   */
  const problem = fleet.error
    ? t(
        "Impossible de charger les ordinateurs. Rechargez la page.",
        "Couldn't load the computers. Reload the page.",
      )
    : null;
  const hostProblem = hostAccess.error
    ? hostAccess.error.message
    : requestGrant.error
      ? requestGrant.error.message
      : revokeGrant.error
        ? revokeGrant.error.message
        : stopHostAccess.error
          ? stopHostAccess.error.message
          : null;

  const run = (
    computer: ComputerProfile,
    action: "stop" | "reset" | "update",
  ) => {
    setBusy(rowId(computer));
    setConfirming(null);
    setConfirmingUpdate(null);
    setState.mutate(
      {
        action,
        computer: computer.computer,
        ...(computer.botId ? { botId: computer.botId } : {}),
      },
      { onSettled: () => setBusy(null) },
    );
  };

  /**
   * Whose computer a row is, in the words the rest of Admin uses.
   *
   * A person's computer is named for the person. An isolated Bot's is named for the Bot. On a shared
   * computer a row is one person's seat on one Bot, so it names both.
   */
  const titleOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer)) {
      if (personal)
        return t(`Votre navigateur ${PRODUCT}`, `Your ${PRODUCT} browser`);
      const owner = computer.person?.name ?? computer.person?.email;
      return owner
        ? t(
            `Le navigateur ${PRODUCT} de ${owner}`,
            `${owner}'s ${PRODUCT} browser`,
          )
        : t(
            `Le navigateur ${PRODUCT} d'une personne`,
            `A person's ${PRODUCT} browser`,
          );
    }
    // One person, so a row is one of their Bots.
    if (personal)
      return computer.botId
        ? nameFor(computer.botId)
        : t("Ordinateur", "Computer");
    const person =
      computer.person?.name ?? computer.person?.email ?? computer.personId;
    if (computer.kind === "person") {
      return computer.botId
        ? `${person} · ${nameFor(computer.botId)}`
        : t(`L'ordinateur de ${person}`, `${person}'s computer`);
    }
    return computer.botId ? nameFor(computer.botId) : computer.computer;
  };

  /** What a row carries, said once before its state. */
  const scopeOf = (computer: ComputerProfile): string => {
    if (isOwnBrowser(computer))
      return t(
        "Son propre navigateur pour « Former un collègue IA »",
        "Their own browser for Teach a Bot",
      );
    if (computer.kind === "person") {
      return computer.botId
        ? t(
            "Le profil et le dossier de cette personne pour ce collègue IA",
            "This person's profile and folder for this Bot",
          )
        : t(
            "Fait tourner tous les collègues IA qu'utilise cette personne",
            "Runs every Bot this person uses",
          );
    }
    return isolation === "shared"
      ? t(
          "Le profil de ce collègue IA d'avant que chaque personne ait le sien",
          "This Bot's profile from before each person had their own",
        )
      : t(
          "Isolé : un ordinateur à lui, partagé par toutes les personnes qui l'utilisent",
          "Isolated: a computer of its own, shared by everyone who uses it",
        );
  };

  /** Whether its browser runs, and when it starts again. */
  const stateOf = (computer: ComputerProfile): string => {
    const since = computer.running
      ? t(
          `Navigateur ouvert depuis ${new Date(computer.startedAt ?? "").toLocaleTimeString(intlLocale())}`,
          `Browser running since ${new Date(computer.startedAt ?? "").toLocaleTimeString(intlLocale())}`,
        )
      : t("Aucun navigateur ouvert", "No browser running");
    if (!isOwnBrowser(computer))
      return computer.running
        ? since
        : t(
            `${since}. Il démarre la prochaine fois que le collègue IA en a besoin.`,
            `${since}. It starts when the Bot next needs it.`,
          );
    // In the team edition the row already says it is that person's browser for Teach a Bot.
    if (!personal) return since;
    return computer.running
      ? t(
          `${since}. Vous y enregistrez avec « Former un collègue IA ».`,
          `${since}. You record in it with Teach a Bot.`,
        )
      : t(
          `${since}. Il s'ouvre quand vous enregistrez avec « Former un collègue IA ».`,
          `${since}. It opens when you record with Teach a Bot.`,
        );
  };

  return (
    <PageShell
      description={
        personal
          ? t(
              "Vos collègues IA partagent un ordinateur. Chacun y garde son propre profil de navigateur, ce qui le garde connecté. Une commande lancée par un collègue IA peut tout de même lire les fichiers d'un autre.",
              "Your Bots share one computer. Each Bot keeps its own browser profile there, which keeps it signed in. A command one Bot runs can still read another Bot's files.",
            )
          : t(
              "L'ordinateur de chaque personne, et celui de chaque collègue IA isolé. Chaque collègue IA y garde son propre profil de navigateur, ce qui le garde connecté. Réinitialiser un ordinateur déconnecte de tout chaque collègue IA qui s'y trouve.",
              "Each person's computer, and each isolated Bot's. Every Bot keeps its own browser profile on it, which keeps that Bot signed in. Resetting a computer signs every Bot on it out of everything.",
            )
      }
      title={
        personal ? t("Ordinateur", "Computer") : t("Ordinateurs", "Computers")
      }
    >
      {problem ? (
        <p
          className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
          role="alert"
        >
          {problem}
        </p>
      ) : null}

      {personal ? null : isolation === "shared" ? (
        <p className="mt-4 rounded-md border border-warning/40 bg-warning-surface px-3 py-2 text-sm">
          <span className="font-medium">
            {t(
              "Les collègues IA de toutes les personnes tournent sur un seul ordinateur.",
              "Every person's Bots run on one computer.",
            )}
          </span>{" "}
          {t(
            "Chaque personne garde son propre profil de navigateur et son dossier pour chaque collègue IA : les connexions ne sont pas partagées. Une commande lancée par un collègue IA peut tout de même lire les fichiers d'un autre. Définissez ",
            "Each person keeps their own browser profile and folder for each Bot, so logins aren't shared. A command one Bot runs can still read another's files. Set ",
          )}
          <code>COMPUTER_SUPERVISOR_URL</code>
          {t(
            " pour donner à chaque personne son propre ordinateur.",
            " to give each person a computer of their own.",
          )}
        </p>
      ) : isolation === "per-person" ? (
        <p className="mt-4 rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
          {t(
            "Chaque personne a son propre ordinateur, sur lequel tournent tous les collègues IA qu'elle utilise, y compris les collègues IA publics créés par d'autres. Chaque collègue IA y garde son propre profil de navigateur et son dossier, mais une commande lancée par un collègue IA peut atteindre tout le reste de l'ordinateur de cette personne. Un collègue IA isolé a son propre ordinateur.",
            "Each person has their own computer, and every Bot they use runs on it, public Bots made by other people included. Each Bot keeps its own browser profile and folder there, but a command one Bot runs can reach anything else on that person's computer. An isolated Bot has a computer of its own.",
          )}
        </p>
      ) : null}

      {/* Escouade : sans l'application de bureau, aucun hôte ne répondra jamais ; la section ne
          servirait qu'à dire ce qui manque. Elle n'apparaît que si le serveur ne dit pas « pas de
          bureau » (pendant le chargement et en cas d'erreur, elle reste, pour montrer l'erreur). */}
      {hostAccess.data?.desktop === false ? null : (
        <HostFoldersSection
          connected={hostAccess.data?.connected ?? false}
          // Ici, le serveur n'a pas dit « pas de bureau » : il suffit qu'il ait répondu.
          desktop={hostAccess.data !== undefined}
          grants={hostAccess.data?.grants ?? []}
          botIds={(agents.data ?? []).map((agent) => agent.id)}
          loading={hostAccess.isPending || agents.isPending}
          nameFor={nameFor}
          onGrant={(botId) => requestGrant.mutate({ botId })}
          onRevoke={(grantId) => revokeGrant.mutate({ grantId })}
          onStop={() => stopHostAccess.mutate()}
          pending={hostAccess.data?.pending ?? []}
          personal={personal}
          problem={hostProblem}
          requestingBotId={
            requestGrant.isPending
              ? (requestGrant.variables?.botId ?? null)
              : null
          }
          revokingGrantId={
            revokeGrant.isPending
              ? (revokeGrant.variables?.grantId ?? null)
              : null
          }
          stopping={stopHostAccess.isPending}
        />
      )}

      <PageSection
        title={
          personal
            ? t("Les navigateurs de vos collègues IA", "Your Bots' browsers")
            : t("Ordinateurs de ce déploiement", "Computers in this deployment")
        }
      >
        {setState.error ? (
          <p
            className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
            role="alert"
          >
            {setState.error.message}
          </p>
        ) : null}
        {computers === null && problem ? (
          <PageEmpty
            icon={IconAlertTriangle}
            title={t(
              "Impossible de charger la liste",
              "Couldn't load the list",
            )}
          />
        ) : computers === null ? null : computers.length === 0 ? (
          <PageEmpty
            icon={IconDeviceDesktop}
            title={
              personal
                ? t("Aucun navigateur pour l'instant", "No browsers yet")
                : t("Aucun ordinateur pour l'instant", "No computers yet")
            }
          >
            {personal
              ? t(
                  "Un navigateur démarre la première fois qu'un collègue IA ouvre une page.",
                  "One starts the first time a Bot opens a page.",
                )
              : t(
                  "Un ordinateur apparaît la première fois qu'un collègue IA ouvre une page.",
                  "One shows up the first time a Bot opens a page.",
                )}
          </PageEmpty>
        ) : (
          <PageRows>
            {computers.map((computer, index) => (
              <StaggerItem index={index} key={rowId(computer)}>
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle title={computer.computer}>
                      {titleOf(computer)}
                    </ItemTitle>
                    <ItemDescription>
                      {personal ? null : `${scopeOf(computer)} · `}
                      {stateOf(computer)}
                      {personal
                        ? null
                        : ` · ${
                            computer.egress === undefined
                              ? t("Sortie non signalée", "Egress not reported")
                              : computer.egress === null
                                ? t("Sort directement", "Leaves directly")
                                : t(
                                    `Sort par ${computer.egress}`,
                                    `Leaves through ${computer.egress}`,
                                  )
                          }`}
                      {computer.updateAvailable
                        ? t(" · Mise à jour disponible", " · Update available")
                        : ""}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    {computer.updateAvailable ? (
                      <Button
                        disabled={busy === rowId(computer)}
                        onClick={() => setConfirmingUpdate(computer)}
                        size="sm"
                        variant="outline"
                      >
                        {t("Mettre à jour l'ordinateur", "Update computer")}
                      </Button>
                    ) : null}
                    <Button
                      disabled={busy === rowId(computer) || !computer.running}
                      onClick={() => void run(computer, "stop")}
                      size="sm"
                      variant="outline"
                    >
                      {busy === rowId(computer)
                        ? t("En cours…", "Working…")
                        : t("Arrêter le navigateur", "Stop browser")}
                    </Button>
                    {personal && isOwnBrowser(computer) ? (
                      <Button
                        disabled={
                          busy === rowId(computer) || clearOwnBrowser.isPending
                        }
                        onClick={clearing.ask}
                        size="sm"
                        variant="outline"
                      >
                        {t(
                          "Effacer les données du navigateur",
                          "Clear browser data",
                        )}
                      </Button>
                    ) : (
                      <Button
                        disabled={busy === rowId(computer)}
                        onClick={() => setConfirming(computer)}
                        size="sm"
                        variant="outline"
                      >
                        {t("Réinitialiser", "Reset")}
                      </Button>
                    )}
                  </ItemActions>
                </Item>
                {index !== computers.length - 1 && <Separator />}
              </StaggerItem>
            ))}
          </PageRows>
        )}
      </PageSection>

      {/*
       * A DIALOG RATHER THAN AN INLINE CONFIRM. Resetting signs a Bot out of everything it has ever
       * logged into and cannot be undone, and the row it was confirmed on was one of several
       * identical-looking rows. The dialog names whose computer it is, so the sentence somebody
       * agrees to says which computer it destroys.
       */}
      <Dialog
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        open={confirming !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {personal
                ? confirming?.botId
                  ? t(
                      `Réinitialiser le navigateur de ${nameFor(confirming.botId)} ?`,
                      `Reset ${nameFor(confirming.botId)}'s browser?`,
                    )
                  : t("Réinitialiser l'ordinateur ?", "Reset the computer?")
                : t(
                    `Réinitialiser ${confirming ? titleOf(confirming) : ""} ?`,
                    `Reset ${confirming ? titleOf(confirming) : ""}?`,
                  )}
            </DialogTitle>
            <DialogDescription>
              {confirming?.kind === "person" && !confirming.botId
                ? t(
                    "Le profil de chaque collègue IA sur l'ordinateur de cette personne est supprimé. Chacun est déconnecté de tous les services et repart de zéro.",
                    "Every Bot's profile on this person's computer is deleted. Each is signed out of every service and starts clean.",
                  )
                : confirming && isOwnBrowser(confirming)
                  ? t(
                      "Son profil est supprimé. La personne est déconnectée de tous les sites auxquels elle s'y était connectée.",
                      "Its profile is deleted. The person is signed out of every site they signed in to in it.",
                    )
                  : t(
                      "Son profil est supprimé. Le collègue IA est déconnecté de tous les services et repart de zéro.",
                      "Its profile is deleted. The Bot is signed out of every service and starts clean.",
                    )}{" "}
              {t("Cette action est définitive.", "You can't undo this.")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setConfirming(null)}
              size="sm"
              variant="ghost"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={confirming !== null && busy === rowId(confirming)}
              onClick={() => {
                if (confirming) void run(confirming, "reset");
              }}
              size="sm"
              variant="destructive"
            >
              {confirming !== null && busy === rowId(confirming)
                ? t("Réinitialisation…", "Resetting…")
                : t("Réinitialiser", "Reset it")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ClearBrowserDialog
        clear={clearOwnBrowser}
        onOpenChange={clearing.setAsking}
        open={clearing.asking}
      />

      <Dialog
        onOpenChange={(open) => {
          if (!open) setConfirmingUpdate(null);
        }}
        open={confirmingUpdate !== null}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(
                `Mettre à jour ${confirmingUpdate ? titleOf(confirmingUpdate) : ""} ?`,
                `Update ${confirmingUpdate ? titleOf(confirmingUpdate) : ""}?`,
              )}
            </DialogTitle>
            <DialogDescription>
              {t(
                `Il passe à l'image d'ordinateur qu'utilise désormais ${paths.deploymentName}. Ses fichiers et ses connexions sont conservés. S'il est en marche, il redémarre et interrompt ce qu'il fait.`,
                `It moves to the computer image ${paths.deploymentName} now runs. Its files and sign-ins are kept. If it's running, it restarts and stops what it's doing.`,
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setConfirmingUpdate(null)}
              size="sm"
              variant="ghost"
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              disabled={
                confirmingUpdate !== null && busy === rowId(confirmingUpdate)
              }
              onClick={() => {
                if (confirmingUpdate) void run(confirmingUpdate, "update");
              }}
              size="sm"
            >
              {confirmingUpdate !== null && busy === rowId(confirmingUpdate)
                ? t("Mise à jour…", "Updating…")
                : t("Mettre à jour", "Update it")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {personal ? (
        <p className="mt-4 text-muted-foreground text-sm">
          <strong>{t("Arrêter le navigateur", "Stop browser")}</strong>
          {t(
            " ferme un navigateur et conserve ses connexions. Il redémarre la prochaine fois qu'on en a besoin. ",
            " closes a browser and keeps its sign-ins. It starts again the next time it's needed. ",
          )}
          <strong>{t("Réinitialiser", "Reset")}</strong>{" "}
          {t(
            "supprime le profil de navigateur d'un collègue IA et le déconnecte de tout.",
            "deletes a Bot's browser profile and signs it out of everything.",
          )}{" "}
          {computers?.some(isOwnBrowser) ? (
            <>
              <strong>
                {t("Effacer les données du navigateur", "Clear browser data")}
              </strong>
              {t(
                ` fait de même pour votre navigateur ${PRODUCT}.`,
                ` does the same for your ${PRODUCT} browser.`,
              )}{" "}
            </>
          ) : null}
          {t("Chaque action apparaît dans", "Each shows in")}{" "}
          <Link className="underline" {...paths.audit()}>
            {paths.auditLabel}
          </Link>
          .
        </p>
      ) : (
        <p className="mt-4 text-muted-foreground text-sm">
          <strong>{t("Arrêter", "Stop")}</strong>
          {t(
            " ferme les navigateurs de l'ordinateur et conserve leurs connexions. Il redémarre la prochaine fois qu'un collègue IA en a besoin.",
            " closes the computer's browsers and keeps their logins. It starts again the next time a Bot needs it.",
          )}{" "}
          <strong>{t("Réinitialiser", "Reset")}</strong>
          {t(
            " supprime les profils et déconnecte de tout chaque collègue IA qui s'y trouve. ",
            " deletes the profiles and signs every Bot on it out of everything. ",
          )}
          <strong>{t("Mettre à jour l'ordinateur", "Update computer")}</strong>
          {t(
            " apparaît quand un ordinateur utilise une image plus ancienne. L'ordinateur passe à la nouvelle et conserve ses fichiers et ses connexions. Les trois actions apparaissent dans",
            " shows when a computer runs an older image. It moves the computer to the new one and keeps its files and sign-ins. All three show in",
          )}{" "}
          <Link className="underline" {...paths.audit()}>
            {paths.auditLabel}
          </Link>
          .
        </p>
      )}
      {children}
    </PageShell>
  );
}

type HostFoldersSectionProps = {
  botIds: string[];
  connected: boolean;
  /**
   * Escouade : le serveur a répondu, et ne dit pas « pas de bureau » (un serveur plus ancien ne le
   * dit pas du tout : c'est oui). Faux sans réponse (chargement, erreur) : « l'application de bureau
   * est hors ligne » ne vaut qu'avec une réponse.
   */
  desktop: boolean;
  grants: HostFolderGrant[];
  loading: boolean;
  nameFor: (botId: string) => string;
  onGrant: (botId: string) => void;
  onRevoke: (grantId: string) => void;
  onStop: () => void;
  pending: HostAccessPendingOperation[];
  /**
   * The personal edition, where the person reading is the one OpenBot Desktop asks. In the team
   * edition the desktop's owner may be somebody else, so a waiting request names them instead.
   */
  personal: boolean;
  problem: string | null;
  requestingBotId: string | null;
  revokingGrantId: string | null;
  stopping: boolean;
};

function HostFoldersSection({
  botIds: knownBotIds,
  connected,
  desktop,
  grants,
  loading,
  nameFor,
  onGrant,
  onRevoke,
  onStop,
  pending,
  personal,
  problem,
  requestingBotId,
  revokingGrantId,
  stopping,
}: HostFoldersSectionProps) {
  const paths = useManagePaths();
  const botIds = Array.from(
    new Set([
      ...knownBotIds,
      ...grants.map((grant) => grant.botId),
      // Stop folder access is addressed to every Bot ("*"), not one: it is no Bot's row.
      ...pending.map((one) => one.botId).filter((botId) => botId !== ALL_BOTS),
    ]),
  ).sort((left, right) => nameFor(left).localeCompare(nameFor(right)));

  return (
    <PageSection
      description={t(
        "Choisissez les dossiers qu'un collègue IA peut lire sur cet ordinateur. L'application de bureau demande avant chaque modification ou commande. L'accès prend fin quand vous arrêtez Escouade.",
        "Choose folders a Bot can read on this computer. The desktop app asks before each edit or command. Access ends when you stop OpenBot.",
      )}
      title={t("Dossiers de cet ordinateur", "Folders on this computer")}
    >
      {problem ? (
        <p
          className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
          role="alert"
        >
          {problem}
        </p>
      ) : null}

      {desktop && !connected && !loading ? (
        <p className="mb-3 rounded-md border border-warning/40 bg-warning-surface px-3 py-2 text-sm">
          {t(
            "L'application de bureau est hors ligne. Ouvrez-la pour valider des dossiers ou lancer des commandes.",
            "The desktop app is offline. Open it to approve folders or run commands.",
          )}
        </p>
      ) : null}

      {loading ? null : botIds.length === 0 ? (
        <PageEmpty
          icon={IconBolt}
          title={t("Aucun collègue IA pour l'instant", "No Bots yet")}
        >
          {t(
            "Créez-en un, puis choisissez ses dossiers.",
            "Create one, then choose its folders.",
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {botIds.map((botId, index) => (
            <StaggerItem index={index} key={botId}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{nameFor(botId)}</ItemTitle>
                  <ItemDescription>
                    {summaryFor(botId, grants, pending)}
                  </ItemDescription>
                  <FolderGrantList
                    botId={botId}
                    grants={grants}
                    onRevoke={onRevoke}
                    pending={pending}
                    personal={personal}
                    revokingGrantId={revokingGrantId}
                  />
                </ItemContent>
                <ItemActions>
                  <Button
                    disabled={!connected || requestingBotId === botId}
                    onClick={() => onGrant(botId)}
                    size="sm"
                    variant="outline"
                  >
                    {requestingBotId === botId
                      ? t("En attente…", "Waiting…")
                      : t("Choisir un dossier", "Choose folder")}
                  </Button>
                </ItemActions>
              </Item>
              {index !== botIds.length - 1 && <Separator />}
            </StaggerItem>
          ))}
        </PageRows>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-muted-foreground text-sm">
        <p>
          {t(
            "Les dossiers sont en lecture seule. Quand un collègue IA doit écrire, l'application de bureau vous le demande d'abord.",
            "Folders are read-only. When a Bot needs to write, the desktop app asks you first.",
          )}
        </p>
        <div className="flex items-center gap-3">
          <Button
            disabled={!connected || stopping}
            onClick={onStop}
            size="sm"
            variant="outline"
          >
            {stopping
              ? t("Arrêt…", "Stopping…")
              : t("Arrêter l'accès aux dossiers", "Stop folder access")}
          </Button>
          <Link className="underline" {...paths.audit()}>
            {t(`Ouvrir ${paths.auditLabel}`, `Open ${paths.auditLabel}`)}
          </Link>
        </div>
      </div>
    </PageSection>
  );
}

function FolderGrantList({
  botId,
  grants,
  onRevoke,
  pending,
  personal,
  revokingGrantId,
}: {
  botId: string;
  grants: HostFolderGrant[];
  onRevoke: (grantId: string) => void;
  pending: HostAccessPendingOperation[];
  personal: boolean;
  revokingGrantId: string | null;
}) {
  const botGrants = grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  );
  const botPending = pending.filter((request) => request.botId === botId);

  if (botGrants.length === 0 && botPending.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-2">
      {botGrants.map((grant) => (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2"
          key={grant.id}
        >
          <div className="min-w-0">
            <p className="truncate font-medium text-sm">{grant.displayName}</p>
            <p className="text-muted-foreground text-xs">
              {personal
                ? t("Lecture seule", "Read-only")
                : t(
                    `Validé par ${ownerLabel(grant)} · Lecture seule`,
                    `Approved by ${ownerLabel(grant)} · Read-only`,
                  )}
            </p>
          </div>
          <Button
            disabled={revokingGrantId === grant.id}
            onClick={() => onRevoke(grant.id)}
            size="sm"
            variant="ghost"
          >
            {revokingGrantId === grant.id
              ? t("Révocation…", "Revoking…")
              : t("Révoquer", "Revoke")}
          </Button>
        </div>
      ))}
      {botPending.map((request) => (
        <div
          className="rounded-md border border-warning/40 bg-warning-surface px-3 py-2 text-sm"
          key={request.operationId}
        >
          {pendingSentence(request, personal)}
        </div>
      ))}
    </div>
  );
}

function summaryFor(
  botId: string,
  grants: HostFolderGrant[],
  pending: HostAccessPendingOperation[],
) {
  const active = grants.filter(
    (grant) => grant.botId === botId && !grant.revoked,
  ).length;
  const waiting = pending.filter((request) => request.botId === botId).length;
  const parts = [];
  if (active > 0)
    parts.push(
      t(
        `${active} ${plural(active, "dossier", "dossiers")} en lecture seule`,
        `${active} read-only ${active === 1 ? "folder" : "folders"}`,
      ),
    );
  if (waiting > 0)
    parts.push(
      t(
        `${waiting} ${plural(waiting, "demande", "demandes")} en attente`,
        `${waiting} pending ${waiting === 1 ? "request" : "requests"}`,
      ),
    );
  return parts.length > 0
    ? parts.join(" · ")
    : t("Aucun dossier validé.", "No folders approved.");
}

/** The Bot id Stop folder access is addressed to: every Bot at once. */
const ALL_BOTS = "*";

function ownerLabel(grant: { ownerName?: string; ownerEmail?: string }) {
  return (
    grant.ownerName ??
    grant.ownerEmail ??
    t("le propriétaire de l'ordinateur", "the desktop owner")
  );
}

/**
 * What a folder request still open is waiting on, as a sentence.
 *
 * Reading and listing need nobody's answer, so they say only what is happening. A folder, a file
 * change or a command waits for the person at the computer: in the personal edition that is the
 * person reading, so it says OpenBot Desktop is asking them, in a window. It used to say "waiting for
 * approval from the desktop owner" to the desktop's owner, and "Listing files from the desktop owner".
 */
function pendingSentence(
  request: HostAccessPendingOperation,
  personal: boolean,
): string {
  switch (request.kind) {
    case "list_files":
      return t("Liste des fichiers en cours.", "Listing files.");
    case "read_file":
      return t("Lecture d'un fichier en cours.", "Reading a file.");
    case "cancel":
    case "stop":
      return t("Arrêt du travail sur les dossiers.", "Stopping folder work.");
  }
  if (personal) {
    switch (request.kind) {
      case "write_file":
        return t(
          "Une modification de fichier attend votre réponse. L'application de bureau Escouade vous la demande dans une fenêtre.",
          "A file change is waiting for you. OpenBot Desktop is asking you in a window.",
        );
      case "run_command":
        return t(
          "Une commande attend votre réponse ou est encore en cours. L'application de bureau Escouade vous la demande dans une fenêtre.",
          "A command is waiting for you or still running. OpenBot Desktop asks you in a window.",
        );
      default:
        return t(
          "Un accès à un dossier attend votre réponse. L'application de bureau Escouade vous le demande dans une fenêtre.",
          "Folder access is waiting for you. OpenBot Desktop is asking you in a window.",
        );
    }
  }
  const owner = ownerLabel(request);
  switch (request.kind) {
    case "write_file":
      return t(
        `Modification de fichier en attente de validation par ${owner}, ou de sa fin.`,
        `File change waiting for approval from ${owner}, or to finish.`,
      );
    case "run_command":
      return t(
        `Commande en attente de validation par ${owner}, ou de sa fin.`,
        `Command waiting for approval from ${owner}, or to finish.`,
      );
    default:
      return t(
        `Accès au dossier en attente de validation par ${owner}.`,
        `Folder access waiting for approval from ${owner}.`,
      );
  }
}
