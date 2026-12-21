export type JsonPathSegment = string | number;

export interface JsonLocationResult {
  /** Root-to-leaf path segments, e.g. [423, 'prompt_en']. Empty array means root. */
  path: JsonPathSegment[];
  /** What kind of token the offset landed on. */
  targetKind: 'key' | 'value' | 'container';
  /** Start character offset of the matched token. */
  tokenStart: number;
  /** End character offset (exclusive) of the matched token. */
  tokenEnd: number;
}

export interface JsonPathOffsetRange {
  /** Start offset of key (for object properties) or value (for array items / root). */
  start: number;
  /** End offset (exclusive) of the matched key or value token. */
  end: number;
  /** Start offset of the value token itself. */
  valueStart: number;
  /** End offset (exclusive) of the value token itself. */
  valueEnd: number;
}

interface ObjectFrame {
  kind: 'object';
  state: 'keyOrEnd' | 'colon' | 'value' | 'commaOrEnd';
  currentKey?: string;
  keyStart: number;
  keyEnd: number;
  openOffset: number;
}

interface ArrayFrame {
  kind: 'array';
  state: 'valueOrEnd' | 'commaOrEnd';
  index: number;
  openOffset: number;
}

type ContainerFrame = ObjectFrame | ArrayFrame;

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

function scanStringEnd(text: string, start: number): { end: number; hasEscape: boolean } {
  const len = text.length;
  let i = start + 1;
  let hasEscape = false;

  while (i < len) {
    const ch = text.charCodeAt(i);
    if (ch === 92 /* \ */) {
      hasEscape = true;
      i += 2;
      continue;
    }
    if (ch === 34 /* " */) {
      return { end: i + 1, hasEscape };
    }
    i += 1;
  }

  return { end: len, hasEscape };
}

function decodeJsonString(text: string, start: number, end: number, hasEscape: boolean): string {
  if (!hasEscape) {
    return text.slice(start + 1, end > start + 1 && text.charCodeAt(end - 1) === 34 ? end - 1 : end);
  }
  try {
    return JSON.parse(text.slice(start, end)) as string;
  } catch {
    return text.slice(start + 1, end > start + 1 && text.charCodeAt(end - 1) === 34 ? end - 1 : end);
  }
}

function scanPrimitiveEnd(text: string, start: number): number {
  const len = text.length;
  let i = start;
  while (i < len) {
    const ch = text.charCodeAt(i);
    if (
      isWhitespaceCode(ch) ||
      ch === 44 /* , */ ||
      ch === 125 /* } */ ||
      ch === 93 /* ] */ ||
      ch === 58 /* : */
    ) {
      break;
    }
    i += 1;
  }
  return i;
}

function buildPathFromStack(stack: ContainerFrame[], includeCurrentKey: boolean): JsonPathSegment[] {
  const path: JsonPathSegment[] = [];
  for (let i = 0; i < stack.length; i++) {
    const frame = stack[i];
    const isLast = i === stack.length - 1;
    if (frame.kind === 'object') {
      if (frame.currentKey !== undefined && (!isLast || includeCurrentKey)) {
        path.push(frame.currentKey);
      }
    } else {
      if (!isLast || frame.state === 'valueOrEnd') {
        path.push(frame.index);
      }
    }
  }
  return path;
}

function buildCurrentContainerPath(stack: ContainerFrame[]): JsonPathSegment[] {
  if (stack.length === 0) {
    return [];
  }
  const path: JsonPathSegment[] = [];
  for (let i = 0; i < stack.length - 1; i++) {
    const frame = stack[i];
    if (frame.kind === 'object') {
      if (frame.currentKey !== undefined) {
        path.push(frame.currentKey);
      }
    } else {
      path.push(frame.index);
    }
  }
  return path;
}

