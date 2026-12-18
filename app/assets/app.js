"use strict";
/* محلات اللذعي وإخوانه — متجر + إدارة متصل بـ Supabase */
const CFG = window.APP_CONFIG || {};
const SUPABASE_URL = (CFG.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_KEY = CFG.SUPABASE_PUBLISHABLE_KEY || "";

const state = {
  categories: [], products: [], variants: [], settings: {},
  activeCategory: "all", search: "",
  cart: loadJSON("aldhai_cart", []),
  session: loadJSON("aldhai_session", null),
  adminProducts: [], adminVariants: [], orders: [],
  currentProductId: null, selColor: null, selSize: null, selQty: 1,
  editingProductId: null, pendingImageFile: null, pendingImageUrl: null,
};
const STATUS_LABELS = {
  new: "جديد", awaiting_confirmation: "بانتظار التأكيد", confirmed: "مؤكد",
  preparing: "قيد التجهيز", out_for_delivery: "خرج للتوصيل",
  delivered: "تم التسليم", cancelled: "ملغي", returned: "مرتجع",
};

const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch (e) { return fallback; }
}
function saveJSON(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }
function esc(v) {
  return String(v == null ? "" : v).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function currency() { return state.settings.currency || "ر.ي"; }
function money(n) {
  const v = Number(n || 0);
  return v.toLocaleString("en-US", { maximumFractionDigits: 2 }) + " " + currency();
}
let toastTimer = null;
function toast(msg, isError) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error-toast" : "");
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3400);
}

/* ---------- الاتصال بـ Supabase ---------- */
function authToken() {
  return state.session && state.session.access_token ? state.session.access_token : null;
}
async function api(path, options) {
  options = options || {};
  const headers = Object.assign({
    "apikey": SUPABASE_KEY,
    "Authorization": "Bearer " + (options.admin && authToken() ? authToken() : SUPABASE_KEY),
  }, options.headers || {});
  if (options.body !== undefined && !(options.body instanceof Blob)) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(SUPABASE_URL + path, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined
      : (options.body instanceof Blob ? options.body : JSON.stringify(options.body)),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.error_description || data.error || data.hint)) ||
      ("حدث خطأ (" + res.status + ")");
    throw new Error(msg);
  }
  return data;
}
const rest = (path, options) => api("/rest/v1/" + path, options);

async function ensureSession() {
  if (!state.session) return false;
  if (state.session.expires_at && Date.now() / 1000 < state.session.expires_at - 60) return true;
  if (!state.session.refresh_token) { state.session = null; saveJSON("aldhai_session", null); return false; }
  try {
    const data = await api("/auth/v1/token?grant_type=refresh_token", {
      method: "POST", body: { refresh_token: state.session.refresh_token },
    });
    state.session = normalizeSession(data);
    saveJSON("aldhai_session", state.session);
    return true;
  } catch (e) {
    state.session = null; saveJSON("aldhai_session", null);
    return false;
  }
}
function normalizeSession(data) {
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at || (Math.floor(Date.now() / 1000) + (data.expires_in || 3600)),
    email: data.user && data.user.email ? data.user.email : "",
  };
}

/* ---------- تحميل بيانات المتجر ---------- */
async function loadStore() {
  const status = $("#storeStatus");
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    status.textContent = "إعدادات الاتصال غير مكتملة في هذه النسخة.";
    return;
  }
  status.textContent = "جارٍ تحميل المنتجات…";
  try {
    const [cats, products, variants, settings] = await Promise.all([
      rest("categories?select=*&is_active=eq.true&order=sort_order.asc"),
      rest("products?select=*&is_active=eq.true&order=created_at.desc"),
      rest("variants?select=*&is_active=eq.true"),
      rest("settings?select=key,value"),
    ]);
    state.categories = cats || [];
    state.products = products || [];
    state.variants = variants || [];
    state.settings = {};
    (settings || []).forEach((s) => { state.settings[s.key] = s.value; });
    if (state.settings.shop_name) $("#shopName").textContent = state.settings.shop_name;
    if (state.settings.shop_location) $("#shopLocation").textContent = state.settings.shop_location;
    status.textContent = "";
    renderTabs();
    renderProducts();
    renderCartBadge();
  } catch (e) {
    status.innerHTML = "تعذر تحميل المنتجات. تحقق من الاتصال بالإنترنت ثم اضغط زر التحديث.";
  }
}
function variantsOf(productId, list) {
  return (list || state.variants).filter((v) => v.product_id === productId);
}
function categoryName(id) {
  const c = state.categories.find((x) => x.id === id);
  return c ? c.name : "";
}
function minPrice(product) {
  const vs = variantsOf(product.id);
  if (!vs.length) return null;
  return vs.reduce((m, v) => (Number(v.price) < m.price ? v : m), vs[0]);
}
function totalStock(product) {
  return variantsOf(product.id).reduce((s, v) => s + Number(v.stock || 0), 0);
}
function isOffer(product) {
  const cat = state.categories.find((c) => c.id === product.category_id);
  if (cat && cat.slug === "offers") return true;
  return variantsOf(product.id).some((v) => v.compare_at_price && Number(v.compare_at_price) > Number(v.price));
}
function thumbHTML(product, cls) {
  const img = product.image_url
    ? '<img src="' + esc(product.image_url) + '" alt="" loading="lazy" onerror="this.remove()">'
    : "";
  const letter = esc((product.name || "م").trim().charAt(0) || "م");
  return '<div class="' + (cls || "thumb") + '">' + letter + img + "</div>";
}

