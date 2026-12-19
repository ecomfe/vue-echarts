import { isReactive, isRef, toRaw, watch } from "vue";
import type { Option } from "../types";

// ECharts clones ordinary arrays by index. Avoid one Vue proxy trap per cell
// when the array contains only values that Vue would return unchanged.
function isCell(value: unknown): boolean {
  return value === null || (typeof value !== "object" && typeof value !== "function");
}

function prepareItem(item: unknown, key: string): unknown {
  const record = item as Record<string, unknown>;
  const data = record?.[key];
  // Amortize the shallow copies of the surrounding option over a large array.
  if (!Array.isArray(data) || data.length < 256 || !isReactive(data)) return item;
  const raw = toRaw(data);
  for (let i = 0; i < raw.length; i++) {
    const point = raw[i];
    if (isCell(point)) continue;
    if (!Array.isArray(point)) return item;
    for (let j = 0; j < point.length; j++) {
      if (!isCell(point[j])) return item;
    }
  }
  return { ...record, [key]: raw };
}

/** Prepare only the native submission. Watch and replay the caller's option. */
export function prepareData(option: Option): Option {
  let result: Option | undefined;
  for (const key of ["series", "dataset"] as const) {
    const items = option[key];
    if (!items) continue;
    const field = key === "series" ? "data" : "source";
    if (Array.isArray(items)) {
      let copy: unknown[] | undefined;
      let i = 0;
      for (const item of items) {
        const prepared = prepareItem(item, field);
        if (prepared !== item) (copy ??= [...items])[i] = prepared;
        i++;
      }
      if (copy) (result ??= { ...option })[key] = copy;
    } else {
      const prepared = prepareItem(items, field);
      if (prepared !== items) (result ??= { ...option })[key] = prepared;
    }
  }
  return result ?? option;
}

// Vue's deep watcher reads every array index and length. Iterating the proxy
// lets Vue 3.5 track the whole array with one dependency, while Vue 3.3 still
// observes individual indices. Visit nested values even in a plain outer option.
function trackOption(option: Option | undefined): void {
  const seen = new Set<object>();
  function visit(value: unknown): void {
    if (value === null || typeof value !== "object" || seen.has(value)) return;
    // Respect the same markRaw boundary as Vue's deep traversal.
    if ((value as { __v_skip?: boolean }).__v_skip) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (isRef(value)) {
      visit(value.value);
    } else {
      const tag = Object.prototype.toString.call(value);
      if (tag === "[object Map]" || tag === "[object Set]") {
        (value as Map<unknown, unknown> | Set<unknown>).forEach(visit);
      } else if (tag === "[object Object]") {
        const record = value as Record<PropertyKey, unknown>;
        for (const key in record) visit(record[key]);
        for (const key of Object.getOwnPropertySymbols(record)) {
          if (Object.prototype.propertyIsEnumerable.call(record, key)) visit(record[key]);
        }
      }
    }
  }
  visit(option);
}

export function watchOption(
  props: { manualUpdate: boolean; option?: Option },
  onChange: () => void,
): () => void {
  return watch(
    () => {
      if (props.manualUpdate) return;
      trackOption(props.option);
      // A fresh value also notifies for mutations that retain the option identity.
      return { option: props.option };
    },
    (current, previous) => {
      // A mode switch already reinitializes the chart with the latest option.
      if (current && previous) onChange();
    },
  );
}
