import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  JsonTreeView,
  computeExpansionForPaths,
  formatJsonPath,
  getValueAtPath,
  serializePath,
  type ExpandMode,
  type JsonPathSegment,
} from './JsonTreeView';

type Locale = 'en' | 'zh';

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

interface ExtensionUpdateMessage {
  type: 'update';
  text: string;
  uri?: string;
  fileName?: string;
  isDirty?: boolean;
  locale?: Locale;
  isMac?: boolean;
  followSearch?: boolean;
  isSplitView?: boolean;
}

interface ExtensionUiStateMessage {
  type: 'uiState';
  followSearch?: boolean;
  isSplitView?: boolean;
}

interface ExtensionRevealMessage {
  type: 'reveal';
  path: JsonPathSegment[];
  highlightQuery?: string;
  sourceLine?: number;
  targetKind?: 'key' | 'value' | 'container';
  source?: 'search' | 'sync' | 'initial';
  requestId?: number;
}

type ExtensionToWebviewMessage =
  | ExtensionUpdateMessage
  | ExtensionUiStateMessage
  | ExtensionRevealMessage;

interface UiMessages {
  unsavedChanges: string;
  searchPlaceholder: string;
  matchProgress: (current: number, total: number, truncated: boolean) => string;
  noMatches: string;
  prevMatchTitle: string;
  nextMatchTitle: string;
  clearSearch: string;
  followSearch: string;
  followSearchTitleOn: string;
  followSearchTitleOff: string;
  splitView: string;
  splitViewTitle: string;
  expandAll: string;
  expandAllTitle: string;
  collapseAll: string;
  collapseAllTitle: string;
  backToSource: (shortcut: string) => string;
  backToSourceTitle: (shortcut: string) => string;
  syntaxErrorTitle: (line: number, column: number) => string;
  fixInSource: string;
  loading: string;
  emptyFile: string;
  copied: (preview: string, label?: string) => string;
  keyTooltipExpandable: (jsonPath: string) => string;
  keyTooltipLeaf: (jsonPath: string) => string;
  valueTooltip: (jsonPath: string) => string;
  copyJsonPath: string;
  copyJsonPathLabel: string;
  copyNodeValue: string;
  copyNodeValueLabel: string;
  copyPlainText: string;
  copyPlainTextLabel: string;
  copyKeyName: string;
  copyKeyNameLabel: string;
  revealInSource: string;
  locatedLabel: string;
  lineNumber: (line: number) => string;
  focusNodeTitle: string;
  dismissJumpBar: string;
}

