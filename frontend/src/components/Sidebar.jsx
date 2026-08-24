import React, { useState } from 'react';

const SETUP_SCREENS = [
  'menus', 'categories', 'products', 'addon_categories', 'addon_list',
  'product_addon_map', 'tables', 'staff', 'store_settings', 'cancellation_reasons'
];

export default function Sidebar({ screen, setScreen, user }) {
  const [setupOpen, setSetupOpen] = useState(() => SETUP_SCREENS.includes(screen));

  const NavButton = ({ id, label }) => (
    <button 
      className={`side-btn ${screen === id ? 'active' : ''}`} 
      onClick={() => setScreen(id)}
    >
      {label}
    </button>
  );

  return (
  <aside className="sidebar">
    <h2 className="sidebar-brand">Merienda</h2>

    <NavButton id="pos" label="POS" />

    {user?.role === 'manager' && <>
      <NavButton id="reports" label="Reports" />

      <button
        className={`side-btn setup-toggle ${SETUP_SCREENS.includes(screen) ? 'active-parent' : ''}`}
        onClick={() => setSetupOpen(open => !open)}
        aria-expanded={setupOpen}
      >
        <span>Setup</span>
        <span className={`setup-chevron ${setupOpen ? 'open' : ''}`}>⌄</span>
      </button>

      {setupOpen && <div className="setup-submenu">
        <NavButton id="menus" label="Menus" />
        <NavButton id="categories" label="Categories" />
        <NavButton id="products" label="Products" />
        <NavButton id="addon_categories" label="Add-On Categories" />
        <NavButton id="addon_list" label="Add-On List" />
        <NavButton id="product_addon_map" label="Product Add-On Map" />
        <NavButton id="tables" label="Tables" />
        <NavButton id="staff" label="Grant POS Access" />
        <NavButton id="store_settings" label="Store & Printing" />
        <NavButton id="cancellation_reasons" label="Cancellation Reasons" />
      </div>}
    </>}
</aside>
);
}
