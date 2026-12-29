# Kerpeten Studio

Desktop design contract · Bun + native WebView · HTML, CSS and TypeScript

Open [mockup.html](mockup.html) directly. It starts on a completed dry run so the reviewer, judge, source and first actionable defect are visible together. Use the left rail or keys 1–4 to explore. The first stylesheet inside the file mirrors [studio-tokens.css](studio-tokens.css). In the application, import that stylesheet once and keep view styles separate.

The prototype uses English labels, synthetic projects and shared fixture findings across MRs. All operations run in memory. Reload resets everything. A path entry simulates a native folder picker, timers simulate work, and posted references lead to local discussion entries. It has no network, storage, CLI or filesystem bridge. Markdown preview covers headings, bullets, bold and inline code. The YAML demo supports the displayed mapping fields, two-space indentation and single-line scalars. Use the application's real parser and CLI validation for production. The behaviors below describe the product, including recovery states outside the demo.

## Visual language

Preserve the pincer tile from the website favicon, including the 512-unit viewBox, orange gradient, white strokes and dark central rivet. Display at 29 px next to lowercase **kerpeten** at 21 px, weight 770, tracking −.045em. Set STUDIO in 10 px mono with .07em tracking. Use the landing page's three skewed orange stripes before a single overline per view. Reserve the benchmark site's tabular numerals for scores, times and counts. One subtle orange radial glow and the 15 px dotted field sit behind the configuration end of the model strip. Keep code, long text and tables on solid surfaces. Avoid grain over content, floating shadows on every card and decorative color on neutral metadata.

### Palette

| Role | Dark, default | Light |
| --- | --- | --- |
| Canvas / rail | #08090b / #0d0e10 | #fafaf9 / #f3f4f5 |
| Panel / raised / hover | #121417 / #191c20 / #202328 | #ffffff / #f5f6f7 / #eaebec |
| Border / divider / control | #2c2e31 / #25292e / #41454b | #dededb / #e6e8ea / #bec4ca |
| Text / muted / secondary | #eceef0 / #b0b1b6 / #9aa3ac | #101214 / #53565b / #59636d |
| Marker fill / on marker | #f25a2e / #101214 | #f25a2e / #101214 |
| Accent / text ink / wash | #ff7043 / #ff7043 / #2b1b16 | #e44818 / #c13a10 / #ffede5 |
| Code / line numbers | #101215 / #8a939c | #f8f9fa / #606973 |
| Added or verified | #58c58c on #14261d | #1f7349 on #e3f3ea |
| Deleted or refuted | #f0776d on #301b1d | #b82c23 on #fce9e7 |
| Pending or unverified | #edb96d on #302619 | #86520b on #fff2d9 |
| Informational | #9dbbf4 on #1b2638 | #345b96 on #e9f0ff |

Use marker orange for the primary action and 2 px active underline. Use accent ink for small text. Distinguish verdict, priority and planned destination with separate words or symbols. Green always needs a check, plus sign or readable status. Light-mode semantic inks are deepened for legibility. Set the root data-theme to dark or light before first paint and remember the user's selection locally. Apply color-scheme to native controls.

### Type, rhythm and interaction

- Prefer locally installed Hanken Grotesk Variable, Hanken Grotesk and system-ui. Use Commit Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, Liberation Mono and monospace for data. No runtime font download. Expect wider system fonts and longer Turkish labels.
- Page title 26–34 px / 1.14 at 720. Finding title 19 px / 1.3 at 680. Group title 15 px / 1.4 at 650. Body 14 px / 1.5, controls 13 px, data 12 px / 1.55, overlines 11 px / 1.5 with .07em tracking. Use 11 px only for short tags, headers and dense numbers. Increase code line height to 1.75 in diffs.
- Space scale 4, 8, 12, 16, 20, 24, 32 and 40 px. 1 px dividers. Radius 4 px tags, 6 px compact controls, 8 px regular controls, 10 px panels, 12 px dialogs. Default controls 34 px tall, minimum hit area 28 px. Buttons use a 16 px outline icon and 7 px gap.
- Hover raises a surface one step. Press moves it down 1 px. Selected navigation has orange ink on an orange wash. Selected tabs have text ink and an orange underline. Focus uses an offset 2 px orange outline. Keep disabled controls visible at half opacity with nearby explanatory text. A pending action reserves its width and disables repeat submission. Use 120 ms for hover and 180 ms for a 6 px dialog entrance. Honor reduced motion.
- Use semantic headings, native controls and disclosure elements. Expose current page, selected filters and pressed state programmatically. Give icon controls accessible names. Keep keyboard focus visible over scrollable content and restore focus to the invoking control after closing a modal. Use polite status messages, alerts for blocking errors and explicit text for progress. Keep text selectable except on controls.

