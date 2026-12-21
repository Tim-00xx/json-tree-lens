import React, { memo, useMemo } from 'react';

export type JsonPathSegment = string | number;

export const COLLECTION_CHUNK_SIZE = 50;

export function serializePath(path: JsonPathSegment[]): string {
  if (path.length === 0) {
    return '';
  }
  return path
    .map((seg) => (typeof seg === 'number' ? `n:${seg}` : `s:${encodeURIComponent(seg)}`))
    .join('|');
}

export function makeChunkKey(parentPathKey: string, from: number, to: number): string {
  return `${parentPathKey}#chunk:${from}-${to}`;
}

export function formatJsonPath(path: JsonPathSegment[]): string {
  if (path.length === 0) {
    return 'root';
  }
  let result = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      result += `[${segment}]`;
    } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment)) {
      result += result === '' ? segment : `.${segment}`;
    } else {
      result += `[${JSON.stringify(segment)}]`;
    }
  }
  return result;
}

export function getValueAtPath(rootData: unknown, path: JsonPathSegment[]): unknown {
  let current: unknown = rootData;
  for (const segment of path) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (Array.isArray(current) && typeof segment === 'number') {
      current = current[segment];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[String(segment)];
    } else {
      return undefined;
    }
  }
  return current;
}

/**
 * Compute all ancestor node keys and chunk keys that must be expanded
 * in order to make each target path visible in the DOM.
 */
export function computeExpansionForPaths(
  rootData: unknown,
  paths: JsonPathSegment[][]
): { nodeKeys: Set<string>; chunkKeys: Set<string> } {
  const nodeKeys = new Set<string>();
  const chunkKeys = new Set<string>();
  const objectKeyIndexCache = new WeakMap<object, Map<string, number>>();

  const getObjectKeyIndex = (obj: Record<string, unknown>, key: string): number => {
    let map = objectKeyIndexCache.get(obj);
    if (!map) {
      map = new Map<string, number>();
      const keys = Object.keys(obj);
      for (let i = 0; i < keys.length; i++) {
        map.set(keys[i], i);
      }
      objectKeyIndexCache.set(obj, map);
    }
    return map.get(key) ?? -1;
  };

  for (const targetPath of paths) {
    let current: unknown = rootData;
    const prefix: JsonPathSegment[] = [];

    for (let i = 0; i < targetPath.length; i++) {
      if (current === null || typeof current !== 'object') {
        break;
      }

      const parentKey = serializePath(prefix);
      nodeKeys.add(parentKey);

      const seg = targetPath[i];
      if (Array.isArray(current)) {
        if (typeof seg !== 'number' || seg < 0 || seg >= current.length) {
          break;
        }
        if (current.length > COLLECTION_CHUNK_SIZE) {
          const from = Math.floor(seg / COLLECTION_CHUNK_SIZE) * COLLECTION_CHUNK_SIZE;
          const to = Math.min(current.length - 1, from + COLLECTION_CHUNK_SIZE - 1);
          chunkKeys.add(makeChunkKey(parentKey, from, to));
        }
        current = current[seg];
        prefix.push(seg);
      } else {
        const obj = current as Record<string, unknown>;
        const keyStr = String(seg);
        if (!(keyStr in obj)) {
          break;
        }
        const totalKeys = Object.keys(obj).length;
        if (totalKeys > COLLECTION_CHUNK_SIZE) {
          const idx = getObjectKeyIndex(obj, keyStr);
          if (idx >= 0) {
            const from = Math.floor(idx / COLLECTION_CHUNK_SIZE) * COLLECTION_CHUNK_SIZE;
            const to = Math.min(totalKeys - 1, from + COLLECTION_CHUNK_SIZE - 1);
            chunkKeys.add(makeChunkKey(parentKey, from, to));
          }
        }
        current = obj[keyStr];
        prefix.push(keyStr);
      }
    }
  }

  return { nodeKeys, chunkKeys };
}