function renderTabs() {
  const tabs = [{ slug: "all", name: "الكل" }].concat(state.categories);
  $("#categoryTabs").innerHTML = tabs.map((c) =>
    '<button class="tab' + (state.activeCategory === c.slug ? " active" : "") +
    '" data-cat="' + esc(c.slug) + '">' + esc(c.name) + "</button>").join("");
  $$("#categoryTabs .tab").forEach((b) => b.addEventListener("click", () => {
    state.activeCategory = b.dataset.cat;
    renderTabs(); renderProducts();
  }));
}
function visibleProducts() {
  const q = state.search.trim().toLowerCase();
  return state.products.filter((p) => {
    if (state.activeCategory === "offers") { if (!isOffer(p)) return false; }
    else if (state.activeCategory !== "all") {
      const cat = state.categories.find((c) => c.slug === state.activeCategory);
      if (!cat || p.category_id !== cat.id) return false;
    }
    if (q) {
      const hay = (p.name + " " + (p.description || "") + " " + categoryName(p.category_id)).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
function renderProducts() {
  const list = visibleProducts();
  const grid = $("#productGrid");
  if (!list.length) {
    grid.innerHTML = '<div class="empty" style="grid-column:1/-1">لا توجد منتجات هنا حالياً.<br>جرّب قسماً آخر أو كلمة بحث مختلفة.</div>';
    return;
  }
  grid.innerHTML = list.map((p) => {
    const best = minPrice(p);
    const stock = totalStock(p);
    const discount = best && best.compare_at_price && Number(best.compare_at_price) > Number(best.price)
      ? Math.round((1 - Number(best.price) / Number(best.compare_at_price)) * 100) : 0;
    return '<button class="product-card" data-product="' + esc(p.id) + '">' +
      '<div class="thumb">' + esc((p.name || "م").trim().charAt(0)) +
      (p.image_url ? '<img src="' + esc(p.image_url) + '" alt="" loading="lazy" onerror="this.remove()">' : "") +
      (discount ? '<span class="chip">خصم ' + discount + "%</span>" : "") +
      (stock <= 0 ? '<span class="chip out">نفد</span>' : "") +
      (p.is_demo ? '<span class="chip demo">تجريبي</span>' : "") +
      "</div>" +
      '<div class="card-body"><h3>' + esc(p.name) + '</h3>' +
      '<div class="cat-name">' + esc(categoryName(p.category_id)) + "</div>" +
      (best ? '<div class="price">' + money(best.price) +
        (discount ? '<span class="old">' + money(best.compare_at_price) + "</span>" : "") + "</div>"
        : '<div class="price">—</div>') +
      '<div class="stock-note' + (stock > 0 && stock <= 3 ? " low" : "") + '">' +
      (stock <= 0 ? "غير متوفر حالياً" : stock <= 3 ? "بقيت كمية قليلة" : "متوفر") + "</div>" +
      "</div></button>";
  }).join("");
  $$("#productGrid .product-card").forEach((card) =>
    card.addEventListener("click", () => openProduct(card.dataset.product)));
}

/* ---------- صفحة المنتج ---------- */
function openProduct(id) {
  const p = state.products.find((x) => x.id === id);
  if (!p) return;
  state.currentProductId = id;
  const vs = variantsOf(id);
  const colors = [...new Set(vs.map((v) => v.color || ""))];
  state.selColor = colors.find((c) => vs.some((v) => (v.color || "") === c && v.stock > 0)) ?? colors[0] ?? "";
  const sizes = [...new Set(vs.filter((v) => (v.color || "") === state.selColor).map((v) => v.size || ""))];
  state.selSize = sizes.find((s) => vs.some((v) => (v.color || "") === state.selColor && (v.size || "") === s && v.stock > 0)) ?? sizes[0] ?? "";
  state.selQty = 1;
  renderProductDetail();
  showView("product");
  window.scrollTo(0, 0);
}
function selectedVariant() {
  return variantsOf(state.currentProductId).find(
    (v) => (v.color || "") === state.selColor && (v.size || "") === state.selSize) || null;
}
function renderProductDetail() {
  const p = state.products.find((x) => x.id === state.currentProductId);
  if (!p) return;
  const vs = variantsOf(p.id);
  const colors = [...new Set(vs.map((v) => v.color || ""))];
  const sizes = [...new Set(vs.filter((v) => (v.color || "") === state.selColor).map((v) => v.size || ""))];
  const sel = selectedVariant();
  if (sel && state.selQty > sel.stock) state.selQty = Math.max(1, sel.stock);
  const discount = sel && sel.compare_at_price && Number(sel.compare_at_price) > Number(sel.price);

  $("#productDetail").innerHTML =
    '<div class="detail"><div class="thumb">' + esc((p.name || "م").trim().charAt(0)) +
    (p.image_url ? '<img src="' + esc(p.image_url) + '" alt="" onerror="this.remove()">' : "") +
    (p.is_demo ? '<span class="chip demo">منتج تجريبي</span>' : "") + "</div>" +
    '<div class="detail-body"><h2>' + esc(p.name) + "</h2>" +
    '<div class="cat-name">' + esc(categoryName(p.category_id)) + "</div>" +
    (p.description ? '<p class="desc">' + esc(p.description) + "</p>" : "") +
    (sel ? '<div class="price" style="font-size:23px">' + money(sel.price) +
      (discount ? '<span class="old">' + money(sel.compare_at_price) + "</span>" : "") + "</div>" : "") +

    '<div class="option-label">اللون</div><div class="options">' +
    colors.map((c) => {
      const anyStock = vs.some((v) => (v.color || "") === c && v.stock > 0);
      return '<button class="option' + (c === state.selColor ? " selected" : "") + '" data-color="' + esc(c) + '"' +
        (anyStock ? "" : " disabled") + ">" + esc(c || "بدون لون") + (anyStock ? "" : " (نفد)") + "</button>";
    }).join("") + "</div>" +

    '<div class="option-label">المقاس</div><div class="options">' +
    sizes.map((s) => {
      const v = vs.find((x) => (x.color || "") === state.selColor && (x.size || "") === s);
      const out = !v || v.stock <= 0;
      return '<button class="option' + (s === state.selSize ? " selected" : "") + '" data-size="' + esc(s) + '"' +
        (out ? " disabled" : "") + ">" + esc(s || "واحد") + (out ? " (نفد)" : "") + "</button>";
    }).join("") + "</div>" +

    '<p class="stock-note' + (sel && sel.stock > 0 && sel.stock <= 3 ? " low" : "") + '">' +
    (!sel ? "اختر اللون والمقاس" : sel.stock <= 0 ? "هذا المقاس نافد حالياً"
      : "المتوفر: " + sel.stock + " قطعة") + "</p>" +

    '<div class="qty-row"><span class="option-label" style="margin:0">الكمية</span>' +
    '<div class="qty-ctrl"><button id="qtyMinus" aria-label="إنقاص">−</button><b id="qtyVal">' + state.selQty +
    '</b><button id="qtyPlus" aria-label="زيادة">+</button></div></div>' +

    '<button class="btn gold block" id="addToCartBtn"' + (!sel || sel.stock <= 0 ? " disabled" : "") +
    ">أضف إلى السلة</button>" +
    "</div></div>";

  $$("#productDetail [data-color]").forEach((b) => b.addEventListener("click", () => {
    state.selColor = b.dataset.color;
    const sz = [...new Set(variantsOf(p.id).filter((v) => (v.color || "") === state.selColor).map((v) => v.size || ""))];
    if (!sz.includes(state.selSize)) {
      state.selSize = sz.find((s) => variantsOf(p.id).some((v) => (v.color || "") === state.selColor && (v.size || "") === s && v.stock > 0)) ?? sz[0] ?? "";
    }
    state.selQty = 1;
    renderProductDetail();
  }));
  $$("#productDetail [data-size]").forEach((b) => b.addEventListener("click", () => {
    state.selSize = b.dataset.size; state.selQty = 1; renderProductDetail();
  }));
  const minus = $("#qtyMinus"), plus = $("#qtyPlus");
  if (minus) minus.addEventListener("click", () => { state.selQty = Math.max(1, state.selQty - 1); renderProductDetail(); });
  if (plus) plus.addEventListener("click", () => {
    const v = selectedVariant();
    state.selQty = Math.min(v ? v.stock : 1, state.selQty + 1);
    renderProductDetail();
  });
  const add = $("#addToCartBtn");
  if (add) add.addEventListener("click", () => {
    const v = selectedVariant();
    if (!v || v.stock <= 0) return;
    const existing = state.cart.find((i) => i.variant_id === v.id);
    const wanted = (existing ? existing.quantity : 0) + state.selQty;
    if (wanted > v.stock) { toast("الكمية المطلوبة أكبر من المتوفر (" + v.stock + ")", true); return; }
    if (existing) existing.quantity = wanted;
    else state.cart.push({ variant_id: v.id, quantity: state.selQty });
    saveJSON("aldhai_cart", state.cart);
    renderCartBadge();
    toast("أُضيف إلى السلة");
    showView("cart");
  });
}

/* ---------- السلة وإتمام الطلب ---------- */
function cartDetailed() {
  return state.cart.map((item) => {
    const v = state.variants.find((x) => x.id === item.variant_id);
    const p = v ? state.products.find((x) => x.id === v.product_id) : null;
    return { item, variant: v, product: p };
  }).filter((x) => x.variant && x.product);
}
function renderCartBadge() {
  const count = state.cart.reduce((s, i) => s + i.quantity, 0);
  const badge = $("#cartBadge");
  badge.textContent = count;
  badge.hidden = count === 0;
}
function renderCart() {
  const rows = cartDetailed();
  const box = $("#cartItems");
  const checkout = $("#checkoutBox");
  renderCartBadge();
  if (!rows.length) {
    box.innerHTML = '<div class="empty">سلتك فارغة.<br>تصفح المتجر وأضف ما يعجبك.</div>';
    checkout.innerHTML = "";
    return;
  }
  let subtotal = 0;
  box.innerHTML = '<div class="list">' + rows.map(({ item, variant, product }) => {
    const line = Number(variant.price) * item.quantity;
    subtotal += line;
    return '<div class="cart-item">' + thumbHTML(product, "cart-thumb") +
      '<div class="spacer"><h3>' + esc(product.name) + "</h3>" +
      '<div class="cat-name">' + esc(variant.color || "") +
      (variant.size ? " · مقاس " + esc(variant.size) : "") + "</div>" +
      '<div class="price">' + money(line) + "</div></div>" +
      '<div><div class="qty-ctrl"><button data-dec="' + esc(variant.id) + '">−</button><b>' +
      item.quantity + '</b><button data-inc="' + esc(variant.id) + '">+</button></div>' +
      '<button class="btn ghost small" data-remove="' + esc(variant.id) + '" style="margin-top:8px">حذف</button></div></div>';
  }).join("") + "</div>";

  const deliveryFee = Number(state.settings.delivery_fee || 0);
  checkout.innerHTML =
    '<form id="checkoutForm" class="card totals" style="margin-top:16px">' +
    '<h3 style="margin-top:0;color:var(--emerald)">إتمام الطلب — الدفع عند الاستلام</h3>' +
    '<label>الاسم الكامل<input id="coName" required autocomplete="name"></label>' +
    '<label>رقم الهاتف<input id="coPhone" required inputmode="tel" autocomplete="tel" dir="ltr" style="text-align:right"></label>' +
    '<label>طريقة الاستلام<select id="coMethod">' +
    '<option value="pickup">استلام من المحل — سوق العنان</option>' +
    '<option value="delivery">توصيل</option></select></label>' +
    '<div id="deliveryFields" hidden>' +
    '<label>المدينة / المنطقة<input id="coCity" placeholder="الجوف"></label>' +
    '<label>الحي<input id="coDistrict"></label>' +
    '<label>أقرب معلم<input id="coLandmark"></label></div>' +
    '<label>ملاحظات (اختياري)<textarea id="coNotes"></textarea></label>' +
    '<div class="row"><span>المجموع الفرعي</span><b>' + money(subtotal) + "</b></div>" +
    '<div class="row" id="deliveryFeeRow" hidden><span>رسوم التوصيل</span><b>' + money(deliveryFee) + "</b></div>" +
    '<div class="row grand"><span>الإجمالي عند الاستلام</span><span id="grandTotal">' + money(subtotal) + "</span></div>" +
    '<div id="checkoutError" class="error"></div>' +
    '<button class="btn primary block" type="submit" id="placeOrderBtn">تأكيد الطلب</button></form>';

  const method = $("#coMethod");
  const syncMethod = () => {
    const isDelivery = method.value === "delivery";
    $("#deliveryFields").hidden = !isDelivery;
    $("#deliveryFeeRow").hidden = !isDelivery;
    $("#grandTotal").textContent = money(subtotal + (isDelivery ? deliveryFee : 0));
  };
  method.addEventListener("change", syncMethod);
  syncMethod();

  $$("#cartItems [data-inc]").forEach((b) => b.addEventListener("click", () => changeQty(b.dataset.inc, 1)));
  $$("#cartItems [data-dec]").forEach((b) => b.addEventListener("click", () => changeQty(b.dataset.dec, -1)));
  $$("#cartItems [data-remove]").forEach((b) => b.addEventListener("click", () => {
    state.cart = state.cart.filter((i) => i.variant_id !== b.dataset.remove);
    saveJSON("aldhai_cart", state.cart); renderCart();
  }));
  $("#checkoutForm").addEventListener("submit", placeOrder);
}
function changeQty(variantId, delta) {
  const item = state.cart.find((i) => i.variant_id === variantId);
  const variant = state.variants.find((v) => v.id === variantId);
  if (!item || !variant) return;
  const next = item.quantity + delta;
  if (next <= 0) state.cart = state.cart.filter((i) => i.variant_id !== variantId);
  else if (next > variant.stock) { toast("المتوفر " + variant.stock + " فقط", true); return; }
  else item.quantity = next;
  saveJSON("aldhai_cart", state.cart);
  renderCart();
}
async function placeOrder(ev) {
  ev.preventDefault();
  const btn = $("#placeOrderBtn");
  const err = $("#checkoutError");
  err.textContent = "";
  btn.disabled = true;
  btn.textContent = "جارٍ إرسال الطلب…";
  try {
    const result = await rest("rpc/place_order", {
      method: "POST",
      body: {
        p_customer_name: $("#coName").value.trim(),
        p_phone: $("#coPhone").value.trim(),
        p_city: $("#coCity") ? $("#coCity").value.trim() : "",
        p_district: $("#coDistrict") ? $("#coDistrict").value.trim() : "",
        p_landmark: $("#coLandmark") ? $("#coLandmark").value.trim() : "",
        p_notes: $("#coNotes").value.trim(),
        p_delivery_method: $("#coMethod").value,
        p_items: state.cart.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity })),
      },
    });
    state.cart = [];
    saveJSON("aldhai_cart", state.cart);
    renderCartBadge();
    $("#successOrderNumber").textContent = "#" + result.order_number;
    $("#successTotal").textContent = "الإجمالي عند الاستلام: " + money(result.total);
    showView("success");
    loadStore();
  } catch (e) {
    err.textContent = friendlyError(e);
    btn.disabled = false;
    btn.textContent = "تأكيد الطلب";
  }
}
function friendlyError(e) {
  const m = String(e && e.message ? e.message : e);
  if (m.includes("insufficient stock")) return "عذراً، نفدت كمية أحد المنتجات أو قلّت عن المطلوب. حدّث الصفحة وراجع السلة.";
  if (m.includes("not available")) return "أحد المنتجات لم يعد متوفراً. حدّث الصفحة وراجع السلة.";
  if (m.includes("Invalid login credentials")) return "البريد الإلكتروني أو كلمة المرور غير صحيحة.";
  if (m.includes("invalid invite code")) return "رمز الدعوة غير صحيح. تأكد من الرمز الذي أعطاك إياه صاحب المحل وحاول مرة أخرى.";
  if (m.includes("User already registered") || m.includes("already been registered")) return "هذا البريد مسجل من قبل. سجّل الدخول به وأدخل رمز الدعوة في حقل رمز الدعوة.";
  if (m.includes("Password should be at least")) return "كلمة المرور قصيرة. اختر كلمة مرور من 6 أحرف على الأقل.";
  if (m.includes("Signups not allowed") || m.includes("signup is disabled")) return "تسجيل حسابات جديدة غير مفعّل حالياً. تواصل مع صاحب المحل.";
  if (m.includes("Email not confirmed")) return "بريدك غير مؤكد بعد. افتح رسالة التأكيد في بريدك ثم سجّل الدخول وأدخل رمز الدعوة.";
  if (m.includes("Failed to fetch") || m.includes("NetworkError")) return "تعذر الاتصال بالإنترنت. تحقق من الشبكة وحاول مرة أخرى.";
  return m;
}

/* ---------- التنقل ---------- */
function showView(name) {
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
  const navName = name === "product" || name === "success" ? "store"
    : name === "login" ? "admin" : name;
  $$(".bottom-nav button").forEach((b) =>
    b.classList.toggle("active", b.dataset.nav === navName ||
      (navName === "store" && b.dataset.nav === "offers" && state.activeCategory === "offers")));
  if (name === "cart") renderCart();
}
async function goAdmin() {
  if (await ensureSession()) {
    showView("admin");
    loadAdmin();
  } else {
    showView("login");
  }
}

/* ---------- الإدارة ---------- */
async function claimAdmin(code) {
  await rest("rpc/claim_admin", { method: "POST", admin: true, body: { p_code: code } });
}
function enterAdmin(message) {
  toast(message);
  showView("admin");
  loadAdmin();
}
async function login(ev) {
  ev.preventDefault();
  const err = $("#loginError");
  err.textContent = "";
  try {
    const data = await api("/auth/v1/token?grant_type=password", {
      method: "POST",
      body: { email: $("#loginEmail").value.trim(), password: $("#loginPassword").value },
    });
    state.session = normalizeSession(data);
    saveJSON("aldhai_session", state.session);
    $("#loginPassword").value = "";
    const code = $("#loginInviteCode").value.trim();
    if (code) {
      try {
        await claimAdmin(code);
        $("#loginInviteCode").value = "";
      } catch (e) {
        state.session = null;
        saveJSON("aldhai_session", null);
        err.textContent = friendlyError(e);
        return;
      }
    }
    enterAdmin("مرحباً بك في إدارة المحل");
  } catch (e) {
    err.textContent = friendlyError(e);
  }
}
async function registerAdmin(ev) {
  ev.preventDefault();
  const err = $("#registerError");
  err.textContent = "";
  const email = $("#registerEmail").value.trim();
  const password = $("#registerPassword").value;
  const code = $("#registerInviteCode").value.trim();
  if (!code) { err.textContent = "أدخل رمز الدعوة الذي أعطاك إياه صاحب المحل."; return; }
  try {
    const data = await api("/auth/v1/signup", {
      method: "POST",
      body: { email, password },
    });
    $("#registerPassword").value = "";
    if (data && data.access_token) {
      state.session = normalizeSession(data);
      saveJSON("aldhai_session", state.session);
      try {
        await claimAdmin(code);
      } catch (e) {
        state.session = null;
        saveJSON("aldhai_session", null);
        err.textContent = friendlyError(e) + " حسابك أُنشئ، فصحّح رمز الدعوة ثم سجّل الدخول وأدخل الرمز في حقل رمز الدعوة.";
        return;
      }
      $("#registerInviteCode").value = "";
      enterAdmin("تم إنشاء حساب المدير، مرحباً بك في إدارة المحل");
    } else {
      err.textContent = "تم إنشاء حسابك. افتح بريدك واضغط رابط تأكيد الإيميل، ثم ارجع وسجّل الدخول وأدخل رمز الدعوة في حقل رمز الدعوة.";
      $("#loginEmail").value = email;
      $("#loginInviteCode").value = code;
      showAuthForm("login");
    }
  } catch (e) {
    err.textContent = friendlyError(e);
  }
}
function showAuthForm(which) {
  $("#loginForm").hidden = which !== "login";
  $("#registerForm").hidden = which !== "register";
}
function logout() {
  state.session = null;
  saveJSON("aldhai_session", null);
  showView("store");
  toast("تم تسجيل الخروج");
}
async function loadAdmin() {
  const status = $("#adminStatus");
  status.textContent = "جارٍ تحميل بيانات الإدارة…";
  try {
    if (!(await ensureSession())) { showView("login"); return; }
    const [products, variants, orders] = await Promise.all([
      rest("products?select=*&order=created_at.desc", { admin: true }),
      rest("variants?select=*", { admin: true }),
      rest("orders?select=*,order_items(*)&order=created_at.desc&limit=200", { admin: true }),
    ]);
    state.adminProducts = products || [];
    state.adminVariants = variants || [];
    state.orders = orders || [];
    status.textContent = "";
    renderAdminStats();
    renderAdminProducts();
    renderAdminOrders();
    fillSettingsForm();
  } catch (e) {
    status.textContent = friendlyError(e);
  }
}
function renderAdminStats() {
  const newOrders = state.orders.filter((o) => o.status === "new").length;
  const sales = state.orders
    .filter((o) => !["cancelled", "returned"].includes(o.status))
    .reduce((s, o) => s + Number(o.total || 0), 0);
  const low = state.adminVariants.filter((v) => v.is_active && v.stock <= 3).length;
  $("#adminStats").innerHTML =
    '<div class="stat"><b>' + state.adminProducts.length + "</b><span>منتج</span></div>" +
    '<div class="stat' + (newOrders ? " warn" : "") + '"><b>' + newOrders + "</b><span>طلب جديد</span></div>" +
    '<div class="stat"><b>' + money(sales) + "</b><span>مبيعات مسجلة</span></div>" +
    '<div class="stat' + (low ? " warn" : "") + '"><b>' + low + "</b><span>مقاس/لون مخزونه منخفض</span></div>";
}
function adminVariantsOf(productId) {
  return state.adminVariants.filter((v) => v.product_id === productId);
}
function renderAdminProducts() {
  const box = $("#adminProductList");
  if (!state.adminProducts.length) {
    box.innerHTML = '<div class="empty">لا توجد منتجات بعد. اضغط «إضافة منتج» لبدء إضافة منتجات المحل.</div>';
    return;
  }
  box.innerHTML = state.adminProducts.map((p) => {
    const vs = adminVariantsOf(p.id);
    const stock = vs.reduce((s, v) => s + Number(v.stock || 0), 0);
    const prices = vs.map((v) => Number(v.price));
    const priceText = prices.length
      ? (Math.min(...prices) === Math.max(...prices) ? money(prices[0])
        : money(Math.min(...prices)) + " – " + money(Math.max(...prices))) : "بدون سعر";
    return '<div class="admin-item"><div class="row">' + thumbHTML(p, "cart-thumb") +
      '<div class="spacer"><h3>' + esc(p.name) + "</h3>" +
      '<div class="meta">' + esc(categoryName(p.category_id)) + " · " + priceText +
      " · المخزون " + stock + " · " + vs.length + " مقاس/لون</div>" +
      '<span class="pill' + (p.is_active ? "" : " off") + '">' + (p.is_active ? "ظاهر للزبائن" : "مخفي") + "</span> " +
      (p.is_demo ? '<span class="pill demo">تجريبي</span>' : "") + "</div></div>" +
      '<div class="row wrap" style="margin-top:12px">' +
      '<button class="btn small" data-edit="' + esc(p.id) + '">تعديل</button>' +
      '<button class="btn ghost small" data-toggle="' + esc(p.id) + '">' + (p.is_active ? "إخفاء" : "إظهار") + "</button>" +
      '<button class="btn danger-outline small" data-delete="' + esc(p.id) + '">حذف</button></div></div>';
  }).join("");
  $$("#adminProductList [data-edit]").forEach((b) =>
    b.addEventListener("click", () => openProductForm(b.dataset.edit)));
  $$("#adminProductList [data-toggle]").forEach((b) =>
    b.addEventListener("click", () => toggleProduct(b.dataset.toggle)));
  $$("#adminProductList [data-delete]").forEach((b) =>
    b.addEventListener("click", () => deleteProduct(b.dataset.delete)));
}
async function toggleProduct(id) {
  const p = state.adminProducts.find((x) => x.id === id);
  if (!p) return;
  try {
    await rest("products?id=eq." + encodeURIComponent(id), {
      method: "PATCH", admin: true,
      headers: { Prefer: "return=minimal" },
      body: { is_active: !p.is_active, updated_at: new Date().toISOString() },
    });
    toast(p.is_active ? "أُخفي المنتج عن الزبائن" : "أصبح المنتج ظاهراً للزبائن");
    await loadAdmin(); loadStore();
  } catch (e) { toast(friendlyError(e), true); }
}
async function deleteProduct(id) {
  const p = state.adminProducts.find((x) => x.id === id);
  if (!confirm("حذف منتج «" + (p ? p.name : "") + "» نهائياً؟")) return;
  try {
    await rest("products?id=eq." + encodeURIComponent(id), { method: "DELETE", admin: true });
    toast("حُذف المنتج");
    $("#productFormBox").innerHTML = "";
    await loadAdmin(); loadStore();
  } catch (e) { toast(friendlyError(e), true); }
}
async function deleteDemoProducts() {
  const count = state.adminProducts.filter((p) => p.is_demo).length;
  if (!count) { toast("لا توجد منتجات تجريبية"); return; }
  if (!confirm("حذف كل المنتجات التجريبية (" + count + ") نهائياً؟ لن تتأثر منتجات المحل الحقيقية.")) return;
  try {
    await rest("products?is_demo=eq.true", { method: "DELETE", admin: true });
    toast("حُذفت المنتجات التجريبية");
    $("#productFormBox").innerHTML = "";
    await loadAdmin(); loadStore();
  } catch (e) { toast(friendlyError(e), true); }
}

function variantRowHTML(v) {
  v = v || {};
  return '<div class="variant-row" data-variant-id="' + esc(v.id || "") + '">' +
    '<label>اللون<input class="v-color" value="' + esc(v.color || "") + '" placeholder="أبيض"></label>' +
    '<label>المقاس<input class="v-size" value="' + esc(v.size || "") + '" placeholder="M"></label>' +
    '<label>السعر<input class="v-price" type="number" min="0" step="any" required value="' + esc(v.price ?? "") + '"></label>' +
    '<label>السعر قبل الخصم<input class="v-compare" type="number" min="0" step="any" value="' + esc(v.compare_at_price ?? "") + '"></label>' +
    '<label>الكمية<input class="v-stock" type="number" min="0" step="1" required value="' + esc(v.stock ?? 0) + '"></label>' +
    '<div style="align-self:end"><button type="button" class="btn danger-outline small v-remove">حذف المقاس</button></div></div>';
}
function openProductForm(productId) {
  state.editingProductId = productId || null;
  state.pendingImageFile = null;
  const p = productId ? state.adminProducts.find((x) => x.id === productId) : null;
  state.pendingImageUrl = p ? (p.image_url || null) : null;
  const vs = p ? adminVariantsOf(p.id) : [{}];
  $("#productFormBox").innerHTML =
    '<form id="productForm" class="card" style="margin-top:14px">' +
    "<h3 style=\"margin-top:0;color:var(--emerald)\">" + (p ? "تعديل منتج" : "إضافة منتج جديد") + "</h3>" +
    '<label>اسم المنتج<input id="pfName" required value="' + esc(p ? p.name : "") + '"></label>' +
    '<label>القسم<select id="pfCategory">' +
    state.categories.map((c) => '<option value="' + esc(c.id) + '"' +
      (p && p.category_id === c.id ? " selected" : "") + ">" + esc(c.name) + "</option>").join("") +
    "</select></label>" +
    '<label>الوصف<textarea id="pfDescription">' + esc(p ? p.description : "") + "</textarea></label>" +
    '<label>صورة المنتج<input id="pfImage" type="file" accept="image/*"></label>' +
    '<img id="pfPreview" class="image-preview" alt="معاينة الصورة"' +
    (state.pendingImageUrl ? ' src="' + esc(state.pendingImageUrl) + '" style="display:block"' : "") + ">" +
    '<label class="check"><input id="pfActive" type="checkbox"' + (!p || p.is_active ? " checked" : "") +
    "> ظاهر للزبائن</label>" +
    '<div class="option-label">المقاسات والألوان والأسعار والكميات</div>' +
    '<div id="variantRows">' + vs.map(variantRowHTML).join("") + "</div>" +
    '<button type="button" class="btn ghost small" id="addVariantBtn">+ إضافة لون/مقاس</button>' +
    '<div id="productFormError" class="error"></div>' +
    '<div class="row wrap" style="margin-top:12px">' +
    '<button class="btn primary" type="submit" id="saveProductBtn">حفظ المنتج</button>' +
    '<button class="btn ghost" type="button" id="cancelProductBtn">إلغاء</button></div></form>';
  $("#productFormBox").scrollIntoView({ behavior: "smooth" });

  $("#addVariantBtn").addEventListener("click", () => {
    $("#variantRows").insertAdjacentHTML("beforeend", variantRowHTML({}));
    bindVariantRemove();
  });
  bindVariantRemove();
  $("#cancelProductBtn").addEventListener("click", () => { $("#productFormBox").innerHTML = ""; });
  $("#pfImage").addEventListener("change", (ev) => {
    const file = ev.target.files && ev.target.files[0];
    state.pendingImageFile = file || null;
    if (file) {
      const img = $("#pfPreview");
      img.src = URL.createObjectURL(file);
      img.style.display = "block";
    }
  });
  $("#productForm").addEventListener("submit", saveProduct);
}
function bindVariantRemove() {
  $$("#variantRows .v-remove").forEach((b) => {
    b.onclick = () => {
      if ($$("#variantRows .variant-row").length <= 1) { toast("يجب بقاء مقاس واحد على الأقل", true); return; }
      b.closest(".variant-row").remove();
    };
  });
}
async function compressImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("اختر ملف صورة");
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const maxSide = 1200;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 500 * 1024) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), "image/jpeg", 0.82));
}
async function uploadImage(file) {
  const blob = await compressImage(file);
  const ext = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
  const path = Date.now() + "-" + Math.random().toString(36).slice(2, 10) + "." + ext;
  await api("/storage/v1/object/product-images/" + path, {
    method: "POST", admin: true, body: blob,
    headers: { "Content-Type": blob.type || "image/jpeg", "x-upsert": "true" },
  });
  return SUPABASE_URL + "/storage/v1/object/public/product-images/" + path;
}
async function saveProduct(ev) {
  ev.preventDefault();
  const btn = $("#saveProductBtn");
  const err = $("#productFormError");
  err.textContent = "";
  const rows = $$("#variantRows .variant-row").map((row) => ({
    id: row.dataset.variantId || null,
    color: $(".v-color", row).value.trim(),
    size: $(".v-size", row).value.trim(),
    price: Number($(".v-price", row).value),
    compare_at_price: $(".v-compare", row).value === "" ? null : Number($(".v-compare", row).value),
    stock: parseInt($(".v-stock", row).value, 10),
  }));
  if (!rows.length || rows.some((r) => !(r.price >= 0) || !(r.stock >= 0))) {
    err.textContent = "تحقق من الأسعار والكميات في كل مقاس.";
    return;
  }
  const seen = new Set();
  for (const r of rows) {
    const key = r.color + "|" + r.size;
    if (seen.has(key)) { err.textContent = "يوجد لون ومقاس مكرران: " + r.color + " / " + r.size; return; }
    seen.add(key);
  }
  btn.disabled = true;
  btn.textContent = "جارٍ الحفظ…";
  try {
    let imageUrl = state.pendingImageUrl;
    if (state.pendingImageFile) imageUrl = await uploadImage(state.pendingImageFile);
    const payload = {
      name: $("#pfName").value.trim(),
      category_id: $("#pfCategory").value || null,
      description: $("#pfDescription").value.trim(),
      image_url: imageUrl,
      is_active: $("#pfActive").checked,
      updated_at: new Date().toISOString(),
    };
    let productId = state.editingProductId;
    if (productId) {
      await rest("products?id=eq." + encodeURIComponent(productId), {
        method: "PATCH", admin: true, headers: { Prefer: "return=minimal" }, body: payload,
      });
    } else {
      payload.is_demo = false;
      const created = await rest("products", {
        method: "POST", admin: true, headers: { Prefer: "return=representation" }, body: payload,
      });
      productId = created[0].id;
    }
    const keptIds = rows.filter((r) => r.id).map((r) => r.id);
    const removed = adminVariantsOf(productId).filter((v) => !keptIds.includes(v.id));
    for (const v of removed) {
      await rest("variants?id=eq." + encodeURIComponent(v.id), { method: "DELETE", admin: true });
    }
    for (const r of rows) {
      const body = {
        product_id: productId, color: r.color, size: r.size, price: r.price,
        compare_at_price: r.compare_at_price, stock: r.stock, is_active: true,
      };
      if (r.id) {
        await rest("variants?id=eq." + encodeURIComponent(r.id), {
          method: "PATCH", admin: true, headers: { Prefer: "return=minimal" }, body,
        });
      } else {
        await rest("variants", { method: "POST", admin: true, headers: { Prefer: "return=minimal" }, body });
      }
    }
    toast("حُفظ المنتج");
    $("#productFormBox").innerHTML = "";
    await loadAdmin(); loadStore();
  } catch (e) {
    err.textContent = friendlyError(e);
    btn.disabled = false;
    btn.textContent = "حفظ المنتج";
  }
}

