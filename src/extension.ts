import * as path from 'path';
import * as vscode from 'vscode';
import {
  findJsonPathAtOffset,
  findOffsetForJsonPath,
  resolveEffectiveOffset,
  type JsonPathSegment,
} from './jsonLocator';

export const VIEW_TYPE = 'jsonTreeLens.preview';
export const OPEN_COMMAND = 'jsonTreeLens.open';
export const OPEN_TO_SIDE_COMMAND = 'jsonTreeLens.openToSide';
export const OPEN_SOURCE_COMMAND = 'jsonTreeLens.openSource';
export const TOGGLE_COMMAND = 'jsonTreeLens.toggle';

const FOLLOW_SEARCH_STATE_KEY = 'jsonTreeLens.followSearch';
const RECENT_TREE_VIEW_WINDOW_MS = 2200;
const MANUAL_SOURCE_GUARD_MS = 900;
const REVEAL_DEDUP_WINDOW_MS = 280;
const AUTO_REVEAL_DELAY_MS = 45;

type Locale = 'en' | 'zh';

function getUiLocale(): Locale {
  return vscode.env.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function isMacPlatform(): boolean {
  return process.platform === 'darwin';
}

interface RevealPayload {
  type: 'reveal';
  path: JsonPathSegment[];
  highlightQuery?: string;
  sourceLine?: number;
  targetKind?: 'key' | 'value' | 'container';
  source: 'search' | 'sync' | 'initial';
  requestId: number;
}

type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'copy'; text: string; label?: string }
  | { type: 'openSource' }
  | { type: 'openToSide' }
  | { type: 'setFollowSearch'; enabled: boolean }
  | { type: 'revealInSource'; path: JsonPathSegment[] }
  | { type: 'revealError'; line: number; column: number };

interface SerializedWebviewState {
  uri?: string;
  followSearch?: boolean;
}

interface ManagedTreePanel {
  uri: vscode.Uri;
  uriKey: string;
  panel: vscode.WebviewPanel;
  isReady: boolean;
  followSearch: boolean;
  wasVisible: boolean;
  lastVisibleAt: number;
  debounceTimer?: NodeJS.Timeout;
  autoRevealTimer?: NodeJS.Timeout;
  pendingReveal?: RevealPayload;
  disposables: vscode.Disposable[];
}

interface EditorSyncTrack {
  lastSelectionKey: string;
  hasSeenEditor: boolean;
  lastManualSourceActionAt: number;
  lastDispatchedSignature: string;
  lastDispatchedAt: number;
}

function makeSelectionKey(selection: vscode.Selection): string {
  return `${selection.start.line}:${selection.start.character}-${selection.end.line}:${selection.end.character}`;
}

function extractHighlightQuery(
  document: vscode.TextDocument,
  selection: vscode.Selection
): string | undefined {
  if (selection.isEmpty || selection.start.line !== selection.end.line) {
    return undefined;
  }
  const selected = document.getText(selection).trim();
  if (!selected || selected.length > 120) {
    return undefined;
  }
  return selected;
}