## Desktop frame and navigation

| Viewport | Rail | Content | Result inspector |
| --- | --- | --- | --- |
| 1100–1250 px | 202 px | 20 px gutters, 16 px column gap | 276 px |
| 1251–1390 px | 224 px | 2.4vw gutters, 16 px gap | 296–320 px |
| 1391–1600+ px | 224 px | 2.4vw gutters capped at 40 px, 22 px gap | 23vw clamped to 296–360 px |

Center the page within a 1456 px maximum including gutters. Rail fills the viewport, scrolls independently and keeps the theme action at its foot. Main pane scrolls vertically. A 52 px breadcrumb row contains project, view and optional run number. Right side holds shortcut help and connection context. The demo's local-only message distinguishes simulated actions. The product should show the actual forge account and connectivity, because a local application can still contact a model, a tool or a remote forge.

Keep the active project selector directly below the mark. It displays repo, checked-out branch and forge. Selecting another project loads its open MRs, preserves drafts by remote and MR, and keeps running work addressable in history. Navigation order is Projects, Active MRs with count, Review runs, Studio defaults. Recent runs link to the exact run. Show kerpeten, gh, glab and ChatGPT readiness individually. Identify missing binary, signed-out, offline, unavailable model and ready states in text on focus. Offer recheck and copyable setup guidance. Only block actions that require the unavailable service.

Below 1100 px, put the inspector after findings and retain the Discussion jump. At 1020 px and below, convert the rail to wrapping horizontal navigation and stack multi-column editors. At short heights, allow modal scroll within 90vh and keep action buttons reachable. Truncate only secondary paths in lists, with a complete accessible value on focus. Wrap long titles, paths in detail and model IDs. Give code its own horizontal scroll. Preserve selection, scroll position and draft text across rerenders.

## Projects · Projeler

1. Show repository count, Rescan and Add project. Provide search by repository, path and branch with a forge filter. Group rows by source path. Mark direct repositories separately.
2. Add project opens a two-choice dialog. Workspace folder recursively discovers nested Git repositories. Individual repo validates just the selected repository. Use a native directory picker, display the chosen path, and show scan progress, folders skipped and duplicate matches. Canonicalize identities, avoid symlink loops and treat a worktree's .git file as a repository marker when supported. Do not descend into Git metadata.
3. Each row includes name, full local path, platform badge, local branch, open MR count and four independent source labels for Config, REVIEW.md, Skills and MCPs. Studio means Studio default. Explain the effective file, branch or source on focus. Repository title and count open Active MRs. Distinguish a detached HEAD, missing remote and unknown count from zero MRs.
4. Remove root lists the affected path and count before confirmation. Remove only the local registration and retain repositories still covered by another root. Never delete files. A missing root offers Locate and Remove. On initial launch show a folder illustration, one short instruction and Add project. During rescan keep current rows visible. Permission errors are reported per path with Retry. A filtered empty view offers Clear filters.

## Active MRs · Aktif MR'lar

Show the selected forge and project, open count, refresh time and Refresh. Combine text search over number, title and branches with author, Ready/Draft and Reviewed/Unreviewed filters. Use latest update first. Keep the last successful list visible during refresh and label stale data on failure.

Each row groups number and title above author, readiness, source → target, short head SHA and relative time with an absolute-time tooltip. The second group holds the size label (XS to XL), additions, deletions and changed file count. An unknown size says so. The last successful Studio run shows mode, highest scored finding and count. Show a dash for absent scores. Flag an older SHA as outdated. Clicking the run opens its snapshot. The title and Changes open the MR view on its diff, reviewed or not. Run review opens setup. Discuss goes directly to the discussion tab, including for an unreviewed MR. Show a distinct empty project state, no-open-MRs state, no-filter-matches state and a provider error with retry. A closed MR keeps historical results readable and disables publishing.

## MR view

