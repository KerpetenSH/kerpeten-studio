# Changesets

A file in this folder says that the next version of Kerpeten Studio carries a change. The `release` workflow turns these files into a version on npm: it opens the pull request `chore: version packages`, and merging that one publishes.

A pull request that changes what a user of `kerpeten-studio` gets adds one file here, with any name that ends in `.md`:

```md
---
"kerpeten-studio": minor
---

The runs page filters reviews by project.
```

- `patch` for a fix, `minor` for something new or a changed behaviour, `major` for a change that breaks how people use Studio today.
- The text goes into `CHANGELOG.md` as it is. Write it for a user: what is new or different, in one or two sentences.
- A pull request that changes only tests, documents or the build needs no file.

`bun run changeset` asks the same questions in the terminal and writes the file.
