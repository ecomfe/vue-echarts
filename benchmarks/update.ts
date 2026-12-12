import { createApp, h, nextTick, reactive, version as vue } from "vue";
import { getInstanceByDom, use, version as echarts } from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import ECharts from "../src/ECharts";

use([LineChart, GridComponent, CanvasRenderer]);

const ROUNDS = 5;
const UPDATES = 10;

function median(values: number[]): number {
  return Number(values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
}

function mountLine(points: number, pairs: boolean) {
  const data = reactive(Array.from({ length: points }, (_, i) => (pairs ? [i, i % 100] : i % 100)));
  const option = {
    animation: false,
    xAxis: { type: pairs ? "value" : "category" },
    yAxis: {},
    series: [{ type: "line", showSymbol: false, data }],
  };
  const host = document.body.appendChild(document.createElement("div"));
  const app = createApp({
    render: () => h(ECharts, { option, autoresize: true, style: "width: 800px; height: 400px" }),
  });
  app.mount(host);
  const chart = getInstanceByDom(host.querySelector<HTMLElement>(".echarts-host")!)!;
  return {
    data,
    chart,
    unmount() {
      app.unmount();
      host.remove();
    },
  };
}

async function measure(points: number, pairs: boolean) {
  const { chart, data, unmount } = mountLine(points, pairs);
  const samples = [];
  try {
    let initialResizes = 0;
    const resize = chart.resize;
    chart.resize = (...args) => {
      initialResizes++;
      resize(...args);
    };
    await nextTick();
    let nativeMs = 0;
    let calls = 0;
    chart.setOption = new Proxy(chart.setOption, {
      apply(target, receiver, args) {
        calls++;
        const start = performance.now();
        const result = Reflect.apply(target, receiver, args);
        nativeMs += performance.now() - start;
        return result;
      },
    });
    // Discard the first round. Each tick changes one data point in place.
    for (let round = 0; round <= ROUNDS; round++) {
      calls = nativeMs = 0;
      const start = performance.now();
      for (let i = 0; i < UPDATES; i++) {
        const point = data[i];
        if (Array.isArray(point)) point[1]++;
        else data[i] = point + 1;
        await nextTick();
      }
      const totalMs = performance.now() - start;
      if (calls !== UPDATES) throw new Error("Expected one submission per tick.");
      if (round) samples.push({ totalMs, nativeMs });
    }
    const first = (chart.getOption().series as { data: (number | number[])[] }[])[0].data[0];
    if ((Array.isArray(first) ? first[1] : first) !== ROUNDS + 1) {
      throw new Error("The native chart missed a data update.");
    }
    return {
      points,
      pairs,
      initialResizes,
      totalMs: median(samples.map((sample) => sample.totalMs)),
      nativeMs: median(samples.map((sample) => sample.nativeMs)),
      wrapperMs: median(samples.map((sample) => sample.totalMs - sample.nativeMs)),
    };
  } finally {
    unmount();
  }
}

type ReadHeap = () => Promise<number>;

async function measureHeap(readHeap: ReadHeap) {
  const points = 20000;
  const charts = 5;
  async function sample() {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return readHeap();
  }
  async function mount() {
    const { chart, data, unmount } = mountLine(points, false);
    await nextTick();
    data[0] = 999;
    await nextTick();
    if ((chart.getOption().series as { data: number[] }[])[0].data[0] !== 999) {
      throw new Error("The native chart missed a data update.");
    }
    return unmount;
  }
  // Warm the renderer first. Keep forced GC separate from all timing runs.
  const warmup = await mount();
  warmup();
  const beforeBytes = await sample();
  const cleanups = [];
  for (let i = 0; i < charts; i++) cleanups.push(await mount());
  const mountedBytes = await sample();
  cleanups.splice(0).forEach((dispose) => dispose());
  const unmountedBytes = await sample();
  return { charts, points, beforeBytes, mountedBytes, unmountedBytes };
}

export async function run({ readHeap }: { readHeap?: ReadHeap } = {}) {
  if (readHeap) return { vue, echarts, heap: await measureHeap(readHeap) };
  const results = [
    await measure(100, false),
    await measure(20000, false),
    await measure(10000, true),
  ];
  return { vue, echarts, rounds: ROUNDS, updatesPerRound: UPDATES, results };
}
