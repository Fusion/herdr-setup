# Third-party notices

## Flockbook (flockbook-modfeed)

The chat row format in `rows.js` comes from flockbook-modfeed's `feed` rows. It uses the `k` kinds `user`, `assistant` and `tools`, an `id` and `ts` on each row, and tool `calls` with `name`, `summary`, `done`, `error` and `output`. The rule that a `tool_use` with no `tool_result` yet is pending also comes from Flockbook. The code here is our own rewrite in JavaScript, and no Flockbook source file is copied. Licence: MIT, "Copyright (c) 2026 Minchen Lee". The full text is in `LICENSE-flockbook` in this folder.

The built-in command tables in `cmds.py` (the name, description, argument hint and opens-a-screen flag of each Claude Code and Codex command) come from flockbook-modfeed's `src/commands.rs`. The "/" picker keys in `main.js` (↑, ↓, Tab and Esc) follow Flockbook's `composer.js`. Both were rewritten in Python and JavaScript under the same MIT licence.

## Herdr `pane` mod

`../panechat-header/main.js` is a `mod.clone` of Herdr's shipped `pane` header (version 0.1.18, recorded in its `mod.json` as `cloned_from`). The Native | Chat toggle was added to it.

## Lucide icon

`fork.svg` is the Lucide `git-branch` icon, copied from `../better-sidebar/icons/git-branch.svg`. Licence: ISC, "Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022."

## Over9k (over9k-chat)

Three parts of `main.js` are adapted from Over9k's `over9k-chat` mod at commit 2fde4a4: the Claude working line (`spinner()`, with Claude Code's glyph frames in a fixed-size box and its orange `#D97757`), the shimmering working word (`shimmer()`), and the look of the diff card (`diffCard()`, a rounded card with a file header and faint red and green rows in the mono font). The code was copied by hand and changed to use panechat's theme colours and rows. `spinnerOf()` in `rows.js`, which reads Claude Code's verb and token count off its spinner line, is adapted from over9k-chat's `readScreen()` (`main.js` lines 60-67) and `working()` (lines 1052-1057). Licence: MIT, "Copyright (c) 2026 the Over9k authors".
