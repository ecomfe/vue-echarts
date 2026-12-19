import {
  getCurrentInstance,
  h,
  Teleport,
  onUpdated,
  onMounted,
  shallowRef,
  shallowReactive,
} from "vue";
import type { Slots as VueSlots, SlotsType as VueSlotsType } from "vue";
import type { Option } from "../types";
import { isPlainObject, isValidArrayIndex, warn } from "../utils";
import type { TooltipComponentFormatterCallbackParams } from "echarts";
import type { VChartSlotsExtension } from "../index";

const SLOT_OPTION_PATHS = {
  tooltip: ["tooltip", "formatter"],
  dataView: ["toolbox", "feature", "dataView", "optionToContent"],
} as const;
const PROTOTYPE_SEGMENT_RE = /-__proto__(?:-|$)/;
type SlotPrefix = keyof typeof SLOT_OPTION_PATHS;
type SlotName = SlotPrefix | `${SlotPrefix}-${string}`;
type SlotMap<T> = Partial<Record<SlotName, T>>;
const EMPTY_NAMES: ReadonlySet<SlotName> = new Set();
function noop(): void {}

function isValidSlotName(key: string): key is SlotName {
  return (
    (key === "tooltip" ||
      key.startsWith("tooltip-") ||
      key === "dataView" ||
      key.startsWith("dataView-")) &&
    !key.endsWith("-") &&
    !key.includes("--") &&
    !PROTOTYPE_SEGMENT_RE.test(key)
  );
}

function getSlotPath(key: SlotName): string[] {
  const prefix: SlotPrefix = key.startsWith("tooltip") ? "tooltip" : "dataView";
  const rest = key.slice(prefix.length);
  const path = rest ? rest.slice(1).split("-") : [];
  const target = SLOT_OPTION_PATHS[prefix];
  if (isValidArrayIndex(path[0] ?? "")) {
    const index = path.shift()!;
    path.push(target[0], index, ...target.slice(1));
  } else {
    path.push(...target);
  }
  return path;
}

type Container = Record<string, unknown> | unknown[];

function ensureChild(
  parent: Container,
  seg: string,
  nextSeg: string,
  writable: WeakSet<Container>,
): Container | undefined {
  const parentIsArray = Array.isArray(parent);
  if (parentIsArray !== isValidArrayIndex(seg)) {
    return undefined;
  }
  const next = parentIsArray ? parent[Number(seg)] : parent[seg];

  let child: Container;
  if (Array.isArray(next)) {
    child = writable.has(next) ? next : [...next];
  } else if (isPlainObject(next)) {
    child = writable.has(next) ? next : { ...next };
  } else if (next === undefined && !parentIsArray && !isValidArrayIndex(nextSeg)) {
    child = {};
  } else {
    return undefined;
  }
  writable.add(child);
  writeSegment(parent, seg, child);
  return child;
}

function writeSegment(parent: Container, seg: string, value: unknown): void {
  if (Array.isArray(parent)) {
    parent[Number(seg)] = value;
    return;
  }
  parent[seg] = value;
}

function writePath(
  root: Option,
  path: readonly string[],
  value: unknown,
  writable: WeakSet<Container>,
  preserveDefined = false,
): boolean {
  let current: Container = root;
  for (let i = 0; i < path.length - 1; i++) {
    const child = ensureChild(current, path[i], path[i + 1], writable);
    if (!child) {
      return false;
    }
    current = child;
  }
  if (Array.isArray(current)) {
    return false;
  }
  const leaf = path[path.length - 1];
  if (!preserveDefined || current[leaf] === undefined) {
    writeSegment(current, leaf, value);
  }
  return true;
}

