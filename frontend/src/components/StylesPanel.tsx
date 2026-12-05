import { useEffect, useState } from 'preact/hooks';
import { useTranslation } from 'react-i18next';
import { WIPClient } from '../lib/rpc';
import { CSSProperty, CSSStyle, RuleMatch } from '../lib/types';

interface StylesPanelProps {
  client: WIPClient;
  selectedNodeId: number | null;
}

interface ComputedProp {
  name: string;
  value: string;
}

function buildUpdatedCssText(
  props: CSSProperty[],
  targetIdx: number,
  nextName: string,
  nextValue: string,
  toggled?: boolean,
): string {
  const parts: string[] = [];
  props.forEach((p, idx) => {
    const name = idx === targetIdx ? nextName.trim() : p.name;
    const val = idx === targetIdx ? nextValue.trim() : p.value;
    if (!name) return;
    const isDisabled = idx === targetIdx && toggled !== undefined ? toggled : p.status === 'disabled';
    if (isDisabled) {
      parts.push(`/* ${name}: ${val}; */`);
    } else {
      parts.push(`${name}: ${val};`);
    }
  });
  return parts.join(' ');
}

export function StylesPanel({ client, selectedNodeId }: StylesPanelProps) {
  const { t } = useTranslation();
  const [subTab, setSubTab] = useState<'styles' | 'computed'>('styles');
  const [inlineStyle, setInlineStyle] = useState<CSSStyle | null>(null);
  const [matchedRules, setMatchedRules] = useState<RuleMatch[]>([]);
  const [computed, setComputed] = useState<ComputedProp[]>([]);
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<{
    key: string;
    name: string;
    value: string;
  } | null>(null);
  const [newProp, setNewProp] = useState({ styleKey: '', name: '', value: '' });
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadStyles = async () => {
    if (!selectedNodeId) {
      setInlineStyle(null);
      setMatchedRules([]);
      setComputed([]);
      return;
    }
    setErrMsg(null);
    try {
      await client.ensureDomain('CSS');
      const [inlineRes, matchedRes, compRes] = await Promise.all([
        client.call<{ inlineStyle?: CSSStyle }>('CSS.getInlineStylesForNode', {
          nodeId: selectedNodeId,
        }),
        client.call<{ matchedCSSRules?: RuleMatch[] }>('CSS.getMatchedStylesForNode', {
          nodeId: selectedNodeId,
        }),
        client.call<{ computedStyle?: ComputedProp[] }>('CSS.getComputedStyleForNode', {
          nodeId: selectedNodeId,
        }),
      ]);
      setInlineStyle(inlineRes.inlineStyle || null);
      setMatchedRules(matchedRes.matchedCSSRules || []);
      setComputed(compRes.computedStyle || []);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadStyles();
    if (!selectedNodeId) return;
    const onAttrChange = (params: Record<string, unknown>) => {
      if (Number(params.nodeId) === selectedNodeId && String(params.name) === 'style') {
        void loadStyles();
      }
    };
    const offMod = client.on('DOM.attributeModified', onAttrChange);
    const offRem = client.on('DOM.attributeRemoved', onAttrChange);
    return () => {
      offMod();
      offRem();
    };
  }, [selectedNodeId, client]);

  const applyStyleText = async (style: CSSStyle, nextText: string, isInline: boolean) => {
    if (!selectedNodeId) return;
    setErrMsg(null);
    try {
      if (style.styleId) {
        await client.call('CSS.setStyleText', {
          styleId: style.styleId,
          text: nextText,
        });
      } else if (isInline) {
        await client.call('DOM.setAttributeValue', {
          nodeId: selectedNodeId,
          name: 'style',
          value: nextText,
        });
      }
      await loadStyles();
    } catch (err) {
      if (isInline) {
        try {
          await client.call('DOM.setAttributeValue', {
            nodeId: selectedNodeId,
            name: 'style',
            value: nextText,
          });
          await loadStyles();
          return;
        } catch (fallbackErr) {
          setErrMsg(fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr));
          return;
        }
      }
      setErrMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const renderStyleBlock = (title: string, style: CSSStyle | null, isInline: boolean, blockKey: string) => {
    if (!style) return null;
    const props = style.cssProperties || [];
    return (
      <div className="style-section" key={blockKey}>
        <div className="style-rule-head">
          <span className="style-selector">{title}</span>
          <button
            className="btn btn-sm"
            onClick={() => setNewProp({ styleKey: blockKey, name: '', value: '' })}
            title={t('styles.addPropTitle')}
          >
            {t('styles.addProp')}
          </button>
        </div>

        {props.map((p, idx) => {
          const rowKey = `${blockKey}:${idx}`;
          const isDisabled = p.status === 'disabled';
          const isEditing = editing?.key === rowKey;
          return (
            <div className={`style-prop ${isDisabled ? 'disabled' : ''}`} key={rowKey}>
              <input
                type="checkbox"
                checked={!isDisabled}
                onChange={() => {
                  const nextText = buildUpdatedCssText(props, idx, p.name, p.value, !isDisabled);
                  void applyStyleText(style, nextText, isInline);
                }}
              />
              {isEditing ? (
                <span>
                  <input
                    className="prop-edit"
                    value={editing.name}
                    style={{ width: 95 }}
                    onInput={(e) =>
                      setEditing({ ...editing, name: (e.target as HTMLInputElement).value })
                    }
                  />
                  :{' '}
                  <input
                    className="prop-edit"
                    value={editing.value}
                    style={{ width: 130 }}
                    autoFocus
                    onInput={(e) =>
                      setEditing({ ...editing, value: (e.target as HTMLInputElement).value })
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const nextText = buildUpdatedCssText(
                          props,
                          idx,
                          editing.name,
                          editing.value,
                        );
                        setEditing(null);
                        void applyStyleText(style, nextText, isInline);
                      } else if (e.key === 'Escape') {
                        setEditing(null);
                      }
                    }}
                  />
                </span>
              ) : (
                <span
                  onDblClick={() => setEditing({ key: rowKey, name: p.name, value: p.value })}
                  title={t('styles.dblClickEditPropTitle')}
                >
                  <span className="prop-name">{p.name}</span>:{' '}
                  <span className="prop-val">{p.value}</span>;
                </span>
              )}
            </div>
          );
        })}

        {newProp.styleKey === blockKey && (
          <div className="style-prop">
            <input
              className="prop-edit"
              placeholder={t('styles.propNamePlaceholder')}
              style={{ width: 95 }}
              value={newProp.name}
              autoFocus
              onInput={(e) => setNewProp({ ...newProp, name: (e.target as HTMLInputElement).value })}
            />
            :{' '}
            <input
              className="prop-edit"
              placeholder={t('styles.propValuePlaceholder')}
              style={{ width: 120 }}
              value={newProp.value}
              onInput={(e) =>
                setNewProp({ ...newProp, value: (e.target as HTMLInputElement).value })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newProp.name.trim()) {
                  const base = (style.cssText || '').trim();
                  const prefix = base && !base.endsWith(';') ? `${base}; ` : base ? `${base} ` : '';
                  const nextText = `${prefix}${newProp.name.trim()}: ${newProp.value.trim()};`;
                  setNewProp({ styleKey: '', name: '', value: '' });
                  void applyStyleText(style, nextText, isInline);
                } else if (e.key === 'Escape') {
                  setNewProp({ styleKey: '', name: '', value: '' });
                }
              }}
            />
          </div>
        )}
      </div>
    );
  };

  const getComputedVal = (name: string) =>
    computed.find((c) => c.name === name)?.value?.replace('px', '') || '0';

  if (!selectedNodeId) {
    return <div className="empty-state">{t('styles.selectNodePrompt')}</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="subbar">
        <button
          className={`btn btn-sm ${subTab === 'styles' ? 'btn-accent' : ''}`}
          onClick={() => setSubTab('styles')}
        >
          {t('styles.tabStyles')}
        </button>
        <button
          className={`btn btn-sm ${subTab === 'computed' ? 'btn-accent' : ''}`}
          onClick={() => setSubTab('computed')}
        >
          {t('styles.tabComputed')}
        </button>
        {subTab === 'computed' && (
          <input
            className="input-sm"
            placeholder={t('styles.filterComputedPlaceholder')}
            value={filter}
            onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
          />
        )}
        <button className="btn btn-sm" onClick={() => void loadStyles()}>
          {t('styles.refreshStyles')}
        </button>
      </div>

      {errMsg && <div className="banner banner-err">{errMsg}</div>}

      <div style={{ flex: 1, overflow: 'auto' }}>
        {subTab === 'styles' ? (
          <>
            {renderStyleBlock('element.style', inlineStyle, true, 'inline')}
            {matchedRules
              .slice()
              .reverse()
              .map((m, i) =>
                renderStyleBlock(
                  `${m.rule.selectorList?.text || '*'} (${m.rule.origin})`,
                  m.rule.style,
                  false,
                  `rule-${i}`,
                ),
              )}
          </>
        ) : (
          <div>
            <div className="box-model">
              <div className="bm-box bm-margin">
                margin ({getComputedVal('margin-top')} / {getComputedVal('margin-right')} /{' '}
                {getComputedVal('margin-bottom')} / {getComputedVal('margin-left')})
                <div className="bm-box bm-border">
                  border ({getComputedVal('border-top-width')})
                  <div className="bm-box bm-padding">
                    padding ({getComputedVal('padding-top')} / {getComputedVal('padding-right')} /{' '}
                    {getComputedVal('padding-bottom')} / {getComputedVal('padding-left')})
                    <div className="bm-content">
                      {getComputedVal('width')} × {getComputedVal('height')}
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <table className="tbl">
              <thead>
                <tr>
                  <th>{t('styles.colProperty')}</th>
                  <th>{t('styles.colValue')}</th>
                </tr>
              </thead>
              <tbody>
                {computed
                  .filter(
                    (c) =>
                      !filter.trim() ||
                      c.name.toLowerCase().includes(filter.toLowerCase()) ||
                      c.value.toLowerCase().includes(filter.toLowerCase()),
                  )
                  .map((c) => (
                    <tr key={c.name}>
                      <td className="prop-name">{c.name}</td>
                      <td>{c.value}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