function hasNewlineBetween(text: string, from: number, to: number): boolean {
  const start = Math.max(0, Math.min(from, to));
  const end = Math.min(text.length, Math.max(from, to));
  for (let i = start; i < end; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10 || ch === 13) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve an effective character offset for a text selection so that:
 * - Leading whitespace inside a selection is skipped to land on the actual JSON token.
 * - Empty selections at line indentation still snap to the token on that line.
 */
export function resolveEffectiveOffset(
  text: string,
  startOffset: number,
  endOffset: number
): number {
  const len = text.length;
  if (len === 0) {
    return 0;
  }

  let start = Math.max(0, Math.min(startOffset, len - 1));
  const end = Math.max(start, Math.min(endOffset, len));

  if (end > start) {
    while (start < end && isWhitespaceCode(text.charCodeAt(start))) {
      start += 1;
    }
    return Math.min(start, len - 1);
  }

  return start;
}

/**
 * Locate the exact JSON path corresponding to a character offset in raw JSON text.
 * Runs in O(offset) with zero external dependencies.
 */
export function findJsonPathAtOffset(
  text: string,
  rawOffset: number
): JsonLocationResult | null {
  const len = text.length;
  if (len === 0) {
    return null;
  }

  const targetOffset = Math.max(0, Math.min(rawOffset, len - 1));
  const stack: ContainerFrame[] = [];
  let i = 0;
  let lastResult: JsonLocationResult | null = null;

  const advanceParentAfterValue = (): void => {
    const top = stack[stack.length - 1];
    if (!top) {
      return;
    }
    if (top.kind === 'object') {
      top.state = 'commaOrEnd';
    } else {
      top.state = 'commaOrEnd';
    }
  };

  while (i < len) {
    // Skip whitespace while tracking if targetOffset landed inside whitespace.
    const wsStart = i;
    while (i < len && isWhitespaceCode(text.charCodeAt(i))) {
      i += 1;
    }

    if (wsStart <= targetOffset && targetOffset < i) {
      // Target is inside whitespace.
      // 1) If we are right after a property key waiting for ':' or value, return that key's path.
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object' && top.currentKey !== undefined && (top.state === 'colon' || top.state === 'value')) {
        return {
          path: buildPathFromStack(stack, true),
          targetKind: 'value',
          tokenStart: top.keyStart,
          tokenEnd: top.keyEnd,
        };
      }
      // 2) If there is a token ahead on the SAME line (e.g. cursor in leading indentation),
      //    keep scanning so we snap to that token on this line!
      if (i < len && !hasNewlineBetween(text, targetOffset, i)) {
        // Fall through to inspect token at `i`, treating targetOffset as landing on `i`.
      } else if (lastResult && !hasNewlineBetween(text, lastResult.tokenEnd, targetOffset)) {
        // 3) Trailing whitespace on the same line after a token.
        return lastResult;
      } else {
        // 4) Blank line inside a container.
        return {
          path: buildCurrentContainerPath(stack),
          targetKind: 'container',
          tokenStart: targetOffset,
          tokenEnd: targetOffset,
        };
      }
    }

    if (i >= len) {
      break;
    }

    const ch = text.charCodeAt(i);
    const tokenStart = i;
    const isTargetHereOrSkippedLeadingWs =
      targetOffset <= tokenStart && (wsStart <= targetOffset || tokenStart === targetOffset);

    // Object start '{'
    if (ch === 123 /* { */) {
      const containerPath = buildPathFromStack(stack, true);
      stack.push({
        kind: 'object',
        state: 'keyOrEnd',
        currentKey: undefined,
        keyStart: tokenStart,
        keyEnd: tokenStart + 1,
        openOffset: tokenStart,
      });
      i += 1;
      lastResult = {
        path: containerPath,
        targetKind: 'container',
        tokenStart,
        tokenEnd: i,
      };
      if (isTargetHereOrSkippedLeadingWs) {
        return lastResult;
      }
      continue;
    }

    // Array start '['
    if (ch === 91 /* [ */) {
      const containerPath = buildPathFromStack(stack, true);
      stack.push({
        kind: 'array',
        state: 'valueOrEnd',
        index: 0,
        openOffset: tokenStart,
      });
      i += 1;
      lastResult = {
        path: containerPath,
        targetKind: 'container',
        tokenStart,
        tokenEnd: i,
      };
      if (isTargetHereOrSkippedLeadingWs) {
        return lastResult;
      }
      continue;
    }

    // Object end '}' or Array end ']'
    if (ch === 125 /* } */ || ch === 93 /* ] */) {
      const containerPath = buildCurrentContainerPath(stack);
      if (stack.length > 0) {
        stack.pop();
        advanceParentAfterValue();
      }
      i += 1;
      lastResult = {
        path: containerPath,
        targetKind: 'container',
        tokenStart,
        tokenEnd: i,
      };
      if (isTargetHereOrSkippedLeadingWs) {
        return lastResult;
      }
      continue;
    }

    // Colon ':'
    if (ch === 58 /* : */) {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') {
        top.state = 'value';
      }
      i += 1;
      if (isTargetHereOrSkippedLeadingWs) {
        return {
          path: buildPathFromStack(stack, true),
          targetKind: 'key',
          tokenStart: top && top.kind === 'object' ? top.keyStart : tokenStart,
          tokenEnd: i,
        };
      }
      continue;
    }

    // Comma ','
    if (ch === 44 /* , */) {
      const prevResult = lastResult;
      const top = stack[stack.length - 1];
      if (top) {
        if (top.kind === 'object') {
          top.state = 'keyOrEnd';
          top.currentKey = undefined;
        } else {
          top.index += 1;
          top.state = 'valueOrEnd';
        }
      }
      i += 1;
      if (isTargetHereOrSkippedLeadingWs) {
        if (prevResult && !hasNewlineBetween(text, prevResult.tokenEnd, tokenStart)) {
          return prevResult;
        }
        return {
          path: buildCurrentContainerPath(stack),
          targetKind: 'container',
          tokenStart,
          tokenEnd: i,
        };
      }
      continue;
    }

    // String token (could be object key OR string value)
    if (ch === 34 /* " */) {
      const { end, hasEscape } = scanStringEnd(text, tokenStart);
      const top = stack[stack.length - 1];
      const isObjectKey = top !== undefined && top.kind === 'object' && top.state === 'keyOrEnd';

      if (isObjectKey) {
        const keyName = decodeJsonString(text, tokenStart, end, hasEscape);
        top.currentKey = keyName;
        top.keyStart = tokenStart;
        top.keyEnd = end;
        top.state = 'colon';
        const keyPath = buildPathFromStack(stack, true);
        lastResult = {
          path: keyPath,
          targetKind: 'key',
          tokenStart,
          tokenEnd: end,
        };
        if (isTargetHereOrSkippedLeadingWs || (tokenStart <= targetOffset && targetOffset < end)) {
          return lastResult;
        }
      } else {
        const valuePath = buildPathFromStack(stack, true);
        advanceParentAfterValue();
        lastResult = {
          path: valuePath,
          targetKind: 'value',
          tokenStart,
          tokenEnd: end,
        };
        if (isTargetHereOrSkippedLeadingWs || (tokenStart <= targetOffset && targetOffset < end)) {
          return lastResult;
        }
      }

      i = end;
      continue;
    }

    // Primitive literal (number, true, false, null)
    const primEnd = scanPrimitiveEnd(text, tokenStart);
    const end = primEnd > tokenStart ? primEnd : tokenStart + 1;
    const valuePath = buildPathFromStack(stack, true);
    advanceParentAfterValue();
    lastResult = {
      path: valuePath,
      targetKind: 'value',
      tokenStart,
      tokenEnd: end,
    };
    if (isTargetHereOrSkippedLeadingWs || (tokenStart <= targetOffset && targetOffset < end)) {
      return lastResult;
    }
    i = end;
  }

  return lastResult ?? { path: [], targetKind: 'container', tokenStart: 0, tokenEnd: 0 };
}

