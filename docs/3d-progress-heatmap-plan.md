# 3D progress heatmap: build plan

Status: **built** (15 Dec 2026, branch `mvp2`). See section 9 for where the code lives and where the build differs from this plan.

## 1. What it is

A new full-screen view, opened from the Progress tab, that turns everything a user logs into one interactive 3D board. Each day is a block on a calendar grid:

- **Height** shows how much happened that day. The default is the day score (section 4).
- **Colour** shows how well the day went against the plan.
- **Markers** on top of blocks show events: PRs, progress photos, weigh-ins, check-ins, breaks.

The user can rotate, zoom and tilt the board. They can switch between week, month, cycle and all-time views, and click any block, week or cycle to fly in and see what's inside it.

It answers three questions at a glance:
1. **Am I showing up?** Gym sessions and activities.
2. **Am I fuelling the plan?** Meals and calories against target.
3. **Is it working?** Body weight against the projected pace, strength trend, photos.

## 2. The views

All views use the same day cells. Switching views moves the same blocks into a new layout, with an animation, so the user never loses their place.

| View | Layout | Best for |
|---|---|---|
| **Week** | 7 tall blocks in a row. Each block splits into 4 stacked layers: training, nutrition, movement, body. | "How did this week go, and why?" |
| **Month** | Calendar grid, 5–6 rows × 7. | Habits: which weekdays slip |
| **Cycle (program-wide)** | 6 × 7 grid for the 42-day cycle. Week rows are labelled with their phase ("Week 5: hardest week"). A goal ribbon runs along the back edge. | The main view. It shows how the 6-week program went. |
| **All time** | One board per cycle, lined up front to back like stacked plates. Archived cycles are slightly faded. | Long-term story, and comparing cycles |

Other useful maps, using the same engine with different data:

| Map | Grid | Shows |
|---|---|---|
| **Muscle map** | A 3D body figure (the app already draws exercise figures) with muscle groups heated by weekly sets | Balance: neglected muscles and priority muscles getting their extra volume |
| **When you train** | Weekday × hour of day, height = sessions | Best training slot; feeds the reminder-time suggestion |
| **Strength map** | Exercise × week, height = estimated 1-rep max (Epley, already used on Progress) | Which lifts are moving and which have stalled |
| **Nutrition map** | Day × meal slot, coloured eaten / swapped / missed | Which meal breaks down (e.g. weekend dinners) |

## 3. Interactions

- **Orbit, zoom, pan**, with damping and limits so the board can't flip upside down. Touch: one finger rotates, two fingers pinch and pan.
- **Camera presets:** *Top* (flat, like a normal calendar heatmap), *Isometric* (default), *Skyline* (low side angle, good for spotting peaks and gaps).
- **Click a day:** the camera flies to it and the block lifts and splits into its 4 layers. A detail card shows the session (exercises, sets, volume, PRs), activities, meals eaten, kcal against target, weigh-in, and the photo, if one was taken that day.
- **Click a week row:** the row spreads out into the Week view (7 split blocks) with that week's phase note and totals.
- **Click a cycle board (all-time view):** that cycle opens in the Cycle view with its check-in answers and start and end weight.
- **Hover or focus:** a tooltip with the date and the top 2–3 numbers.
- **Metric switcher:** height and colour can each be set separately to day score, training volume, sets, cardio minutes, kcal against target, protein, or weight change.
- **Layer toggles:** show or hide training, nutrition, movement, body, and the PR, photo, weigh-in and break markers.
- **Replay:** a time slider that grows the board day by day, from the cycle start to today, like a short time-lapse of the cycle. It is also offered as an optional "Watch your 6 weeks" button at the start of the end-of-cycle check-in (section 8).
- **Compare:** two cycles side by side, or one overlaid as a faint ghost.

## 4. What each day holds

One record per day, built on the server:

| Layer | Fields | Source (exists today) |
|---|---|---|
| Training | planned? (weekday has a session), done?, sessions, sets, volume kg, duration, PR count, average RPE | `generated_programs` + templates, `workout_sessions`, `set_logs`, `milestones` |
| Movement | activity minutes, distance, kcal, by kind (cardio / sport / warm-up / mobility / abs) | `activity_logs` |
| Nutrition | meals planned, eaten, swapped; kcal and protein from eaten meals; target kcal and protein | `meal_entries`, recipes, `nutrition_plans` |
| Body | weigh-in (if any), 7-day average, projected weight for that date, difference from projection | `weight_entries`, `computeProjection` |
| Markers | PR, photo, check-in day, cycle start/end, on break | milestones, device photos, programs, `cycleStatus` |

