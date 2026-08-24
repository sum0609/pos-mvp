import { useState, useMemo } from 'react';

import { api, API_BASE } from '../api';
import { useDialog } from '../components/DialogProvider';

import {currency, isCategoryAvailable, toSentenceCase} from '../utils/helpers';

export default function useCart(user,activeTable, onBackToFloor) {
  const dialog = useDialog();

  const [cart, setCart] = useState([]);

  const [heldOrders, setHeldOrders] = useState([]);
  const [paying, setPaying] = useState(false);
  
  const [discount, setDiscount] = useState(0); // 0 to 100
  const [deposit, setDeposit] = useState("");
  const [depositInput, setDepositInput] = useState(""); // String for the input field
  const [depositCents, setDepositCents] = useState(0);

  const currentDepositCents = Math.round((parseFloat(depositInput) || 0) * 100);

  const [addonModal, setAddonModal] = useState({ show: false, product: null, categories: [] });
  const [itemCancellation, setItemCancellation] = useState(null);
  const [cancellingItem, setCancellingItem] = useState(false);
  const [allergy, setAllergy] = useState({ status: 'not_asked', allergens: [], affected_item_ids: [], applies_to_all: false, guest: '', instructions: '' });
  const resetAllergy = () => setAllergy({ status: 'not_asked', allergens: [], affected_item_ids: [], applies_to_all: false, guest: '', instructions: '' });


  async function loadHeldOrders() {
  try {
    const data = await api.getOrders('held');
    console.log("SUCCESS! Loaded Rich Rows:", data);
    setHeldOrders(Array.isArray(data) ? data : []);
  } catch (err) {
    console.error("Failed to load rich held orders array:", err);
    setHeldOrders([]);
  }
}

  // --- Cart Logic (Using Cents) ---
  // const totals = useMemo(() => {
  //       const discountable = cart.filter(item => item.is_discountable !== 0);
  //       const nonDiscountable = cart.filter(item => item.is_discountable === 0);

  //       const discSubtotal = discountable.reduce((sum, item) => sum + (item.qty * item.unit_price_cents), 0);
  //       const nonDiscSubtotal = nonDiscountable.reduce((sum, item) => sum + (item.qty * item.unit_price_cents), 0);

  //       const discountAmount = Math.round(discSubtotal * (discount / 100));
    
  //       const vat = cart.reduce((sum, item) => {
  //       console.log(item);
  //       const lineTotal = item.qty * item.unit_price_cents;
  //       let priceAfterDiscount = lineTotal;

  //       if (item.is_discountable !== 0) {
  //           // Apply the global discount % to this specific line item
  //           priceAfterDiscount = lineTotal * (1 - (discount / 100));
  //       }

  //       const itemVat = Math.round(priceAfterDiscount * (item.vat_percent / 100));
  //       return sum + itemVat;
  //       }, 0);

  //       const subtotal = (discSubtotal + nonDiscSubtotal) - discountAmount;
  //       // const grandTotal = subtotal + vat - currentDepositCents;
  //       const orderGrandTotal = subtotal + vat; // The "Actual" total
  //       const balanceDue = orderGrandTotal - currentDepositCents; // The "Payable" amount

  //       return { 
  //       discountableCents: discSubtotal,
  //       nonDiscountableCents: nonDiscSubtotal,
  //       discountAmountCents: discountAmount,
  //       totalVatCents: vat,
  //       subtotalCents: subtotal,
  //       orderGrandTotal, // Full value
  //       balanceDue: Math.max(0, balanceDue) // Final amount to pay
  //       };
  //   }, [cart, discount, depositInput]);

  const totals = useMemo(() => {
    const calculation = cart.reduce((acc, item) => {
      const isDiscountable = item.is_discountable === true
        || item.is_discountable === 1
        || item.is_discountable === '1';

      // Calculate base total for this line
      const baseLineTotal = item.qty * item.base_price_cents;
      
      // Calculate addons total for this line
      const addonsLineTotal = (item.addons || []).reduce((sum, a) => 
        sum + (item.qty * a.price_cents), 0
      );

      const combinedLineTotal = baseLineTotal + addonsLineTotal;

      // Standard VAT/Discount logic applied to combinedLineTotal
      let priceAfterDiscount = combinedLineTotal;
      if (isDiscountable) {
        priceAfterDiscount = combinedLineTotal * (1 - (discount / 100));
      }

      acc.subtotal += combinedLineTotal;
      acc.vat += Math.round(priceAfterDiscount * (item.vat_percent / 100));
      acc.discountTotal += Math.round(combinedLineTotal * (isDiscountable ? discount / 100 : 0));
      
      return acc;
    }, { subtotal: 0, vat: 0, discountTotal: 0 });

    const orderGrandTotal = calculation.subtotal + calculation.vat - calculation.discountTotal;

    return {
      subtotalCents: calculation.subtotal,
      totalVatCents: calculation.vat,
      discountAmountCents: calculation.discountTotal,
      orderGrandTotal,
      balanceDue: Math.max(0, orderGrandTotal - currentDepositCents)
    };
  }, [cart, discount, depositInput]);


  async function addToCart(product) {
    // 1. Fetch mapped add-on categories for this product
    try {
      const mappedCategories = await api.getProductAddons(product.id);

      if (mappedCategories.length > 0) {
        // 2. If add-ons exist, show modal instead of adding to cart
        // We need to fetch the actual items for these categories too
        const allItems = await api.getAddonItems();
        const categoriesWithItems = mappedCategories.map(cat => ({
          ...cat,
          items: allItems
            .filter(item => item.category_id === cat.id)
            .map(item => ({ 
              ...item, 
              category_name: cat.name // Add this line to attach the name
            }))
        }))
        .filter(cat => cat.items.length > 0);

        // If after filtering we still have categories, show modal
        if (categoriesWithItems.length > 0) {
            setAddonModal({ show: true, product, categories: categoriesWithItems });
        } else {
            executeAdd(product, []); // No valid addons found, add product directly
        }

        // setAddonModal({ show: true, product, categories: categoriesWithItems });
      } else {
        // 3. No add-ons, proceed as normal
        executeAdd(product, []);
      }
    } catch (err) {
      console.error("Failed to check add-ons", err);
      executeAdd(product, []); // Fallback
    }
  }

  function buildCartItem(product, selectedAddons = [], qty = 1) {
    const basePrice = Number(product.price_cents ?? product.base_price_cents ?? 0);
    
    const addonTotal = selectedAddons.reduce((sum, a) => sum + Number(a.price_cents || 0), 0);
    const addonKey = selectedAddons.map(a => a.id).sort().join('-');
    const cartItemId = crypto.randomUUID();

    const courseMap = { 0: "Starter", 1: "Main", 2: "Dessert", 3: "Drinks" };

    return {
      cart_item_id: cartItemId,
      product_id: product.id,
      product_name: product.name,
      qty: qty,
      base_price_cents: basePrice,
      unit_price_cents: basePrice + addonTotal,
      vat_percent: Number(product.vat_percent || 0),
      is_discountable: product.is_discountable,
      note: product.note || "",
      course: product.course || courseMap[product.category_type] || "Main",
      addons: selectedAddons,
      category_type: product.category_type,
      target_printer: product.target_printer !== undefined ? Number(product.target_printer) : 0
    };
  }
  
  function executeAdd(product, selectedAddons = [], isEditingId = null) {
  const newItem = buildCartItem(product, selectedAddons);
  
  setCart((current) => {
    // 1. If we are explicitly modifying an existing line item, swap it out directly!
    if (isEditingId) {
      return current.map((item) => 
        item.cart_item_id === isEditingId 
          ? {
              ...item,
              ...newItem,
              cart_item_id: isEditingId, // Maintain original tracking ID
              qty: item.qty, // Maintain original quantity
              note: item.note,
              course: item.course
            } 
          : item
      );
    }

    // 2. Otherwise, treat as a normal add action
    const existing = current.find((item) => 
      item.product_id === newItem.product_id && 
      JSON.stringify(item.addons) === JSON.stringify(newItem.addons)
    );

    if (existing) {
      return current.map((item) => 
        item.cart_item_id === existing.cart_item_id ? { ...item, qty: item.qty + 1 } : item
      );
    }
    return [...current, newItem];
  });
}
  const removeFromCart = async (cartItemId, silent = false) => {
    const item = cart.find(row => row.cart_item_id === cartItemId);
    if (!item) return;
    if (silent) {
      setCart((current) => current.filter((item) => item.cart_item_id !== cartItemId));
    } else {
      const sent = Boolean(item.production_sent_at || item.sent_to_kitchen);
      if (sent) {
        setItemCancellation({ ...item, cancel_qty: item.qty });
        return;
      }
      if (await dialog.confirm("Remove this item from the current order?", { title: 'Remove item', confirmLabel: 'Remove', tone: 'danger' })) {
        try {
          if (activeTable?.order_id) await api.voidOrderItem(activeTable.order_id, cartItemId);
          setCart((current) => current.filter((row) => row.cart_item_id !== cartItemId));
        } catch (error) {
          if (/reason/i.test(error.message)) setItemCancellation(item);
          else await dialog.notify(error.message, { title: 'Unable to remove item', tone: 'danger' });
        }
      }
    }
  };

  const confirmItemCancellation = async payload => {
    if (!itemCancellation || !activeTable?.order_id) return;
    const cancellationWindow = window.open('', '_blank', 'width=400,height=600');
    setCancellingItem(true);
    try {
      const result = await api.voidOrderItem(activeTable.order_id, itemCancellation.cart_item_id, { ...payload, qty: itemCancellation.cancel_qty });
      setCart(current => current.flatMap(row => row.cart_item_id !== itemCancellation.cart_item_id ? [row] : row.qty > itemCancellation.cancel_qty ? [{ ...row, qty: row.qty - itemCancellation.cancel_qty }] : []));
      setItemCancellation(null);
      if (result.cancellation_print) {
        const { target, token, item_id } = result.cancellation_print;
        const url=`${API_BASE}/orders/${activeTable.order_id}/items/${item_id}/cancel-ticket/${target}?token=${encodeURIComponent(token)}`;
        if(cancellationWindow)cancellationWindow.location.href=url;else window.open(url,'_blank','width=400,height=600');
      }
    } catch (error) {
      cancellationWindow?.close();
      await dialog.notify(error.message, { title: 'Unable to cancel item', tone: 'danger' });
    } finally { setCancellingItem(false); }
  };

  function changeQty(cartItemId, delta) {
  const item=cart.find(row=>row.cart_item_id===cartItemId);
  if(item&&delta<0&&(item.production_sent_at||item.sent_to_kitchen)){
    setItemCancellation({...item,cancel_qty:1});
    return;
  }
  if(item&&item.qty+delta<=0){removeFromCart(cartItemId);return;}
  setCart(current => current
    .map(item => item.cart_item_id === cartItemId ? { ...item, qty: item.qty + delta } : item)
    .filter(item => item.qty > 0)
  );
}

  function updateCartNote(cartItemId, note) { // <-- Change from productId to cartItemId
    setCart(current => current.map(item => 
      item.cart_item_id === cartItemId ? { ...item, note } : item
    ));
  }

  const handleClearCart = async () => {
    const isConfirmed = await dialog.confirm("This will remove every item, discount, and deposit from the current order.", { title: 'Clear current order?', confirmLabel: 'Clear order', tone: 'danger' });
    
    if (isConfirmed) {
      try {
        if (activeTable?.order_id) await api.clearOrder(activeTable.order_id);
        setCart([]);
        setDiscount(0);
        setDepositInput("");
      } catch (error) {
        await dialog.notify(error.message, { title: 'Unable to clear order', tone: 'danger' });
      }
    }
  };
  
  async function holdCurrentOrder() {
  if (!cart.length || !user) return;
  if (activeTable?.session_id) {
    await dialog.notify('Table orders stay open on the floor plan and do not need to be held.', { title: 'Table order is already saved' });
    return;
  }

  const confirmed = await dialog.confirm(
    `Save ${cart.reduce((sum, item) => sum + item.qty, 0)} item(s) and place this order on hold?`,
    { title: 'Hold current order?', confirmLabel: 'Hold order' }
  );
  if (!confirmed) return;
  
  try {
    const existingOrderId = activeTable?.order_id || null;

    await api.holdOrder({ 
      user_id: user.id, 
      items: cart, 
      order_type: activeTable?.session_id ? 'dine_in' : 'walk_in',
      order_id: existingOrderId,
      // ADD THESE NEW PAYLOAD FIELDS:
      discount_percent: discount,
      deposit_amount_cents: currentDepositCents,
      allergy
    });
    
    setCart([]);
    setDiscount(0);
    setDepositInput("");
    
    await loadHeldOrders(); 
    await dialog.notify('The order has been saved and moved to held orders.', { title: 'Order held' });
    await onBackToFloor();
  } catch (err) {
    console.error("Failed to hold order:", err);
    await dialog.notify(err.message, { title: 'Unable to hold order', tone: 'danger' });
  }
}

  async function loadHeldOrder(orderId) {
  const order = await api.getOrder(orderId);
  setAllergy({ status: order.allergy_status || 'not_asked', ...(order.allergy_details || {}) });

  const parseAddons = (addons) => {
    if (!addons) return [];
    if (Array.isArray(addons)) return addons;
    try { return JSON.parse(addons); } catch (e) { return []; }
  };
  
  const restoredCart = order.items.map(item => {
    const parsedAddons = parseAddons(item.addons);
    const addonKey = parsedAddons.map(a => a.id).sort().join('-');
    const stableCartItemId = item.cart_item_id || `${item.product_id}-${addonKey || 'no-addons'}`;
    const courseMap = { 0: "Starter", 1: "Main", 2: "Dessert", 3: "Drinks" };

    return {
      cart_item_id: stableCartItemId,
      product_id: item.product_id,
      product_name: item.product_name,
      qty: item.qty,
      base_price_cents: item.base_price_cents || item.unit_price_cents,
      unit_price_cents: item.unit_price_cents,
      vat_percent: item.vat_percent,
      is_discountable: item.is_discountable,
      note: item.note || "",
      course: item.course || courseMap[item.category_type] || "Main",
      addons: parsedAddons,
      category_type: item.category_type,
      target_printer: item.target_printer
    };
  });

  setCart(restoredCart); 
  
  // RESTORE SAVED DISCOUNTS AND DEPOSITS BACK TO STATE
  if (order.discount_percent) {
    setDiscount(Number(order.discount_percent));
  } else {
    setDiscount(0);
  }

  if (order.deposit_amount_cents) {
    // Convert cents back to string decimals for your text input field box format
    setDepositInput((order.deposit_amount_cents / 100).toFixed(2));
  } else {
    setDepositInput("");
  }

  // await api.cancelOrder(orderId); 
  await loadHeldOrders();
  return true;
}


  async function payNow({ amount_paid_cents, method }, activeTable) { // <--- Add activeTable here
  if (!user) return dialog.notify("No user is currently logged in.", { title: 'Payment unavailable', tone: 'danger' });
  try {
    const orderData = {
      order_id: activeTable?.order_id || null,
      user_id: user.id,
      items: cart,
      discount_percent: discount,
      discount_total_cents: totals.discountAmountCents,
      deposit_amount_cents: currentDepositCents,
      subtotal_cents: totals.subtotalCents,
      vat_total_cents: totals.totalVatCents,
      grand_total_cents: totals.orderGrandTotal,
      amount_paid_cents: amount_paid_cents,
      payment_method: method,
      allergy
    };

    const res = await api.payOrder(orderData);
    
    // Only try to close the session if this was a table order
    // if (activeTable && activeTable.session_id) {
    //    await api.closeTableSession(activeTable.session_id);
    // }

    if (activeTable?.session_id) {
      await api.closeTableSession(activeTable.session_id);
    }

    setCart([]);
    setDiscount(0);
    setDepositInput("");
    resetAllergy();
    setPaying(false);
    
    await dialog.notify(`Order #${res.order_no} was paid successfully. Change due: ${currency(res.change_due_cents)}.`, { title: 'Payment complete' });
    onBackToFloor(); 
    // These need to be handled by a callback or passed in if you want to switch views here
    // Better yet, return 'true' so App.jsx can handle the navigation
    return { success: true }; 

  } catch (e) {
    await dialog.notify(e.message, { title: 'Payment failed', tone: 'danger' });
    return { success: false };
  }
}

  function updateItemCourse(cartItemId, course) { // <-- Change from productId to cartItemId
    setCart(current => current.map(item => 
      item.cart_item_id === cartItemId ? { ...item, course } : item
    ));
  }

  async function editCartItem(item) {
    try {
      const mappedCategories = await api.getProductAddons(item.product_id);
      if (!mappedCategories.length) return;

      const allItems = await api.getAddonItems();
      
      const categoriesWithItems = mappedCategories.map(cat => ({
        ...cat,
        items: allItems
          .filter(addon => addon.category_id === cat.id)
          .map(addon => ({ 
            ...addon, 
            category_name: cat.name 
          }))
      }))
      .filter(cat => cat.items.length > 0);

      if (!categoriesWithItems.length) return;

      // Open modal but pass the existing selections
      setAddonModal({ 
        show: true, 
        product: { 
          id: item.product_id, 
          name: item.product_name, 
          price_cents: item.base_price_cents, // explicitly pass base_price_cents as price_cents
          vat_percent: item.vat_percent,
          is_discountable: item.is_discountable,
          category_type: item.category_type,
          target_printer: item.target_printer,
          note: item.note,
          course: item.course
        }, 
        categories: categoriesWithItems,
        existingSelections: item.addons || [],
        isEditing: item.cart_item_id 
      });
    } catch (err) {
      console.error("Edit failed", err);
    }
  }

  const handleSaveAndPrint = async (allergyOverride = allergy) => {
  if (!cart.length || !user) return;
  
  try {
    const targetOrderId = activeTable?.order_id || null;

    // 1. Commit the active changes to the database structure first
    const response = await api.saveAndPrintOrder({
      user_id: user.id,
      order_id: targetOrderId,
      items: cart,
      order_type: activeTable?.session_id ? 'dine_in' : 'walk_in',
      discount_percent: discount,
      deposit_amount_cents: currentDepositCents,
      allergy: allergyOverride
    });

    console.log("cart",cart);

    if (response.success) {
      const savedOrderId = response.order_id;
      const targets=Object.keys(response.print_tokens||{});
      for(const target of targets){
        const itemIds=(response.print_items?.[target]||[]).join(',');
        window.open(`${API_BASE}/orders/${savedOrderId}/print-ticket/${target}?token=${encodeURIComponent(response.print_tokens[target])}&items=${encodeURIComponent(itemIds)}${response.allergy_update?'&allergy_update=1':''}`, '_blank', 'width=400,height=600');
      }
      const sentAt=new Date().toISOString();
      const sentIds=new Set(Object.values(response.print_items||{}).flat());
      setCart(current=>current.map(item=>sentIds.has(item.cart_item_id)?{...item,sent_to_kitchen:true,production_sent_at:sentAt}:item));
      await dialog.notify(targets.length?`Sent to ${targets.map(target=>target==='kitchen'?'Kitchen':'Front').join(' and ')}.`:'All items have already been sent. Use Reprint Ticket if another copy is needed.',{title:targets.length?'Order sent':'Nothing new to send'});
    }
  } catch (err) {
    console.error("Printing operation failed:", err);
    await dialog.notify(err.message, { title: 'Printing failed', tone: 'danger' });
  }
};

const handlePrintBill = async () => {
  const orderId = activeTable?.order_id;
  if (!orderId) {
    return dialog.notify("Save the current order before printing a customer bill.", { title: 'No saved order' });
  }

  if (!cart.length) {
    return dialog.notify("Add at least one item before printing a customer bill.", { title: 'Order is empty' });
  }

  // Open synchronously so the browser does not block it while the order is saved.
  const billWindow = window.open('', '_blank', 'width=400,height=600');
  try {
    await api.holdOrder({
      order_id: orderId,
      user_id: user.id,
      items: cart,
      order_type: activeTable?.session_id ? 'dine_in' : 'walk_in',
      discount_percent: discount,
      deposit_amount_cents: currentDepositCents,
      allergy
    });
    const billUrl = `${API_BASE}/orders/${orderId}/print-bill`;
    if (billWindow) billWindow.location.href = billUrl;
    else window.open(billUrl, '_blank', 'width=400,height=600');
  } catch (error) {
    billWindow?.close();
    await dialog.notify(error.message, { title: 'Unable to print bill', tone: 'danger' });
  }
};

  return { cart, setCart, heldOrders, setHeldOrders, paying, setPaying, discount, setDiscount, 
    deposit, setDeposit, depositInput, setDepositInput, depositCents, setDepositCents, currentDepositCents,
    loadHeldOrders, totals, addToCart, removeFromCart, changeQty, updateCartNote, handleClearCart, 
    holdCurrentOrder, loadHeldOrder, payNow, updateItemCourse, addonModal, setAddonModal, 
    executeAdd, editCartItem, handleSaveAndPrint, handlePrintBill,
    itemCancellation, setItemCancellation, cancellingItem, confirmItemCancellation,
    allergy, setAllergy, resetAllergy };
}
