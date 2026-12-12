# Runtime update design

The reactive `option` describes the complete configuration. When several native operations could apply it correctly, prefer the one that preserves models, animations and interactions. Explicit `updateOptions` and graphic `$action` commands retain native merge semantics.

## Automatic updates and immediate operations

Previously the option, theme, and slot watchers could each submit options independently. A revision counter rejected the continuation of an interrupted native call, but could not cancel another watcher still waiting to run. A simultaneous option/theme change followed by `clear()` from an `updated` handler could therefore restore the cleared chart, depending on prop order.

Automatic sources now accumulate option, graphic, theme, and reinitialization reasons. One post-flush coordinator consumes them after Vue prepares slot containers and graphic nodes. Reinitialization takes precedence; an existing model receives the theme before the latest option. Ordinary simultaneous option/theme changes therefore use two native operations instead of option → theme → option. An instance without its first model still needs that first option before ECharts accepts `setTheme`.

`clear()`, manual `setOption`, and disposal remain immediate. A submission revision guards synchronous reentry. Clear cancels accumulated reasons, pending graphic collection, callback-slot changes awaiting their updated hook, and the old batched source watcher before calling ECharts; its replacement watcher observes changes made by clear's own event handlers. The replacement watcher is explicitly stopped during disposal/unmount. Collector cancellation also absorbs already observed DOM order changes, preventing a later MutationObserver notification from restoring old work.

A batched watcher traverses the option once after synchronous mutations. It iterates arrays through the proxy with `forEach`. Vue 3.5 can track iteration as one dependency, while Vue 3.3 still tracks individual indices. Nested objects, refs, maps, sets and enumerable symbols stay observable even under a plain outer option. A visited set handles shared references. Vue's internal `__v_skip` flag preserves the [`markRaw` boundary](https://vuejs.org/api/reactivity-advanced.html#markraw). Retest both array mutations and raw subtrees when changing the Vue versions. [Deep traversal](https://vuejs.org/guide/essentials/watchers.html#deep-watchers) still takes time proportional to the visited data.

On mount and after a resize notification, the wrapper checks the live host's client dimensions against the chart. Both renderers use the unpadded internal host. Zero or unchanged dimensions skip the native resize. Reads precede writes to limit [forced layout](https://web.dev/articles/avoid-large-complex-layouts-and-layout-thrashing). A real observer change still goes through ZRender to resolve fractional sizing before ECharts updates. The loading watcher traverses the active configuration only, leaving native chart internals outside Vue's deep watcher.

## Effective input and successful submissions

The source option, callback slots, and graphic slot have distinct ownership. Callback slots inject functions into their paths. A graphic slot owns root `graphic`, so the overridden raw value is excluded from source planning. Previously an ignored raw `$action` could suppress a required reset elsewhere. Planning the generated native payload instead would also confuse implementation commands with caller intent. The graphic extension now builds a declarative tree and plans that tree separately.

