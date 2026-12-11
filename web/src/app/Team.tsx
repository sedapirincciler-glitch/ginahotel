/**
 * Hotel team (ADR-006): who has access, with which role; invite someone; remove a member.
 * Until an email provider is chosen (ADR-010, Plan A Postmark / Plan B Resend), the invitation link is shown here to be sent by hand.
 */
import React, { useEffect, useState } from 'react';
import { useApp } from './ctx.js';
import { Chip, Empty, Field } from './ui.js';

export function Team() {
  const { api, hotelId, t, version, changed, toast, fail } = useApp();
  const [rows, setRows] = useState<any[] | null>(null);
  const [f, setF] = useState({ name: '', email: '', role: 'staff' });
  const [link, setLink] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => { api('GET', `/v1/hotels/${hotelId}/members`).then((d) => setRows(d.members)).catch(fail); }, [version]);

  return (
    <section className="page">
      <header className="page-head"><h1>{t('team.title')}</h1></header>
      <p className="lead">{t('team.intro')}</p>
      {!rows ? <Empty>{t('common.loading')}</Empty> : (
        <table className="list stack">
          <thead><tr><th>{t('common.name')}</th><th>{t('common.email')}</th><th>{t('team.role')}</th><th>{t('common.status')}</th><th /></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.user_id}>
                <td><b>{m.name}</b></td>
                <td>{m.email}</td>
                <td>{t(`role.${m.role}`)}</td>
                <td>{!m.activated ? <Chip tone="amber">{t('team.invited')}</Chip> : m.mfa_enabled ? <Chip tone="green">{t('team.active')}</Chip> : <Chip tone="amber">{t('team.no2fa')}</Chip>}</td>
                <td className="num">
                  {removing === m.user_id ? (
                    <>
                      <button className="danger" onClick={async () => { try { await api('DELETE', `/v1/hotels/${hotelId}/members/${m.user_id}`); setRemoving(null); changed(); } catch (e) { fail(e); } }}>{t('team.removeConfirm')}</button>
                      <button onClick={() => setRemoving(null)}>{t('common.cancel')}</button>
                    </>
                  ) : <button className="link" onClick={() => setRemoving(m.user_id)}>{t('team.remove')}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <form className="bulk" onSubmit={async (e) => {
        e.preventDefault();
        try {
          const r = await api('POST', `/v1/hotels/${hotelId}/members`, f);
          setLink(r.invite_token ? `${location.origin}/#invite=${r.invite_token}` : null);
          toast(r.email_queued ? t('team.emailedToast', { email: f.email }) : r.invite_token ? t('team.invitedToast') : t('team.addedToast'));
          setF({ name: '', email: '', role: 'staff' }); changed();
        } catch (err) { fail(err); }
      }}>
        <h2>{t('team.invite')}</h2>
        <div className="form-grid">
          <Field label={t('common.name')}><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label={t('common.email')}><input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label={t('team.role')} hint={t(`role.${f.role}.hint`)}>
            <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              {['staff', 'consultant', 'owner'].map((r) => <option key={r} value={r}>{t(`role.${r}`)}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-actions"><button className="primary" type="submit">{t('team.send')}</button></div>
      </form>

      {link && (
        <div className="bulk invite-link">
          <h2>{t('team.linkTitle')}</h2>
          <p className="note">{t('team.linkHint')}</p>
          <code className="url">{link}</code>
          <div className="form-actions wrap">
            <button className="primary" onClick={async () => { try { await navigator.clipboard.writeText(link); toast(t('auth.copied')); } catch { /* clipboard refused */ } }}>{t('auth.copy')}</button>
            <button onClick={() => setLink(null)}>{t('common.close')}</button>
          </div>
        </div>
      )}
    </section>
  );
}
