import { createContext, useContext, useRef, useState } from 'react';

const DialogContext = createContext(null);

export function DialogProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const [inputValue, setInputValue] = useState('');
  const resolver = useRef(null);

  const open = (config) => new Promise(resolve => {
    resolver.current = resolve;
    setInputValue(String(config.defaultValue ?? ''));
    setDialog(config);
  });

  const finish = (result) => {
    const resolve = resolver.current;
    resolver.current = null;
    setDialog(null);
    resolve?.(result);
  };

  const notify = (message, options = {}) => open({ type: 'notice', title: options.title || 'Notice', message, tone: options.tone || 'info', confirmLabel: options.confirmLabel || 'OK' });
  const confirm = (message, options = {}) => open({ type: 'confirm', title: options.title || 'Please confirm', message, tone: options.tone || 'warning', confirmLabel: options.confirmLabel || 'Confirm', cancelLabel: options.cancelLabel || 'Cancel' });
  const prompt = (message, options = {}) => open({ type: 'prompt', title: options.title || 'Enter details', message, inputLabel: options.inputLabel, inputType: options.inputType || 'text', defaultValue: options.defaultValue ?? '', confirmLabel: options.confirmLabel || 'Continue', cancelLabel: options.cancelLabel || 'Cancel' });

  return (
    <DialogContext.Provider value={{ notify, confirm, prompt }}>
      {children}
      {dialog && (
        <div className="modal-overlay app-dialog-overlay" onMouseDown={() => dialog.type !== 'notice' && finish(dialog.type === 'confirm' ? false : null)}>
          <div className={`app-dialog ${dialog.tone || 'info'}`} role="dialog" aria-modal="true" aria-labelledby="app-dialog-title" onMouseDown={event => event.stopPropagation()}>
            <div className="app-dialog-heading">
              <div className="app-dialog-mark" aria-hidden="true">{dialog.tone === 'danger' ? '!' : dialog.type === 'confirm' ? '?' : 'i'}</div>
              <h2 id="app-dialog-title">{dialog.title}</h2>
            </div>
            <p>{dialog.message}</p>
            {dialog.type === 'prompt' && (
              <label className="app-dialog-input">
                {dialog.inputLabel && <span>{dialog.inputLabel}</span>}
                <input autoFocus className="input" type={dialog.inputType} value={inputValue} onChange={event => setInputValue(event.target.value)} onKeyDown={event => event.key === 'Enter' && finish(inputValue)} />
              </label>
            )}
            <div className="app-dialog-actions">
              {dialog.type !== 'notice' && <button type="button" className="btn" onClick={() => finish(dialog.type === 'confirm' ? false : null)}>{dialog.cancelLabel}</button>}
              <button type="button" className={`btn app-dialog-confirm ${dialog.tone === 'danger' ? 'danger' : ''}`} onClick={() => finish(dialog.type === 'prompt' ? inputValue : true)}>{dialog.confirmLabel}</button>
            </div>
          </div>
        </div>
      )}
    </DialogContext.Provider>
  );
}

export function useDialog() {
  const value = useContext(DialogContext);
  if (!value) throw new Error('useDialog must be used inside DialogProvider');
  return value;
}
