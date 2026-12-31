import {
  defineComponent,
  effectScope,
  Fragment,
  h,
  inject,
  nextTick,
  onErrorCaptured,
  provide,
  ref,
  shallowRef,
  Teleport,
} from "vue";
import type { Component, VNodeChild } from "vue";
import type { ECElementEvent } from "echarts/core";
import { describe, expect, it, vi } from "vitest";
import { use } from "echarts/core";
import { GaugeChart, PieChart } from "echarts/charts";
import {
  GraphicComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { ComponentExposed } from "vue-component-type-helpers";
import ECharts from "../src/ECharts";
import { registerExtension } from "../src/graphic/extension";
import { GGroup, GRect } from "../src/graphic/components";
import * as graphicComponents from "../src/graphic/components";
import type { Option, UpdateOptions } from "../src/types";
import { flushAnimationFrame } from "./helpers/dom";
import { render } from "./helpers/testing";

use([
  SVGRenderer,
  PieChart,
  GaugeChart,
  GraphicComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
]);

async function mountChart(
  props: () => Record<string, unknown>,
  errors?: unknown[],
  slots?: Record<string, () => VNodeChild> | (() => Record<string, () => VNodeChild>),
) {
  const exposed = shallowRef<ComponentExposed<typeof ECharts>>();
  const initOptions = { renderer: "svg", width: 400, height: 300 } as const;
  await render(
    defineComponent({
      setup() {
        if (errors) {
          onErrorCaptured((error) => {
            errors.push(error);
            return false;
          });
        }
        return () =>
          h(
            ECharts,
            { ...props(), initOptions, ref: exposed },
            typeof slots === "function" ? slots() : slots,
          );
      },
    }),
  );
  return exposed.value!;
}

function pieOption(value: number, animation = false): Option {
  return {
    animation,
    animationDurationUpdate: 10000,
    legend: { data: ["A", "B"] },
    series: [
      {
        id: "a",
        name: "A",
        type: "pie",
        data: [
          { id: "first", name: "first", value },
          { id: "second", name: "second", value: 2 },
        ],
      },
      { id: "b", name: "B", type: "pie", data: [5] },
    ],
  };
}

describe("reactive update contracts", () => {
  it("lets a series type change drop its own fields without resetting other models", async () => {
    const other = { id: "b", type: "pie", name: "B", data: [2] };
    const option = ref<Option>({
      animation: false,
      legend: { data: ["A", "B"] },
      series: [{ id: "a", type: "pie", name: "A", roseType: "area", data: [1] }, other],
    });
    const chart = await mountChart(() => ({ option: option.value }));
    await nextTick();
    chart.dispatchAction({ type: "legendUnSelect", name: "B" });
    const submit = vi.spyOn(chart.chart!, "setOption");
    option.value.series = [{ id: "a", type: "gauge", name: "A", data: [25] }, other];
    await nextTick();
    expect(submit.mock.lastCall?.[1]).toEqual({ notMerge: false });
    const current = chart.getOption();
    expect(current.series).toMatchObject([{ type: "gauge" }, { id: "b" }]);
    expect(current).not.toHaveProperty("series.0.roseType");
    expect(current.legend).toMatchObject([{ selected: { B: false } }]);
  });

  it("isolates native data from edits while continuing to observe the original array", async () => {
    const data = ref(Array.from({ length: 300 }, () => 1));
    const option = {
      animation: false,
      series: { type: "pie", label: { show: false }, data: data.value },
    };
    const chart = await mountChart(() => ({ option }));
    await nextTick();
    data.value[150] = 42;
    expect(chart.getOption()).toHaveProperty("series.0.data.150", 1);
    await nextTick();
    expect(chart.getOption()).toHaveProperty("series.0.data.150", 42);
  });

  it("preserves interaction and graphic elements while animating new data", async () => {
    const option = ref(pieOption(1));
    const chart = await mountChart(() => ({ option: option.value }));
    await nextTick();
    chart.dispatchAction({ type: "legendUnSelect", name: "B" });
    const sector = chart
      .getZr()
      .storage.getDisplayList()
      .find((el) => el.type === "sector")!;

    option.value = pieOption(3, true);
    await nextTick();

    const applied = chart.getOption() as { legend: Array<{ selected: Record<string, boolean> }> };
    expect(applied.legend[0].selected.B).toBe(false);
    expect(chart.getZr().storage.getDisplayList()).toContain(sector);
    expect(sector.animators.some((animator) => animator.targetName === "shape")).toBe(true);
  });

  it("reapplies controlled interaction state after a theme recreates the native model", async () => {
    const option = ref(pieOption(1));
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(() => ({ option: option.value, theme: theme.value }));
    await nextTick();
    chart.dispatchAction({ type: "legendUnSelect", name: "B" });
    // Keep state that must survive rebuilds in the full option snapshot.
    option.value = { ...pieOption(2), legend: { data: ["A", "B"], selected: { B: false } } };
    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(chart.getOption().legend).toMatchObject([{ selected: { B: false } }]);
    expect(chart.getOption().series).toMatchObject([{ data: [{ value: 2 }, {}] }, {}]);
  });

  it("recovers configuration deletion after a failed option submission", async () => {
    const option = ref<Option>({ title: { id: "title", text: "before", subtext: "stale" } });
    const errors: unknown[] = [];
    const chart = await mountChart(() => ({ option: option.value }), errors);
    const failure = new Error("setOption failed");
    vi.spyOn(chart.chart!, "setOption").mockImplementationOnce(() => {
      throw failure;
    });

    option.value = { title: { id: "title", text: "failed" } };
    await nextTick();
    expect(errors).toEqual([failure]);

    option.value = { title: { id: "title", text: "retry" } };
    await nextTick();
    expect(chart.getOption().title).toMatchObject([{ text: "retry", subtext: "" }]);
  });

  it("keeps a completed clear when an update event interrupts theme replay", async () => {
    const option = ref(pieOption(1));
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(() => ({ option: option.value, theme: theme.value }));
    let cleared = false;
    chart.chart!.on("updated", () => {
      if (!cleared && chart.getOption().backgroundColor === "black") {
        cleared = true;
        chart.clear();
      }
    });

    option.value = pieOption(3);
    theme.value = { backgroundColor: "black" };
    await nextTick();

    expect(cleared).toBe(true);
    expect(chart.getOption().series).toEqual([]);

    option.value = pieOption(4);
    await nextTick();
    expect(chart.getOption().series).toMatchObject([{ data: [{ value: 4 }, { value: 2 }] }, {}]);
  });

  it("retries a failed theme on the next option update", async () => {
    const option = ref(pieOption(1));
    const theme = ref({ backgroundColor: "white" });
    const errors: unknown[] = [];
    const chart = await mountChart(() => ({ option: option.value, theme: theme.value }), errors);
    const failure = new Error("setTheme failed");
    vi.spyOn(chart.chart!, "setTheme").mockImplementationOnce(() => {
      throw failure;
    });

    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(errors).toEqual([failure]);

    option.value = pieOption(3);
    await nextTick();
    expect(chart.getOption().backgroundColor).toBe("black");
    expect(chart.getOption().series).toMatchObject([{ data: [{ value: 3 }, { value: 2 }] }, {}]);
  });

  it.each(["clear", "failure"] as const)(
    "establishes the source baseline again for graphic updates after %s",
    async (interruption) => {
      registerExtension();
      const option = ref<Option>({ title: { id: "title", text: "before", subtext: "stale" } });
      const x = ref(0);
      const errors: unknown[] = [];
      const chart = await mountChart(() => ({ option: option.value }), errors, {
        graphic: () => [h(GRect, { id: "marker", x: x.value, width: 10, height: 10 })],
      });
      await nextTick();

      if (interruption === "clear") {
        chart.clear();
        x.value++;
        await nextTick();
        option.value = { title: { id: "title", text: "after" } };
      } else {
        const failure = new Error("setOption failed");
        vi.spyOn(chart.chart!, "setOption").mockImplementationOnce(() => {
          throw failure;
        });
        option.value = { title: { id: "title", text: "after" } };
        await nextTick();
        expect(errors).toEqual([failure]);
        x.value++;
      }

      await nextTick();
      expect(chart.getOption().title).toMatchObject([{ text: "after", subtext: "" }]);
    },
  );
});

describe("raw graphic updates", () => {
  it("moves an element to its new parent without resetting unrelated series", async () => {
    const graphic = (parentId: string): Option["graphic"] => ({
      elements: [
        { id: "a", name: "parent-a", type: "group", x: 10 },
        { id: "b", name: "parent-b", type: "group", x: 40 },
        { id: "marker", name: "marker", type: "rect", parentId, shape: { width: 10, height: 10 } },
      ],
    });
    const option = ref<Option>({ ...pieOption(1), graphic: graphic("a") });
    const chart = await mountChart(() => ({ option: option.value }));
    await nextTick();
    const marker = () =>
      chart
        .getZr()
        .storage.getDisplayList()
        .find((el) => el.name === "marker")!;
    expect(marker().parent?.name).toBe("parent-a");
    const sector = chart
      .getZr()
      .storage.getDisplayList()
      .find((el) => el.type === "sector")!;
    chart.dispatchAction({ type: "legendUnSelect", name: "B" });

    option.value.graphic = graphic("b");
    await nextTick();

    expect(marker().parent?.name).toBe("parent-b");
    expect(chart.getZr().storage.getDisplayList()).toContain(sector);
    expect(chart.getOption().legend).toMatchObject([{ selected: { B: false } }]);
  });
});

describe("update ownership and scheduling", () => {
  it("keeps watching the option after the scope that called clear stops", async () => {
    const title = ref({ text: "Before" });
    const chart = await mountChart(() => ({ option: { title: title.value } }));
    const caller = effectScope();
    caller.run(() => chart.clear());
    caller.stop();
    expect(chart.getOption().title ?? []).toEqual([]);

    title.value.text = "After";
    await nextTick();
    expect(chart.getOption().title).toMatchObject([{ text: "After" }]);
  });

  it("keeps clear authoritative when an option update is interrupted by its updated event", async () => {
    const option = ref(pieOption(1));
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(() => ({ option: option.value, theme: theme.value }));
    await nextTick();
    const clear = () => {
      chart.chart!.off("updated", clear);
      chart.clear();
    };
    chart.chart!.on("updated", clear);

    option.value = pieOption(3);
    await nextTick();
    expect(chart.getOption().series ?? []).toEqual([]);

    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(chart.getOption().series ?? []).toEqual([]);

    option.value = pieOption(5);
    await nextTick();
    expect(chart.getOption()).toHaveProperty("series.0.data.0.value", 5);
  });

  it("keeps a manual submission made by a clear event", async () => {
    const chart = await mountChart(() => ({ option: pieOption(1), manualUpdate: true }));
    await nextTick();
    const latest = { title: { text: "After clear" } };
    const submit = () => {
      chart.chart!.off("updated", submit);
      chart.setOption(latest);
    };
    chart.chart!.on("updated", submit);

    chart.clear();
    expect(chart.getOption().title).toMatchObject([{ text: "After clear" }]);
    expect(chart.getOption().series ?? []).toEqual([]);

    chart.setOption({ title: { subtext: "Next patch" } });
    expect(chart.getOption().title).toMatchObject([{ text: "After clear", subtext: "Next patch" }]);
  });

  it("does not retry an obsolete theme operation after a newer manual submission succeeds", async () => {
    const errors: unknown[] = [];
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(
      () => ({ option: {}, theme: theme.value, manualUpdate: true }),
      errors,
    );
    await nextTick();
    const failure = new Error("Theme callback failed");
    const applyTheme = chart.chart!.setTheme.bind(chart.chart!);
    const themeSpy = vi.spyOn(chart.chart!, "setTheme").mockImplementationOnce((...args) => {
      applyTheme(...args);
      chart.setOption({ title: { text: "Newer submission" } });
      throw failure;
    });

    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(errors).toEqual([failure]);
    expect(chart.getOption().title).toMatchObject([{ text: "Newer submission" }]);

    chart.setOption({ title: { subtext: "Next patch" } });
    expect(themeSpy).toHaveBeenCalledOnce();
    expect(chart.getOption().title).toMatchObject([
      { text: "Newer submission", subtext: "Next patch" },
    ]);
  });

  it("coalesces source, theme and graphic changes into theme then latest option", async () => {
    registerExtension();
    const option = ref(pieOption(1));
    const theme = ref({ backgroundColor: "white" });
    const x = ref(0);
    const chart = await mountChart(
      () => ({ option: option.value, theme: theme.value }),
      undefined,
      {
        graphic: () => [h(GRect, { id: "marker", x: x.value, width: 10, height: 10 })],
      },
    );
    await nextTick();
    const calls: string[] = [];
    const nativeTheme = chart.chart!.setTheme.bind(chart.chart);
    vi.spyOn(chart.chart!, "setTheme").mockImplementation((...args) => {
      calls.push("theme");
      return nativeTheme(...args);
    });
    const nativeOption = chart.chart!.setOption.bind(chart.chart);
    vi.spyOn(chart.chart!, "setOption").mockImplementation((...args) => {
      calls.push("option");
      return nativeOption(...args);
    });
    theme.value = { backgroundColor: "black" };
    option.value = pieOption(3);
    x.value = 20;
    await nextTick();
    await flushAnimationFrame();
    expect(calls).toEqual(["theme", "option"]);
    expect(chart.getOption().series).toMatchObject([{ data: [{ value: 3 }, {}] }, {}]);
    expect(chart.getOption().graphic).toMatchObject([{ elements: [{}, { shape: { x: 20 } }] }]);
  });

  it("keeps graphic and callback work cancelled when clear interrupts a combined update", async () => {
    registerExtension();
    const option = ref(pieOption(1));
    const theme = ref({ backgroundColor: "white" });
    const x = ref(0);
    const tooltip = ref(false);
    const chart = await mountChart(
      () => ({ option: option.value, theme: theme.value }),
      undefined,
      () => ({
        ...(tooltip.value ? { tooltip: () => h("span", "tooltip") } : {}),
        graphic: () => [h(GRect, { id: "marker", x: x.value, width: 10, height: 10 })],
      }),
    );
    await nextTick();
    const clear = () => {
      chart.chart!.off("updated", clear);
      chart.clear();
    };
    chart.chart!.on("updated", clear);
    theme.value = { backgroundColor: "black" };
    option.value = pieOption(3);
    x.value = 20;
    tooltip.value = true;
    await nextTick();
    await flushAnimationFrame();
    expect(chart.getOption().series).toEqual([]);
    expect(chart.getZr().storage.getDisplayList()).toEqual([]);
  });

  it("cleans removed callback slots after native theme backup replay", async () => {
    const visible = ref(true);
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(
      () => ({ option: { tooltip: {} }, updateOptions: {}, theme: theme.value }),
      undefined,
      () =>
        visible.value
          ? { tooltip: () => h("span", "tooltip") }
          : ({} as Record<string, () => VNodeChild>),
    );
    await nextTick();
    visible.value = false;
    await nextTick();
    expect(chart.getOption().tooltip).toMatchObject([{ formatter: null }]);
    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(chart.getOption().tooltip).toMatchObject([{ formatter: null }]);
  });

  it.each([false, true])(
    "keeps clear authoritative regardless of prop order (theme first: %s)",
    async (themeFirst) => {
      const option = ref(pieOption(1));
      const theme = ref({ backgroundColor: "white" });
      const chart = await mountChart(() =>
        themeFirst
          ? { theme: theme.value, option: option.value }
          : { option: option.value, theme: theme.value },
      );
      await nextTick();
      let cleared = false;
      chart.chart!.on("updated", () => {
        if (!cleared && chart.getOption().backgroundColor === "black") {
          cleared = true;
          chart.clear();
        }
      });
      option.value = pieOption(2);
      theme.value = { backgroundColor: "black" };
      await nextTick();
      expect(cleared).toBe(true);
      expect(chart.getOption().series).toEqual([]);
      option.value = pieOption(3);
      await nextTick();
      expect(chart.getOption().series).toMatchObject([{ data: [{ value: 3 }, {}] }, {}]);
    },
  );

  it("ignores overridden graphic commands when planning configuration deletion", async () => {
    registerExtension();
    const graphic: Option["graphic"] = {
      elements: [{ id: "ignored", type: "rect", $action: "merge" }],
    };
    const option = ref<Option>({
      title: { id: "title", text: "before", subtext: "stale" },
      graphic,
    });
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const chart = await mountChart(() => ({ option: option.value }), undefined, {
        graphic: () => [h(GRect, { id: "visible", width: 10, height: 10 })],
      });
      await nextTick();
      option.value = { title: { id: "title", text: "after" }, graphic };
      await nextTick();
      expect(chart.getOption().title).toMatchObject([{ text: "after", subtext: "" }]);
    } finally {
      warnings.mockRestore();
    }
  });

  it("retries callback slot cleanup after a failed explicit merge", async () => {
    const visible = ref(true);
    const option = ref<Option>({ tooltip: {} });
    const exposed = shallowRef<ComponentExposed<typeof ECharts>>();
    const errors: unknown[] = [];
    const initOptions = { renderer: "svg", width: 400, height: 300 } as const;
    await render(
      defineComponent({
        setup() {
          onErrorCaptured((error) => {
            errors.push(error);
            return false;
          });
          return () =>
            h(
              ECharts,
              { ref: exposed, option: option.value, updateOptions: {}, initOptions },
              visible.value ? { tooltip: () => h("span", "tooltip") } : {},
            );
        },
      }),
    );
    await nextTick();
    const chart = exposed.value!;
    const failure = new Error("slot cleanup failed");
    vi.spyOn(chart.chart!, "setOption").mockImplementationOnce(() => {
      throw failure;
    });
    visible.value = false;
    await nextTick();
    expect(errors).toEqual([failure]);
    option.value = { tooltip: {}, backgroundColor: "white" };
    await nextTick();
    expect(chart.getOption().tooltip).toMatchObject([{ formatter: null }]);
  });

  it("binds newly added chart and ZRender listeners and root attributes", async () => {
    const attrs = ref<Record<string, unknown>>({});
    const click = vi.fn();
    const zrClick = vi.fn();
    const chart = await mountChart(() => ({ option: {}, ...attrs.value }));
    await nextTick();
    attrs.value = { title: "added", onClick: click, "onZr:click": zrClick };
    await nextTick();
    chart.chart!.trigger("click", {} as ECElementEvent);
    chart.getZr().trigger("click", {});
    expect(click).toHaveBeenCalledOnce();
    expect(zrClick).toHaveBeenCalledOnce();
    expect(chart.root?.title).toBe("added");
    attrs.value = {};
    await nextTick();
    chart.chart!.trigger("click", {} as ECElementEvent);
    chart.getZr().trigger("click", {});
    expect(click).toHaveBeenCalledOnce();
    expect(zrClick).toHaveBeenCalledOnce();
    expect(chart.root?.title).toBe("");
  });

  it("binds a newly added update listener before native theme notifications", async () => {
    const attrs = shallowRef<Record<string, unknown>>({});
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(() => ({ option: {}, theme: theme.value, ...attrs.value }));
    await nextTick();
    let applyingTheme = false;
    const notifications: boolean[] = [];
    const applyTheme = chart.chart!.setTheme.bind(chart.chart!);
    vi.spyOn(chart.chart!, "setTheme").mockImplementation((...args) => {
      applyingTheme = true;
      try {
        applyTheme(...args);
      } finally {
        applyingTheme = false;
      }
    });

    attrs.value = { onUpdated: () => notifications.push(applyingTheme) };
    theme.value = { backgroundColor: "black" };
    await nextTick();

    expect(notifications).toContain(true);
  });
});

