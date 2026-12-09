# Third-party notices

## Flockbook (flockbook-modfeed)

The chat row format in `rows.js` comes from flockbook-modfeed's `feed` rows. It uses the `k` kinds `user`, `assistant` and `tools`, an `id` and `ts` on each row, and tool `calls` with `name`, `summary`, `done`, `error` and `output`. The rule that a `tool_use` with no `tool_result` yet is pending also comes from Flockbook. The code here is our own rewrite in JavaScript, and no Flockbook source file is copied. Licence: MIT, "Copyright (c) 2026 Minchen Lee". The full text is in `LICENSE-flockbook` in this folder.

The built-in command tables in `cmds.py` (the name, description, argument hint and opens-a-screen flag of each Claude Code and Codex command) come from flockbook-modfeed's `src/commands.rs`. The "/" picker keys in `main.js` (↑, ↓, Tab and Esc) follow Flockbook's `composer.js`. Both were rewritten in Python and JavaScript under the same MIT licence.

## Herdr `pane` mod

`../panechat-header/main.js` is a `mod.clone` of Herdr's shipped `pane` header (version 0.1.18, recorded in its `mod.json` as `cloned_from`). The Native | Chat toggle was added to it.

## Lucide icon

`fork.svg` is the Lucide `git-branch` icon, copied from `../better-sidebar/icons/git-branch.svg`. Licence: ISC, "Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022."
