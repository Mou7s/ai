# ai · 3D Model Chart

Explore AI models by Intelligence Index, Cost per Task (USD), and Time per Task (minutes).

Live site: [ai.mou7s.com](https://ai.mou7s.com)

## Using the chart

- Drag to rotate in 3D view (`Shift`-drag or right-drag to pan), scroll or pinch to zoom, and hover over a point to inspect its metrics, release date, and open-weights status.
- Click a model to anchor scroll zoom to that point, even after moving the pointer away. Double-clicking or locating a search result also sets the anchor. Switching views centers on the anchored model and preserves the zoom distance. Resetting the view or hiding the anchored model restores zoom at the pointer.
- Press `1` for intelligence/time, `2` for cost/time, `3` for intelligence/cost, and `4` to return to free 3D. Plane views smoothly interpolate to orthographic 2D axes; drag to pan and scroll to zoom at the pointer. Better values point toward the upper right.
- Press `P` to toggle the **Pareto frontier** filter (retaining only non-dominated models for the active 3D or 2D view). Press `W` to cycle between all models, open-weights only, and proprietary only.
- Press `/` to search by model or provider, or to ask **Cloudflare Workers AI** about the leaderboard. Search ignores case and splits letters from numbers, so `deep4.1` matches DeepSeek V4.1 Flash.
- Use ↑ / ↓ to select a search result, Enter to locate it, Tab (or Enter on the AI prompt option) to ask Cloudflare Workers AI (`POST /api/chat` with streaming SSE), and Esc to close search. Results list locatable models before entries missing metrics, sorted by newest release date, and show release date, open-weights status, intelligence, cost, and time; unavailable metrics appear as `—` and cannot be located. Model names mentioned in AI responses are interactive pills that locate the model directly in the chart.
- Double-click a point to center the camera without changing axis bounds or marker sizes.
- Right-click a point to hide it. Hidden models are saved in localStorage and persist across browser sessions on the same browser and site. Searching for a hidden model and selecting it restores it.
- Press `R` to reset the current view while keeping hidden models hidden. Click the top-right status notice to clear active filters, show all models, and reset the view. All bottom toolbar controls (`/ Search`, `R Reset`, `1`–`4`, `P Pareto`, `W Weights`) are also clickable for touch and mouse navigation.
- URL query parameters (`?view=`, `?model=`, `?weights=`, `?pareto=1`) automatically sync with the active view, anchored model, and filters for direct sharing.

Axes use muted blue (intelligence), green (cost), and purple (time). Bounds start at zero and end on regular ticks. A small target (a thin ring and center dot) marks the ideal corner for higher intelligence, lower cost, and less time, without a text label or background; it is not a combined model ranking.

## Data

Source: [Artificial Analysis](https://artificialanalysis.ai/models/). The checked-in snapshot contains 723 models and reasoning variants, of which 86 have all three required metrics. Missing values are never replaced with zero. Snapshot timestamps and original precision are retained in `src/data.json`; the live snapshot can differ after scheduled updates.

Cost comes from `intelligenceIndexCostPerTask.cost.total`; time comes from `intelligenceIndexTimePerTask` in seconds and is converted to minutes for display. Time measures weighted decoding time, excluding TTFT and other overhead. See the [source methodology](https://artificialanalysis.ai/methodology).

## Local development

Nuxt 4, Vue 3, and a custom zero-dependency HTML5 Canvas 2D 3D scatter renderer (`app/utils/canvas3dChart.js`), with Bun 1.4.3 for dependencies, development, testing, and static generation.

The renderer uses `devicePixelRatio` scaling and a dirty-flag `requestAnimationFrame` loop with no WebGL or WebGPU requirement, keeping the client bundle lightweight and responsive across desktop and mobile browsers (including Safari and environments without WebGL).

```sh
bun install --frozen-lockfile
bun run dev
```

Development runs at http://127.0.0.1:3000. The chart loads only in the browser. `bun run build` generates `.output/public`; `bun run preview` previews the generated site. The local Nuxt server does not run the production Worker's `/api/data` or `/api/chat` endpoints, so the chart falls back to its bundled snapshot; use `bunx wrangler dev` after building to test the Worker endpoints locally.

## Deployment on push

Production uses Cloudflare Workers with Static Assets, the `MODEL_DATA` KV namespace, and the `AI` Workers AI binding configured in `wrangler.jsonc`. Cloudflare runs the Worker, not Bun.

Connect the existing `ai` Worker to Git using these Cloudflare Workers Builds settings:

| Setting | Value |
| --- | --- |
| Repository | `Mou7s/ai` |
| Production branch | `main` |
| Root directory | Repository root |
| Build command | `bun run build` |
| Deploy command | `npx wrangler deploy` |
| Disable builds | Off |
| Preview builds | Off for production-only deployments |

Once connected, pushing to `main` triggers a Cloudflare build and deployment to `ai.mou7s.com`. Check the Worker's Builds page for the commit, logs, and deployment result. Authentication is managed by Cloudflare Workers Builds; no GitHub Actions deployment token is needed. This repository intentionally has no separate GitHub Actions deployment workflow.

For manual deployment, run `bunx wrangler login`, then `bun run deploy`. The existing account, custom domain, KV namespace, Workers AI binding, and Cron schedule are declared in `wrangler.jsonc`.

## Scheduled data refresh

Cloudflare Cron refreshes model data every six hours (02:00, 08:00, 14:00, and 20:00 Asia/Shanghai). Valid snapshots are written to Workers KV. `/api/data` serves the current snapshot with a five-minute cache; unavailable KV data falls back to the deployed snapshot. Failed refreshes preserve the last successful snapshot.

Scheduled refreshes do not change the Git snapshot or deploy code. Refresh an open page to load updated data. Inspect scheduled task logs in the Worker's Observability page and schedules in Triggers.

To refresh the checked-in snapshot manually:

```sh
bun run refresh-data
bun run check
```

The refresh script reads public source data with proxy support from standard environment variables (`HTTP_PROXY`, `HTTPS_PROXY`), and needs no source API key. There is no minimum count of models with complete metrics; source benchmark updates can reduce metric coverage. Source format changes, fewer than 100 total models, or duplicate IDs cause it to fail without replacing the snapshot.

## Validation

```sh
bun run check
bun test
bun run build
bunx wrangler deploy --dry-run
```

For a local scheduled refresh, run `bunx wrangler dev --test-scheduled` and request `/cdn-cgi/mf/scheduled`. Local KV is separate from production.
