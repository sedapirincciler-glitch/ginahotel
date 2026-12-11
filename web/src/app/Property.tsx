/** "Tesisim" (ADR-016): the hotel's information in one place, with what is still missing. */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Field } from './ui.js';

type L = { tr?: string; en?: string };

export function PropertyPage(props: { canEdit: boolean }) {
  const { api, hotelId, t, toast, fail, version } = useApp();
  const [d, setD] = useState<any>(null);
  const [f, setF] = useState<any>(null);
  const [lang, setLang] = useState<'tr' | 'en'>('tr');
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/property`).then((x) => { setD(x); setF(x.profile); }).catch(fail); }, [version]);
  if (!d || !f) return <section className="page"><Empty>{t('common.loading')}</Empty></section>;
  const ro = !props.canEdit;
  const set = (k: string, v: unknown) => setF({ ...f, [k]: v });
  const setL = (k: string, v: string) => setF({ ...f, [k]: { ...(f[k] ?? {}), [lang]: v } });
  const save = async (keys: string[]) => {
    const body: Record<string, unknown> = {};
    for (const k of keys) body[k] = typeof f[k] === 'string' && f[k] === '' && !['wifi_password'].includes(k) ? null : f[k];
    if (body.latitude != null) body.latitude = Number(body.latitude);
    if (body.longitude != null) body.longitude = Number(body.longitude);
    try { const x = await api('PUT', `/v1/hotels/${hotelId}/property`, body); setD(x); setF(x.profile); toast(t('pr.saved')); } catch (e) { fail(e); }
  };
  const L = (k: string, rows = 3, max = 2000) => (
    <textarea rows={rows} maxLength={max} readOnly={ro} value={(f[k] as L)?.[lang] ?? ''} placeholder={lang === 'en' && (f[k] as L)?.tr ? (f[k] as L).tr : ''} onChange={(e) => setL(k, e.target.value)} />
  );
  const T = (k: string, extra: Record<string, unknown> = {}) => <input readOnly={ro} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value)} {...extra} />;
  const Time = (k: string) => <input type="time" readOnly={ro} value={f[k] ?? ''} onChange={(e) => set(k, e.target.value || null)} />;
  const Yes = (k: string) => <label className="check"><input type="checkbox" disabled={ro} checked={!!f[k]} onChange={(e) => set(k, e.target.checked)} /> {t(`pr.r.${k}`)}</label>;
  const Save = ({ keys }: { keys: string[] }) => ro ? null : <div className="toolbar end"><button className="primary" onClick={() => save(keys)}>{t('common.save')}</button></div>;
  const toggleAmenity = (a: string) => set('amenities', f.amenities.includes(a) ? f.amenities.filter((x: string) => x !== a) : [...f.amenities, a]);

  return (
    <section className="page">
      <header className="page-head">
        <h1>{t('pr.title')}</h1>
        <div className="seg" role="group" aria-label={t('pr.lang')}>
          {(['tr', 'en'] as const).map((l) => <button key={l} className={lang === l ? 'on' : ''} aria-pressed={lang === l} onClick={() => setLang(l)}>{t(`pr.lang.${l}`)}</button>)}
        </div>
      </header>
      <p className="lead">{t('pr.lead')}</p>
      <div className="card pr-score">
        <div><b>{t('pr.score', { n: d.score })}</b><div className="bar"><i style={{ width: `${d.score}%` }} /></div></div>
        {d.missing.length ? <p className="muted small">{t('pr.missing')}: {d.missing.map((m: string) => t(`pr.m.${m}`)).join(' · ')}</p> : <p className="small">{t('pr.complete')}</p>}
      </div>

      <div className="pr-grid">
        <fieldset className="card">
          <legend>{t('pr.s.general')}</legend>
          <Field label={t('pr.description')}>{L('description', 4, 3000)}</Field>
          <div className="form-grid">
            <Field label={t('pr.address')}>{T('address')}</Field>
            <Field label={t('pr.city')}>{T('city')}</Field>
            <Field label={t('pr.lat')}>{T('latitude', { inputMode: 'decimal' })}</Field>
            <Field label={t('pr.lng')}>{T('longitude', { inputMode: 'decimal' })}</Field>
            <Field label={t('pr.phone')}>{T('phone')}</Field>
            <Field label={t('pr.email')}>{T('email', { type: 'email' })}</Field>
            <Field label={t('pr.website')}>{T('website')}</Field>
          </div>
          <Field label={t('pr.directions')}>{L('directions')}</Field>
          <Save keys={['description', 'address', 'city', 'latitude', 'longitude', 'phone', 'email', 'website', 'directions']} />
        </fieldset>

        <fieldset className="card">
          <legend>{t('pr.s.times')}</legend>
          <div className="form-grid">
            <Field label={t('pr.checkIn')}>{Time('check_in_from')}</Field>
            <Field label={t('pr.checkOut')}>{Time('check_out_until')}</Field>
            <Field label={t('pr.breakfastFrom')}>{Time('breakfast_from')}</Field>
            <Field label={t('pr.breakfastUntil')}>{Time('breakfast_until')}</Field>
            <Field label={t('pr.quietFrom')}>{Time('quiet_from')}</Field>
            <Field label={t('pr.quietUntil')}>{Time('quiet_until')}</Field>
          </div>
          <p className="muted small">{t('pr.timesHint')}</p>
          <Save keys={['check_in_from', 'check_out_until', 'breakfast_from', 'breakfast_until', 'quiet_from', 'quiet_until']} />
        </fieldset>

        <fieldset className="card">
          <legend>{t('pr.s.rules')}</legend>
          <div className="pr-checks">
            {Yes('children_allowed')}
            {f.children_allowed && <Field label={t('pr.childAge')}><input type="number" min={0} max={17} readOnly={ro} value={f.child_min_age ?? ''} onChange={(e) => set('child_min_age', e.target.value === '' ? null : Number(e.target.value))} /></Field>}
            {Yes('pets_allowed')}{Yes('smoking_allowed')}{Yes('events_allowed')}
          </div>
          <Field label={t('pr.extraRules')}>{L('extra_rules')}</Field>
          <Save keys={['children_allowed', 'child_min_age', 'pets_allowed', 'smoking_allowed', 'events_allowed', 'extra_rules']} />
        </fieldset>

        <fieldset className="card">
          <legend>{t('pr.s.amenities')}</legend>
          <div className="chips-pick">
            {d.amenity_keys.hotel.map((a: string) => <button key={a} disabled={ro} className={f.amenities.includes(a) ? 'on' : ''} aria-pressed={f.amenities.includes(a)} onClick={() => toggleAmenity(a)}>{t(`am.${a}`)}</button>)}
          </div>
          <Save keys={['amenities']} />
        </fieldset>

        <fieldset className="card">
          <legend>{t('pr.s.stay')}</legend>
          <div className="form-grid">
            <Field label={t('pr.wifiName')}>{T('wifi_name')}</Field>
            <Field label={t('pr.wifiPassword')}>{T('wifi_password')}</Field>
          </div>
          <p className="muted small">{t('pr.wifiHint')}</p>
          <Field label={t('pr.houseManual')}>{L('house_manual', 6, 6000)}</Field>
          <p className="muted small">{t('pr.manualHint')}</p>
          <Save keys={['wifi_name', 'wifi_password', 'house_manual']} />
        </fieldset>

        <fieldset className="card">
          <legend>{t('pr.s.policies')}</legend>
          <Field label={t('pr.cancellation')}>{L('cancellation_policy', 4)}</Field>
          <p className="muted small">{t('pr.cancellationHint')}</p>
          <Save keys={['cancellation_policy']} />
        </fieldset>
      </div>

      <h2 className="pr-h2">{t('pr.s.rooms')}</h2>
      <div className="mod-grid">{d.room_types.map((r: any) => <RoomTypeCard key={r.id} rt={r} keys={d.amenity_keys.room} lang={lang} ro={ro} onSaved={(x) => { setD(x); }} />)}</div>
      <p className="muted small">{t('pr.photosLater')}</p>
    </section>
  );
}

function RoomTypeCard({ rt, keys, lang, ro, onSaved }: { rt: any; keys: string[]; lang: 'tr' | 'en'; ro: boolean; onSaved: (d: any) => void }) {
  const { api, hotelId, t, toast, fail } = useApp();
  const [f, setF] = useState({ size_m2: rt.size_m2 ?? '', beds: rt.beds ?? '', view: rt.view ?? '', amenities: rt.amenities as string[], description: rt.description ?? {} });
  const save = async () => {
    try {
      onSaved(await api('PUT', `/v1/hotels/${hotelId}/property/room-types/${rt.id}`, { size_m2: f.size_m2 === '' ? null : Number(f.size_m2), beds: f.beds || null, view: f.view || null, amenities: f.amenities, description: f.description }));
      toast(t('pr.saved'));
    } catch (e) { fail(e); }
  };
  const ready = rt.size_m2 && rt.beds && rt.amenities.length;
  return (
    <article className="card mod">
      <div className="mod-head"><b>{rt.name} <span className="muted">· {rt.code}</span></b>{ready ? <Chip tone="green">{t('pr.ready')}</Chip> : <Chip tone="amber">{t('pr.incomplete')}</Chip>}</div>
      <p className="muted small">{t('pr.rtCap', { a: rt.adult_capacity, c: rt.child_capacity, n: rt.rooms })}</p>
      <div className="form-grid">
        <Field label={t('pr.size')}><input type="number" min={5} readOnly={ro} value={f.size_m2} onChange={(e) => setF({ ...f, size_m2: e.target.value })} /></Field>
        <Field label={t('pr.beds')}><input readOnly={ro} value={f.beds} onChange={(e) => setF({ ...f, beds: e.target.value })} /></Field>
        <Field label={t('pr.view')}><input readOnly={ro} value={f.view} onChange={(e) => setF({ ...f, view: e.target.value })} /></Field>
      </div>
      <Field label={t('pr.rtDescription')}><textarea rows={2} readOnly={ro} value={f.description[lang] ?? ''} onChange={(e) => setF({ ...f, description: { ...f.description, [lang]: e.target.value } })} /></Field>
      <div className="chips-pick small">
        {keys.map((a) => <button key={a} disabled={ro} className={f.amenities.includes(a) ? 'on' : ''} aria-pressed={f.amenities.includes(a)} onClick={() => setF({ ...f, amenities: f.amenities.includes(a) ? f.amenities.filter((x) => x !== a) : [...f.amenities, a] })}>{t(`am.${a}`)}</button>)}
      </div>
      {!ro && <button className="primary" onClick={save}>{t('common.save')}</button>}
    </article>
  );
}