export function renderHighlightedText(
  text: string,
  query: string,
  isActiveNode: boolean
): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) {
    return text;
  }
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  let idx = lowerText.indexOf(lowerQuery);
  if (idx === -1) {
    return text;
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  const markClass = isActiveNode ? 'jlab-highlight is-active' : 'jlab-highlight';

  while (idx !== -1) {
    if (idx > cursor) {
      parts.push(text.slice(cursor, idx));
    }
    parts.push(
      <mark key={`${idx}-${cursor}`} className={markClass}>
        {text.slice(idx, idx + trimmed.length)}
      </mark>
    );
    cursor = idx + trimmed.length;
    idx = lowerText.indexOf(lowerQuery, cursor);
  }

  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

function getValueClassName(value: unknown): string {
  if (typeof value === 'string') {
    return 'jlab-value jlab-value-string';
  }
  if (typeof value === 'number') {
    return 'jlab-value jlab-value-number';
  }
  if (typeof value === 'boolean') {
    return 'jlab-value jlab-value-boolean';
  }
  if (value === null) {
    return 'jlab-value jlab-value-null';
  }
  return 'jlab-value jlab-value-other';
}

function formatLeafDisplayValue(value: unknown): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    return 'undefined';
  }
  return String(value);
}

export type ExpandMode = 'default' | 'all' | 'none';

export interface JsonTreeTooltipBuilders {
  keyTooltipExpandable: (jsonPath: string) => string;
  keyTooltipLeaf: (jsonPath: string) => string;
  valueTooltip: (jsonPath: string) => string;
}

export interface JsonTreeViewProps {
  data: unknown;
  expandMode: ExpandMode;
  manualOverrides: ReadonlyMap<string, boolean>;
  forcedNodeKeys: ReadonlySet<string>;
  forcedChunkKeys: ReadonlySet<string>;
  searchQuery: string;
  activeSearchPathKey: string | null;
  jumpTargetPathKey: string | null;
  jumpHighlightQuery: string;
  jumpRevision: number;
  tooltips: JsonTreeTooltipBuilders;
  onToggleKey: (key: string, currentExpanded: boolean) => void;
  onCopyPath: (path: JsonPathSegment[]) => void;
  onOpenContextMenu: (e: React.MouseEvent, path: JsonPathSegment[]) => void;
  onRevealInSource: (path: JsonPathSegment[]) => void;
}

interface NodeProps {
  label: string;
  value: unknown;
  path: JsonPathSegment[];
  pathKey: string;
  level: number;
  expandMode: ExpandMode;
  manualOverrides: ReadonlyMap<string, boolean>;
  forcedNodeKeys: ReadonlySet<string>;
  forcedChunkKeys: ReadonlySet<string>;
  searchQuery: string;
  activeSearchPathKey: string | null;
  jumpTargetPathKey: string | null;
  jumpHighlightQuery: string;
  jumpRevision: number;
  tooltips: JsonTreeTooltipBuilders;
  onToggleKey: (key: string, currentExpanded: boolean) => void;
  onCopyPath: (path: JsonPathSegment[]) => void;
  onOpenContextMenu: (e: React.MouseEvent, path: JsonPathSegment[]) => void;
  onRevealInSource: (path: JsonPathSegment[]) => void;
}

function resolveNodeExpanded(
  pathKey: string,
  value: unknown,
  level: number,
  expandMode: ExpandMode,
  manualOverrides: ReadonlyMap<string, boolean>,
  forcedNodeKeys: ReadonlySet<string>,
  hasActiveSearch: boolean
): boolean {
  const override = manualOverrides.get(pathKey);
  if (override !== undefined) {
    return override;
  }
  if (forcedNodeKeys.has(pathKey)) {
    return true;
  }
  if (hasActiveSearch) {
    return false;
  }
  if (expandMode === 'all') {
    return true;
  }
  if (expandMode === 'none') {
    return false;
  }
  if (level === 0) {
    return true;
  }
  if (Array.isArray(value) && value.length > 30) {
    return false;
  }
  return level < 2;
}

function resolveChunkExpanded(
  chunkKey: string,
  chunkIndex: number,
  expandMode: ExpandMode,
  manualOverrides: ReadonlyMap<string, boolean>,
  forcedChunkKeys: ReadonlySet<string>,
  hasActiveSearch: boolean
): boolean {
  const override = manualOverrides.get(chunkKey);
  if (override !== undefined) {
    return override;
  }
  if (forcedChunkKeys.has(chunkKey)) {
    return true;
  }
  if (expandMode === 'all') {
    return true;
  }
  if (expandMode === 'none') {
    return false;
  }
  if (hasActiveSearch) {
    return false;
  }
  // Keep the first chunk (0..49) expanded by default for natural browsing
  return chunkIndex === 0;
}

