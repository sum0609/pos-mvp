import { useEffect, useMemo, useState } from 'react';
import { api, toCents, fromCents } from './api';
import MenusScreen from './screens/MenusScreen';
import CategoriesScreen from './screens/CategoriesScreen';
import ProductsScreen from './screens/ProductsScreen';
import TableSettingsScreen from './screens/TableSettingsScreen';
import AddonCategoryScreen from './screens/AddonCategoryScreen';
import AddonListScreen from './screens/AddonListScreen';
import ProductAddonMapping from './screens/ProductAddonMapping';
import StaffScreen from './screens/StaffScreen';
import ReportsScreen from './screens/ReportsScreen';
import POS from './screens/POS';
import FloorPlan from './components/FloorPlan';
import HeldOrdersScreen from './screens/HeldOrdersScreen';
import StoreSettingsScreen from './screens/StoreSettingsScreen';
import CancellationReasonsScreen from './screens/CancellationReasonsScreen';
import { useDialog } from './components/DialogProvider';

import Sidebar from './components/Sidebar';
import PaymentModal from './components/PaymentModal';
import Topbar from './components/Topbar';

import useCart from './hooks/useCart';
import {currency, isCategoryAvailable, toSentenceCase} from './utils/helpers';

function Login({ onLogin }) {
  const [options, setOptions] = useState([]);
  const [userId, setUserId] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api.getLoginOptions().then(setOptions).catch(e => setError(e.message));
  }, []);

  async function submit() {
    try {
      const user = await api.login(userId, pin);
      onLogin(user);
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className="login-shell">
      <div className="card login-card">
        <h1>POS Login</h1>
        <p>Select your account and enter your POS PIN.</p>
        <select className="input" value={userId} onChange={e => setUserId(e.target.value)}>
          <option value="">Select POS user</option>
          {options.map(option => <option key={option.id} value={option.id}>{option.display_name}</option>)}
        </select>
        <input
          className="input"
          placeholder="4-digit PIN"
          value={pin}
          maxLength={8}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        {error && <div className="error">{error}</div>}
        <button className="btn primary" onClick={submit} disabled={!userId || pin.length < 4}>Login</button>
      </div>
    </div>
  );
}