The planner records structure and component identities. Data arrays inside series are leaves. All global settings share one key lookup table. Internal objects inherit from a frozen empty prototype so names such as `__proto__` remain data and repeated field layouts can share [V8 hidden classes](https://v8.dev/blog/fast-properties). Correctness is independent of the engine's choice of property storage.

Every submission rechecks the keys, even when the caller mutates an option in place. For reactive options the planner enumerates raw keys and reads field values through Vue to preserve ref unwrapping. A symbol stores the number of defined fields in an object shape. An equal count allows the planner to verify one field at a time and copy the verified prefix only when a difference appears. Adjacent items with the same previous structure can share the newly checked shape after a batch edit. Stable collections reuse their entire signature, skipping a second comparison pass. No signature holds a reference to the caller's data.

Only an ID mismatch requires a set of displaced IDs to detect moves. ECharts `replaceMerge` recreates anonymous items but retains the position of surviving IDs. A field removal on a retained model with an ID or a move of that ID therefore requires a reset. Switching explicit series subtypes already creates a new native model, so unrelated series and legend selection can survive. First-time ARIA options with an explicit `enabled` flag can also merge. Without that flag, ARIA relies on initialization to turn it on.

The planner treats shorthand graphic elements as children of an anonymous graphic component. This lets a change of element type or parent replace the enclosing graphic component locally. Native `$action` commands need the existing tree, so they defer any required global reset until the next command-free snapshot while allowing safe unrelated component replacements.

For automatic smart updates, ECharts still has to clone ordinary arrays by index. When a reactive `series.data` or `dataset.source` has at least 256 entries, the wrapper checks whether each entry is a scalar or a single-level tuple of scalars. For eligible arrays it shallow-copies the affected option branches and submits the underlying array. This trades a linear validation pass for fewer proxy reads during the native clone. The cutoff amortizes copying on larger inputs. Objects, nested refs, callbacks and typed arrays retain their normal handling. The watcher continues to track the original option, and eligibility is checked again on each submission.

Preparation returns a native option and a commit callback for callback slots and graphics. Only a successful, uninterrupted native call commits their applied records. A thrown call may have partially modified ECharts, so the source baseline becomes untrusted and the next smart submission rebuilds. Explicit native update options retain their requested policy. This fixes callback removal retries that previously lost their cleanup path before `setOption` succeeded.

DOM containers and current slot membership follow Vue's lifecycle rather than a fictitious rollback. Callback functions and parsed paths are cached while the slot exists. Successfully injected path names are retained until the instance is replaced: native theme recreation can replay a callback from an old backup even after its removal succeeded. Subsequent cleanup preserves an explicitly supplied source formatter. This retains only path names, not obsolete callback containers or source options.

Within one preparation, callback paths reuse their writable array and object ancestors. Multiple per-series slots therefore share one copy of the series array without mutating the caller's option or coupling distinct branches that reference the same source object. Slot membership checks use sets rather than repeated linear searches.

## Attributes and events

Vue's setup-context `attrs` is not an ordinary deeply reactive object. A computed root-attribute map and a watcher could miss the first addition of a DOM attribute or chart listener. Root attributes are now normalized on each render. Native listeners synchronize when the instance appears, when the component updates, and before automatic native submissions. Each option/theme operation owns its listener synchronization, avoiding a duplicate scan in the coordinator. The existing reactive listener handling remains useful for handler arrays, and preserves once, aliases, ZRender, replacement, and cleanup behavior.

Only moving binding into `onUpdated` would be insufficient: listeners must already exist when a native option submission emits a synchronous event.

## Graphic collection

Returning `null` from graphic leaves left the collector trying to infer rendered order from ancestor VNodes. A wrapper's key does not identify its internal graphic node, and wrapper-local updates need not rerender the chart. More key/ID inference cannot recover information absent from that VNode.

Each `G*` now renders a small internal element inside the existing detached Teleport target. A group wraps its children. The collector reads their actual DOM order; provide/inject still supplies logical group identity through wrappers and Fragments. MutationObserver catches moves that do not rerender a graphic leaf, and compares order before requesting work. The target remains detached after mounting and preserves the existing iframe adoption and SSR hydration lifecycle. Nodes outside this internal target, for example graphics teleported to another target by application code, are not part of the collected tree.

The collector caches the ordered list and each node's position. Registration, removal or child-list mutation invalidates order. Pending MutationObserver records are drained before collection so a synchronous submission sees wrapper moves. When the old list remains a prefix, new tail nodes can be appended in order. Remounts, moves, removals and changes of type or parent invalidate the old tree.

Minimum-runtime testing exposed two Vue 3.3 hydration issues: an empty Teleport target has no server-rendered target anchor, and adding the temporary target during hydration creates an extra host child. SSR now emits a comment placeholder for the graphic mount. Hydration leaves it intact until `onMounted`, then creates the detached target and mounts the Teleport normally. The target itself determines readiness, with no separate reactive flag or disabled Teleport fallback. Ordinary client mounting retains the temporary host attachment needed for iframe adoption.

This costs one DOM marker per graphic node and a linear tree walk when the order cache is invalidated. A custom Vue renderer could eliminate markers, but would introduce another rendering/context/SSR bridge. The measured workloads below support retaining the ordinary Vue renderer for this change; they do not establish a universal crossover point for very large trees.

## Graphic submission and continuity

The previous implementation already sent one element when a single rectangle moved. Preparing that submission still required building the entire tree, comparing its signature and visiting all elements to select the changed one.

A set records the nodes whose props or handlers changed. The extension stores the last successfully submitted field structure for each node, excluding children. With a stable tree, only changed nodes are converted to native elements and checked for removed fields. IDs and parent IDs are normalized to strings. Sparse batches are sorted by cached DOM position. For a batch touching every node the cached list is already in order.

For n nodes and k changes, the wrapper prepares a sparse patch in O(k log k) time plus the cost of inspecting changed properties. Touching every node uses a linear pass. A removed field, a root-ID collision or an invalid tree triggers a complete `replaceMerge: ["graphic"]` submission. This may restart graphic animations. Vue's parent renders and ECharts' own processing can still scale with n.

Graphic-only updates omit unrelated options and callback-slot preparation when the model is trusted and caller options permit it. A reset, replacement of another component, manual submission, clear, failure or simultaneous source/theme change takes the full source path.

With `lazyUpdate`, ECharts can merge several submissions before rendering only the last graphic patch. Retain the union of pending changes until ZRender's animation `frame` listener runs after ECharts. A pending replacement needs a complete tree until the root is painted. This also works with `silent`, which suppresses `updated`. Clear, disposal and a superseding submission remove the listener. A submission revision prevents acknowledging changes made during a native call.

Graphic nodes take a shallow snapshot of the defined props and attributes before each component update. Vue has already resolved the props at this point. Reading the shallow container with `toRaw` avoids subscribing to dozens of absent fields. The snapshot keeps nested proxies so in-place changes to shapes, styles and handler arrays remain observable.

## Native theme boundary

ECharts `setTheme` recreates its model from an earlier OptionManager backup. The wrapper remembers whether the first option of that model contained a graphic slot. On theme changes it resubmits the current tree or clears the restored slot, including with explicit merge options. Reapplying the latest automatic snapshot also restores controlled interaction state. Uncontrolled legend selection, data zoom and animations can still reset.

Reading `getOption()` and merging the result back was rejected: it includes engine defaults, theme-derived values, and transient state, which would then become caller configuration and obstruct deletion or theme changes. State that must survive belongs in the application's option snapshot. Manual mode keeps native patch semantics and does not replay an automatic source history.

## Demo option analysis

Option evaluation, validation, and dependency extraction live in a directly testable analysis module; the worker only handles request IDs and message transport. It returns dependency names and diagnostics rather than cloning the complete option and repeating dependency traversal on the main thread. Functions within an option, such as tooltip formatters, no longer need to cross the worker boundary. One visited set bounds traversal of shared or cyclic option containers, and one ordered dependency set preserves first appearance without recursive array merging. Formatting preferences remain on the main thread and do not require reevaluation.

A pasted JSON object goes directly through `JSON.parse` and dependency extraction. For TypeScript, a transformer reads the last variable declaration from the compiler's existing syntax tree. Diagnostics use the file supplied by the compiler. Invalid default exports are rejected, and the last-variable and CommonJS forms are supported. A five-second timeout bounds worker evaluation.

The manual flight example keeps one flat `Float64Array` of endpoint coordinates and a matching tooltip index. It excludes 52 of 65,663 routes with missing latitude to avoid converting null to zero. Repeat loads replace the series so a new Lines model indexes the buffer from the beginning. The globe example marks its static population array as raw.

The editor uses analysis status and structured issues directly. Error text is carried once in the issues rather than duplicated in the worker response and reactive state; the selected evaluation strategy remains part of the analysis result for direct tests.

Monaco's diagnostics provider starts a language worker even when all individual validation options are disabled. The option worker already supplies these diagnostics. Disabling that provider for both editors reduced initial workers from three to one in the production demo. The language service can still start on demand for features such as completions.

The graphic overlay example reads its plot boundaries from native pixel conversion after chart updates. This includes the axis-label adjustments ECharts makes on narrow screens or theme changes. It publishes changed bounds only, so a graphic submission's own update event does not trigger another submission. Percentage-based bounds remain an estimate until the first native layout is available.

## Verification

Behavioral coverage includes prop-order-independent clear, combined source/theme/graphic cancellation, failed source/theme/slot/graphic submissions, callback cleanup after theme replay, first listener and attribute addition, opaque wrappers and child-only Fragment reorder, nested group moves/removals, sibling element and animator identity, safe sparse payloads, explicit native flags, SSR, iframe adoption, and teardown.

The compatibility aliases now pin actual Vue runtime-core 3.3.0 and ECharts 6.0.0, rather than newer versions under minimum-version names. `pnpm build` checks emitted declarations against those packages. Library/demo typechecks, lint, formatting, build, package validation, and the complete browser/node suite are required for this change.

## Local performance comparison

The same production benchmark files ran against `36178c1` and the updated sources with Chromium 156.0.8078.4, Vue 3.5.44 and ECharts 6.1.0 on macOS arm64. Each value is the median of three runs, each taking the median of five warmed rounds. Execution order alternated between checkouts. See [benchmark commands](../tests/TESTING.md#local-performance-checks).

The planner alone took the following time in microseconds per submission, excluding the watcher and the native chart. Stable workloads change payload values. The two destructive edits always start from the same initial signature and require a reset.

| Planner workload                     | Before (µs) | After (µs) |
| ------------------------------------ | ----------: | ---------: |
| 1 series, plain                      |        0.59 |       0.19 |
| 1 series, reactive                   |        2.54 |       1.02 |
| 100 series, plain                    |       42.50 |      15.00 |
| 100 series, reactive                 |      189.67 |      67.00 |
| 2,000 series, plain                  |      863.33 |     300.00 |
| 2,000 series, reactive               |    4,160.00 |   1,360.00 |
| Reverse 2,000 series IDs             |      833.33 |     336.67 |
| Remove label color from 2,000 series |      366.67 |     276.67 |
| Move 1,000 raw graphic elements      |      662.00 |     210.00 |

The Canvas chart benchmarks include synchronous work through Vue's `nextTick` and exclude subsequent browser paint. Total time and native `setOption` time are measured in milliseconds per round.

| Workload                            | Updates per round | Before (ms) | After (ms) | Native setOption before → after (ms) |
| ----------------------------------- | ----------------: | ----------: | ---------: | -----------------------------------: |
| Move one of 100 rectangles          |                20 |        42.4 |       33.3 |                          33.7 → 32.5 |
| Move one of 500 rectangles          |                20 |        83.3 |       41.4 |                          43.7 → 40.6 |
| Move one of 2,000 rectangles        |                20 |       232.6 |       67.9 |                          74.9 → 66.5 |
| Move all 2,000 rectangles           |                 4 |       386.7 |      183.3 |                          51.3 → 52.6 |
| Edit one of 100 scalar points       |                10 |         7.1 |        7.0 |                            6.7 → 6.8 |
| Edit one of 20,000 scalar points    |                10 |       170.9 |       97.4 |                         108.5 → 90.8 |
| Edit one of 10,000 coordinate pairs |                10 |       179.6 |       76.9 |                          91.0 → 40.6 |

Both revisions sent one element per single-marker update with zero DOM scans. The last payload measured 176 bytes in each case. The graphic savings come mainly from skipping work before submission. For 20,000 scalar points, the median time outside the native call fell from 64.2 to 6.5 ms. For 10,000 coordinate pairs the native call itself also became substantially cheaper. The small line chart showed little change. The fixed-size line charts avoided one initial resize.

In three separate heap runs, five mounted charts with 20,000 reactive scalar points each added a median 22.57 MB → 9.83 MB to the warmed V8 heap after garbage collection. After unmount, both revisions were about 1.03 MB above the warm baseline. These numbers exclude GPU memory and native allocations. The minified UMD build grew from 6.19 to 6.93 kB gzipped.
