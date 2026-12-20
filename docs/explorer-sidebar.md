# Side panel, Main panel and compact sheets

A workspace has one Main panel and one Side panel. The Main panel holds agent tabs only and can
split into panes. The Side panel (the persisted `explorer` pane, docked beside the workspace)
holds every other tab and never splits. The two share panel implementations but have different
shell contracts.

| Surface    | Holds                                                                 | Lifecycle                                     |
| ---------- | --------------------------------------------------------------------- | --------------------------------------------- |
| Main panel | Agents, subagents, drafts, the Setup tab (and plugin tabs by default) | Panes split and close like any workspace pane |
| Side panel | Terminal, Browser, Changes, Files, files, diffs, pull requests        | Cmd+E shows or hides the dedicated dock       |
| Sheets     | Compact look-ups                                                      | One tab each, on the app-wide sheet stack     |

## Panel host contract

Every panel registers its supported `PaneHost` values and presentation. Launchers derive
fixed-target labels and icons from that registration, filter by host, and never substitute one
panel type for another. Tab moves reject unsupported destinations, and placement resolves only to
a compatible pane.

The manifest's `supportedHosts` is the only routing table. Main only: `agent`, `provider_subagent`,
`draft`, `setup`. Side panel only: `terminal`, `browser`, `changes_tree`, `files`, `file`,
`working_diff`, `pull_request`, `commit_diff`, `side_chat`. `new_tab` and `plugin` fit both: a plugin keeps the
placement it declares with `locations`, so the layout cleanup below never moves plugin tabs.
Every Side panel tab has a close button, including Files and Changes.
Opening a tool kind reveals the Side panel and places the tab there; a subagent opens beside its
parent agent. An agent tab can never land in the Side panel, and a tool tab never in the Main panel:
open, move, drag, split and replace all refuse the wrong host.

Keep panel implementations independent of either shell. `WorkspacePanelHost` owns mounting and
retention. The shared Explorer owns its tab rail; its shared frame owns visibility, activity and
close-gesture lifetime. Platform adapters own resizing and inset geometry.
The host keeps three recently used tabs plus modified tabs; unmodified tabs beyond that budget
can remount. Native retained content stays live, while web chat uses its existing deferred Freeze.

## Sheets

On compact layouts, files and subagents open in a sheet over the workspace, so the tab switcher
keeps only agents and terminals. A panel kind opts in with `compactSheet` in its manifest
(`packages/app/src/panels/panel-manifest.ts`), and the layout store's `openTab` decides between
sheet and tab, so callers open targets the same way on every layout. Each such sheet holds one
ordinary `WorkspaceTab` (`SheetTab` in the store) and is an `IsolatedBottomSheetModal` like every
other sheet in the app, so it sits on the one app-wide stack: a sheet opened from any sheet lands on
top of it, and closing the top sheet (drag, Close, backdrop, or Android Back) uncovers the one below.

Because that stack is app-wide and hidden workspace screens stay mounted, a sheet is not presented
until its workspace has been on screen. A target opened in a workspace before the user gets there
waits in the store and appears on arrival.

