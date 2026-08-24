import { useEffect, useState } from 'react';
import { api } from '../api';
import { useDialog } from '../components/DialogProvider';

const emptyForm = { id: null, name: '', applies_to: 'both', requires_note: false, requires_manager: false, is_active: true, sort_order: 0 };

export default function CancellationReasonsScreen() {
  const [reasons, setReasons] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true);
  const dialog = useDialog();
  const load = async () => { try { setLoading(true); setReasons(await api.getCancellationReasons(null, true)); } catch (error) { await dialog.notify(error.message, { title: 'Unable to load reasons', tone: 'danger' }); } finally { setLoading(false); } };
  useEffect(() => { load(); }, []);
  const edit = reason => setForm({ ...reason, requires_note: Boolean(reason.requires_note), requires_manager: Boolean(reason.requires_manager), is_active: Boolean(reason.is_active) });
  const save = async event => { event.preventDefault(); try { form.id ? await api.updateCancellationReason(form.id, form) : await api.createCancellationReason(form); setForm(emptyForm); await load(); } catch (error) { await dialog.notify(error.message, { title: 'Unable to save reason', tone: 'danger' }); } };

  return <div className="settings-split cancellation-settings">
    <section className="card settings-panel">
      <h2>{form.id ? 'Edit Cancellation Reason' : 'Add New Cancellation Reason'}</h2>
      <p className="muted settings-intro">Create reusable options staff can select instead of typing cancellation explanations.</p>
      <form className="form settings-form" onSubmit={save}>
        <label>Reason Name</label><input className="input" required placeholder="e.g. Customer changed mind" value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} />
        <div className="settings-form-row"><div><label>Applies To</label><select className="input" value={form.applies_to} onChange={event => setForm({ ...form, applies_to: event.target.value })}><option value="both">Items and whole orders</option><option value="item">Items only</option><option value="order">Whole orders only</option></select></div><div><label>Sort Order</label><input type="number" className="input" value={form.sort_order} onChange={event => setForm({ ...form, sort_order: Number(event.target.value) })} /></div></div>
        <label>Status</label><select className="input" value={form.is_active ? 'active' : 'inactive'} onChange={event => setForm({ ...form, is_active: event.target.value === 'active' })}><option value="active">Active (available to staff)</option><option value="inactive">Inactive (hidden)</option></select>
        <div className="reason-policy-grid"><label className="policy-card"><input type="checkbox" checked={form.requires_note} onChange={event => setForm({ ...form, requires_note: event.target.checked })} /><span><strong>Require details</strong><small>Staff must add a note after selecting this reason.</small></span></label><label className="policy-card"><input type="checkbox" checked={form.requires_manager} onChange={event => setForm({ ...form, requires_manager: event.target.checked })} /><span><strong>Manager approval</strong><small>Only managers can use this cancellation reason.</small></span></label></div>
        <div className="settings-form-actions"><button className="btn primary" type="submit">{form.id ? 'Update Reason' : 'Create Reason'}</button>{form.id && <button className="btn" type="button" onClick={() => setForm(emptyForm)}>Cancel Edit</button>}</div>
      </form>
    </section>
    <section className="card settings-panel">
      <div className="settings-list-header"><p className="muted">{reasons.length} configured reasons</p></div>
      <div className="settings-list">{loading && <div className="empty-state">Loading reasons…</div>}{!loading && reasons.map(reason => <div className={`settings-list-row ${form.id === reason.id ? 'editing' : ''}`} key={reason.id}><div className="reason-status-bar" data-active={reason.is_active} /><div className="settings-list-copy"><strong>{reason.name}</strong><span>{reason.is_active ? 'Active' : 'Inactive'} · {reason.applies_to === 'both' ? 'Items & orders' : reason.applies_to === 'item' ? 'Items only' : 'Orders only'} · Order: {reason.sort_order}</span><small>{reason.requires_note ? 'Details required' : 'No details required'} · {reason.requires_manager ? 'Manager approval' : 'Staff allowed'}</small></div><button type="button" className="btn edit-btn" onClick={() => edit(reason)}>Edit</button></div>)}</div>
    </section>
  </div>;
}
