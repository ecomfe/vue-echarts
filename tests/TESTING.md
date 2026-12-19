# Testing

We run Vitest in three projects:

- **browser** (Playwright + `vitest-browser-vue`) for DOM/custom element coverage.
- **node** for pure logic tests.
- **browser-min** reuses the library browser tests with exact Vue 3.3.0 and ECharts 6.0.0 runtimes. A version assertion verifies that the aliases are active. Demo tests use the current dependencies only.

- Global setup:
  - Browser: `tests/setup.browser.ts` (resets DOM after each test).
  - Node: `tests/setup.node.ts`.
- Prefer shared helpers under `tests/helpers/` to avoid duplicated setup.
- Test public behavior at the boundary that owns it; avoid repeating it through neighboring internals.
- For generated APIs, test the shared behavior and complete method set; leave individual signatures to type tests.
- Use coverage reports to find gaps, not as a percentage target; prioritize supported behavior and regression risk.
- Keep tests deterministic: silence console noise and flush updates/animation frames with provided helpers.

## Run locally

- Install dependencies: `pnpm install`
- Install Chromium: `pnpm test:setup`
- Test file naming:
  - Browser tests: `*.browser.test.ts`
  - Node tests: `*.node.test.ts`

- Run all tests (browser + node): `pnpm test`
- Coverage (Istanbul): `pnpm test:coverage`
  - HTML report: `coverage/index.html`
  - LCOV: `coverage/lcov.info`
- Build and validate emitted declarations against the minimum supported Vue 3.3 and ECharts 6.0 types: `pnpm build`
- Run a single project:
  - Browser only: `pnpm test:browser`
  - Node only: `pnpm test:node`
  - Minimum supported runtimes: `pnpm test:min`

The exact ECharts 6.0.0 alias is a compatibility fixture used only by the
`browser-min` project and minimum-version declaration checks. It is not bundled
or used by the demo, which uses ECharts 6.1.0 or newer. Keep fixture inputs trusted:
ECharts versions before 6.1.0 have a Lines-series tooltip XSS vulnerability
([GHSA-fgmj-fm8m-jvvx](https://github.com/advisories/GHSA-fgmj-fm8m-jvvx)).

The option analysis tests cover timeout, worker errors, stale responses, and cleanup with fake workers. Node tests import the analysis module directly to cover export validation and dependency extraction. Separate real-worker tests check callback-bearing options, dependency-only responses, and recovery after blocking code triggers the main-thread timeout. Native rendering checks cover flex-column shrinkage, rounded corners, and narrow-screen overlay coordinates.

## Local performance checks

Run one command at a time with other builds and tests idle. Use the same benchmark files, browser and dependency versions for both checkouts. `--production` builds the benchmark in memory with production Vue and ECharts. Omit it to use the Vite development server.

- `pnpm bench:smart --production` times the planner alone in microseconds per submission. It checks stable plain and reactive options with 1, 100 and 2,000 series, reversed IDs, bulk property removal and 1,000 raw graphic elements. Two rounds warm up the planner. Each measured round verifies the selected merge policy.
- `pnpm bench:graphic --production` moves one rectangle per tick among 100, 500 and 2,000 rectangles above a 2,000-point line. Each round has 20 updates.
- `pnpm bench:graphic --production --dense` moves all rectangles each tick for four updates per round. Both graphic workloads warm up five updates, verify final coordinates, element identity and submission counts, and report DOM scans and the size of the last payload outside the timed section.
- `pnpm bench:update --production` changes one point per tick in a reactive line series. Each round has ten updates. The first round warms up the chart. The benchmark checks native data and call counts and reports initial autoresizes separately.
- `pnpm bench:update --production --heap` measures V8 heap use after garbage collection in a separate run. It warms one chart, then samples before mounting five charts of 20,000 scalar points, after one edit per chart and after unmount. Subtract `beforeBytes` from `mountedBytes` for the incremental JS heap. GPU and native allocations fall outside this measure.

All commands use headless Chromium. The timing commands report medians of five rounds. The chart benchmarks use Canvas with animation disabled and measure total time through Vue's `nextTick` and synchronous time inside ECharts `setOption`. These measurements exclude subsequent browser paint and do not define a CI threshold.

## CI

- CI installs Chromium with `pnpm run test:setup` and runs all three projects with `pnpm run test:coverage`.
- Coverage is uploaded from `coverage/lcov.info` to Codecov for pull requests and `main`.