function renderAdminOrders() {
  const box = $("#adminOrderList");
  if (!state.orders.length) {
    box.innerHTML = '<div class="empty">لا توجد طلبات بعد. ستظهر هنا طلبات الزبائن فور وصولها.</div>';
    return;
  }
  box.innerHTML = state.orders.map((o) => {
    const when = new Date(o.created_at).toLocaleString("ar-YE", { dateStyle: "medium", timeStyle: "short" });
    const items = (o.order_items || []).map((i) =>
      "<li>" + esc(i.product_name) +
      (i.color ? " — " + esc(i.color) : "") + (i.size ? " — مقاس " + esc(i.size) : "") +
      " × " + i.quantity + " = " + money(i.line_total) + "</li>").join("");
    const address = [o.city, o.district, o.landmark].filter(Boolean).join("، ");
    return '<div class="order-item"><div class="order-head">' +
      "<b>طلب #" + esc(o.order_number) + "</b>" +
      '<span class="pill">' + esc(STATUS_LABELS[o.status] || o.status) + "</span></div>" +
      '<div class="meta" style="color:var(--muted);line-height:1.9">' +
      esc(o.customer_name) + ' · <span dir="ltr">' + esc(o.phone) + "</span><br>" +
      (o.delivery_method === "delivery" ? "توصيل" + (address ? ": " + esc(address) : "") : "استلام من المحل") +
      "<br>" + esc(when) +
      (o.notes ? "<br>ملاحظات: " + esc(o.notes) : "") + "</div>" +
      '<ul class="order-items">' + items + "</ul>" +
      '<div class="row wrap"><b>الإجمالي: ' + money(o.total) + "</b>" +
      (Number(o.delivery_fee) ? '<span class="muted">(منها توصيل ' + money(o.delivery_fee) + ")</span>" : "") +
      '<span class="spacer"></span>' +
      '<select class="status-select" data-order-status="' + esc(o.id) + '">' +
      Object.keys(STATUS_LABELS).map((s) =>
        '<option value="' + s + '"' + (o.status === s ? " selected" : "") + ">" + STATUS_LABELS[s] + "</option>").join("") +
      "</select></div></div>";
  }).join("");
  $$("#adminOrderList [data-order-status]").forEach((sel) =>
    sel.addEventListener("change", async () => {
      try {
        await rest("rpc/set_order_status", {
          method: "POST", admin: true,
          body: { p_order_id: sel.dataset.orderStatus, p_status: sel.value },
        });
        toast("حُدّثت حالة الطلب");
        await loadAdmin(); loadStore();
      } catch (e) {
        toast(friendlyError(e), true);
        loadAdmin();
      }
    }));
}
function fillSettingsForm() {
  $("#setShopName").value = state.settings.shop_name || "";
  $("#setShopLocation").value = state.settings.shop_location || "";
  $("#setCurrency").value = state.settings.currency || "ر.ي";
  $("#setDeliveryFee").value = state.settings.delivery_fee ?? 0;
}
async function saveSettings(ev) {
  ev.preventDefault();
  const rows = [
    { key: "shop_name", value: $("#setShopName").value.trim() },
    { key: "shop_location", value: $("#setShopLocation").value.trim() },
    { key: "currency", value: $("#setCurrency").value.trim() || "ر.ي" },
    { key: "delivery_fee", value: Number($("#setDeliveryFee").value || 0) },
  ];
  try {
    await rest("settings?on_conflict=key", {
      method: "POST", admin: true,
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: rows,
    });
    toast("حُفظت الإعدادات");
    await loadStore();
    fillSettingsForm();
  } catch (e) { toast(friendlyError(e), true); }
}

