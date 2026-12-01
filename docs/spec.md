# parity-mcp spec

An MCP server that turns Parity ultimate play-by-play into deterministic, canonical game facts (salary, score story, interactions, player context) for the `parity-breakdown` recap skill.

Last verified 2026-11-28 against the code. Where this file and any other doc disagree, the code wins.

## 1. What this service is and how it is wired

`parity-mcp` is a Node/TypeScript (ESM, strict) MCP server over stdio. It fetches from the Parity HTTP API, canonicalizes each game, runs pure derivation stages, persists the result to disk, and returns it. It does no prose. The division of labour is deliberate:

- **The server owns every number.** Fetching, normalization, salary arithmetic, score timeline, narrative shape, interactions, quality warnings, persistence.
- **The skill owns the words.** The `parity-breakdown` skill (`D:\Code\Parity\.opencode\skills\parity-breakdown\SKILL.md`) chooses the story, reads history, writes prose, saves analysis files, and appends to `analysisPaths`. It never adds, removes, or recomputes a salary or timeline figure.

The `analyst` and `recapper` agents that drive the skill are defined in `D:\Code\Parity\opencode.jsonc` alongside the server registration.

**Location.** `D:\Code\Parity\parity-mcp`. (Early docs say `D:\Code\parity-mcp`; that path is wrong.)

**Registration.** `D:\Code\Parity\opencode.jsonc`, key `mcp.servers.parity`: `type: "local"`, `command: ["node", "D:/Code/Parity/parity-mcp/dist/index.js"]`. The registration sets no environment, so runtime defaults apply. The server runs from `dist/`, so source changes take effect only after `npm run build`.

**Configuration** (`src/index.ts`):

| Env var | Purpose | Default |
|---|---|---|
| `PARITY_API_URL` | API base URL | `https://parity.kevinhughes27.workers.dev` (temporary worker, one constant in `index.ts`) |
| `PARITY_DATA_DIR` | persistence root | `../parity-data` relative to the project root, i.e. `D:\Code\Parity\parity-data` |

The default data directory is computed from the compiled file's location, so the whole `D:\Code\Parity` tree can move as a unit. Logging goes to stderr only; stdout is the MCP channel. There is no `PARITY_LEAGUE` variable (early designs promised one; it was never built). `scripts/capture-fixtures.mjs` uses a different variable, `PARITY_API_BASE_URL`.

**Reuse by other projects.** `parity-synergy` depends on this package via `file:../parity-mcp` and imports from the `exports` map (section 8).

## 2. League support and data source

The API is public read, no auth. Endpoints used (`src/data/api.ts`):

| Endpoint | Used for |
|---|---|
| `GET /api/leagues` | league registry, cached per source instance |
| `GET /api/<id>/games` | game list (no dates, no stats, no points) |
| `GET /api/<id>/games?includePoints=true` | list with points; used only when a `date` filter is requested |
| `GET /api/<id>/games/<gameId>` | full game: points, events, per-player `stats` |
| `GET /api/<id>/teams` | rosters with `is_open` (division), fetched tolerantly |
| `GET /api/<id>/weeks` | exposed on the source (`getWeeks`) but not used by any tool |

Never used: `/schedule` (upcoming games only, useless for history), `/export` (team-name join is fragile and its games carry no `stats`/`pay`), `/players`, `/stats`, and the admin endpoints (`POST/PUT/DELETE`, `/import`, `/zuluru_sync`).

**Support gate.** Only leagues with `statValues: "v2"` are supported. `salaryCalc` (`pro_rate`, `sum`, `sum_rate`) does not affect support, and the salary engine ignores it. `listSupportedLeagues` returns only v2 entries, in API order (the current league first), each with an optional `zuluru` link and a `displayName` that appends `[id]` when two leagues share a name. The full registry, including v1 entries, stays inside the source so a v1 request fails with `UNSUPPORTED_LEAGUE_VERSION` instead of a misleading not-found, and no game, teams, or export request is made for it.

