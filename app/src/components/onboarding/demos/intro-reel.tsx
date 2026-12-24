import { IconPlayerPause, IconPlayerPlay } from "@tabler/icons-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { DEMO_BEAT_MS, DemoPaused } from "../demo-stage";
import { ComputerDemo } from "./computer-demo";
import { TeamDemo } from "./team-demo";
import { WelcomeDemo } from "./welcome-demo";

/** How long one scene holds: the welcome demo's three beats, so it plays through once. */
export const SCENE_MS = DEMO_BEAT_MS * 3;

type Scene = { id: string; caption: string; draw: () => ReactNode };

const ASK: Scene = {
  id: "welcome",
  caption: t(
    "Demandez avec vos mots. Un collègue IA fait le travail et vous prévient quand c'est fini.",
    "Ask in plain words. A Bot does the work and tells you when it's done.",
  ),
  draw: () => <WelcomeDemo />,
};
/*
 * Said so it holds however OpenBot runs its computers: one shared by every Bot on Desktop, one per
 * person, or one per Bot. Each of those is apart from the person's own machine, and none is promised
 * to a single Bot.
 */
const COMPUTER: Scene = {
  id: "computer",
  caption: t(
    "Les collègues IA ont leur propre navigateur et leurs propres fichiers, séparés des vôtres.",
    "Bots use a browser and files of their own, apart from yours.",
  ),
  draw: () => <ComputerDemo />,
};
const TEAM: Scene = {
  id: "team",
  caption: t(
    "Choisissez un collègue IA pour la tâche, ou créez le vôtre.",
    "Pick a Bot for the job, or make your own.",
  ),
  draw: () => <TeamDemo />,
};

/**
 * The welcome step's one animation: what OpenBot does, as three scenes that play in turn.
 *
 * A PICTURE, LIKE EVERY DEMO. Each scene is a `DemoStage`, which is inert and labelled, and the
 * caption under it says the same thing in words. The dots only say which scene is showing.
 *
 * Escouade (#2192) : un bouton sous l'image l'arrête et la relance. Elle tourne sans fin, et un
 * mouvement de plus de cinq secondes doit pouvoir s'arrêter (RGAA 13.8). Sans mouvement à arrêter
 * (`prefers-reduced-motion`), pas de bouton.
 *
 * `computer` false leaves the Bot computer scene out, for an OpenBot that has none yet, so the
 * picture never promises one. With reduced motion the reel holds its first scene, and it waits
 * while the tab is hidden.
 */
export function IntroReel({ computer = true }: { computer?: boolean }) {
  const scenes = computer ? [ASK, COMPUTER, TEAM] : [ASK, TEAM];
  const reduced = useReducedMotion() === true;
  const [at, setAt] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const count = scenes.length;
  useEffect(() => {
    if (reduced || hidden || paused) return;
    const timer = setInterval(
      () => setAt((value) => (value + 1) % count),
      SCENE_MS,
    );
    return () => clearInterval(timer);
  }, [reduced, hidden, paused, count]);
  const scene = scenes[at % count] ?? ASK;

  return (
    <div className="flex w-full flex-col items-center gap-5" data-intro-reel="">
      <AnimatePresence initial={false} mode="wait">
        <motion.div
          animate={{ opacity: 1 }}
          className="flex w-full flex-col items-center gap-5"
          data-scene={scene.id}
          exit={{ opacity: 0 }}
          initial={{ opacity: 0 }}
          key={scene.id}
          transition={{ duration: reduced ? 0 : 0.4 }}
        >
          <DemoPaused value={paused}>{scene.draw()}</DemoPaused>
          <p className="text-sm max-w-sm text-center text-pretty text-muted-foreground">
            {scene.caption}
          </p>
        </motion.div>
      </AnimatePresence>
      <div aria-hidden="true" className="flex gap-1.5">
        {scenes.map((candidate) => (
          <span
            className={`h-1.5 rounded-full transition-all motion-reduce:transition-none ${
              candidate.id === scene.id
                ? "w-5 bg-foreground"
                : "w-1.5 bg-foreground/20"
            }`}
            key={candidate.id}
          />
        ))}
      </div>
      {reduced ? null : (
        <Button
          onClick={() => setPaused((value) => !value)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {paused ? <IconPlayerPlay /> : <IconPlayerPause />}
          {paused
            ? t("Relancer l'animation", "Play the animation")
            : t("Arrêter l'animation", "Pause the animation")}
        </Button>
      )}
    </div>
  );
}
