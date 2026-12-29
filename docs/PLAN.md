# Kerpeten Studio: technical architecture and implementation plan

Status: plan, no application code written. Date: 2026-12-29.

Checked against: Kerpeten source 0.17.0 (`kerpeten-harness` at `1172332`), Bun 1.5.0, git 2.56.1, gh 2.107.0,
glab 1.138.0, GTK 3.24, WebKit2GTK 4.1, Linux x64, KDE on Wayland.

## 1. Summary

Kerpeten Studio is a local desktop app. It finds the git repositories on the machine, lists their open pull and merge
requests, runs `kerpeten review --dry-run` on demand, shows every finding, and lets the user post chosen findings or own
comments.

Four decisions carry the design:

1. **Review with the real `--mr <n>`, inside a repository Studio owns.** Each run gets a throwaway repository that
   borrows objects from the user's clone. Nothing is written to the user's working tree or `.git`.
2. **Defaults are injected with git replace refs in that throwaway repository.** Kerpeten asks git for the base commit and
   gets the same commit with Studio's `.kerpeten.yml`, `REVIEW.md` and skills added. The CLI is unmodified, commit ids
   stay the real ones and the reviewed diff does not change.
3. **The window is a separate process.** `gtk_main()` blocks its thread and WebKit can abort its process. Neither may
   touch the server.
4. **Kerpeten never writes to the platform from Studio.** Runs are always dry runs. Studio posts what the user clicks.

### 1.1 Actions needed before implementation

| Item | Why | Who |
|---|---|---|
| Update the installed CLI from 0.8.0 to 0.17.0 (`bun add -g kerpeten@0.17.0`) | 0.8.0 rejects `reviewer.profile` and `context_window` and has no MCP support. Verified. | Owner |
| Decide on "Live post" in `design/mockup.html` | The mockup offers it in the run dialog. This plan leaves it out of v1, see 6.9. | Owner |
| Allow one scratch GitHub PR and one scratch GitLab MR for write tests | Posting cannot be fully proven with fakes. | Owner |

## 2. What was verified

Experiments ran in a temporary directory with the real Kerpeten 0.17.0 source, a fake `gh`, and a fake model server on
loopback. No model cost, no platform write.

| # | Claim | Result |
|---|---|---|
| V1 | With `--mr`, config, `REVIEW.md` and skills are read from `baseSha` as the platform names it | Source: `ReviewTargetStep`, `ReviewConfigStep`, `RuleFiles`, `RepoSkillSource` |
| V2 | `comment_plan`, `merge_request`, PR title, incremental scope and duplicate detection exist only with `--mr` | Source: `reviewFlow()`. A `--base` run returned no `comment_plan`. |
| V3 | Replace refs with a grafted merge base inject all pieces | `config.from: base`, skill listed, MCP server configured, `REVIEW.md` read, diff clean |
| V4 | V3 holds when the base has moved on, when the base was merged into the branch, and for incremental runs | All passed |
| V5 | A plain replace without the graft is wrong | Injected files appeared in the diff as reviewed files |
| V6 | Without the overlay on disk (6.5) the summary makes a false claim | It said "This change edits `.kerpeten.yml`" for a change that did not |
| V7 | A review with base equal to HEAD validates a config without a model call | Valid: exit 0. Bad key, bad value or untrusted endpoint: exit 2 with the exact message |
| V8 | Fetching into a repository that borrows objects leaves the user's `.git` unchanged | Byte-identical before and after |
| V9 | Borrowing from a shallow clone breaks history | `Failed to traverse parents`. Handled in 6.3. |
| V10 | SIGTERM to the `kerpeten` process alone leaves the real binary running | The npm wrapper uses `spawnSync`. Killing the process group stops both. |
| V11 | `bun:ffi` can drive GTK3 and WebKit2GTK 4.1 | Page loaded, scripts ran, `fetch` streaming worked, `destroy` callback fired |
| V12 | JavaScript timers do not run during `gtk_main()` | 0 ticks in the window process, about 100 per second in the server |
| V13 | WebKit can abort the process | `SIGABRT` with the default renderer in the offscreen test. The server kept running. |
| V14 | `git replace --graft` fails on a commit with a `mergetag` header | Error confirmed. Rewriting the raw commit passed end to end for a linear and a merged history. |
| V15 | An MR that edits `.kerpeten.yml` is reviewed with the base file and a true notice | Passed |
| V16 | An injected `REVIEW.md` displaces `AGENTS.md` | Kerpeten read only `REVIEW.md`. Handled in 7.3. |
| V17 | The SQL in section 11 is valid | Executed in `bun:sqlite`: 13 tables, 4 indexes |

Not verified, and therefore gates in section 15: a visible window on Wayland (only an offscreen window was tested),
real writes to GitHub and GitLab, and macOS.

## 3. Principles and engineering rules

- **Fail loud.** A piece that cannot be read, injected or posted is an error the user sees. Studio never quietly falls
  back to other rules or another model.
- **Zero runtime dependencies.** `dependencies` stays empty. `devDependencies` holds only `typescript` and `@types/bun`.
- **No code comments.** Verbatim rule for every contributor and agent: "NEVER add a code comment (line `//`, block
  `/* */`, or the equivalent in any language) without the user's explicit permission for that specific comment."
  Doc comments are allowed only when needed, at most 256 characters.
- English only in code, UI texts and fixtures.
- `public` or `private` on every member, blank lines between statements, one class per PascalCase file, types in
  `types/`.
- Commands are argument arrays. No shell, anywhere.
- Kerpeten orange `#f25a2e` and the logo are fixed. UI tokens come from `design/studio-tokens.css`.
- No `git init`, commit or push in this project unless the owner asks.

## 4. Process architecture

```
 kerpeten-studio (Bun, main process)
 ├── Bun.serve on 127.0.0.1:<random port>      REST + event stream + static UI
 ├── bun:sqlite                                 ~/.local/share/kerpeten-studio/studio.db
 ├── RunQueue (2 at a time)
 │     └── kerpeten review ...                  own process group per run
 ├── git / gh / glab                            short calls with time limits
 └── kerpeten-studio __window                   child process: GTK + WebKit
```

### 4.1 Why the window is a subprocess

| Option | Verdict |
|---|---|
| GTK in the main process | Rejected. `gtk_main()` stops timers, HTTP, event streams and process handling (V12). |
| Pump GTK from a JavaScript timer | Rejected. It polls all the time, stutters and still shares a crash. |
| `Bun.serve` in a Worker, GTK on the main thread | Rejected. A WebKit abort kills all threads, and running reviews with them (V13). |
| GTK in a Worker | Rejected. Same crash problem, and macOS requires UI on the main thread. |
| **GTK in a child process** | **Chosen.** It may block and crash freely. The server learns of both from the exit code. |

### 4.2 Lifecycle

1. Take a single-instance lock: `~/.local/share/kerpeten-studio/studio.lock` with pid and port. If a live instance
   answers `GET /api/health`, ask it to open a window (`POST /api/window`) and exit. That request carries a secret from
   the lock file, which has mode 0600.
2. Open the database, run migrations, recover interrupted runs (6.8).
3. Start the server, create a one-time nonce, start the window child.
4. The child prints JSON lines on stdout: `{"event":"ready"}`, `{"event":"loaded"}`, `{"event":"closed"}`.
5. Window closed with exit 0: without active runs the server stops. With active runs it finishes them first and then
   stops, because a cancelled review is paid work lost. Queued runs that have not started are cancelled. Starting Studio
   again in that time opens a window on the running server.
6. Server stopping: SIGTERM to the child. The child sets `prctl(PR_SET_PDEATHSIG, SIGTERM)`, so it also ends when the
   server is killed.

