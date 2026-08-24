import { useState, useEffect } from 'react';

export default function AddonModal({ modalData, onClose, onConfirm, currency }) {
  const { product, categories } = modalData;
//   const [selections, setSelections] = useState([]);

  const [selections, setSelections] = useState(modalData.existingSelections || []);

  useEffect(() => {
    setSelections(modalData.existingSelections || []);
  }, [modalData]);

  const toggleAddon = (category, item) => {
    const isAlreadySelected = selections.find(s => s.id === item.id);
    if (category.selection_type === 'single') {
        if (isAlreadySelected) {
        // If already selected, remove it (allow none)
        setSelections(prev => prev.filter(a => a.id !== item.id));
        } else {
            // Remove others from same category, add new
            setSelections(prev => [
                ...prev.filter(a => a.category_id !== category.id),
                item
            ]);
        }
    } else {
      // Toggle checkbox style
      setSelections(prev => 
        isAlreadySelected
          ? prev.filter(a => a.id !== item.id) 
          : [...prev, item]
      );
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal-content addon-selection">
        <h2>Customize {product.name}</h2>
        <div className="addon-body">
          {categories.map(cat => (
            <div key={cat.id} className="addon-group">
              <h4>{cat.name} <small>({cat.selection_type})</small></h4>
              <div className="addon-grid">
                {cat.items.map(item => (
                  <button 
                    type="button"
                    key={item.id}
                    className={`addon-item-btn ${selections.find(s => s.id === item.id) ? 'active' : ''}`}
                    onClick={() => toggleAddon(cat, item)}
                  >
                    <span>{item.name}</span>
                    <small>+{currency(item.price_cents)}</small>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" onClick={() => onConfirm(product, selections)}>
            {modalData.isEditing ? 'Update Item' : 'Add to Order'}
          </button>
        </div>
      </div>
    </div>
  );
}
