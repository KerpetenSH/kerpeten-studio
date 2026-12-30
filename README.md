<p align="center">
  <img src="https://raw.githubusercontent.com/KerpetenSH/kerpeten-studio/master/.github/assets/logo.png" alt="Kerpeten logo" width="128">
</p>
<h1 align="center">Kerpeten Studio</h1>
<p align="center"><b>A desktop app for <a href="https://github.com/KerpetenSH/kerpeten">Kerpeten</a>: review your open pull requests and post only the findings you agree with.</b></p>
<p align="center">
  <a href="https://www.npmjs.com/package/kerpeten-studio"><img alt="npm" src="https://img.shields.io/npm/v/kerpeten-studio?style=flat-square"></a>
  <a href="https://github.com/KerpetenSH/kerpeten-studio/actions/workflows/release.yml"><img alt="ci" src="https://img.shields.io/github/actions/workflow/status/KerpetenSH/kerpeten-studio/release.yml?branch=master&style=flat-square&label=ci"></a>
  <a href="https://github.com/KerpetenSH/kerpeten-studio/blob/master/LICENSE"><img alt="license" src="https://img.shields.io/npm/l/kerpeten-studio?style=flat-square"></a>
</p>

![A finished review: the findings with their code, score and priority](https://raw.githubusercontent.com/KerpetenSH/kerpeten-studio/master/.github/assets/review.png)

Studio runs on your machine, with your own `gh` and `glab` sign-ins. The docs are at [kerpeten.sh/docs/studio](https://kerpeten.sh/docs/studio/).

## What it does

- **All your projects.** Add a folder, and Studio finds the Git repositories in it with their GitHub or GitLab remotes.
- **Reviews on demand.** A review is always a dry run in a separate copy of the repository. It does not change your working tree and writes nothing to the pull request.
- **You choose what is posted.** Send a finding as it is, edit it first, or write your own comment.
- **The whole change.** Read the diff split or unified, comment on a line, mark files as viewed, and see the commits and the discussion.
- **Defaults for every project.** Studio can hold a `.kerpeten.yml`, a `REVIEW.md`, skills and MCP servers, and uses them where a project has none.

![The open pull requests of a project](https://raw.githubusercontent.com/KerpetenSH/kerpeten-studio/master/.github/assets/pull-requests.png)

![The diff of a pull request, before and after](https://raw.githubusercontent.com/KerpetenSH/kerpeten-studio/master/.github/assets/changes.png)

## Requirements

- [Bun](https://bun.sh) `>= 1.3`
- `git`
- `kerpeten` CLI `>= 0.17.0`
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

## Development

```bash
bun run build   # bundle the interface into dist/ui/
bun run check   # no runtime dependencies, no code comments
bun test
```

Studio is written in TypeScript for Bun, with `bun:sqlite` for its data and GTK 3 and WebKitGTK through `bun:ffi` for the window. It has no npm runtime dependencies.

The end-to-end test runs a real review against a fake model, so it needs `kerpeten` 0.17.0 or newer: installed, or as a checkout in `../kerpeten-harness`.

## Release

Add a changeset with `bun run changeset` to a pull request that users will notice. After the merge to `master`, the `release` workflow opens or updates the pull request "chore: version packages". Merging that one publishes the new version to npm and creates the GitHub release.

## Design

- Interface: [`design/DESIGN.md`](https://github.com/KerpetenSH/kerpeten-studio/blob/master/design/DESIGN.md) and [`design/mockup.html`](https://github.com/KerpetenSH/kerpeten-studio/blob/master/design/mockup.html)
- Architecture: [`docs/PLAN.md`](https://github.com/KerpetenSH/kerpeten-studio/blob/master/docs/PLAN.md)

## License

[MIT](https://github.com/KerpetenSH/kerpeten-studio/blob/master/LICENSE)
