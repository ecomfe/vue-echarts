import { ComponentModel } from "echarts/core";
import { isReactive, toRaw } from "vue";

import type { Option } from "./types";
import { isPlainObject } from "./utils";

// A symbol avoids colliding with option keys and stays out of removal checks.
const fieldCount = Symbol();
interface ObjectShape {
  [fieldCount]: number;
  [key: string]: Shape | undefined;
}
// Repeated item shapes can share fast property layouts in V8. The empty
// prototype keeps every option key (including "__proto__") an ordinary field.
const shapePrototype = Object.freeze(Object.create(null));

export type Shape = true | ObjectShape | ItemShape[];
type ItemShape = {
  id: string | undefined;
  name: string | undefined;
  /** Series subtypes and graphic element types have different merge rules. */
  type?: string;
  parentId?: string;
  shape: Shape;
};
type ShapeMode = "option" | "media" | "graphic" | "series";
type AnalysisContext = {
  hasAction: boolean;
  reactive?: boolean;
};

function toIdentity(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

/** Minimal signature of an option used to decide setOption behavior. */
export interface Signature {
  /** Map of top-level arrays and singleton components to their summaries. */
  collections: Record<string, ItemShape[] | undefined>;
  /** Non-collection settings, with the same leaf sentinel as nested shapes. */
  settings: Record<string, Shape | undefined>;
  /** Whether the option delegates graphic element changes to `$action`. */
  hasAction: boolean;
  /** A command prevented a reset required by the surrounding snapshot. */
  resetPending?: boolean;
}

interface PlannedUpdate {
  signature: Signature;
  plan: {
    notMerge: boolean;
    replaceMerge?: string[];
  };
}

enum UpdateKind {
  Merge,
  Replace,
  Reset,
}

export function buildShape(
  value: unknown,
  context: AnalysisContext = { hasAction: false },
  mode?: ShapeMode,
  previous?: Shape,
): true | ObjectShape {
  if (Array.isArray(value) || !isPlainObject(value)) {
    return true;
  }

  // Enumerate the target without a proxy trap for each descriptor. Read
  // values through Vue so getters and ref unwrapping stay intact.
  const keys = Object.keys(context.reactive ? toRaw(value) : value);
  const old = previous !== true && !Array.isArray(previous) ? previous : undefined;
  let size = keys.length;
  let shape: ObjectShape = old?.[fieldCount] === size ? old : Object.create(shapePrototype);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const child = value[key];
    const before = old?.[key];
    const after = child === undefined ? undefined : analyzeField(key, child, context, mode, before);
    // Borrow only structural metadata. Even an in-place edit must recheck
    // every key. Copy the verified prefix once, at the first difference.
    if (shape === old) {
      if (after !== undefined && before === after) continue;
      shape = Object.create(shapePrototype);
      for (let j = 0; j < i; j++) shape[keys[j]] = old[keys[j]];
    }
    if (after !== undefined) shape[key] = after;
    else size--;
  }
  if (shape !== old) shape[fieldCount] = size;
  return shape;
}

function analyzeField(
  key: string,
  child: unknown,
  context: AnalysisContext,
  mode: ShapeMode | undefined,
  previous: Shape | undefined,
): Shape {
  if (mode === "graphic" && key === "$action") context.hasAction = true;
  if (child === null || typeof child !== "object") return true;
  if (mode === "graphic" && (key === "elements" || key === "children") && Array.isArray(child)) {
    return analyzeItems(child, context, "graphic", true, previous);
  }
  if (mode === "option") {
    const componentItems = ComponentModel.hasClass(key);
    if (Array.isArray(child) || (componentItems && isPlainObject(child))) {
      return analyzeCollection(key, child, context, componentItems, previous);
    }
  }
  return buildShape(
    child,
    context,
    mode === "media" && key === "option" ? "option" : undefined,
    previous,
  );
}

