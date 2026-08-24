 import React, { useState } from 'react';

export default function Topbar({ 
  screen, user, availableMenus, activeMenu, setActiveMenu, setScreen, onLogout ,
//   posView, setPosView, 
  onWalkinClick, onFloorPlanClick,
  posState, goFloorplan, goWalkin, goHeld
}) {
  const [showUserMenu, setShowUserMenu] = useState(false);
  const displayName = user.display_name || `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username;
  const initials = displayName.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const screenTitles = {
    staff: 'GRANT POS ACCESS',
    menus: 'MENUS',
    addon_categories: 'ADD-ON CATEGORIES',
    addon_list: 'ADD-ON LIST',
    product_addon_map: 'PRODUCT ADD-ON MAP',
    store_settings: 'STORE & PRINTING',
    cancellation_reasons: 'CANCELLATION REASONS'
  };

  return (
  <header className="topbar">
    {/* TOP LEFT: Breadcrumb/Brand (Optional) */}
    <div className="topbar-left">
    <span className="screen-title">{screenTitles[screen] || screen.replaceAll('_', ' ').toUpperCase()}</span>
    </div>

    {/* TOP CENTER: Menu Selection (Moved here from the body) */}
    {screen === 'pos' && (
        <div className="pos-plan-tabs">
            <button className={`plan-tab ${posState?.mode === 'floorplan' ? 'active' : ''}`} 
            onClick={goFloorplan}>
            Floor Plan
            </button>

            <button className={`plan-tab ${posState?.mode === 'walkin' ? 'active' : ''}`} 
            onClick={goWalkin}>
            Walk-in / Takeaway
            </button>

            <button className={`plan-tab ${posState?.mode === 'held' ? 'active' : ''}`} 
            onClick={goHeld}>
            Held Orders
            </button>

            {/* <button
                className={`plan-tab ${posView === 'floorplan' ? 'active' : ''}`}
                onClick={onFloorPlanClick}
            >
                Floor Plan
            </button>

            <button
                className={`plan-tab ${posView === 'walkin' ? 'active' : ''}`}
                onClick={onWalkinClick}
            >
                Walk-in / Takeaway
            </button>

            <button
                className={`plan-tab ${posView === 'held' ? 'active' : ''}`}
                onClick={() => setPosView('held')}
            >
                Held Orders
            </button> */}
            {/* {availableMenus.map((m) => (
            <button
                key={m.id}
                className={`menu-tab ${activeMenu === m.id ? 'active' : ''}`}
                onClick={() => setActiveMenu(m.id)}
            >
                {m.name}
            </button>
            ))} */}
        </div>
    )}

    {/* TOP RIGHT: User Profile with Dropdown */}
    <div className="topbar-right">
    <div className="user-profile-wrap">
        <button 
        className="profile-trigger" 
        onClick={() => setShowUserMenu(!showUserMenu)}
        >
        <div className="user-info">
            <strong>{displayName.split(' ')[0]}</strong>
            <span className="muted">{user.role}</span>
        </div>
        <div className="avatar">
            {initials}
        </div>
        </button>

        {showUserMenu && (
        <div className="user-dropdown">
            <div className="dropdown-header">
            <strong>{displayName}</strong>
            <div className="muted">{user.email || user.role}</div>
            </div>
            <hr />
            {user.role === 'manager' && <button className="dropdown-item" onClick={() => setScreen('staff')}>POS Access</button>}
            {/* <button className="dropdown-item logout" onClick={() => setUser(null)}> */}
            <button className="dropdown-item logout" onClick={onLogout} >
                Logout
            </button>
        </div>
        )}
    </div>
    </div>
</header>
);
}