export function activate(context: vscode.ExtensionContext): void {
  const manager = new JsonTreePanelManager(context);
  context.subscriptions.push(manager);

  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      async deserializeWebviewPanel(
        webviewPanel: vscode.WebviewPanel,
        state: SerializedWebviewState | undefined
      ): Promise<void> {
        if (!state?.uri) {
          webviewPanel.dispose();
          return;
        }
        try {
          const uri = vscode.Uri.parse(state.uri);
          await manager.revivePanel(uri, webviewPanel, state.followSearch);
        } catch {
          webviewPanel.dispose();
        }
      },
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(OPEN_COMMAND, async (uri?: vscode.Uri) => {
      const targetUri = resolveTargetUri(uri, manager);
      if (!targetUri) {
        vscode.window.showWarningMessage(
          getUiLocale() === 'zh'
            ? '请先打开或选中一个 JSON 文件。'
            : 'Please open or select a JSON file first.'
        );
        return;
      }
      await manager.openPanel(targetUri, false);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      OPEN_TO_SIDE_COMMAND,
      async (uri?: vscode.Uri) => {
        const targetUri = resolveTargetUri(uri, manager);
        if (!targetUri) {
          vscode.window.showWarningMessage(
            getUiLocale() === 'zh'
              ? '请先打开或选中一个 JSON 文件。'
              : 'Please open or select a JSON file first.'
          );
          return;
        }
        await manager.openPanel(targetUri, true);
      }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      OPEN_SOURCE_COMMAND,
      async (uri?: vscode.Uri) => {
        const targetUri = resolveTargetUri(uri, manager);
        if (!targetUri) {
          return;
        }
        await manager.switchToSource(targetUri);
      }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(TOGGLE_COMMAND, async (uri?: vscode.Uri) => {
      const activePanelUri = manager.getActivePanelUri();
      if (!uri && activePanelUri) {
        await manager.switchToSource(activePanelUri);
        return;
      }

      const targetUri = resolveTargetUri(uri, manager);
      if (!targetUri) {
        vscode.window.showWarningMessage(
          getUiLocale() === 'zh'
            ? '请先打开或选中一个 JSON 文件。'
            : 'Please open or select a JSON file first.'
        );
        return;
      }
      await manager.openPanel(targetUri, false);
    })
  );
}

export function deactivate(): void {
  // No-op
}

function resolveTargetUri(
  uri: vscode.Uri | undefined,
  manager: JsonTreePanelManager
): vscode.Uri | undefined {
  if (uri instanceof vscode.Uri) {
    return uri;
  }

  const activePanelUri = manager.getActivePanelUri();
  if (activePanelUri) {
    return activePanelUri;
  }

  const activeEditorUri = vscode.window.activeTextEditor?.document.uri;
  if (activeEditorUri) {
    return activeEditorUri;
  }

  const activeTab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = activeTab?.input;
  if (input && typeof input === 'object' && 'uri' in input) {
    const tabUri = (input as { uri?: unknown }).uri;
    if (tabUri instanceof vscode.Uri) {
      return tabUri;
    }
  }

  return undefined;
}

class JsonTreePanelManager implements vscode.Disposable {
  private readonly panels = new Map<string, ManagedTreePanel>();
  private readonly editorTracks = new Map<string, EditorSyncTrack>();
  private readonly globalDisposables: vscode.Disposable[] = [];
  private activePanelKey: string | undefined;
  private revealSeq = 0;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.globalDisposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        const managed = this.panels.get(event.document.uri.toString());
        if (managed) {
          this.scheduleDocumentUpdate(managed, 120);
        }
      }),

      vscode.workspace.onDidSaveTextDocument((savedDoc) => {
        const managed = this.panels.get(savedDoc.uri.toString());
        if (managed) {
          if (managed.debounceTimer) {
            clearTimeout(managed.debounceTimer);
            managed.debounceTimer = undefined;
          }
          void this.postDocumentUpdate(managed);
        }
      }),

      vscode.window.onDidChangeTextEditorSelection((event) => {
        this.handleTextEditorNavigation(event.textEditor, 'selection', event.kind);
      }),

      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) {
          this.handleTextEditorNavigation(editor, 'activeEditor', undefined);
        }
        this.broadcastAllUiStates();
      }),

      vscode.window.onDidChangeVisibleTextEditors(() => {
        this.broadcastAllUiStates();
      }),

      vscode.window.tabGroups.onDidChangeTabs((event) => {
        for (const closedTab of event.closed) {
          if (closedTab.input instanceof vscode.TabInputText) {
            const closedUriKey = closedTab.input.uri.toString();
            const stillOpen = vscode.window.tabGroups.all.some((group) =>
              group.tabs.some(
                (tab) =>
                  tab.input instanceof vscode.TabInputText &&
                  tab.input.uri.toString() === closedUriKey
              )
            );
            if (!stillOpen) {
              const track = this.editorTracks.get(closedUriKey);
              if (track) {
                track.hasSeenEditor = false;
                track.lastSelectionKey = '';
              }
            }
          }
        }
      })
    );
  }

  public dispose(): void {
    for (const managed of this.panels.values()) {
      managed.panel.dispose();
    }
    this.panels.clear();
    for (const d of this.globalDisposables) {
      d.dispose();
    }
  }

  public getActivePanelUri(): vscode.Uri | undefined {
    if (!this.activePanelKey) {
      return undefined;
    }
    const managed = this.panels.get(this.activePanelKey);
    if (managed && managed.panel.active) {
      return managed.uri;
    }
    return undefined;
  }

  private getDefaultFollowSearch(): boolean {
    return this.context.globalState.get<boolean>(FOLLOW_SEARCH_STATE_KEY, true);
  }

  private getOrCreateTrack(uriKey: string): EditorSyncTrack {
    let track = this.editorTracks.get(uriKey);
    if (!track) {
      track = {
        lastSelectionKey: '',
        hasSeenEditor: false,
        lastManualSourceActionAt: 0,
        lastDispatchedSignature: '',
        lastDispatchedAt: 0,
      };
      this.editorTracks.set(uriKey, track);
    }
    return track;
  }

  private isSplitWithSource(managed: ManagedTreePanel): boolean {
    return vscode.window.visibleTextEditors.some(
      (editor) =>
        editor.document.uri.toString() === managed.uriKey &&
        editor.viewColumn !== managed.panel.viewColumn
    );
  }

  private findVisibleSourceEditor(uriKey: string): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find(
      (editor) => editor.document.uri.toString() === uriKey
    );
  }

  public async openPanel(uri: vscode.Uri, toSide: boolean): Promise<void> {
    const uriKey = uri.toString();
    const document = await vscode.workspace.openTextDocument(uri);
    const track = this.getOrCreateTrack(uriKey);

    // Capture current source editor cursor so opening Tree View can jump right there if non-trivial.
    const activeSourceEditor =
      vscode.window.activeTextEditor?.document.uri.toString() === uriKey
        ? vscode.window.activeTextEditor
        : this.findVisibleSourceEditor(uriKey);

    let initialReveal: RevealPayload | undefined;
    if (activeSourceEditor) {
      const sel = activeSourceEditor.selection;
      track.lastSelectionKey = makeSelectionKey(sel);
      track.hasSeenEditor = true;
      if (!sel.isEmpty || sel.start.line > 0 || sel.start.character > 0) {
        initialReveal = this.buildRevealPayload(document, sel, 'initial');
      }
    }

    const existing = this.panels.get(uriKey);
    if (existing) {
      if (toSide) {
        await this.ensureSplitLayout(existing, document);
      } else {
        existing.panel.reveal(existing.panel.viewColumn ?? vscode.ViewColumn.Active, false);
      }
      if (initialReveal) {
        this.sendOrQueueReveal(existing, initialReveal);
      }
      this.postUiState(existing);
      return;
    }

    if (toSide) {
      const alreadyVisibleSource = this.findVisibleSourceEditor(uriKey);
      if (!alreadyVisibleSource) {
        track.lastManualSourceActionAt = Date.now();
        await vscode.window.showTextDocument(document, {
          viewColumn: vscode.ViewColumn.Active,
          preserveFocus: true,
          preview: false,
        });
      }
    }

    const targetColumn = toSide
      ? vscode.ViewColumn.Beside
      : vscode.ViewColumn.Active;

    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      path.basename(uri.fsPath || document.fileName),
      targetColumn,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
        ],
      }
    );

    const managed = this.attachPanel(uri, panel, this.getDefaultFollowSearch());
    if (initialReveal) {
      managed.pendingReveal = initialReveal;
    }
  }

  public async revivePanel(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel,
    followSearch?: boolean
  ): Promise<void> {
    const uriKey = uri.toString();
    const existing = this.panels.get(uriKey);
    if (existing) {
      panel.dispose();
      existing.panel.reveal(existing.panel.viewColumn, false);
      return;
    }

    await vscode.workspace.openTextDocument(uri);
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'dist'),
      ],
    };
    this.attachPanel(uri, panel, followSearch ?? this.getDefaultFollowSearch());
  }

  private attachPanel(
    uri: vscode.Uri,
    panel: vscode.WebviewPanel,
    followSearch: boolean
  ): ManagedTreePanel {
    const uriKey = uri.toString();
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'icon.png');
    panel.title = path.basename(uri.fsPath || uri.path);
    panel.webview.html = this.getHtmlForWebview(panel.webview);

    const managed: ManagedTreePanel = {
      uri,
      uriKey,
      panel,
      isReady: false,
      followSearch,
      wasVisible: panel.visible,
      lastVisibleAt: panel.visible ? Date.now() : 0,
      disposables: [],
    };

    if (panel.active) {
      this.activePanelKey = uriKey;
    }

    managed.disposables.push(
      panel.onDidChangeViewState((event) => {
        if (event.webviewPanel.active) {
          this.activePanelKey = uriKey;
        } else if (this.activePanelKey === uriKey) {
          this.activePanelKey = undefined;
        }

        const nowVisible = event.webviewPanel.visible;
        if (nowVisible || managed.wasVisible) {
          // Track both when visible and the exact instant it transitions from visible -> hidden.
          managed.lastVisibleAt = Date.now();
        }
        managed.wasVisible = nowVisible;

        if (nowVisible) {
          this.postUiState(managed);
        }
      }),

      panel.webview.onDidReceiveMessage(
        async (message: WebviewToExtensionMessage) => {
          await this.handleWebviewMessage(managed, message);
        }
      ),

      panel.onDidDispose(() => {
        if (managed.debounceTimer) {
          clearTimeout(managed.debounceTimer);
        }
        if (managed.autoRevealTimer) {
          clearTimeout(managed.autoRevealTimer);
        }
        for (const d of managed.disposables) {
          d.dispose();
        }
        if (this.activePanelKey === uriKey) {
          this.activePanelKey = undefined;
        }
        if (this.panels.get(uriKey) === managed) {
          this.panels.delete(uriKey);
        }
      })
    );

    this.panels.set(uriKey, managed);
    return managed;
  }

  private async ensureSplitLayout(
    managed: ManagedTreePanel,
    document: vscode.TextDocument
  ): Promise<void> {
    if (this.isSplitWithSource(managed)) {
      managed.panel.reveal(managed.panel.viewColumn, false);
      return;
    }

    const track = this.getOrCreateTrack(managed.uriKey);
    track.lastManualSourceActionAt = Date.now();

    const sourceColumn = managed.panel.viewColumn ?? vscode.ViewColumn.One;
    await vscode.window.showTextDocument(document, {
      viewColumn: sourceColumn,
      preserveFocus: true,
      preview: false,
    });
    managed.panel.reveal(vscode.ViewColumn.Beside, false);
  }

  public async switchToSource(uri: vscode.Uri): Promise<void> {
    const uriKey = uri.toString();
    const track = this.getOrCreateTrack(uriKey);
    track.lastManualSourceActionAt = Date.now();

    const managed = this.panels.get(uriKey);
    if (managed?.autoRevealTimer) {
      clearTimeout(managed.autoRevealTimer);
      managed.autoRevealTimer = undefined;
    }

    const document = await vscode.workspace.openTextDocument(uri);
    const existingSource = this.findVisibleSourceEditor(uriKey);
    const targetColumn =
      existingSource?.viewColumn ??
      managed?.panel.viewColumn ??
      vscode.ViewColumn.Active;

    await vscode.window.showTextDocument(document, {
      viewColumn: targetColumn,
      preserveFocus: false,
      preview: false,
    });
  }

  private async revealPathInSource(
    managed: ManagedTreePanel,
    targetPath: JsonPathSegment[]
  ): Promise<void> {
    const track = this.getOrCreateTrack(managed.uriKey);
    track.lastManualSourceActionAt = Date.now();

    if (managed.autoRevealTimer) {
      clearTimeout(managed.autoRevealTimer);
      managed.autoRevealTimer = undefined;
    }

    const document = await vscode.workspace.openTextDocument(managed.uri);
    const text = document.getText();
    const rangeOffsets = findOffsetForJsonPath(text, targetPath);

    const existingSource = this.findVisibleSourceEditor(managed.uriKey);
    const targetColumn =
      existingSource?.viewColumn ??
      managed.panel.viewColumn ??
      vscode.ViewColumn.Active;

    let selectionRange: vscode.Range | undefined;
    if (rangeOffsets) {
      const startPos = document.positionAt(rangeOffsets.start);
      const endPos = document.positionAt(rangeOffsets.end);
      selectionRange = new vscode.Range(startPos, endPos);
    }

    const editor = await vscode.window.showTextDocument(document, {
      viewColumn: targetColumn,
      preserveFocus: false,
      preview: false,
      selection: selectionRange,
    });

    if (selectionRange) {
      editor.revealRange(selectionRange, vscode.TextEditorRevealType.InCenter);
      track.lastSelectionKey = makeSelectionKey(editor.selection);
    }
  }

  private async revealErrorInSource(
    managed: ManagedTreePanel,
    line: number,
    column: number
  ): Promise<void> {
    const track = this.getOrCreateTrack(managed.uriKey);
    track.lastManualSourceActionAt = Date.now();

    if (managed.autoRevealTimer) {
      clearTimeout(managed.autoRevealTimer);
      managed.autoRevealTimer = undefined;
    }

    const document = await vscode.workspace.openTextDocument(managed.uri);
    const maxLineIndex = Math.max(0, document.lineCount - 1);
    const safeLine = Number.isFinite(line) ? Math.floor(line) : 1;
    const lineIndex = Math.min(maxLineIndex, Math.max(0, safeLine - 1));
    const lineLength =
      document.lineCount > 0 ? document.lineAt(lineIndex).text.length : 0;
    const safeColumn = Number.isFinite(column) ? Math.floor(column) : 1;
    const charIndex = Math.min(lineLength, Math.max(0, safeColumn - 1));

    const errorPos = new vscode.Position(lineIndex, charIndex);
    const selectionRange = new vscode.Range(errorPos, errorPos);

    const existingSource = this.findVisibleSourceEditor(managed.uriKey);
    const targetColumn =
      existingSource?.viewColumn ??
      managed.panel.viewColumn ??
      vscode.ViewColumn.Active;

    track.lastManualSourceActionAt = Date.now();
    const editor = await vscode.window.showTextDocument(document, {
      viewColumn: targetColumn,
      preserveFocus: false,
      preview: false,
      selection: selectionRange,
    });

    editor.revealRange(selectionRange, vscode.TextEditorRevealType.InCenter);
    track.lastSelectionKey = makeSelectionKey(editor.selection);
  }

  private handleTextEditorNavigation(
    editor: vscode.TextEditor,
    trigger: 'selection' | 'activeEditor',
    kind: vscode.TextEditorSelectionChangeKind | undefined
  ): void {
    const uriKey = editor.document.uri.toString();
    const managed = this.panels.get(uriKey);
    const track = this.getOrCreateTrack(uriKey);

    const selection = editor.selection;
    const selectionKey = makeSelectionKey(selection);
    const prevSelectionKey = track.lastSelectionKey;
    const hadSeenEditor = track.hasSeenEditor;

    track.lastSelectionKey = selectionKey;
    track.hasSeenEditor = true;

    if (!managed || !managed.followSearch) {
      return;
    }

    const now = Date.now();
    if (now - track.lastManualSourceActionAt < MANUAL_SOURCE_GUARD_MS) {
      return;
    }

    // Mode 1: Split side-by-side (Tree Lens panel is genuinely visible in a DIFFERENT column).
    const isSideBySide =
      managed.panel.visible &&
      editor.viewColumn !== undefined &&
      managed.panel.viewColumn !== undefined &&
      editor.viewColumn !== managed.panel.viewColumn;

    if (isSideBySide) {
      if (trigger === 'activeEditor' && selectionKey === prevSelectionKey && hadSeenEditor) {
        return;
      }
      const payload = this.buildRevealPayload(editor.document, selection, 'sync');
      if (payload) {
        this.dispatchRevealWithDedup(managed, track, selectionKey, payload, false);
      }
      return;
    }

    // Mode 2: Single-column (Tree Lens panel shares the same column or was just hidden when Source activated).
    const recentlyViewingTree =
      managed.panel.visible ||
      now - managed.lastVisibleAt < RECENT_TREE_VIEW_WINDOW_MS;
    if (!recentlyViewingTree) {
      return;
    }

    // Never hijack manual clicks or typing inside the source TextEditor.
    if (
      kind === vscode.TextEditorSelectionChangeKind.Mouse ||
      kind === vscode.TextEditorSelectionChangeKind.Keyboard
    ) {
      return;
    }

    const selectionChanged = selectionKey !== prevSelectionKey;

    if (trigger === 'activeEditor') {
      // Distinguish a Search click (freshly opens or selects a match) from manually clicking the Source tab.
      if (selection.isEmpty) {
        return;
      }
      if (hadSeenEditor && !selectionChanged) {
        return;
      }
    } else {
      // onDidChangeTextEditorSelection with kind === Command | undefined (Search sidebar, Go to Line, Outline, Problems).
      if (!selectionChanged && selection.isEmpty) {
        return;
      }
    }

    const payload = this.buildRevealPayload(editor.document, selection, 'search');
    if (payload) {
      this.dispatchRevealWithDedup(managed, track, selectionKey, payload, true);
    }
  }

  private buildRevealPayload(
    document: vscode.TextDocument,
    selection: vscode.Selection,
    source: 'search' | 'sync' | 'initial'
  ): RevealPayload | undefined {
    const text = document.getText();
    if (!text.trim()) {
      return undefined;
    }

    const startOffset = document.offsetAt(selection.start);
    const endOffset = document.offsetAt(selection.end);
    const effectiveOffset = resolveEffectiveOffset(text, startOffset, endOffset);
    const location = findJsonPathAtOffset(text, effectiveOffset);
    if (!location) {
      return undefined;
    }

    return {
      type: 'reveal',
      path: location.path,
      highlightQuery: extractHighlightQuery(document, selection),
      sourceLine: selection.start.line + 1,
      targetKind: location.targetKind,
      source,
      requestId: ++this.revealSeq,
    };
  }

  private dispatchRevealWithDedup(
    managed: ManagedTreePanel,
    track: EditorSyncTrack,
    selectionKey: string,
    payload: RevealPayload,
    shouldAutoRevealPanel: boolean
  ): void {
    const now = Date.now();
    const signature = `${managed.uriKey}|${selectionKey}`;
    if (
      track.lastDispatchedSignature === signature &&
      now - track.lastDispatchedAt < REVEAL_DEDUP_WINDOW_MS
    ) {
      return;
    }
    track.lastDispatchedSignature = signature;
    track.lastDispatchedAt = now;

    this.sendOrQueueReveal(managed, payload);

    if (shouldAutoRevealPanel) {
      if (managed.autoRevealTimer) {
        clearTimeout(managed.autoRevealTimer);
      }
      managed.autoRevealTimer = setTimeout(() => {
        managed.autoRevealTimer = undefined;
        // Re-check manual guard before revealing
        if (Date.now() - track.lastManualSourceActionAt < MANUAL_SOURCE_GUARD_MS) {
          return;
        }
        managed.panel.reveal(managed.panel.viewColumn, true);
      }, AUTO_REVEAL_DELAY_MS);
    }
  }

  private sendOrQueueReveal(
    managed: ManagedTreePanel,
    payload: RevealPayload
  ): void {
    if (managed.isReady) {
      void managed.panel.webview.postMessage(payload);
    } else {
      managed.pendingReveal = payload;
    }
  }

  private scheduleDocumentUpdate(
    managed: ManagedTreePanel,
    delayMs: number
  ): void {
    if (managed.debounceTimer) {
      clearTimeout(managed.debounceTimer);
    }
    managed.debounceTimer = setTimeout(() => {
      managed.debounceTimer = undefined;
      void this.postDocumentUpdate(managed);
    }, delayMs);
  }

  private async postDocumentUpdate(managed: ManagedTreePanel): Promise<void> {
    try {
      const document = await vscode.workspace.openTextDocument(managed.uri);
      const fileName = path.basename(managed.uri.fsPath || document.fileName);
      managed.panel.title = fileName;

      void managed.panel.webview.postMessage({
        type: 'update',
        text: document.getText(),
        uri: managed.uriKey,
        fileName,
        isDirty: document.isDirty,
        locale: getUiLocale(),
        isMac: isMacPlatform(),
        followSearch: managed.followSearch,
        isSplitView: this.isSplitWithSource(managed),
      });

      if (managed.pendingReveal) {
        const reveal = managed.pendingReveal;
        managed.pendingReveal = undefined;
        void managed.panel.webview.postMessage(reveal);
      }
    } catch {
      // Document may have been deleted or become inaccessible
    }
  }

  private postUiState(managed: ManagedTreePanel): void {
    if (!managed.isReady) {
      return;
    }
    void managed.panel.webview.postMessage({
      type: 'uiState',
      followSearch: managed.followSearch,
      isSplitView: this.isSplitWithSource(managed),
    });
  }

  private broadcastAllUiStates(): void {
    for (const managed of this.panels.values()) {
      this.postUiState(managed);
    }
  }

  private async handleWebviewMessage(
    managed: ManagedTreePanel,
    message: WebviewToExtensionMessage
  ): Promise<void> {
    switch (message.type) {
      case 'ready': {
        managed.isReady = true;
        await this.postDocumentUpdate(managed);
        break;
      }
      case 'copy': {
        await vscode.env.clipboard.writeText(message.text);
        const isZh = getUiLocale() === 'zh';
        const preview = truncatePreview(message.text, 48);
        const hint = message.label
          ? isZh
            ? `已复制 ${message.label}: ${preview}`
            : `Copied ${message.label}: ${preview}`
          : isZh
            ? `已复制: ${preview}`
            : `Copied: ${preview}`;
        vscode.window.setStatusBarMessage(hint, 2500);
        break;
      }
      case 'openSource': {
        await this.switchToSource(managed.uri);
        break;
      }
      case 'openToSide': {
        const document = await vscode.workspace.openTextDocument(managed.uri);
        await this.ensureSplitLayout(managed, document);
        this.postUiState(managed);
        break;
      }
      case 'setFollowSearch': {
        managed.followSearch = Boolean(message.enabled);
        await this.context.globalState.update(
          FOLLOW_SEARCH_STATE_KEY,
          managed.followSearch
        );
        this.postUiState(managed);
        break;
      }
      case 'revealInSource': {
        await this.revealPathInSource(managed, message.path);
        break;
      }
      case 'revealError': {
        await this.revealErrorInSource(managed, message.line, message.column);
        break;
      }
    }
  }

  private getHtmlForWebview(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.css')
    );
    const nonce = getNonce();
    const htmlLang = getUiLocale() === 'zh' ? 'zh-CN' : 'en';

    return `<!DOCTYPE html>
<html lang="${htmlLang}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource}; img-src ${webview.cspSource} data:;"
  />
  <title>JSON Tree Lens</title>
  <link rel="stylesheet" href="${styleUri.toString()}" />
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}

function truncatePreview(text: string, maxLen: number): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLen) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLen - 1)}…`;
}

function getNonce(): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let value = '';
  for (let i = 0; i < 32; i++) {
    value += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return value;
}