**League resolution** (`resolveLeague`). The league id is canonical. An id reference resolves directly. A name reference resolves by exact name; a name that is a plain run of digits is treated as an id. Zero matches give `LEAGUE_NOT_FOUND`. Several leagues with the same name give `LEAGUE_NOT_FOUND` with an ambiguity message listing every candidate id and Zuluru link. At the tool layer a numeric string `league` argument becomes an id reference.

**Source seam.** `DataSource` (`src/data/source.ts`) has four methods: `listSupportedLeagues`, `listGames`, `getGame`, `getTeamRoster`. It is the seam for an alternative source. No Google Sheets adapter exists or is planned beyond the seam.

**Error codes** (`SourceError`): `UNSUPPORTED_LEAGUE_VERSION`, `LEAGUE_NOT_FOUND`, `GAME_NOT_FOUND`, `REQUEST_FAILED`. Tools surface them as `isError` results with text `{"error": <code>, "message": <text>}`; anything else is code `INTERNAL`.

**`getGame` behaviour.** Fetches the game and the teams payload. A teams failure degrades to stat lines without `isOpen`; it never fails the game. A game whose `league_id` differs from the resolved league raises `GAME_NOT_FOUND`.

## 3. Tool surface

Five tools, registered in `createParityServer` (`src/server.ts`) and asserted by `test/server.test.ts`. There is no save tool and no `parity_breakdown_game` tool: breakdowns are the skill's flow over these tools.

Shared input types: `league` is an integer or a string (numeric string means id, otherwise exact name) and is always optional; `gameId` is an integer or a string (newer leagues use UUIDs) and is required where listed.

| Tool | Inputs | Description (from code) | Returns |
|---|---|---|---|
| `parity_list_leagues` | none | List the supported v2 parity leagues. | `{ leagues: LeagueSummary[] }` |
| `parity_list_games` | `league?`, `week?` (int), `date?` (string) | List games in supported parity leagues, optionally by league, week, and date. | `{ games: GameSummary[] }` |
| `parity_get_game` | `league?`, `gameId` | Get one canonical game payload with salary ledger, score timeline, story facts, narrative shape, interactions, and player context (substitutes, trade debuts, returns, first appearances, former-team opponents); persists the game automatically. | `{ gameDataPath, ...FullGamePayload }` |
| `parity_get_interactions` | `league?`, `gameId` | Get teammate and opponent interaction pairs for one canonical game. | `{ teammatePairs, opponentPairs }` only |
| `parity_get_point_stats` | `league?`, `gameId` | Get per-player per-point stat counts derived from the event stream, plus game-wide totals. | `PointStatsPayload` |

Details:

- **`GameSummary`**: `leagueId`, `id`, `week`, `status`, `date` (null when absent), `homeTeam`, `awayTeam`, `homeScore`, `awayScore`. The points payload is always dropped. With no `league`, every supported league is listed. `week` filters list rows in memory. `date` switches to the `includePoints=true` list and keeps rows whose `date` field equals the string exactly. Whether and in what format the API populates that field is unverified; the tests only check that the call is made.
- **`parity_get_game`** returns the absolute `gameDataPath` plus the full payload, and writes the same payload to disk (section 6). With no `league`, the supported leagues are probed in order (`gameForLeague`). Only `GAME_NOT_FOUND` from a league moves the probe on; any other failure propagates unchanged so callers see the real error class. The payload's `game.id` must match the requested id (string comparison).
- **`parity_get_interactions`** returns only `teammatePairs` and `opponentPairs` from the interactions stage, not the whole `InteractionsPayload` (`exposures` and `warnings` are omitted; they remain inside `parity_get_game`). It does not persist.
- **`parity_get_point_stats`** is computed on demand from the canonical payload and is not part of `FullGamePayload` or the persisted file. It does not persist.
- All three game tools go through `gameForLeague`, so each assembles the full payload, including the prior-week list fetch for `playerContext`.

## 4. Payload model

### 4.1 Base `GamePayload` (`src/domain/types.ts`)

Produced by `canonicalizeGame` (`src/data/normalize.ts`). Stable and canonical; raw spellings are preserved and nothing is silently corrected.