**Day score (0–100).** One number per day that adds up four parts: training, nutrition, movement and body. Each part earns points:
- Training: a planned session done, or a rest day kept (partial session = partial points).
- Nutrition: share of planned meals ticked, plus a bonus when kcal lands within ±10% of target. For muscle goals, protein counts more than kcal.
- Movement: activity minutes, scaled up to 30 minutes.
- Body: a weigh-in logged, and the 7-day average on or ahead of pace.

How much each part is worth depends on the user's goal, because what drives results differs:

| Goal | Training | Nutrition | Movement | Body |
|---|---|---|---|---|
| Lose fat | 35 | 35 | 20 | 10 |
| Build muscle | 45 | 30 | 10 | 15 |
| Recomp | 40 | 35 | 10 | 15 |
| Fitness | 40 | 20 | 30 | 10 |
| Maintain | 35 | 30 | 25 | 10 |

Days inside a break (`plan.pauses`) aren't scored. They show as a hatched gap, not a run of zeros.

The score formula belongs in the shared engine (`engine/`) next to `cycle.ts`, so the server and the web app score days the same way and it can be unit tested.

**Goal attainment** (the goal ribbon):
- expected weight each day = start weight − weekly rate × weeks elapsed (from `computeProjection`)
- actual = the 7-day average
- attainment = (start − current) / (start − target), shown as a filling bar on the ribbon

Days on or ahead of pace glow; days behind are dimmed.

## 5. Build

### Backend
1. **New query** `progressBoard(from: String!, to: String!, timeZone: String!): ProgressBoard!`. It returns `days: [DayCell!]!` plus `cycles` (start, end, number, check-in answers, start and end weight) and `projection`. One round trip, aggregated in SQL by local date. Without this, the client would need 6+ separate queries per view.
2. **User time zone (done).** Each user's time zone is now stored (`identity.users.time_zone`, synced from the device by `useTimeZoneSync`). The board query groups by local date with `AT TIME ZONE users.time_zone`, the same way `listWorkoutSessionsBetween` does.
3. **Indexes:** check that `(user_id, started_at)` on `workout_sessions`, `(user_id, performed_on)` on `activity_logs`, `(user_id, recorded_at)` on `weight_entries` and `(user_id, entry_date)` on `meal_entries` exist. The all-time view scans every one of them.
4. **Shared scoring** in `engine/board.ts` with unit tests, plus an integration test for the query (same style as `integration.test.ts`).

### Web
1. **Libraries:** `three`, `@react-three/fiber`, `@react-three/drei` (OrbitControls, Html labels, Bounds for camera fly-to), and `@react-spring/three` or simple frame-by-frame easing for the layout animations. About 180–220 KB gzipped, so the view must be **lazy-loaded** (`React.lazy` route). The current build already warns about chunk size.
2. **Rendering:** one `InstancedMesh` per layer: a year is about 365 × 4 instances, and every block on the board is drawn in one GPU call. Picking which block was clicked uses the instance id from raycasting. Markers are a second small instanced mesh. Text labels use drei `Html` (week phases, month names) and are kept few.
3. **Layout functions** (pure, testable): `layoutWeek`, `layoutMonth`, `layoutCycle` and `layoutAllTime`. Each maps day cells to grid positions. Switching views animates every instance from its old position to its new one.
4. **State:** view, metric, layers and selection live in the URL (`/progress/board?view=cycle&metric=score&day=2026-11-12`), so the back button and shared links work.
5. **Photos:** progress photos are stored only on the device (IndexedDB, `lib/media.ts`), so the server can't return them. The board merges them in on the client. On another device, photo markers won't show until cloud storage is decided (architecture.md §12).
6. **Performance:** cap the pixel density at 1.5–2, render frames only on interaction (`frameloop="demand"`), lower geometry detail and shadows on mobile, and pause when the tab is hidden.

### Accessibility and fallback
- **No WebGL, or "reduced motion" set:** fall back to an improved version of the current 2D heatmap with the same data, colours and detail cards. No camera moves or animations.
- **Keyboard:** arrow keys move a focus cursor between cells, Enter opens the detail, and 1–4 switch views.
- **Screen readers:** an off-screen table of the same data (date, score, sessions, kcal, weight), with a summary like "Week 3: 3 of 4 sessions, nutrition 80%, weight 0.4 kg ahead of pace."
- **Colours:** a sequential palette that is safe for colour-blind users and checked against both light and dark themes. Height always carries the same meaning as colour, so colour is never the only signal.

