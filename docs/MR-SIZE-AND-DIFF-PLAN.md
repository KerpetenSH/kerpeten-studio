# MR sizes and the MR changes view

Implementation plan, 2026-12-29. Written to be built in one pass, in the order of section 6.

**Rules for the implementer**

- No code comments of any kind in `.ts` or `.css` files: no `//`, no `/* */`, no doc comments. `bun run check` fails on
  them in `.ts`. Pass this rule on verbatim to any sub-agent.
- `dependencies` stays empty.
- Text from a platform reaches the page only through `h()`, `replaceContent()` and `renderMarkdown()` from
  `src/ui/core/dom.ts`. Never `innerHTML`, never an inline `style` attribute (the CSP blocks it).
- `public` / `private` on every class member, blank lines between statements, English text only.
- When something is missing or cut, say so on screen. Never show a partial result as if it were whole.
- Baseline before the work: `bun run check` passes on 69 files, `bun test` passes 20 tests.

**What was checked, and how**

| Claim | Evidence |
|---|---|
| The GitHub list has no sizes | Live `gh api repos/cli/cli/pulls`: `additions`, `deletions`, `changed_files` are absent |
| The cache is wrongly marked as complete | The local `studio.db`: 7 GitHub rows, 7 have `details_head_sha = head_sha`, 6 have `additions` NULL |
| One GraphQL call sizes a page of PRs | Live on `cli/cli`: rate limit cost 1 |
| The same on GitLab | Live on `gitlab-org/gitlab`: 100 MRs in one call, no complexity error, no null stats |
| The GitLab list has neither `changes_count` nor `diff_refs` | Live on `gitlab-org/cli` |
| Both CLIs exit 1 on a GraphQL error | Live, with a bad field on GitLab and an unknown repository on GitHub |
| The diff parser in 4.3 is right | Compared with `git --numstat` on 626 real file diffs, 0 differences |
| The SQL in 2.3 is right | Run on `bun:sqlite` for the four cases listed there |
| **Not checked** | GitLab `fileCount` above 100 files. See the manual checks in 6.3 |

---

## 1. Why the sizes are missing

### 1.1 GitHub: the row is marked complete before it is

1. `GitHubClient.listOpen` calls `repos/{path}/pulls?state=open`. That answer has no sizes, so `toMergeRequest` sets
   `additions`, `deletions` and `changedFiles` to `null`.
2. `MergeRequestService.listOpen` then writes the rows with:

   ```ts
   detailsHeadSha: mr.additions !== null || mr.baseSha !== null ? mr.headSha : null,
   ```

   GitHub always sends `base.sha`, so every row is marked as having its details.
3. `hydrateDetails` runs **after** that write. It reads the row back, finds `existing.detailsHeadSha === mr.headSha` and
   `existing.baseSha !== null`, and skips it. On GitHub it therefore never loads anything.

The only rows with a size are those where `fetchFreshDetail` ran, which happens on a review run or a posted comment.

### 1.2 GitLab: the client never has the numbers

1. The list has no `changes_count` and no `diff_refs`, so `hydrateDetails` does run there.
2. The detail has `changes_count` but no line counts. `GitLabClient.toMergeRequest` hard-codes `additions: null` and
   `deletions: null`.
3. `changes_count` is a string and can be `"100+"`. The `/^\d+$/` check turns that into `null`, which is correct but
   leaves the row empty.

So GitLab rows show at most a file count, never `+/-`.

### 1.3 Problems in the same path

| Problem | Where | Effect |
|---|---|---|
| Old sizes survive a push | `COALESCE(excluded.additions, merge_requests.additions)` in both upserts | After a push the row shows the previous commit's size as current |
| Hydration stops at 20 MRs | `needsDetail.slice(0, 20)` | Later rows stay empty, with no message |
| Hydration hides errors | `catch { continue; }` | Nobody learns why a size is missing |
| One detail read makes the whole list "fresh" | `latestFetchedAt` is `MAX(fetched_at)`, and `upsertOne` sets `fetched_at` | Opening one MR delays the next list refresh by 60 seconds. The changes view would trigger this all the time |
| A slow list can land in the wrong project | `refreshMergeRequests` in `src/ui/main.ts` does not re-check the project | After a quick project switch the old project's MRs appear |
| The row hides the gap | `renderMrRow` shows `relativeTime(...)` when there is no size | Users see a time where the size belongs |

The end-to-end test missed all of this because its fake `gh` returns `additions` in the **list** answer, which the real
API never does. Section 6 corrects the fixture.

### 1.4 The fix: one GraphQL call per 100 MRs

Keep the REST list. Next to it, ask GraphQL for the sizes of all open MRs. Remove `hydrateDetails`.

| | Today | New |
|---|---|---|
| Calls per refresh, up to 100 MRs | 1 plus up to 20 | 2, in parallel |
| `+/-` on GitLab | Never | Yes |
| MRs beyond the 20th | Empty | Sized |
| `"100+"` | Unknown | `fileCount` is a plain integer |

Rejected options:

- **REST detail per MR**: many calls, and GitLab still has no line counts.
- **Counting from every MR's diff**: downloads every diff just to draw a list.
- **Local `git diff --numstat`**: needs a fetch of every MR head.

If GraphQL fails, the list still loads, a notice gives the reason, and the affected rows say "Size unavailable". There is
no hidden second method.

---

## 2. Data model and shared types

### 2.1 Meaning of `details_head_sha`

From now on `details_head_sha` means: *`additions`, `deletions` and `changed_files` are all known and belong to this
commit*. It is written only when all three are numbers.