function App() {
  const dialog = useDialog();
  const [user, setUser] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [screen, setScreen] = useState('pos');
  const [menus, setMenus] = useState([]);
  const [activeMenu, setActiveMenu] = useState('');
  const [categories, setCategories] = useState([]);
  const [activeCategory, setActiveCategory] = useState('');
  const [products, setProducts] = useState([]);
  const [showUserMenu, setShowUserMenu] = useState(false);

  const [now, setNow] = useState(new Date());

  const [activeTable, setActiveTable] = useState(null);
  const [tables, setTables] = useState([]);


  const [posState, setPosState] = useState({
    mode: 'floorplan',
    context: null
  });

  useEffect(() => {
    api.getSession().then(setUser).catch(() => setUser(null)).finally(() => setCheckingSession(false));
  }, []);

  async function logout() {
    try { await api.logout(); } finally { setUser(null); }
  }

  const goFloorplan = async () => {
    await fetchTables();
    setCart([]);
    setDiscount(0);
    setDepositInput('');
    resetAllergy();
    setActiveTable(null);

    setPosState({
      mode: 'floorplan',
      context: { type: 'floorplan', data: null }
    });
  };

  const goWalkin = () => {
    setCart([]);
    setDiscount(0);
    setDepositInput('');
    resetAllergy();
    setActiveTable(null);

    setPosState({
      mode: 'order',
      context: { type: 'walkin', data: null }
    });
  };

  const goHeld = () => {
    setPosState({
      mode: 'held',
      context: { type: 'held', data: null }
    });
  };

  const getContextLabel = () => {
    switch (posState.context?.type) {
      case 'table':
        return `${posState.context.data.name} • ${posState.context.data.covers} Covers`;
      case 'walkin':
        return 'Walk-in Order';
      case 'held':
        return 'Held Order';
      default:
        return '';
    }
  };

  const handleHeldSelect = async (order) => {
  try {
    // 1. Wait for useCart to finish rebuilding and restoring the items array 
    const success = await loadHeldOrder(order.id);

    if (success) {
      setActiveTable({
        order_id: order.id,
        order_no: order.order_no,
        held_order: true
      });
      // 2. Safely route back to standard POS billing layout
      setPosState({
        mode: 'order', // Points back to the live terminal grid view
        context: {
          type: order.table_id ? 'table' : 'walk_in',
          data: {
            ...order,
            name: order.table_name || `Table ${order.table_id}`,
            id: order.table_id
          }
        }
      });
    }
  } catch (err) {
    console.error("Failed to resume held order cleanly:", err);
    await dialog.notify("Could not load held order details.", { title: 'Order unavailable', tone: 'danger' });
  }
};

  const handleBackToFloor = async () => {
    try {
      if (activeTable?.session_id && cart.length) {
        await api.syncTableOrder(activeTable.session_id, cart, discount, currentDepositCents, allergy);
      } else if (activeTable?.held_order && cart.length) {
        await api.holdOrder({
          order_id: activeTable.order_id,
          user_id: user.id,
          items: cart,
          order_type: 'walk_in',
          discount_percent: discount,
          deposit_amount_cents: currentDepositCents,
          allergy
        });
      } else if (!activeTable && cart.length) {
        const discard = await dialog.confirm('This walk-in order has not been saved. Leave and discard it?', {
          title: 'Discard unsaved order?', confirmLabel: 'Discard', tone: 'danger'
        });
        if (!discard) return;
      }
      await resetToFloor();
    } catch (error) {
      await dialog.notify(error.message, { title: 'Unable to leave order', tone: 'danger' });
    }
  };

  const { cart, setCart, heldOrders, setHeldOrders, paying, setPaying, discount, setDiscount, 
    deposit, setDeposit, depositInput, setDepositInput, depositCents, setDepositCents, currentDepositCents,
    loadHeldOrders, totals, addToCart, removeFromCart, changeQty, updateCartNote, handleClearCart, 
    holdCurrentOrder, loadHeldOrder, payNow, updateItemCourse, addonModal, setAddonModal, 
    executeAdd,editCartItem,handleSaveAndPrint, handlePrintBill,
    itemCancellation,setItemCancellation,cancellingItem,confirmItemCancellation,
    allergy,setAllergy,resetAllergy } = useCart(user, activeTable, goFloorplan);



  async function fetchTables() {
  try {
    const data = await api.getTables_din_in();
    setTables(data);
  } catch (err) {
    console.error("Failed to fetch real-time table status:", err);
  }
}

const handleFloorPlanClick = async () => {
  await fetchTables();
  setActiveTable(null);
  setCart([]);
  // setPosView('floorplan');
};

const handleTakeAwayOrder = () => {
  setActiveTable(null); // Ensure no table is linked
  setCart([]);          // Start with a fresh cart
  setDiscount(0);
  setDepositInput('');
  // setPosView('walkin');       // Go straight to the ordering screen
  setScreen('pos');
};
  
const handleTableSelect = async (table) => {
  let session = null;
  let covers = null;

  if (table.status === 'available') {
    while (true) {
      const input = await dialog.prompt(`Enter the number of customers for ${table.name}. Maximum capacity is ${table.capacity}.`, {
        title: 'Start table session', inputLabel: 'Number of customers', inputType: 'number', defaultValue: '2', confirmLabel: 'Start session'
      });

      if (input === null) return; // user cancelled

      covers = parseInt(input, 10);

      if (Number.isNaN(covers) || covers <= 0) {
        await dialog.notify("Enter a valid number greater than zero.", { title: 'Invalid customer count', tone: 'danger' });
        continue;
      }

      if (covers > table.capacity) {
        await dialog.notify(`This table allows a maximum of ${table.capacity} customers.`, { title: 'Table capacity exceeded', tone: 'danger' });
        continue;
      }

      break;
    }

    try {
      session = await api.createTableSession({
        table_id: table.id,
        covers,
        user_id: user.id
      });

      setActiveTable({
        ...table,
        session_id: session.id,
        order_id: session.order_id,
        order_no: session.order_no,
        covers
      });

      setCart([]);
      setDiscount(0);
      setDepositInput('');
      resetAllergy();
    } catch (err) {
      await dialog.notify("Could not start the table session.", { title: 'Session failed', tone: 'danger' });
      return;
    }
  } else {
    try {
      const response = await api.getOrderByTable(table.id);

      setActiveTable({
        ...table,
        session_id: response.session_id,
        order_id: response.order_id,
        order_no: response.order_no
      });

      setCart(response.items || []);
      setDiscount(Number(response.discount_percent || 0));
      setDepositInput(
        response.deposit_amount_cents
          ? (Number(response.deposit_amount_cents) / 100).toFixed(2)
          : ''
      );
      setAllergy({ status: response.allergy_status || 'not_asked', ...(response.allergy_details || {}) });
    } catch (err) {
      await dialog.notify("Could not load the table order.", { title: 'Order unavailable', tone: 'danger' });
      return;
    }
  }

  setPosState({
    mode: 'order',
    context: {
      type: 'table',
      data: {
        ...table,
        session_id: session?.id ?? table.session_id,
        order_id: session?.order_id ?? table.order_id,
        covers: covers ?? table.covers
      }
    }
  });
};

const resetToFloor = async () => {
  await fetchTables();
  setCart([]);
  setDiscount(0);
  setDepositInput('');
  resetAllergy();
  setActiveTable(null);
  setPosState({
    mode: 'floorplan',
    context: null
  });
};

const handleCancelTable = async () => {
  if (!activeTable?.session_id) return;

  if (!await dialog.confirm(`Cancel the session for ${activeTable.name}? The current order will be cancelled and the table cleared.`, { title: 'Cancel table session?', confirmLabel: 'Cancel session', tone: 'danger' })) return;

  try {
    await api.cancelTableSession(activeTable.session_id);
    await resetToFloor();
  } catch (err) {
    await dialog.notify(err.message, { title: 'Cancellation failed', tone: 'danger' });
  }
};

  const availableCategories = useMemo(() => {
    if (screen !== 'pos') return categories;
    return categories.filter(cat => 
      isCategoryAvailable(cat.available_from, cat.available_to)
    );
  }, [categories, now, screen]);
  
  const availableMenus = useMemo(() => {
    if (screen !== 'pos') return menus;

    return menus.filter(m =>
      availableCategories.some(cat => cat.menu_id === m.id)
    );
  }, [menus, availableCategories, screen]);

  // Load Initial Data
  useEffect(() => {
    if (user) {
      loadMenus();
      loadAllCategories(); // Load everything so ProductsScreen has the full list
      loadHeldOrders();
    }
  }, [user]);
;
useEffect(() => {
  if (user && posState.mode === 'held') {
    console.log("Navigated to Held Orders screen: Fetching latest orders...");
    loadHeldOrders();
  }
}, [posState.mode, user]);

  // Sync Products when Category changes
  useEffect(() => {
    if (activeCategory) loadProducts(activeCategory);
  }, [activeCategory]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000); // Update every minute
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const available = categories.filter(cat => isCategoryAvailable(cat.available_from, cat.available_to));
    const currentIsStillAvailable = available.find(cat => cat.id === activeCategory);
    
    if (!currentIsStillAvailable && available.length > 0) {
      setActiveCategory(available[0].id);
      loadProducts(available[0].id); // Make sure products update too!
    }
  }, [now, categories]);

  useEffect(() => {
    if (screen !== 'pos') return;

    const isStillValid = availableMenus.some(m => m.id === activeMenu);

    if (!isStillValid && availableMenus.length > 0) {
      setActiveMenu(availableMenus[0].id);
    }
  }, [availableMenus, activeMenu, screen]);

  // Auto-select first category when activeMenu changes