### 4.3 Modes

| Command | Behavior |
|---|---|
| `kerpeten-studio` | Window. When no window can start, prints the reason and opens the browser. |
| `--browser` | `xdg-open` on Linux, `open` on macOS |
| `--headless` | Server only. Prints one JSON line with the URL. For tests and remote use. |
| `--port <n>`, `--data-dir <path>` | Fixed port, other data directory |
| `doctor` | Checks bun, git, gh, glab, kerpeten version, sign-ins and WebKit, and exits 0 or 1 |

### 4.4 Renderer fallback

The parent starts the child and waits up to 8 seconds for `loaded`. When the child exits by a signal or the time passes,
the parent kills it and tries the next step, and logs each failure:

1. default environment
2. `WEBKIT_DISABLE_DMABUF_RENDERER=1` (worked on this NVIDIA host)
3. step 2 plus `GDK_BACKEND=x11`
4. the browser, with a visible notice

The step that worked is stored in `settings.window_renderer` and tried first next time.

## 5. WebView through `bun:ffi`

### 5.1 Platform abstraction

```ts
export interface WindowHost {
  open(options: WindowOptions): never;
}

export interface WindowOptions {
  readonly url: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly iconPath: string;
  readonly origin: string;
}
```

`GtkWindowHost` is the only implementation in v1. `WindowHosts.forPlatform()` returns it on Linux and throws
`WindowUnsupportedError` elsewhere, which selects the browser. A macOS host would use `libobjc.A.dylib` with
`NSApplication`, `NSWindow` and `WKWebView`. It fits the same interface because it also owns the main thread of its own
process.

### 5.2 Symbols

All were found with `nm -D` on this host.

| Library | Symbol | Arguments | Returns |
|---|---|---|---|
| `libgtk-3.so.0` | `gtk_init_check` | ptr, ptr | i32 |
| | `gtk_window_new` | i32 (0 = toplevel) | ptr |
| | `gtk_window_set_title` | ptr, ptr | void |
| | `gtk_window_set_default_size` | ptr, i32, i32 | void |
| | `gtk_window_set_icon_from_file` | ptr, ptr, ptr | i32 |
| | `gtk_container_add` | ptr, ptr | void |
| | `gtk_widget_show_all`, `gtk_widget_destroy` | ptr | void |
| | `gtk_main`, `gtk_main_quit` | none | void |
| `libgobject-2.0.so.0` | `g_signal_connect_data` | ptr, ptr, ptr, ptr, ptr, i32 | u64 |
| `libglib-2.0.so.0` | `g_set_prgname` | ptr | void |
| | `g_timeout_add` | u32, ptr, ptr | u32 |
| `libwebkit2gtk-4.1.so.0` | `webkit_web_context_new_ephemeral` | none | ptr |
| | `webkit_web_view_new_with_context` | ptr | ptr |
| | `webkit_web_view_load_uri` | ptr, ptr | void |
| | `webkit_web_view_get_settings` | ptr | ptr |
| | `webkit_settings_set_enable_developer_extras` | ptr, i32 | void |
| | `webkit_navigation_policy_decision_get_navigation_action` | ptr | ptr |
| | `webkit_navigation_action_get_request` | ptr | ptr |
| | `webkit_uri_request_get_uri` | ptr | ptr (C string) |
| | `webkit_policy_decision_ignore`, `webkit_policy_decision_use` | ptr | void |
| `libc.so.6` | `prctl` | i32, u64, u64, u64, u64 | i32 |

### 5.3 Startup sequence of the child

1. `prctl(1, 15, 0, 0, 0)`, `g_set_prgname("kerpeten-studio")` (gives Wayland its application id).
2. `gtk_init_check(null, null)`. A 0 is exit code 3, "no display".
3. Create window, ephemeral context and view. Set title, size, icon. Add the view.
4. Connect signals with `JSCallback`:
   - `destroy` on the window: print `closed`, `gtk_main_quit()`.
   - `load-changed` on the view: on `3` (finished) print `loaded`.
   - `decide-policy` on the view: a navigation whose URL is outside `origin` is ignored. Returns 1 when handled.
   - `web-process-terminated` on the view: exit code 4. The parent opens a new window.
5. Load the URL, show all, print `ready`, call `gtk_main()`, then `process.exit(0)`.

Rules that prevent memory faults: strings are NUL-terminated `Buffer`s, and buffers and callbacks are held in module-level
constants for the life of the process so the garbage collector cannot free them.

The URL holds a nonce, so it goes to the child in the environment variable `KERPETEN_STUDIO_WINDOW_URL`, never in the
arguments, which other users can read in `/proc`.

External links never open in the view. The UI calls `POST /api/open-external`, and the server starts `xdg-open`.

## 6. Review engine

### 6.1 The central problem

With `--mr <n>` Kerpeten reads the pull request from the platform, takes its `baseSha`, and reads
`baseSha:.kerpeten.yml`, `baseSha:REVIEW.md` and `baseSha:.kerpeten/skills` from git. That commit is immutable, so
missing pieces cannot be added on disk.

| Approach | Config | REVIEW.md | Skills | Keeps `comment_plan`, title, incremental | Verdict |
|---|---|---|---|---|---|
| Untracked `.kerpeten.yml` on disk | Only when the base has none | No | No | Yes | Rejected. `config.from` is `change`, and Kerpeten then turns MCP tools off. |
| `--extra-context` for the rules | No | Weak | No | Yes | Rejected for rules. The prompt lets only `REVIEW.md` set emphasis, "always report" and exclusions. Extra context is plain data, at most 20,000 characters. |
| Local MCP server for skills | Needs the config injected first | No | Yes | Yes | Rejected. Does not solve the config, uses one of 5 server slots, and adds a protocol server to maintain. |
| `--base <shadow commit>` | Yes | Yes | Yes | **No** (V2) | Rejected. No rendered comment bodies, no duplicate detection, no PR title. |
| `gh`/`glab` shim that rewrites `base.sha` | Yes | Yes | Yes | Yes | Rejected. Tampers with platform answers, depends on Kerpeten's exact calls, and reports a base commit that does not exist upstream. |
| Shadow branch in the user's repository | Yes | Yes | Yes | No | Rejected. Writes to the user's repository. |
| **Replace refs in a Studio-owned repository** | **Yes** | **Yes** | **Yes** | **Yes** | **Chosen** (V3, V4) |

### 6.2 Repositories

```
~/.local/share/kerpeten-studio/
  studio.db
  repos/<projectId>.git          bare cache: fetched MR heads, borrows from the user's objects
  runs/<runId>/repo/             throwaway repository, one per run, deleted afterwards
  runs/<runId>/extra-context.md
```

- The **cache** saves repeated downloads. Refs: `refs/studio/mr/<n>/<headSha>` and `refs/studio/base/<n>/<baseSha>`.
- The **run repository** borrows from the cache (`objects/info/alternates`), which in turn borrows from the user's
  objects. It holds the replace refs, so parallel runs cannot influence each other.
- A linked worktree (`git worktree add`) was considered. It writes `.git/worktrees` in the user's repository, and replace
  refs would be shared with it. A separate repository is an isolated detached working tree without either problem.

### 6.3 Preparing a run

1. Read the MR fresh from the platform. Not open: stop with an error.
2. Resolve the user's object directory with `git rev-parse --path-format=absolute --git-common-dir`. This also works for
   linked worktrees.
3. If the clone is shallow (`--is-shallow-repository`) or partial (`remote.*.promisor`), do not borrow from it. The cache
   fetches everything itself, and the UI says the first run is slower.