### 2.2 Migration 2, `src/storage/Database.ts`

```ts
const MIGRATION_2 = `
UPDATE merge_requests
SET additions = NULL, deletions = NULL, changed_files = NULL, details_head_sha = NULL;

CREATE TABLE merge_request_lists (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  fetched_at TEXT NOT NULL,
  size_problem TEXT
) STRICT;
`;

const MIGRATIONS: readonly string[] = [MIGRATION_1, MIGRATION_2];
```

- All sizes are cleared because a stored size may belong to an older commit (1.3) and the two cases cannot be told
  apart. This is cached data and comes back with the next list.
- `merge_request_lists` starts empty, so every project refreshes on first open and shows sizes at once.
- No change to `posted_comments`. A manual line comment fits the existing checks: `kind = 'line'`, `source = 'custom'`,
  `run_id`, `finding_id` and `fingerprint` NULL.
- Diffs are not stored in SQLite (3.4).

### 2.3 `src/storage/MergeRequestRepository.ts`

Move the duplicated upsert into one `UPSERT_SQL` constant used by both methods. Replace the four `COALESCE` lines for
`additions`, `deletions`, `changed_files` and `details_head_sha`:

```sql
additions = CASE
  WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.additions
  WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.additions
  ELSE excluded.additions END,
deletions = CASE
  WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.deletions
  WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.deletions
  ELSE excluded.deletions END,
changed_files = CASE
  WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.changed_files
  WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.changed_files
  ELSE excluded.changed_files END,
details_head_sha = CASE
  WHEN excluded.details_head_sha = excluded.head_sha THEN excluded.details_head_sha
  WHEN merge_requests.details_head_sha = excluded.head_sha THEN merge_requests.details_head_sha
  ELSE NULL END,
```

| Incoming row | Result |
|---|---|
| Complete size | Stored |
| Same head, no size | The known size stays |
| New head, only a file count | Old `+/-` cleared, file count stored, not marked complete |
| New head, no size | Everything cleared |

Other changes:

```ts
export interface MergeRequestListState {
  readonly fetchedAt: string;
  readonly sizeProblem: string | null;
}

public replaceOpenForProject(
  projectId: string,
  items: readonly UpsertMergeRequestInput[],
  fetchedAt: string,
  sizeProblem: string | null,
): void

public listState(projectId: string): MergeRequestListState | null

public saveSize(
  projectId: string,
  number: number,
  headSha: string,
  size: { readonly additions: number; readonly deletions: number; readonly changedFiles: number },
): void
```

- `replaceOpenForProject` also upserts the `merge_request_lists` row, in the same transaction.
- `listState` replaces `latestFetchedAt`. Delete `latestFetchedAt`.
- `saveSize` updates the three columns and `details_head_sha` with
  `WHERE project_id = ? AND number = ? AND head_sha = ?`, so it cannot write to a newer commit.

In `src/storage/ProjectRepository.ts`, `toProjectSummary` decides whether the open count is known by counting
`merge_requests` rows. Count `merge_request_lists` rows for the project instead. A project with no MRs then shows `0`
rather than unknown.

### 2.4 `src/shared/types/api.ts`

`MergeRequestRecord` does not change. Add:

```ts
export interface MergeRequestList {
  readonly items: readonly MergeRequestRecord[];
  readonly fetchedAt: string | null;
  readonly stale: boolean;
  readonly problem: string | null;
  readonly sizeProblem: string | null;
}

export type ChangedFileStatus = "added" | "modified" | "deleted" | "renamed" | "copied";

export type PatchOmission = "binary" | "no_text" | "collapsed" | "too_large";

export interface ChangedFile {
  readonly path: string;
  readonly oldPath: string | null;
  readonly status: ChangedFileStatus;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly patch: string | null;
  readonly omitted: PatchOmission | null;
}

export interface MergeRequestChanges {
  readonly mr: MergeRequestRecord;
  readonly files: readonly ChangedFile[];
  readonly fetchedAt: string;
}

export interface LineCommentRequest {
  readonly requestId: string;
  readonly headSha: string;
  readonly file: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly body: string;
}
```

- `oldPath` is set only when it differs from `path`.
- Exactly one of `patch` and `omitted` is non-null.
- `mr.changedFiles` is the platform's own total. If it is larger than `files.length`, the list is incomplete and the UI
  says so (4.4).
- `MergeRequestList` replaces `MergeRequestListResult` in `MergeRequestService.ts` and the inline type in
  `StudioApi.listMergeRequests`.

### 2.5 `src/shared/MergeRequestSize.ts` (new)

```ts
export type SizeLabel = "XS" | "S" | "M" | "L" | "XL";

const LIMITS: readonly (readonly [SizeLabel, number])[] = [
  ["XS", 10],
  ["S", 50],
  ["M", 250],
  ["L", 1000],
];

export function sizeLabel(additions: number, deletions: number): SizeLabel {
  const lines = additions + deletions;

  return LIMITS.find(([, limit]) => lines < limit)?.[0] ?? "XL";
}
```

XS is 0–9 changed lines, S 10–49, M 50–249, L 250–999, XL 1000 or more.

---

## 3. Platform and service layer

### 3.1 `src/platform/PlatformClient.ts`

```ts
export interface PlatformMergeRequestStats {
  readonly headSha: string;
  readonly baseSha: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}
```

Add to `PlatformClient`:

```ts
listOpenStats(target: PlatformRepoTarget): Promise<ReadonlyMap<number, PlatformMergeRequestStats>>;
```

