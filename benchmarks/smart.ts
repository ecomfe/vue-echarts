import { reactive, version as vue } from "vue";
import { use, version as echarts } from "echarts/core";
import { LineChart } from "echarts/charts";
import { GraphicComponent } from "echarts/components";
import { planUpdate } from "../src/update";
import type { Option } from "../src/types";

use([LineChart, GraphicComponent]);

function measure(name: string, first: Option, second: Option, iterations: number, reset = false) {
  const options = [first, second];
  const initial = planUpdate(undefined, first).signature;
  let previous = initial;
  const times = [];
  for (let round = 0; round < 7; round++) {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      // Repeat the destructive edit from the same baseline. Alternate the two
      // value snapshots for stable updates to exercise reuse across submissions.
      const { signature, plan } = reset
        ? planUpdate(initial, second)
        : planUpdate(previous, options[(i + 1) % 2]);
      if (plan.notMerge !== reset || plan.replaceMerge) {
        throw new Error(`Unexpected update plan in ${name}`);
      }
      previous = signature;
    }
    if (round >= 2) times.push(((performance.now() - start) * 1000) / iterations);
  }
  return {
    name,
    iterations,
    microsecondsPerPlan: Number(times.sort((a, b) => a - b)[2].toFixed(2)),
  };
}

function series(count: number, value: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: "line-" + i,
    name: "line " + i,
    type: "line",
    data: [value, i],
    label: { show: true, color: "red" },
  }));
}

export function run() {
  const results = [];
  for (const count of [1, 100, 2000]) {
    const a = { series: series(count, 1) };
    const b = { series: series(count, 2) };
    const n = Math.ceil(60000 / count);
    results.push(measure(`series-${count}`, a, b, n));
    results.push(measure(`reactive-${count}`, reactive(a), reactive(b), n / 2));
  }
  const original = series(2000, 1);
  const reversed = [...original].reverse();
  const withoutColor = original.map((item) => ({ ...item, label: { show: true } }));
  results.push(measure("reverse-ids", { series: original }, { series: reversed }, 30, true));
  results.push(measure("remove-color", { series: original }, { series: withoutColor }, 30, true));
  const graphic = (x: number) => ({
    graphic: {
      elements: Array.from({ length: 1000 }, (_, i) => ({
        id: "rect-" + i,
        type: "rect",
        shape: { x, y: i, width: 10, height: 20 },
        style: { fill: "red" },
      })),
    },
  });
  results.push(measure("graphic-1000", graphic(0), graphic(1), 50));
  return { vue, echarts, results };
}
