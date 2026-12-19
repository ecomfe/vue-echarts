import { describe, it, expect } from "vitest";
import { planUpdate } from "../src/update";
import { init, type EChartsOption } from "echarts";
import { reactive, ref } from "vue";

const linearGradient = {
  type: "linear" as const,
  x: 0,
  y: 0,
  x2: 1,
  y2: 0,
  colorStops: [],
  global: true,
};
type AppliedOption = {
  color?: unknown;
  dataset?: unknown;
  graphic?: Array<{ elements?: Array<{ id?: string }> }>;
  legend?: Array<{ selected?: Record<string, boolean> }>;
  title?: Array<{ subtext?: string }>;
  series?: Array<{
    id?: string;
    name?: string;
    datasetId?: string;
    label?: { color?: string };
  }>;
};

const buildSignature = (option: EChartsOption) => planUpdate(undefined, option).signature;

function createChart() {
  return init(null, undefined, {
    renderer: "svg",
    ssr: true,
    width: 100,
    height: 100,
  });
}

const optionContainers = ["baseOption", "timeline", "media"] as const;

function wrapOption(
  container: (typeof optionContainers)[number],
  option: EChartsOption,
): EChartsOption {
  if (container === "baseOption") {
    return { baseOption: option };
  }
  if (container === "timeline") {
    return {
      baseOption: { timeline: { currentIndex: 0 }, series: [] },
      options: [option],
    };
  }
  return {
    baseOption: { title: { text: "Base" }, series: [] },
    media: [{ query: { maxWidth: 200 }, option }],
  };
}

function graphicOption(children: unknown[]): EChartsOption {
  return { graphic: { elements: [{ id: "group", children }] } } as unknown as EChartsOption;
}

function applyPlannedUpdate(base: EChartsOption, update: EChartsOption) {
  const { plan } = planUpdate(buildSignature(base), update);
  const chart = createChart();

  try {
    chart.setOption(base);
    chart.setOption(update, plan);
    return { applied: chart.getOption() as AppliedOption, plan };
  } finally {
    chart.dispose();
  }
}

