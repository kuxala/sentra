import { MotionConfig } from "motion/react";
import { useEffect, useState } from "react";
import { AGENTS, FINDINGS, findAgent } from "./mission-control/sim";
import { Stage } from "./mission-control/stage/Stage";
import { computeStageLayout } from "./mission-control/stage/stageLayout";
import { useDashboardRun } from "./mission-control/stream/useDashboardRun";
import { AgentFocus } from "./mission-control/views/AgentFocus";
import { BugView } from "./mission-control/views/BugView";
import { RunBar } from "./mission-control/views/RunBar";
import type { Theme } from "./mission-control/views/RunBar";
import { RunDrawer } from "./mission-control/views/RunDrawer";

const THEME_KEY = "mc-theme";

type View = { kind: "stage" } | { kind: "agent"; agentId: string } | { kind: "bug"; findingId: string };

function readSavedTheme(): Theme | null {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === "light" || saved === "dark" ? saved : null;
  } catch {
    return null;
  }
}

function initialTheme(): Theme {
  const attribute = document.documentElement.getAttribute("data-theme");
  if (attribute === "light" || attribute === "dark") return attribute;
  return readSavedTheme() ?? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

export function App() {
  const { state, playing, togglePlaying, restart, sourceKey } = useDashboardRun();
  const [selectedView, setView] = useState<View>({ kind: "stage" });
  // An agent of a run that is no longer shown falls back to the stage.
  const view: View =
    selectedView.kind === "agent" && !AGENTS.some((agent) => agent.id === selectedView.agentId) ? { kind: "stage" } : selectedView;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pinnedAgentId, setPinnedAgentId] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const layout = computeStageLayout({ state, pinnedAgentId });

  useEffect(() => {
    setView({ kind: "stage" });
    setPinnedAgentId(null);
  }, [sourceKey]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "f" || event.key === "F") setDrawerOpen((open) => !open);
      if (event.key === "Escape") {
        if (drawerOpen) setDrawerOpen(false);
        else if (view.kind !== "stage") setView({ kind: "stage" });
        else setPinnedAgentId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen, view.kind]);

  const toggleTheme = () =>
    setTheme((current) => {
      const next: Theme = current === "light" ? "dark" : "light";
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Storage unavailable: the choice just won't persist.
      }
      return next;
    });

  const openFinding = (findingId: string) => {
    setDrawerOpen(false);
    setView({ kind: "bug", findingId });
  };
  const openAgent = (agentId: string) => setView({ kind: "agent", agentId });
  const toggleFocus = (agentId: string) => setPinnedAgentId((current) => (current === agentId ? null : agentId));
  const replay = () => {
    setPinnedAgentId(null);
    setView({ kind: "stage" });
    restart();
  };

  const detail =
    view.kind === "agent" ? `${view.agentId} · ${findAgent(view.agentId).name}` : view.kind === "bug" ? view.findingId : null;
  const discovered = state.findings.map((finding) => finding.findingId);
  const bugFindingId =
    view.kind === "bug" ? (discovered.includes(view.findingId) ? view.findingId : (discovered[0] ?? FINDINGS[0]?.id)) : undefined;

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-full min-w-0 flex-col">
        <RunBar
          state={state}
          playing={playing}
          detail={detail}
          drawerOpen={drawerOpen}
          theme={theme}
          onHome={() => setView({ kind: "stage" })}
          onToggleDrawer={() => setDrawerOpen((open) => !open)}
          onTogglePlaying={togglePlaying}
          onRestart={replay}
          onTheme={toggleTheme}
        />
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {view.kind === "stage" ? (
            <Stage
              state={state}
              layout={layout}
              onToggleFocus={toggleFocus}
              onOpenAgent={openAgent}
              onOpenFinding={openFinding}
              onOpenFindings={() => setDrawerOpen(true)}
            />
          ) : null}
          {view.kind === "agent" ? (
            <AgentFocus
              t={state.time}
              agentId={view.agentId}
              onCollapse={() => setView({ kind: "stage" })}
              onSwitch={openAgent}
              onFinding={openFinding}
            />
          ) : null}
          {view.kind === "bug" && bugFindingId ? (
            <BugView key={bugFindingId} t={state.time} findingId={bugFindingId} simulated={state.meta.simulated} onAgent={openAgent} />
          ) : null}
          <RunDrawer open={drawerOpen} state={state} onClose={() => setDrawerOpen(false)} onOpenFinding={openFinding} />
        </main>
      </div>
    </MotionConfig>
  );
}
