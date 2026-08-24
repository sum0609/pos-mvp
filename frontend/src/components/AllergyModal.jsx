import { useMemo, useState } from 'react';

const ALLERGENS = ['Celery','Cereals containing gluten','Crustaceans','Eggs','Fish','Lupin','Milk','Molluscs','Mustard','Nuts','Peanuts','Sesame','Soya','Sulphites','Other'];

export default function AllergyModal({ value, cart, onCancel, onSave, sendAfterSave = false }) {
  const [status,setStatus]=useState(value?.status === 'declared' ? 'declared' : value?.status === 'none' ? 'none' : '');
  const [allergens,setAllergens]=useState(value?.allergens || []);
  const [appliesToAll,setAppliesToAll]=useState(Boolean(value?.applies_to_all));
  const [affectedItemIds,setAffectedItemIds]=useState(value?.affected_item_ids || []);
  const [guest,setGuest]=useState(value?.guest || '');
  const [instructions,setInstructions]=useState(value?.instructions || '');
  const [error,setError]=useState('');
  const uniqueItems=useMemo(()=>cart || [],[cart]);

  const toggle=(list,setList,id)=>setList(list.includes(id)?list.filter(value=>value!==id):[...list,id]);
  const submit=()=>{
    if(!status)return setError('Confirm whether the customer declared an allergy or intolerance.');
    if(status==='declared'&&!allergens.length)return setError('Select at least one allergy or intolerance.');
    if(status==='declared'&&!appliesToAll&&!affectedItemIds.length)return setError('Select affected items or mark the entire order.');
    onSave(status==='none'?{status:'none',allergens:[],affected_item_ids:[],applies_to_all:false,guest:'',instructions:''}:{status,allergens,affected_item_ids:appliesToAll?[]:affectedItemIds,applies_to_all:appliesToAll,guest,instructions});
  };

  return <div className="modal-overlay allergy-overlay" role="presentation" onMouseDown={onCancel}>
    <div className="allergy-dialog" role="dialog" aria-modal="true" aria-labelledby="allergy-title" onMouseDown={event=>event.stopPropagation()}>
      <div className="allergy-dialog-heading"><span aria-hidden="true">!</span><div><h2 id="allergy-title">Customer allergy check</h2><p>Ask: “Does anyone have a food allergy, intolerance, or coeliac requirement?”</p></div></div>
      <div className="allergy-choice-row">
        <button type="button" className={status==='none'?'selected safe':''} onClick={()=>{setStatus('none');setError('');}}>No allergies declared</button>
        <button type="button" className={status==='declared'?'selected danger':''} onClick={()=>{setStatus('declared');setError('');}}>Yes — record details</button>
      </div>
      {status==='declared'&&<>
        <label className="allergy-field">Guest / seat (optional)<input className="input" value={guest} onChange={event=>setGuest(event.target.value)} placeholder="e.g. Guest 2" /></label>
        <fieldset className="allergy-fieldset"><legend>Allergy or intolerance</legend><div className="allergen-grid">{ALLERGENS.map(name=><label key={name}><input type="checkbox" checked={allergens.includes(name)} onChange={()=>toggle(allergens,setAllergens,name)} />{name}</label>)}</div></fieldset>
        <fieldset className="allergy-fieldset"><legend>Affected items</legend><label className="allergy-entire-order"><input type="checkbox" checked={appliesToAll} onChange={event=>setAppliesToAll(event.target.checked)} />Entire order</label>{!appliesToAll&&<div className="allergy-item-list">{uniqueItems.map(item=><label key={item.cart_item_id}><input type="checkbox" checked={affectedItemIds.includes(item.cart_item_id)} onChange={()=>toggle(affectedItemIds,setAffectedItemIds,item.cart_item_id)} /><span>{item.qty}× {item.product_name}</span></label>)}</div>}</fieldset>
        <label className="allergy-field">Kitchen instructions<textarea className="input" rows="3" value={instructions} onChange={event=>setInstructions(event.target.value)} placeholder="Record the customer’s requirement; the kitchen must confirm what can be prepared safely." /></label>
      </>}
      {error&&<div className="error">{error}</div>}
      <div className="allergy-dialog-actions"><button type="button" className="btn" onClick={onCancel}>Cancel</button><button type="button" className={`btn ${status==='declared'?'danger':'primary'}`} onClick={submit}>{sendAfterSave?'Save and continue':'Save allergy check'}</button></div>
      <p className="allergy-safety-note">This record communicates the customer’s declaration. It does not confirm that a dish is allergen-free.</p>
    </div>
  </div>;
}
