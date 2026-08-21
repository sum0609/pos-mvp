import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';

const emptyForm = { id: null, staff_id: '', pin: '', role: 'staff', status: 'active' };

function generatePin() {
  const values = new Uint32Array(1);
  crypto.getRandomValues(values);
  return String(1000 + (values[0] % 9000));
}

export default function StaffScreen() {
  const [users, setUsers] = useState([]);
  const [directory, setDirectory] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function load() {
    const [accessUsers, employees] = await Promise.all([api.getUsers(), api.getStaffDirectory()]);
    setUsers(accessUsers);
    setDirectory(employees);
  }

  useEffect(() => { load().catch(err => setError(err.message)); }, []);

  const assignedStaffIds = useMemo(
    () => new Set(users.filter(user => user.id !== form.id && user.staff_id).map(user => Number(user.staff_id))),
    [users, form.id]
  );

  function edit(user) {
    setError('');
    setMessage('');
    setForm({ ...user, staff_id: user.staff_id || '', pin: '' });
  }

  async function save(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    try {
      if (form.id) await api.updateUser(form.id, form);
      else await api.createUser(form);
      setMessage(form.id ? 'POS access updated.' : 'POS access granted.');
      setForm(emptyForm);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="split-grid">
      <div className="card">
        <h3>{form.id ? 'Edit POS Access' : 'Grant POS Access'}</h3>
        <p className="muted">Employee details come from the staff tracker. This screen controls only till access.</p>
        <form className="form" onSubmit={save}>
          <label>
            Employee
            <select className="input" value={form.staff_id || ''} onChange={event => setForm({ ...form, staff_id: event.target.value ? Number(event.target.value) : '' })} required={!form.id}>
              <option value="">{form.id ? 'Legacy account — select employee to link' : 'Select employee'}</option>
              {directory.map(person => (
                <option key={person.id} value={person.id} disabled={assignedStaffIds.has(Number(person.id))}>
                  {person.name} · {person.department}{assignedStaffIds.has(Number(person.id)) ? ' · already assigned' : ''}
                </option>
              ))}
            </select>
          </label>

          <label>
            POS role
            <select className="input" value={form.role} onChange={event => setForm({ ...form, role: event.target.value })}>
              <option value="staff">Staff</option>
              <option value="manager">Manager</option>
            </select>
          </label>

          <label>
            {form.id ? 'New PIN (optional)' : 'PIN'}
            <div style={{ display: 'flex', gap: '8px' }}>
              <input className="input" placeholder={form.id ? 'Leave blank to keep current PIN' : '4–8 digits'} type="password" inputMode="numeric" minLength={4} maxLength={8} value={form.pin || ''} onChange={event => setForm({ ...form, pin: event.target.value.replace(/\D/g, '') })} required={!form.id} />
              <button className="btn" type="button" onClick={() => setForm({ ...form, pin: generatePin() })}>Generate</button>
            </div>
          </label>

          <label>
            Access status
            <select className="input" value={form.status} onChange={event => setForm({ ...form, status: event.target.value })}>
              <option value="active">Active</option>
              <option value="inactive">Suspended</option>
            </select>
          </label>

          {error && <div className="error">{error}</div>}
          {message && <div className="success">{message}</div>}
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn primary">{form.id ? 'Update Access' : 'Grant Access'}</button>
            {form.id && <button className="btn" type="button" onClick={() => setForm(emptyForm)}>Cancel</button>}
          </div>
        </form>
      </div>

      <div className="card">
        <h3>POS Users</h3>
        <div className="simple-list">
          {users.map(user => (
            <div key={user.id} className="held-row" onClick={() => edit(user)} style={{ cursor: 'pointer' }}>
              <div>
                <strong>{user.staff_name || `${user.first_name} ${user.last_name}`}</strong>
                <div className="muted">
                  {user.role} · {user.staff_name ? user.staff_department : 'legacy account — not linked'}
                </div>
              </div>
              <span>{user.staff_active === 0 ? 'employee inactive' : user.status}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
