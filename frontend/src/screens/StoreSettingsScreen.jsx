import { useEffect, useState } from 'react';
import { api } from '../api';

export default function StoreSettingsScreen() {
  const [form,setForm]=useState(null);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{api.getStoreSettings().then(setForm).catch(err=>setError(err.message));},[]);
  async function save(event){event.preventDefault();setError('');setMessage('');try{setForm(await api.updateStoreSettings(form));setMessage('Receipt and printer settings saved.');}catch(err){setError(err.message);}}
  if(!form)return <div className="card">{error||'Loading settings…'}</div>;
  return <div className="card setup-single-panel">
    <p className="muted">These details appear on customer bills and receipts. Printer IDs must match the category routing values.</p>
    <form className="form" onSubmit={save}>
      <input className="input" placeholder="Business name" value={form.business_name} onChange={e=>setForm({...form,business_name:e.target.value})} required />
      <textarea className="input" placeholder="Address" value={form.address} onChange={e=>setForm({...form,address:e.target.value})} />
      <input className="input" placeholder="Phone" value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})} />
      <input className="input" placeholder="VAT number" value={form.vat_number} onChange={e=>setForm({...form,vat_number:e.target.value})} />
      <div className="split-grid" style={{gridTemplateColumns:'1fr 1fr'}}>
        <label>Kitchen printer ID<input className="input" type="number" value={form.kitchen_printer_id} onChange={e=>setForm({...form,kitchen_printer_id:Number(e.target.value)})} /></label>
        <label>Front printer ID<input className="input" type="number" value={form.front_printer_id} onChange={e=>setForm({...form,front_printer_id:Number(e.target.value)})} /></label>
      </div>
      {error&&<div className="error">{error}</div>}{message&&<div className="success">{message}</div>}
      <button className="btn primary">Save Settings</button>
    </form>
  </div>;
}
