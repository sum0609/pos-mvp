import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { currency } from '../utils/helpers';

const addonNames = addons => (Array.isArray(addons) ? addons : []).map(addon => addon.name).filter(Boolean);

function TablePagination({ page, pageSize, total, onPageChange, onPageSizeChange }) {
  const pages=Math.max(1,Math.ceil(total/pageSize));
  const safePage=Math.min(page,pages);
  const start=total ? (safePage-1)*pageSize+1 : 0;
  const end=Math.min(safePage*pageSize,total);
  return <div className="table-pagination"><span>{start}–{end} of {total}</span><div className="pagination-actions"><label>Rows<select value={pageSize} onChange={event=>onPageSizeChange(Number(event.target.value))}><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option></select></label><button onClick={()=>onPageChange(1)} disabled={safePage===1}>«</button><button onClick={()=>onPageChange(safePage-1)} disabled={safePage===1}>‹</button><strong>Page {safePage} of {pages}</strong><button onClick={()=>onPageChange(safePage+1)} disabled={safePage===pages}>›</button><button onClick={()=>onPageChange(pages)} disabled={safePage===pages}>»</button></div></div>;
}

export default function CancelledOrdersScreen({ range, staffFilter = 'all', stageFilter = 'all', onStaffOptionsChange, onSummaryChange, refreshSignal = 0 }) {
  const [data,setData]=useState({orders:[],items:[],summary:{}});
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [itemPage,setItemPage]=useState(1);
  const [itemPageSize,setItemPageSize]=useState(10);
  const [orderPage,setOrderPage]=useState(1);
  const [orderPageSize,setOrderPageSize]=useState(10);
  const [auditView,setAuditView]=useState('items');

  const load=async()=>{try{setLoading(true);setError('');setData(await api.getCancellationAudit(range.start,range.end));}catch(error){setError(error.message);}finally{setLoading(false);}};
  useEffect(()=>{load();},[range.start,range.end,refreshSignal]);
  const staffOptions=useMemo(()=>[...new Set([...data.items.map(item=>item.staff_name),...data.orders.map(order=>order.staff_name)].filter(Boolean))].sort(),[data]);
  useEffect(()=>{onStaffOptionsChange?.(staffOptions);},[staffOptions,onStaffOptionsChange]);
  const filteredItems=useMemo(()=>data.items.filter(item=>(staffFilter==='all'||item.staff_name===staffFilter)&&(stageFilter==='all'||(stageFilter==='sent'?item.was_sent:!item.was_sent))),[data.items,staffFilter,stageFilter]);
  const filteredOrders=useMemo(()=>data.orders.filter(order=>staffFilter==='all'||order.staff_name===staffFilter),[data.orders,staffFilter]);
  const filteredSummary=useMemo(()=>({cancelled_orders:filteredOrders.length,cancelled_items:filteredItems.reduce((sum,item)=>sum+Number(item.qty),0),order_value_cents:filteredOrders.reduce((sum,order)=>sum+Number(order.cancelled_value_cents||order.grand_total_cents||0),0),item_value_cents:filteredItems.reduce((sum,item)=>sum+Number(item.void_value_cents||item.qty*item.unit_price_cents||0),0)}),[filteredItems,filteredOrders]);
  useEffect(()=>{onSummaryChange?.(filteredSummary);},[filteredSummary,onSummaryChange]);
  const pagedItems=useMemo(()=>filteredItems.slice((itemPage-1)*itemPageSize,itemPage*itemPageSize),[filteredItems,itemPage,itemPageSize]);
  const pagedOrders=useMemo(()=>filteredOrders.slice((orderPage-1)*orderPageSize,orderPage*orderPageSize),[filteredOrders,orderPage,orderPageSize]);
  useEffect(()=>setItemPage(1),[range.start,range.end,staffFilter,stageFilter,itemPageSize,filteredItems.length]);
  useEffect(()=>setOrderPage(1),[range.start,range.end,staffFilter,orderPageSize,filteredOrders.length]);

  return <div className="cancelled-report">
    <div className="report-tabs cancellation-subtabs">
      <button className={auditView==='items'?'active':''} onClick={()=>setAuditView('items')}>Cancelled Items ({filteredItems.length})</button>
      <button className={auditView==='orders'?'active':''} onClick={()=>setAuditView('orders')}>Whole Cancelled Orders ({filteredOrders.length})</button>
    </div>
    {error&&<div className="report-error"><strong>Unable to load cancellation report</strong><span>{error}</span></div>}
    {loading?<div className="card empty-state">Loading cancellation report…</div>:<>
      {auditView==='items'&&<section className="card cancelled-table-card"><div className="report-section-title"><p className="muted">Includes pre-send corrections and items cancelled after production was notified.</p><span>{filteredItems.length} records</span></div><TablePagination page={itemPage} pageSize={itemPageSize} total={filteredItems.length} onPageChange={setItemPage} onPageSizeChange={setItemPageSize}/><div className="report-table-wrap"><table className="report-table"><thead><tr><th>Time</th><th>Order</th><th>Item & Add-ons</th><th>Qty</th><th>Reason</th><th>Staff</th><th>Stage</th><th>Value</th></tr></thead><tbody>{pagedItems.map(item=>{const addons=addonNames(item.addons);return <tr key={item.id}><td>{new Date(item.voided_at).toLocaleString()}</td><td>#{item.order_no}</td><td><strong>{item.product_name}</strong>{addons.length>0&&<div className="audit-addons">+ {addons.join(', ')}</div>}</td><td>{item.qty}</td><td>{item.reason}{item.void_reason_note&&item.void_reason_note!==item.reason&&<div className="muted">{item.void_reason_note}</div>}</td><td>{item.staff_name}</td><td><span className={`status-badge ${item.was_sent?'sent':'presend'}`}>{item.was_sent?'After send':'Pre-send'}</span></td><td className="text-danger">-{currency(item.void_value_cents||item.qty*item.unit_price_cents)}</td></tr>;})}</tbody></table>{!filteredItems.length&&<div className="empty-state">No cancelled items match these filters.</div>}</div><TablePagination page={itemPage} pageSize={itemPageSize} total={filteredItems.length} onPageChange={setItemPage} onPageSizeChange={setItemPageSize}/></section>}
      {auditView==='orders'&&<section className="card cancelled-table-card"><div className="report-section-title"><p className="muted">Orders abandoned or cancelled before payment.</p><span>{filteredOrders.length} records</span></div><TablePagination page={orderPage} pageSize={orderPageSize} total={filteredOrders.length} onPageChange={setOrderPage} onPageSizeChange={setOrderPageSize}/><div className="report-table-wrap"><table className="report-table"><thead><tr><th>Cancelled</th><th>Order</th><th>Items & Add-ons</th><th>Reason</th><th>Staff</th><th>Details</th><th>Value</th></tr></thead><tbody>{pagedOrders.map(order=><tr key={order.id}><td>{new Date(order.cancelled_at||order.created_at).toLocaleString()}</td><td><strong>#{order.order_no}</strong></td><td><div className="audit-order-items">{order.items.map((item,index)=>{const addons=addonNames(item.addons);return <div key={`${item.product_name}-${index}`}><strong>{item.qty}× {item.product_name}</strong>{addons.length>0&&<small>+ {addons.join(', ')}</small>}</div>;})}</div></td><td>{order.reason}</td><td>{order.staff_name}</td><td className="muted">{order.cancel_reason_note||'—'}</td><td className="text-danger">-{currency(order.cancelled_value_cents||order.grand_total_cents||0)}</td></tr>)}</tbody></table>{!filteredOrders.length&&<div className="empty-state">No whole-order cancellations match these filters.</div>}</div><TablePagination page={orderPage} pageSize={orderPageSize} total={filteredOrders.length} onPageChange={setOrderPage} onPageSizeChange={setOrderPageSize}/></section>}
    </>}
  </div>;
}