4. Under a per-project lock, fetch into the cache:
   - GitHub `+refs/pull/<n>/head`, GitLab `+refs/merge-requests/<n>/head`, plus the target branch.
   - If `baseSha` is still missing (rewritten target branch), fetch it by id. If that fails, stop with an error.
   - The fetched head must equal the platform's head. Otherwise stop with "the MR moved, run again".
5. Create the run repository, set `origin` to `git remote get-url origin` of the user's clone, detach at `headSha`.

Every git call has:

- `GIT_TERMINAL_PROMPT=0`, so a missing credential is an error and not a hang
- `-c core.hooksPath=/dev/null`, so no hook runs on checkout
- `GIT_LFS_SKIP_SMUDGE=1`
- a time limit

`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_NO_REPLACE_OBJECTS` are removed from the inherited environment.
From the user's repository config, only `core.sshCommand`, `credential.*`, `http.*` and `url.*` are copied for the fetch.
They are needed for sign-in. Nothing else is copied.

### 6.4 Building the shadow base

Input: `base`, `head`, and the files to inject.

1. Build tree `T'`: `read-tree base^{tree}` into a temporary index, `hash-object -w` and
   `update-index --add --cacheinfo` per file, `write-tree`.
2. Create `M'`: a commit with the **original** tree and the original parents of `base`, and another message. It stands in
   for the merge base.
3. Create `B'`: a commit with tree `T'` and parent `M'`.
4. For each commit `C` in `rev-list --parents base..head` that has `base` as a parent: read `git cat-file commit C`,
   replace `parent <base>` with `parent <M'>`, drop the `gpgsig`, `gpgsig-sha256` and `mergetag` headers, write it with
   `git hash-object -t commit -w --stdin`, then `git replace C <new>`. `git replace --graft` looks simpler but refuses a
   commit that merged an annotated tag (V14).
5. `git replace base B'`.
6. Set `core.useReplaceRefs=true` in the run repository. Then **verify**, and stop when any check fails:
   - `git show base:<file>` returns each injected file byte for byte
   - `git rev-parse HEAD` is `headSha`
   - the changed file list from `merge-base(base, head)` to `head` equals the list computed in the cache, where no
     replace refs exist

Why the graft: when `base` is itself the merge base, Kerpeten diffs `base..head`. With only step 5 the injected files
would show up as deleted by the change (V5). With the graft the merge base is `M'`, whose tree is the original one. When
the base has moved on, step 4 finds no commit and does nothing. It is one algorithm for all cases.

One trace remains: `M'` is a synthetic id. It can appear in the summary marker of a run that was not whole. Studio
replaces it, long and 12-character form, with the real `base` in the JSON and log before storing them.

When nothing has to be injected, steps 1 to 5 are skipped and the run is plain Kerpeten.

### 6.5 The overlay on disk

Kerpeten also loads `.kerpeten.yml` from disk, for two things: `platform`, which it needs for hosts other than
github.com and gitlab.com, and the comparison behind the "change edits `.kerpeten.yml`" notice.

- MR does not touch `.kerpeten.yml`: write the same composed file to disk. If the file is tracked, first run
  `git update-index --skip-worktree .kerpeten.yml`, so that Kerpeten's check for uncommitted changes stays clean.
- MR touches `.kerpeten.yml`: leave it alone. The notice is then true. On a self-hosted host without `platform` in the
  file, append one `platform:` line at the end, which keeps line numbers. If the result does not parse, stop.

`REVIEW.md` and skills need no overlay. Kerpeten logs "of the change are not in force" for them, which the log view marks
as expected.

### 6.6 Running and streaming

```
kerpeten review --dry-run --json --mr <n> [--full] [--extra-context <file>]
```

- `Bun.spawn` with `detached: true`, so the run has its own process group (V10).
- Environment: the inherited one, plus stored secrets (9.3), `KERPETEN_TRUSTED_ENDPOINTS` (7.5),
  `KERPETEN_LOG_LEVEL=info`, and `KERPETEN_STUDIO_RUN=<runId>` for recovery.
- stdout is collected (limit 64 MB) and parsed once at the end.
- stderr is read line by line, redacted, stored in batches and sent to the UI. Lines starting with an ISO time are log
  lines. Others are notices, for example `kerpeten review: partial review (...)`, which the JSON does not contain.
- `--extra-context` carries only the user's optional note for this run.
- `--full` is on by default: someone who opens a review wants the whole picture. "Only new commits" turns it off.

Progress phases come from log messages: `merge request read`, `review started`, `skills listed`, `reviewing part`,
`reviewer ended`, `judge stage started`, `finding judged`, `comment plan`. An unknown message changes nothing, so new
Kerpeten versions cannot break a run through its log.

### 6.7 Result states

| State | Condition |
|---|---|
| `queued`, `preparing`, `running` | Before and during the process |
| `succeeded` | Exit 0, valid JSON, everything reviewed |
| `partial` | Exit 0 with `not_reviewed_files`, a part that is not `reviewed`, a failed extra review or a `partial` notice |
| `failed` | Exit 1 or 2, invalid JSON, or a failed preparation. The last notices are the message. |
| `cancelled` | The user stopped it |
| `interrupted` | Studio ended while it ran |

A config check guards against silent loss of the defaults: `config.from` must be `base`, and the provider, model, effort
and profile in the `review started` line must equal the resolved ones. A mismatch makes the run `failed` with reason
`attribution_mismatch`. Results are kept for inspection, and posting from that run is disabled.

### 6.8 Cancel and recovery

- **Cancel**: `AbortController` stops preparation. For the process: SIGTERM to the group (`process.kill(-pid)`), SIGKILL
  after 5 seconds, then delete the run directory and store `cancelled`.
- **Delete** only a path that resolves to a direct child of `runs/` with a valid run id as its name.
- **Recovery at start**: runs in an active state become `interrupted`. A stored process group is killed only when
  `/proc/<pid>/environ` contains the matching `KERPETEN_STUDIO_RUN`, so a reused pid is never hit. Leftover run
  directories are deleted.

### 6.9 No live runs in v1

The run dialog in the mockup has a "Live post" option. This plan leaves it out because, with injected defaults:

- a live run writes a summary marker, and the next Kerpeten run of the same account, in CI too, then skips the commits
  before it
- on GitLab it publishes all draft comments of the account on that MR together
- comments would cite rules of the user's private `REVIEW.md` without anyone having looked at them

"Dry run, then post" covers the need. To add live runs later, offer them only for projects without injected pieces.

## 7. Studio defaults and fallback

### 7.1 Resolution

For each piece, the first match wins:

1. project setting in Studio
2. the project's own file **on the base commit**
3. Studio's global default
4. Kerpeten's built-in default

"On the base commit" is Kerpeten's own rule: a change cannot alter the rules it is reviewed by. The UI also shows when a
piece exists only in the user's working tree and is therefore not in force.

| Piece | Project modes | Default |
|---|---|---|
| `.kerpeten.yml` | `fill`, `project`, `studio` | `fill` |
| `REVIEW.md` | `fallback`, `project`, `studio`, `append` | `fallback` |
| Skills | `fallback`, `project`, `merge` | `fallback` |
| MCP servers | `fallback`, `project`, `merge` | `fallback` |

Default behavior is what was asked for: if the project does not define it, the user's own applies.

### 7.2 `.kerpeten.yml`

- **Missing on the base**: Studio's config is used, also when the MR adds the file. An unmerged file is not the
  project's config yet.
- **Present, mode `fill`**: each missing **top-level key** comes from Studio. Keys are never merged inside. A project with
  `limits: {max_inline_comments: 5}` keeps exactly that. This is easy to explain and to show.
