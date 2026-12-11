# tui-code

A terminal repo viewer and editor. It shows the changed files and a file explorer on the left, and
the open file or a change's diff on the right.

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
| Explorer | `[` `]`                                    | Open the previous or next file in the explorer                |
| Anywhere | `Ctrl+,`                                   | Open the settings file, in terminals that send it             |
| Anywhere | `Ctrl+P` then `>changes`                   | Go to the changes and show the first one's diff               |
| Anywhere | `Ctrl+P` then `>save`                      | Save the open file, or Save All                               |
| Anywhere | `Alt+Z`, or `Ctrl+P` then `>wrap`          | Wrap long lines in the file and diffs, or stop wrapping them  |
| Anywhere | `Ctrl+P` then `>pull`, `>push`, `>fetch`   | Pull, Pull with Rebase or Merge, Push, Force Push, Fetch      |
| Anywhere | `Tab`                                      | Move between the changes, the explorer and the file. In the file, `Esc` leaves instead |
| Anywhere | `Ctrl+Q`, `Ctrl+C`, `q` outside the file   | Quit, asking first to save unsaved edits                      |
| Changes  | `↑` `↓`                                    | Move the highlight and show each file's diff                  |
| Changes  | `Enter`                                    | Show the diff and focus it                                    |
| Diff     | `[` `]`                                    | Show the previous or next change's diff                       |
| Diff     | `Esc`                                      | Go back to the changes                                        |
| File, diff | `←` `→`, or the wheel sideways or with `Shift` | Scroll sideways, when lines don't wrap. `Shift+←` `Shift+→` go further. In the file you edit, the cursor scrolls it |
| Explorer | `↑` `↓`                                    | Move the highlight and preview each file you pass             |
| Explorer | `→` `←`                                    | Expand or collapse a folder                                   |
| Explorer | `Enter`                                    | Open a folder, or open a file and focus it                    |
| Explorer | `Backspace`, or `Enter` on `..`            | Show the parent folder                                        |
| Explorer | `.`                                        | Make the highlighted folder the root, or a file's folder      |
| File     | Typing, `Enter`, `Backspace`, `Delete`     | Edit. `Enter` keeps the line's indent                         |
| File     | `↑` `↓` `←` `→` `Home` `End` `PgUp` `PgDn` | Move the cursor. `Ctrl+Home` `Ctrl+End` go to either end      |
| File     | `Ctrl+←` `Ctrl+→`, or `Alt`                | Move a word. With `Backspace` or `Delete`, delete a word      |
| File     | `Shift` with any move, or drag             | Select. `Ctrl+A` selects everything                           |
| File     | `Tab` `Shift+Tab`                          | Indent, or indent and outdent the selected lines              |
| File     | `Ctrl+C` `Ctrl+X` `Ctrl+V`                 | Copy, cut and paste. `Ctrl+X` with no selection cuts the line |
| File     | `Ctrl+Z` `Ctrl+Y`                          | Undo and redo. `Ctrl+Shift+Z` redoes too                      |
| File     | `Ctrl+S`                                   | Save                                                          |
| File     | `Ctrl+D` `Ctrl+U`                          | Move half a page down or up                                   |
| File     | `Esc`                                      | Clear the selection, or go back to the explorer               |

## Editing

The open file is editable: click to put the cursor anywhere, and type. A `●` after its name, and
next to it in the explorer, marks unsaved edits. They stay in memory while you open other files,
until you save with `Ctrl+S` or quit. Quitting with unsaved edits asks whether to save them all,
discard them, or stay. A save keeps the file's line breaks, CRLF or LF, and whether it ends with
one. `Tab` inserts a tab in a file indented with tabs, and spaces to the next stop otherwise.

If something else changes the file while you have unsaved edits, the header says `changed on
disk`, and `Ctrl+S` warns once before saving over it; press it again to save yours. A file without
edits follows the disk as before. Binary files, files over 16 MB and diffs are read-only.

`Ctrl+C` copies through the terminal to the system clipboard, where the terminal allows it (OSC 52).
To paste from the system, use the terminal's own paste, such as `Cmd+V`; `Ctrl+V` pastes what the
app copied last. `Ctrl+C` without a selection quits, as everywhere else.

## Long lines

Lines longer than the view run past its right edge. Scroll sideways with the wheel, sideways on a
trackpad or with `Shift` held, or with `←` `→` where you aren't editing; the status bar says which
column the view starts at. Moving the cursor past the edge scrolls too.

`Alt+Z` wraps them instead, in the file and in diffs: each line takes as many rows as it needs,
breaking after a space where it can and inside a word only when the word is wider than the view.
Only the first row of a line has its number. Up and down move the cursor a row at a time, and the
wheel and the page keys scroll by rows, so a line taller than the screen scrolls through like any
other. `Alt+Z` again stops wrapping; so does Toggle Word Wrap in quick open, for terminals where
`Option` doesn't send `Alt` (in iTerm2 and Terminal.app, set it to act as Meta or Esc+).
`"editor.wordWrap": "on"` in the settings wraps from the start.

Wrapping stays as fast as the rest: only the lines on screen, and those the view steps over as it
scrolls, are measured, never the whole file. Lines over 4,096 characters wrap every row's width
without being walked, so a 16 MB one-line file scrolls and types in a millisecond or two.

## Syntax highlighting