```
GamePayload
  schemaVersion: 1
  league: { id, name, statValues: "v2", lineSize, salaryCalc }   // no zuluru/displayName here
  game: { id, week, status, date (always null), homeTeam, awayTeam, homeScore, awayScore,
          homeRoster, awayRoster (raw refs), points: Point[] }
  stats: PlayerStatLine[]
  quality: { warnings: QualityWarning[] }
```

- `Point`: `pointNumber` (1-based by recorded order), `offensePlayers` and `defensePlayers` as `PlayerRef { raw, name, isSubstitute }` exactly as recorded (extra, missing, or duplicate players are kept), `durationSec`, `events`.
- `Event`: `type` (`PULL | PASS | POINT | DEFENSE | THROWAWAY | DROP`), `firstActor`, `secondActor` (absent keys and `null` both become `null`), raw `timestamp`, `timestampLocal`, `timestampSec`. An unrecognized event type is coerced to `PASS`.
- `durationSec`: last minus first usable non-PULL timestamp; `null` with fewer than two usable timestamps; a real zero stays zero.
- Timestamps use a deliberate parser (`parseLocalTimestamp`) for `M/D/YYYY, h:mm[:ss] AM|PM` as naive local time. No generic date inference; unparseable input gives `timestampSec: null`.
- `PlayerStatLine`: `raw`, `name`, `isSubstitute`, the ten counting stats, `callahan`, `oPointsFor/Against`, `dPointsFor/Against`, `pointsPlayed`, `pay`, `team`, optional `isOpen`. Fields the API also sends (`salary_per_point`, efficiencies) are not carried.
- `game.date` is always `null` in the canonical payload. Dates exist only on list rows when the API supplies them.

### 4.2 `FullGamePayload` (`src/server.ts`)

`GamePayload` plus the derived stages, assembled by `assembleFullGame` (pure; the input is never mutated) and `gameForLeague`:

| Field | Stage | Source |
|---|---|---|
| `salaryLedger` | salary | `buildSalaryLedger`, section 5 |
| `timeline`, `storyFacts` | score story | `buildScoreTimelineAndStoryFacts` (`engine/timeline.ts`) |
| `narrative` | story shape | `buildNarrative` (`engine/narrative.ts`) |
| `interactions` | pairs | `buildInteractions` (`engine/interactions.ts`), needs the ledger |
| `playerContext` | roster transitions | `buildPlayerContext` (`engine/playerContext.ts`), needs prior-week list rows |

`assembleFullGame` returns everything except `playerContext`, which `gameForLeague` attaches because it needs the source.

**Timeline and story facts.** `ScoreTimelineItem`: `pointNumber`, `scoringTeam`, `scorer`, `holdOrBreak` (`HOLD | BREAK | null`), `homeScore`, `awayScore` (running, advancing only on attributed points). `GameStoryFacts`: `finalPoint`, `leadChanges` (a list of `LeadItem`, not a count; a first lead out of a tie is not a change), `scoringRuns` (every run of consecutive attributed points by one team, one-point runs included), `largestLead` (earliest instance wins ties), `largestComeback` (`{ team, maxDeficit, comebackCompletedAt }` for the eventual winner only, null for a tie or a team that never trailed). Scorer-to-side mapping falls back to roster membership when the stats-recorded team name differs from the header name.

**Narrative** (`NarrativePayload`):

