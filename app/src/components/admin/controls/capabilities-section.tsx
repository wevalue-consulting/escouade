import {
  IconChevronRight,
  IconSparkles,
  IconToggleRight,
  IconUsersGroup,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { chatAvailable, deliveryQueryOptions } from "@/lib/delivery";
import { desktopShell } from "@/lib/desktop/shell";
import { setCapabilityMutationOptions } from "@/lib/enterprise/mutations";
import type {
  CapabilitySetting,
  EnterpriseOverview,
} from "@/lib/enterprise/queries";
import { plural, t } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { ControlsSection } from "./controls-section";

/**
 * Admin, Permissions: what people may do, for the whole organization, with the row that opens the
 * overrides for roles and directory groups. The page's only section, so it has no title of its own.
 */
export function CapabilitiesSection() {
  const [overridesOpen, setOverridesOpen] = useState(false);
  const reach = useQuery(deliveryQueryOptions());
  /*
   * Escouade (#182, spec 09) : deux permissions portent sur des fonctions qu'Escouade ne retient
   * pas. « Local computer access » ne sert qu'à l'application de bureau, qu'il ne livre pas : elle
   * n'apparaît que dans cette application (le signal de #71). « Add Bots to Slack and Teams »
   * n'apparaît que si le serveur dit Slack et Teams configurés, ou s'il n'a pas pu le dire. La
   * valeur gardée en base reste, et cet écran ne la lit pas : ni ligne, ni exception comptée.
   */
  const offered = ({ capability }: CapabilitySetting) => {
    if (capability === "localComputer") return desktopShell() !== null;
    if (capability === "slackTeams")
      return reach.data ? chatAvailable(reach.data.available) : reach.isError;
    return true;
  };
  return (
    <ControlsSection>
      {({ data, setCapability, saving }) => {
        const capabilities = data.capabilities.filter(offered);
        const overrideCount = capabilities.reduce(
          (count, capability) =>
            count +
            Object.keys(capability.roles).length +
            Object.keys(capability.groups).length,
          0,
        );
        return (
          <>
            <PageRows>
              {capabilities.map((capability) => {
                const effective = capability.organization ?? capability.default;
                return (
                  <div key={capability.capability}>
                    <Item size="sm">
                      <ItemMedia variant="icon">
                        <IconToggleRight />
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{capability.title}</ItemTitle>
                        <ItemDescription>
                          {effective
                            ? capability.description
                            : t(
                                "Désactivé pour tout le monde, sauf si un rôle ou un groupe l'active.",
                                "Off for everybody, unless a role or group turns it on.",
                              )}
                        </ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Switch
                          aria-label={capability.title}
                          checked={effective}
                          disabled={saving}
                          onCheckedChange={(checked) =>
                            setCapability(capability.capability, checked)
                          }
                        />
                      </ItemActions>
                    </Item>
                    <Separator />
                  </div>
                );
              })}
              <Item
                render={
                  <button
                    onClick={() => setOverridesOpen(true)}
                    type="button"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconUsersGroup />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {t(
                      "Exceptions par rôle et par groupe",
                      "Role and group overrides",
                    )}
                  </ItemTitle>
                  <ItemDescription>
                    {overrideCount === 0
                      ? t(
                          "Aucune. Les interrupteurs ci-dessus s'appliquent à tout le monde",
                          "None. Everybody gets the switches above",
                        )
                      : t(
                          `${overrideCount} ${plural(overrideCount, "définie", "définies")}`,
                          `${overrideCount} set`,
                        )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
              <Separator />
              <Item
                render={<Link to="/admin/permissions/describe" />}
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconSparkles />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {t("Le décrire en quelques mots", "Describe it in words")}
                  </ItemTitle>
                  <ItemDescription>
                    {t(
                      "Dites qui peut utiliser quoi, et votre modèle écrit les changements.",
                      "Say who may use what, and your model writes the changes.",
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </PageRows>
            <OverridesDialog
              capabilities={capabilities}
              data={data}
              onOpenChange={setOverridesOpen}
              open={overridesOpen}
            />
          </>
        );
      }}
    </ControlsSection>
  );
}

type Tri = "inherit" | "on" | "off";

function OverridesDialog({
  capabilities,
  data,
  open,
  onOpenChange,
}: {
  /** The capabilities this screen offers, which leaves out what Escouade does not keep. */
  capabilities: CapabilitySetting[];
  data: EnterpriseOverview;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const setCapability = useMutation(setCapabilityMutationOptions(queryClient));
  const scopes: { kind: "role" | "group"; id: string; label: string }[] = [
    { kind: "role", id: "admin", label: t("Administrateurs", "Admins") },
    { kind: "role", id: "user", label: t("Membres", "Members") },
    ...data.groups.map((group) => ({
      kind: "group" as const,
      id: group,
      label: t(`Groupe : ${group}`, `Group: ${group}`),
    })),
  ];
  const [scopeIndex, setScopeIndex] = useState(0);
  const scope = scopes[scopeIndex] ?? scopes[0];

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t("Exceptions par rôle et par groupe", "Role and group overrides")}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 space-y-4 overflow-y-auto">
          <Select
            onValueChange={(value) => setScopeIndex(Number(value))}
            value={String(scopeIndex)}
          >
            <SelectTrigger aria-label={t("Portée", "Scope")}>
              <SelectValue>{scope?.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {scopes.map((candidate, index) => (
                  <SelectItem
                    key={`${candidate.kind}:${candidate.id}`}
                    value={String(index)}
                  >
                    {candidate.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {scope?.kind === "group"
              ? t(
                  "Un groupe ne peut qu'ajouter. Accorder donne la capacité à ses membres même quand l'organisation l'a désactivée.",
                  "A group can only add. Grant gives its members the capability even when the organization has it off.",
                )
              : t(
                  "Le réglage d'un rôle remplace l'interrupteur de l'organisation pour tous ceux qui ont ce rôle.",
                  "A role's setting replaces the organization switch for everybody with that role.",
                )}
          </p>
          {scope
            ? capabilities.map((capability) => {
                const stored =
                  scope.kind === "role"
                    ? capability.roles[scope.id as "admin" | "user"]
                    : capability.groups[scope.id];
                const value: Tri =
                  stored === undefined ? "inherit" : stored ? "on" : "off";
                return (
                  <div
                    className="flex items-center justify-between gap-4"
                    key={capability.capability}
                  >
                    <Label>{capability.title}</Label>
                    <Select
                      onValueChange={(next) =>
                        setCapability.mutate({
                          scopeKind: scope.kind,
                          scopeId: scope.id,
                          capability: capability.capability,
                          allowed: next === "inherit" ? null : next === "on",
                        })
                      }
                      value={value}
                    >
                      <SelectTrigger
                        aria-label={t(
                          `${capability.title} pour ${scope.label}`,
                          `${capability.title} for ${scope.label}`,
                        )}
                        className="w-36"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="inherit">
                            {t("Hériter", "Inherit")}
                          </SelectItem>
                          <SelectItem value="on">
                            {scope.kind === "group"
                              ? t("Accorder", "Grant")
                              : t("Activé", "On")}
                          </SelectItem>
                          {scope.kind === "role" ? (
                            <SelectItem value="off">
                              {t("Désactivé", "Off")}
                            </SelectItem>
                          ) : null}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </div>
                );
              })
            : null}
          {setCapability.error ? (
            <p className="text-destructive text-sm" role="alert">
              {setCapability.error.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={() => onOpenChange(false)} size="sm" type="button">
            {t("Terminé", "Done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