The open file and diffs are colored by what each piece of code is: keywords, strings, numbers,
comments, functions, types, constants, keys and operators. The language comes from the file's name:

TypeScript and JavaScript, JSON, CSS, SCSS and Less, HTML, XML, SVG and Vue, Markdown, Python, Go,
Rust, C and C++, Java, Kotlin and Scala, C#, Swift, Ruby, Lua, shell scripts, YAML, TOML and INI,
SQL, Dockerfiles, Makefiles and patches. Other files stay plain.

It stays out of the way of typing and scrolling. Only the lines on screen are colored, each time
they're drawn, and only as far as the view reaches into them: a screen of code takes tens of
microseconds. What carries from one line to the next, such as an open block comment or string, is
kept for every line, so a line is never lexed again to color the one below it. An edit takes that
back only from the edited line down to where the lines come out as before, so typing `/*` at the
top of a long file recolors what it should, and closing it takes the rest back at once. A large
file is worked through a few milliseconds at a time between keys, and lines over 20,000 characters
stay plain. The colors are in `workbench.colors`, below.

## Changes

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

While git runs, a spinner turns just left of the buttons, in a cell kept free for it, and the
buttons stay where they are, grey, until it's done.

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
explorer and the file to resize the explorer, or the line between the changes and the explorer to
resize the changes; the app saves the size to your settings when you let go. Double-click either one
to go back to the automatic size. To select text, hold Shift. In iTerm2 and Terminal.app, hold Option instead.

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

  // Whether long lines wrap when the app starts: "on" or "off", the default. Alt+Z turns it.
  "editor.wordWrap": "on",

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

  // The changes panel's height in rows, its heading included, 2 to 200. Dragging
  // the line under it sets this, and double-clicking the line takes this out again.
  // Without it, the panel fits the changes, up to two fifths of the sidebar.
  "workbench.changes.height": 12,

  // Colors to change, each "#rrggbb". The rest keep their defaults.
  "workbench.colors": {
    "accent": "#7fb4ca",
  },
}
```

These are the colors `workbench.colors` can change, with their defaults:

| Color         | Default   | What it colors                                                    |
| ------------- | --------- | ----------------------------------------------------------------- |
| `editor`      | `#090e13` | The file's background                                             |
| `sideBar`     | `#14171d` | The explorer, the changes panel, the title and the status bar     |
| `overlay`     | `#22262d` | Quick open, dialogs and toasts                                    |
| `border`      | `#393b44` | Rules and the explorer's border                                   |
| `text`        | `#c5c9c7` | Most text                                                         |
| `bright`      | `#f2f1ef` | Text that stands out: the open file, the focused row, titles      |
| `muted`       | `#a4a7a4` | Secondary text: hints, the status bar, empty lists                |
| `faint`       | `#5c6066` | Text further back: line numbers, folder names next to files       |
| `accent`      | `#8ba4b0` | The prompt mark, matched letters, a hovered button                |
| `focused`     | `#2d4f67` | The row the keys are on, in the part with the focus               |
| `unfocused`   | `#393b44` | The row the keys are on elsewhere, and resting buttons            |
| `open`        | `#1c1e25` | The row of the file that's open                                   |
| `selection`   | `#223249` | Selected text in the file                                         |
| `ignored`     | `#75797f` | Files and folders git ignores                                     |
| `warning`     | `#dca561` | Problems in the status bar                                        |
| `added`       | `#87a987` | Added lines' sign, added files' letter, what's done               |
| `removed`     | `#e46876` | Removed lines' sign, deleted files' letter, what failed           |
| `addedLine`   | `#2b3328` | The background of an added line in a diff                         |
| `removedLine` | `#43242b` | The background of a removed line in a diff                        |
| `hunk`        | `#252535` | The background of a diff's `@@` lines                             |
| `modified`    | `#dca561` | Modified files' letter                                            |
| `renamed`     | `#7aa89f` | Renamed and untracked files' letter                               |
| `conflict`    | `#c34043` | Conflicted files' letter                                          |
| `comment`     | `#737c73` | Comments in code, in italics                                      |
| `keyword`     | `#8992a7` | Keywords, HTML tags and Markdown headings                         |
| `string`      | `#8a9a7b` | Strings, regular expressions and Markdown code                    |
| `number`      | `#a292a3` | Numbers                                                           |
| `function`    | `#8ba4b0` | Functions where they're called or declared, and Markdown links    |
| `type`        | `#8ea4a2` | Types and classes                                                 |
| `constant`    | `#b6927b` | `true`, `null`, names in capitals, HTML entities                  |
| `property`    | `#c4b28a` | Keys in JSON, YAML, TOML and CSS, and HTML attributes             |
| `operator`    | `#c4746e` | Operators, such as `=` and `=>`                                   |

To open the settings file in the viewer, press `Ctrl+P`, type `>settings` and press `Enter`. The
explorer stays where it was. In kitty, Ghostty and WezTerm, `Ctrl+,` opens it too; most other
terminals don't send that key. Changes apply as soon as you save the file, with no restart. If a
setting is wrong, the status bar says so until you press a key, and that setting keeps its default.
The app writes to the file only to save the explorer's width or the changes panel's height after
you drag a border, or to remove it when you double-click the border. It changes that one line, adds it or removes it, and keeps the rest of the file as it was, comments included. If the file
isn't valid, it leaves it alone and says so in the status bar.