export function useSlotOption(slots: VueSlots, onSlotsChange: () => void) {
  const instance = getCurrentInstance()!;
  let detachedRoot: HTMLDivElement | undefined;
  const containers = shallowReactive<SlotMap<HTMLElement>>({});
  const params = shallowReactive<SlotMap<unknown>>({});
  const isMounted = shallowRef(false);
  const ready = shallowRef(false);

  const collectSlotNames = (warnInvalid = false): ReadonlySet<SlotName> => {
    let names: Set<SlotName> | undefined;
    for (const key in slots) {
      if (key === "graphic") {
        continue;
      }
      if (isValidSlotName(key)) {
        (names ??= new Set()).add(key);
      } else if (warnInvalid) {
        warn(`Invalid slot name: ${key}`);
      }
    }
    return names ?? EMPTY_NAMES;
  };
  collectSlotNames(true);

  let slotNames = EMPTY_NAMES;
  let nextSlotNames = slotNames;
  const patchedSlotNames = new Set<SlotName>();
  const callbacks = new Map<
    SlotName,
    { path: string[]; formatter: (payload: unknown) => HTMLElement | undefined }
  >();

  function setReady(value: boolean): void {
    ready.value = value;
    if (value) {
      return;
    }
    patchedSlotNames.clear();
    for (const key of Object.keys(params) as SlotName[]) {
      delete params[key];
    }
  }

  function syncSlotNames(names: ReadonlySet<SlotName>): boolean {
    let changed = names.size !== slotNames.size;
    for (const key of slotNames) {
      if (!names.has(key)) {
        changed = true;
        delete params[key];
        delete containers[key];
        callbacks.delete(key);
      }
    }
    if (changed) {
      slotNames = names;
    }
    return changed;
  }

  const render = () => {
    nextSlotNames = collectSlotNames();
    if (nextSlotNames.size === 0 || !ready.value || !isMounted.value) {
      return undefined;
    }
    const ownerDocument = (instance.vnode.el as HTMLElement).ownerDocument;
    detachedRoot ??= ownerDocument.createElement("div");

    return h(
      Teleport,
      { to: detachedRoot },
      Array.from(nextSlotNames, (slotName) => {
        const slot = slots[slotName];
        const slotContent = slotName in params ? slot?.(params[slotName]) : undefined;
        return h(
          "div",
          {
            key: slotName,
            ref: (el) => {
              if (el) {
                containers[slotName] = el as HTMLElement;
              } else {
                delete containers[slotName];
              }
            },
            style: { display: "contents" },
          },
          slotContent,
        );
      }),
    );
  };

  function prepare(src: Option): { option: Option; commit: () => void } {
    const names = collectSlotNames();
    syncSlotNames(names);
    if (names.size === 0 && patchedSlotNames.size === 0) {
      return { option: src, commit: noop };
    }
    // Shared callback paths only clone each container once per submission.
    const writable = new WeakSet<Container>();
    const root = { ...src };

    for (const key of patchedSlotNames) {
      if (!names.has(key)) {
        writePath(root, getSlotPath(key), null, writable, true);
      }
    }

    const patchedNames: SlotName[] = [];

    for (const key of names) {
      let callback = callbacks.get(key);
      if (!callback) {
        const formatter = (payload: unknown): HTMLElement | undefined => {
          if (!slots[key]) {
            return undefined;
          }
          // ECharts may update and reuse the same formatter payload object.
          if (key in params && Object.is(params[key], payload)) {
            delete params[key];
          }
          params[key] = payload;
          return containers[key];
        };
        callback = { path: getSlotPath(key), formatter };
        callbacks.set(key, callback);
      }

      if (!writePath(root, callback.path, callback.formatter, writable)) {
        continue;
      }
      patchedNames.push(key);
    }

    return {
      option: root,
      commit: () => {
        // Native theme changes can replay callbacks from an older option backup.
        // Keep their cleanup paths until the chart instance is replaced.
        patchedNames.forEach((name) => patchedSlotNames.add(name));
      },
    };
  }

  onUpdated(() => {
    if (syncSlotNames(nextSlotNames)) {
      onSlotsChange();
    }
  });

  onMounted(() => {
    slotNames = nextSlotNames;
    isMounted.value = true;
  });

  return {
    render,
    prepare,
    setReady,
    cancelPendingUpdate: () => {
      // A queued updated hook must not replay slot changes preceding clear().
      syncSlotNames(collectSlotNames());
    },
  };
}

/** Vue SlotsType metadata for VChart, including VChartSlotsExtension augmentations. */
export type Slots = VueSlotsType<
  Record<"tooltip" | `tooltip-${string}`, TooltipComponentFormatterCallbackParams> &
    Record<"dataView" | `dataView-${string}`, Option> &
    VChartSlotsExtension
>;
