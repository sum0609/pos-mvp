import { useEffect, useState } from 'react';
import { api } from '../api';

export default function CancellationModal({ scope, title, description, onCancel, onConfirm, busy = false }) {
  const [reasons, setReasons] = useState([]);
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const selected = reasons.find(reason => reason.id === reasonId);

  useEffect(() => {
    api.getCancellationReasons(scope).then(setReasons).catch(error => setError(error.message));
  }, [scope]);

  const submit = () => {
    if (!reasonId) return setError('Select a cancellation reason.');
    if (selected?.requires_note && !note.trim()) return setError('Enter additional details for this reason.');
    setError('');
    onConfirm({ reason_id: reasonId, note: note.trim() });
  };

  return <div className="modal-overlay cancellation-overlay" onMouseDown={() => !busy && onCancel()}>
    <div className="cancellation-dialog" role="dialog" aria-modal="true" onMouseDown={event => event.stopPropagation()}>
      <div className="cancellation-heading"><span className="cancellation-mark">!</span><h2>{title}</h2></div>
      <p>{description}</p>
      <label className="muted">Reason</label>
      <div className="cancellation-reason-list">
        {reasons.map(reason => <button type="button" key={reason.id} className={reasonId === reason.id ? 'selected' : ''} onClick={() => setReasonId(reason.id)} disabled={busy}>
          <span>{reason.name}</span>{reason.requires_manager && <small>Manager</small>}
        </button>)}
      </div>
      {selected?.requires_note && <textarea className="input" rows="3" placeholder="Additional details" value={note} onChange={event => setNote(event.target.value)} />}
      {error && <div className="error">{error}</div>}
      <div className="cancellation-actions"><button type="button" className="btn" onClick={onCancel} disabled={busy}>Keep order</button><button type="button" className="btn danger" onClick={submit} disabled={busy}>{busy ? 'Cancelling…' : 'Confirm cancellation'}</button></div>
    </div>
  </div>;
}
