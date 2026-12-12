import { h, onScopeDispose, onUpdated } from "vue";
import { use } from "echarts/core";
import { GraphicComponent } from "echarts/components";
import { buildOption, toElement, type GraphicElement } from "./build";
import { buildShape, hasShapeRemoval, type Shape } from "../update";
import { createCollector, type GraphicBatch } from "./collector";
import { GraphicMount } from "./mount";
import { registerRuntime, type GraphicSubmission } from "./runtime";

const ROOT_ID = "__ve_graphic_root__";

type GraphicState = {
  rootId: string;
  shapes: Map<string, Shape>;
};

function prepareChanges(
  batch: GraphicBatch,
  previous?: GraphicState,
): GraphicSubmission | undefined {
  if (!previous || !batch.changes) return;

  const elements: GraphicElement[] = [];
  const shapes: Shape[] = [];
  // Watchers can run in a different order from the rendered tree.
  const nodes =
    batch.changes.size === batch.nodes.length
      ? batch.nodes
      : [...batch.changes].sort((a, b) => a.index! - b.index!);
  for (const node of nodes) {
    if (node.id === previous.rootId) return;
    const element = toElement(node);
    const shape = buildShape(element);
    const old = previous.shapes.get(node.id);
    if (old && hasShapeRemoval(old, shape)) return;
    element.parentId = node.parentId ?? previous.rootId;
    elements.push(element);
    shapes.push(shape);
  }
  return {
    graphic: elements.length ? { elements } : undefined,
    replace: false,
    commit(lazyChart) {
      for (let i = 0; i < elements.length; i++) {
        previous.shapes.set(elements[i].id, shapes[i]);
      }
      batch.commit(lazyChart);
    },
  };
}

export function registerExtension(): void {
  use([GraphicComponent]);

  registerRuntime((ctx) => {
    const { slots, manualUpdate, requestUpdate } = ctx;
    const collector = createCollector(handleFlush);
    let hasGraphicSlot = Boolean(slots.graphic);
    let applied: GraphicState | undefined;

    function handleFlush(): void {
      if (manualUpdate.value) {
        if (!applied || (slots.graphic && collector.collect().changes?.size === 0)) {
          return;
        }
        collector.warn(
          "`#graphic` slot updates are ignored when `manual-update` is `true`.",
          "manual-update-graphic",
        );
        return;
      }
      requestUpdate();
    }

    onScopeDispose(collector.dispose);
    onUpdated(() => {
      const nextHasGraphicSlot = Boolean(slots.graphic);
      if (nextHasGraphicSlot === hasGraphicSlot) {
        return;
      }
      hasGraphicSlot = nextHasGraphicSlot;
      if (!hasGraphicSlot) {
        collector.cancelPendingFlush();
      }
      handleFlush();
    });

    return {
      cancelPendingFlush: collector.cancelPendingFlush,
      prepare(reset, overridesSource) {
        hasGraphicSlot = Boolean(slots.graphic);
        if (!hasGraphicSlot) {
          if (!applied) return;
          collector.cancelPendingFlush();
          return {
            replace: false,
            commit: () => {
              applied = undefined;
            },
          };
        }
        if (overridesSource) {
          collector.warn(
            "`#graphic` slot is provided, so `option.graphic` is ignored. Remove one of them to avoid ambiguity.",
            "option-graphic-override",
          );
        }
        const batch = collector.collect();
        if (!reset) {
          const delta = prepareChanges(batch, applied);
          if (delta) return delta;
        }
        const shapes = new Map<string, Shape>();
        const { graphic } = buildOption(batch.nodes, ROOT_ID, (element) => {
          // Record only the node's own fields. The collector owns hierarchy and order.
          shapes.set(element.id, buildShape(element));
        });
        return {
          graphic,
          replace: true,
          commit: (lazyChart) => {
            applied = { rootId: graphic.elements[0].id, shapes };
            batch.commit(lazyChart, true);
          },
        };
      },
      render() {
        if (!slots.graphic) {
          return null;
        }
        return h(GraphicMount, { collector }, { default: slots.graphic });
      },
    };
  });
}
