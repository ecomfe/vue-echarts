import { queuePostFlushCb } from "vue";

import type { EChartsType } from "../types";
import { isIgnorableWatchChange, warn as coreWarn } from "../utils";
import type { EventHandler } from "../utils";

export type GraphicNode = {
  id: string;
  type: string;
  parentId: string | null;
  props: Record<string, unknown>;
  handlers: Record<string, unknown>;
  handlerCache?: Map<string, { source: unknown; handler: EventHandler }>;
  sourceId: number;
  element?: HTMLElement;
  index?: number;
};

export type GraphicBatch = {
  nodes: readonly GraphicNode[];
  /** Undefined when the existing tree can no longer be patched in place. */
  changes: ReadonlySet<GraphicNode> | undefined;
  commit: (lazyChart?: EChartsType, replace?: boolean) => void;
};

export type GraphicCollector = {
  beginPass: () => void;
  register: (node: GraphicRegisterNode) => void;
  unregister: (id: string, sourceId: number) => void;
  warn: (message: string, onceKey: string) => void;
  getNodes: () => readonly GraphicNode[];
  collect: () => GraphicBatch;
  requestFlush: (id?: string, sourceId?: number) => void;
  cancelPendingFlush: () => void;
  setRoot: (root: HTMLElement | undefined) => void;
  dispose: () => void;
};

type GraphicRegisterNode = Omit<GraphicNode, "handlerCache" | "index">;

export function createCollector(onFlush: () => void): GraphicCollector {
  const nodes = new Map<string, GraphicNode>();
  const seenInPass = new Map<string, number>();
  const warnedKeys = new Set<string>();

  let revision = 0;
  let changes: Set<GraphicNode> | undefined;
  let cancelFrame: (() => void) | undefined;
  let pending = false;
  let root: HTMLElement | undefined;
  let observer: MutationObserver | undefined;
  const byElement = new WeakMap<HTMLElement, GraphicNode>();
  let orderedNodes: GraphicNode[] = [];
  let orderDirty = true;

  function syncOrder(): boolean {
    if (!root) {
      return false;
    }
    // Vue may submit before MutationObserver delivers its callback. Consume queued
    // records here as well, including when clear() absorbs earlier DOM changes.
    if (observer?.takeRecords().length) {
      orderDirty = true;
    }
    if (!orderDirty) {
      return false;
    }
    orderDirty = false;
    const nextNodes: GraphicNode[] = [];
    const walker = root.ownerDocument.createTreeWalker(root, 1);
    for (let element = walker.nextNode(); element; element = walker.nextNode()) {
      const node = byElement.get(element as HTMLElement);
      if (node && nodes.get(node.id) === node) {
        nextNodes.push(node);
      }
    }
    // A stable prefix allows appending new elements without restarting old animations.
    // Node identity also covers a remount, type change or move to another parent.
    const replaced = orderedNodes.some((node, index) => node !== nextNodes[index]);
    const changed = replaced || nextNodes.length !== orderedNodes.length;
    if (replaced) {
      changes = undefined;
    }
    for (let index = replaced ? 0 : orderedNodes.length; index < nextNodes.length; index++) {
      const node = nextNodes[index];
      node.index = index;
      changes?.add(node);
    }
    orderedNodes = nextNodes;
    return changed;
  }

  function setRoot(value: HTMLElement | undefined): void {
    observer?.disconnect();
    root = value;
    changes = undefined;
    orderedNodes = [];
    orderDirty = true;
    if (root) {
      // Wrapper components can move unchanged children without rerendering a G* component.
      observer = new MutationObserver(() => {
        orderDirty = true;
        if (syncOrder()) {
          requestFlush();
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }
  }

  function beginPass(): void {
    seenInPass.clear();
  }

  function warn(message: string, onceKey: string): void {
    if (warnedKeys.has(onceKey)) {
      return;
    }
    warnedKeys.add(onceKey);
    coreWarn(message);
  }

  function register(node: GraphicRegisterNode): void {
    const seenSource = seenInPass.get(node.id);
    if (seenSource !== undefined && seenSource !== node.sourceId) {
      warn(
        `Duplicate graphic id "${node.id}" detected. Updates may be unstable.`,
        `duplicate-id:${node.id}`,
      );
    }

    const existing = nodes.get(node.id);
    const sameSource = existing?.sourceId === node.sourceId;
    seenInPass.set(node.id, node.sourceId);
    if (
      sameSource &&
      existing.type === node.type &&
      existing.parentId === node.parentId &&
      existing.element === node.element
    ) {
      // Handler replacement changes the element's payload, not its DOM position.
      if (
        existing.props !== node.props ||
        !isIgnorableWatchChange(existing.handlers, node.handlers)
      ) {
        existing.props = node.props;
        existing.handlers = node.handlers;
        requestFlush(node.id, node.sourceId);
      }
      return;
    }

    const registered = {
      ...node,
      handlerCache: sameSource ? existing?.handlerCache : undefined,
      index: undefined,
    };
    nodes.set(node.id, registered);
    orderDirty = true;
    if (node.element) {
      byElement.set(node.element, registered);
    }
    requestFlush();
  }

  function unregister(id: string, sourceId: number): void {
    const existing = nodes.get(id);
    if (!existing || existing.sourceId !== sourceId) {
      return;
    }
    nodes.delete(id);
    changes?.delete(existing);
    if (existing.element) byElement.delete(existing.element);
    orderDirty = true;
    requestFlush();
  }

  function requestFlush(id?: string, sourceId?: number): void {
    revision++;
    const node = id === undefined ? undefined : nodes.get(id);
    if (
      node &&
      node.sourceId === sourceId &&
      node.index !== undefined &&
      orderedNodes[node.index] === node
    ) {
      changes?.add(node);
    }
    if (pending) {
      return;
    }
    pending = true;
    queuePostFlushCb(() => {
      if (!pending) {
        return;
      }
      pending = false;
      beginPass();
      onFlush();
    });
  }

  function getNodes(): readonly GraphicNode[] {
    syncOrder();
    return root ? orderedNodes : Array.from(nodes.values());
  }

  function collect(): GraphicBatch {
    cancelPendingFlush();
    const current = revision;
    function acknowledge(): void {
      // Never acknowledge mutations made during a synchronous native submission.
      if (revision === current) {
        (changes ??= new Set()).clear();
      }
    }
    return {
      nodes: orderedNodes,
      changes,
      commit(lazyChart, replace) {
        const animation = lazyChart?.getZr().animation;
        // Until the replacement is painted there is no existing root to patch.
        if (animation && replace) changes = undefined;
        if (!animation || changes?.size === 0) {
          acknowledge();
          return;
        }
        // ECharts merges the model immediately but paints only the last graphic
        // patch at its frame listener. Keep the union until that listener runs,
        // even when silent suppresses the chart's updated event.
        const cancel = () => animation.off("frame", onFrame);
        function onFrame() {
          // A native event can supersede this batch during frame dispatch.
          if (cancelFrame !== cancel) return;
          cancel();
          cancelFrame = undefined;
          acknowledge();
        }
        animation.on("frame", onFrame);
        cancelFrame = cancel;
      },
    };
  }

  function dispose(): void {
    cancelPendingFlush();
    setRoot(undefined);
    nodes.clear();
  }

  function cancelPendingFlush(): void {
    cancelFrame?.();
    cancelFrame = undefined;
    pending = false;
    syncOrder();
    beginPass();
  }

  return {
    beginPass,
    register,
    unregister,
    warn,
    getNodes,
    collect,
    requestFlush,
    cancelPendingFlush,
    setRoot,
    dispose,
  };
}
