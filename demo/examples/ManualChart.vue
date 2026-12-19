<script setup lang="ts">
import { use, registerMap } from "echarts/core";
import { LinesChart } from "echarts/charts";
import { GeoComponent, TitleComponent, TooltipComponent } from "echarts/components";
import { shallowRef } from "vue";
import type { LoadingOptions, Option } from "../../src/types";
import VChart from "../../src/ECharts";
import VExample from "./Example.vue";
import { DEMO_TEXT_STYLE } from "../constants";
import { isGeoJSONSource } from "../utils/geo";

use([LinesChart, GeoComponent, TitleComponent, TooltipComponent]);

type ChartInstance = InstanceType<typeof VChart>;

interface FlightDataset {
  airports: Array<[string, string, string, number, number | null]>;
  routes: Array<[number, number, number, number]>;
}

function isFlightDataset(value: unknown): value is FlightDataset {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as Record<string, unknown>).airports) &&
    Array.isArray((value as Record<string, unknown>).routes)
  );
}

const chart = shallowRef<ChartInstance | null>(null);
const loading = shallowRef(false);
let flightOption: Option | undefined;

const loadingOptions: LoadingOptions = {
  text: "",
  color: "#c23531",
  textColor: "rgba(255, 255, 255, 0.5)",
  maskColor: "#003",
  zlevel: 0,
};

async function load(): Promise<Option> {
  loading.value = true;
  try {
    const [{ default: data }, { default: worldMap }] = await Promise.all([
      import("../data/flight.json"),
      import("../data/world.json"),
    ]);

    if (!isFlightDataset(data)) {
      throw new Error("Invalid flight dataset");
    }

    if (isGeoJSONSource(worldMap)) {
      registerMap("world", worldMap);
    }

    return createFlightOption(data);
  } finally {
    loading.value = false;
  }
}

function createFlightOption({ airports, routes }: FlightDataset): Option {
  // Each flat Lines record contains the point count followed by two lon/lat pairs.
  const coords = new Float64Array(routes.length * 5);
  const visibleRoutes: FlightDataset["routes"] = [];
  let offset = 0;
  for (const route of routes) {
    const from = airports[route[1]];
    const to = airports[route[2]];
    // A typed array would silently convert a missing latitude to zero.
    if (from[4] == null || to[4] == null) continue;
    visibleRoutes.push(route);
    coords[offset++] = 2;
    coords[offset++] = from[3];
    coords[offset++] = from[4];
    coords[offset++] = to[3];
    coords[offset++] = to[4];
  }

  return {
    textStyle: { ...DEMO_TEXT_STYLE },
    title: {
      text: "World Flights",
      top: "5%",
      left: "center",
      textStyle: {
        color: "#eee",
      },
    },
    tooltip: {
      formatter({ dataIndex }: { dataIndex: number }) {
        const route = visibleRoutes[dataIndex];
        const fromName = airports[route[1]][1];
        const toName = airports[route[2]][1];
        return `${fromName} > ${toName}`;
      },
    },
    geo: {
      map: "world",
      top: "15%",
      right: "5%",
      bottom: "5%",
      left: "5%",
      silent: true,
      itemStyle: {
        borderColor: "#003",
        color: "#005",
      },
    },
    series: [
      {
        type: "lines",
        coordinateSystem: "geo",
        dimensions: ["value"],
        data: coords.subarray(0, offset),
        lineStyle: {
          opacity: 0.05,
          width: 0.5,
          curveness: 0.3,
        },
        blendMode: "lighter",
      },
    ],
  };
}

async function render(): Promise<void> {
  flightOption ??= await load();
  // A merged Lines model offsets flat coordinates by its previous buffer length.
  chart.value?.setOption(flightOption, { replaceMerge: "series" });
}
</script>

<template>
  <VExample id="manual" title="Manual updates">
    <VChart
      ref="chart"
      autoresize
      :loading="loading"
      :loading-options="loadingOptions"
      style="background-color: #003"
      manual-update
    />
    <template #extra>
      <p>You may use the <code>manual-update</code> prop for performance critical use cases.</p>
      <p class="actions">
        <button type="button" :disabled="loading" :aria-busy="loading" @click="render">
          {{ loading ? "Loading…" : "Load" }}
        </button>
      </p>
    </template>
  </VExample>
</template>
