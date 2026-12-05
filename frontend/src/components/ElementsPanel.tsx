import { useEffect, useRef, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import { WIPClient } from '../lib/rpc';
import { DOMNode } from '../lib/types';
import { SplitResizer, useResizableWidth } from './SplitResizer';
import { StylesPanel } from './StylesPanel';

interface ElementsPanelProps {
  client: WIPClient;
  revealRequest?: { nodeId: number; seq: number } | null;
}

function getChildList(node: DOMNode): DOMNode[] {
  const list: DOMNode[] = [];
  if (node.shadowRoots?.length) list.push(...node.shadowRoots);
  if (node.children?.length) list.push(...node.children);
  if (node.contentDocument) list.push(node.contentDocument);
  return list;
}

function mapSubtree(node: DOMNode, transform: (n: DOMNode) => DOMNode): DOMNode {
  let next = node;
  if (node.children) {
    const mapped = node.children.map(transform);
    if (mapped.some((c, i) => c !== node.children![i])) {
      next = { ...next, children: mapped };
    }
  }
  if (node.shadowRoots) {
    const mapped = node.shadowRoots.map(transform);
    if (mapped.some((c, i) => c !== node.shadowRoots![i])) {
      next = { ...next, shadowRoots: mapped };
    }
  }
  if (node.contentDocument) {
    const mapped = transform(node.contentDocument);
    if (mapped !== node.contentDocument) {
      next = { ...next, contentDocument: mapped };
    }
  }
  return next;
}

function insertChildNodes(node: DOMNode, parentId: number, children: DOMNode[]): DOMNode {
  if (node.nodeId === parentId) {
    return { ...node, children, childNodeCount: children.length };
  }
  return mapSubtree(node, (c) => insertChildNodes(c, parentId, children));
}

function insertSingleChild(
  node: DOMNode,
  parentId: number,
  previousNodeId: number,
  newNode: DOMNode,
): DOMNode {
  if (node.nodeId === parentId) {
    const existing = (node.children || []).filter((c) => c.nodeId !== newNode.nodeId);
    let idx = 0;
    if (previousNodeId > 0) {
      const prevIdx = existing.findIndex((c) => c.nodeId === previousNodeId);
      idx = prevIdx >= 0 ? prevIdx + 1 : existing.length;
    }
    const nextChildren = [...existing.slice(0, idx), newNode, ...existing.slice(idx)];
    return {
      ...node,
      children: nextChildren,
      childNodeCount: Math.max(node.childNodeCount ?? 0, nextChildren.length),
    };
  }
  return mapSubtree(node, (c) => insertSingleChild(c, parentId, previousNodeId, newNode));
}

function updateChildNodeCount(node: DOMNode, targetId: number, count: number): DOMNode {
  if (node.nodeId === targetId) {
    return { ...node, childNodeCount: count };
  }
  return mapSubtree(node, (c) => updateChildNodeCount(c, targetId, count));
}

function pushShadowRoot(node: DOMNode, hostId: number, shadowRoot: DOMNode): DOMNode {
  if (node.nodeId === hostId) {
    const existing = (node.shadowRoots || []).filter((sr) => sr.nodeId !== shadowRoot.nodeId);
    return { ...node, shadowRoots: [...existing, shadowRoot] };
  }
  return mapSubtree(node, (c) => pushShadowRoot(c, hostId, shadowRoot));
}

function popShadowRoot(node: DOMNode, hostId: number, rootId: number): DOMNode {
  if (node.nodeId === hostId) {
    return {
      ...node,
      shadowRoots: (node.shadowRoots || []).filter((sr) => sr.nodeId !== rootId),
    };
  }
  return mapSubtree(node, (c) => popShadowRoot(c, hostId, rootId));
}

function updateNodeAttrs(node: DOMNode, targetId: number, name: string, value: string | null): DOMNode {
  if (node.nodeId === targetId) {
    const attrs = [...(node.attributes || [])];
    const next: string[] = [];
    let replaced = false;
    for (let i = 0; i < attrs.length; i += 2) {
      if (attrs[i] === name) {
        if (value !== null) {
          next.push(name, value);
        }
        replaced = true;
      } else {
        next.push(attrs[i], attrs[i + 1]);
      }
    }
    if (!replaced && value !== null) {
      next.push(name, value);
    }
    return { ...node, attributes: next };
  }
  return mapSubtree(node, (c) => updateNodeAttrs(c, targetId, name, value));
}

function removeNodeFromTree(node: DOMNode, targetId: number): DOMNode {
  let next = node;
  if (node.children) {
    const filtered = node.children.filter((c) => c.nodeId !== targetId);
    const mapped = filtered.map((c) => removeNodeFromTree(c, targetId));
    const removedHere = filtered.length !== node.children.length;
    if (removedHere || mapped.some((c, i) => c !== filtered[i])) {
      next = {
        ...next,
        children: mapped,
        childNodeCount: removedHere
          ? Math.max(0, (node.childNodeCount ?? node.children.length) - 1)
          : node.childNodeCount,
      };
    }
  }
  if (node.shadowRoots) {
    const filtered = node.shadowRoots.filter((c) => c.nodeId !== targetId);
    const mapped = filtered.map((c) => removeNodeFromTree(c, targetId));
    if (filtered.length !== node.shadowRoots.length || mapped.some((c, i) => c !== filtered[i])) {
      next = { ...next, shadowRoots: mapped };
    }
  }
  if (node.contentDocument) {
    if (node.contentDocument.nodeId === targetId) {
      next = { ...next, contentDocument: undefined };
    } else {
      const mapped = removeNodeFromTree(node.contentDocument, targetId);
      if (mapped !== node.contentDocument) {
        next = { ...next, contentDocument: mapped };
      }
    }
  }
  return next;
}

const HIDE_DECL = 'visibility: hidden !important; /* devtools-hide */';
const HIDE_MARKER_TEST_RE = /\/\*\s*devtools-hide\s*\*\//i;
const HIDE_DECL_REPLACE_RE = /visibility\s*:\s*hidden\s*!important\s*;\s*\/\*\s*devtools-hide\s*\*\//gi;

function findNodeById(node: DOMNode | null, targetId: number): DOMNode | null {
  if (!node) return null;
  if (node.nodeId === targetId) return node;
  for (const child of getChildList(node)) {
    const found = findNodeById(child, targetId);
    if (found) return found;
  }
  return null;
}

function findAncestorPath(node: DOMNode | null, targetId: number): number[] | null {
  if (!node) return null;
  if (node.nodeId === targetId) return [node.nodeId];
  for (const child of getChildList(node)) {
    const sub = findAncestorPath(child, targetId);
    if (sub) return [node.nodeId, ...sub];
  }
  return null;
}

function getAttrValue(node: DOMNode, attrName: string): string | null {
  const attrs = node.attributes || [];
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === attrName) return attrs[i + 1] ?? '';
  }
  return null;
}