- `platform` and `backend` are never inherited. Studio computes `platform` itself for self-hosted hosts.
- An explicitly empty value counts as defined. `mcp: []` means no servers.
- **Invalid on the base**: the run stops with Kerpeten's message. Studio does not cover up a broken project file.

The composed config is written as JSON, which is valid YAML and parses in `Bun.YAML`. The original text is stored in the
run record.

**Validation** uses Kerpeten itself (V7), so Studio needs no copy of the schema: a scratch repository with one commit
holding the config, then `kerpeten review --dry-run --json --base HEAD`. The empty diff ends the run before any model
call. Saving an invalid default is refused with Kerpeten's messages. Missing API keys and untrusted endpoints come from
the same check and are shown as setup problems, not as schema errors.

### 7.3 `REVIEW.md`

Kerpeten reads `AGENTS.md` and `CLAUDE.md` **only when there is no `REVIEW.md`**. Injecting Studio's file would therefore
silently switch off a project's `AGENTS.md`. So in mode `fallback`:

| On the base commit | Injected `REVIEW.md` |
|---|---|
| `REVIEW.md` exists | Nothing |
| No rule file | Studio's text |
| Only `AGENTS.md` / `CLAUDE.md` | Studio's text, then a heading "Project rules" with those files' text from the base commit |

Identical files are included once. The limit is 40,000 characters. Above it the run stops and names the sizes, because
cutting rules would be silent loss.

A finding whose evidence cites `REVIEW.md` while the file was injected gets a badge "from your Studio rules". Teammates
cannot open that file, so one-click posting shows a hint to edit first.

### 7.4 Skills

- Injected as `.kerpeten-studio/skills/<name>/SKILL.md` in the shadow base, and that folder is appended to
  `skills.paths`.
- `fallback`: only when none of the project's `skills.paths` folders holds a skill and the project did not set
  `skills.paths: []`.
- `merge`: always. On the same name Kerpeten keeps the first listed, which is the project's.
- Kerpeten allows 10 paths. With 10 project paths, the run stops with a clear message.
- Rules checked on save: name of letters, digits, `.`, `_`, `-`, equal to the folder name; non-empty description;
  frontmatter written by Studio from the form. Kerpeten lists at most 50 skills and 10,000 characters in its catalog, so
  the UI shows both counters.
- Kerpeten reports injected skills as `repo:<name>`. Studio labels them "Studio" by comparing the reported digest.

### 7.5 MCP servers

- Merged into the `mcp` list: at most 5, unique names, name pattern `[a-z][a-z0-9-]{0,31}`, not `repo`.
- `token_env` must end in `_TOKEN` and must not start with `CI_`, `GITHUB_`, `GITLAB_`, `GLAB_`, `GH_`, `KERPETEN_`,
  `ACTIONS_` or `RUNNER_`.
- **Trust.** `KERPETEN_TRUSTED_ENDPOINTS` is built from the inherited value, Studio's own servers and model endpoints,
  and endpoints the user approved **for this project**. An endpoint that comes from a repository is never trusted on its
  own: the run stops in state `failed` with reason `untrusted_endpoint`, and the UI offers "Trust for this project"
  showing the exact URL and variable. Otherwise a repository could collect keys by naming its own server.
- A server that does not connect does not stop Kerpeten. The run shows it as a warning.

### 7.6 Provenance

Every run stores what was in force:

```ts
export type Origin = "project" | "studio" | "override" | "computed" | "kerpeten_default";

export interface RoleAttribution {
  readonly provider: string;
  readonly model: string;
  readonly effort: string | null;
  readonly profile: string | null;
  readonly baseUrl: string | null;
  readonly origin: Origin;
}

export interface RunAttribution {
  readonly kerpetenVersion: string;
  readonly reviewer: RoleAttribution;
  readonly judge: RoleAttribution;
  readonly guide: RoleAttribution | null;
  readonly configKeys: Readonly<Record<string, Origin>>;
  readonly configHash: string | null;
  readonly reviewMd: { readonly origin: Origin | "agents_files" | "none"; readonly digest: string | null };
  readonly skills: readonly { readonly name: string; readonly origin: Origin; readonly digest: string }[];
  readonly mcp: readonly { readonly name: string; readonly url: string; readonly origin: Origin }[];
}
```

- Effort that is not configured is `null` and shown as "provider default". Studio does not guess.
- The guide uses `models.guide`, or the reviewer when that is missing, and only with `guide.enabled`.
- `configHash` is taken from the `review started` line, because only Kerpeten can compute it.
- `usage` can hold a `judge` entry with the reviewer's model. That is Kerpeten's publication audit and is labeled so.

## 8. Platforms

### 8.1 Remote detection

A port of `RemoteProject`: accepts `https`, `ssh` and `git@host:path`, removes `.git` and credentials, allows nested
GitLab groups. `github.com` and `gitlab.com` are known. Other hosts are matched against the hosts of `gh auth status`
and `glab auth status`, then the project's `platform` key. Otherwise the platform is `unknown` and the user picks it.

Only the `origin` remote is used, as in Kerpeten.

### 8.2 Reading

All calls are `gh api` or `glab api` with `--hostname <host>`, a 120-second limit and a 20 MB limit. `glab` also gets
`GLAB_COLOR=never` and `GLAB_CHECK_UPDATE=false`. For `gh`, `CLICOLOR_FORCE` and `GH_FORCE_TTY` are removed.

| Purpose | GitHub | GitLab |
|---|---|---|
| List | `repos/{o}/{r}/pulls?state=open&per_page=100` with `--paginate --slurp` | `projects/{enc}/merge_requests?state=opened&per_page=100` with `--paginate --output ndjson` |
| Detail | `repos/{o}/{r}/pulls/{n}` | `projects/{enc}/merge_requests/{n}` |
| Comments | `pulls/{n}/comments`, `pulls/{n}/reviews`, `issues/{n}/comments` | `merge_requests/{n}/discussions` |
| Diff for positions | Local git | `merge_requests/{n}/diffs` |
| Account | `user` | `user` |

- `{enc}` is `encodeURIComponent("group/sub/project")`.
- The GitHub list has no diff stats (checked live), and the GitLab list has no `diff_refs` and no line counts. Sizes
  therefore come from one GraphQL call per 100 open MRs (`gh api graphql`, `glab api graphql`, 30-second limit), made next
  to the list call. A size is used only when its head commit matches the list. If the size call fails, the list still loads
  and says why the sizes are missing.
- `baseSha` is `base.sha` on GitHub and `diff_refs.start_sha` on GitLab, the same as Kerpeten. It is not the merge base.
- The cache is fresh for 60 seconds and is then refreshed when the list is opened. There is no background polling.
- A list that could not be read whole shows an error and the last known data with its age, never a short list as if it
  were complete.

### 8.3 Posting a line comment

**GitHub**: `POST repos/{o}/{r}/pulls/{n}/comments`

```json
{
  "body": "...",
  "commit_id": "<headSha>",
  "path": "src/a.ts",
  "side": "RIGHT",
  "line": 14,
  "start_side": "RIGHT",
  "start_line": 12
}
```

`start_line` and `start_side` only when the range has more than one line. Kerpeten itself posts one review with many
comments. For a single comment this endpoint is better: the answer has `id` and `html_url`, so nothing must be read back.

**GitLab**: `POST projects/{enc}/merge_requests/{n}/discussions`

```json
{
  "body": "...",
  "position": {
    "position_type": "text",
    "base_sha": "...",
    "start_sha": "...",
    "head_sha": "...",
    "old_path": "src/a.ts",
    "new_path": "src/a.ts",
    "new_line": 14,
    "line_range": {
      "start": { "type": "new", "new_line": 12 },
      "end": { "type": "new", "new_line": 14 }
    }
  }
}
```