function pathsEqual(a: JsonPathSegment[], b: JsonPathSegment[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Locate the character offset range in raw JSON text for a given root-to-leaf JSON path.
 * Used for reverse navigation ("Reveal in Source" from Tree View).
 */
export function findOffsetForJsonPath(
  text: string,
  targetPath: JsonPathSegment[]
): JsonPathOffsetRange | null {
  const len = text.length;
  if (len === 0) {
    return null;
  }

  const stack: ContainerFrame[] = [];
  let i = 0;

  const advanceParentAfterValue = (): void => {
    const top = stack[stack.length - 1];
    if (!top) {
      return;
    }
    top.state = 'commaOrEnd';
  };

  while (i < len) {
    while (i < len && isWhitespaceCode(text.charCodeAt(i))) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    const ch = text.charCodeAt(i);
    const tokenStart = i;

    if (ch === 123 /* { */) {
      const containerPath = buildPathFromStack(stack, true);
      if (pathsEqual(containerPath, targetPath)) {
        const parent = stack[stack.length - 1];
        const hasKey = parent && parent.kind === 'object' && parent.currentKey !== undefined;
        return {
          start: hasKey ? parent.keyStart : tokenStart,
          end: hasKey ? parent.keyEnd : tokenStart + 1,
          valueStart: tokenStart,
          valueEnd: tokenStart + 1,
        };
      }
      stack.push({
        kind: 'object',
        state: 'keyOrEnd',
        currentKey: undefined,
        keyStart: tokenStart,
        keyEnd: tokenStart + 1,
        openOffset: tokenStart,
      });
      i += 1;
      continue;
    }

    if (ch === 91 /* [ */) {
      const containerPath = buildPathFromStack(stack, true);
      if (pathsEqual(containerPath, targetPath)) {
        const parent = stack[stack.length - 1];
        const hasKey = parent && parent.kind === 'object' && parent.currentKey !== undefined;
        return {
          start: hasKey ? parent.keyStart : tokenStart,
          end: hasKey ? parent.keyEnd : tokenStart + 1,
          valueStart: tokenStart,
          valueEnd: tokenStart + 1,
        };
      }
      stack.push({
        kind: 'array',
        state: 'valueOrEnd',
        index: 0,
        openOffset: tokenStart,
      });
      i += 1;
      continue;
    }

    if (ch === 125 /* } */ || ch === 93 /* ] */) {
      if (stack.length > 0) {
        stack.pop();
        advanceParentAfterValue();
      }
      i += 1;
      continue;
    }

    if (ch === 58 /* : */) {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') {
        top.state = 'value';
      }
      i += 1;
      continue;
    }

    if (ch === 44 /* , */) {
      const top = stack[stack.length - 1];
      if (top) {
        if (top.kind === 'object') {
          top.state = 'keyOrEnd';
          top.currentKey = undefined;
        } else {
          top.index += 1;
          top.state = 'valueOrEnd';
        }
      }
      i += 1;
      continue;
    }

    if (ch === 34 /* " */) {
      const { end, hasEscape } = scanStringEnd(text, tokenStart);
      const top = stack[stack.length - 1];
      const isObjectKey = top !== undefined && top.kind === 'object' && top.state === 'keyOrEnd';

      if (isObjectKey) {
        top.currentKey = decodeJsonString(text, tokenStart, end, hasEscape);
        top.keyStart = tokenStart;
        top.keyEnd = end;
        top.state = 'colon';
      } else {
        const valuePath = buildPathFromStack(stack, true);
        if (pathsEqual(valuePath, targetPath)) {
          const hasKey = top && top.kind === 'object' && top.currentKey !== undefined;
          return {
            start: hasKey ? top.keyStart : tokenStart,
            end: hasKey ? top.keyEnd : end,
            valueStart: tokenStart,
            valueEnd: end,
          };
        }
        advanceParentAfterValue();
      }

      i = end;
      continue;
    }

    const primEnd = scanPrimitiveEnd(text, tokenStart);
    const end = primEnd > tokenStart ? primEnd : tokenStart + 1;
    const valuePath = buildPathFromStack(stack, true);
    const top = stack[stack.length - 1];
    if (pathsEqual(valuePath, targetPath)) {
      const hasKey = top && top.kind === 'object' && top.currentKey !== undefined;
      return {
        start: hasKey ? top.keyStart : tokenStart,
        end: hasKey ? top.keyEnd : end,
        valueStart: tokenStart,
        valueEnd: end,
      };
    }
    advanceParentAfterValue();
    i = end;
  }

  return null;
}
