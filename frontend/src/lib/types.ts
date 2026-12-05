export interface DeviceInfo {
  udid: string;
  name: string;
  device_class?: string;
  ios_version?: string;
  connection_type: 'usbmux' | 'tunneld' | 'simulator' | 'mock';
  ready: boolean;
  error?: string;
  hint?: string;
}

export interface InspectTarget {
  udid: string;
  app_id: string;
  app_name: string;
  bundle_id?: string;
  page_id: number;
  title: string;
  url: string;
  type?: string;
}

export type DebuggerPauseState = 'idle' | 'arming' | 'paused';

export interface SessionState {
  udid: string;
  app_id: string;
  page_id: number;
  enabled_domains: string[];
  animations_paused: boolean;
  js_state: DebuggerPauseState;
  inspect_mode: boolean;
  connected: boolean;
}

export interface DOMNode {
  nodeId: number;
  nodeType: number;
  nodeName: string;
  localName?: string;
  nodeValue?: string;
  childNodeCount?: number;
  children?: DOMNode[];
  shadowRoots?: DOMNode[];
  contentDocument?: DOMNode;
  attributes?: string[];
  parentId?: number;
}

export interface CSSProperty {
  name: string;
  value: string;
  text?: string;
  parsedOk?: boolean;
  status?: string;
  range?: SourceRange;
}

export interface SourceRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface CSSStyle {
  styleId?: { styleSheetId: string; ordinal: number };
  cssProperties: CSSProperty[];
  cssText?: string;
  range?: SourceRange;
}

export interface CSSRule {
  ruleId?: { styleSheetId: string; ordinal: number };
  selectorList: { selectors: { text: string }[]; text: string };
  origin: string;
  style: CSSStyle;
}

export interface RuleMatch {
  rule: CSSRule;
  matchingSelectors: number[];
}

export interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  type: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  startTime: number;
  endTime?: number;
  encodedDataLength?: number;
  failed?: boolean;
  errorText?: string;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  postData?: string;
}

export interface RemoteObjectPreviewProperty {
  name: string;
  type: string;
  value?: string;
  subtype?: string;
}

export interface RemoteObject {
  type: string;
  subtype?: string;
  className?: string;
  value?: unknown;
  description?: string;
  objectId?: string;
  preview?: {
    properties?: RemoteObjectPreviewProperty[];
  };
}

export interface ConsoleEntry {
  id: number;
  level: 'log' | 'info' | 'warning' | 'error' | 'debug';
  source: string;
  text: string;
  timestamp: number;
  parameters?: RemoteObject[];
  url?: string;
  line?: number;
  isEvalResult?: boolean;
  isCommand?: boolean;
}

export interface ScriptInfo {
  scriptId: string;
  url: string;
  startLine?: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

export interface CallFrame {
  callFrameId: string;
  functionName: string;
  location: {
    scriptId: string;
    lineNumber: number;
    columnNumber?: number;
  };
  url?: string;
  scopeChain: {
    type: string;
    name?: string;
    object: RemoteObject;
  }[];
  this?: RemoteObject;
}

export interface BreakpointInfo {
  breakpointId: string;
  url: string;
  lineNumber: number;
  columnNumber?: number;
}