One view per MR with three tabs: Changes, Discussion and Reviews. The hero shows title, state, author, branches, head SHA and size with Run review, Open on the forge, Refresh and Active MRs. Notices above the tabs name anything missing: a failed load, newer commits, a closed MR or a file list shorter than the platform total.

Changes shows the description, a filterable file list grouped by directory and one disclosure per file. Large diffs start closed and draw 500 lines at a time. Files without a patch say why and link to the forge. Added and context lines take a comment from the line number or from Comment on line. Unicode direction controls are shown as text. Discussion holds the general comment editor and every thread with its replies. Reviews lists this MR's runs and flags outdated ones.

## Run setup, execution and history

- Present the MR number, title and branch direction first. Dry run is selected every time. It prevents automatic publication. A user can still post a chosen comment explicitly later. Live post replaces the explanatory line with a warning naming the forge account, project, MR and automatic inline and summary behavior. Change the primary button to Start live post. Make switching modes reversible until launch.
- Incremental is the default request. Show the previous reviewed commit if available. Explain when the whole change will run because a marker is missing. Full review forces --full. Report the actual resulting scope. Reviewer provider, model, effort and profile (normal or heavy) and judge provider, model and effort are separate editable fields. Overrides last one run. Validate provider-specific effort and availability before enabling Start.
- Preview the four source labels against the target branch. Respect the CLI's effective source. A config edited only on the change normally takes effect after merge. Surface an explicit working-copy fallback if the CLI reports one. Explain a merged source by listing which fields were overridden. Keep model overrides separate from project-file provenance. Flag unsafe or missing configuration before launching.
- Show a six-step pipeline for Fetch & worktree → Config & skills → Reviewer → Judge → Final audit → Complete. Pending steps use a neutral clock, current step uses orange and completed steps use checks. Stream timestamped logs in a selectable mono pane. Follow the tail until manually scrolled away. Provide Resume following and Copy redacted log. Never print credentials. Allow a user to return via Review runs. In the demo, progress remains modal until canceled or complete.
- Cancel requests shutdown, prevents duplicate cancellation and waits for cleanup. Preserve stage, elapsed time, existing remote references and partial output. Distinguish Canceled, Failed, Partial and Complete. Never promise that cancellation deletes posted comments. For a failure, include the failed stage, actionable error, existing remote effects and Retry with dry run selected.
- Review runs lists local snapshots for the project, including status, run ID, MR number, head, reviewer, mode and scope. Opening one restores recorded settings and comments. Never relabel an older run with today's defaults. Empty history links to Active MRs.

## Result workspace

Keep run state and model identity above the first finding. The top line shows Dry run or Live post plus outcome. Next show MR title and number, branch pair, SHA, author, duration, Discussion and Run again. The three-column strip names reviewer model with provider, effort and profile, judge model with provider and effort, then Project .kerpeten.yml, Studio default or Merged with target and actual scope. Use values recorded by the run. Missing data reads Unavailable.

The right inspector completes the header with reviewed / total parts, skipped file disclosure with reasons, log access, active skill names, MCP server names and extras. Show stage totals in a segmented bar alongside a numerical table for input, output and cached tokens. Label cached tokens as a subset of input when the provider counts them that way. Sum input and output once. Include only reported stages and preserve missing versus zero counts. A failure in an extra review gets its own message.

### Findings

All findings, Planned inline, Summary, Stored and Extra reviews are counted filters. Extras may also be in a destination filter. The All count is the number of distinct records. Stored includes audited-out records and shows the exclusion reason. No findings after a complete run gets a clean result message with coverage. A partial run always shows the coverage warning first.

Each card orders priority or extra name, verdict, planned action, right-aligned score out of 100, title, explanation, file:start–end, numbered diff, proposed fix and a Judge rationale & evidence disclosure. Preserve code whitespace and show plus and minus glyphs as well as color. A valid extra review carries its name and validity with an Unscored label because the CLI does not assign a numeric score. Never fabricate a score, fix, evidence or source line. Refuted or stored records explain why automatic publication excluded them.

| Action | Visible behavior |
| --- | --- |
| Send comment | Immediately submit the original finding once. Inline destinations use the recorded file, range, diff side and head. A summary or stored finding posts as an individual general comment. State the destination in the accessible label and on hover. |
| Customize & send | Open a focused composer with the target MR and immutable anchor, prefilled title, body and fix. Clear & write my own empties the draft. Write and Preview preserve the text. Disable submission on whitespace. Keep draft on close. |
| Dismiss | Collapse the finding locally with a Restore action. Preserve the audit record and published links. Never delete a remote comment. |
| Posted ✓ | Replace both sending actions with a persistent reference to the resulting comment. A live run premarks only confirmed posts. A shared summary may be linked by several findings. |