describe("graphic update continuity", () => {
  it("skips a graphic-only submission for nodes teleported outside the chart", async () => {
    registerExtension();
    const external = document.createElement("div");
    const show = ref(false);
    const chart = await mountChart(() => ({}), undefined, {
      graphic: () => [
        h(GRect, { id: "in", width: 10, height: 10 }),
        h(Teleport, { to: external }, show.value ? [h(GRect, { id: "out" })] : []),
      ],
    });
    await nextTick();
    const submit = vi.spyOn(chart.chart!, "setOption");
    show.value = true;
    await nextTick();
    expect(external.childElementCount).toBe(1);
    show.value = false;
    await nextTick();
    expect(submit).not.toHaveBeenCalled();
    expect(chart.getZr().storage.getDisplayList()).toMatchObject([{ id: "in" }]);
  });

  it("preserves a consumed once handler when a group ID changes", async () => {
    registerExtension();
    const id = ref("old");
    const click = vi.fn();
    const chart = await mountChart(() => ({}), undefined, {
      graphic: () =>
        h(GGroup, { id: id.value }, () => [
          h(GRect, { id: "marker", width: 10, height: 10, onClickOnce: click }),
        ]),
    });
    await nextTick();
    const marker = () => chart.getZr().storage.getDisplayList()[0];
    const activate = () => (marker() as unknown as { onclick: () => void }).onclick();
    activate();
    expect(click).toHaveBeenCalledOnce();
    id.value = "new";
    await nextTick();
    expect(marker().parent.id).toBe("new");
    activate();
    expect(click).toHaveBeenCalledOnce();
  });

  it("keeps clear authoritative when an updated listener cancels a lazy frame", async () => {
    registerExtension();
    const x = ref(0);
    const chart = await mountChart(() => ({ updateOptions: { lazyUpdate: true } }), undefined, {
      graphic: () => h(GRect, { id: "marker", x: x.value, width: 10, height: 10 }),
    });
    await nextTick();
    await flushAnimationFrame();
    function clear() {
      chart.chart!.off("updated", clear);
      chart.clear();
    }
    chart.chart!.on("updated", clear);
    x.value++;
    await nextTick();
    await flushAnimationFrame();
    expect(chart.getZr().storage.getDisplayList()).toHaveLength(0);
    x.value++;
    await nextTick();
    await flushAnimationFrame();
    expect(chart.getZr().storage.getDisplayList()).toMatchObject([
      { id: "marker", shape: { x: 2 } },
    ]);
  });

  it("does not read untouched siblings or callback paths when moving a single element", async () => {
    registerExtension();
    const x = ref(1);
    const readWidth = vi.fn(() => 12);
    const readTooltip = vi.fn(() => ({}));
    const readGraphic = vi.fn(() => undefined);
    const shape = {
      get width() {
        return readWidth();
      },
      height: 8,
    };
    const option = {
      get tooltip() {
        return readTooltip();
      },
      get graphic() {
        return readGraphic();
      },
    };
    const chart = await mountChart(() => ({ option }), undefined, {
      tooltip: () => h("span", "tip"),
      graphic: () => [
        h(GRect, { id: "marker", x: x.value, width: 8, height: 8 }),
        h(GRect, { id: "other", shape }),
      ],
    });
    await nextTick();
    readWidth.mockClear();
    readTooltip.mockClear();
    readGraphic.mockClear();
    const submit = vi.spyOn(chart.chart!, "setOption");
    x.value++;
    await nextTick();
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0].graphic).toMatchObject({
      elements: [{ id: "marker", shape: { x: 2 } }],
    });
    expect(readWidth).not.toHaveBeenCalled();
    expect(readTooltip).not.toHaveBeenCalled();
    expect(readGraphic).not.toHaveBeenCalled();
  });

  it("removes a nested field added by an earlier sparse update and retains group children", async () => {
    registerExtension();
    const stroke = ref<string>();
    const x = ref(1);
    const chart = await mountChart(() => ({ option: { animation: false } }), undefined, {
      graphic: () =>
        h(GGroup, { id: "parent", x: x.value }, () => [
          h(GRect, { id: "marker", width: 10, height: 10, fill: "red", stroke: stroke.value }),
        ]),
    });
    await nextTick();
    const submit = vi.spyOn(chart.chart!, "setOption");
    stroke.value = "blue";
    await nextTick();
    expect(submit.mock.lastCall?.[0].graphic).toMatchObject({
      elements: [{ id: "marker", style: { stroke: "blue" } }],
    });
    x.value++;
    await nextTick();
    expect(submit.mock.lastCall?.[0].graphic).toMatchObject({ elements: [{ id: "parent", x: 2 }] });
    stroke.value = undefined;
    await nextTick();
    expect(submit.mock.lastCall?.[1]).toMatchObject({ replaceMerge: ["graphic"] });
    const applied = chart.getOption();
    expect(applied.graphic).toMatchObject([
      {
        elements: [
          {},
          { id: "parent", x: 2 },
          { id: "marker", parentId: "parent", style: { fill: "red" } },
        ],
      },
    ]);
    expect(applied).not.toHaveProperty("graphic.0.elements.2.style.stroke");
  });

  it("keeps existing elements on append and handles a later collision with the internal root", async () => {
    registerExtension();
    const ids = ref(["a"]);
    const x = ref(1);
    const chart = await mountChart(() => ({ option: { animation: false } }), undefined, {
      graphic: () =>
        ids.value.map((id) => h(GRect, { key: id, id, x: x.value, width: 8, height: 8 })),
    });
    await nextTick();
    const first = chart.getZr().storage.getDisplayList()[0];
    const submit = vi.spyOn(chart.chart!, "setOption");
    ids.value.push("b");
    await nextTick();
    expect(submit.mock.lastCall?.[0].graphic).toMatchObject({ elements: [{ id: "b" }] });
    expect(chart.getZr().storage.getDisplayList()[0]).toBe(first);
    ids.value.push("__ve_graphic_root__");
    await nextTick();
    expect(submit.mock.lastCall?.[1]).toMatchObject({ replaceMerge: ["graphic"] });
    x.value++;
    await nextTick();
    expect(chart.getOption().graphic).toMatchObject([
      {
        elements: [
          { id: "__ve_graphic_root___" },
          { id: "a", parentId: "__ve_graphic_root___" },
          { id: "b", parentId: "__ve_graphic_root___" },
          { id: "__ve_graphic_root__", parentId: "__ve_graphic_root___", shape: { x: 2 } },
        ],
      },
    ]);
  });

  it("restores the latest graphic on theme replay with explicit merge options", async () => {
    registerExtension();
    const theme = ref({ backgroundColor: "white" });
    const x = ref(1);
    const chart = await mountChart(() => ({ theme: theme.value, updateOptions: {} }), undefined, {
      graphic: () => h(GRect, { id: "marker", x: x.value, width: 10, height: 10 }),
    });
    await nextTick();
    x.value = 20;
    await nextTick();
    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(chart.getOption().graphic).toMatchObject([{ elements: [{}, { shape: { x: 20 } }] }]);
  });

  it("keeps a removed slot out of the native theme backup on explicit merges", async () => {
    registerExtension();
    const visible = ref(true);
    const theme = ref({ backgroundColor: "white" });
    const chart = await mountChart(
      () => ({ theme: theme.value, updateOptions: {} }),
      undefined,
      (): Record<string, () => VNodeChild> =>
        visible.value ? { graphic: () => h(GRect, { id: "gone", width: 10, height: 10 }) } : {},
    );
    await nextTick();
    visible.value = false;
    await nextTick();
    expect(chart.getZr().storage.getDisplayList()).toHaveLength(0);
    theme.value = { backgroundColor: "black" };
    await nextTick();
    expect(chart.getZr().storage.getDisplayList()).toHaveLength(0);
  });

  it("paints all sparse changes made before the next lazy render", async () => {
    registerExtension();
    const a = ref(1);
    const b = ref(2);
    const chart = await mountChart(
      () => ({ option: { animation: false }, updateOptions: { lazyUpdate: true, silent: true } }),
      undefined,
      {
        graphic: () => [
          h(GRect, { id: "a", x: a.value, width: 10, height: 10 }),
          h(GRect, { id: "b", x: b.value, width: 10, height: 10 }),
        ],
      },
    );
    await nextTick();
    await flushAnimationFrame();
    a.value = 30;
    await nextTick();
    b.value = 40;
    await nextTick();
    await flushAnimationFrame();
    await flushAnimationFrame();
    expect(chart.getZr().storage.getDisplayList()).toMatchObject([
      { id: "a", shape: { x: 30 } },
      { id: "b", shape: { x: 40 } },
    ]);
    const submit = vi.spyOn(chart.chart!, "setOption");
    a.value = 44;
    await nextTick();
    expect(submit.mock.lastCall?.[0].graphic).toMatchObject({
      elements: [{ id: "a", shape: { x: 44 } }],
    });
    chart.clear();
    await flushAnimationFrame();
    await flushAnimationFrame();
    expect(chart.getZr().storage.getDisplayList()).toHaveLength(0);
  });

  it("keeps a lazy tree replacement complete when a sibling moves before paint", async () => {
    registerExtension();
    const x = ref(1);
    const stroke = ref<string | undefined>("blue");
    const chart = await mountChart(
      () => ({ option: { animation: false }, updateOptions: { lazyUpdate: true } }),
      undefined,
      {
        graphic: () => [
          h(GRect, { id: "a", width: 10, height: 10, stroke: stroke.value }),
          h(GRect, { id: "b", width: 10, height: 10, x: x.value }),
          h(GRect, { id: "c", width: 10, height: 10 }),
        ],
      },
    );
    await nextTick();
    await flushAnimationFrame();
    const submit = vi.spyOn(chart.chart!, "setOption");
    stroke.value = undefined;
    await nextTick();
    x.value = 20;
    await nextTick();
    expect(submit.mock.lastCall?.[1]).toMatchObject({ replaceMerge: ["graphic"] });
    await flushAnimationFrame();
    expect(chart.getZr().storage.getDisplayList()).toMatchObject([
      { id: "a" },
      { id: "b", shape: { x: 20 } },
      { id: "c" },
    ]);
  });

  it("omits unchanged graphics from a source-only update", async () => {
    registerExtension();
    const option = ref(pieOption(1));
    const chart = await mountChart(() => ({ option: option.value }), undefined, {
      graphic: () => h(GRect, { id: "stable-marker", width: 10, height: 10 }),
    });
    await nextTick();
    await flushAnimationFrame();
    const marker = chart
      .getZr()
      .storage.getDisplayList()
      .find((element) => String(element.id) === "stable-marker");
    expect(marker).toBeDefined();
    const submit = vi.spyOn(chart.chart!, "setOption");

    option.value = pieOption(3);
    await nextTick();
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0]).not.toHaveProperty("graphic");
    expect(chart.getZr().storage.getDisplayList()).toContain(marker);
    expect(chart.getOption()).toHaveProperty("series.0.data.0.value", 3);
  });

  it("renders every exported graphic component with the native engine", async () => {
    registerExtension();
    const components: Array<[string, Component]> = Object.entries(graphicComponents);
    const chart = await mountChart(() => ({ option: {} }), undefined, {
      graphic: () => components.map(([name, component]) => h(component, { id: name })),
    });
    await nextTick();
    const elements = (
      chart.getOption().graphic as Array<{ elements: Array<{ id: string; type: string }> }>
    )[0].elements;
    expect(elements.slice(1).map(({ id, type }) => [id, type])).toEqual(
      components.map(([name]) => [name, name[1].toLowerCase() + name.slice(2)]),
    );
  });

  it.each<UpdateOptions | undefined>([
    undefined,
    {},
    { lazyUpdate: true, silent: true },
    { notMerge: true },
    { replaceMerge: "series" },
    { replaceMerge: ["graphic"] },
    { replaceMerge: ["series", "graphic"] },
  ])("submits the required source scope for graphic changes with %j", async (updateOptions) => {
    registerExtension();
    const x = ref(0);
    const chart = await mountChart(() => ({ option: pieOption(1), updateOptions }), undefined, {
      graphic: () => [
        h(GRect, { id: "changing", x: x.value, width: 10, height: 10 }),
        h(GRect, { id: "stable", x: 30, width: 10, height: 10 }),
      ],
    });
    await nextTick();
    await flushAnimationFrame();
    const before = chart
      .getZr()
      .storage.getDisplayList()
      .filter((el) => String(el.id) === "changing" || String(el.id) === "stable");
    const submit = vi.spyOn(chart.chart!, "setOption");
    chart.dispatchAction({ type: "legendUnSelect", name: "B" });
    x.value = 20;
    await nextTick();
    await flushAnimationFrame();
    expect(submit).toHaveBeenCalledOnce();
    const payload = submit.mock.calls[0][0];
    const replacements = [updateOptions?.replaceMerge].flat();
    const fullSource = updateOptions?.notMerge || replacements.includes("series");
    expect(Boolean(payload.series)).toBe(Boolean(fullSource));
    expect(chart.getOption().series).toHaveLength(2);
    if (replacements.includes("graphic")) {
      expect(payload.graphic).toMatchObject({
        elements: [{ children: [{ id: "changing", shape: { x: 20 } }, { id: "stable" }] }],
      });
      expect(chart.getOption().legend).toMatchObject([{ selected: { B: false } }]);
    } else if (!updateOptions?.notMerge) {
      expect(chart.getZr().storage.getDisplayList()).toEqual(expect.arrayContaining(before));
      expect(chart.getOption().legend).toMatchObject([{ selected: { B: false } }]);
      expect(payload.graphic).toMatchObject({ elements: [{ id: "changing", shape: { x: 20 } }] });
      expect((payload.graphic as { elements: unknown[] }).elements).toHaveLength(1);
    }
  });

  it("updates numeric graphic IDs without replacing elements or their group", async () => {
    registerExtension();
    const x = ref(1);
    const chart = await mountChart(() => ({ option: { animation: false } }), undefined, {
      graphic: () => [
        h(GRect, { id: 0, x: x.value, width: 10, height: 10 }),
        h(GGroup, { id: 7, x: x.value }, () => [
          h(GRect, { id: 8, x: x.value, width: 10, height: 10 }),
          h(GRect, { id: "stable", x: 40, width: 10, height: 10 }),
        ]),
      ],
    });
    await nextTick();
    await flushAnimationFrame();
    const before = [...chart.getZr().storage.getDisplayList()];
    expect(before).toHaveLength(3);
    const rect = before.find((element) => String(element.id) === "0")!;
    const child = before.find((element) => String(element.id) === "8")!;
    const group = child.parent;
    expect(rect).toMatchObject({ shape: { x: 1 } });
    expect(child).toMatchObject({ shape: { x: 1 } });
    expect(group).toMatchObject({ x: 1 });
    const submit = vi.spyOn(chart.chart!, "setOption");

    x.value = 19;
    await nextTick();
    await flushAnimationFrame();

    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0].graphic).toMatchObject({
      elements: [
        { id: "0", shape: { x: 19 } },
        { id: "7", x: 19 },
        { id: "8", parentId: "7", shape: { x: 19 } },
      ],
    });
    const after = chart.getZr().storage.getDisplayList();
    for (const element of before) {
      expect(after).toContain(element);
    }
    expect(child.parent).toBe(group);
    expect(rect).toMatchObject({ shape: { x: 19 } });
    expect(child).toMatchObject({ shape: { x: 19 } });
    expect(group).toMatchObject({ x: 19 });
  });

  it("preserves a sibling's running animation during a different node update", async () => {
    registerExtension();
    const x = ref(0);
    const chart = await mountChart(() => ({ option: { animation: true } }), undefined, {
      graphic: () => [
        h(GRect, { id: "changing", x: x.value, width: 10, height: 10 }),
        h(GRect, {
          id: "animated",
          width: 10,
          height: 10,
          transition: "shape",
          enterFrom: { shape: { x: 100 } },
          enterAnimation: { duration: 10000 },
        }),
      ],
    });
    await nextTick();
    const sibling = chart
      .getZr()
      .storage.getDisplayList()
      .find((el) => String(el.id) === "animated")!;
    expect(sibling).toBeDefined();
    const animators = [...sibling.animators];
    expect(animators.length).toBeGreaterThan(0);
    x.value = 20;
    await nextTick();
    expect(chart.getZr().storage.getDisplayList()).toContain(sibling);
    expect(sibling.animators).toEqual(animators);
  });

  it("follows opaque wrapper and child-only Fragment order with independent keys and IDs", async () => {
    registerExtension();
    const order = ref(["a", "b"]);
    const localOrder = ref(["1", "2"]);
    const Wrapper = defineComponent({
      props: { name: { type: String, required: true } },
      setup(props) {
        const color = inject<string>("marker-color")!;
        return () =>
          h("section", [
            h(
              Fragment,
              localOrder.value.map((suffix) =>
                h(GRect, {
                  key: suffix,
                  id: `child-${props.name}-${suffix}`,
                  width: 10,
                  height: 10,
                  fill: color,
                }),
              ),
            ),
          ]);
      },
    });
    const GraphicTree = defineComponent({
      setup() {
        provide("marker-color", "red");
        return () => order.value.map((name) => h(Wrapper, { key: name, name }));
      },
    });
    const chart = await mountChart(() => ({ option: {} }), undefined, {
      graphic: () => [h(GraphicTree)],
    });
    const ids = () =>
      (
        chart.getOption().graphic as Array<{
          elements: Array<{ id: string; style?: { fill?: string } }>;
        }>
      )[0].elements.slice(1);
    await nextTick();
    expect(ids().map(({ id }) => id)).toEqual(["child-a-1", "child-a-2", "child-b-1", "child-b-2"]);
    order.value = ["b", "a"];
    await nextTick();
    await flushAnimationFrame();
    expect(ids().map(({ id }) => id)).toEqual(["child-b-1", "child-b-2", "child-a-1", "child-a-2"]);
    localOrder.value = ["2", "1"];
    await nextTick();
    await flushAnimationFrame();
    expect(ids().map(({ id }) => id)).toEqual(["child-b-2", "child-b-1", "child-a-2", "child-a-1"]);
    expect(ids().every(({ style }) => style?.fill === "red")).toBe(true);
    localOrder.value = ["1"];
    await nextTick();
    await flushAnimationFrame();
    expect(ids().map(({ id }) => id)).toEqual(["child-b-1", "child-a-1"]);
  });

  it("restores the full graphic snapshot after a failed delta", async () => {
    registerExtension();
    const x = ref(0);
    const visible = ref(true);
    const errors: unknown[] = [];
    const chart = await mountChart(() => ({ option: pieOption(1) }), errors, {
      graphic: () => [
        h(GRect, { id: "changing", x: x.value, width: 10, height: 10 }),
        visible.value ? h(GRect, { id: "removed", width: 10, height: 10 }) : null,
      ],
    });
    await nextTick();
    const failure = new Error("graphic delta failed");
    const submit = vi.spyOn(chart.chart!, "setOption").mockImplementationOnce(() => {
      throw failure;
    });
    visible.value = false;
    x.value = 20;
    await nextTick();
    expect(errors).toEqual([failure]);
    x.value = 30;
    await nextTick();
    expect(submit.mock.lastCall?.[1]).toMatchObject({ notMerge: true });
    expect(chart.getOption().series).toHaveLength(2);
    expect(chart.getOption().graphic).toMatchObject([
      { elements: [{}, { id: "changing", shape: { x: 30 } }] },
    ]);
    expect((chart.getOption().graphic as Array<{ elements: unknown[] }>)[0].elements).toHaveLength(
      2,
    );
  });
});