const I18N: Record<Locale, UiMessages> = {
  en: {
    unsavedChanges: 'Unsaved changes',
    searchPlaceholder: 'Search keys or values…',
    matchProgress: (current, total, truncated) =>
      `${current} / ${total}${truncated ? '+' : ''}`,
    noMatches: '0',
    prevMatchTitle: 'Previous match (Shift+Enter)',
    nextMatchTitle: 'Next match (Enter)',
    clearSearch: 'Clear search (Esc)',
    followSearch: 'Follow Search',
    followSearchTitleOn:
      'Auto-jump when clicking global Search results or source lines (On)',
    followSearchTitleOff:
      'Auto-jump when clicking global Search results or source lines (Off)',
    splitView: 'Split',
    splitViewTitle: 'Open source and tree view side by side',
    expandAll: 'Expand All',
    expandAllTitle: 'Expand all nodes',
    collapseAll: 'Collapse All',
    collapseAllTitle: 'Collapse all nodes',
    backToSource: (shortcut) => `Source (${shortcut})`,
    backToSourceTitle: (shortcut) =>
      `Switch back to VS Code source editor (${shortcut})`,
    syntaxErrorTitle: (line, column) =>
      `JSON Syntax Error (Line ${line}, Column ${column})`,
    fixInSource: 'Fix in Source',
    loading: 'Loading JSON…',
    emptyFile:
      'This JSON file is empty. Edit it in source view for live preview.',
    copied: (preview, label) =>
      label ? `Copied ${label}: ${preview}` : `Copied: ${preview}`,
    keyTooltipExpandable: (jsonPath) =>
      `Path: ${jsonPath} (Alt+Click to copy, Alt+DoubleClick to locate in source, right-click for more)`,
    keyTooltipLeaf: (jsonPath) =>
      `Path: ${jsonPath} (Click to copy path, Alt+DoubleClick to locate in source, right-click for more)`,
    valueTooltip: (jsonPath) =>
      `Path: ${jsonPath} (Alt+DoubleClick to locate in source, right-click to copy)`,
    copyJsonPath: 'Copy JSON Path',
    copyJsonPathLabel: 'JSON Path',
    copyNodeValue: 'Copy Value (JSON)',
    copyNodeValueLabel: 'Value (JSON)',
    copyPlainText: 'Copy Plain Text (no quotes)',
    copyPlainTextLabel: 'Plain Text',
    copyKeyName: 'Copy Key Name',
    copyKeyNameLabel: 'Key Name',
    revealInSource: 'Reveal in Source',
    locatedLabel: 'Located',
    lineNumber: (line) => `Line ${line}`,
    focusNodeTitle: 'Scroll to located node',
    dismissJumpBar: 'Dismiss',
  },
  zh: {
    unsavedChanges: '未保存的修改',
    searchPlaceholder: '搜索键名或值…',
    matchProgress: (current, total, truncated) =>
      `${current} / ${total}${truncated ? '+' : ''}`,
    noMatches: '0 处',
    prevMatchTitle: '上一处匹配 (Shift+Enter)',
    nextMatchTitle: '下一处匹配 (Enter)',
    clearSearch: '清空搜索 (Esc)',
    followSearch: '跟随搜索',
    followSearchTitleOn:
      '已开启：点击左侧全局搜索结果或源码行时自动跳转到对应节点',
    followSearchTitleOff:
      '已关闭：点击左侧全局搜索结果时不再自动切回树形视图',
    splitView: '侧边分屏',
    splitViewTitle: '与源码编辑器分屏对照（零闪烁实时同步）',
    expandAll: '全部展开',
    expandAllTitle: '展开所有节点',
    collapseAll: '全部折叠',
    collapseAllTitle: '折叠所有节点',
    backToSource: (shortcut) => `源码 (${shortcut})`,
    backToSourceTitle: (shortcut) =>
      `切换回 VS Code 默认文本源码编辑器 (${shortcut})`,
    syntaxErrorTitle: (line, column) =>
      `JSON 语法错误（第 ${line} 行，第 ${column} 列）`,
    fixInSource: '前往源码修复',
    loading: '正在加载 JSON 数据…',
    emptyFile: '当前 JSON 文件为空，可在源码视图中编辑后实时预览。',
    copied: (preview, label) =>
      label ? `已复制 ${label}: ${preview}` : `已复制: ${preview}`,
    keyTooltipExpandable: (jsonPath) =>
      `路径: ${jsonPath}（Alt+点击复制路径，Alt+双击跳回源码，右键更多）`,
    keyTooltipLeaf: (jsonPath) =>
      `路径: ${jsonPath}（点击复制路径，Alt+双击跳回源码，右键更多）`,
    valueTooltip: (jsonPath) =>
      `路径: ${jsonPath}（Alt+双击跳回源码，右键复制路径或值）`,
    copyJsonPath: '复制 JSON Path',
    copyJsonPathLabel: 'JSON Path',
    copyNodeValue: '复制节点值 (JSON)',
    copyNodeValueLabel: '节点值 (JSON)',
    copyPlainText: '复制纯文本（无引号）',
    copyPlainTextLabel: '纯文本值',
    copyKeyName: '复制键名',
    copyKeyNameLabel: '键名',
    revealInSource: '在源码中定位',
    locatedLabel: '已定位',
    lineNumber: (line) => `第 ${line} 行`,
    focusNodeTitle: '重新滚动到该节点',
    dismissJumpBar: '关闭提示',
  },
};

function detectInitialLocale(): Locale {
  if (typeof document !== 'undefined') {
    const lang = (document.documentElement.lang || '').toLowerCase();
    if (lang.startsWith('zh')) {
      return 'zh';
    }
    if (lang) {
      return 'en';
    }
  }
  if (typeof navigator !== 'undefined') {
    return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  }
  return 'en';
}

