import { useState, useEffect, useMemo } from 'react';
import { api } from '../api';
import { currency } from '../utils/helpers';
import CancelledOrdersScreen from './CancelledOrdersScreen';

const localDate = date => {
  const offset = date.getTimezoneOffset();
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 10);
};

const selectedRange = (dateValue, mode) => {
  if (mode === 'date') return { start: dateValue, end: dateValue };
  const chosen = new Date(`${dateValue}T12:00:00`);
  const day = chosen.getDay() || 7;
  const monday = new Date(chosen);
  monday.setDate(chosen.getDate() - day + 1);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  return { start: localDate(monday), end: localDate(sunday) };
};

export default function ReportsScreen() {
  const [selectedDate, setSelectedDate] = useState(() => localDate(new Date()));
  const [dateMode, setDateMode] = useState('date');
  const [staffFilter, setStaffFilter] = useState('all');
  const [stageFilter, setStageFilter] = useState('all');
  const [cancellationStaff, setCancellationStaff] = useState([]);
  const [cancellationSummary, setCancellationSummary] = useState({ cancelled_orders: 0, cancelled_items: 0, order_value_cents: 0, item_value_cents: 0 });
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [data, setData] = useState({ summary: [], detailed: [], reconciliation: {}, cancellations: [], voids: [] });
  const [view, setView] = useState('summary'); // 'summary' or 'detailed'
  const dateRange = useMemo(() => selectedRange(selectedDate, dateMode), [selectedDate, dateMode]);
  const cancellationView = view === 'cancellations';

  useEffect(() => {
    fetchReport();
  }, [dateRange.start, dateRange.end, refreshSignal]);

  async function fetchReport() {
    const res = await api.getSalesReport(dateRange.start, dateRange.end);
    setData(res);
  }

  const grandTotal = Number(data.reconciliation?.total_sales_cents || 0);

  return (
    <div className="reports-container card">
      <div className="cancellation-date-bar card report-common-filters">
        <div className="audit-filter-grid">
          <label>Period<select value={dateMode} onChange={event => setDateMode(event.target.value)}><option value="date">Specific Date</option><option value="week">Whole Week (Monday–Sunday)</option></select></label>
          <label>{dateMode === 'week' ? 'Any date within week' : 'Date'}<input type="date" value={selectedDate} onChange={event => setSelectedDate(event.target.value)} /></label>
          <label>Staff<select value={staffFilter} onChange={event => setStaffFilter(event.target.value)} disabled={!cancellationView} title={!cancellationView ? 'Staff filtering applies to cancellation reports' : undefined}><option value="all">All staff</option>{cancellationStaff.map(staff => <option key={staff} value={staff}>{staff}</option>)}</select></label>
          <label>Stage<select value={stageFilter} onChange={event => setStageFilter(event.target.value)} disabled={!cancellationView} title={!cancellationView ? 'Stage filtering applies to cancellation reports' : undefined}><option value="all">All stages</option><option value="presend">Pre-send</option><option value="sent">After send</option></select></label>
        </div>
        <div className="report-filter-actions">
          <div className="selected-period">Showing <strong>{dateRange.start}</strong>{dateRange.start !== dateRange.end && <> to <strong>{dateRange.end}</strong></>}</div>
          <button className="btn" onClick={() => setRefreshSignal(value => value + 1)}>Refresh</button>
        </div>
      </div>

      <div className="report-tabs">
        <button className={view === 'summary' ? 'active' : ''} onClick={() => setView('summary')}>Sales Summary</button>
        <button className={view === 'detailed' ? 'active' : ''} onClick={() => setView('detailed')}>Product Sales</button>
        <button className={view === 'cancellations' ? 'active' : ''} onClick={() => setView('cancellations')}>Cancellations & Voids</button>
      </div>

      <div className="report-kpis report-summary-slot" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(150px,1fr))',gap:'10px',marginBottom:'16px'}}>
        {cancellationView ? <>
          <div className="card"><span className="muted">Cancelled orders</span><strong>{cancellationSummary.cancelled_orders}</strong></div>
          <div className="card"><span className="muted">Cancelled item quantity</span><strong>{cancellationSummary.cancelled_items}</strong></div>
          <div className="card"><span className="muted">Order cancellation value</span><strong>{currency(cancellationSummary.order_value_cents)}</strong></div>
          <div className="card"><span className="muted">Item void value</span><strong>{currency(cancellationSummary.item_value_cents)}</strong></div>
        </> : <>
          <div className="card"><span className="muted">Paid orders</span><strong>{data.reconciliation?.paid_orders || 0}</strong></div>
          <div className="card"><span className="muted">Total sales</span><strong>{currency(data.reconciliation?.total_sales_cents || 0)}</strong></div>
          <div className="card"><span className="muted">Net before VAT</span><strong>{currency(data.reconciliation?.net_sales_before_vat_cents || 0)}</strong></div>
          <div className="card"><span className="muted">VAT liability</span><strong>{currency(data.reconciliation?.vat_liability_cents || 0)}</strong></div>
          <div className="card"><span className="muted">Collected</span><strong>{currency(data.reconciliation?.collected_cents || 0)}</strong></div>
          <div className="card"><span className="muted">Cancelled</span><strong>{data.reconciliation?.cancelled_orders || 0} · {currency(data.reconciliation?.cancelled_value_cents || 0)}</strong></div>
        </>}
      </div>

      {view === 'summary' ? (
        <div className="report-table-wrap">
          <table className="report-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Orders</th>
                <th>Discounts</th>
                <th>Deposits Used</th>
                <th>Subtotal</th>
                <th>VAT</th>
                <th>Gross Total</th>
                <th>Money Collected</th>
                <th>Tips</th>
              </tr>
            </thead>
            <tbody>
              {data.summary.map((row, i) => (
                <tr key={i}>
                  <td>{row.payment_method?.toUpperCase()}</td>
                  <td>{row.order_count}</td>
                  <td className="text-danger">-{currency(row.total_discounts)}</td>
                  <td className="text-info">{currency(row.total_deposits)}</td>
                  <td>{currency(row.total_subtotal)}</td>
                  <td>{currency(row.total_vat)}</td>
                  <td><strong>{currency(row.total_order_value)}</strong></td>
                  <td><strong>{currency(row.total_collected)}</strong></td>
                  <td>{currency(row.total_tips)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="report-footer">
            Total Revenue: {currency(grandTotal)}
          </div>
          <p className="muted">Refunds are not included because the refund workflow has not been implemented yet.</p>
        </div>
      ) : view === 'detailed' ? (
        <div className="report-table-wrap">
          <table className="report-table">
            <thead>
              <tr>
                <th>Product Name</th>
                <th>Qty Sold</th>
                <th>Unit Price</th>
                <th>Total Discount</th>
                <th>Total Revenue</th>
              </tr>
            </thead>
            <tbody>
              {data.detailed.map((item, i) => (
                <tr key={i}>
                  <td>{item.product_name}</td>
                  <td>{item.total_qty}</td>
                  <td>{currency(item.unit_price_cents)}</td>
                  <td className="text-danger">
                    {item.total_discount_given > 0 ? `-${currency(item.total_discount_given)}` : '-'}
                  </td>
                  <td>{currency(item.total_revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <CancelledOrdersScreen range={dateRange} staffFilter={staffFilter} stageFilter={stageFilter} onStaffOptionsChange={setCancellationStaff} onSummaryChange={setCancellationSummary} refreshSignal={refreshSignal} />}
    </div>
  );
}