function isNodeHidden(node: DOMNode, hiddenIds: Set<number>): boolean {
  if (hiddenIds.has(node.nodeId)) return true;
  const style = getAttrValue(node, 'style');
  return Boolean(style && HIDE_MARKER_TEST_RE.test(style));
}

function buildRestoredStyle(currentStyle: string | null): string | null {
  if (!currentStyle) return null;
  const cleaned = currentStyle
    .replace(HIDE_DECL_REPLACE_RE, '')
    .replace(/;\s*;+/g, ';')
    .replace(/^\s*;\s*/g, '')
    .trim();
  return cleaned && !/^;+$/.test(cleaned) ? cleaned : null;
}

function buildHiddenStyle(currentStyle: string | null): string {
  const base = buildRestoredStyle(currentStyle);
  if (!base) return HIDE_DECL;
  return base.endsWith(';') ? `${base} ${HIDE_DECL}` : `${base}; ${HIDE_DECL}`;
}

export function ElementsPanel({ client, revealRequest }: ElementsPanelProps) {
  const { t } = useTranslation();
  const [root, setRoot] = useState<DOMNode | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set([1, 2, 6]));
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [filter, setFilter] = useState('');
  const [attrEdit, setAttrEdit] = useState<{ nodeId: number; name: string; value: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<number>>(new Set());
  const [contextMenu, setContextMenu] = useState<{ nodeId: number; x: number; y: number } | null>(
    null,
  );
  const [pendingRevealId, setPendingRevealId] = useState<number | null>(null);
  const [revealedId, setRevealedId] = useState<number | null>(null);
  const rootRef = useRef<DOMNode | null>(null);
  rootRef.current = root;
  const mountedRef = useRef(true);
  const domTreeRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const hiddenOriginalsRef = useRef<Map<number, string | null>>(new Map());
  const menuRef = useRef<HTMLDivElement | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const stylesPane = useResizableWidth('ios-h5-devtools:elements-styles-w', 380, 240, 900);

  const fetchDocument = async () => {
    setError(null);
    setContextMenu(null);
    setHiddenIds(new Set());
    hiddenOriginalsRef.current.clear();
    try {
      await client.ensureDomain('DOM');
      const res = await client.call<{ root?: DOMNode }>('DOM.getDocument', { depth: 3 });
      if (res.root) {
        setRoot(res.root);
        setExpanded(new Set([res.root.nodeId, ...(res.root.children?.map((c) => c.nodeId) || [])]));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const revealNode = async (nodeId: number, objectId?: string) => {
    if (!nodeId || !mountedRef.current) return;
    setFilter('');
    setSelectedId(nodeId);
    setPendingRevealId(nodeId);

    window.setTimeout(() => {
      if (!mountedRef.current) return;
      if (findAncestorPath(rootRef.current, nodeId)) return;
      void (async () => {
        try {
          let oid = objectId;
          if (!oid) {
            const res = await client.call<{ object?: { objectId?: string } }>('DOM.resolveNode', {
              nodeId,
            });
            oid = res.object?.objectId;
          }
          const docRes = await client.call<{ root?: DOMNode }>('DOM.getDocument', { depth: 2 });
          if (docRes.root && mountedRef.current) {
            setRoot(docRes.root);
          }
          if (oid) {
            const reqRes = await client.call<{ nodeId?: number }>('DOM.requestNode', {
              objectId: oid,
            });
            const nextId = Number(reqRes.nodeId || 0);
            if (nextId > 0 && mountedRef.current) {
              setSelectedId(nextId);
              setPendingRevealId(nextId);
            }
          }
        } catch {
          // Ignore recovery failure if node was detached before reveal
        }
      })();
    }, 60);
  };

  const revealByObjectId = async (objectId: string) => {
    if (!objectId || !mountedRef.current) return;
    try {
      await client.ensureDomain('DOM');
      if (!rootRef.current) {
        await fetchDocument();
      }
      const res = await client.call<{ nodeId?: number }>('DOM.requestNode', { objectId });
      const nid = Number(res.nodeId || 0);
      if (nid > 0) {
        await revealNode(nid, objectId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void fetchDocument();

    const offSetChildren = client.on('DOM.setChildNodes', (params) => {
      const parentId = Number(params.parentId);
      const nodes = (params.nodes as DOMNode[]) || [];
      setRoot((prev) => (prev ? insertChildNodes(prev, parentId, nodes) : prev));
    });
    const offChildIns = client.on('DOM.childNodeInserted', (params) => {
      const parentId = Number(params.parentNodeId);
      const prevId = Number(params.previousNodeId || 0);
      const newNode = params.node as DOMNode | undefined;
      if (parentId && newNode) {
        setRoot((prev) => (prev ? insertSingleChild(prev, parentId, prevId, newNode) : prev));
      }
    });
    const offChildCnt = client.on('DOM.childNodeCountUpdated', (params) => {
      const nid = Number(params.nodeId);
      const cnt = Number(params.childNodeCount ?? 0);
      if (nid) {
        setRoot((prev) => (prev ? updateChildNodeCount(prev, nid, cnt) : prev));
      }
    });
    const offShadowPush = client.on('DOM.shadowRootPushed', (params) => {
      const hostId = Number(params.hostId);
      const sr = params.root as DOMNode | undefined;
      if (hostId && sr) {
        setRoot((prev) => (prev ? pushShadowRoot(prev, hostId, sr) : prev));
      }
    });
    const offShadowPop = client.on('DOM.shadowRootPopped', (params) => {
      const hostId = Number(params.hostId);
      const rootId = Number(params.rootId);
      if (hostId && rootId) {
        setRoot((prev) => (prev ? popShadowRoot(prev, hostId, rootId) : prev));
      }
    });
    const offAttrMod = client.on('DOM.attributeModified', (params) => {
      setRoot((prev) =>
        prev
          ? updateNodeAttrs(prev, Number(params.nodeId), String(params.name), String(params.value))
          : prev,
      );
    });
    const offAttrRem = client.on('DOM.attributeRemoved', (params) => {
      const nid = Number(params.nodeId);
      const attrName = String(params.name);
      if (attrName === 'style') {
        hiddenOriginalsRef.current.delete(nid);
        setHiddenIds((prev) => {
          if (!prev.has(nid)) return prev;
          const next = new Set(prev);
          next.delete(nid);
          return next;
        });
      }
      setRoot((prev) => (prev ? updateNodeAttrs(prev, nid, attrName, null) : prev));
    });
    const offNodeRem = client.on('DOM.childNodeRemoved', (params) => {
      setRoot((prev) => (prev ? removeNodeFromTree(prev, Number(params.nodeId)) : prev));
    });
    const offDocUpd = client.on('DOM.documentUpdated', () => {
      void fetchDocument();
    });
    const offInspectorInspect = client.on('Inspector.inspect', (params) => {
      const obj = params.object as { objectId?: string; subtype?: string } | undefined;
      if (obj?.objectId && (!obj.subtype || obj.subtype === 'node')) {
        void revealByObjectId(obj.objectId);
      }
    });
    const offDomInspect = client.on('DOM.inspect', (params) => {
      const nid = Number(params.nodeId || 0);
      if (nid > 0) void revealNode(nid);
    });
    const offInspectReq = client.on('DOM.inspectNodeRequested', (params) => {
      const nid = Number(params.nodeId || 0);
      if (nid > 0) {
        void revealNode(nid);
        return;
      }
      const backendId = Number(params.backendNodeId || 0);
      if (backendId > 0) {
        void client
          .call<{ nodeIds?: number[] }>('DOM.pushNodesByBackendIdsToFrontend', {
            backendNodeIds: [backendId],
          })
          .then((res) => {
            const resolved = Number(res.nodeIds?.[0] || 0);
            if (resolved > 0) void revealNode(resolved);
          })
          .catch(() => {});
      }
    });

    return () => {
      mountedRef.current = false;
      offSetChildren();
      offChildIns();
      offChildCnt();
      offShadowPush();
      offShadowPop();
      offAttrMod();
      offAttrRem();
      offNodeRem();
      offDocUpd();
      offInspectorInspect();
      offDomInspect();
      offInspectReq();
      void client.call('DOM.hideHighlight', {}).catch(() => {});
    };
  }, [client]);

  useEffect(() => {
    if (revealRequest?.nodeId) {
      void revealNode(revealRequest.nodeId);
    }
  }, [revealRequest?.seq]);

  useEffect(() => {
    if (!root || pendingRevealId === null) return;
    const path = findAncestorPath(root, pendingRevealId);
    if (!path) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (const ancId of path.slice(0, -1)) {
        next.add(ancId);
      }
      return next;
    });
    setRevealedId(pendingRevealId);
    highlightNode(pendingRevealId);
    setPendingRevealId(null);
  }, [root, pendingRevealId]);

  useEffect(() => {
    if (revealedId === null) return;
    let raf1 = 0;
    let raf2 = 0;
    const timer = window.setTimeout(() => setRevealedId(null), 1400);
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const container = domTreeRef.current;
        if (!container) return;
        const row = container.querySelector<HTMLElement>(`.dom-row[data-node-id="${revealedId}"]`);
        row?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
      });
    });
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [revealedId]);

  const toggleExpand = async (node: DOMNode) => {
    const next = new Set(expanded);
    if (next.has(node.nodeId)) {
      next.delete(node.nodeId);
      setExpanded(next);
      return;
    }
    next.add(node.nodeId);
    setExpanded(next);
    if ((node.childNodeCount ?? 0) > 0 && (!node.children || node.children.length === 0)) {
      await client.call('DOM.requestChildNodes', { nodeId: node.nodeId, depth: 1 }).catch(() => {});
    }
  };

  const highlightNode = (nodeId: number) => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      void client
        .call('DOM.highlightNode', {
          nodeId,
          highlightConfig: {
            showInfo: true,
            contentColor: { r: 111, g: 168, b: 220, a: 0.66 },
            paddingColor: { r: 147, g: 196, b: 125, a: 0.55 },
            borderColor: { r: 255, g: 229, b: 153, a: 0.66 },
            marginColor: { r: 246, g: 178, b: 107, a: 0.66 },
          },
        })
        .catch(() => {});
    }, 60);
  };

  const clearHighlight = () => {
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    void client.call('DOM.hideHighlight', {}).catch(() => {});
  };

  const commitAttrEdit = async () => {
    if (!attrEdit) return;
    const { nodeId, name, value } = attrEdit;
    setAttrEdit(null);
    try {
      await client.call('DOM.setAttributeValue', { nodeId, name, value });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleHideNode = async (nodeId: number) => {
    const node = findNodeById(root, nodeId);
    if (!node || node.nodeType !== 1) return;
    setError(null);
    const currentStyle = getAttrValue(node, 'style');
    const currentlyHidden = isNodeHidden(node, hiddenIds);
    try {
      if (currentlyHidden) {
        const restored =
          currentStyle && HIDE_MARKER_TEST_RE.test(currentStyle)
            ? buildRestoredStyle(currentStyle)
            : (hiddenOriginalsRef.current.get(nodeId) ?? null);
        if (restored) {
          await client.call('DOM.setAttributeValue', { nodeId, name: 'style', value: restored });
        } else {
          await client.call('DOM.removeAttribute', { nodeId, name: 'style' });
        }
        hiddenOriginalsRef.current.delete(nodeId);
        setHiddenIds((prev) => {
          if (!prev.has(nodeId)) return prev;
          const next = new Set(prev);
          next.delete(nodeId);
          return next;
        });
      } else {
        hiddenOriginalsRef.current.set(nodeId, currentStyle);
        const nextStyle = buildHiddenStyle(currentStyle);
        await client.call('DOM.setAttributeValue', { nodeId, name: 'style', value: nextStyle });
        setHiddenIds((prev) => {
          const next = new Set(prev);
          next.add(nodeId);
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const deleteNode = async (nodeId: number) => {
    setError(null);
    if (selectedId === nodeId) setSelectedId(null);
    hiddenOriginalsRef.current.delete(nodeId);
    setHiddenIds((prev) => {
      if (!prev.has(nodeId)) return prev;
      const next = new Set(prev);
      next.delete(nodeId);
      return next;
    });
    try {
      await client.call('DOM.removeNode', { nodeId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const openContextMenu = (nodeId: number, clientX: number, clientY: number) => {
    const menuW = 200;
    const menuH = 128;
    const x = Math.max(8, Math.min(clientX, window.innerWidth - menuW - 8));
    const y = Math.max(8, Math.min(clientY, window.innerHeight - menuH - 8));
    setContextMenu({ nodeId, x, y });
  };

  useEffect(() => {
    if (!contextMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const onResize = () => setContextMenu(null);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [contextMenu]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (selectedId === null || attrEdit) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== 'h' && e.key !== 'H') return;
      if (splitRef.current?.offsetParent === null) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      void toggleHideNode(selectedId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId, attrEdit, root, hiddenIds, client]);

  const matchesFilter = (node: DOMNode, q: string): boolean => {
    if (!q) return true;
    const text = [
      node.nodeName,
      node.nodeValue || '',
      ...(node.attributes || []),
    ]
      .join(' ')
      .toLowerCase();
    if (text.includes(q)) return true;
    return getChildList(node).some((c) => matchesFilter(c, q));
  };

  const renderNode = (node: DOMNode, depth: number) => {
    const q = filter.trim().toLowerCase();
    if (q && !matchesFilter(node, q)) return null;

    const isText = node.nodeType === 3;
    const isElement = node.nodeType === 1;
    const isShadowRoot = node.nodeType === 11;
    const isHidden = isElement && isNodeHidden(node, hiddenIds);
    const childList = getChildList(node);
    const hasChildren = (node.childNodeCount ?? 0) > 0 || childList.length > 0;
    const isOpen = expanded.has(node.nodeId) || Boolean(q);
    const attrs: [string, string][] = [];
    for (let i = 0; i < (node.attributes?.length || 0); i += 2) {
      attrs.push([node.attributes![i], node.attributes![i + 1]]);
    }

    return (
      <div key={node.nodeId}>
        <div
          data-node-id={node.nodeId}
          className={`dom-row ${selectedId === node.nodeId ? 'selected' : ''} ${isHidden ? 'hidden-node' : ''} ${revealedId === node.nodeId ? 'just-revealed' : ''}`}
          style={{ paddingLeft: depth * 14 + 6 }}
          onClick={() => setSelectedId(node.nodeId)}
          onContextMenu={(e) => {
            if (!isElement) return;
            e.preventDefault();
            e.stopPropagation();
            setSelectedId(node.nodeId);
            openContextMenu(node.nodeId, e.clientX, e.clientY);
          }}
          onMouseEnter={() => isElement && highlightNode(node.nodeId)}
        >
          <span
            className="dom-toggle"
            onClick={(e) => {
              e.stopPropagation();
              if (hasChildren) void toggleExpand(node);
            }}
          >
            {hasChildren ? (isOpen ? '▾' : '▸') : ''}
          </span>

          {isText ? (
            <span className="dom-text">{JSON.stringify(node.nodeValue || '')}</span>
          ) : isShadowRoot ? (
            <span className="tag">#shadow-root</span>
          ) : (
            <span>
              <span className="tag">&lt;{(node.localName || node.nodeName).toLowerCase()}</span>
              {attrs.map(([k, v]) => (
                <span
                  key={k}
                  onDblClick={(e) => {
                    e.stopPropagation();
                    setAttrEdit({ nodeId: node.nodeId, name: k, value: v });
                  }}
                  title={t('elements.dblClickEditAttrTitle')}
                >
                  {' '}
                  <span className="attr-name">{k}</span>=
                  {attrEdit?.nodeId === node.nodeId && attrEdit.name === k ? (
                    <input
                      className="prop-edit"
                      value={attrEdit.value}
                      autoFocus
                      onInput={(e) =>
                        setAttrEdit({ ...attrEdit, value: (e.target as HTMLInputElement).value })
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitAttrEdit();
                        if (e.key === 'Escape') setAttrEdit(null);
                      }}
                      onBlur={() => void commitAttrEdit()}
                    />
                  ) : (
                    <span className="attr-val">"{v}"</span>
                  )}
                </span>
              ))}
              <span className="tag">&gt;</span>
              {isHidden && <span className="dom-hidden-badge">{t('elements.hiddenBadge')}</span>}
            </span>
          )}
        </div>

        {isOpen && childList.map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="subbar">
        <input
          className="input-sm"
          style={{ width: 220 }}
          placeholder={t('elements.filterPlaceholder')}
          value={filter}
          onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
        />
        <button className="btn btn-sm" onClick={() => void fetchDocument()}>
          {t('elements.refreshDom')}
        </button>
        {selectedId && (
          <button
            className="btn btn-sm btn-danger"
            onClick={() => void deleteNode(selectedId)}
          >
            {t('elements.deleteSelected')}
          </button>
        )}
      </div>

      {error && <div className="banner banner-err">{error}</div>}

      <div className="split-h" ref={splitRef}>
        <div
          ref={domTreeRef}
          className="split-left dom-tree"
          onMouseLeave={clearHighlight}
          onScroll={() => setContextMenu(null)}
        >
          {root ? renderNode(root, 0) : <div className="empty-state">{t('elements.loadingDom')}</div>}
        </div>
        <SplitResizer
          side="right"
          size={stylesPane.width}
          min={240}
          max={900}
          containerRef={splitRef}
          minSiblingWidth={220}
          onChange={stylesPane.setWidth}
          onCommit={stylesPane.commitWidth}
          onReset={stylesPane.resetWidth}
          ariaLabel={t('elements.stylesResizerAria')}
        />
        <div
          className="split-right"
          style={{ width: `${stylesPane.width}px`, maxWidth: 'calc(100% - 200px)' }}
        >
          <StylesPanel client={client} selectedNodeId={selectedId} />
        </div>
      </div>

      {(() => {
        if (!contextMenu) return null;
        const menuNode = findNodeById(root, contextMenu.nodeId);
        if (!menuNode || menuNode.nodeType !== 1) return null;
        const menuHidden = isNodeHidden(menuNode, hiddenIds);
        const menuHasChildren =
          (menuNode.childNodeCount ?? 0) > 0 || getChildList(menuNode).length > 0;
        const menuOpen = expanded.has(menuNode.nodeId) || Boolean(filter.trim());
        return (
          <div
            ref={menuRef}
            className="context-menu"
            role="menu"
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              className="context-menu-item"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                void toggleHideNode(menuNode.nodeId);
              }}
            >
              <span>{menuHidden ? t('elements.showElement') : t('elements.hideElement')}</span>
              <span className="context-menu-kbd">H</span>
            </button>
            {menuHasChildren && (
              <button
                className="context-menu-item"
                role="menuitem"
                onClick={() => {
                  setContextMenu(null);
                  void toggleExpand(menuNode);
                }}
              >
                <span>{menuOpen ? t('elements.collapseChildren') : t('elements.expandChildren')}</span>
              </button>
            )}
            <div className="context-menu-sep" />
            <button
              className="context-menu-item danger"
              role="menuitem"
              onClick={() => {
                setContextMenu(null);
                void deleteNode(menuNode.nodeId);
              }}
            >
              <span>{t('elements.deleteElement')}</span>
            </button>
          </div>
        );
      })()}
    </div>
  );
}