function detectInitialIsMac(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

interface JsonSyntaxErrorInfo {
  message: string;
  line: number;
  column: number;
  snippet: string;
}

interface ContextMenuState {
  x: number;
  y: number;
  path: JsonPathSegment[];
  jsonPath: string;
  keyName: string;
  nodeValue: unknown;
}

interface JumpTargetState {
  path: JsonPathSegment[];
  pathKey: string;
  jsonPath: string;
  highlightQuery: string;
  sourceLine?: number;
  revision: number;
}

interface SearchMatch {
  path: JsonPathSegment[];
  pathKey: string;
}

interface SearchResult {
  matches: SearchMatch[];
  truncated: boolean;
}

const vscodeApi: VsCodeApi | null = (() => {
  try {
    if (typeof acquireVsCodeApi === 'function') {
      return acquireVsCodeApi();
    }
  } catch {
    // Fallback when rendered outside VS Code webview
  }
  return null;
})();

function parseJsonWithDiagnostics(text: string): {
  ok: boolean;
  data?: unknown;
  empty?: boolean;
  error?: JsonSyntaxErrorInfo;
} {
  if (text.trim() === '') {
    return { ok: true, empty: true };
  }

  try {
    const data = JSON.parse(text);
    return { ok: true, data };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const lines = text.split(/\r?\n/);
    let line = 1;
    let column = 1;

    const lineColMatch = rawMessage.match(/line\s+(\d+)\s+column\s+(\d+)/i);
    const posMatch = rawMessage.match(/position\s+(\d+)/i);

    if (lineColMatch) {
      line = Math.max(1, Number.parseInt(lineColMatch[1], 10));
      column = Math.max(1, Number.parseInt(lineColMatch[2], 10));
    } else if (posMatch) {
      const offset = Math.min(
        text.length,
        Math.max(0, Number.parseInt(posMatch[1], 10))
      );
      const before = text.slice(0, offset);
      const splitBefore = before.split(/\r?\n/);
      line = splitBefore.length;
      column = splitBefore[splitBefore.length - 1].length + 1;
    } else if (/unexpected end of json/i.test(rawMessage)) {
      line = Math.max(1, lines.length);
      column = Math.max(1, (lines[line - 1] ?? '').length + 1);
    }

    const clampedLine = Math.min(lines.length, Math.max(1, line));
    const startLine = Math.max(1, clampedLine - 1);
    const endLine = Math.min(lines.length, clampedLine + 1);
    const snippetLines: string[] = [];

    for (let i = startLine; i <= endLine; i++) {
      const lineNumStr = String(i).padStart(4, ' ');
      const prefix = i === clampedLine ? '>' : ' ';
      const content = lines[i - 1] ?? '';
      snippetLines.push(`${prefix} ${lineNumStr} | ${content}`);
      if (i === clampedLine) {
        const caretPad = ' '.repeat(Math.max(0, column - 1));
        snippetLines.push(`       | ${caretPad}^`);
      }
    }

    return {
      ok: false,
      error: {
        message: rawMessage,
        line: clampedLine,
        column,
        snippet: snippetLines.join('\n'),
      },
    };
  }
}

function buildSearchResult(data: unknown, rawQuery: string): SearchResult {
  const query = rawQuery.trim().toLowerCase();
  if (!query || data === undefined) {
    return { matches: [], truncated: false };
  }

  const matches: SearchMatch[] = [];
  const MAX_VISITED_NODES = 120000;
  const MAX_MATCHES = 2000;
  let visited = 0;
  let truncated = false;

  function visit(node: unknown, path: JsonPathSegment[]): void {
    if (visited >= MAX_VISITED_NODES || matches.length >= MAX_MATCHES) {
      truncated = true;
      return;
    }
    visited += 1;

    const currentKey = path.length > 0 ? path[path.length - 1] : undefined;
    const keyMatched =
      currentKey !== undefined &&
      String(currentKey).toLowerCase().includes(query);

    if (node !== null && typeof node === 'object') {
      if (keyMatched) {
        matches.push({ path: [...path], pathKey: serializePath(path) });
      }
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          visit(node[i], [...path, i]);
          if (truncated) {
            return;
          }
        }
      } else {
        const obj = node as Record<string, unknown>;
        for (const key of Object.keys(obj)) {
          visit(obj[key], [...path, key]);
          if (truncated) {
            return;
          }
        }
      }
      return;
    }

    const valueText =
      typeof node === 'string'
        ? JSON.stringify(node)
        : node === null
          ? 'null'
          : String(node);
    const valueMatched = valueText.toLowerCase().includes(query);

    if (keyMatched || valueMatched) {
      matches.push({ path: [...path], pathKey: serializePath(path) });
    }
  }

  visit(data, []);
  return { matches, truncated };
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export function App(): React.ReactElement {
  const [expandMode, setExpandMode] = useState<ExpandMode>('default');
  const [manualOverrides, setManualOverrides] = useState<Map<string, boolean>>(
    () => new Map()
  );

  const [locale, setLocale] = useState<Locale>(detectInitialLocale);
  const [isMac, setIsMac] = useState<boolean>(detectInitialIsMac);
  const [fileName, setFileName] = useState<string>('JSON Preview');
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [followSearch, setFollowSearch] = useState<boolean>(true);
  const [isSplitView, setIsSplitView] = useState<boolean>(false);

  const [jsonData, setJsonData] = useState<unknown>(undefined);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [isEmptyFile, setIsEmptyFile] = useState<boolean>(false);
  const [syntaxError, setSyntaxError] = useState<JsonSyntaxErrorInfo | null>(
    null
  );

  const [searchInput, setSearchInput] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeMatchIndex, setActiveMatchIndex] = useState<number>(0);

  const [jumpTarget, setJumpTarget] = useState<JumpTargetState | null>(null);
  const [scrollRequest, setScrollRequest] = useState<{
    pathKey: string;
    revision: number;
  } | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const treeContainerRef = useRef<HTMLElement | null>(null);
  const scrollRevisionRef = useRef<number>(0);
  const lastScrolledRevisionRef = useRef<number>(0);
  const currentUriRef = useRef<string | undefined>(undefined);
  const jsonDataRef = useRef<unknown>(undefined);
  jsonDataRef.current = jsonData;

  const t = I18N[locale];
  const shortcutLabel = isMac ? 'Cmd+Alt+J' : 'Ctrl+Alt+J';

  const requestScrollToPath = useCallback((pathKey: string) => {
    scrollRevisionRef.current += 1;
    setScrollRequest({ pathKey, revision: scrollRevisionRef.current });
  }, []);

  const clearOverridesForPaths = useCallback((paths: JsonPathSegment[][]) => {
    if (paths.length === 0 || jsonDataRef.current === undefined) {
      return;
    }
    const { nodeKeys, chunkKeys } = computeExpansionForPaths(
      jsonDataRef.current,
      paths
    );
    setManualOverrides((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const k of nodeKeys) {
        if (next.has(k) && next.get(k) === false) {
          next.delete(k);
          changed = true;
        }
      }
      for (const k of chunkKeys) {
        if (next.has(k) && next.get(k) === false) {
          next.delete(k);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const copyText = useCallback(
    (text: string, label?: string) => {
      if (vscodeApi) {
        vscodeApi.postMessage({ type: 'copy', text, label });
      } else if (navigator.clipboard) {
        void navigator.clipboard.writeText(text);
      }
      const preview = text.replace(/\s+/g, ' ').trim();
      const shortPreview =
        preview.length > 44 ? `${preview.slice(0, 43)}…` : preview;
      showToast(t.copied(shortPreview, label));
    },
    [showToast, t]
  );

  // 搜索防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearchQuery(searchInput);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // 监听来自 Extension Host 的文档更新与跳转事件
  useEffect(() => {
    const handleMessage = (event: MessageEvent<ExtensionToWebviewMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object') {
        return;
      }

      if (msg.type === 'uiState') {
        if (typeof msg.followSearch === 'boolean') {
          setFollowSearch(msg.followSearch);
          if (currentUriRef.current) {
            vscodeApi?.setState({
              uri: currentUriRef.current,
              followSearch: msg.followSearch,
            });
          }
        }
        if (typeof msg.isSplitView === 'boolean') {
          setIsSplitView(msg.isSplitView);
        }
        return;
      }

      if (msg.type === 'reveal') {
        const path = Array.isArray(msg.path) ? msg.path : [];
        const pathKey = serializePath(path);
        const jsonPath = formatJsonPath(path);

        clearOverridesForPaths([path]);
        setJumpTarget((prev) => ({
          path,
          pathKey,
          jsonPath,
          highlightQuery: msg.highlightQuery ?? '',
          sourceLine: msg.sourceLine,
          revision: (prev?.revision ?? 0) + 1,
        }));
        requestScrollToPath(pathKey);
        return;
      }

      if (msg.type === 'update') {
        if (msg.uri) {
          currentUriRef.current = msg.uri;
          vscodeApi?.setState({
            uri: msg.uri,
            followSearch: msg.followSearch ?? true,
          });
        }
        if (msg.locale === 'en' || msg.locale === 'zh') {
          setLocale(msg.locale);
        }
        if (typeof msg.isMac === 'boolean') {
          setIsMac(msg.isMac);
        }
        if (msg.fileName) {
          setFileName(msg.fileName);
        }
        if (typeof msg.followSearch === 'boolean') {
          setFollowSearch(msg.followSearch);
        }
        if (typeof msg.isSplitView === 'boolean') {
          setIsSplitView(msg.isSplitView);
        }
        setIsDirty(Boolean(msg.isDirty));
        setHasLoaded(true);

        const parsed = parseJsonWithDiagnostics(msg.text);
        if (parsed.ok) {
          if (parsed.empty) {
            setIsEmptyFile(true);
            setJsonData(undefined);
            setSyntaxError(null);
          } else {
            setIsEmptyFile(false);
            setJsonData(parsed.data);
            setSyntaxError(null);
          }
        } else {
          setIsEmptyFile(false);
          setSyntaxError(parsed.error ?? null);
        }
      }
    };

    window.addEventListener('message', handleMessage);
    vscodeApi?.postMessage({ type: 'ready' });

    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [clearOverridesForPaths, requestScrollToPath]);

  // 关闭右键菜单
  useEffect(() => {
    if (!contextMenu) {
      return;
    }
    const closeMenu = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('scroll', closeMenu, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  // 内部搜索匹配列表
  const searchResult = useMemo(
    () => buildSearchResult(jsonData, searchQuery),
    [jsonData, searchQuery]
  );

  // 搜索词变化时重置到第 1 条匹配并自动滚动跳转
  useEffect(() => {
    if (!searchQuery.trim() || searchResult.matches.length === 0) {
      setActiveMatchIndex(0);
      return;
    }
    setActiveMatchIndex(0);
    const first = searchResult.matches[0];
    clearOverridesForPaths([first.path]);
    requestScrollToPath(first.pathKey);
  }, [searchQuery, searchResult.matches, clearOverridesForPaths, requestScrollToPath]);

  const activeSearchMatch =
    searchQuery.trim() !== '' && searchResult.matches.length > 0
      ? searchResult.matches[
          Math.min(activeMatchIndex, searchResult.matches.length - 1)
        ]
      : null;

  const navigateMatch = useCallback(
    (delta: number) => {
      const total = searchResult.matches.length;
      if (total === 0) {
        return;
      }
      setActiveMatchIndex((prev) => {
        const nextIndex = (prev + delta + total) % total;
        const target = searchResult.matches[nextIndex];
        if (target) {
          clearOverridesForPaths([target.path]);
          requestScrollToPath(target.pathKey);
        }
        return nextIndex;
      });
    },
    [searchResult.matches, clearOverridesForPaths, requestScrollToPath]
  );

  // 计算需要自动展开的节点与大数组分段（兼顾搜索与外部跳转）
  const forcedExpansion = useMemo(() => {
    if (jsonData === undefined) {
      return {
        nodeKeys: new Set<string>(),
        chunkKeys: new Set<string>(),
      };
    }

    const pathsToReveal: JsonPathSegment[][] = [];

    if (searchQuery.trim() !== '') {
      // Expand up to the first 120 matches plus always the currently selected match
      const limit = Math.min(searchResult.matches.length, 120);
      for (let i = 0; i < limit; i++) {
        pathsToReveal.push(searchResult.matches[i].path);
      }
      if (activeSearchMatch) {
        pathsToReveal.push(activeSearchMatch.path);
      }
    }

    if (jumpTarget) {
      pathsToReveal.push(jumpTarget.path);
    }

    if (pathsToReveal.length === 0) {
      return {
        nodeKeys: new Set<string>(),
        chunkKeys: new Set<string>(),
      };
    }

    return computeExpansionForPaths(jsonData, pathsToReveal);
  }, [jsonData, searchQuery, searchResult.matches, activeSearchMatch, jumpTarget]);

  // DOM 渲染完成后自动平滑滚动到目标节点
  useEffect(() => {
    if (!scrollRequest || scrollRequest.revision === lastScrolledRevisionRef.current) {
      return;
    }

    let raf1 = 0;
    let raf2 = 0;

    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const container = treeContainerRef.current;
        if (!container) {
          return;
        }
        const selector = `[data-node-path="${escapeAttrValue(scrollRequest.pathKey)}"]`;
        const el = container.querySelector(selector);
        if (el instanceof HTMLElement) {
          lastScrolledRevisionRef.current = scrollRequest.revision;
          el.scrollIntoView({
            behavior: 'smooth',
            block: 'center',
            inline: 'nearest',
          });
        }
      });
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [scrollRequest, jsonData, forcedExpansion]);

  const handleToggleKey = useCallback(
    (key: string, currentExpanded: boolean) => {
      setManualOverrides((prev) => {
        const next = new Map(prev);
        next.set(key, !currentExpanded);
        return next;
      });
    },
    []
  );

  const handleExpandAll = useCallback(() => {
    setExpandMode('all');
    setManualOverrides(new Map());
  }, []);

  const handleCollapseAll = useCallback(() => {
    setExpandMode('none');
    setManualOverrides(new Map());
    setJumpTarget(null);
  }, []);

  const handleOpenSource = useCallback(() => {
    vscodeApi?.postMessage({ type: 'openSource' });
  }, []);

  const handleOpenToSide = useCallback(() => {
    vscodeApi?.postMessage({ type: 'openToSide' });
  }, []);

  const handleToggleFollowSearch = useCallback(() => {
    setFollowSearch((prev) => {
      const next = !prev;
      vscodeApi?.postMessage({ type: 'setFollowSearch', enabled: next });
      return next;
    });
  }, []);

  const handleRevealInSource = useCallback((path: JsonPathSegment[]) => {
    vscodeApi?.postMessage({ type: 'revealInSource', path });
  }, []);

  const handleRevealError = useCallback((line: number, column: number) => {
    vscodeApi?.postMessage({ type: 'revealError', line, column });
  }, []);

  const handleCopyPath = useCallback(
    (path: JsonPathSegment[]) => {
      copyText(formatJsonPath(path), t.copyJsonPathLabel);
    },
    [copyText, t.copyJsonPathLabel]
  );

  const handleOpenContextMenu = useCallback(
    (e: React.MouseEvent, path: JsonPathSegment[]) => {
      e.preventDefault();
      e.stopPropagation();

      const jsonPath = formatJsonPath(path);
      const keyName =
        path.length > 0 ? String(path[path.length - 1]) : 'root';
      const nodeValue = getValueAtPath(jsonData, path);

      const menuWidth = 248;
      const menuHeight = 205;
      const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuWidth));
      const y = Math.min(
        e.clientY,
        Math.max(8, window.innerHeight - menuHeight)
      );

      setContextMenu({
        x,
        y,
        path,
        jsonPath,
        keyName,
        nodeValue,
      });
    },
    [jsonData]
  );

  // 快捷键：Cmd/Ctrl+Alt+J 切回源码，Cmd/Ctrl+F 聚焦搜索框，F3 / Shift+F3 上下跳转
  useEffect(() => {
    const onShortcutKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (e.shiftKey) {
          handleOpenToSide();
        } else {
          handleOpenSource();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (e.key === 'F3' && searchResult.matches.length > 0) {
        e.preventDefault();
        navigateMatch(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onShortcutKeyDown);
    return () => {
      window.removeEventListener('keydown', onShortcutKeyDown);
    };
  }, [
    handleOpenSource,
    handleOpenToSide,
    navigateMatch,
    searchResult.matches.length,
  ]);

  const tooltips = useMemo(
    () => ({
      keyTooltipExpandable: t.keyTooltipExpandable,
      keyTooltipLeaf: t.keyTooltipLeaf,
      valueTooltip: t.valueTooltip,
    }),
    [t]
  );

  const hasSearchText = searchInput.trim() !== '';
  const matchTotal = searchResult.matches.length;

  return (
    <div className="jtl-root">
      <header className="jtl-toolbar">
        <div className="jtl-toolbar-left">
          <span className="jtl-file-badge" title={fileName}>
            {isDirty && (
              <span className="jtl-dirty-dot" title={t.unsavedChanges} />
            )}
            <span>{fileName}</span>
          </span>

          <div className="jtl-search-wrap">
            <input
              ref={searchInputRef}
              type="text"
              className="jtl-search-input"
              placeholder={t.searchPlaceholder}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (searchInput !== searchQuery) {
                    setSearchQuery(searchInput);
                  } else {
                    navigateMatch(e.shiftKey ? -1 : 1);
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  if (searchInput) {
                    setSearchInput('');
                    setSearchQuery('');
                  } else {
                    searchInputRef.current?.blur();
                  }
                }
              }}
            />
            {hasSearchText && (
              <span className="jtl-search-meta">
                <span className="jtl-search-count">
                  {matchTotal > 0
                    ? t.matchProgress(
                        Math.min(activeMatchIndex + 1, matchTotal),
                        matchTotal,
                        searchResult.truncated
                      )
                    : t.noMatches}
                </span>
                <button
                  type="button"
                  className="jtl-search-nav-btn"
                  title={t.prevMatchTitle}
                  disabled={matchTotal === 0}
                  onClick={() => navigateMatch(-1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="jtl-search-nav-btn"
                  title={t.nextMatchTitle}
                  disabled={matchTotal === 0}
                  onClick={() => navigateMatch(1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="jtl-search-clear"
                  title={t.clearSearch}
                  onClick={() => {
                    setSearchInput('');
                    setSearchQuery('');
                  }}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        </div>

        <div className="jtl-toolbar-actions">
          <button
            type="button"
            className={`jtl-btn${followSearch ? ' is-active' : ''}`}
            onClick={handleToggleFollowSearch}
            title={
              followSearch ? t.followSearchTitleOn : t.followSearchTitleOff
            }
          >
            {t.followSearch}
          </button>
          <button
            type="button"
            className={`jtl-btn${isSplitView ? ' is-active' : ''}`}
            onClick={handleOpenToSide}
            title={t.splitViewTitle}
          >
            {t.splitView}
          </button>

          <span className="jtl-btn-divider" />

          <button
            type="button"
            className={`jtl-btn${expandMode === 'all' ? ' is-active' : ''}`}
            onClick={handleExpandAll}
            title={t.expandAllTitle}
          >
            {t.expandAll}
          </button>
          <button
            type="button"
            className={`jtl-btn${expandMode === 'none' ? ' is-active' : ''}`}
            onClick={handleCollapseAll}
            title={t.collapseAllTitle}
          >
            {t.collapseAll}
          </button>

          <span className="jtl-btn-divider" />

          <button
            type="button"
            className="jtl-btn"
            onClick={handleOpenSource}
            title={t.backToSourceTitle(shortcutLabel)}
          >
            {t.backToSource(shortcutLabel)}
          </button>
        </div>
      </header>

      {jumpTarget && (
        <div className="jtl-jump-bar">
          <div className="jtl-jump-bar-info">
            <span className="jtl-jump-badge">{t.locatedLabel}</span>
            <button
              type="button"
              className="jtl-jump-path-btn"
              title={t.focusNodeTitle}
              onClick={() => {
                clearOverridesForPaths([jumpTarget.path]);
                requestScrollToPath(jumpTarget.pathKey);
              }}
            >
              {jumpTarget.jsonPath}
            </button>
            {jumpTarget.sourceLine !== undefined && (
              <span className="jtl-jump-line">
                {t.lineNumber(jumpTarget.sourceLine)}
              </span>
            )}
            {jumpTarget.highlightQuery && (
              <span className="jtl-jump-keyword">
                “{jumpTarget.highlightQuery}”
              </span>
            )}
          </div>
          <div className="jtl-jump-bar-actions">
            <button
              type="button"
              className="jtl-jump-action-btn"
              onClick={() => handleRevealInSource(jumpTarget.path)}
            >
              {t.revealInSource}
            </button>
            <button
              type="button"
              className="jtl-search-clear"
              title={t.dismissJumpBar}
              onClick={() => setJumpTarget(null)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {syntaxError && (
        <section className="jtl-error-banner" role="alert">
          <div className="jtl-error-header">
            <span className="jtl-error-title">
              {t.syntaxErrorTitle(syntaxError.line, syntaxError.column)}
            </span>
            <button
              type="button"
              className="jtl-btn"
              onClick={() =>
                handleRevealError(syntaxError.line, syntaxError.column)
              }
            >
              {t.fixInSource}
            </button>
          </div>
          <div className="jtl-error-detail">{syntaxError.message}</div>
          <pre className="jtl-error-snippet">{syntaxError.snippet}</pre>
        </section>
      )}

      {!hasLoaded ? (
        <div className="jtl-empty-state">{t.loading}</div>
      ) : isEmptyFile ? (
        <div className="jtl-empty-state">{t.emptyFile}</div>
      ) : jsonData !== undefined ? (
        <main className="jtl-json-tree-container" ref={treeContainerRef}>
          <JsonTreeView
            data={jsonData}
            expandMode={expandMode}
            manualOverrides={manualOverrides}
            forcedNodeKeys={forcedExpansion.nodeKeys}
            forcedChunkKeys={forcedExpansion.chunkKeys}
            searchQuery={searchQuery}
            activeSearchPathKey={activeSearchMatch?.pathKey ?? null}
            jumpTargetPathKey={jumpTarget?.pathKey ?? null}
            jumpHighlightQuery={jumpTarget?.highlightQuery ?? ''}
            jumpRevision={jumpTarget?.revision ?? 0}
            tooltips={tooltips}
            onToggleKey={handleToggleKey}
            onCopyPath={handleCopyPath}
            onOpenContextMenu={handleOpenContextMenu}
            onRevealInSource={handleRevealInSource}
          />
        </main>
      ) : null}

      {contextMenu && (
        <div
          className="jtl-context-menu"
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="jtl-context-header" title={contextMenu.jsonPath}>
            {contextMenu.jsonPath}
          </div>
          <button
            type="button"
            className="jtl-context-item"
            onClick={() => {
              handleRevealInSource(contextMenu.path);
              setContextMenu(null);
            }}
          >
            <span>{t.revealInSource}</span>
            <span className="jtl-context-preview">Alt+DblClick</span>
          </button>
          <div className="jtl-context-divider" />
          <button
            type="button"
            className="jtl-context-item"
            onClick={() => {
              copyText(contextMenu.jsonPath, t.copyJsonPathLabel);
              setContextMenu(null);
            }}
          >
            <span>{t.copyJsonPath}</span>
            <span className="jtl-context-preview">
              {contextMenu.jsonPath}
            </span>
          </button>
          <button
            type="button"
            className="jtl-context-item"
            onClick={() => {
              const formattedValue =
                contextMenu.nodeValue === undefined
                  ? 'undefined'
                  : JSON.stringify(contextMenu.nodeValue, null, 2);
              copyText(formattedValue, t.copyNodeValueLabel);
              setContextMenu(null);
            }}
          >
            <span>{t.copyNodeValue}</span>
            <span className="jtl-context-preview">
              {typeof contextMenu.nodeValue === 'object' &&
              contextMenu.nodeValue !== null
                ? Array.isArray(contextMenu.nodeValue)
                  ? `[${contextMenu.nodeValue.length}]`
                  : `{${Object.keys(contextMenu.nodeValue).length}}`
                : String(contextMenu.nodeValue)}
            </span>
          </button>
          {typeof contextMenu.nodeValue === 'string' && (
            <button
              type="button"
              className="jtl-context-item"
              onClick={() => {
                copyText(String(contextMenu.nodeValue), t.copyPlainTextLabel);
                setContextMenu(null);
              }}
            >
              <span>{t.copyPlainText}</span>
              <span className="jtl-context-preview">
                {contextMenu.nodeValue}
              </span>
            </button>
          )}
          <button
            type="button"
            className="jtl-context-item"
            onClick={() => {
              copyText(contextMenu.keyName, t.copyKeyNameLabel);
              setContextMenu(null);
            }}
          >
            <span>{t.copyKeyName}</span>
            <span className="jtl-context-preview">{contextMenu.keyName}</span>
          </button>
        </div>
      )}

      {toastMessage && <div className="jtl-toast">{toastMessage}</div>}
    </div>
  );
}