- `halves`: `{ secondHalfStartPoint, firstHalfReceiver, secondHalfReceiver }`, or `null`. Requires exactly two PULL events in the game (each team pulls once) and a resolvable offence-line team for each pull's point. Anything else is `null`: a guessed receiver would let the writer state a false half transition.
- `stretches`: classified over the timeline's scoring runs. Consecutive length-1 runs that alternate between exactly two teams form a block: `on-serve` if every point in it was a HOLD, otherwise `trades`. Every other run is a `run` stretch carrying its team. Each stretch has `startPointNumber`, `endPointNumber`, `half` (`1 | 2 | "spans" | null`), and per-stretch `scorers` tallies (null scorers skipped).
- `conversions`: per team, `breakChances` (points started on defence and not won by a break: the other team's HOLD, or this team's BREAK), `breakConversions` (this team's BREAKs), `longestHoldStreak` (`{ length, start, end }`, null under 2; an opponent BREAK or an unattributed point resets it, a team's own BREAK does not), `survivedHalfBoundary`.
- `pointNotes`: one per point with `completions`, `longestGapSec` (between non-PULL events; the pull's flight time is never a stoppage; null on any missing timestamp), `terms`, and the possession-chain fields (section 7). `terms` holds at most one of `callahan` (the scorer made the last block and no pass followed) or `double-happiness` (same, with at least one pass after). The old `transition` and `clean-possession` terms are retired.
- `universePoint`: true when the game entered its final attributed point tied (needs at least two attributed points).

**`playerContext`** (`PlayerContextBlock`): `substitutes` (`{ player, team | null }`), `transitions`, `priorDataAvailable`, `note`. It is derived server-side from registered (non-substitute) roster appearances in earlier weeks of the same league, using list rows (no per-game fetches). Week 1 never fetches. A list failure degrades to `priorDataAvailable: false` with a one-sentence `note` rather than failing the request. Editorial rulings, in short: franchise identity is the parenthesised captain label (so a mid-season rename is not a trade); an `(S)` substitute stint is never team membership and never grounds a debut, return, former-team, or first-appearance claim; absence of data is never converted into a claim, and unaccounted earlier weeks suppress first-appearance rows and are named in `note`; the server reports facts and the writer decides what earns words, with no quotas or thresholds. The full rules, row semantics, and inclusion criteria live in `docs/superpowers/specs/2026-11-24-recap-player-context-design.md`, with build steps in `docs/superpowers/plans/2026-11-24-recap-player-context.md`. This file does not duplicate them.

**Interactions** (`InteractionsPayload`): `teammatePairs` and `opponentPairs` (`InteractionPair`: `playerA`, `playerB`, `kind`, `pointsTogether`, `salaryPoints`), `exposures` (`PlayerExposure`: `name`, `teamIndex` 0 home or 1 away, `exposures` point count, `teamSource`), and `warnings`. Each `PairSalaryPoint` carries `pointNumber`, the raw recorded `line`, `roleA` and `roleB` (`offense | defense | null`), the point's `durationSec`, and `salaryA` and `salaryB` from the ledger. There are no per-pair seconds totals; duration is per point. Pairings come only from the raw recorded lines: event actors outside the lines create no pair and no exposure, lines are never trimmed to `lineSize`, a duplicate within a row warns and pairs once, and a player on both rows of a point counts once for exposure. Players with an unresolved team get no exposure and a warning. The pair salary figures are an association summary (what each earned while paired), not a causal impact number.

**Point stats** (`PointStatsPayload`, `engine/pointStats.ts`): `points` (per point, per recorded line player or event actor: `name`, `isSubstitute`, `counts`, `touches`), `totals` per player, and `warnings`. Counts use the API's snake_case dimensions: `goals`, `assists`, `second_assists`, `d_blocks`, `completions`, `catches`, `drops`, `throw_aways`, `threw_drops`, `pulls`. Rules mirror the salary engine's event semantics (section 5). `touches` counts every event a player acted in, both actors, PULL included. Identity is case-insensitive with terminal `(S)` stripped; a player on both lines of one point gets one entry, taking the offence recording. Warnings: `POINT_STATS_MISSING_EVENT_ACTOR`, `UNMATCHED_DROP`, `DROP_WITHOUT_PASS`.

## 5. Salary rules and normalization

The salary ledger is derived locally from events with a flat project rule table, then reconciled against the API's `stats.pay`. The ledger is `{ rulesName: "parity-v2", rulesVersion: 1, points, totals, warnings }`. Each point has `playerSalaries` with per-event `SalaryComponent`s (`ruleName`, `amount`, `eventIndex`, `actor`); every recorded line player and every event actor gets a per-point entry (actors outside the lines earn event-specific salary only).

| Rule | Trigger | Amount |
|---|---|---|
| GOAL | POINT `firstActor` | +10,000 |
| ASSIST | `firstActor` of the PASS immediately before a POINT scored by its receiver | +10,000 |
| SECOND_ASSIST | `firstActor` of the PASS before that assist pass, when the two events before the POINT are both PASS | +8,000 |
| DEFENSE | DEFENSE `firstActor` (a Callahan earns no extra bonus) | +8,000 |
| COMPLETION | PASS `firstActor` | +500 |
| CATCH | PASS `secondActor` | +500 |
| HOLD | each offence-line player when the scorer is on the offence line | +1,000 |
| BREAK | each defence-line player when the scorer is on the defence line or on neither line | +2,000 |
| THROWAWAY | THROWAWAY `firstActor` | -5,000 |
| THREW_DROP | `firstActor` of the event immediately before a DROP, whatever its type | -1,000 |
| DROP | DROP `firstActor` | -4,000 |

Notes:

- PULL earns nothing. The assist pass earns the thrower COMPLETION and ASSIST and the receiver CATCH. A PASS followed by a DROP by its receiver earns neither COMPLETION nor CATCH; the DROP event carries the docks.
- The threw-drop provider is the preceding event's first actor even when that event is a DEFENSE (blocked, then dropped) or another DROP (chained drops). This was verified against the live API's pay for league 25 games `32e9486f` and `31875fed`. A DROP with no pass to the dropper before it also raises `DROP_WITHOUT_PASS`.
- A scorer on neither recorded line (a mid-point substitute missing from the saved arrays) still pays the recorded defence line BREAK and no offence bonus. This was verified against all 154 games of leagues 20 to 24; the earlier behaviour, awarding nothing, made reconciliation fail on those games.
- Identity is case-insensitive with terminal `(S)` stripped, so `Nadine Cann` and `Nadine cann` merge.
- Totals: every stats row gets a total. A derived total that differs from `stats.pay` raises `SALARY_RECONCILIATION_MISMATCH`; nothing is silently repaired. A player who earned salary but has no stats row raises `SALARY_UNKNOWN_PLAYER`. Other ledger warnings: `SALARY_MISSING_EVENT_ACTOR`, `UNMATCHED_DROP`, `DROP_WITHOUT_PASS`.
- The rules are authoritative for supported v2 leagues regardless of `salaryCalc`. They were audited against API `pay` for 390 player-game rows over 18 league 24 games, and the fixtures assert exact reconciliation with no warnings for games 1000, 1001, and 861 (`test/salary.test.ts`).
- `pairSalary` (exported from the salary module) sums two players' ledger totals over a set of shared points.

**Identity and team resolution** (`src/data/normalize.ts`). `normalizePlayerRef` trims whitespace and strips only a terminal `(S)`; the raw string is preserved separately. Matching is case-insensitive. Accents are never altered and alternate spellings are never fuzzy-matched. `resolvePlayerTeam` returns `{ team, teamSource }` by precedence: valid `stats.team` (a missing, blank, or "Unknown" value is invalid data, not an assignment), then roster membership, then unanimous known line-majority, then explicit `unknown`. It is pure and never touches warnings.

## 6. Data storage and index layout

`persistCanonicalGame(payload, dataDir)` (`src/data/persistence.ts`) is called by `parity_get_game` only. The layout is flat:

```
<dataDir>/
  index.json
  games/<gameId>.json          // the FullGamePayload, 2-space pretty JSON
```

`index.json`:

```
{ "schemaVersion": 1,
  "games": { "<gameId>": { "gameId": "...", "gameDataPath": "games\\<gameId>.json", "analysisPaths"?: ["..."] } } }
```

- `gameDataPath` in the index is relative to `dataDir`. The tool result's `gameDataPath` is the absolute path.
- Writes are atomic (temp file plus rename; temp removed on failure) and ordered save-then-index. The index entry is merged from the on-disk index and spread over any existing entry, so `analysisPaths` (owned by the skill) survive a re-persist. A crash between the two writes loses nothing; the next call repairs the index. Re-persisting the same payload is byte-identical.
- The server never reads or writes analysis files. Their layout is the skill's concern.
- The key is `String(game.id)` alone. There is no league segment, and no date, week, teams, or players in the index entry. The code does not check for cross-league id collisions (unverified whether numeric ids can collide across leagues; UUIDs cannot).
- Persistence is file-based only. No database.

## 7. Quality, possession chains, and `isOpen`

**Quality report** (`qualityReport`, the sole owner of `quality.warnings`; computed once at the end of `canonicalizeGame`):

| Code | Meaning |
|---|---|
| `PLAYER_ON_BOTH_LINES` | one identity on both lines of a point |
| `LINE_SIZE_MISMATCH` | a line's length differs from the league `lineSize` |
| `DUPLICATE_LINE_PLAYER` | an identity repeated within a line |
| `ACTOR_OUTSIDE_LINES` | an event actor on neither recorded line |
| `LINE_EVENT_DISAGREE` | the event chain's possession parity contradicts the line-based HOLD/BREAK |
| `SUBSTITUTE_STATUS_CONFLICT` | same identity recorded with and without `(S)` in one game |
| `NORMALIZATION_COLLISION` | one identity recorded with spellings differing only by case |
| `SUBSTITUTE_NOT_ON_ROSTER` | an `(S)` player absent from both rosters |
| `UNRESOLVED_PLAYER_TEAM` | no valid stats team, no roster, no unanimous line-majority |

Warnings are structured data, never console output. Salary, interactions, and point stats carry their own warning lists (sections 4 and 5); the early designs' "missing date" and "score-assignment ambiguity" warnings do not exist.

**Possession chains** (`src/domain/possessionChain.ts`). `possessionChain(events)` walks a point's events up to the first POINT and returns `possessionCount`, `scoringPossessionLength` (passes in the scoring possession), `scoringPossessionIndex`, `turnoversBeforeGoal`, and `passesAfterLastTurnover`. Possession 1 belongs to the offence-line team and alternates at each turnover moment. A THROWAWAY immediately followed by a DEFENSE is one moment (one possession change); a standalone THROWAWAY, a DROP, and an unpaired DEFENSE each change possession once. Events after the first POINT are ignored. Without a POINT event the counts are still reported but the scoring fields are 0. The same function feeds narrative `pointNotes` and the `LINE_EVENT_DISAGREE` check: an odd scoring index means the scoring team held the disc at the start, so it must agree with a HOLD label. On disagreement the line-based label stays authoritative and the warning tells the writer to state no hold or break for that point. This was observed with mid-point substitutions. The shared `attribution` function (scoring team, scorer, HOLD/BREAK) lives in `normalize.ts` and is used by both the timeline and the quality stage so they cannot drift.

**`isOpen`.** `getGame` fetches `/api/<id>/teams` and `buildGenderMap` builds a lower-cased, `(S)`-stripped name to boolean map from each player's `is_open` (`true` Open, `false` Women). `canonicalizeGame` sets `isOpen` on matching stat lines. It is absent, meaning unknown, when the teams call fails, the player is on no league roster, or the player is claimed with conflicting divisions (the conflict drops the player; it is never guessed). This is source-provided data, not inference: the project still forbids fuzzy or guessed gender, and early designs listed gender analysis as out of scope. The skill's own prose rules decide whether division labels appear in a recap (its self-check forbids them).

**Shared player identity overlay** (`src/data/identity.ts`, exported as `./data/identity`). `parity-data/player-identities.json` is the canonical alias and division overlay: version 1, `identities[]` with `canonical`, optional `aliases`, `division` (`open` or `women`), and `status` (`confirmed` or `tentative`). Keys and aliases are normalized with `normalizePlayerRef` (lower-case, terminal `(S)` stripped). Duplicate keys across entries are an error. `parsePlayerIdentities` returns a map from every key to `{ canonical, division, status }`; `loadPlayerIdentities(path?)` defaults to `<sibling parity-data>/player-identities.json` and honours `PARITY_DATA_DIR`. The overlay is read-time data and never rewrites a store. Consumers use it for alias merges and division corrections instead of duplicating those rules; an unlisted player stays as the source recorded them.

## 8. Build, scripts, and tests

`package.json`: name `parity-mcp`, version `0.1.0`, `type: module`, dependencies `@modelcontextprotocol/sdk` 1.30.0 and `zod` ^3.25.48, dev `typescript`, `tsx`, `vitest` 4.1.10, `@types/node`.

| Script | Command |
|---|---|
| `dev` | `tsx watch src/index.ts` |
| `build` | `tsc` (`rootDir: src`, `outDir: dist`, NodeNext) |
| `start` | `node dist/index.js` |
| `test` | `vitest run` (`test/**/*.test.ts`, node environment) |
| `type-check` | `tsc --noEmit` |
| `fixtures:capture` | `node scripts/capture-fixtures.mjs` |

**Library surface.** `src/lib.ts` re-exports `domain/types`, `data/source`, `data/api`, `data/normalize`, `engine/salary`, `engine/pointStats`, `engine/interactions`, and `server`. `main` and `types` point at `dist/lib.js`. The `exports` map exposes `.`, `./lib`, `./server`, `./engine/salary`, `./engine/pointStats`, `./engine/interactions`, `./data/api`, `./data/source`, `./data/normalize`, `./data/identity`, `./domain/types`. Timeline, narrative, playerContext, persistence, and possessionChain have no subpath export (their types surface through `./server`).

**Tests.** Tests use captured fixtures, never the network; synthetic payloads cover edges the captures lack. Only `scripts/capture-fixtures.mjs` calls the API.

- Fixtures in `test/fixtures/captures`: `leagues.json`, `teams-24.json`, `games-24.json`, and full games `game-1000`, `1001`, `1002`, `1008`, `1013` (league 24, "Winter Indoor Parity 2026") and `game-861` (league 20).
- Roles: 1000 is the canonical salary, interactions, and persistence fixture; 1001 has `(S)` stats keys and the `Nadine Cann` casing case; 1002 holds `Sam Lanesmith(S)`, whose `stats.team` is `Unknown` and who resolves to a team through line-majority; 1008 is the comeback (home wins 20-19, `maxDeficit` 4); 1013 anchors narrative stretches and point stats; 861 holds a point scored from outside both recorded lines, which no league 24 capture has.
- Files: `normalizePlayerRef`, `identity` (overlay parsing, normalization, duplicate rejection, default path), `canonicalGame` (including `buildGenderMap` and `isOpen` attachment), `salary` (rules, reconciliation for 1000/1001/861, `pairSalary`), `timeline`, `narrative`, `interactions`, `pointStats`, `api` (resolver, endpoint set, `isOpen`, teams failure degradation, UUID ids), `persistence`, `server` (tool names, probe error semantics), `playerContext`, `server.playerContext`, and `leagueResolution`.
- `test/leagueResolution.test.ts`: numeric string means id (for leagues and for game lookups), non-numeric name resolves exactly, duplicate names give an actionable ambiguity error and stay reachable by id, `listSupportedLeagues` exposes `zuluru` and a per-id-unique `displayName`.
- `test/narrative.test.ts`: half boundary from exactly two pulls (null for 0, 1, or 3, or an unresolved offence line), gap detection excluding the pull, callahan and double-happiness classification, possession-chain fields and the `LINE_EVENT_DISAGREE` parity warning, stretch partitioning, `half` assignment including `"spans"`, conversion and hold-streak rules, and `universePoint`.

## 9. Decisions and why

- **MCP owns arithmetic, skill owns prose.** Every figure comes from the server so the writer cannot hallucinate numbers. Consequence: no salary, timeline, or conversion maths in the skill, and the skill reads facts rather than recomputing them.
- **No save tool.** `parity_get_game` persists automatically. Manual re-emission of a large payload by the model would be slow and corruption-prone.
- **No Sheets adapter beyond the `DataSource` seam.** The first handover planned a Sheets fallback while the API was down; the API returned and the path was dropped. The old .NET `ParityAnalysis` app is reference only, never a dependency.
- **v2 games only.** v1 data has different stat semantics. v1 requests fail loudly with `UNSUPPORTED_LEAGUE_VERSION` and `parity_list_leagues` never shows them.
- **No fuzzy identity.** Only trim, terminal `(S)` strip, and case-insensitive matching. No accent changes, no nearby-spelling merges, no gender or team guessing. Ambiguity becomes `unknown` plus a warning.
- **Teams are season-scoped.** Teams are disbanded at season end and re-formed, so a returning player says nothing about a team name. Cross-season team-name joins are forbidden as a historical anchor, and the league id is the season. Within a season a team can be renamed (`Team Des (Des)` became `Swing Break (Des)`), so franchise identity uses the captain label.
- **Salary rules: reversed twice.** The 2026-10-10 design adopted the project's flat rule table. The 2026-10-11 handover declared it a Sheets-era heuristic, obsolete, and made API `pay` authoritative with no local recomputation. The 2026-10-23 revision re-adopted the flat table after auditing 390 player-game rows over 18 league 24 games against API `pay`, so the server can attribute salary to events. API `pay` is not discarded: it is the reconciliation check, and any mismatch is a visible warning. Later fixes (drop provider, outside-line scorer) came from the same reconcile-against-pay loop.
- **Interactions get a dedicated tool; point stats get one too.** `parity_get_game` is kept from bloating with every derivation. The interactions stage still lives on the full payload; the tool returns only the pairs. Point stats are tool-only. The fifth tool, `parity_list_leagues`, is cheap discovery.
- **League registry, not season arithmetic.** The default is the first supported league from the API; callers override by id or name. Storage was designed league-keyed and is flat in practice (section 6).
- **Early return-shape promises dropped.** `bucksRanking`, name-keyed stats with efficiencies, per-pair seconds totals, `InteractionsPayload` with `leagueId`/`gameId`/`players` from `parity_get_interactions`, and `PARITY_LEAGUE` were all proposed and not built.
- **PlayerContext rulings** are recorded in section 4.2 and the 2026-11-24 design.

## 10. Landmines and known quirks

- **Temporary API URL.** The default worker URL is a temporary Cloudflare worker (public read, no auth, OpenAPI at `/openapi.json`, Swagger at `/docs`). Keep it in the one constant in `src/index.ts`; set `PARITY_API_URL` to override.
- **API shape.** `/games` has no dates and no stats; only `/games/<id>` has `stats`. `/schedule` is upcoming-only. `/export` has no `stats`. Events carry no free-text description. Leagues 21 and 22 omit `secondActor` on single-actor events where 23 and 24 send `null`; the canonicalizer handles both.
- **Rebuild before use.** The registered server runs `dist/index.js`. A stale `dist` serves old behaviour.
- **Flat index id collisions.** See section 6.
- **Credential.** The old `ParityAnalysis` .NET app keeps a live Google Sheets API key in plaintext in `appsettings.json`. Rotate it. It is not needed by this project and no credentials belong in this repo or the skill.
- **PowerShell 5.1 and accents.** The 5.1 console garbles accented names (for example `Jérémie`) when reading UTF-8; the JSON is fine. Avoid `Get-Content` round-trips on fixtures where accents matter. For downloads use `Invoke-WebRequest -UseBasicParsing -OutFile`.
- **Unknown event types.** An event type outside the six known values is coerced to `PASS`.
- **Player context cost.** Each game tool call for week 2 or later fetches the league's plain game list, even `parity_get_interactions` and `parity_get_point_stats`.
- **Data quirks the code tolerates.** Name-case variants, `(S)` players missing from rosters or with `stats.team` equal to `Unknown`, non-uniform line sizes, event actors off both lines, mid-point substitutions that make lines and events disagree.

## 11. Doc history

This file supersedes four 2026-10 documents, now replaced by it: the 2026-10-10 design, the 2026-10-10 and 2026-10-11 handovers, and the 2026-10-24 implementation plan. Their still-true content is folded into the sections above. They were partly stale (four tools, a league-keyed store, `PARITY_LEAGUE`, the interactions shape, a wrong repo path and build output path) and contradicted each other on salary.

The 2026-11-24 player-context pair remains authoritative for the editorial rules and test intent of `playerContext`:

- `docs/superpowers/specs/2026-11-24-recap-player-context-design.md`
- `docs/superpowers/plans/2026-11-24-recap-player-context.md`