- The three commits come from a fresh `diff_refs`.
- `GitLabDiffLines` is ported: an added end line sends only `new_line`. An unchanged one sends `old_line` too, and its
  range end has both numbers and no `type`.
- `collapsed` or `too_large` files, and lines outside the hunks, cannot take a line comment.
- The answer must contain a note with a `position`. If GitLab dropped it, the record is stored as a general comment and
  the UI says so.
- Discussions are published at once and do not touch the user's own drafts, unlike Kerpeten's draft route.

The body goes in on stdin (`--input -`), so it never appears in the arguments.

### 8.4 Posting a general comment

GitHub `POST repos/{o}/{r}/issues/{n}/comments`, GitLab `POST projects/{enc}/merge_requests/{n}/notes`, body `{"body"}`.

### 8.5 Checks before every post

1. Read the MR again. Not open: warn. Head differs from the run's head: answer `409 head_moved`. On GitHub the user may
   still post on the reviewed commit. On GitLab a new run is needed.
2. Check that the lines are in one hunk. If not: answer `422 not_commentable`, and the UI offers a general comment with
   a link to the lines.
3. Insert the record as `sending`. The unique index stops a second post of the same finding.
4. Send. Outcomes:
   - `posted` with id and URL
   - `failed` when the platform certainly wrote nothing. Retry is allowed.
   - `unknown` after a time-out or an unreadable answer. Studio then reads the comments and looks for the finding marker
     or the exact body. Until that is settled, a retry needs an explicit confirmation.

### 8.6 Comment text

- **Planned finding**: the body from `comment_plan.line_comments`, unchanged. The match is made by the fingerprint in the
  marker on its last line.
- **Finding without a planned comment** (`summary`, `stored`, judge error): Studio renders the same layout: labels,
  title, body, fix, marker. Mentions, issue references and GitLab quick actions in model text are neutralized. A
  `/merge` at the start of a line would otherwise run.
- **Edited**: the user edits the text without the marker. Studio removes any `<!-- kerpeten:` line from the input and
  appends the original marker. The marker lets the next Kerpeten run recognize the finding as already written and read a
  👎 on it.
- **Custom comment at a finding**: same, with a checkbox to leave the marker out.
- **Insert summary**: inserts `comment_plan.summary.body` **without** its marker. With the marker, Kerpeten would treat
  all commits up to it as reviewed and skip findings the user never posted.
- Limit: 60,000 characters.
- Text the user types is sent as typed. For GitLab, a line starting with `/` shows a quick action warning.

## 9. Security

### 9.1 Server

- Binds to `127.0.0.1` only.
- `Host` must be exactly `127.0.0.1:<port>`, which stops DNS rebinding.
- Requests with an `Origin` other than the own one are refused.
- The start URL is `/?token=<nonce>`. The nonce is 32 random bytes, valid once and for 60 seconds. The page removes it
  from the address bar and exchanges it at `POST /api/session` for a session token.
- The session token is sent as `Authorization: Bearer`. It is kept in `sessionStorage`. A cookie would be sent to every
  other local server too, because cookies ignore ports.
- The event stream is read with `fetch`, not `EventSource`, because that cannot send the header. Verified in WebKitGTK.
- Header: `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src
  'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- Request bodies: at most 1 MB, JSON only.

### 9.2 Input

- Processes start from argument arrays. Values from outside never begin an argument: numbers are checked integers, commit
  ids match `^[0-9a-f]{40}$`, and git calls use `--end-of-options`.
- Repository paths are resolved with `realpath`. A file path for a snippet must be in the git tree of the commit. It is
  read with `git cat-file`, never from disk.
- `open-external` accepts only `https` URLs whose host is the project's.
- Titles, bodies, authors, logs and findings are outside data. The UI inserts them as text nodes. The mockup uses
  `innerHTML` with escaping, which is fine for a mockup and is not ported.

### 9.3 Secrets

- Source order per variable: environment, then `~/.config/kerpeten-studio/secrets.json` (mode 0600, directory 0700,
  written to a temporary file and renamed).
- The file is needed because an app started from the desktop does not see variables exported in a shell profile.
- Secrets are never in the database, never returned by the API (only `set: true` and the source), and never in process
  arguments.
- The redactor replaces every known secret value, its JSON-escaped form, `Authorization` headers and credentials in URLs.
  It runs before a log line is stored or sent.
- Kerpeten's own ChatGPT sign-in is left alone. Studio only shows `kerpeten auth status`.

## 10. Project discovery

- Walks each root breadth first with `readdir`. Default depth 5, configurable from 0 to 10. A root can be a repository.
- A directory with a `.git` directory or file is a repository. The walk does not go below it unless "nested
  repositories" is on for the root.
- Skipped: `node_modules`, `.worktrees`, `dist`, `build`, `target`, `.gradle`, `.venv`, `vendor`, `.cache`, `.idea`,
  `out`, `.next`, `Pods`, plus the user's own list. Symbolic links are not followed.
- Repositories with the same git common directory are one project, so linked worktrees are not listed again. Submodules
  are found but hidden by default.
- A folder that cannot be read is reported in the scan result.
- A repository that is gone stays with its run history and is marked missing.

Read per repository: origin, platform, host, path, default branch (`refs/remotes/origin/HEAD`, else from the platform),
current branch, shallow or partial, and for `.kerpeten.yml`, `REVIEW.md`, `AGENTS.md`, `CLAUDE.md`, skills and `mcp`: on
the default branch, only in the working tree, or missing.

Real check on the Kerpeten workspace: at depth 5 with this skip list it gives 7 repositories: the 5
projects and 2 test fixtures under `reports/`. Without the skip list it gives 27. The user can hide single projects.

## 11. SQLite schema

`PRAGMA journal_mode = WAL; foreign_keys = ON; busy_timeout = 5000`. Migrations are numbered and run in a transaction.
The version is in `PRAGMA user_version`. Times are ISO 8601 in UTC, ids are UUIDv7.

```sql
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
) STRICT;

CREATE TABLE roots (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  max_depth INTEGER NOT NULL DEFAULT 5 CHECK (max_depth BETWEEN 0 AND 10),
  nested INTEGER NOT NULL DEFAULT 0,
  last_scan_at TEXT,
  last_scan_problems_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  root_id TEXT REFERENCES roots(id) ON DELETE SET NULL,
  path TEXT NOT NULL UNIQUE,
  common_dir TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('github', 'gitlab', 'unknown')),
  platform_override TEXT CHECK (platform_override IN ('github', 'gitlab')),
  host TEXT,
  remote_path TEXT,
  default_branch TEXT,
  current_branch TEXT,
  is_shallow INTEGER NOT NULL DEFAULT 0,
  is_partial INTEGER NOT NULL DEFAULT 0,
  is_submodule INTEGER NOT NULL DEFAULT 0,
  inspection_json TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  missing INTEGER NOT NULL DEFAULT 0,
  scanned_at TEXT NOT NULL
) STRICT;

CREATE TABLE project_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  config_mode TEXT NOT NULL DEFAULT 'fill' CHECK (config_mode IN ('fill', 'project', 'studio')),
  config_override_yaml TEXT,
  review_md_mode TEXT NOT NULL DEFAULT 'fallback'
    CHECK (review_md_mode IN ('fallback', 'project', 'studio', 'append')),
  skills_mode TEXT NOT NULL DEFAULT 'fallback' CHECK (skills_mode IN ('fallback', 'project', 'merge')),
  mcp_mode TEXT NOT NULL DEFAULT 'fallback' CHECK (mcp_mode IN ('fallback', 'project', 'merge')),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE trusted_endpoints (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  variable TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, variable, url)
) STRICT;