Extend `PlatformDiffFile` and keep its existing fields, because `CommentPoster`, `ReviewRunner` and `GitLabClient` use
them:

```ts
readonly status: ChangedFileStatus;
readonly additions: number | null;
readonly deletions: number | null;
readonly binary: boolean;
```

### 3.2 `src/platform/GitHubClient.ts`

`listOpenStats` splits `target.path` into owner and name and loops over pages:

```graphql
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { number headRefOid additions deletions changedFiles }
    }
  }
}
```

```ts
["gh", "api", "--hostname", target.host, "graphql",
  "-f", `query=${STATS_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`,
  ...(cursor === null ? [] : ["-f", `cursor=${cursor}`])]
```

- Use `-f`, not `-F`. `-F` converts values and reads files for values that start with `@`.
- Timeout 30 seconds, so a hanging size call cannot hold the list for two minutes.
- Throw `PlatformCallError` on a non-zero exit, a timeout, a missing `data.repository`, or `hasNextPage` with no
  `endCursor`.
- `baseSha` is `null` here. The REST list already has it.

`getDiffFiles` keeps its endpoint and fills the new fields:

| Field | Source |
|---|---|
| `status` | `added`, `renamed`, `copied` as they are, `removed` → `deleted`, everything else → `modified` |
| `additions`, `deletions` | The numbers from the entry, else `null` |
| `tooLarge` | Unchanged: no `patch` but `changes > 0` |
| `binary` | `false`. GitHub does not say, see `no_text` in 3.4 |

### 3.3 `src/platform/GitLabClient.ts`

```graphql
query($path: ID!, $cursor: String) {
  project(fullPath: $path) {
    mergeRequests(state: opened, first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        iid
        diffHeadSha
        diffRefs { baseSha startSha }
        diffStatsSummary { additions deletions fileCount }
      }
    }
  }
}
```

- `iid` arrives as a string. Parse it and reject anything that is not a positive integer.
- `path` is the plain project path, not URL-encoded.
- `baseSha` is `diffRefs.startSha ?? diffRefs.baseSha`, the same rule as `toMergeRequest`. This keeps the base commit
  that `hydrateDetails` used to load.
- Skip a node whose `diffStatsSummary` or `diffHeadSha` is null. GitLab may still be preparing that diff, and the row
  says "Size unavailable".
- Same timeout and error rules as GitHub.
- `toMergeRequest` stays as it is. `"100+"` must stay `null` and must never become `100`.

`getDiffFiles` fills the new fields:

| Field | Source |
|---|---|
| `status` | `new_file` → `added`, `deleted_file` → `deleted`, `renamed_file` → `renamed`, else `modified` |
| `binary` | `diff` starts with `Binary files ` |
| `additions`, `deletions` | `null` if collapsed or too large, `0` if binary, else from `new UnifiedDiff(diff)` |

**Both clients, `apiGet`:** after the timeout check, throw when `res.truncated` is true:
`The answer for <endpoint> is larger than 20 MB`. Today a cut answer fails later as a JSON syntax error.

### 3.4 `src/platform/MergeRequestService.ts`

**`listOpen`**

- Take freshness from `mrRepo.listState(project.id)`, and return its `sizeProblem` on the cached path too.
- Load both in parallel. Only the REST list may fail the refresh:

  ```ts
  const [listed, stats] = await Promise.all([client.listOpen(target), this.readStats(client, target)]);
  ```

  `readStats` returns `{ byNumber, problem }`. On an error it returns an empty map and the message.
- Use a size only when `stat.headSha === mr.headSha`. A push between the two calls must not pair a new commit with an
  old size.
- Build every row through one private `toUpsert(projectId, mr, fetchedAt)`, also used by `fetchFreshDetail`:

  ```ts
  const complete = mr.additions !== null && mr.deletions !== null && mr.changedFiles !== null;

  detailsHeadSha: complete ? mr.headSha : null,
  ```

- Delete `hydrateDetails`.

**`getChanges(project, number, refresh)`** (new) returns `MergeRequestChanges`:

1. `before = await this.fetchFreshDetail(project, number)`. One call, always, so the head is current.
2. Build the cache key from project id, number, `headSha`, `targetBranch`, `additions`, `deletions` and `changedFiles`.
   A retargeted MR, or a base that moved the diff, gets a new key.
3. If the key is cached and `refresh` is false, return the cached files with a fresh `mr` record.
4. Otherwise read `client.getDiffFiles(target, number)`, then `fetchFreshDetail` again. If the head changed, repeat
   once. If it changed again, throw
   `new PlatformCallError("MR #<n> is receiving new commits; try again", 409)`.
5. Map to `ChangedFile[]` in platform order.
6. If every file has counts and `detail.changedFiles === files.length`, call `mrRepo.saveSize(...)` with the sums. This
   fills a GitLab row whose size was unavailable.
7. Cache the files and return `mr` from `mrRepo.getOne` with the latest-run lookup.

The cache is a `Map` in the service with at most 8 entries, dropping the least recently used. It is in memory on purpose:
no source code on disk, no cleanup, and a restart costs three calls.

`omitted` is decided in this order: `binary` → `"binary"`, `tooLarge` → `"too_large"`, `collapsed` → `"collapsed"`, empty
diff → `"no_text"`, otherwise `null`.

### 3.5 `src/platform/GitLabDiffLines.ts`

Rebuild its constructor on `UnifiedDiff` (4.3), so there is one parser. Keep the class and its methods. This fixes two
bugs that manual comments would hit:

- A GitLab diff ends with a newline, and the current code turns that into one extra line. Confirmed: for
  `@@ -1 +1 @@\n-a\n+b\n`, line 2 is reported as commentable although it does not exist.
- `hasRange` checks only the two ends, so a range across two hunks passes. Require every line from `startLine` to
  `endLine` to be present, and return `false` early when the range is longer than `this.lines.size`.

### 3.6 `src/comments/CommentPoster.ts`

Move two existing blocks into private methods, without changing behaviour:

- `requireCommentableRange(files, file, startLine, endLine)`: the two `422 not_commentable` checks.
- `finish(record, outcome)`: `markPosted` / `markUnknown` / `markFailed`, the event, and the `502`.

Then add `postLineComment(project, mrNumber, request: LineCommentRequest)`:

1. Validate before any platform call. `requestId` and `file` are non-empty strings, `headSha` is 40 hex characters, the
   lines are integers with `1 <= startLine <= endLine`, `body` is a string. Otherwise `400 invalid_request`. An empty
   body is `400 empty_body`, a long one `400 body_too_long`, as today.
2. If `getByRequestId` finds a record, return it.
3. `fetchFreshDetail`. Not open: `409 mr_not_open`. Head differs from `request.headSha`: `409 head_moved` with
   `{ viewedHead, currentHead }`.
4. `getDiffFiles` and `requireCommentableRange`.
5. `createSending` with `kind: "line"`, `source: "custom"`, and null `runId`, `findingId`, `fingerprint`.
6. `client.postLineComment`, then `finish`.

In `reconcile`, two equal texts such as "nit" on different lines would match each other. When the stored comment is a
line comment without a marker, also require `note.file === existing.file` and `note.endLine === existing.endLine`.

### 3.7 `src/server/HttpServer.ts`

| Route | Answer |
|---|---|
| `GET /api/projects/:id/merge-requests/:mr/changes` | `200 MergeRequestChanges`. `?refresh=1` skips the cache |
| `POST /api/projects/:id/merge-requests/:mr/line-comments` | `201 PostedComment` |

Put them next to `mrDiscMatch` and `mrCommentsMatch`, with the same `([1-9][0-9]*)` pattern and the same project lookup.
Both sit behind `guard.isAuthorized`, so token, `Host` and `Origin` checks, `no-store` and `nosniff` apply unchanged.
`PlatformCallError` and `CommentPostError` are already turned into answers in `handle`. No new wiring in `StudioApp.ts`.

---

## 4. Frontend

### 4.1 Navigation and state

One new view, `mr`, with three tabs. There is no drawer: diffs need the width, and the app already works with full views.

```
Active MRs ──title / "Changes"──▶ MR view ──"Run review"──▶ setup dialog ──▶ Result
     │                            [Changes | Discussion | Reviews]               │
     └──"Discuss"────────────────▶ Discussion tab     ◀──"View changes"──────────┘
```

- The MR title **always** opens Changes, reviewed or not. Today it opens the last run or the setup dialog.
- The run cell in the row still opens the last run.
- "Discuss" opens the Discussion tab. It replaces `showDiscussionModal`, which is deleted, so discussions live in one
  place and also show replies.
- The Reviews tab lists this MR's runs. Selecting one opens the existing Result view with its findings.
- The Result view gets a "View changes" button.

`src/ui/core/store.ts`:

```ts
export type RouteView = "projects" | "mrs" | "mr" | "runs" | "result" | "defaults";

export type MrTab = "changes" | "discussion" | "reviews";

export interface ActiveMr {
  readonly projectId: string;
  readonly number: number;
}
```

| New in `AppState` | Type |
|---|---|
| `activeMr` | `ActiveMr \| null` |
| `mrTab` | `MrTab` |
| `mrChanges` | `MergeRequestChanges \| null` |
| `mrChangesLoading` | `boolean` |
| `mrChangesProblem` | `string \| null` |
| `mrSizeProblem` | `string \| null` |
| `discussionsKey` | `string \| null`, replaces `discussionsMrNumber` |
| `discussionsProblem` | `string \| null` |

`discussionsKey` is `` `${projectId}:${number}` ``. Today only the number is compared, so MR 12 of one project can show
the discussion of MR 12 of another. Update `ResultView.ts` to the key too.

`src/ui/views/types.ts`, `UiController`:

```ts
openMergeRequest(projectId: string, number: number, tab?: MrTab): Promise<void>;
refreshChanges(force?: boolean): Promise<void>;
```

Remove `openDiscussionDialog`.

### 4.2 `src/ui/main.ts`

- **`openMergeRequest`**: if the project differs from the active one, select it first. Clear `mrChanges` only when the MR
  differs. Set `view: "mr"`, then load changes and discussions in parallel.
- **`refreshChanges`**: remember `activeMr` before the request and drop the answer if it changed. On failure keep the old
  changes and set `mrChangesProblem`. On success also replace that MR in `mergeRequests`, so the row shows the size.
- **`refreshMergeRequests`**: drop the answer if `activeProjectId` changed. Store `sizeProblem`.
- **`refreshDiscussions`**: set `discussionsKey` when the request starts, ignore a late answer for another key, and store
  the error in `discussionsProblem`. Today the error is swallowed.
- **`selectProject`**: clear `activeMr` and `mrChanges`. If the view is `mr`, go to `mrs`.
- **`handleEvent`, `run.state`**: call `ctrl.openRun` on a finished run only when `state.view === "result"`. Today a
  finished run pulls the user out of any view, which would interrupt reading a diff or writing a comment.
- **`renderApp`**: keep a mounted view in place, so scroll positions survive:

  ```ts
  const topBar = renderTopBar(state, ctrl);

  if (mainEl.lastElementChild === bodyView && mainEl.firstElementChild !== null) {
    mainEl.firstElementChild.replaceWith(topBar);
  } else {
    replaceContent(mainEl, topBar, bodyView);
  }
  ```

  Every `store.update`, including each toast, runs `renderApp`. Without this a large diff would be rebuilt each time.
- **Scroll**: `window.scrollTo(0, 0)` when an MR opens.

`src/ui/views/ShellView.ts`: add `mr` to `viewLabels` (`MR #<n>`), and mark "Active MRs" as current for `mr` as well.

`src/ui/core/api.ts`: add `getMergeRequestChanges(projectId, number, refresh)` and
`postLineComment(projectId, number, input)`.

### 4.3 Diff parser, `src/shared/diff/UnifiedDiff.ts` (new)

It is in `shared` because the server counts lines with it and the UI draws with it. It has no DOM use, so it can be
unit-tested. This is the version that was checked against `git --numstat`:

```ts
export interface DiffLine {
  readonly kind: "added" | "deleted" | "context";
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export interface DiffHunk {
  readonly header: string;
  readonly lines: readonly DiffLine[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export class UnifiedDiff {
  public readonly hunks: readonly DiffHunk[];

  public readonly additions: number;

  public readonly deletions: number;

  public constructor(patch: string) {
    const hunks: { header: string; lines: DiffLine[] }[] = [];
    let current: DiffLine[] = [];
    let oldLine = 0;
    let newLine = 0;
    let oldLeft = 0;
    let newLeft = 0;
    let additions = 0;
    let deletions = 0;

    for (const raw of patch.split("\n")) {
      if (oldLeft <= 0 && newLeft <= 0) {
        const match = HUNK_HEADER.exec(raw);

        if (match === null) continue;

        oldLine = Number(match[1]);
        oldLeft = Number(match[2] ?? "1");
        newLine = Number(match[3]);
        newLeft = Number(match[4] ?? "1");
        current = [];
        hunks.push({ header: raw, lines: current });
        continue;
      }

      const text = raw.slice(1);

      if (raw.startsWith("+")) {
        current.push({ kind: "added", oldLine: null, newLine, text });
        newLine += 1;
        newLeft -= 1;
        additions += 1;
      } else if (raw.startsWith("-")) {
        current.push({ kind: "deleted", oldLine, newLine: null, text });
        oldLine += 1;
        oldLeft -= 1;
        deletions += 1;
      } else if (raw.startsWith(" ") || raw === "") {
        current.push({ kind: "context", oldLine, newLine, text });
        oldLine += 1;
        newLine += 1;
        oldLeft -= 1;
        newLeft -= 1;
      }
    }

    this.hunks = hunks;
    this.additions = additions;
    this.deletions = deletions;
  }
}
```

It follows the counts in the hunk header. A deleted SQL comment (`--- text`) is therefore read as a line and not as a file
header, and a final newline adds no line. The header pattern has no `$`, because in CRLF files the header can end in `\r`.

### 4.4 `src/ui/views/MergeRequestView.ts` (new)

`renderMergeRequestView(state, ctrl)` keeps one page element per MR and returns the same element on every call. It redraws
the hero and tabs each time. The Changes pane is redrawn only when the `mrChanges` object is a different one.

**Hero**, using the existing `.hero`:

- Overline: `GITHUB · owner/repo`
- `h1`: `#284 Title`
- Meta: state or Draft tag, `@author`, `source → target`, short head SHA, size as in the row (4.6)
- Actions: `Run review` (primary, calls `openRunSetupDialog`), `Open on GitHub` / `Open on GitLab` (`api.openExternal`),
  `Refresh`, `Active MRs`

Title and size come from the list record until the changes arrive. Runs come from `state.runs`, filtered by project and MR
number, so they update live. `/api/runs` returns the latest 100 runs of the project. When the list is that long, the
Reviews tab says "Showing runs from the project's latest 100".

**Notices** above the tabs:

| Case | Text |
|---|---|
| Load failed | `Could not load changes: <reason>`, with Retry. Earlier changes stay visible |
| List head differs from the loaded head | `New commits were pushed. Refresh to see them.` |
| MR not open | `This MR is <state>. Comments and new reviews are off.` |
| `mr.changedFiles > files.length` | `Showing <n> of <m> files. The platform did not return the rest.` |
| `mr.changedFiles === null` | `Showing <n> files. The platform did not give a total.` |

**Tabs**, using the existing `.tabs`: `Changes <files>`, `Discussion <threads>`, `Reviews <runs>`.

- **Changes**: the description in a `<details>`, open when it is under 600 characters, then the `DiffPane`. An empty
  description shows "No description".
- **Discussion**: the general comment box (`id="general-comment-box"`, Write / Preview, Ctrl+Enter), then all threads with
  all replies, author, time and resolved state. Drafts are kept per MR. A thread with a file gets a button
  `src/a.ts:14` that opens the file in Changes.
- **Reviews**: runs with state, model, finding count and an `outdated` tag when `run.headSha !== mr.headSha`. When empty,
  one sentence and "Run review".

### 4.5 `src/ui/views/DiffPane.ts` (new)

A class that owns its DOM: `element`, `show(changes, canComment)`, `openFile(path)`, `moveFocus(delta)`.

**Layout**

```
┌ Filter files…  /  ┐  12 of 40 files                      Collapse all
├───────────────────┼───────────────────────────────────────────────────┤
│ src/platform      │ ▾ M src/platform/GitHubClient.ts          +42 −7  │
│  M GitHubClient   │   @@ -40,6 +40,12 @@                              │
│     +42 −7        │    40   40    public async listOpen(              │
│ src/ui            │    41       -   const raw = …                     │
│  A DiffPane       │         41  +   const [list, stats] = …           │
└───────────────────┴───────────────────────────────────────────────────┘
```

- **File list**: a `nav`, grouped by directory, with a status letter (A, M, D, R, C) and counts per file. Do not use
  `aside`: `studio.css` styles every `aside` as the app rail.
- **Filter**: `id="changes-search"`, matches the old and new path. It toggles `hidden` and rebuilds nothing.
- **File section**: a native `<details>`. The summary shows the status, the path, `old → new` for a rename, and the counts.

**Drawing large diffs**

- A file body is built when it is first opened, not before.
- Files open by default in order while the file has at most 400 changed lines and the total so far is at most 3000. Others
  start closed with "Large diff, 2,140 lines".
- A body draws 500 lines, then a button `Show next 500 of 2,140 lines`.
- There is "Collapse all" but no "Expand all", because that would build the whole diff at once.

**Files without a patch**, each with an "Open on GitHub / GitLab" button:

| `omitted` | Text |
|---|---|
| `binary` | Binary file |
| `no_text` and `renamed` | Renamed without content changes |
| `no_text`, other | No text changes to show (binary, empty or mode change) |
| `collapsed` | GitLab collapsed this diff |
| `too_large` | The platform left out this diff because of its size |

The button opens `${webUrl}/files` on GitHub and `${webUrl}/diffs` on GitLab.

**Lines**

- Each line is a `span.line.diff-line` with the old number, the new number, a `+`, `-` or space, and the text. Glyphs are
  always shown, because the design does not allow colour alone.
- Numbers and glyphs cannot be selected, so copied code is clean.
- Show Unicode direction controls (U+202A–U+202E, U+2066–U+2069) as visible text such as `⟨U+202E⟩`. They can make code
  look different from what it is.
- There is no per-language syntax colouring. A small tokenizer gets multi-line strings and comments wrong, and a real one
  is a dependency.

**Line comments**

- The new-line number of an added or context line is a button with `tabindex="-1"` and the label `Comment on line 14`. One
  click listener on the pane handles all of them.
- For the keyboard, each open file has a "Comment on line…" button that opens the same composer with an editable line
  number.
- Deleted lines have no button, because `postLineComment` supports only the new side.
- The composer shows the file, from and to lines, a textarea, Cancel and Post. Ctrl+Enter posts, Escape closes. One
  composer is open at a time.
- Drafts are kept in memory by project, MR, head, file and line.
- Keep the same `requestId` after a network error, so a retry cannot post twice. Create a new one after an `ApiFailure`,
  because the server would return the failed record for the old one.

| Answer | Composer |
|---|---|
| Posted as `line` | Closes, toast, discussions reload |
| Posted as `general` | As above, toast: "GitLab stored this as a general comment" |
| `unknown` | "Delivery unknown", with Reconcile. Post stays off |
| `409 head_moved` | Keeps the text, offers "Refresh changes" |
| `422 not_commentable` | Keeps the text, offers "Move to a general comment", which fills the Discussion draft with `` `path:line` `` and the text |
| Other error | Keeps the text, shows the reason |

Existing threads are **not** drawn inside the diff. `DiscussionNote` does not record the side, and `GitHubClient` falls
back to `original_line` for outdated comments, so some would appear under the wrong line.

### 4.6 `src/ui/views/MergeRequestsView.ts`

Replace `statsText`:

| Data | First line | Second line |
|---|---|---|
| All three numbers | Tag `M`, `+52 -3` | `2 files` |
| Only the file count | `12 files` | `lines unknown` |
| None, `state.mrLoading` | `Loading size…` | |
| None, not loading | `Size unavailable`, with `mrSizeProblem` as the title | |

- The tag is the neutral `.tag`, with a title such as `Size M: 50–249 changed lines`.
- Use `toLocaleString("en-US")` for numbers and "1 file" for one.
- The relative time leaves this cell. It is already in the row's meta line.
- During a refresh the old list stays, so known sizes do not flicker.
- If `state.mrSizeProblem` is set, show one `notice warn-box`: `MR sizes could not be loaded: <reason>`.
- If the filters match nothing, show "No MRs match these filters". Today the list is an empty box.
- Row buttons: `Changes`, `Discuss`, `Run review`.

Put the size markup in `src/ui/views/MergeRequestSizeCell.ts`, shared by the row and the MR hero.

### 4.7 `src/ui/styles/studio.css`

Only existing tokens. No change to `tokens.css`. Add before the media queries:

```css
.changes { display:grid; grid-template-columns:260px minmax(0,1fr); gap:22px; align-items:start }
.filelist { position:sticky; top:16px; max-height:calc(100vh - 32px); overflow:auto; padding:12px; display:grid; gap:2px }
.filelist .overline { margin:10px 0 4px; text-transform:none; letter-spacing:0; overflow-wrap:anywhere }
.fileitem { width:100%; justify-content:flex-start; gap:8px; min-height:var(--k-hit); padding:4px 8px; border-color:transparent; background:none; font:12px var(--k-font-mono) }
.fileitem[aria-current] { background:var(--k-wash); color:var(--accent-ink) }
.fileitem .counts { margin-left:auto; white-space:nowrap }
.difffile { overflow:hidden; scroll-margin-top:16px }
.difffile+.difffile { margin-top:14px }
.difffile.focused { border-color:var(--accent) }
.difffile>summary { display:flex; align-items:center; gap:10px; padding:8px 14px; background:var(--k-raised); font:12px/1.55 var(--k-font-mono); color:var(--k-text); overflow-wrap:anywhere }
.difffile>summary .counts { margin-left:auto; white-space:nowrap }
.difftools { display:flex; align-items:center; gap:8px; padding:8px 14px; border-top:1px solid var(--k-line) }
.diffbody { overflow:auto; background:var(--k-code-bg); border-top:1px solid var(--k-line); line-height:1.75 }
.hunkhead { display:block; padding:4px 12px; color:var(--k-info); background:var(--k-info-bg) }
.diff-line { white-space:pre; tab-size:4; padding-left:0 }
.diff-line .gutter { display:inline-block; width:52px; min-height:0; padding:0 8px 0 0; border:0; border-radius:0; background:none; color:var(--k-code-muted); font:inherit; text-align:right; user-select:none }
.diff-line button.gutter:hover:enabled { background:var(--k-wash); color:var(--accent-ink) }
.diff-line .sign { display:inline-block; width:18px; text-align:center; user-select:none }
.line.del { color:var(--k-del); background:var(--k-del-bg) }
.composer { position:sticky; left:0; max-width:760px; padding:14px; display:grid; gap:10px; background:var(--k-surface); border-block:1px solid var(--k-line); font:var(--k-small)/1.5 var(--k-font-body); white-space:normal }
```

- In `@media(max-width:1099px)` add `.changes { grid-template-columns:1fr }` and
  `.filelist { position:static; max-height:260px }`.
- The row now has three buttons. At 1250 px and below, let the button cell wrap by giving it the existing `wrap` class.
- `.line.add` already exists.

### 4.8 Keyboard

| Key | In the MR view |
|---|---|
| `J` / `K` | Next / previous visible file: focus it, open it and scroll to it |
| `/` | File filter. Add `changes-search` to the lookup in `main.ts` |
| `C` | Discussion tab, focus on the general comment box |
| `Ctrl+Enter` | Post from the focused editor |
| `Escape` | Close the line composer and keep the draft |

There is no shortcut for "Run review", because a review costs model usage. Add these to the help dialog.

---

## 5. Edge cases and performance

| Case | Behaviour |
|---|---|
| Push between the REST and GraphQL calls | Head SHAs differ, no size is shown, the next refresh fixes it |
| Push while the diff loads | One retry, then `409` with a clear message |
| Push while a comment is being written | `409 head_moved`, the text stays |
| MR retargeted to another branch | New cache key, new diff |
| GraphQL fails or is not available | The list works, one notice, "Size unavailable" |
| Rate limit reached | The platform's message is shown. No automatic retry |
| GitLab `"100+"` | List: GraphQL `fileCount`. Detail: stays `null`, never `100` |
| GitHub returns fewer files than the PR has | "Showing n of m files" |
| Answer above 20 MB | Clear error with "Open on GitHub / GitLab", nothing partial |
| MR with no changed files | "This MR has no file changes" |
| File name with HTML in it | Text node, shown as written |
| MR closed or merged while open | Readable, comments and runs off. The server also checks |
| Reviewed MR with a newer commit | Changes shows the current head, the run is marked `outdated` |
| `gh` or `glab` signed out | The CLI's own message in the notice |
| Two answers in the wrong order | The late one is dropped (4.2) |

**Calls**

| Action | Platform calls |
|---|---|
| Refresh a list of up to 100 MRs | 2 |
| Open changes, first time | 3 (detail, files, detail), plus 1 per further 100 files |
| Open changes again, same head | 1 |
| Post a line comment | GitHub 3, GitLab 5, because its client reads the MR and the diff again for the position |

There is no background polling and nothing is preloaded.

**Left out on purpose**

- Loading a collapsed or oversized diff through local Git. "Open on GitHub / GitLab" covers it. `RepositoryCache` could
  serve it later.
- Comments on deleted lines, threads inside the diff, side-by-side view, "viewed" marks, syntax colouring.
- `ResultView` keeps one general draft for all runs, and its `aside` has an inline style the CSP blocks. Both are old
  problems and are not part of this work.

---

## 6. Work order

### 6.1 Files

**Step 1: parser and storage**

- [ ] `src/shared/diff/UnifiedDiff.ts`, new (4.3)
- [ ] `src/shared/MergeRequestSize.ts`, new (2.5)
- [ ] `src/shared/types/api.ts`: new types (2.4)
- [ ] `src/storage/Database.ts`: `MIGRATION_2` (2.2)
- [ ] `src/storage/MergeRequestRepository.ts`: one upsert, `listState`, `saveSize` (2.3)
- [ ] `src/storage/ProjectRepository.ts`: known open count from `merge_request_lists` (2.3)

**Step 2: platform and server**

- [ ] `src/platform/PlatformClient.ts`: `listOpenStats`, `PlatformMergeRequestStats`, wider `PlatformDiffFile` (3.1)
- [ ] `src/platform/GitHubClient.ts` and `src/platform/GitLabClient.ts`: stats, file fields, truncation error (3.2, 3.3)
- [ ] `src/platform/GitLabDiffLines.ts`: built on `UnifiedDiff`, stricter `hasRange` (3.5)
- [ ] `src/platform/MergeRequestService.ts`: `listOpen`, `getChanges`, no `hydrateDetails` (3.4)
- [ ] `src/comments/CommentPoster.ts`: `postLineComment`, stricter `reconcile` (3.6)
- [ ] `src/server/HttpServer.ts`: two routes (3.7)

**Step 3: UI**

- [ ] `src/ui/core/store.ts`, `src/ui/core/api.ts`, `src/ui/views/types.ts` (4.1, 4.2)
- [ ] `src/ui/views/MergeRequestSizeCell.ts`, new, and `src/ui/views/MergeRequestsView.ts` (4.6)
- [ ] `src/ui/views/DiffPane.ts`, new (4.5)
- [ ] `src/ui/views/MergeRequestView.ts`, new (4.4)
- [ ] `src/ui/views/ResultView.ts`: `discussionsKey`, "View changes"
- [ ] `src/ui/views/ShellView.ts`: label and current state for `mr`
- [ ] `src/ui/main.ts`: controller, `renderApp`, events, keys, help. Delete `showDiscussionModal` (4.2, 4.8)
- [ ] `src/ui/styles/studio.css` (4.7)

**Step 4: documents**

- [ ] `design/DESIGN.md`: title opens Changes, the MR view, the new keys
- [ ] `docs/PLAN.md` section 8.2: sizes come from GraphQL. It still says details are loaded per MR
- [ ] `README.md`: one line for the changes view
- [ ] `bun run build` to refresh `dist/ui`

### 6.2 Tests

**`test/unit.test.ts`**. Use a `FakeRunner extends CommandRunner` that overrides `run`, records the arguments and returns
prepared output. Use `new StudioDatabase(":memory:")` with a project from `ProjectRepository.upsertProject`.

`UnifiedDiff` and `GitLabDiffLines`

1. Numbers and counts for several hunks, and for `@@ -1 +1 @@` without counts.
2. `--- text` and `+++ text` inside a hunk are a deleted and an added line.
3. A final newline adds no line. `GitLabDiffLines.at(2)` is `undefined` for `@@ -1 +1 @@\n-a\n+b\n`.
4. `\ No newline at end of file` is not a line, and a CRLF hunk header is accepted.
5. `hasRange` is false across two hunks. The existing GitLabDiffLines test still passes.

`sizeLabel`

6. The limits: 0, 9, 10, 49, 50, 249, 250, 999, 1000.

Clients

7. GitHub stats: two pages, the second call carries the cursor, every value goes through `-f`.
8. GitLab stats: string `iid`, `startSha` as base, a node with null `diffStatsSummary` is skipped.
9. Both throw `PlatformCallError` on exit 1, on missing data and on a truncated answer.
10. GitLab `changes_count: "100+"` gives `changedFiles: null`.
11. `getDiffFiles` on both: added, deleted, renamed, binary, collapsed, too large.

`MergeRequestService` and repository, with a stub `PlatformClient`

12. **The reported bug**: a list row with `baseSha` and no sizes, plus stats for the same head, returns the sizes.
13. Stats for a different head are ignored, and `detailsHeadSha` stays `null`.
14. The four cases in the table in 2.3.
15. 25 MRs are all sized with one list call, one stats call and no detail call.
16. If stats fail, the items are returned with `stale: false` and `sizeProblem` set, also from the cache.
17. `fetchFreshDetail` does not make an old list fresh.
18. `getChanges`: the second call reads no files, `refresh` reads them again, a new head reads them again.
19. `getChanges`: the head moves once and it succeeds, twice and it throws 409.
20. `getChanges` fills the size of a GitLab row, and does not when a file is collapsed.
21. Migration 2 on a version 1 database clears a wrongly marked row and keeps its title.

`CommentPoster.postLineComment`

22. Posts and stores `kind: "line"`, `source: "custom"`. The same `requestId` does not post twice.
23. `409 head_moved`, `409 mr_not_open`, `422 not_commentable`, each without a post.
24. `reconcile` does not match the same text on another line.

**`test/server-security.test.ts`**. This suite uses the real `gh`, so test only what is answered before a platform call.

25. Both routes answer 401 without a token and 403 for a foreign `Origin`.
26. Both answer 404 for an unknown project.
27. `line-comments` answers 400 for a missing `requestId`, a bad `headSha`, `startLine` 0, an end before the start, and an
    empty body.

**`test/integration-review.test.ts`**

28. Correct the fake `gh`: the list answer has no `additions`, `deletions` or `changed_files`, and `api graphql` returns
    them. The list test then expects 4, 0 and 1.
29. Before the run starts, `GET …/merge-requests/42/changes` returns `calc.ts` with its patch and `latestRun: null`.
30. Make the fake file list also return a file named `<img src=x onerror=alert(1)>.ts`. The JSON returns the name
    unchanged with `nosniff`.
31. `POST …/line-comments` on line 6 of `calc.ts` returns 201, and the logged `gh` input has `side: "RIGHT"` and `line: 6`.

### 6.3 Final checks

`bun run check`, `bun test` and `bun run build` must pass. There is no DOM in the test setup, so check these by hand in the
native window:

- [ ] The user's GitHub projects show a size on every open MR after the first refresh
- [ ] A GitLab project shows `+/-`, and an MR with more than 100 files shows the exact count (not checked for this plan)
- [ ] The title of an unreviewed MR opens its diff
- [ ] Scroll in the diff, wait for a toast to appear and go: the position stays
- [ ] A finished run does not leave the MR view
- [ ] Filter, `J` / `K`, `C`, and a line comment using only the keyboard
- [ ] Dark and light theme, 1100 px and 1000 px width
- [ ] A file name with HTML is shown as text, and the console has no CSP error from the MR view

Post real line comments only on an MR meant for testing.
