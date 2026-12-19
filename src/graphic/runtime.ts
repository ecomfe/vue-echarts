import type { Ref, Slots, VNodeChild } from "vue";

import type { EChartsType, Option } from "../types";

export type GraphicContext = {
  slots: Slots;
  manualUpdate: Ref<boolean>;
  requestUpdate: () => void;
};

export type GraphicSubmission = {
  graphic?: Option["graphic"];
  replace: boolean;
  commit: (lazyChart?: EChartsType) => void;
};

type GraphicRuntime = {
  cancelPendingFlush: () => void;
  prepare: (reset: boolean, overridesSource: boolean) => GraphicSubmission | undefined;
  render: () => VNodeChild;
};

let runtimeFactory: ((context: GraphicContext) => GraphicRuntime) | null = null;

export function registerRuntime(factory: (context: GraphicContext) => GraphicRuntime): void {
  runtimeFactory = factory;
}

export function useRuntime(context: GraphicContext): GraphicRuntime | null {
  return runtimeFactory ? runtimeFactory(context) : null;
}