CREATE TABLE default_documents (
  kind TEXT PRIMARY KEY CHECK (kind IN ('config_yaml', 'review_md')),
  content TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE default_skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  body TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE default_mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  token_env TEXT,
  tools_json TEXT,
  position INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE merge_requests (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  author TEXT,
  state TEXT NOT NULL CHECK (state IN ('open', 'closed', 'merged')),
  draft INTEGER NOT NULL,
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT,
  web_url TEXT NOT NULL,
  additions INTEGER,
  deletions INTEGER,
  changed_files INTEGER,
  details_head_sha TEXT,
  platform_updated_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (project_id, number)
) STRICT;

CREATE TABLE review_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  mr_number INTEGER NOT NULL,
  mr_title TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN
    ('queued', 'preparing', 'running', 'succeeded', 'partial', 'failed', 'cancelled', 'interrupted')),
  phase TEXT,
  full_review INTEGER NOT NULL DEFAULT 1,
  extra_context TEXT,
  kerpeten_version TEXT NOT NULL,
  reviewer_provider TEXT,
  reviewer_model TEXT,
  reviewer_effort TEXT,
  reviewer_profile TEXT,
  judge_provider TEXT,
  judge_model TEXT,
  judge_effort TEXT,
  guide_provider TEXT,
  guide_model TEXT,
  guide_effort TEXT,
  attribution_json TEXT,
  effective_config_json TEXT,
  effective_review_md TEXT,
  config_hash TEXT,
  process_group INTEGER,
  exit_code INTEGER,
  failure_reason TEXT,
  failure_message TEXT,
  review_json TEXT,
  finding_count INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  CHECK (state NOT IN ('running', 'succeeded', 'partial')
    OR (attribution_json IS NOT NULL AND reviewer_model IS NOT NULL AND judge_model IS NOT NULL))
) STRICT;

CREATE INDEX review_runs_by_mr ON review_runs (project_id, mr_number, created_at DESC);
CREATE UNIQUE INDEX review_runs_one_active ON review_runs (project_id, mr_number)
  WHERE state IN ('queued', 'preparing', 'running');

CREATE TABLE run_logs (
  run_id TEXT NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('studio', 'log', 'notice')),
  level TEXT,
  text TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
) STRICT, WITHOUT ROWID;

CREATE TABLE run_findings (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  fingerprint TEXT NOT NULL,
  file TEXT NOT NULL,
  start_line INTEGER NOT NULL,
  end_line INTEGER NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  priority TEXT,
  score REAL,
  verdict TEXT,
  action TEXT NOT NULL,
  extra_review TEXT,
  finding_json TEXT NOT NULL,
  planned_body TEXT,
  marker TEXT NOT NULL,
  commentable INTEGER NOT NULL,
  cites_studio_rules INTEGER NOT NULL DEFAULT 0,
  snippet_json TEXT,
  UNIQUE (run_id, position)
) STRICT;

CREATE TABLE posted_comments (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  mr_number INTEGER NOT NULL,
  run_id TEXT REFERENCES review_runs(id) ON DELETE SET NULL,
  finding_id TEXT REFERENCES run_findings(id) ON DELETE SET NULL,
  fingerprint TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('line', 'general')),
  source TEXT NOT NULL CHECK (source IN ('finding', 'edited', 'custom', 'general')),
  body TEXT NOT NULL,
  file TEXT,
  start_line INTEGER,
  end_line INTEGER,
  head_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sending', 'posted', 'failed', 'unknown')),
  platform_ref TEXT,
  url TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  posted_at TEXT
) STRICT;

CREATE UNIQUE INDEX posted_comments_one_per_finding
  ON posted_comments (project_id, mr_number, fingerprint)
  WHERE fingerprint IS NOT NULL AND source IN ('finding', 'edited') AND state IN ('sending', 'posted', 'unknown');
CREATE INDEX posted_comments_by_mr ON posted_comments (project_id, mr_number, created_at);
```

- The models of a run are known only after the base commit is fetched. A run without attribution can therefore be queued
  or fail, but the database does not let it run or succeed.
- The fingerprint index works across runs. A finding posted from an earlier run is shown as posted in a later one.
- `platform_ref` uses Kerpeten's form: `github:review_comment/123`, `gitlab:note/456`.
- Findings keep their own snippet (the lines with 6 lines around them), so old runs stay readable when the clone is gone.
- Retention: logs and `review_json` of the last 50 runs per project are kept. Findings, attribution and posted comments
  are kept always.

## 12. API

All paths need the session token except `/`, static files, `/api/health`, `/api/session` and `/api/window`. Errors have one shape:

```ts
export interface ApiError {
  readonly error: { readonly code: string; readonly message: string; readonly details?: unknown };
}
```

| Method and path | Request | Answer |
|---|---|---|
| `GET /api/health` | | `{ app: "kerpeten-studio", version }` |
| `POST /api/window` | Lock file secret in place of the session token | `202` |
| `POST /api/session` | `{ nonce }` | `{ token }` |
| `GET /api/events` | `?after=<id>` | Event stream (12.1) |
| `GET /api/system` | | `SystemStatus`: tool versions, sign-ins, problems |
| `GET /api/settings`, `PATCH /api/settings` | `Partial<Settings>` | `Settings` |
| `GET /api/fs/directories` | `?path=` | `{ path, parent, directories: string[] }`, names only |
| `POST /api/open-external` | `{ projectId, url }` | `204` |
| `GET /api/roots`, `POST /api/roots` | `{ path, maxDepth?, nested? }` | `Root[]`, `Root` |
| `PATCH /api/roots/:id`, `DELETE /api/roots/:id` | `Partial<Root>` | `Root`, `204` |
| `POST /api/roots/:id/scan` | | `202 { scanId }` |
| `GET /api/projects` | `?hidden=` | `ProjectSummary[]` |
| `GET /api/projects/:id` | | `ProjectDetail` with inspection |
| `PATCH /api/projects/:id` | `{ hidden?, platformOverride? }` | `ProjectDetail` |
| `GET /api/projects/:id/settings`, `PUT` | `ProjectSettings` | `ProjectSettings` |
| `GET /api/projects/:id/effective` | `?mr=` | `EffectiveSetup`: pieces, origins, problems |
| `POST /api/projects/:id/trust`, `DELETE` | `{ variable, url }` | `204` |
| `GET /api/projects/:id/merge-requests` | `?refresh=1` | `{ items: MergeRequest[], fetchedAt, stale, problem? }` |
| `GET /api/merge-requests` | | All cached open MRs |
| `GET /api/projects/:id/merge-requests/:n` | | `MergeRequestDetail` with runs |
| `GET /api/projects/:id/merge-requests/:n/discussions` | | `Discussion[]` |
| `POST /api/projects/:id/merge-requests/:n/comments` | `GeneralCommentRequest` | `PostedComment` |
| `POST /api/projects/:id/merge-requests/:n/runs` | `{ full?, extraContext? }` | `202 ReviewRun` |
| `GET /api/runs` | `?project=&mr=&state=&before=` | `ReviewRunSummary[]` |
| `GET /api/runs/:id` | | `ReviewRunDetail` |
| `GET /api/runs/:id/logs` | `?after=<seq>` | `LogLine[]` |
| `GET /api/runs/:id/raw` | | The stored `ReviewJson` |
| `POST /api/runs/:id/cancel` | | `202` |
| `DELETE /api/runs/:id` | | `204`, only finished runs |
| `GET /api/runs/:id/snippet` | `?file=&start=&end=` | `Snippet`, at most 400 lines |
| `GET /api/findings/:id/draft` | | `{ body, marker, commentable, hints }` |
| `POST /api/findings/:id/comments` | `FindingCommentRequest` | `PostedComment` |
| `POST /api/comments/:id/reconcile` | | `PostedComment` |
| `GET /api/defaults` | | `Defaults` |
| `PUT /api/defaults/config` | `{ yaml, enabled }` | `{ yaml, problems }` or `422` |
| `POST /api/defaults/config/validate` | `{ yaml }` | `{ valid, problems }` |
| `PUT /api/defaults/review-md` | `{ content, enabled }` | `ReviewMdDefault` |
| `POST`, `PUT`, `DELETE /api/defaults/skills[/:id]` | `SkillInput` | `Skill` |
| `POST`, `PUT`, `DELETE /api/defaults/mcp[/:id]` | `McpServerInput` | `McpServer` |
| `GET /api/secrets` | | `{ name, set, source }[]` |
| `PUT /api/secrets/:name`, `DELETE` | `{ value }` | `204` |

```ts
export interface FindingCommentRequest {
  readonly requestId: string;
  readonly mode: "as_is" | "edited" | "custom";
  readonly body?: string;
  readonly startLine?: number;
  readonly endLine?: number;
  readonly keepMarker?: boolean;
  readonly allowOutdatedHead?: boolean;
  readonly asGeneral?: boolean;
}