const JsonTreeNode: React.FC<NodeProps> = memo(function JsonTreeNode({
  label,
  value,
  path,
  pathKey,
  level,
  expandMode,
  manualOverrides,
  forcedNodeKeys,
  forcedChunkKeys,
  searchQuery,
  activeSearchPathKey,
  jumpTargetPathKey,
  jumpHighlightQuery,
  jumpRevision,
  tooltips,
  onToggleKey,
  onCopyPath,
  onOpenContextMenu,
  onRevealInSource,
}) {
  const isArray = Array.isArray(value);
  const isObject = value !== null && typeof value === 'object' && !isArray;
  const isContainer = isArray || isObject;

  const entries = useMemo(() => {
    if (isArray) {
      return (value as unknown[]).map((item, idx) => ({
        seg: idx as JsonPathSegment,
        label: String(idx),
        val: item,
      }));
    }
    if (isObject) {
      const obj = value as Record<string, unknown>;
      return Object.keys(obj).map((k) => ({
        seg: k as JsonPathSegment,
        label: k,
        val: obj[k],
      }));
    }
    return null;
  }, [isArray, isObject, value]);

  const count = entries ? entries.length : 0;
  const expandable = isContainer && count > 0;
  const hasActiveSearch = searchQuery.trim() !== '';
  const expanded = expandable
    ? resolveNodeExpanded(
        pathKey,
        value,
        level,
        expandMode,
        manualOverrides,
        forcedNodeKeys,
        hasActiveSearch
      )
    : false;

  const jsonPath = formatJsonPath(path);
  const isSearchActive = activeSearchPathKey === pathKey;
  const isJumpTarget = jumpTargetPathKey === pathKey;

  // Highlight external jump keyword on the jumped node, or internal search query everywhere.
  const useJumpHighlight =
    isJumpTarget && jumpHighlightQuery.trim() !== '' && !isSearchActive;
  const effectiveHighlight = useJumpHighlight
    ? jumpHighlightQuery
    : hasActiveSearch
      ? searchQuery
      : '';
  const isPrimaryHighlight = isSearchActive || useJumpHighlight;

  const rowClassName = [
    'jtl-node-row',
    isJumpTarget ? `is-jump-target pulse-${jumpRevision % 2}` : '',
    isSearchActive ? 'is-search-active' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (expandable) {
      onToggleKey(pathKey, expanded);
    }
  };

  const handleKeyClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!expandable || e.altKey || e.ctrlKey || e.metaKey) {
      onCopyPath(path);
      return;
    }
    onToggleKey(pathKey, expanded);
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if (e.altKey) {
      e.stopPropagation();
      onRevealInSource(path);
    }
  };

  const renderEntryNode = (entry: {
    seg: JsonPathSegment;
    label: string;
    val: unknown;
  }) => {
    const childPath = [...path, entry.seg];
    const childPathKey = serializePath(childPath);
    return (
      <JsonTreeNode
        key={childPathKey}
        label={entry.label}
        value={entry.val}
        path={childPath}
        pathKey={childPathKey}
        level={level + 1}
        expandMode={expandMode}
        manualOverrides={manualOverrides}
        forcedNodeKeys={forcedNodeKeys}
        forcedChunkKeys={forcedChunkKeys}
        searchQuery={searchQuery}
        activeSearchPathKey={activeSearchPathKey}
        jumpTargetPathKey={jumpTargetPathKey}
        jumpHighlightQuery={jumpHighlightQuery}
        jumpRevision={jumpRevision}
        tooltips={tooltips}
        onToggleKey={onToggleKey}
        onCopyPath={onCopyPath}
        onOpenContextMenu={onOpenContextMenu}
        onRevealInSource={onRevealInSource}
      />
    );
  };

  const renderChildren = () => {
    if (!expanded || !entries || entries.length === 0) {
      return null;
    }

    if (entries.length <= COLLECTION_CHUNK_SIZE) {
      return (
        <ul className="jtl-tree-list">
          {entries.map((entry) => renderEntryNode(entry))}
        </ul>
      );
    }

    const chunks: React.ReactNode[] = [];
    const totalChunks = Math.ceil(entries.length / COLLECTION_CHUNK_SIZE);

    for (let c = 0; c < totalChunks; c++) {
      const from = c * COLLECTION_CHUNK_SIZE;
      const to = Math.min(entries.length - 1, from + COLLECTION_CHUNK_SIZE - 1);
      const chunkKey = makeChunkKey(pathKey, from, to);
      const isChunkOpen = resolveChunkExpanded(
        chunkKey,
        c,
        expandMode,
        manualOverrides,
        forcedChunkKeys,
        hasActiveSearch
      );

      if (isChunkOpen) {
        const slice = entries.slice(from, to + 1);
        chunks.push(
          <React.Fragment key={chunkKey}>
            {c > 0 && (
              <li className="jtl-chunk-item">
                <div
                  className="jtl-chunk-header is-expanded"
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleKey(chunkKey, true);
                  }}
                >
                  <span className="jtl-arrow is-expanded">▶</span>
                  <span className="jtl-chunk-label">{`${from} ... ${to}`}</span>
                </div>
              </li>
            )}
            {slice.map((entry) => renderEntryNode(entry))}
          </React.Fragment>
        );
      } else {
        chunks.push(
          <li key={chunkKey} className="jtl-chunk-item">
            <div
              className="jtl-chunk-header"
              onClick={(e) => {
                e.stopPropagation();
                onToggleKey(chunkKey, false);
              }}
            >
              <span className="jtl-arrow">▶</span>
              <span className="jtl-chunk-label">{`${from} ... ${to}`}</span>
            </div>
          </li>
        );
      }
    }

    return <ul className="jtl-tree-list">{chunks}</ul>;
  };

  const itemSummary = isArray
    ? count === 1
      ? '[] 1 item'
      : `[] ${count} items`
    : isObject
      ? count === 1
        ? '{} 1 key'
        : `{} ${count} keys`
      : null;

  return (
    <li className={`jtl-tree-item${level === 0 ? ' is-root' : ''}`}>
      <div
        className={rowClassName}
        data-node-path={pathKey}
        onDoubleClick={handleDoubleClick}
      >
        {expandable ? (
          <button
            type="button"
            className="jtl-arrow-btn"
            aria-expanded={expanded}
            aria-label={expanded ? 'Collapse' : 'Expand'}
            onClick={handleToggle}
          >
            <span className={`jtl-arrow${expanded ? ' is-expanded' : ''}`}>▶</span>
          </button>
        ) : (
          <span className="jtl-arrow-spacer" />
        )}

        <span
          className={`jlab-key${expandable ? ' is-expandable' : ' is-leaf'}`}
          title={
            expandable
              ? tooltips.keyTooltipExpandable(jsonPath)
              : tooltips.keyTooltipLeaf(jsonPath)
          }
          onClick={handleKeyClick}
          onContextMenu={(e) => onOpenContextMenu(e, path)}
        >
          {path.length > 0
            ? renderHighlightedText(label, effectiveHighlight, isPrimaryHighlight)
            : label}
        </span>

        {isContainer ? (
          <span
            className={`jlab-item-string${expandable ? ' is-expandable' : ''}`}
            onClick={expandable ? handleToggle : undefined}
            onContextMenu={(e) => onOpenContextMenu(e, path)}
          >
            {itemSummary}
          </span>
        ) : (
          <span
            className={getValueClassName(value)}
            title={tooltips.valueTooltip(jsonPath)}
            onContextMenu={(e) => onOpenContextMenu(e, path)}
          >
            {renderHighlightedText(
              formatLeafDisplayValue(value),
              effectiveHighlight,
              isPrimaryHighlight
            )}
          </span>
        )}
      </div>

      {renderChildren()}
    </li>
  );
});

export function JsonTreeView(props: JsonTreeViewProps): React.ReactElement {
  return (
    <ul className="jtl-tree-list jtl-tree-root">
      <JsonTreeNode
        label="root"
        value={props.data}
        path={[]}
        pathKey=""
        level={0}
        expandMode={props.expandMode}
        manualOverrides={props.manualOverrides}
        forcedNodeKeys={props.forcedNodeKeys}
        forcedChunkKeys={props.forcedChunkKeys}
        searchQuery={props.searchQuery}
        activeSearchPathKey={props.activeSearchPathKey}
        jumpTargetPathKey={props.jumpTargetPathKey}
        jumpHighlightQuery={props.jumpHighlightQuery}
        jumpRevision={props.jumpRevision}
        tooltips={props.tooltips}
        onToggleKey={props.onToggleKey}
        onCopyPath={props.onCopyPath}
        onOpenContextMenu={props.onOpenContextMenu}
        onRevealInSource={props.onRevealInSource}
      />
    </ul>
  );
}