## 6. Phases

| Phase | Scope | Rough effort |
|---|---|---|
| 1. Data | `progressBoard` query, time zone, scoring in the engine, tests | 3–4 days |
| 2. Cycle board | Lazy route, instanced 6×7 board, orbit, presets, hover, click-for-detail card, 2D fallback | 4–5 days |
| 3. Levels | Week split blocks, month, all-time stacked cycles, layout animations, URL state | 4–5 days |
| 4. Goals and records | Goal ribbon, markers (PR / photo / weigh-in / check-in / break), metric and layer switchers | 3–4 days |
| 5. Extras | Replay slider, cycle compare, muscle map, when-you-train, strength and nutrition maps | 5–8 days |
| Polish | Mobile performance, accessibility pass, empty states, visual QA | 2–3 days |

That's about 4–6 weeks for one developer. Phases 1–2 on their own (about 1.5 weeks) already ship a usable 3D cycle board.

## 7. What to expect, and the limits

- **New users see a mostly flat board.** In week 1 there's very little data. The empty state should show the planned days as faint outlines ("this is where your blocks will grow") rather than an empty grid.
- **Nutrition** counts planned meals ticked as eaten plus foods logged on Fuel. A food logged instead of a planned meal counts that slot as a swap.
- **Breaks show as gaps, not failures.** Breaks the user resumed from are stored (`tracking.program_pauses`), so the board shades them and puts a "Resumed at week N" marker where training started again. A cycle started over at week 1 shows a new start marker.
- **Photos** come from `web/src/lib/media.ts`: on the device, or Firebase Storage once signed in.
- **Low-end phones** get the simpler rendering path. Very old devices get the 2D fallback automatically.

## 8. Decisions

| Question | Decision |
|---|---|
| Store each user's time zone? | **Yes.** Built: `identity.users.time_zone`, synced from the device. |
| Replace the current Progress heatmap? | **No, it sits beside it.** The 2D heatmap stays on Progress; a "3D view" button opens the board full screen. |
| Day-score weights | **Weights depend on the goal** (table in section 4). |
| Replay in the check-in? | **An optional "Watch your 6 weeks" button** at the top of the check-in, never played automatically. |

## 9. As built

| Part | Where |
|---|---|
| Scoring, goal pace, layouts (shared, unit tested) | `backend/src/modules/planning/engine/board.ts`, `board.test.ts` |
| `progressBoard` query | `backend/src/modules/progress/` (repository, service, schema, resolvers) |
| Index for PR lookups | `backend/sql/017_breaks_progress_board.sql` |
| Integration test | "progress board: …" in `backend/src/integration.test.ts` |
| Board page, controls, detail card, replay, compare, screen-reader table | `web/src/board/BoardPage.tsx` |
| Bars for every view and map (pure) | `web/src/board/model.ts` |
| 3D scene (lazy-loaded) | `web/src/board/BoardScene.tsx` |
| Flat fallback | `web/src/board/Board2D.tsx` |
| Entry points | "3D view" on Progress' Consistency card; "Watch your 6 weeks" on the check-in page; route `/progress/board` |

Differences from the plan:
- **Muscle map is a muscle × week grid**, not heat painted on a 3D body figure. The app's figures are 2D drawings, so a body model would be a separate piece of work.
- **Database changes are in `backend/sql/017_breaks_progress_board.sql`.** The user's time zone column already existed (`005_push_reminders.sql`); the app now also saves it on every sign-in, not only when notifications are turned on.
- **The check-in is the `/checkin` page.** It opens on day 40 counted back from the end date, so a break moves it. The board's "Watch your 6 weeks" link sits on its first step.
- **The 3D chunk is about 257 KB gzipped**, above the 180–220 KB estimate. It loads only when the board opens; the rest of the app is unchanged.
- **Hours are grouped in 2-hour bands** (12 rows), so the when-you-train map stays readable.
- **The range is capped at 400 days** per request. Older history is reachable with `from`/`to`.
- **Break days show in muted violet** in 3D (hatched in the flat view): instanced blocks can't carry a hatch pattern.