describe("smart-update", () => {
  describe("buildSignature", () => {
    it("shares stable structure without retaining data or missing in-place changes", () => {
      const option = reactive({
        series: [
          { id: "a", type: "pie" as const, data: [1] },
          {
            id: "b",
            type: "pie" as const,
            data: [2],
            label: { show: true, color: "red" } as {
              show: boolean;
              color?: string;
              fontSize?: number;
            },
          },
        ],
      });
      const first = buildSignature(option);
      option.series[0].data[0]++;
      option.series[1].label!.color = "blue";
      const same = planUpdate(first, option);
      expect(same.signature.collections.series).toBe(first.collections.series);
      expect(same.plan).toEqual({ notMerge: false });

      const label = option.series[1].label!;
      delete label.color;
      label.fontSize = 15;
      const edited = planUpdate(same.signature, option);
      expect(edited.plan).toEqual({ notMerge: true });
      expect(edited.signature.collections.series![0]).toBe(first.collections.series![0]);
      expect(edited.signature.collections.series![1].shape).toMatchObject({
        label: { show: true, fontSize: true },
      });
      expect(first.collections.series![1].shape).toMatchObject({ label: { color: true } });
      expect(planUpdate(edited.signature, option).plan).toEqual({ notMerge: false });
    });

    it("shares equal shapes across a batch edit and isolates a later exception", () => {
      const series = ["a", "b", "c"].map((id) => ({
        id,
        type: "pie" as const,
        label: { show: true, color: "red" } as { show: boolean; color?: string },
      }));
      const before = buildSignature({ series });
      const original = before.collections.series!;
      expect(original[0].shape).toBe(original[2].shape);

      for (const item of series) delete item.label.color;
      const batch = planUpdate(before, { series });
      const edited = batch.signature.collections.series!;
      expect(batch.plan).toEqual({ notMerge: true });
      expect(edited[0].shape).toBe(edited[2].shape);
      expect(original[1].shape).toMatchObject({ label: { color: true } });

      series[1].label.color = "blue";
      const unique = planUpdate(batch.signature, { series });
      expect(unique.plan).toEqual({ notMerge: false });
      const items = unique.signature.collections.series!;
      expect(items[1].shape).toMatchObject({ label: { color: true } });
      expect(items[0].shape).toEqual(items[2].shape);
      expect(items[2].shape).not.toHaveProperty("label.color");
      delete series[1].label.color;
      expect(planUpdate(unique.signature, { series }).plan).toEqual({ notMerge: true });
    });

    it("reads reactive ref values even when enumerating the raw object's keys", () => {
      const label = ref<{ color?: string }>({ color: "red" });
      const option = reactive({ series: { id: "line", type: "line" as const, label } });
      const before = buildSignature(option);
      label.value = {};
      expect(planUpdate(before, option).plan).toEqual({ notMerge: true });
    });

    it("keeps additions across a change of length and a later explicit undefined", () => {
      const a = { id: "a", type: "pie" as const, label: { show: true } };
      const b = { id: "b", type: "pie" as const };
      const prev = buildSignature({ series: [a] });
      const appended = planUpdate(prev, { series: [a, b] });
      expect(appended.plan).toEqual({ notMerge: false });
      expect(appended.signature.collections.series![0]).toBe(prev.collections.series![0]);
      const removed = planUpdate(appended.signature, { series: [{ ...a, label: undefined }, b] });
      expect(removed.plan).toEqual({ notMerge: true });
      expect(removed.signature.collections.series![0].shape).not.toHaveProperty("label");
    });
    it("collects leaves, objects, and component collections", () => {
      const option: EChartsOption = {
        title: { text: "foo" },
        tooltip: { show: true },
        backgroundColor: linearGradient,
        color: "#000",
        dataset: [{ id: "ds1", source: [] }, { source: [] }],
        series: [{ id: "a", type: "bar" }, { type: "line" }],
      };

      const signature = buildSignature(option);

      expect(Object.keys(signature.settings)).toEqual(["backgroundColor", "color"]);
      expect(signature.settings.backgroundColor).toMatchObject({ colorStops: true });
      expect(signature.settings.color).toBe(true);
      expect(signature.collections.dataset).toMatchObject([{ id: "ds1" }, { id: undefined }]);
      expect(signature.collections.series).toMatchObject([{ id: "a" }, { id: undefined }]);
      expect(signature.collections.tooltip).toHaveLength(1);
      expect(signature.settings.title).toBeUndefined();
    });

    it("recognizes graphic element actions", () => {
      const graphic = buildSignature(graphicOption([{ id: "item", $action: "remove" }]));

      expect(graphic.hasAction).toBe(true);
    });

    it("ignores explicit undefined values", () => {
      const option: EChartsOption = {
        animation: undefined,
        backgroundColor: { ...linearGradient, global: undefined },
        color: "#fff",
      };

      const signature = buildSignature(option);

      expect(signature.settings.animation).toBeUndefined();
      expect(signature.settings.color).toBe(true);
      expect(signature.settings.backgroundColor).not.toHaveProperty("global");
    });

    it.each(["__proto__", "constructor", "toString"])(
      "tracks literal legend names such as %s",
      (name) => {
        const base = buildSignature({ legend: { selected: { [name]: false } } });
        expect(planUpdate(base, { legend: { selected: { [name]: true } } }).plan).toEqual({
          notMerge: false,
        });
        expect(planUpdate(base, { legend: { selected: {} } }).plan).toEqual({
          notMerge: false,
          replaceMerge: ["legend"],
        });
      },
    );

    it("does not traverse data arrays inside option containers", () => {
      const item = {};
      Object.defineProperty(item, "expensive", {
        enumerable: true,
        get: () => {
          throw new Error("Nested data was traversed");
        },
      });

      const series = [{ type: "pie" as const, data: [item] }];

      expect(() =>
        buildSignature({
          series,
          options: [{ series }],
          media: [{ option: { series } }],
        }),
      ).not.toThrow();
    });
  });

  describe("planUpdate", () => {
    describe("bootstrap & non-removal changes", () => {
      it("returns neutral plan when previous signature missing", () => {
        const option: EChartsOption = {
          legend: { show: true },
          series: [{ type: "bar", data: [1, 2, 3] }],
        };

        const result = planUpdate(undefined, option);

        expect(result.plan.notMerge).toBe(false);
        expect(result.plan.replaceMerge).toBeUndefined();
      });

      it("keeps merge when a leaf value changes", () => {
        const prev = buildSignature({ backgroundColor: "red", color: "red" });
        const next = planUpdate(prev, { backgroundColor: "blue", color: "blue" });

        expect(next.plan).toEqual({ notMerge: false });
      });

      it("keeps merge when a setting changes between leaf and structured forms", () => {
        const object = buildSignature({
          backgroundColor: linearGradient,
        });
        const leaf = buildSignature({ backgroundColor: "transparent", color: "red" });

        expect(planUpdate(object, { backgroundColor: "transparent" }).plan).toEqual({
          notMerge: false,
        });
        expect(planUpdate(leaf, { backgroundColor: linearGradient, color: ["blue"] }).plan).toEqual(
          { notMerge: false },
        );
      });

      it("keeps merge for nested additions and value replacements", () => {
        const prev = buildSignature({
          title: { text: "before", backgroundColor: linearGradient },
        });
        const next = planUpdate(prev, {
          title: { text: "after", subtext: "new", backgroundColor: "transparent" },
        });

        expect(next.plan).toEqual({ notMerge: false });
      });

      it("keeps merge when new series IDs are added", () => {
        const base: EChartsOption = {
          series: [{ id: "latte", type: "bar", data: [10, 20] }],
        };

        const update: EChartsOption = {
          series: [
            { id: "latte", type: "bar", data: [12, 24] },
            { id: "mocha", type: "bar", data: [14, 28] },
          ],
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan.notMerge).toBe(false);
        expect(result.plan.replaceMerge).toBeUndefined();
      });

      it("keeps merge when the first component collection is added", () => {
        const result = planUpdate(buildSignature({}), {
          series: [{ id: "latte", type: "bar", data: [10, 20] }],
        });

        expect(result.plan).toEqual({ notMerge: false });
      });

      it("keeps merge when anonymous series are appended", () => {
        const prev = buildSignature({ series: [{ type: "bar" }] });
        const result = planUpdate(prev, {
          series: [{ type: "bar" }, { type: "line" }],
        });

        expect(result.plan).toEqual({ notMerge: false });
      });

      it("replaces components when a new ID precedes an anonymous item", () => {
        const anonymous = { type: "pie" as const, data: [1] };
        const base: EChartsOption = { series: [anonymous] };
        const update: EChartsOption = {
          series: [{ id: "identified", type: "pie", data: [2] }, anonymous],
        };
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(plan).toEqual({ notMerge: false, replaceMerge: ["series"] });
        expect(applied.series?.map(({ id }) => id)).toEqual(["identified", undefined]);
      });

      it("rebuilds when new IDs surround existing IDs", () => {
        const base: EChartsOption = {
          series: [
            { id: "b", type: "pie", data: [2] },
            { id: "d", type: "pie", data: [4] },
          ],
        };
        const update: EChartsOption = {
          series: [
            { id: "a", type: "pie", data: [1] },
            { id: "b", type: "pie", data: [2] },
            { id: "c", type: "pie", data: [3] },
            { id: "d", type: "pie", data: [4] },
          ],
        };
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(plan).toEqual({ notMerge: true });
        expect(applied.series?.map(({ id }) => id)).toEqual(["a", "b", "c", "d"]);
      });
    });

    describe("removal detection", () => {
      it("restores a global default when a null setting would be ignored by merge", () => {
        const cleared = { backgroundColor: null } as unknown as EChartsOption;
        const { applied, plan } = applyPlannedUpdate({ backgroundColor: "red" }, cleared);
        expect(plan).toEqual({ notMerge: true });
        expect(applied).not.toHaveProperty("backgroundColor", "red");
      });

      it.each([true, false])("merges explicit aria.enabled = %s without a reset", (enabled) => {
        const { plan, applied } = applyPlannedUpdate({}, { aria: { enabled } });
        expect(plan).toEqual({ notMerge: false });
        expect(applied).toMatchObject({ aria: { enabled } });
      });

      it("keeps a deferred reset through repeated graphic commands until a full snapshot", () => {
        const target = { id: "a", type: "rect" as const, shape: { width: 10, height: 10 } };
        const base = { backgroundColor: "red", graphic: [target] };
        const command: EChartsOption = { graphic: [{ ...target, $action: "merge", x: 50 }] };
        const snapshot = { graphic: [target] };
        const chart = createChart();
        try {
          chart.setOption(base);
          let signature = buildSignature(base);
          for (let i = 0; i < 2; i++) {
            const step = planUpdate(signature, command);
            expect(step.plan).toEqual({ notMerge: false });
            expect(step.signature.hasAction).toBe(true);
            chart.setOption(command, step.plan);
            signature = step.signature;
          }
          expect(chart.getOption().backgroundColor).toBe("red");
          const restore = planUpdate(signature, snapshot);
          expect(restore.plan).toEqual({ notMerge: true });
          chart.setOption(snapshot, restore.plan);
          expect(chart.getOption().backgroundColor).not.toBe("red");
          expect(planUpdate(restore.signature, snapshot).plan).toEqual({ notMerge: false });
        } finally {
          chart.dispose();
        }
      });

      it("preserves an untrusted baseline through a graphic command", () => {
        const command = planUpdate(null, graphicOption([{ id: "x", $action: "remove" }]));
        expect(command.plan).toEqual({ notMerge: false });
        expect(planUpdate(command.signature, {}).plan).toEqual({ notMerge: true });
      });

      it("treats equivalent graphic shorthand and explicit elements as the same tree", () => {
        const rect = { id: "a", type: "rect" as const, shape: { width: 10, height: 10 } };
        const base = { graphic: [rect] };
        const equivalent = { graphic: { elements: [rect] } };
        expect(planUpdate(buildSignature(base), equivalent).plan).toEqual({ notMerge: false });
        const { applied, plan } = applyPlannedUpdate(base, {
          graphic: { type: "circle", id: "a", shape: { r: 5 } },
        });
        expect(plan).toEqual({ notMerge: false, replaceMerge: ["graphic"] });
        expect(applied.graphic?.[0].elements).toMatchObject([{ id: "a", type: "circle" }]);
      });
      it("does not mark replace when an empty component array is removed", () => {
        const base: EChartsOption = {
          series: [] as EChartsOption["series"],
        };
        const update = {
          title: { text: "noop" },
        } as EChartsOption;

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan.notMerge).toBe(false);
        expect(result.plan.replaceMerge).toBeUndefined();
      });

      it.each(["root", ...optionContainers] as const)(
        "restores defaults when an empty setting array is removed from %s",
        (container) => {
          const withEmptyColor: EChartsOption = { color: [] };
          const base =
            container === "root" ? withEmptyColor : wrapOption(container, withEmptyColor);
          const update = container === "root" ? {} : wrapOption(container, {});
          const { applied, plan } = applyPlannedUpdate(base, update);

          expect(plan).toEqual({ notMerge: true });
          expect(applied.color).toEqual(expect.arrayContaining([expect.any(String)]));
        },
      );

      it("forces rebuild when options shrink", () => {
        const prev = buildSignature({ options: [{}, {}] });
        const { plan } = planUpdate(prev, { options: [{}] });
        expect(plan.notMerge).toBe(true);
        expect(plan.replaceMerge).toBeUndefined();
      });

      it("forces rebuild when media entries shrink", () => {
        const prev = buildSignature({ media: [{ option: {} }, { option: {} }] });
        const { plan } = planUpdate(prev, { media: [{ option: {} }] });

        expect(plan.notMerge).toBe(true);
        expect(plan.replaceMerge).toBeUndefined();
      });

      it.each(optionContainers)(
        "removes nested properties from same-length %s entries",
        (container) => {
          const base = wrapOption(container, { title: { text: "Sales", subtext: "stale" } });
          const update = wrapOption(container, { title: { text: "Sales" } });
          const { applied, plan } = applyPlannedUpdate(base, update);

          expect(applied.title?.[0]?.subtext).not.toBe("stale");
          expect(plan).toEqual({ notMerge: true });
          expect(planUpdate(buildSignature(update), base).plan).toEqual({ notMerge: false });
        },
      );

      it.each(optionContainers)("tracks global object fields inside %s", (container) => {
        const base = wrapOption(container, { backgroundColor: linearGradient });
        const update = wrapOption(container, {
          backgroundColor: { ...linearGradient, global: undefined },
        });
        const prev = buildSignature(base);
        expect(planUpdate(prev, base).plan).toEqual({ notMerge: false });
        expect(planUpdate(prev, update).plan).toEqual({ notMerge: true });
      });

      it.each(optionContainers)(
        "removes nested component properties from same-length %s entries",
        (container) => {
          const base = wrapOption(container, {
            series: [
              {
                id: "sales",
                type: "pie",
                data: [1],
                label: { show: true, color: "red" },
              },
            ],
          });
          const update = wrapOption(container, {
            series: [{ id: "sales", type: "pie", data: [1], label: { show: true } }],
          });
          const { applied, plan } = applyPlannedUpdate(base, update);

          expect(applied.series?.[0]?.label?.color).not.toBe("red");
          expect(plan).toEqual({ notMerge: true });
          expect(planUpdate(buildSignature(update), base).plan).toEqual({ notMerge: false });
        },
      );

      it.each(["root", ...optionContainers] as const)(
        "replaces omitted graphic children in %s",
        (container) => {
          const baseOption = graphicOption([{ id: "a" }, { id: "b" }]);
          const updateOption = graphicOption([{ id: "b" }]);
          const base = container === "root" ? baseOption : wrapOption(container, baseOption);
          const update = container === "root" ? updateOption : wrapOption(container, updateOption);

          expect(planUpdate(buildSignature(base), update).plan).toEqual(
            container === "root"
              ? { notMerge: false, replaceMerge: ["graphic"] }
              : { notMerge: true },
          );
        },
      );

      it.each(["root", ...optionContainers] as const)(
        "preserves explicit graphic actions in %s",
        (container) => {
          const baseOption = {
            ...graphicOption([{ id: "a" }, { id: "b" }]),
            color: "red",
          };
          const updateOption = graphicOption([{ id: "a", $action: "remove" }, { id: "b" }]);
          const base = container === "root" ? baseOption : wrapOption(container, baseOption);
          const update = container === "root" ? updateOption : wrapOption(container, updateOption);

          expect(planUpdate(buildSignature(base), update).plan).toEqual({ notMerge: false });
        },
      );

      it.each([false, true])(
        "removes unrelated components while preserving graphic actions (global reset: %s)",
        (reset) => {
          const base: EChartsOption = {
            backgroundColor: reset ? "red" : undefined,
            title: { text: "stale" },
            graphic: {
              elements: [
                { type: "rect", id: "a", shape: { x: 0, y: 0, width: 10, height: 10 } },
                { type: "rect", id: "b", shape: { x: 20, y: 0, width: 10, height: 10 } },
              ],
            },
          };
          const update = {
            graphic: { elements: [{ id: "a", $action: "remove" }] },
          } as EChartsOption;
          const { applied, plan } = applyPlannedUpdate(base, update);

          expect(plan).toEqual({ notMerge: false, replaceMerge: ["title"] });
          expect(applied.title).toEqual([]);
          expect(applied.graphic?.[0]?.elements?.map(({ id }) => id)).toEqual(["b"]);
        },
      );

      it.each(["root", ...optionContainers] as const)(
        "replaces graphic types without relying on property removal in %s",
        (container) => {
          const baseOption: EChartsOption = {
            graphic: { elements: [{ id: "marker", type: "rect", style: { fill: "red" } }] },
          };
          const updateOption: EChartsOption = {
            graphic: { elements: [{ id: "marker", type: "circle", style: { fill: "blue" } }] },
          };
          const base = container === "root" ? baseOption : wrapOption(container, baseOption);
          const update = container === "root" ? updateOption : wrapOption(container, updateOption);
          const { applied } = applyPlannedUpdate(base, update);

          expect(applied.graphic?.[0]?.elements).toMatchObject([
            { id: "marker", type: "circle", style: { fill: "blue" } },
          ]);
        },
      );

      it.each(["root", ...optionContainers] as const)(
        "reparents flat graphic elements in %s",
        (container) => {
          const option = (parentId: string): EChartsOption => ({
            graphic: {
              elements: [
                { id: "a", type: "group" },
                { id: "b", type: "group" },
                { id: "marker", type: "rect", parentId, shape: { width: 10, height: 10 } },
              ],
            },
          });
          const base = container === "root" ? option("a") : wrapOption(container, option("a"));
          const update = container === "root" ? option("b") : wrapOption(container, option("b"));
          const { applied, plan } = applyPlannedUpdate(base, update);

          expect(plan).toEqual(
            container === "root"
              ? { notMerge: false, replaceMerge: ["graphic"] }
              : { notMerge: true },
          );
          expect(applied.graphic?.[0]?.elements).toEqual(
            expect.arrayContaining([expect.objectContaining({ id: "marker", parentId: "b" })]),
          );
        },
      );

      it("keeps graphic parent identity stable across number and string forms", () => {
        const option = (parentId: string | number): EChartsOption => ({
          graphic: {
            elements: [
              { id: "7", type: "group" },
              { id: "marker", type: "rect", parentId, shape: { width: 10, height: 10 } },
            ],
          },
        });
        const { applied, plan } = applyPlannedUpdate(option(7), option("7"));

        expect(plan).toEqual({ notMerge: false });
        expect(applied.graphic?.[0]?.elements).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: "marker", parentId: "7" })]),
        );
      });

      it.each(optionContainers)("rebuilds reordered components in %s", (container) => {
        const series = [
          { id: "a", type: "pie", data: [1] },
          { id: "b", type: "pie", data: [2] },
        ] satisfies NonNullable<EChartsOption["series"]>;
        const base = wrapOption(container, { series });
        const update = wrapOption(container, { series: [series[1], series[0]] });
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(plan).toEqual({ notMerge: true });
        expect(applied.series?.map(({ id }) => id)).toEqual(["b", "a"]);
      });

      it.each([
        ["leaf", { color: "red" }],
        ["object", { backgroundColor: linearGradient }],
      ] as const)("forces rebuild when a %s setting disappears", (_, setting) => {
        const prev = buildSignature({ ...setting, title: { text: "foo" } });
        const { plan } = planUpdate(prev, { title: { text: "foo" } });
        expect(plan.notMerge).toBe(true);
        expect(plan.replaceMerge).toBeUndefined();
      });

      it("removes planned object and array options from the ECharts model", () => {
        const title: EChartsOption = { title: { text: "before" } };
        const series: EChartsOption = { series: [{ type: "pie", data: [1] }] };
        const empty: EChartsOption = {};
        const chart = createChart();

        try {
          chart.setOption(title);
          chart.setOption(empty, planUpdate(buildSignature(title), empty).plan);
          expect(chart.getOption().title).toEqual([]);

          chart.setOption(series, { notMerge: true });
          chart.setOption(empty, planUpdate(buildSignature(series), empty).plan);
          expect(chart.getOption().series).toEqual([]);
        } finally {
          chart.dispose();
        }
      });

      it("preserves unrelated interaction state when removing an object component", () => {
        const base: EChartsOption = {
          title: { text: "before" },
          legend: { data: ["A", "B"] },
          series: [
            { name: "A", type: "pie", data: [1] },
            { name: "B", type: "pie", data: [2] },
          ],
        };
        const update: EChartsOption = {
          legend: { data: ["A", "B"] },
          series: [
            { name: "A", type: "pie", data: [1] },
            { name: "B", type: "pie", data: [2] },
          ],
        };
        const chart = createChart();

        try {
          chart.setOption(base);
          chart.dispatchAction({ type: "legendUnSelect", name: "B" });

          const plan = planUpdate(buildSignature(base), update).plan;
          chart.setOption(update, plan);
          const applied = chart.getOption() as AppliedOption;

          expect(plan).toEqual({ notMerge: false, replaceMerge: ["title"] });
          expect(applied.title).toEqual([]);
          expect(applied.legend?.[0]?.selected?.B).toBe(false);
        } finally {
          chart.dispose();
        }
      });

      it("preserves legend state when replacing anonymous series for property removal", () => {
        const base: EChartsOption = {
          legend: { data: ["A", "B"] },
          series: [
            {
              name: "A",
              type: "pie",
              data: [1],
              label: { show: true, color: "red" },
            },
            { name: "B", type: "pie", data: [2] },
          ],
        };
        const update: EChartsOption = {
          legend: { data: ["A", "B"] },
          series: [
            { name: "A", type: "pie", data: [1], label: { show: true } },
            { name: "B", type: "pie", data: [2] },
          ],
        };
        const chart = createChart();

        try {
          chart.setOption(base);
          chart.dispatchAction({ type: "legendUnSelect", name: "B" });

          const plan = planUpdate(buildSignature(base), update).plan;
          chart.setOption(update, plan);
          const applied = chart.getOption() as AppliedOption;

          expect(plan).toEqual({ notMerge: false, replaceMerge: ["series"] });
          expect(applied.series?.[0]?.label?.color).toBeUndefined();
          expect(applied.legend?.[0]?.selected?.B).toBe(false);
        } finally {
          chart.dispose();
        }
      });

      it("rebuilds when removing an ID would leave a leading hole", () => {
        const base: EChartsOption = {
          series: [
            { id: "a", type: "pie", data: [1] },
            { id: "b", type: "pie", data: [2] },
          ],
        };
        const update: EChartsOption = {
          series: [{ id: "b", type: "pie", data: [2] }],
        };
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(plan).toEqual({ notMerge: true });
        expect(applied.series?.map(({ id }) => id)).toEqual(["b"]);
      });

      it("adds replaceMerge when an id changes without shrinking", () => {
        const prev = buildSignature({ series: [{ id: "a" }, { id: "b" }] });
        const next = planUpdate(prev, { series: [{ id: "a" }, { id: "c" }] });

        expect(next.plan.replaceMerge).toEqual(["series"]);
        expect(next.plan.notMerge).toBe(false);
      });

      it.each(["root", ...optionContainers] as const)(
        "replaces a singleton component when its id changes in %s",
        (container) => {
          const baseOption: EChartsOption = {
            series: { id: "a", type: "pie", data: [1] },
          };
          const updateOption: EChartsOption = {
            series: { id: "b", type: "pie", data: [2] },
          };
          const base = container === "root" ? baseOption : wrapOption(container, baseOption);
          const update = container === "root" ? updateOption : wrapOption(container, updateOption);
          const { applied, plan } = applyPlannedUpdate(base, update);

          expect(plan).toEqual(
            container === "root"
              ? { notMerge: false, replaceMerge: ["series"] }
              : { notMerge: true },
          );
          expect(applied.series?.map(({ id }) => id)).toEqual(["b"]);
        },
      );

      it("adds replaceMerge when anonymous count shrinks", () => {
        const prev = buildSignature({ series: [{}, {}] });
        const next = planUpdate(prev, { series: [{}] });

        expect(next.plan.replaceMerge).toEqual(["series"]);
        expect(next.plan.notMerge).toBe(false);
      });

      it("rebuilds when adding colors so default entries do not survive", () => {
        const update: EChartsOption = { color: ["red", "blue"] };
        const { applied, plan } = applyPlannedUpdate({}, update);

        expect(plan).toEqual({ notMerge: true });
        expect(applied.color).toEqual(["red", "blue"]);
      });

      it("rebuilds when aria is first added so ECharts enables it", () => {
        const update: EChartsOption = { aria: { decal: { show: true } } };
        const { applied, plan } = applyPlannedUpdate({}, update);

        expect(plan).toEqual({ notMerge: true });
        expect((applied as { aria?: unknown }).aria).toMatchObject({
          enabled: true,
          decal: { show: true },
          label: { enabled: true },
        });
      });

      it("rebuilds for destructive global array changes", () => {
        const base: EChartsOption = { color: ["red", "blue"] };
        const update: EChartsOption = { color: ["red"] };
        const result = planUpdate(buildSignature(base), update);
        const chart = createChart();

        try {
          chart.setOption(base);
          expect(() => chart.setOption(update, result.plan)).not.toThrow();
          expect(chart.getOption().color).toEqual(["red"]);
        } finally {
          chart.dispose();
        }

        expect(result.plan).toEqual({ notMerge: true });
      });

      it("removes nested properties from object options", () => {
        const base: EChartsOption = { title: { text: "Coffee", subtext: "Daily sales" } };
        const update: EChartsOption = { title: { text: "Coffee" } };
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(applied.title?.[0]?.subtext).not.toBe("Daily sales");
        expect(plan).toEqual({ notMerge: false, replaceMerge: ["title"] });
      });

      it("removes nested properties from identified and named items together", () => {
        const base: EChartsOption = {
          series: [
            { name: "named", type: "pie", data: [1], label: { color: "red" } },
            { id: "identified", type: "pie", data: [2], label: { color: "blue" } },
          ],
        };
        const update: EChartsOption = {
          series: [
            { name: "named", type: "pie", data: [1], label: {} },
            { id: "identified", type: "pie", data: [2], label: {} },
          ],
        };
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(plan).toEqual({ notMerge: true });
        expect(applied.series?.map(({ label }) => label?.color)).toEqual([undefined, undefined]);
      });

      it("rebuilds when an ID moves around anonymous items", () => {
        const base: EChartsOption = {
          series: [
            { type: "pie", data: [1] },
            { id: "named", type: "pie", data: [2] },
            { type: "pie", data: [3], label: { color: "red" } },
          ],
        };
        const update: EChartsOption = {
          series: [
            { id: "named", type: "pie", data: [2] },
            { type: "pie", data: [1] },
            { type: "pie", data: [3], label: {} },
          ],
        };
        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(plan).toEqual({ notMerge: true });
        expect(applied.series?.map(({ id }) => id)).toEqual(["named", undefined, undefined]);
      });

      it("replaces reordered named components before clearing nested properties", () => {
        const base: EChartsOption = {
          series: [
            {
              name: "latte",
              type: "pie",
              data: [1],
              label: { show: true, color: "red" },
            },
            { name: "mocha", type: "pie", data: [2], label: { show: true } },
          ],
        };
        const update: EChartsOption = {
          series: [
            {
              name: "mocha",
              type: "pie",
              data: [2],
              label: { show: true, color: "brown" },
            },
            { name: "latte", type: "pie", data: [1], label: { show: true } },
          ],
        };

        const { applied, plan } = applyPlannedUpdate(base, update);
        const seriesByName = Object.fromEntries(
          (applied.series ?? []).map((series) => [series.name, series]),
        );

        expect(plan).toEqual({ notMerge: false, replaceMerge: ["series"] });
        expect(applied.series?.map(({ name }) => name)).toEqual(["mocha", "latte"]);
        expect(seriesByName.latte.label?.color).toBeUndefined();
        expect(seriesByName.mocha.label?.color).toBe("brown");
      });
    });

    describe("real data scenarios", () => {
      it("combines object removal with a series replacement", () => {
        const base: EChartsOption = {
          legend: { show: true },
          dataset: [
            {
              id: "sales",
              source: [
                ["product", "2015", "2016"],
                ["Matcha Latte", 43.3, 85.8],
              ],
            },
          ],
          series: [
            { id: "2015", type: "bar", datasetId: "sales" },
            { id: "2016", type: "bar", datasetId: "sales" },
          ],
        };

        const update: EChartsOption = {
          dataset: [
            {
              id: "sales",
              source: [
                ["product", "2015"],
                ["Matcha Latte", 55.1],
              ],
            },
          ],
          series: [{ id: "2015", type: "bar", datasetId: "sales" }],
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan).toEqual({
          notMerge: false,
          replaceMerge: ["legend", "series"],
        });
      });

      it("clears dataset when removed entirely", () => {
        const base: EChartsOption = {
          dataset: [
            {
              id: "sales",
              source: [
                ["product", "value"],
                ["Latte", 30],
              ],
            },
          ],
          series: [{ id: "sales-series", type: "pie", datasetId: "sales" }],
        };

        const update: EChartsOption = {
          series: [{ id: "sales-series", type: "pie", data: [35] }],
        };

        const { applied, plan } = applyPlannedUpdate(base, update);

        expect(applied.dataset).toBeUndefined();
        expect(applied.series?.[0]?.datasetId).toBeUndefined();
        expect(plan).toEqual({ notMerge: true });
      });

      it("tracks multiple array shrink operations", () => {
        const base: EChartsOption = {
          legend: { show: true },
          dataset: [
            {
              id: "2015",
              source: [
                ["Latte", 30],
                ["Mocha", 24],
              ],
            },
            {
              id: "2016",
              source: [
                ["Latte", 40],
                ["Mocha", 35],
              ],
            },
          ],
          series: [
            { id: "latte", type: "bar", datasetId: "2015" },
            { id: "mocha", type: "bar", datasetId: "2016" },
          ],
        };

        const update: EChartsOption = {
          series: [{ id: "latte", type: "bar", datasetId: "2015" }],
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan).toEqual({
          notMerge: false,
          replaceMerge: ["dataset", "legend", "series"],
        });
      });

      it("handles single-object series shape without array replacement planning", () => {
        const base: EChartsOption = {
          series: {
            type: "line",
            data: [1, 2, 3],
          },
        };

        const update: EChartsOption = {
          series: {
            type: "line",
            data: [2, 3, 4],
          },
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan.notMerge).toBe(false);
        expect(result.plan.replaceMerge).toBeUndefined();
      });

      it("replaces series when its shape changes from an object to an array", () => {
        const base: EChartsOption = {
          series: {
            type: "bar",
            data: [10, 20],
          },
        };

        const update: EChartsOption = {
          series: [{ id: "latte", type: "bar", data: [12, 24] }],
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan.notMerge).toBe(false);
        expect(result.plan.replaceMerge).toEqual(["series"]);
      });

      it("replaces series when its shape changes from an array to an object", () => {
        const base: EChartsOption = {
          series: [
            { id: "latte", type: "bar", data: [10, 20] },
            { id: "mocha", type: "line", data: [15, 25] },
          ],
        };

        const update: EChartsOption = {
          series: {
            id: "latte",
            type: "bar",
            data: [12, 24],
          },
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan.notMerge).toBe(false);
        expect(result.plan.replaceMerge).toEqual(["series"]);
      });

      it("prioritizes notMerge when leaf removal happens with array shrink", () => {
        const base: EChartsOption = {
          color: "#000",
          series: [
            { id: "a", type: "line", data: [1] },
            { id: "b", type: "line", data: [2] },
          ],
        };

        const update: EChartsOption = {
          series: [{ id: "a", type: "line", data: [3] }],
        };

        const result = planUpdate(buildSignature(base), update);

        expect(result.plan.notMerge).toBe(true);
        expect(result.plan.replaceMerge).toBeUndefined();
      });
    });
  });
});
