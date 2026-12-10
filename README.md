# tui-code

A terminal repo viewer. It shows the changed files and a file explorer on the left, and the open
file or a change's diff on the right.

```console
$ npm run dev                 # view the current folder
$ node app.ts ../some/repo    # view another folder
$ npm test
```

## Keys

| Where    | Key                                        | Does                                                          |
| -------- | ------------------------------------------ | ------------------------------------------------------------- |
| Anywhere | `Ctrl+P`                                   | Fuzzy-search every file and open one                          |
| Anywhere | `Ctrl+P` then `>`                          | Run a command, such as Open Settings                          |
| Anywhere | `[` `]`                                    | Open the previous or next file in the explorer                |
| Anywhere | `Ctrl+,`                                   | Open the settings file, in terminals that send it             |
| Anywhere | `Ctrl+P` then `>changes`                   | Go to the changes and show the first one's diff               |
| Anywhere | `Ctrl+P` then `>pull`, `>push`, `>fetch`   | Pull, Pull with Rebase or Merge, Push, Force Push, Fetch      |
| Anywhere | `Tab`                                      | Move between the changes, the explorer and the file           |
| Anywhere | `q`                                        | Quit                                                          |
| Changes  | `↑` `↓`                                    | Move the highlight and show each file's diff                  |
| Changes  | `Enter`                                    | Show the diff and focus it                                    |
| Diff     | `[` `]`                                    | Show the previous or next change's diff                       |
| Diff     | `Esc`                                      | Go back to the changes                                        |
| Explorer | `↑` `↓`                                    | Move the highlight and preview each file you pass             |
| Explorer | `→` `←`                                    | Expand or collapse a folder                                   |
| Explorer | `Enter`                                    | Open a folder, or open a file and focus it                    |
| Explorer | `Backspace`, or `Enter` on `..`            | Show the parent folder                                        |
| Explorer | `.`                                        | Make the highlighted folder the root, or a file's folder      |
| File     | `↑` `↓` `PgUp` `PgDn` `Space` `Home` `End` | Scroll                                                        |
| File     | `Ctrl+D` `Ctrl+U`                          | Scroll half a page down or up                                 |
| File     | `←` `→`                                    | Pan sideways. Hold `Shift` to pan further                     |
| File     | `Esc`                                      | Go back to the explorer                                       |

When the folder is in a git repository, the changes panel above the explorer lists every file
changed since the last commit, staged or not, with a letter for what happened to it: `M` modified,
`A` added, `D` deleted, `R` renamed, `U` untracked, `C` a conflict. Its heading names the branch,
such as `Changes on main`, or the commit when no branch is checked out. Click a file, or move to it, to see
its diff: removed lines on red with their old line numbers, added lines on green with their new
ones. Only the folder on screen and what is under it is listed. The app asks git for the changes
when a watched folder changes and every 2 seconds, so edits elsewhere and commits show up too.

### Pull and push

Buttons at the right of the Changes heading show only when there is something to do, and each says
what it does. Point at one and the status bar explains it in a sentence.

| Button       | When                                              | Does                                         |
| ------------ | ------------------------------------------------- | -------------------------------------------- |
| `↑1 Push`    | You have commits the remote doesn't               | `git push`                                   |
| `↓2 Pull`    | The remote has commits and you have none it lacks | Moves your branch forward; nothing else      |
| `↓2 Rebase`  | Both have commits, and git config says rebase     | Puts your commits on top of the remote's     |
| `↓2 Merge`   | Both have commits, and git config says merge      | Adds a merge commit that joins both          |
| `↓2 Pull…`   | Both have commits, and git config doesn't say     | Asks whether to rebase or merge              |
| `Publish`    | The branch has no upstream yet                    | Pushes it and sets the upstream              |

Rebase or merge only matters when both sides have new commits, so that is the only time a button
names one. The app reads `pull.rebase`, `pull.ff` and `branch.<name>.rebase` from your git config to
know which. While the remote has commits you don't, `Push` is grey: git would refuse it, and a click
says to pull first. In a narrow sidebar the buttons drop their counts. The app doesn't fetch by
itself, so `↓` appears after a fetch: run Fetch from quick open, or fetch in a terminal.

Quick open has every action by name: Pull, which runs plain `git pull` as your config says, Pull
with Rebase, Pull with Merge, Push, Force Push and Fetch. Force Push has no button. It asks first,
then uses `--force-with-lease`, so it stops if the remote has commits you haven't fetched.

Git keeps your uncommitted changes safe: a pull that would overwrite them stops before changing
anything, and a rebase pull won't start with changes in the way. When git refuses, a note in the
bottom right corner says why, names the files, and says what to do next. It stays until you press
a key; a note that something worked goes by itself. Git can't ask for a password or passphrase
inside the app, so a remote that needs one says so; run the command once in a terminal, or use a
credential helper or ssh agent.

When you go up a folder, the folder you came from stays open and highlighted, so `.` returns to
it. The open file stays open. Quick open searches the folder on screen.

Click a file, a folder or `..` to open it, and scroll with the wheel. Drag the border between the
explorer and the file to resize the explorer; the app saves the width to your settings when you let
go. Double-click the border to go back to the automatic width. To select text, hold Shift. In iTerm2 and Terminal.app, hold Option instead.

The explorer reads a folder when you open it. The viewer keeps the 32 most recent files in memory
and draws only the lines on screen. Files over 16 MB and binary files show a note instead of their
contents.

Changes made outside the app show up as they happen: files and folders added or removed, and the
open file's contents. Only the root and the folders open in the explorer are watched, each on its
own, so a large repo costs no more than a small one. A closed folder is read again when you open it.
Where a folder can't be watched, such as on some network drives, the app checks it every 2 seconds.

## Settings

Settings live in `~/.config/tui-code/settings.json`, or `$XDG_CONFIG_HOME/tui-code/settings.json`
if you set `XDG_CONFIG_HOME`. Set `TUI_CODE_SETTINGS` to use another file. The file is optional,
and so is every setting in it. It allows comments and trailing commas.

```jsonc
{
  // Columns between tab stops. 1 to 16, default 4.
  "editor.tabSize": 2,

  // Names of files and folders to hide from the explorer and quick open.
  // .git and .DS_Store are hidden by default. Set one to false to show it.
  "files.exclude": {
    "node_modules": true,
    ".git": false,
  },

  // The explorer's width in columns, 12 to 200. Dragging its border sets this,
  // and double-clicking it takes this out again.
  // Without it, the explorer takes about a fifth of the screen.
  "workbench.sideBar.width": 32,
}
```

To open the settings file in the viewer, press `Ctrl+P`, type `>settings` and press `Enter`. The
explorer stays where it was. In kitty, Ghostty and WezTerm, `Ctrl+,` opens it too; most other
terminals don't send that key. Changes apply as soon as you save the file, with no restart. If a
setting is wrong, the status bar says so until you press a key, and that setting keeps its default.
The app writes to the file only to save the explorer's width after you drag its border, or to
remove it when you double-click the border. It changes that one line, adds it or removes it, and keeps the rest of the file as it was, comments included. If the file
isn't valid, it leaves it alone and says so in the status bar.
