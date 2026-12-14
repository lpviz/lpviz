import { getState } from "@/features/core/store";
import type { AppActions } from "@/app/appActions";
import type { State } from "@/features/core/store";
import { PROJECTION_GROUPS, projectionGroupOf, SOLVER_LABELS, type SolverMode } from "@/features/solver/solverSettings";
import { isReadyForSolvers, isSolverSelectable, READY_FOR_SOLVERS_KEYS } from "@/features/problem/selectors";
import { button, el } from "@/ui/dom";
import { IS_PROJECTION_SITE } from "@/app/site";
import { renderOn } from "@/ui/renderOn";
import { buildSolverSection, type SettingsSync } from "./solverSections";

export function mountSolverControlsPanel(parent: HTMLElement, actions: Pick<AppActions, "setActiveSolverMode" | "updateSolverSetting" | "recomputeIfModeActive">, signal: AbortSignal): void {
  const root = el("div", { className: "controlPanel" });
  parent.append(root);
  const buttonGroup = el("div", { className: "button-group" });
  root.append(buttonGroup);
  const buttons = new Map<SolverMode, HTMLButtonElement>();
  // the panel's order, the general-purpose solvers first
  // /projection has its one family; the LP site never shows it
  const modes: readonly SolverMode[] = IS_PROJECTION_SITE ? ["projection"] : ["ipm", "pdhg", "simplex", "activeSet", "ellipsoid", "central"];
  for (const mode of modes) {
    const b = button(SOLVER_LABELS[mode], () => actions.setActiveSolverMode(mode), { id: `${mode}Button` });
    buttons.set(mode, b);
    buttonGroup.append(b);
  }

  // /projection: one button per family of methods, like the LP site's solver buttons
  const groupButtons = new Map<string, HTMLButtonElement>();
  if (IS_PROJECTION_SITE) {
    buttonGroup.replaceChildren();
    for (const g of PROJECTION_GROUPS) {
      const b = button(
        g.label,
        () => {
          if (projectionGroupOf(getState().solverSettings.projectionMethod).id === g.id) return;
          actions.updateSolverSetting("projectionMethod", g.methods[0]);
          actions.recomputeIfModeActive("projection");
        },
        { id: `${g.id}ProjectionButton` },
      );
      groupButtons.set(g.id, b);
      buttonGroup.append(b);
    }
  }

  const settingsSlot = el("div");
  root.append(settingsSlot);

  let renderedMode: SolverMode | null = null;
  let syncSettings: SettingsSync = () => {};

  // the controls, synced from the settings by the caller; every control writes its setting, then
  // re-solves if its solver is the active one
  function buildSettings(mode: SolverMode): SettingsSync {
    settingsSlot.replaceChildren();
    const sec = el("div", { className: "settings-section" });
    settingsSlot.append(sec);
    return buildSolverSection(mode, sec, {
      set: (key) => (v) => {
        actions.updateSolverSetting(key, v);
        actions.recomputeIfModeActive(mode);
      },
    });
  }

  function render(state: State) {
    const readyForSolvers = isReadyForSolvers(state);
    for (const [mode, b] of buttons) {
      b.classList.toggle("button-active", state.solverMode === mode);
      b.disabled = !readyForSolvers || !isSolverSelectable(state, mode);
    }
    const activeGroup = projectionGroupOf(state.solverSettings.projectionMethod).id;
    for (const [id, b] of groupButtons) {
      b.classList.toggle("button-active", id === activeGroup);
      b.disabled = !readyForSolvers;
    }
    if (renderedMode !== state.solverMode) {
      renderedMode = state.solverMode;
      syncSettings = buildSettings(state.solverMode);
    }
    syncSettings(state.solverSettings);
  }

  renderOn(["solverMode", "solverSettings", ...READY_FOR_SOLVERS_KEYS], render, signal);
}