export interface GeneralCommentRequest {
  readonly requestId: string;
  readonly body: string;
  readonly runId?: string;
}

export interface PostedComment {
  readonly id: string;
  readonly kind: "line" | "general";
  readonly source: "finding" | "edited" | "custom" | "general";
  readonly state: "sending" | "posted" | "failed" | "unknown";
  readonly ref: string | null;
  readonly url: string | null;
  readonly error: string | null;
  readonly postedAt: string | null;
}

export interface Snippet {
  readonly file: string;
  readonly headSha: string;
  readonly firstLine: number;
  readonly lines: readonly { readonly number: number; readonly text: string; readonly change: "added" | "context" }[];
  readonly truncated: boolean;
}
```

Status codes: `400` bad input, `401` no session, `403` wrong host or origin, `404`, `409` for `already_posted`,
`head_moved`, `run_active` and `delivery_unknown`, `422` for `not_commentable` and `invalid_config`, `502` for a platform
failure with its message.

`requestId` is made by the client per click. The same id gives the same record back, so a double click cannot post twice.

### 12.1 Events

One stream for the whole UI, because browsers allow only 6 connections per host:

```ts
export type StudioEvent =
  | { readonly type: "run.state"; readonly runId: string; readonly state: RunState; readonly phase: string | null }
  | { readonly type: "run.log"; readonly runId: string; readonly lines: readonly LogLine[] }
  | { readonly type: "scan.progress"; readonly rootId: string; readonly found: number; readonly done: boolean }
  | { readonly type: "mrs.updated"; readonly projectId: string }
  | { readonly type: "comment.updated"; readonly comment: PostedComment }
  | { readonly type: "resync" };
```

- Format `id:`, `event:`, `data:`. A keep-alive every 15 seconds. `server.timeout(request, 0)` for this route, because
  `Bun.serve` closes idle connections.
- The server keeps the last 1,000 events. When `after` is older, it sends `resync` and the UI loads its data again.
- Log lines are grouped for 100 ms.

## 13. Layout

```
kerpeten-studio/
  package.json
  tsconfig.json                    server, types: bun
  tsconfig.ui.json                 UI, lib: DOM
  README.md
  docs/PLAN.md
  design/                          mockup and tokens, input for the UI
  scripts/
    build.ts                       UI bundle and compiled binary
    check.ts                       types, tests, no-comment and zero-dependency checks
  src/
    main.ts                        arguments, mode, composition
    app/
      StudioApp.ts                 builds and connects all services
      InstanceLock.ts
      DataPaths.ts
      Doctor.ts
    shared/types/                  API types, used by server and UI
    server/
      HttpServer.ts
      Router.ts
      SessionGuard.ts
      EventHub.ts
      StaticAssets.ts
      routes/                      one class per resource
    process/
      CommandRunner.ts             spawn, limits, stdin, group kill
      LineReader.ts
      Redactor.ts
    storage/
      Database.ts
      migrations/
      *Repository.ts               one per aggregate
      SecretStore.ts
    projects/
      RepositoryScanner.ts
      ProjectInspector.ts
      RemoteAddress.ts
    platform/
      PlatformClient.ts            interface
      GitHubClient.ts
      GitLabClient.ts
      GitLabDiffLines.ts
      CommentableLines.ts
      MergeRequestService.ts
    defaults/
      DefaultsService.ts
      ConfigComposer.ts
      ReviewMdComposer.ts
      SkillComposer.ts
      McpComposer.ts
      EffectiveSetupResolver.ts
      EndpointTrust.ts
      ConfigValidator.ts
    review/
      RunQueue.ts
      ReviewRunner.ts
      RepositoryCache.ts
      RunRepository.ts
      ShadowBase.ts
      KerpetenCli.ts               lookup, version, arguments
      ReviewJsonReader.ts          checks the shape by hand
      LogParser.ts
      SnippetReader.ts
      RunRecovery.ts
    comments/
      CommentPoster.ts
      CommentRenderer.ts
      CommentMarker.ts
    window/
      WindowLauncher.ts            parent side, renderer fallback
      WindowHost.ts
      GtkWindowHost.ts
      gtk-symbols.ts
      window-main.ts               entry of the child
    ui/
      index.html
      main.ts
      core/                        dom.ts, store.ts, api.ts, events.ts, router.ts
      components/
      views/
      styles/
  test/
    unit/  integration/  window/
    support/                       FakeGh, FakeGlab, FakeModelServer, GitFixture
```

`Bun.build` bundles `src/ui/index.html` at start in development. `scripts/build.ts` writes the bundle and makes one binary
with `bun build --compile`. The window child is the same program started with `__window`, so it works in both forms.

## 14. Frontend

- **Navigation** follows the mockup: Projects, Active MRs, Review runs, Studio defaults. Dark and light theme from the tokens.
- **`core/dom.ts`**: `h(tag, props, ...children)` creates elements and sets text only as text nodes. There is no function
  that takes an HTML string.
- **`core/store.ts`**: a small typed store with `get`, `update`, `select(selector, listener)`. A view re-renders only its
  own region. Focus and scroll are kept because inputs are not rebuilt while they are edited.
- **`core/api.ts`**: typed calls, one `ApiFailure` class. **`core/events.ts`**: stream reader with reconnect.
- **Routes** use the hash: `#/projects`, `#/projects/:id`, `#/mrs`, `#/mrs/:project/:n`, `#/runs/:id`, `#/defaults/:tab`.

| View | Content |
|---|---|
| Projects | Roots, scan, search, platform filter. Per project: which pieces are the project's, Studio's or missing |
| Project | Effective setup with origins, modes per piece, trust decisions, runs |
| Merge requests | All or one project, filters, stats, last run state, "Review" |
| Run | Live phase and log, cancel. Then the result |
| Result | Attribution strip, findings, summary, skipped and unreviewed files, skills, MCP, extra reviews, guide, usage, log |
| Defaults | Tabs: config (form and YAML), REVIEW.md, skills, MCP servers, secrets, settings |

**Attribution strip**, always visible on a result:

```
Reviewer  chatgpt / gpt-6.3-astra   effort: provider default   profile: not set   [Project]
Judge     chatgpt / gpt-6-luna      effort: max                                   [Project]
Guide     off
REVIEW.md [Project]    Skills 2 [Studio]    MCP 1 [Studio]    Kerpeten 0.17.0
```