useEffect(() => {
  // 1. Get categories for the current menu, sorted by sort_order
  const menuCategories = availableCategories
    .filter(cat => cat.menu_id === activeMenu)
    .sort((a, b) => a.sort_order - b.sort_order);

  // 2. If we have categories and the current activeCategory isn't in this list
  if (menuCategories.length > 0) {
    const isStillValid = menuCategories.some(cat => cat.id === activeCategory);
    
    if (!isStillValid) {
      // 3. Select the first one automatically
      setActiveCategory(menuCategories[0].id);
      loadProducts(menuCategories[0].id); // Force-load products for this ID
    }
  } else {
    // Optional: Clear category if menu has none
    setActiveCategory('');
  }
}, [activeMenu, availableCategories]);

// Add a useEffect to sync cart with the database session
useEffect(() => {
    // Only sync if there is an active table session AND items in the cart
    if (activeTable?.session_id && cart.length > 0 && typeof api.syncTableOrder === 'function') {
        api.syncTableOrder(activeTable.session_id, cart, discount, currentDepositCents, allergy).catch(err => {
            console.error("Auto-sync failed:", err);
        });
    }
}, [cart, activeTable, discount, currentDepositCents, allergy]);

useEffect(() => {
    fetchTables();
  }, []);

  async function loadMenus() {
    const data = await api.getMenus();
    setMenus(data);
    if (data.length > 0 && !activeMenu) setActiveMenu(data[0].id);
  }

  async function loadAllCategories() {
    const data = await api.getCategories(); // Call without an ID to get ALL
    setCategories(data);
  }

  async function loadProducts(categoryId = activeCategory) {
    const data = await api.getProductsWithFlags(categoryId || undefined);
    setProducts(data);
  }

  if (checkingSession) return <div className="login-shell"><div className="card login-card">Loading POS…</div></div>;
  if (!user) return <Login onLogin={setUser} />;

  return (
    <div className="app-shell">
      <Sidebar screen={screen} setScreen={setScreen} user={user} />

      <main className="content">
        <Topbar
          screen={screen}
          user={user}
          availableMenus={availableMenus}
          activeMenu={activeMenu}
          setActiveMenu={setActiveMenu}
          setScreen={setScreen}
          onLogout={logout}
          // posView={posView}
          // setPosView={setPosView}
          onWalkinClick={handleTakeAwayOrder}
          onFloorPlanClick={handleFloorPlanClick}
          posState={posState} 
          goFloorplan={goFloorplan}
          goWalkin={goWalkin} 
          goHeld={goHeld}
        />
        {screen === 'pos' && (
  <>
    {/* FLOOR PLAN */}
    {posState.mode === 'floorplan' && (
      <FloorPlan
        tables={tables}
        onSelectTable={handleTableSelect}
        currency={currency}
      />
    )}

    {/* HELD ORDERS */}
    {posState.mode === 'held' && (
      <HeldOrdersScreen
        heldOrders={heldOrders}
        onResume={handleHeldSelect} 
        refresh={loadHeldOrders}
        posContext={posState.context}
        onBackToFloor={goFloorplan}
        getContextLabel={getContextLabel}
        handleCancelTable={handleCancelTable}
      />
    )}

    {/* ORDER SCREEN */}
    {posState.mode === 'order' && (
      <POS
        availableCategories={availableCategories}
        activeMenu={activeMenu}
        activeCategory={activeCategory}
        products={products}
        cart={cart}
        totals={totals}
        discount={discount}
        depositInput={depositInput}
        currentDepositCents={currentDepositCents}
        setActiveCategory={setActiveCategory}
        addToCart={addToCart}
        removeFromCart={removeFromCart}
        changeQty={changeQty}
        updateCartNote={updateCartNote}
        setDiscount={setDiscount}
        setDepositInput={setDepositInput}
        handleClearCart={handleClearCart}
        holdCurrentOrder={holdCurrentOrder}
        setPaying={setPaying}
        currency={currency}
        toSentenceCase={toSentenceCase}
        updateItemCourse={updateItemCourse}
        addonModal={addonModal}
        setAddonModal={setAddonModal}
        executeAdd={executeAdd}
        editCartItem={editCartItem}
        activeTable={activeTable}
        handleCancelTable = {handleCancelTable}
        // posView={posView}
        // setPosView={setPosView}
        availableMenus={availableMenus}
        setActiveMenu={setActiveMenu}
        posContext={posState.context}
        onBackToFloor={handleBackToFloor}
        getContextLabel={getContextLabel}
        handleSaveAndPrint={handleSaveAndPrint} 
        handlePrintBill={handlePrintBill}
        user={user}
        itemCancellation={itemCancellation}
        setItemCancellation={setItemCancellation}
        cancellingItem={cancellingItem}
        confirmItemCancellation={confirmItemCancellation}
        allergy={allergy}
        setAllergy={setAllergy}
        onOrderCancelled={goFloorplan}
      />
    )}
  </>
)}

        {screen === 'menus' && (<MenusScreen menus={menus} refreshMenus={loadMenus}/>)}
        {screen === 'categories' && (<CategoriesScreen categories={categories} menus={menus} activeMenu={activeMenu} setActiveMenu={setActiveMenu} refreshCategories={loadAllCategories}/>)}         
        {screen === 'products' && <ProductsScreen menus={menus} categories={categories} activeMenu={activeMenu}  setActiveMenu={setActiveMenu} refreshProducts={loadProducts} />}         
        {screen === 'tables' && <TableSettingsScreen />}
        {screen === 'addon_categories' && <AddonCategoryScreen />}
        {screen === 'addon_list' && <AddonListScreen />}
        {screen === 'product_addon_map' && <ProductAddonMapping />}
        {screen === 'staff' && <StaffScreen />}         
        {screen === 'reports' && <ReportsScreen />}
        {screen === 'store_settings' && <StoreSettingsScreen />}
        {screen === 'cancellation_reasons' && <CancellationReasonsScreen />}
      </main>

      {paying && (
        <PaymentModal 
          onConfirm={(data) => payNow(data, activeTable)}
          user={user}
          totalCents={totals.balanceDue} 
          onClose={() => setPaying(false)} 
          onPay={payNow} 
        />
      )}
    </div>
  );
}

export default App;