Guard against duplicate clicks while a post is pending. On stale head or invalid line placement, keep the draft, show the conflicting SHA or range and offer refresh or an explicit switch to general. Never silently retarget an inline post. After uncertain delivery, reconcile with remote comments before retry. On authorization or network failure keep the original text, show the reason and let the user retry. Scope drafts by forge, project, MR, head, run and finding. General drafts belong to the MR.

### Discussion

The inspector includes a dedicated general Markdown editor with preview, Insert Kerpeten summary and Post. Append the summary to existing text, omit locally dismissed and stored items, and leave the result editable. A general post has no inline anchor. Clear the editor only after confirmation. Show newest entries first with author, time, comment reference, optional path, thread replies and resolved state. Collapse all discussion or individual threads independently. Posted references expand and focus the matching entry. Allow general comments before the first run. In that case hide the summary helper. Retain drafts on refresh, errors and navigation. Sanitize rendered Markdown and route approved external links through the host.

## Studio defaults · Genel Ayarlar

Display this rule persistently above all four tabs.

> Project-level definitions always win. Studio defaults apply automatically whenever a project does not specify its own.

Resolve Config, REVIEW.md, Skills and MCPs independently. An explicit empty or disabled definition counts as a project choice. Keep unreadable, invalid and absent sources distinct. Show errors for invalid project files instead of silently replacing them. A Merged badge requires a real field-level source map. Never imply all four resources came from one source. Store defaults in the user's local Studio data, outside repositories.

1. **Config** uses a structured form and raw .kerpeten.yml side by side. Group reviewer and judge separately, then guide enabled, comment language, inline and summary thresholds, duration, comment and parallelism limits, then named extra review prompts. Show the CLI's actual allowed profile, provider and effort values. Update raw text after form edits. Valid YAML updates the form. On parse errors, preserve raw content and last valid values, identify line and column, and block save until fixed. Production serialization should preserve supported advanced fields and comments. Validate threshold order, numeric limits, language tags and unique extra names. Allow up to three extra reviews.
2. **REVIEW.md** provides equal-width Markdown source and preview. Maintain scroll and cursor position while rendering. Empty preview explains that no additional rules are configured.
3. **Skills** uses a 245 px list and flexible SKILL.md editor. Show enabled state, name, description and Markdown body. Add, edit, disable and remove individual entries. Validate unique names and required metadata. Explain when the selected project has supplied its own skills.
4. **MCP servers** uses the same list pattern. Edit name, URL, token_env variable name, allowed tools, enabled state and explicit trust. Never collect or render the token itself. New servers begin disabled and untrusted. Changing a URL, credential reference or tool scope clears trust. Explain which endpoint and tools become accessible. Exclude untrusted servers from runs and surface the reason.

Changes stay staged across tabs. Save defaults validates all tabs, identifies the failing field and writes a complete local snapshot. Discard restores the last save. Preserve drafts if the file cannot be written. Warn before closing the application with unsaved edits. Missing limits and usage remain unset in the real editor.

## Keyboard and verification

| Key | Action |
| --- | --- |
| 1, 2, 3, 4 | Projects, Active MRs, Review runs, Studio defaults |
| / | Search on projects, MRs or changed files |
| J / K | Focus next or previous visible finding in a result, or file in the MR view |
| C | Focus general comment in a result or the MR view |
| T | Switch light and dark |
| Ctrl or Command + Enter | Post from the focused comment editor only |
| Ctrl or Command + S | Save Studio defaults |
| Escape | Close a dialog or the line comment editor without posting |
| ? | Show keyboard help |

Suppress single-character shortcuts in inputs, textareas, selects, composition events and modal dialogs. Escape never cancels running work implicitly. Keep Tab order consistent with reading order. Verify with keyboard-only navigation, both themes and native WebView font fallback. Exercise long labels, high zoom, stale heads, zero findings, incomplete runs, missing tools, rejected posts and a lost connection. The sample workflow is Projects → relay-api → #284 → Run review → Dry run → Customize & send → Posted link → Insert Kerpeten summary. Repeat after changing a default on a project with Studio source labels.
