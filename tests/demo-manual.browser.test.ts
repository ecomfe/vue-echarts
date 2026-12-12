import { expect, it, vi } from "vitest";
import { getInstanceByDom, use } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";

import { render } from "./helpers/testing";
import ManualChart from "../demo/examples/ManualChart.vue";

use([CanvasRenderer]);

vi.mock("../demo/data/flight.json", async () => {
  await new Promise((resolve) => setTimeout(resolve, 100));
  return {
    default: {
      airports: [
        ["A", "London", "UK", 0, 51],
        ["B", "Missing", "", 10, null],
        ["C", "Paris", "France", 2, 49],
      ],
      routes: [
        [1, 0, 1],
        [2, 0, 2],
      ],
    },
  };
});

it("reports progress and draws valid flights with matching tooltips on each load", async () => {
  await render(ManualChart);
  const button = document.querySelector<HTMLButtonElement>("button");
  if (!button) {
    throw new Error("Expected a load button.");
  }

  expect(button.textContent?.trim()).toBe("Load");
  expect(button.getAttribute("aria-busy")).toBe("false");

  button.click();

  await vi.waitFor(() => {
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.textContent?.trim()).toBe("Loading…");
  });

  await vi.waitFor(() => {
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-busy")).toBe("false");
    expect(button.textContent?.trim()).toBe("Load");
  }, 5000);

  const chart = getInstanceByDom(document.querySelector<HTMLElement>(".echarts-host")!)!;
  function checkFlight() {
    const lines = chart
      .getZr()
      .storage.getDisplayList()
      .filter((element) => element.type === "ec-line");
    const [x1, y1] = chart.convertToPixel({ geoIndex: 0 }, [0, 51]);
    const [x2, y2] = chart.convertToPixel({ geoIndex: 0 }, [2, 49]);
    expect(lines).toMatchObject([{ shape: { x1, y1, x2, y2 } }]);
    const [tooltip] = chart.getOption().tooltip as {
      formatter: (params: { dataIndex: number }) => string;
    }[];
    expect(tooltip.formatter({ dataIndex: 0 })).toBe("London > Paris");
  }
  checkFlight();
  const submit = vi.spyOn(chart, "setOption");
  button.click();
  expect(submit).toHaveBeenCalledOnce();
  checkFlight();
});
