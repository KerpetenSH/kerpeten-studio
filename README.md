# Kerpeten Studio

Local-only desktop UI for the [Kerpeten](https://github.com/KerpetenSH/kerpeten) AI code review CLI — built with **Bun**, **SQLite (`bun:sqlite`)**, **GTK3 / WebKit2GTK 4.1 (`bun:ffi`)**, and **zero npm runtime dependencies**.

## Features

- **Projects & `.git` Discovery**: Register workspace folders or single repositories; Studio scans `.git` entries (ignoring `node_modules`, `.worktrees`, build outputs, and symlink loops) and detects GitHub/GitLab remotes plus each repo's `.kerpeten.yml`, `REVIEW.md`, skills, and MCP servers.
- **Active MRs / PRs**: List open GitHub PRs (`gh`) and GitLab MRs (`glab`) per project with branch, diff stats, draft status, and latest Studio dry-run badge.
- **MR Changes View**: Filter files with `/`, step through them with `J` and `K`, and click a new line number to comment. Studio renders the selected file in batches of 240 rows. Split compares aligned lines, Unified shows patch order. Use ↑ and ↓ in the file header to jump between changes, or Focus to hide navigation (Esc exits). Mark files Viewed and hide them as you go. These flags are local to the MR head commit and never posted to the platform.
- **Commits** shows the MR history on demand. **Since last review** compares the commit graph against the latest successful Studio run or Kerpeten summary in the discussion. After a history rewrite, an unavailable baseline disables the filter. Click a SHA to open its commit on the platform.
- **Discussion** shows threads oldest first, followed by the comment editor. Press `C` to jump to it.
- **On-Demand Dry-Run Reviews**: Start reviews anytime with full model attribution (reviewer provider/model/effort/profile, judge provider/model/effort, config/REVIEW.md/skills/MCP provenance). Runs always execute with `--dry-run --json` in an isolated throwaway repository — your working tree and `.git` are never modified.
- **Finding Review & Custom Commenting**: Inspect findings with source snippets, severity, score, and live logs. Post any finding with one click (`Post as-is`), edit the generated comment, or write a completely custom comment (`Customize`).
- **General MR Comments & Discussions**: View existing MR/PR threads and post general comments directly from Studio.
- **Studio Global Defaults & Fallback Layer**: Configure global `.kerpeten.yml`, `REVIEW.md`, Skills (`SKILL.md`), MCP servers, and API secrets inside Studio. Whenever a project does not define them, Studio injects its defaults automatically via isolated `git replace` shadow base commits (preserving project `AGENTS.md` / `CLAUDE.md`).

## Requirements

- [Bun](https://bun.sh) `>= 1.3`
- `git`
- `kerpeten` CLI `>= 0.17.0` (automatically falls back to sibling `../kerpeten-harness/scripts/kerpeten.ts` if global `kerpeten` is older)
- `gh` (for GitHub) and/or `glab` (for GitLab), authenticated locally
- Linux with `libgtk-3.so.0` and `libwebkit2gtk-4.1.so.0` for the native window. Without them, and on macOS, Studio opens in your default browser.
- macOS on Apple silicon: the `kerpeten` CLI has no package for Intel Macs

## Install

```bash
bun add -g kerpeten kerpeten-studio

kerpeten-studio doctor     # check the tools Studio needs
kerpeten-studio            # open the desktop window (your browser on macOS)
kerpeten-studio --browser  # open in your browser
```

On macOS, keep the terminal open while you use Studio and stop it with Ctrl+C.

## Run from source

```bash
git clone https://github.com/KerpetenSH/kerpeten-studio.git
cd kerpeten-studio

# Check environment & tool availability
bun run doctor

# Launch native WebView desktop app (falls back to browser if needed)
bun run start

# Launch directly in your default browser
bun run dev:browser

# Run headless loopback server only
bun src/main.ts --headless
```

## Development & Verification

```bash
# Bundle frontend assets into dist/ui/
bun run build

# Verify zero runtime dependencies and code hygiene
bun run check

# Run unit, security, WebView, and end-to-end Kerpeten 0.17.0 tests
bun test
```

The end-to-end test runs a real review against a fake model, so it needs `kerpeten` 0.17.0 or newer: installed, or as a checkout in `../kerpeten-harness`.

## Release

Add a changeset with `bun run changeset` to a pull request that users will notice. After the merge to `master`, the `release` workflow opens or updates the pull request "chore: version packages". Merging that one publishes the new version to npm and creates the GitHub release.

## Design & Architecture Docs

- UI/UX design & interactive prototype (by Astra): [`design/DESIGN.md`](./design/DESIGN.md), [`design/studio-tokens.css`](./design/studio-tokens.css), [`design/mockup.html`](./design/mockup.html)
- Technical architecture & implementation plan (by Opus 5.6): [`docs/PLAN.md`](./docs/PLAN.md)

## License

[MIT](LICENSE)