A subagent chosen from the subagents list is the exception. It opens as a page of the list's own
sheet and replaces the list in place: Back returns to the list, Close ends both, and Open parent
closes the list, landing on the pane the list was opened from. The store's `selectSheetTab` describes
the `SheetTab` a reveal would show without opening it, so the page never enters `sheetsByWorkspace`.
See [menus.md](menus.md#a-page-that-fills-the-sheet) for the page contract.

The store keeps `sheetsByWorkspace` in opening order and never reorders it, because moving a sheet
remounts its panel. Revealing a target that already has a sheet uncovers that sheet by closing the
ones above it, except ones holding unsaved work, which stay where they are. Opening a sheet as a tab
dismisses the sheets above it, since the tab would sit under them. The stack is not persisted.

Both kinds render the same `SheetPane` (`packages/app/src/screens/workspace/sheet-pane/`): the
header (icon, title, Back when there is a list to return to, Open as tab, Close), the pane, its
bottom inset, and its focus. Only the container differs, a workspace sheet in `sheet-tabs.tsx` or a
menu page in `sheet-pane/page.tsx`, so a fix to what a sheet shows lands in one place. The
container owns Android Back; the pane never subscribes to it.

Sheets are modal and cover both compact sidebars as well as the workspace. The header drags the
sheet through `SheetDragArea`, because the panel scrolls on its own and content panning would fight
it. Its trailing rail holds icon buttons only (`SheetHeaderIconButton`): Open as tab is the
full-screen glyph beside Close, so the title keeps its width. Compact sheets use the app overlay
host: a workspace-local host sits behind the app-level left sidebar. The sheet pane bridge
(`useSheetPaneBridge`) preserves existing editing sessions, caches, file-link resolution and
supported navigation context without moving their providers. Keep this capability at the workspace
boundary; new sheet callers must not assemble provider internals. Wide layouts retain local hosting
and pane geometry. Both hosts forward the same Gorhom modal queue; neither creates another stack.
See
[floating-panels.md Gotcha 7](floating-panels.md#gotcha-7--a-sheet-cannot-read-context-from-its-call-site).

A sheet holding unsaved work is never implicitly displaced; only its guarded close removes it.
Moving its tab to another host remounts the panel, and the file editor keeps unsaved text in the
mounted view, so the move would drop it. Widening the layout is the known exception: it still moves
the sheet's tab into a pane, and edits the autosave has not started writing are lost.

## Toggle, launchers and New tab

The Side panel toggle is the `PanelRight` button, tooltip "Show tabs" or "Hide tabs" with the keys of
`paseo/sidebar.toggle.right`. Toggling an open panel closes it. A closed panel with no tab opens on a
New tab launcher. A closed panel with at least one tab shows the Open tabs menu (tabs, then "New
tab"); choosing a row opens the panel on that tab and focuses it. An empty New tab does not count as
a tab. Callers with no button to hang a menu on (toggle both sidebars, the plugin layout command) just
open the panel.

Ctrl+` is the terminal key (`paseo/side-panel.terminal.toggle`; its binding id is still
`sidebar-toggle-right-ctrl-backquote`, so a saved override survives). With no terminal tab in the
Side panel it opens the panel and creates a terminal. With terminals it opens the panel on the most
recently created one and focuses it, even when that tab was already active: the action bumps a
per-terminal counter in `terminal/focus-request.ts`, which the mounted `TerminalPane` watches. Pressed
again while keyboard focus is inside a terminal surface (`isTerminalSurfaceFocused`), it closes the
panel.

The browser tool of an agent (`browser_new_tab`) opens its tab in the Side panel of the agent's
workspace in the background, then `showSidePanelTabQuietly` makes that tab active and shows the panel
without a focus request, so the composer keeps keyboard focus. A workspace that is not on screen keeps the
change in its layout and shows the browser when the user returns.

The + button of both tab rows creates a New tab directly. The New tab panel is the launcher: in the
Side panel it has a search box (a web address opens a browser tab on Electron; any other text opens
the workspace file whose path ends with it, or shows the not-found toast) over the Terminal, Changes,
Side chat, Files and Browser cards; in the Main panel it offers agents only. The Side chat card opens
a read-only side chat for the agent selected in the focused Main pane, and is disabled with the
reason when no agent is selected, its provider cannot enforce read-only, or the host predates side
chats. A New tab is a
placeholder: a pane drops it once another tab of that pane is active, and keeps only its focused New
tab when several are open (`normalizePaneAfterTabChange`).

A workspace row narrower than Side panel minimum plus Main minimum (600) closes its docked Side panel.
Opening it then shows the panel over the whole row; every opener sets the same pane state, so none
checks the width. Widening the row reopens the dock if it was open when the row narrowed and the
user has not opened or closed it since. The memory of that state lives in the frame, not in the saved
layout (`stepNarrowSidePanel`).

## Placement intent

Placement intent still controls existing tabs:

| Mode      | New target                  | Existing target                   |
| --------- | --------------------------- | --------------------------------- |
| `pane`    | opens in the requested pane | moves to the requested pane       |
| `prefer`  | opens in the requested pane | stays where the user placed it    |
| `focused` | opens in the focused pane   | focuses it where it already lives |
| `ambient` | opens in a compatible pane  | focuses it where it already lives |

A requested pane of the wrong host is ignored and the tab goes to the first compatible pane.
Implicit opens use `prefer`, so they never yank an existing tab out of a user-selected pane.
Closing the last agent tab of a split Main pane closes that pane, whichever pane it is; only the
last visible Main pane stays and shows the New launcher.

## Saved layouts

On every load, `migrateTabsToPanelHosts` (`packages/app/src/stores/workspace-layout-actions.ts`)
moves each tab to its own host. Tool tabs found in a Main pane are removed. Agent tabs found in the
Side panel move to the focused Main pane and keep their chat. The load never calls the close
command, because that command awaits a confirm dialog. Instead the removed terminal ids go to the
queue in `workspace-tabs/orphaned-terminals.ts`, and each host's session kills them once its
daemon connects, ignoring a terminal the daemon no longer has.