async function changePassword(ev) {
  ev.preventDefault();
  const status = $("#changePasswordStatus");
  const password = $("#newPassword").value;
  if (!password || password.length < 6) {
    status.textContent = "كلمة المرور قصيرة: اكتب 6 أحرف على الأقل.";
    toast("كلمة المرور قصيرة: اكتب 6 أحرف على الأقل.", true);
    return;
  }
  status.textContent = "جارٍ تغيير كلمة المرور…";
  try {
    if (!(await ensureSession()) || !authToken()) {
      throw new Error("انتهت الجلسة. سجّل الدخول من جديد ثم حاول مرة أخرى.");
    }
    await api("/auth/v1/user", { method: "PUT", admin: true, body: { password } });
    $("#newPassword").value = "";
    status.textContent = "تم تغيير كلمة المرور بنجاح. استخدمها في تسجيل الدخول القادم.";
    toast("تم تغيير كلمة المرور بنجاح");
  } catch (e) {
    status.textContent = "تعذر تغيير كلمة المرور: " + friendlyError(e);
    toast(friendlyError(e), true);
  }
}

/* ---------- بدء التشغيل ---------- */
function init() {
  $$(".bottom-nav button").forEach((b) => b.addEventListener("click", () => {
    const nav = b.dataset.nav;
    if (nav === "store") { state.activeCategory = "all"; renderTabs(); renderProducts(); showView("store"); }
    else if (nav === "offers") { state.activeCategory = "offers"; renderTabs(); renderProducts(); showView("store"); }
    else if (nav === "cart") showView("cart");
    else if (nav === "admin") goAdmin();
    window.scrollTo(0, 0);
  }));
  $$("[data-back]").forEach((b) => b.addEventListener("click", () => showView("store")));
  $("#searchInput").addEventListener("input", (e) => { state.search = e.target.value; renderProducts(); });
  $("#refreshBtn").addEventListener("click", () => { loadStore(); toast("جارٍ التحديث…"); });
  $("#successHomeBtn").addEventListener("click", () => showView("store"));
  $("#loginForm").addEventListener("submit", login);
  $("#registerForm").addEventListener("submit", registerAdmin);
  $("#showLoginBtn").addEventListener("click", () => showAuthForm("login"));
  $("#showRegisterBtn").addEventListener("click", () => showAuthForm("register"));
  $("#logoutBtn").addEventListener("click", logout);
  $("#addProductBtn").addEventListener("click", () => openProductForm(null));
  $("#deleteDemoBtn").addEventListener("click", deleteDemoProducts);
  $("#settingsForm").addEventListener("submit", saveSettings);
  $("#changePasswordForm").addEventListener("submit", changePassword);
  $$("#adminTabs .tab").forEach((b) => b.addEventListener("click", () => {
    $$("#adminTabs .tab").forEach((x) => x.classList.toggle("active", x === b));
    $$(".admin-pane").forEach((p) => p.classList.toggle("active", p.id === "admin-" + b.dataset.adminTab));
  }));
  renderCartBadge();
  loadStore();
}
document.addEventListener("DOMContentLoaded", init);
