# Changelog

All notable changes to **JSON Tree Lens** will be documented in this file.

## [1.1.0] - 2026-12-22

### Added
- **Global Search Auto-Jump**: Clicking any match in VS Code's built-in Search sidebar now resolves the exact character offset to its JSON Path (`src/jsonLocator.ts`), automatically expands all ancestor nodes and large-array chunks, smoothly scrolls the node into view, and spotlights both the target row and matched keyword.
- **Follow Search & Side-by-Side Split Controls**: Added toolbar toggles for **Follow Search** (auto-returns to tree view in single-column mode while keeping keyboard focus in Search for `↑`/`↓` browsing) and **Split View** (`Ctrl+Alt+Shift+J` / `Cmd+Alt+Shift+J` for live zero-flicker side-by-side sync with the source editor).
- **In-View Search Navigation**: Added `Ctrl/Cmd+F` focus shortcut, auto-scroll to first match, `1 / N` progress indicator, and `Enter` / `Shift+Enter` / `F3` / `↑` `↓` cycling across matches — including nodes inside large arrays (`> 50` items).
- **Reverse Source Navigation**: Added **Reveal in Source** in the node context menu (and `Alt+DoubleClick` shortcut) to jump directly back to the exact key/value line in raw JSON source.
- **Located Path Bar**: Displays a compact clickable indicator bar showing the jumped JSON Path, source line number, and matched keyword.

### Changed
- Migrated from `CustomTextEditorProvider` to a `WebviewPanel` preview architecture (with `WebviewPanelSerializer` session restore) so VS Code's global Search sidebar never drops selection ranges when targeting open JSON files.
- Replaced `react-json-tree` with a lightweight custom `JsonTreeView` component that preserves the exact colon-free theme-adaptive styling while supporting programmatic chunk expansion for large arrays and objects.

## [1.0.1] - 2026-11-21

### Added
- Automatic English / Simplified Chinese UI localization in the tree view and status bar based on VS Code's display language (`vscode.env.language`).
- Platform-aware shortcut display (`Cmd+Alt+J` on macOS, `Ctrl+Alt+J` on Windows/Linux) in the toolbar.
- Visual demo GIF, Dark/Light theme comparison screenshots, and error diagnostics preview in the README.

### Changed
- Excluded `.vsix` build artifacts from Git tracking and kept large media assets out of packaged `.vsix` bundles.

## [1.0.0] - 2026-11-17

### Added
- Native VS Code theme-following JSON tree viewer (`CustomTextEditorProvider`) with colon-free layout and `8px` breathing room.
- One-click & keyboard shortcut (`Ctrl+Alt+J` / `Cmd+Alt+J`) switching between Source Editor and Tree View, plus Explorer context menu support.
- Real-time search with highlighting and auto-expansion of matching branches.
- Click leaf keys (or `Alt`-click any key) to copy JSON Path; right-click context menu to copy JSON Path, JSON value, plain text (unquoted), or key name.
- Live document sync with inline line/column syntax error diagnostics banner.