function analyzeCollection(
  key: string,
  value: unknown,
  context: AnalysisContext,
  componentItems: boolean,
  previous?: Shape,
): ItemShape[] {
  let items = Array.isArray(value) ? value : [value];
  // ECharts wraps shorthand elements in one anonymous graphic component.
  // Their IDs belong to elements, so replacement can stay local to graphic.
  if (key === "graphic" && !items[0]?.elements) items = [{ elements: items }];
  const mode =
    key === "options"
      ? "option"
      : key === "media" || key === "graphic" || key === "series"
        ? key
        : undefined;
  return analyzeItems(items, context, mode, componentItems, previous);
}

function analyzeItems(
  items: unknown[],
  context: AnalysisContext,
  mode: ShapeMode | undefined,
  componentItems: boolean,
  previous?: Shape,
): ItemShape[] {
  const prev = Array.isArray(previous) ? previous : undefined;
  let shapes = prev?.length === items.length ? prev : [];
  let index = 0;
  let lastShape: Shape | undefined;
  let lastPrevious: Shape | undefined;
  for (const item of items) {
    const identity = componentItems ? (item as Record<string, unknown>) : undefined;
    const id = toIdentity(identity?.id);
    const name = id === undefined ? toIdentity(identity?.name) : undefined;
    const type = mode === "graphic" || mode === "series" ? toIdentity(identity?.type) : undefined;
    const parentId = mode === "graphic" ? toIdentity(identity?.parentId) : undefined;
    const old = prev?.[index];
    // Adjacent series often have the same fields. When a whole run changes
    // together, check against its new shape instead of rebuilding it per item.
    const template = old && old.shape !== lastPrevious ? old.shape : lastShape;
    const shape = buildShape(item, context, mode, template);
    lastPrevious = old?.shape;
    lastShape = shape;
    if (
      old &&
      shape === old.shape &&
      old.id === id &&
      old.name === name &&
      old.type === type &&
      old.parentId === parentId
    ) {
      if (shapes !== prev) shapes.push(old);
    } else {
      if (shapes === prev) shapes = prev.slice(0, index);
      shapes.push({ id, name, type, parentId, shape });
    }
    index++;
  }

  return shapes;
}

/**
 * Build a structural signature that retains component identities but not option payload values.
 * Data arrays inside component items remain leaves. Graphic element trees and nested option units
 * (`baseOption`, timeline options, and media options) reuse collection summaries.
 */
function buildSignature(option: Option, previous?: Signature): Signature {
  const opt = option as Record<string, unknown>;

  const context: AnalysisContext = { hasAction: false, reactive: isReactive(option) };
  const collections: Signature["collections"] = Object.create(shapePrototype);
  const settings: Signature["settings"] = Object.create(shapePrototype);

  for (const key of Object.keys(context.reactive ? toRaw(opt) : opt)) {
    const value = opt[key];
    const componentItems = ComponentModel.hasClass(key);
    if (Array.isArray(value) || (componentItems && isPlainObject(value))) {
      collections[key] = analyzeCollection(
        key,
        value,
        context,
        componentItems,
        previous?.collections[key],
      );
      continue;
    }

    // GlobalModel skips null as well as undefined during a merge.
    if (value != null && !componentItems) {
      settings[key] = buildShape(
        value,
        context,
        key === "baseOption" ? "option" : undefined,
        previous?.settings[key],
      );
    }
  }

  return {
    collections,
    settings,
    hasAction: context.hasAction,
  };
}

export function hasShapeRemoval(prev: Shape, next: Shape, key?: string): boolean {
  if (prev === next || prev === true || next === true) {
    return false;
  }

  const prevIsCollection = Array.isArray(prev);
  const nextIsCollection = Array.isArray(next);
  if (prevIsCollection || nextIsCollection) {
    return (
      !prevIsCollection ||
      !nextIsCollection ||
      compareCollection(prev, next, key === "series") !== UpdateKind.Merge
    );
  }

  for (const key in prev) {
    const nextChild = next[key];
    if (nextChild === undefined || hasShapeRemoval(prev[key] as Shape, nextChild, key)) {
      return true;
    }
  }
  return false;
}

