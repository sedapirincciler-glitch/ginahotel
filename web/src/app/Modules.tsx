/** "Modüllerim": the hotel picks its modules (ADR-014). Owners and consultants switch; everyone sees what is on. */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { ApiError } from '../api.js';
import { Chip, Empty } from './ui.js';

export interface ModuleRow { key: string; status: 'available' | 'soon'; requires: string[]; required_by: string[]; enabled: boolean }

/** Which page belongs to which module; pages not listed are core */
export const PAGE_MODULE: Record<string, string> = {
  calendar: 'pms', reservations: 'pms', housekeeping: 'tasks', tasks: 'tasks', checkin: 'self_checkin', phone: 'self_checkin', inbox: 'guest_chat', reviews: 'reviews',
  performance: 'budget', budget: 'budget', pnl: 'budget', expenses: 'budget', revenue: 'revenue', channel: 'distribution', booking: 'distribution', website: 'website|distribution',
};

const GROUPS: { key: string; modules: string[] }[] = [
  { key: 'finance', modules: ['budget', 'revenue'] },
  { key: 'operations', modules: ['pms', 'self_checkin', 'tasks'] },
  { key: 'sales', modules: ['distribution', 'website'] },
  { key: 'guest', modules: ['guest_chat', 'voice', 'reviews'] },
];

export function ModulesPage(props: { canManage: boolean; onChanged: (m: ModuleRow[]) => void }) {
  const { api, hotelId, t, toast, fail } = useApp();
  const [mods, setMods] = useState<ModuleRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/modules`).then((d) => setMods(d.modules)).catch(fail); }, [hotelId]);
  if (!mods) return <section className="page"><Empty>{t('common.loading')}</Empty></section>;
  const name = (k: string) => t(`mod.${k}.name`);
  const list = (ks: string[]) => ks.map(name).join(', ');
  const on = mods.filter((m) => m.enabled).length;

  const toggle = async (m: ModuleRow) => {
    setBusy(m.key);
    try {
      const d = await api('PUT', `/v1/hotels/${hotelId}/modules/${m.key}`, { enabled: !m.enabled });
      setMods(d.modules); props.onChanged(d.modules);
      toast(t(m.enabled ? 'mod.turnedOff' : 'mod.turnedOn', { name: name(m.key) }));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'module_requires') toast(t('mod.needFirst', { list: list((e.params as any).missing ?? []) }), 'err');
      else if (e instanceof ApiError && e.code === 'module_required_by') toast(t('mod.usedBy', { list: list((e.params as any).dependents ?? []) }), 'err');
      else fail(e);
    } finally { setBusy(null); }
  };

  return (
    <section className="page">
      <header className="page-head"><h1>{t('mod.title')}</h1><Chip tone="blue">{t('mod.count', { n: on })}</Chip></header>
      <p className="lead">{t('mod.lead')}</p>
      {GROUPS.map((g) => (
        <div key={g.key} className="mod-group">
          <h2>{t(`mod.g.${g.key}`)}</h2>
          <div className="mod-grid">
            {g.modules.map((k) => mods.find((m) => m.key === k)).filter(Boolean).map((m) => m!).map((m) => (
              <article key={m.key} className={'card mod' + (m.enabled ? ' on' : '') + (m.status === 'soon' ? ' soon' : '')}>
                <div className="mod-head">
                  <b>{name(m.key)}</b>
                  {m.status === 'soon' ? <Chip tone="slate">{t('mod.soon')}</Chip> : m.enabled ? <Chip tone="green">{t('mod.on')}</Chip> : <Chip tone="slate">{t('mod.off')}</Chip>}
                </div>
                <p>{t(`mod.${m.key}.desc`)}</p>
                {m.requires.length > 0 && <p className="muted small">{t('mod.requires', { list: list(m.requires) })}</p>}
                {m.status === 'available' && props.canManage && (() => {
                  const missing = m.enabled ? [] : m.requires.filter((r) => !mods.find((x) => x.key === r)?.enabled);
                  return missing.length ? <p className="muted small">{t('mod.needFirst', { list: list(missing) })}</p> : (
                  <button className={m.enabled ? '' : 'primary'} disabled={busy === m.key} onClick={() => toggle(m)}>
                    {t(m.enabled ? 'mod.turnOff' : 'mod.turnOn')}
                  </button>);
                })()}
              </article>
            ))}
          </div>
        </div>
      ))}
      <p className="muted small">{t('mod.core')}</p>
    </section>
  );
}
