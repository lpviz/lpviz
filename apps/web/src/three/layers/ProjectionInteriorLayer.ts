import type { State } from "@/features/core/store";
import { displayedProjectionInterior } from "@/features/problem/selectors";
import type { ViewportRenderSnapshot } from "@/features/viewport/types";
import { PointCloud } from "../helpers/pointCloud";
import { PALETTE, SPRITE } from "../palette";
import { ZScaledLayer } from "./base/LayerBase";

// /projection: the draggable interior point the ray and gauge methods shoot from, a blue square on
// the floor (see displayedProjectionInterior).
export class ProjectionInteriorLayer extends ZScaledLayer {
  readonly slot = "projectionInterior" as const;
  private readonly cloud = this.own(new PointCloud({ color: PALETTE.projectionInterior, opacity: 0.9, pixelSize: SPRITE.projectionInterior, shape: "square", slot: this.slot, vertexColors: false }));
  readonly object3D = this.cloud.object3D;
  override readonly invalidationKeys = ["iterate"] as const;

  protected override visibleIn(): boolean {
    return true;
  }

  protected dependencies(state: State, _snap: ViewportRenderSnapshot): readonly unknown[] {
    return [state.projectionInteriorPoint, state.solverMode, state.solverSettings.projectionMethod, state.solverSettings.projectionInterior, state.polytope, state.completionMode, state.vertices];
  }

  protected rebuild(state: State, _snap: ViewportRenderSnapshot): void {
    const point = displayedProjectionInterior(state);
    if (!point) {
      this.hide();
      return;
    }
    this.cloud.draw(1, (pos) => pos.set([point[0], point[1], 0]));
  }
}
