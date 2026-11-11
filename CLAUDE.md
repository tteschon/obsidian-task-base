# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Task Base is an Obsidian plugin for a note-per-task system: each task is a markdown note identified by `type: task` frontmatter, with RRULE recurrence in `frequency`. README.md is the authoritative spec for behaviour (the note contract, completion and rescheduling rules, the next-due policy) — read the relevant section before changing behaviour, and update it alongside the code.

## Commands

```bash
npm run dev      # esbuild watch; writes main.js/manifest.json/styles.css into the vault plugin dir
npm run build    # tsc typecheck + minified build into the repo root
npm test         # node:test via tsx over test/*.test.ts
npm run lint     # eslint over src, test, *.mjs
npx tsx --test test/recurrence.test.ts              # one suite
npx tsx --test --test-name-pattern="one-time" test/completion.test.ts   # one test
obsidian plugin:reload id=task-base                 # reload in Obsidian after a dev rebuild
```

CI runs `npm run lint`, `npx tsc -noEmit -skipLibCheck`, and `npm test`. A separate workflow runs Obsidian's community-directory review (`obsidianmd/obsidian-workflows`); the eslint config deliberately includes `eslint-plugin-obsidianmd` and type-aware rules so those findings surface locally. Every `eslint-disable` needs a `-- reason` suffix.

`npm run dev` requires a destination from `VAULT_PLUGIN_DIR` or the gitignored `.vault-plugin-dir` file, and fails loudly without one.

## Releasing

`npm version patch && git push --follow-tags`. `npm version` runs `version-bump.mjs`, which keeps `manifest.json` and `versions.json` in step with `package.json`. Tags have no `v` prefix. The release workflow refuses a tag that disagrees with `manifest.json`; the `Release drift` workflow flags a manifest version with no matching release (that state breaks installs silently). Record changes in CHANGELOG.md (Keep a Changelog format).

## Architecture

- **Pure vs. Obsidian-bound split.** Tests run in plain Node and cannot import `obsidian`. So the logic worth testing lives in modules that never import it: `dates.ts`, `recurrence.ts`, `model/frontmatter.ts` (all text/YAML manipulation), `model/assetLink.ts`, `model/completion.ts`, `model/reschedule.ts`, `model/baseFile.ts`, `settingsData.ts` (vs. `settings.ts`, which holds the setting tab). Keep new decision logic in a pure module and have the Obsidian-facing code (`model/task.ts`, repositories, `ui/`, `main.ts`) call it.
- **Decide, then write.** `completionPatch` and `rescheduleOverdue` return a `TaskPatch` plus an outcome kind; `writeTask` in `model/task.ts` applies it via `processFrontMatter`. Clearing a field writes `null` and then `normalizeEmptyKeys` rewrites it to a bare `key:`. An empty string is never written, because Bases treats `""` as non-null and the base's filters would match the wrong rows.
- **Repositories mirror the base.** Bases has no plugin API. `TaskRepository` walks the vault's metadata cache and re-implements the base filter (`type == "task"` and not in an excluded folder). `baseFile.ts` generates the `.base` file from the same Excluded folders setting. If either filter changes, the other must change with it. `AssetRepository` matches `type: asset` anywhere, not by folder.
- **Dates are floating, all-day `YYYY-MM-DD` strings (`ISODate`).** `dates.ts` builds them with `Date.UTC` and reads them back with `getUTC*`. Never mix in local-time getters (`todayISO` is the only local read). `rrule` is imported only through `rruleCompat.ts`, which handles the CJS/ESM difference between esbuild and Node's test loader.
- **Next-due policy** (`recurrence.ts` `nextDue`): skip the rest of the period the task was completed in, then take the next occurrence. Rules with no BY-day step one period from the anchor. This is intentionally not `rrule.after(today)`; see README "How the next due date is computed". Rescheduling uses `nextDueOnOrAfter`, which steps the due-date chain forward from the current due date. That is different from completing today.

## Invariants (from README; violating these is a bug)

- Never delete a note, and never write `.obsidian/types.json`.
- A recurring task is never left at `done: true`. An unreadable `frequency` makes complete and reschedule refuse or skip; it is never treated as one-time.
- `type` is never rewritten. Edits that don't change the notes leave the body byte-identical. Everything from `## Service log` down is never passed through the notes editor.
- Renames go through `fileManager.renameFile` so links update. A name collision is refused, not auto-numbered.
- Don't name a method on `TaskListView` after a Workspace lifecycle verb such as `open`. `View.open()` exists at runtime but not in `obsidian.d.ts`, and overriding it blanks the pane with no error.
- The plugin makes no network requests and reads only frontmatter of notes it wasn't asked to open.
