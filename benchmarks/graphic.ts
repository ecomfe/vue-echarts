import { createApp, defineComponent, h, nextTick, ref, version as vueVersion } from "vue";
import { getInstanceByDom, use, version as echartsVersion } from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import ECharts from "../src/ECharts";
import { GRect } from "../src/graphic";

use([LineChart, GridComponent, CanvasRenderer]);

const ROUNDS = 5;

function median(values: number[]): number {
  return Number([...values].sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2));
}

async function measure(count: number, dense: boolean) {
  const updates = dense ? 4 : 20;
  const offsets = Array.from({ length: count }, () => ref(0));
  function move() {
    if (dense) {
      for (const offset of offsets) offset.value++;
    } else {
      offsets[0].value++;
    }
  }
  const Marker = defineComponent({
    props: { index: { type: Number, required: true } },
    setup: (props) => () =>
      h(GRect, {
        id: `rect-${props.index}`,
        name: `rect-${props.index}`,
        x: (props.index % 20) * 10 + offsets[props.index].value,
        y: Math.floor(props.index / 20) * 10,
        width: 8,
        height: 8,
        fill: "#5470c6",
      }),
  });
  const option = {
    animation: false,
    xAxis: { type: "category" },
    yAxis: {},
    series: [{ type: "line", data: Array.from({ length: 2000 }, (_, index) => index % 100) }],
  };
  const host = document.body.appendChild(document.createElement("div"));
  const app = createApp({
    render: () =>
      h(
        ECharts,
        { option, style: "width: 800px; height: 600px" },
        {
          graphic: () => offsets.map((_, index) => h(Marker, { key: index, index })),
        },
      ),
  });
  const originalWalker = document.createTreeWalker;
  let scans = 0;
  let calls = 0;
  let nativeMs = 0;
  let elements = 0;
  let lastPayload: unknown;
  const samples = [];
  try {
    app.mount(host);
    await nextTick();
    const chart = getInstanceByDom(host.querySelector<HTMLElement>(".echarts-host")!)!;
    const sibling = () =>
      chart
        .getZr()
        .storage.getDisplayList()
        .find((el) => el.name === "rect-1");
    const originalSibling = sibling();
    if (!originalSibling) throw new Error("Expected a second graphic element.");
    chart.setOption = new Proxy(chart.setOption, {
      apply(target, receiver, args) {
        calls++;
        elements += args[0].graphic?.elements?.length ?? 0;
        lastPayload = args[0];
        const start = performance.now();
        const result = Reflect.apply(target, receiver, args);
        nativeMs += performance.now() - start;
        return result;
      },
    });
    document.createTreeWalker = new Proxy(originalWalker, {
      apply(target, receiver, args) {
        scans++;
        return Reflect.apply(target, receiver, args);
      },
    });
    for (let index = 0; index < 5; index++) {
      move();
      await nextTick();
    }
    for (let round = 0; round < ROUNDS; round++) {
      scans = calls = nativeMs = elements = 0;
      const start = performance.now();
      for (let index = 0; index < updates; index++) {
        move();
        await nextTick();
      }
      const totalMs = performance.now() - start;
      const bytes = new TextEncoder().encode(JSON.stringify(lastPayload)).length;
      samples.push({ totalMs, nativeMs, scans, elements, bytes });
      if (sibling() !== originalSibling) throw new Error("A graphic element was replaced.");
      const markers = chart
        .getZr()
        .storage.getDisplayList()
        .filter((el) => el.name?.startsWith("rect-"));
      if (
        markers.length !== count ||
        markers.some((el) => {
          const index = Number(el.name.slice(5));
          return (
            !("shape" in el) ||
            (el.shape as { x: number }).x !== (index % 20) * 10 + offsets[index].value
          );
        })
      )
        throw new Error("The native chart missed a graphic update.");
      if (calls !== updates || elements !== updates * (dense ? count : 1))
        throw new Error("Unexpected number of submissions or graphic elements.");
    }
    return {
      nodes: count,
      updatesPerRound: updates,
      rounds: ROUNDS,
      totalMs: median(samples.map((sample) => sample.totalMs)),
      nativeMs: median(samples.map((sample) => sample.nativeMs)),
      scansPerUpdate: median(samples.map((sample) => sample.scans / updates)),
      elementsPerUpdate: median(samples.map((sample) => sample.elements / updates)),
      lastPayloadBytes: median(samples.map((sample) => sample.bytes)),
    };
  } finally {
    document.createTreeWalker = originalWalker;
    app.unmount();
    host.remove();
  }
}

export async function run({ dense = false } = {}) {
  const results = [];
  for (const count of [100, 500, 2000]) results.push(await measure(count, dense));
  return { vue: vueVersion, echarts: echartsVersion, dense, results };
}