**Finding card**: priority, score, category, verdict, place, snippet with marked lines, body, fix, judge rationale,
evidence. Buttons: Post, Edit and post, Custom comment, Copy. After posting: state and link. Unsent drafts are kept in
`localStorage` per finding and MR.

**Config editor**: the form covers models, effort, profile, thresholds, limits, guide and language. Both sides edit the
same YAML text. When the YAML has comments or keys the form does not know, a form edit would lose them, so the UI says so
and asks before it rewrites the text.

**Markdown** in previews: a small renderer for headings, lists, code, bold, links and rules, built from DOM nodes. Links
go through `open-external`. HTML in comments is shown as text.

Accessibility: full keyboard use, visible focus, `aria-live` for run state, states never by color alone.

## 15. Implementation phases

Each phase ends usable and with its gate green. Phases 2 and 3 can run in parallel after phase 1. So can the UI and
server parts inside a phase once the shared types exist.

| Phase | Content | Gate |
|---|---|---|
| **0. Foundation** | Project files, `CommandRunner`, `Redactor`, paths, lock, database, server, session, events, `--headless`, `scripts/check.ts` | Security tests (16.2) pass. `dependencies` is empty. |
| **1. Projects** | Scanner, inspection, remotes, projects UI, UI core | The Kerpeten workspace gives the 7 repositories of section 10. No scanned repository changes. |
| **2. Merge requests** | GitHub and GitLab reading, cache, list and detail, discussions | Fakes cover pages, errors and nested groups. A read-only check against the owner's real projects. |
| **3. Defaults** | Editors, composition, provenance, validation, secrets, trust | Every row of the tables in 7.1 to 7.5 is a test. |
| **4. Review engine** | Cache, run repository, shadow base, runner, live log, cancel, recovery | The matrix in 16.3 passes against real Kerpeten 0.17.0 with the fake model. |
| **5. Results** | Result view, attribution, snippets, raw JSON, history | Recorded `ReviewJson` files of all shapes render: partial, extra reviews, guide, judge error, empty. |
| **6. Posting** | Line, edited, custom and general comments, reconcile | Fakes pass. Then one post of each kind on a scratch PR and MR, **after the owner agrees**. |
| **7. Window** | GTK host, launcher, renderer fallback, close behavior | Offscreen test, then a manual check of a visible Wayland window: typing, copy and paste, resize, close during a run, start again. |
| **8. Release** | Compiled binary, `.desktop` file, icon, README, `doctor` | The binary starts on this host without a source checkout, and a full review works. |

The window comes late on purpose. Everything before it is testable in the browser and headless.

If work is tracked in Backlog.md, one parent task with one task per phase fits. No task was created for this plan.

## 16. Test plan

`bun test` only. Each test uses its own temporary directory and `--data-dir`. No test uses the network or a real account.

### 16.1 Unit

- `RemoteAddress`: https, ssh, scp form, ports, credentials, nested groups, invalid
- `RepositoryScanner`: depth, skip list, `.git` file, linked worktrees, submodules, unreadable folder, link loop
- `ConfigComposer`: missing, `fill`, explicit empty, `platform` and `backend`, all modes, broken YAML
- `ReviewMdComposer`: every row of 7.3 and the size limit
- `GitLabDiffLines`, `CommentableLines`: the cases of the harness tests
- `CommentMarker`: read, strip, append, paths with non-ASCII characters
- `CommentRenderer`: mentions, quick actions, open code fences
- `Redactor`: plain, JSON-escaped, overlapping, split across chunks
- `LogParser`, `ReviewJsonReader`: known, unknown and damaged input

### 16.2 Security

Wrong `Host`, foreign `Origin`, no token, used or expired nonce, oversized body, path traversal in the snippet route,
MR title with markup shown as text, project path with spaces, quotes and a leading `-`, and secrets absent from database,
log, events and answers.

### 16.3 Integration

`GitFixture` makes real repositories. `FakeGh` and `FakeGlab` are Bun scripts first in `PATH` that record calls and answer
from files. `FakeModelServer` speaks the OpenAI chat format on loopback, so the **real** Kerpeten runs end to end at no
cost. The rig used for section 2 is the starting point.

| Topology | Pieces | Expect |
|---|---|---|
| Base is the merge base | Nothing in the project | All injected, clean diff, no false notice |
| Base has moved on | Nothing | Same |
| Base merged into the branch | Nothing | Same |
| Root commit as base | Nothing | Same |
| Branch commit that merged an annotated tag of the base | Nothing | Same |
| Earlier review present, not `--full` | Nothing | Incremental scope |
| Any | Project config without `mcp` | Studio's `mcp` added, project keys kept |
| Any | Everything in the project | No replace refs, same result as plain Kerpeten |
| MR edits `.kerpeten.yml` | Project config | Base file in force, true notice |
| Only `AGENTS.md` | | Combined `REVIEW.md` |
| Self-hosted host | | `platform` set |
| Shallow clone, partial clone, linked worktree | | Run succeeds |

Also: parallel runs of two MRs with the same base, head moving between list and run, cancel in every phase with **no
process left in the group** (through the real npm wrapper), kill and restart of Studio, `attribution_mismatch`, post
outcomes `posted`, `failed`, `unknown` and reconcile, double click, and the user's repository byte-identical after every
case.

### 16.4 Window

An offscreen window (`gtk_offscreen_window_new`) loads a page that reads the event stream and reports back. Checked: page
loaded, server answers during `gtk_main()`, foreign navigation blocked, clean exit, a killed child leaves the server
running, a killed server ends the child. Skipped with a visible reason when there is no display.

### 16.5 Speed

Unit and integration files run in parallel, and each should finish within a minute. Tests share no state.

## 17. Risks

| Risk | Handling |
|---|---|
| A new Kerpeten reads the base in a way that ignores replace refs | Checks in 6.4 and 6.7 stop the run. The matrix runs against each new version before it is allowed. |
| Kerpeten's JSON or log changes | Minimum version 0.17.0. A newer minor version shows a notice. Unknown JSON fields are kept in the raw view. |
| WebKit rendering trouble on NVIDIA and Wayland | Renderer steps in 4.4, browser as the last one |
| Large repositories: one full checkout per run | At most 2 runs, free space checked first, run directory deleted afterwards |
| The user's git removes borrowed objects during a run | MR commits are in the cache. Git keeps recent unreachable objects for two weeks. A read error is a clear failure. |
| The user's private rules show up in posted comments | Badge and hint, see 7.3 |
| Model cost | The run dialog names the models and extra reviews. No run starts by itself. |
| `secrets.json` is plain text | Mode 0600, environment preferred. A keyring can replace it behind `SecretStore`. |

**Suggestions for Kerpeten itself**, not needed for v1: an option to pass defaults directly (`--defaults <dir>`), which
would replace the shadow base, and `models` plus `config_hash` in `ReviewJson`, which would replace reading the log.
Backlog TASK-54 (configuration from the backend) goes in the same direction.

## 18. Deviations from the brief

| Brief | Plan | Reason |
|---|---|---|
| Detached git worktree | Separate throwaway repository with one detached working tree | No write to the user's `.git`, and private replace refs |
| Skills through a local MCP server, or another way | Skills in the shadow base | Works without a server and without a config slot |
| `REVIEW.md` through `--extra-context`, or a shadow commit | Shadow base | Extra context has less authority in the prompt |
| Navigate to `?token=<nonce>` | Same, but the nonce is exchanged once for a bearer token | A long-lived token would stay in the history |
