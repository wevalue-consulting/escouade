import { DesktopIllustration } from "@/components/computer/desktop-illustration";
import { ComputerPlaceholder } from "@/components/computer/placeholder";
import { DemoFace } from "@/components/onboarding/demo-face";
import { t } from "@/lib/i18n";
import { DemoStage } from "../demo-stage";

/**
 * A browser and files of its own: the desktop a Bot works on, its browser and its folder of files,
 * with its pointer on an errand, and a Bot's face working in the corner (Escouade, #184 : la tête
 * des démonstrations, `DEMO_FACE_SEED`, à la place de l'orbe d'OpenBot).
 *
 * The computer panel's own drawing of a Bot's desktop, so the picture matches what it shows
 * when a Bot is using it. Two beats only to swap the caption; the pointer keeps its own loop, held
 * still while the demo is off screen.
 */
export function ComputerDemo() {
  return (
    <DemoStage
      beats={2}
      className="overflow-hidden p-3"
      kind="computer"
      label={t(
        "Le navigateur et le dossier de fichiers d'un collègue IA ouverts, et le collègue IA qui y travaille",
        "A Bot's own browser and folder of files open, and the Bot working on them",
      )}
      rest={0}
    >
      {({ beat, playing }) => (
        <div className="relative aspect-5/3 w-full overflow-hidden rounded-xl border border-border">
          <ComputerPlaceholder className="absolute inset-0 h-full w-full" />
          <DesktopIllustration still={!playing} />
          <div className="bg-background/80 backdrop-blur absolute bottom-3 left-3 flex items-center gap-2 rounded-full py-1 pr-3 pl-1 ring-1 ring-border shadow-lg">
            <DemoFace size={28} state="working" />
            <span className="text-xs font-medium text-foreground">
              {beat === 0
                ? t("Lecture de la page", "Reading the page")
                : t("Enregistrement dans un fichier", "Saving it to a file")}
            </span>
          </div>
        </div>
      )}
    </DemoStage>
  );
}
