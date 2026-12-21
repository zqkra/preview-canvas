# Preview Canvas performance

Local measurements on an Apple M4 running macOS. The thread benchmark uses Node 26.13.1. The browser check uses the local development server in Aside at 1440 × 900. Results depend on the page, hardware and workload.

## Rebuilding a thread

Run the following after setup from the repository root.

```sh
node apps/web/scripts/benchmark-canvas.mjs
```

The script creates one HTML file per request and then revises every file once. It checks the resulting rows and explanations, warms the cache for 15 batches and reports 51 timed batches per size. Each batch processes 1,000 designs in total. The table gives milliseconds per call to `canvasRows`, based on batch averages. The same fixture ran against the previous public revision and the updated code.

| Designs | Chat items | Previous median (eeb26ab) | Updated median | Previous p95 | Updated p95 |
| ------: | ---------: | ------------------------: | -------------: | -----------: | ----------: |
|      10 |         60 |                    0.0072 |         0.0040 |       0.0126 |      0.0110 |
|     100 |        600 |                    0.0940 |         0.0490 |       0.1679 |      0.0817 |
|   1,000 |      6,000 |                    3.3860 |         0.5468 |       4.7211 |      1.6005 |

The board now remembers the row index of each file and reuses parsed explanations while the source messages remain unchanged. This test covers repeat visits to the same data. Initial parsing, React rendering, layout, file reads and browser work are outside the timer.

## Loading and closing

With the browser panel closed, reload the app and inspect requests in the Network panel. Opening Browser loaded `PreviewView.tsx`. Requests for `PreviewCanvas.tsx` and the board modules first appeared on **Open in Canvas**. The demo then had five board nodes and three iframes. **Back to preview** returned both counts to zero. The browser may retain loaded JavaScript. Pinned snapshots and drafts can also remain in memory for the tab.

## Playback

The test used an ADEMark reference and two 1280 × 800 HTML variants with animated globes. The reference was static. Each cycle selected the split variant, clicked the empty board to pause it, then explicitly resumed both variants through the host playback message for a control. Normal selection enables at most one. The control uses the same build as the other measurements.

| Playback state                | Light callbacks | Split callbacks | Combined callback time (ms/s) |
| ----------------------------- | --------------: | --------------: | ----------------------------: |
| Nothing selected              |               0 |               0 |                             0 |
| Split selected                |               0 |             571 |                           733 |
| Both playing (forced control) |             241 |             241 |                           924 |

Each entry is the median of three windows of roughly four seconds, after startup and a settling period of at least 800 ms following each change. In each design frame, wrap the page's current `requestAnimationFrame` with a counter, time each callback using `performance.now()` and divide accumulated time by elapsed seconds per frame. Sum the two rates for each window before taking the median. The callbacks include page work scheduled through that API. Several callbacks can run per paint, so counts do not measure FPS. Elapsed time inside callbacks can include blocking and scheduling delays.

An idle board still retains loaded content. The initial paint has a 1.25 second grace period. Independent timers, workers and network activity may continue. The test does not measure GPU consumption, system memory, backend Chromium or battery life.

## The floating browser can keep streaming

Closing the right panel can leave a live ADEMark preview in a floating window. In this run the floating preview used substantially more renderer CPU than an idle board. To stop watching the live stream, choose **Close floating preview** too.

| State                                     | Main renderer CPU, median (% of one core) |
| ----------------------------------------- | ----------------------------------------: |
| Chat before opening Browser               |                                      0.29 |
| Canvas idle, both designs paused          |                                      0.42 |
| Canvas closed, floating browser streaming |                                      7.13 |
| Chat after closing the floating preview   |                                      0.06 |

These are local observations from Chromium's Performance domain, computed as 100 times the change in `ProcessTime` divided by the change in `Timestamp`. Chat and floating preview each used five windows of about four seconds per state. Idle Canvas used the three playback windows above. The host process can include unrelated work and exclude isolated frames. The two chat readings illustrate background variability. This run cannot establish a CPU difference against upstream T3 Code or prove zero overhead.