function needsGlobalReset(prev: Signature, next: Signature): boolean {
  // Global arrays may already contain theme/default entries, while aria is only
  // auto-enabled when it is present during initial model creation.
  const aria = next.settings.aria;
  if (typeof aria === "object" && !("enabled" in aria) && typeof prev.settings.aria !== "object") {
    return true;
  }
  for (const key in next.collections) {
    if (!prev.collections[key] && !prev.settings[key] && !ComponentModel.hasClass(key)) {
      return true;
    }
  }

  for (const key in prev.settings) {
    const before = prev.settings[key]!;
    const after = next.settings[key];
    if (before === true && next.collections[key]) continue;
    if (!after || hasShapeRemoval(before, after)) return true;
  }

  return false;
}

function compareCollection(
  prev: ItemShape[],
  next: ItemShape[] | undefined,
  series: boolean,
): UpdateKind {
  if (!next) {
    return prev.length ? UpdateKind.Replace : UpdateKind.Merge;
  }
  let kind = next.length < prev.length ? UpdateKind.Replace : UpdateKind.Merge;
  let firstMismatch = -1;
  const length = Math.min(prev.length, next.length);
  for (let i = 0; i < length; i++) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (a.id !== b.id) {
      if (firstMismatch < 0) firstMismatch = i;
      kind = UpdateKind.Replace;
      continue;
    }
    if (a.id === undefined && (kind === UpdateKind.Replace || a.name !== b.name)) {
      kind = UpdateKind.Replace;
      continue;
    }
    // A new series subtype creates a fresh native model even with a matching ID.
    // Its old fields cannot survive, so other series and interactions can stay.
    if (series && a.type && b.type && a.type !== b.type) continue;
    if (
      (!series && a.type !== b.type) ||
      a.parentId !== b.parentId ||
      hasShapeRemoval(a.shape, b.shape)
    ) {
      // replaceMerge recreates anonymous items but merges surviving explicit IDs.
      if (a.id !== undefined) return UpdateKind.Reset;
      kind = UpdateKind.Replace;
    }
  }

  // Even replaceMerge keeps surviving IDs in their old positions. Only mismatched
  // positions (including a longer tail) can contain a move. Stable updates need no index.
  if (firstMismatch >= 0) {
    const displaced = new Set<string>();
    for (let i = firstMismatch; i < prev.length; i++) {
      const id = prev[i].id;
      if (id !== undefined && id !== next[i]?.id) displaced.add(id);
    }
    for (let i = firstMismatch; i < next.length; i++) {
      const id = next[i].id;
      if (id !== undefined && displaced.has(id)) return UpdateKind.Reset;
    }
  }
  return kind;
}

/**
 * Produce an update plan that preserves option structure and initialization semantics.
 * Falls back to `notMerge: true` when the change looks complex.
 */
export function planUpdate(prev: Signature | null | undefined, option: Option): PlannedUpdate {
  const next = buildSignature(option, prev ?? undefined);

  if (prev === undefined) return { signature: next, plan: { notMerge: false } };
  // null means a native override or failed call left an unknown model.
  let reset = prev === null || prev.resetPending || needsGlobalReset(prev, next);
  let replaceMerge: string[] | undefined;
  for (const key in prev?.collections) {
    if (reset && !next.hasAction) break;
    const collection = next.collections[key];
    if (collection === prev.collections[key]) continue;
    if (key === "graphic" && next.hasAction) continue;
    const kind = compareCollection(prev.collections[key]!, collection, key === "series");
    if (kind === UpdateKind.Merge && collection) continue;
    // Removing even an empty setting array can expose theme/default entries.
    if (kind === UpdateKind.Reset || !ComponentModel.hasClass(key)) {
      reset = true;
    } else if (kind === UpdateKind.Replace) {
      (replaceMerge ??= []).push(key);
    }
  }

  // Keep command targets alive, but repair stale settings on the first
  // subsequent snapshot that permits a reset.
  if (reset && next.hasAction) next.resetPending = true;
  const notMerge = reset && !next.hasAction;

  return {
    signature: next,
    plan:
      !notMerge && replaceMerge ? { notMerge, replaceMerge: replaceMerge.sort() } : { notMerge },
  };
}
