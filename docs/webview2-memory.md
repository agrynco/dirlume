# Measuring WebView2 memory on Windows

For a single-instance measurement, open one Dirlume window and note its PID in Task Manager's **Details** tab. To compare launches, keep the WebView2 Runtime version, folders, window size, and foreground activity consistent. Run the sampler for each launch and keep the profiles used in the comparison separate from other running instances.

```powershell
./scripts/measure-webview2-memory.ps1 -DirlumeProcessId 1234 -DurationSeconds 180 |
  Export-Csv -NoTypeInformation -Path ./dirlume-memory.csv
```

Each sample reports the host and its WebView2 descendants by PID, process role, and private working set in bytes. Divide by 1,048,576 for MiB. Use the **Details** tab to compare individual PIDs and the **Processes** tab to identify the WebView2 group. The renderer is one member of that group, which also contains the browser, GPU, and utility processes. For a WebView2 total, sum the descendants once per sample. For an application total, add the separate `host` row. [WebView2 process model](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-model) · [Windows memory counters](https://learn.microsoft.com/en-us/windows/win32/memory/memory-performance-information)

The sampler follows the selected host's process tree. WebView2 can share a browser process across apps or instances that use the same user data folder. When measuring shared profiles, the browser and its descendants can appear under the host that started the group. Use separate profiles for per-instance comparisons.

## Correlate a memory change with actions

Action tracing is off by default. To record a session, set `DIRLUME_WEBVIEW2_ACTION_TRACE` to the absolute path of a new CSV file in an existing local folder before launching Dirlume from that shell. Run the memory sampler against that instance while repeating the workload. Remove the environment variable and restart the app to end tracing.

Both CSV files use UTC epoch milliseconds in `TimestampMs` and identify the Dirlume instance with `HostProcessId`. The memory sampler includes `ProductVersion` and the detected `RuntimeVersion` with each process sample. The action trace records up to 10,000 recognized operation names. It records no command arguments, paths, or file contents. Group the action rows between adjacent memory samples to see which operations ran before a change.

## Investigation of variable memory readings

The controlled comparison used the same optimized v0.1.11 diagnostic executable for both frames. With the same two-panel workload, the median WebView2 private working set at 26 seconds was 135.3 MiB with Dirlume's title bar and 136.3 MiB with Windows decorations. Launch-to-launch variation exceeded the difference between the medians. The renderer and GPU process accounted for most of the increase from an empty WebView. [Original measurements for #172](https://github.com/agrynco/dirlume/issues/172#issuecomment-7051048207)

A follow-up used a local Windows debug build with the Dirlume title bar on Windows 11 Pro build 26300 and WebView2 157.0.4341.60. Each of three isolated profiles had one initial launch and one relaunch into the default workspace. The sampler ran for 125 seconds per launch at approximately 1.25-second intervals. Each measured instance had one renderer and six WebView2 processes after startup. [Source of the development build](https://github.com/agrynco/dirlume/pull/174)

| Profile | Near 8 seconds (MiB) | Near 22 seconds (MiB) | Median from 60 seconds (MiB), by launch | Highest sample (MiB) |
| --- | ---: | ---: | ---: | ---: |
| Fresh | 157.3–161.6 | 132.9–157.8 | 128.0, 129.7, 135.0 | 161.7 |
| Reused | 154.7–168.7 | 128.6–149.1 | 125.3, 121.9, 137.4 | 168.7 |

At each launch's peak, the GPU process accounted for 61.2–64.5 MiB. Its median from 60 seconds was 40.6–43.4 MiB across the six launches. That drop was the largest change by role. The native host's median from 60 seconds was 6.1–6.9 MiB. The earlier readings above 300 MiB remain unexplained. A trace during a recurrence can identify the contributing process and how long the increase lasts.

## Dirlume 0.1.68 on WebView2 158.0.4370.45

Two isolated launches used the released Dirlume 0.1.68 binary on Windows 11 Pro build 26300. Two separate WinForms WebView2 launches displayed minimal local HTML. All four used the same WebView2 Runtime and a 1,150 × 720 viewport. The sampler read per-PID private working set about once per second. DevTools sampled JavaScript and native allocations and counted live DOM objects.

Each Dirlume launch started with two copies of a small local listing. It navigated one pane to a 1,200-file fixture and opened a Markdown Quick View with twelve Mermaid flowcharts. After closing Quick View, both panes returned to the small folder. The table reports the range across the two launches in MiB. [Renderer allocation and DOM counters](https://chromedevtools.github.io/devtools-protocol/tot/Memory/) · [JavaScript heap sampling](https://chromedevtools.github.io/devtools-protocol/tot/HeapProfiler/)

| Workload | Renderer median | Renderer peak | GPU median | Host median |
| --- | ---: | ---: | ---: | ---: |
| Minimal HTML | 11.7–12.7 | 12.5–12.7 | 37.3–38.8 | 6.6–8.6 |
| Two small listings | 91.6–92.3 | 91.8–92.3 | 156.9–157.3 | 9.3–10.4 |
| Browse and render Markdown Quick View | 214.1–215.4 | 214.1–215.4 | 172.3–173.3 | 9.4–9.6 |
| First seven seconds after closing | 209.7–211.7 | 211.7–212.4 | 170.1–174.4 | 9.3–9.6 |
| 14–20 seconds after returning to the small folder | 142.5–143.1 | 142.5–143.2 | 122.3–127.9 | 9.0–9.4 |

The V8 heap rose from 10.3–11.5 MiB at idle to 27.3–29.3 MiB in the preview. DOM nodes rose from 1,670 to 13,805–14,764. Native allocation samples rose from 27.9–28.9 MiB to 39.5–39.8 MiB. The Mermaid ELK bundle accounted for 4.0–4.8 MiB of the sampled live JavaScript allocations during the preview and after closing it. At the settled sample the heap had dropped to 19.2 MiB and the DOM count to 5,438. Explicit V8 garbage collection brought the heap to 19.0 MiB, with 14 documents still reported.

The renderer dropped about 70 MiB after closing the preview and stayed about 50 MiB above the initial idle reading in the measured interval. Sampling identifies JavaScript and DOM work and a smaller rise in sampled native allocations. Those figures account for only tens of MiB of the roughly 122 MiB increase in renderer private working set. Working-set and allocation counters can overlap and measure different things, so the remainder cannot be assigned to an allocator from these profiles. The GPU change is separate.

The two runs reproduced a high renderer reading during a specific workload. The original 239.4 MiB single-renderer observation was higher and had no action timeline. A longer trace with repeated preview openings and a memory-infra capture during a recurrence would distinguish reusable renderer allocations from sustained growth and explain more of the working set.
