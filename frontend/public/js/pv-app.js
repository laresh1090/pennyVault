/* ==================================================
   PennyVault - merchant dashboard (app.html)
   Sandbox mode reads the PV.data TEST store.
   Live mode shows empty states until the API is connected.
   "Backend hook" marks where API calls go.
   ================================================== */
(function () {
  'use strict';
  var $ = PV.$, $$ = PV.$$, naira = PV.naira, esc = PV.esc;

  var merchant = PV.store('pv_merchant') || {};
  var idSuffix = (merchant.merchantId || 'pv_test_xyz').replace(/^pv_(test|live)_/, '');
  var mode = new URLSearchParams(location.search).get('mode') || PV.store('pv_mode') || 'sandbox';
  var planFilter = 'all', planQuery = '';

  /* plans visible in the current mode */
  function plans() { return mode === 'sandbox' ? PV.data.plans() : []; } // Backend hook: GET /plans?mode=live

  /* ---------- workspace ---------- */
  function renderWorkspace() {
    var name = merchant.business || 'Your Business';
    $$('[data-ws-name]').forEach(function (el) { el.textContent = name; });
    $$('[data-ws-initials]').forEach(function (el) { el.textContent = PV.initials(name); });
    $$('[data-ws-email]').forEach(function (el) { el.textContent = merchant.email || '-'; });
    var bank = merchant.bank || 'No bank added';
    $$('[data-bank]').forEach(function (el) { el.textContent = bank; });
    var acct = merchant.account ? '•••• ' + String(merchant.account).slice(-4) : '-';
    $$('[data-bank-acct-short]').forEach(function (el) { el.textContent = acct; });
    $$('[data-bank-acct]').forEach(function (el) { el.textContent = merchant.account ? acct + ' · ' + (merchant.business || '') : 'Add your bank in Settings'; });
    $$('[data-b]').forEach(function (el) { if (merchant[el.getAttribute('data-b')]) el.value = merchant[el.getAttribute('data-b')]; });
  }

  /* ---------- mode ---------- */
  function setMode(m, announce) {
    mode = m;
    PV.store('pv_mode', m);
    document.body.classList.toggle('mode-sandbox', m === 'sandbox');
    $$('.d-mode button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-mode') === m); });
    var mid = 'pv_' + (m === 'live' ? 'live' : 'test') + '_' + idSuffix;
    $$('[data-mid]').forEach(function (el) { el.textContent = mid; });
    $('[data-live-note]').style.display = m === 'live' ? 'block' : 'none';
    // Backend hook: swap credentials server-side
    if (announce) PV.toast(m === 'live' ? 'Live mode on. Your script now uses live keys.' : 'Sandbox mode on. Test keys active.');
    rerender();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.d-mode button, [data-set-mode]');
    if (!b) return;
    e.preventDefault();
    var m = b.getAttribute('data-mode') || b.getAttribute('data-set-mode');
    if (m !== mode) setMode(m, true);
  });

  /* ---------- overview ---------- */
  function renderOverview() {
    var ps = plans();
    var active = ps.filter(function (p) { return p.status === 'active'; });
    var collected = ps.reduce(function (s, p) { return s + PV.paidAmount(p); }, 0);
    var outstanding = active.reduce(function (s, p) { return s + (p.total - PV.paidAmount(p)); }, 0);
    var in30 = new Date(); in30.setDate(in30.getDate() + 30);
    var upcoming = [];
    active.forEach(function (p) {
      PV.schedule(p).forEach(function (r) { if (r.state !== 'paid' && r.due <= in30) upcoming.push({ p: p, r: r }); });
    });
    upcoming.sort(function (a, b) { return a.r.due - b.r.due; });

    $('[data-ov=collected]').textContent = naira(collected);
    $('[data-ov=active]').textContent = active.length;
    $('[data-ov=completed]').textContent = ps.filter(function (p) { return p.status === 'completed'; }).length + ' completed';
    $('[data-ov=upcoming]').textContent = naira(upcoming.reduce(function (s, u) { return s + u.r.amount; }, 0));
    $('[data-ov=outstanding]').textContent = naira(outstanding);
    $('[data-ov-note]').textContent = mode === 'sandbox' ? 'test data' : 'live';
    $('[data-count-plans]').textContent = ps.length;

    $('[data-ov-upcoming]').innerHTML = upcoming.length ? upcoming.slice(0, 5).map(function (u) {
      return '<a href="#plan/' + u.p.id + '" class="d-flex align-items-center gap-3 py-2 border-bottom">' +
        '<span class="d-avatar" style="width:36px;height:36px;font-size:13px">' + PV.initials(u.p.buyer.name) + '</span>' +
        '<div class="flex-grow-1"><b class="text-dark d-block fs-14">' + esc(u.p.buyer.name) + '</b><span class="fs-13">' + PV.date(u.r.due) + ' &middot; payment ' + u.r.n + ' of ' + u.p.months + '</span></div>' +
        '<b class="text-dark">' + naira(u.r.amount) + '</b></a>';
    }).join('') : '<div class="d-empty p-3"><div class="d-empty-icon"><i class="fa-regular fa-calendar"></i></div><h4>Nothing due</h4><p>Upcoming customer payments will appear here.</p></div>';

    // get started checklist
    var events = mode === 'sandbox' ? PV.data.events() : [];
    var steps = [
      { t: 'Create your business profile', s: 'Business name, industry and currency', done: !!merchant.business, href: 'onboarding.html' },
      { t: 'Add your bank for payouts', s: 'We create your Paystack subaccount', done: !!merchant.bank, href: '#settings' },
      { t: 'Run a test checkout', s: 'Try the customer flow in sandbox mode', done: PV.data.plans().length > 0, href: '#sandbox' },
      { t: 'Install the script and go live', s: 'Paste the script tag, then switch to live', done: mode === 'live', href: '#settings' }
    ];
    var n = steps.filter(function (s) { return s.done; }).length;
    $('[data-gs-count]').textContent = n + ' of ' + steps.length + ' done';
    $('[data-gs-bar]').style.width = (n / steps.length * 100) + '%';
    $('[data-gs]').innerHTML = steps.map(function (s, i) {
      return '<li class="' + (s.done ? 'done' : '') + '"><span class="d-dot">' + (s.done ? '<i class="fa-regular fa-check"></i>' : i + 1) + '</span>' +
        '<div class="d-step-text"><b>' + s.t + '</b><span>' + s.s + '</span></div>' +
        (s.done ? '<span class="d-badge green">Done</span>' : '<a class="d-btn sm" href="' + s.href + '">Start</a>') + '</li>';
    }).join('');

    $('[data-ov-activity-empty]').style.display = events.length ? 'none' : 'block';
    $('[data-ov-activity]').innerHTML = events.slice(0, 6).map(function (ev) {
      return '<tr><td style="width:40px"><span style="width:32px;height:32px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:' + (ev.ok ? 'rgba(14,143,98,.1);color:var(--primary-color)' : 'rgba(214,69,69,.1);color:var(--d-red)') + '"><i class="fa-regular ' + (ev.ok ? 'fa-check' : 'fa-xmark') + '"></i></span></td>' +
        '<td><b class="text-dark">' + esc(ev.type) + '</b><div class="fs-13">' + esc(ev.text) + '</div></td><td class="num fs-13">' + new Date(ev.t).toLocaleString('en-GB') + '</td></tr>';
    }).join('');
  }

  /* ---------- installments ---------- */
  function renderPlans() {
    var all = plans();
    var rows = all.filter(function (p) {
      if (planFilter !== 'all' && p.status !== planFilter) return false;
      if (planQuery) { var h = (p.buyer.name + ' ' + p.item + ' ' + p.id).toLowerCase(); if (h.indexOf(planQuery) < 0) return false; }
      return true;
    });
    $('[data-plans-empty]').style.display = rows.length ? 'none' : 'block';
    $('[data-plans-empty-title]').textContent = all.length ? 'No plans match' : (mode === 'live' ? 'No live plans yet' : 'No installment plans yet');
    $('[data-plans]').innerHTML = rows.map(function (p) {
      var pct = Math.round(p.paid / p.months * 100);
      return '<tr class="click" data-href="#plan/' + p.id + '"><td><b class="text-dark d-block">' + esc(p.buyer.name) + '</b><span class="fs-13">' + esc(p.buyer.phone) + '</span></td>' +
        '<td>' + esc(p.item) + '<div class="fs-13">' + p.id + '</div></td><td class="num strong">' + naira(p.total) + '</td>' +
        '<td style="min-width:150px"><div class="d-progress mb-1"><span style="width:' + pct + '%"></span></div><span class="fs-13">' + p.paid + ' of ' + p.months + ' paid</span></td>' +
        '<td>' + PV.nextDue(p) + '</td><td>' + PV.statusBadge(p) + '</td></tr>';
    }).join('');
  }
  $('[data-plan-filter]').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    planFilter = b.getAttribute('data-f');
    $$('button', this).forEach(function (x) { x.classList.toggle('active', x === b); });
    renderPlans();
  });
  $('[data-plan-search]').addEventListener('input', function () { planQuery = this.value.trim().toLowerCase(); renderPlans(); });
  $('[data-search]').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    planQuery = this.value.trim().toLowerCase();
    $('[data-plan-search]').value = this.value;
    location.hash = '#installments';
    renderPlans();
  });
  document.addEventListener('click', function (e) {
    var tr = e.target.closest('tr[data-href]');
    if (tr) location.hash = tr.getAttribute('data-href');
  });

  function renderPlanDetail(id) {
    var p = mode === 'sandbox' ? PV.data.get(id) : null;
    var box = $('[data-plan-detail]');
    if (!p) { box.innerHTML = '<div class="d-card"><div class="d-empty"><div class="d-empty-icon"><i class="fa-regular fa-circle-question"></i></div><h4>Plan not found</h4><p>It may belong to the other mode, or has been reset.</p></div></div>'; return; }
    var left = p.total - PV.paidAmount(p);
    box.innerHTML =
      '<div class="d-head"><div><h2>' + esc(p.item) + '</h2><p>Plan ' + p.id + ' &middot; started ' + PV.date(p.start) + '</p></div>' +
      '<div class="d-flex gap-2 align-items-center">' + PV.statusBadge(p) +
      (p.status === 'active' ? '<button class="d-btn" data-remind="' + p.id + '"><i class="fa-regular fa-paper-plane"></i> Send reminder</button><button class="d-btn danger" data-cancel="' + p.id + '">Cancel plan</button>' : '') + '</div></div>' +
      '<div class="row g-3">' +
        '<div class="col-lg-4"><div class="d-card d-card-body mb-3"><h4 class="mb-3">Customer</h4>' +
          '<div class="d-flex align-items-center gap-3 mb-3"><span class="d-avatar">' + PV.initials(p.buyer.name) + '</span><div><b class="text-dark d-block">' + esc(p.buyer.name) + '</b><span class="fs-13">Verified by OTP</span></div></div>' +
          '<div class="d-kv"><div><small>Phone</small><b>' + esc(p.buyer.phone) + '</b></div><div><small>Email</small><b>' + esc(p.buyer.email) + '</b></div></div>' +
          '<a class="d-link fs-14 d-inline-block mt-3" href="#customer/' + encodeURIComponent(p.buyer.phone) + '">View customer <i class="fa-regular fa-arrow-right"></i></a></div>' +
          '<div class="d-card d-card-body"><h4 class="mb-3">Summary</h4><div class="d-kv"><div><small>Total</small><b>' + naira(p.total) + '</b></div><div><small>Monthly</small><b>' + naira(p.total / p.months) + '</b></div><div><small>Paid</small><b>' + naira(PV.paidAmount(p)) + '</b></div><div><small>Remaining</small><b>' + naira(left) + '</b></div></div></div></div>' +
        '<div class="col-lg-8"><div class="d-card mb-3"><div class="d-card-head"><h4>Payment schedule</h4><span class="fs-13">' + p.paid + ' of ' + p.months + ' paid</span></div><div class="d-card-body">' + PV.timeline(p) + '</div></div>' +
          '<div class="d-card"><div class="d-card-head"><h4>Payments received</h4></div><div class="d-table-wrap"><table class="d-table"><thead><tr><th>Date</th><th>Payment</th><th>Reference</th><th class="num">Amount</th></tr></thead><tbody>' +
          (p.payments || []).map(function (x) { return '<tr><td>' + PV.date(x.date) + '</td><td>' + (x.payoff ? 'Early payoff' : 'Payment ' + x.n) + '</td><td><code>' + x.ref + '</code></td><td class="num strong">' + naira(x.amount) + '</td></tr>'; }).join('') +
          '</tbody></table></div></div></div>' +
      '</div>';
  }
  document.addEventListener('click', function (e) {
    var t;
    if ((t = e.target.closest('[data-remind]'))) {
      // Backend hook: POST /plans/:id/remind
      PV.data.log('reminder.sent', t.getAttribute('data-remind') + ' - payment reminder emailed');
      PV.toast('Reminder sent to the customer');
    }
    if ((t = e.target.closest('[data-cancel]'))) {
      if (!confirm('Cancel this plan? The customer will not be charged again.')) return;
      // Backend hook: POST /plans/:id/cancel
      PV.data.update(t.getAttribute('data-cancel'), function (p) { p.status = 'cancelled'; });
      PV.data.log('installment.cancelled', t.getAttribute('data-cancel') + ' cancelled by merchant');
      renderPlanDetail(t.getAttribute('data-cancel'));
      PV.toast('Plan cancelled');
    }
  });

  /* ---------- customers ---------- */
  function customers() {
    var map = {};
    plans().forEach(function (p) {
      var k = p.buyer.phone || p.buyer.email;
      if (!map[k]) map[k] = { key: k, buyer: p.buyer, plans: [] };
      map[k].plans.push(p);
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }
  function renderCustomers() {
    var cs = customers();
    $('[data-customers-empty]').style.display = cs.length ? 'none' : 'block';
    $('[data-customers]').innerHTML = cs.map(function (c) {
      var paid = c.plans.reduce(function (s, p) { return s + PV.paidAmount(p); }, 0);
      var owed = c.plans.filter(function (p) { return p.status === 'active'; }).reduce(function (s, p) { return s + p.total - PV.paidAmount(p); }, 0);
      return '<tr class="click" data-href="#customer/' + encodeURIComponent(c.key) + '"><td class="strong"><span class="d-avatar me-2" style="width:32px;height:32px;font-size:12px">' + PV.initials(c.buyer.name) + '</span>' + esc(c.buyer.name) + '</td>' +
        '<td>' + esc(c.buyer.phone) + '</td><td>' + esc(c.buyer.email) + '</td><td class="num">' + c.plans.length + '</td><td class="num strong">' + naira(paid) + '</td><td class="num">' + naira(owed) + '</td></tr>';
    }).join('');
  }
  function renderCustomer(key) {
    key = decodeURIComponent(key || '');
    var c = customers().filter(function (x) { return x.key === key; })[0];
    var box = $('[data-customer-detail]');
    if (!c) { box.innerHTML = '<div class="d-card"><div class="d-empty"><div class="d-empty-icon"><i class="fa-regular fa-user"></i></div><h4>Customer not found</h4></div></div>'; return; }
    box.innerHTML = '<div class="d-head"><div class="d-flex align-items-center gap-3"><span class="d-avatar" style="width:56px;height:56px;font-size:18px">' + PV.initials(c.buyer.name) + '</span><div><h2>' + esc(c.buyer.name) + '</h2><p>' + esc(c.buyer.phone) + ' &middot; ' + esc(c.buyer.email) + '</p></div></div></div>' +
      '<div class="d-card"><div class="d-card-head"><h4>Plans</h4></div><div class="d-table-wrap"><table class="d-table"><thead><tr><th>Item</th><th class="num">Total</th><th>Paid</th><th>Next due</th><th>Status</th></tr></thead><tbody>' +
      c.plans.map(function (p) { return '<tr class="click" data-href="#plan/' + p.id + '"><td class="strong">' + esc(p.item) + '<div class="fs-13 fw-normal">' + p.id + '</div></td><td class="num">' + naira(p.total) + '</td><td>' + p.paid + ' of ' + p.months + '</td><td>' + PV.nextDue(p) + '</td><td>' + PV.statusBadge(p) + '</td></tr>'; }).join('') +
      '</tbody></table></div></div>';
  }

  /* ---------- payouts ---------- */
  function renderPayouts() {
    var rows = [];
    plans().forEach(function (p) { (p.payments || []).forEach(function (x) { rows.push({ p: p, x: x }); }); });
    rows.sort(function (a, b) { return new Date(b.x.date) - new Date(a.x.date); });
    $('[data-po=collected]').textContent = naira(rows.reduce(function (s, r) { return s + r.x.amount; }, 0));
    $('[data-po=count]').textContent = rows.length;
    $('[data-po-note]').textContent = mode === 'sandbox' ? 'test data, not settled' : 'live';
    $('[data-payouts-empty]').style.display = rows.length ? 'none' : 'block';
    $('[data-payouts]').innerHTML = rows.map(function (r) {
      return '<tr><td>' + PV.date(r.x.date) + '</td><td class="strong">' + esc(r.p.buyer.name) + '</td><td>' + esc(r.p.item) + '</td><td><code>' + r.x.ref + '</code></td><td class="num strong">' + naira(r.x.amount) + '</td><td><span class="d-badge amber">Test</span></td></tr>';
    }).join('');
  }

  /* ---------- settings ---------- */
  $('[data-action=save-business]').addEventListener('click', function () {
    $$('[data-b]').forEach(function (el) { merchant[el.getAttribute('data-b')] = el.value.trim(); });
    PV.store('pv_merchant', merchant); // Backend hook: PATCH /merchant
    renderWorkspace();
    PV.toast('Business details saved');
  });
  $('[data-lengths]').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    if (b.classList.contains('active') && $$('.active', this).length === 1) { PV.toast('Keep at least one plan length'); return; }
    b.classList.toggle('active');
  });
  $('[data-action=save-rules]').addEventListener('click', function () { PV.toast('Plan rules saved'); }); // Backend hook
  var wh = $('[data-webhook]');
  wh.value = PV.store('pv_webhook') || '';
  $('[data-action=save-webhook]').addEventListener('click', function () {
    if (wh.value && !/^https:\/\//.test(wh.value)) { wh.classList.add('is-invalid'); PV.toast('Use an https:// URL'); return; }
    wh.classList.remove('is-invalid');
    PV.store('pv_webhook', wh.value); // Backend hook
    PV.toast('Webhook endpoint saved');
  });
  $$('[data-action=soon]').forEach(function (b) { b.addEventListener('click', function () { PV.toast('Available once the backend is connected'); }); });
  $('[data-action=export]').addEventListener('click', function () {
    var ps = plans();
    if (!ps.length) { PV.toast('No plans to export yet'); return; }
    var csv = 'Plan ID,Customer,Phone,Item,Total,Months,Paid,Status\n' + ps.map(function (p) {
      return [p.id, p.buyer.name, p.buyer.phone, p.item, p.total, p.months, p.paid, p.status].map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\n');
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'pennyvault-plans-' + mode + '.csv';
    a.click();
  });

  /* ---------- sandbox ---------- */
  function renderLog() {
    var ev = PV.data.events();
    $('[data-log]').innerHTML = ev.length ? ev.map(function (e) {
      return '<div class="ev"><span class="tm">' + new Date(e.t).toLocaleTimeString('en-GB') + '</span><span class="ty">' + esc(e.type) + '</span><span>' + esc(e.text) + '</span><span class="' + (e.ok ? 'ok' : 'err') + '">' + (e.ok ? '200' : 'failed') + '</span></div>';
    }).join('') : '<div class="none">No events yet. Open a test checkout to see webhooks fire.</div>';
  }
  var tPrice = $('#t-price');
  tPrice.addEventListener('input', function () { var n = PV.num(tPrice.value); tPrice.value = n ? n.toLocaleString('en-NG') : ''; });
  $('[data-action=open-checkout]').addEventListener('click', function () {
    if (mode !== 'sandbox') { PV.toast('Switch to sandbox to run tests'); return; }
    var url = 'checkout.html?item=' + encodeURIComponent($('#t-item').value || 'Test product') + '&price=' + PV.num(tPrice.value) + '&merchant=' + encodeURIComponent(merchant.business || 'Test Store');
    window.open(url, '_blank');
  });
  $('[data-action=sim-next]').addEventListener('click', function () {
    if (mode !== 'sandbox') { PV.toast('Switch to sandbox to run tests'); return; }
    var p = PV.data.plans().filter(function (x) { return x.status === 'active'; })[0];
    if (!p) { PV.toast('Create a test plan first'); return; }
    p = PV.data.pay(p.id);
    PV.data.log('payment.successful', 'Payment ' + p.paid + ' of ' + p.months + ' - ' + naira(p.total / p.months));
    if (p.status === 'completed') PV.data.log('installment.completed', p.id + ' fully paid');
    rerender();
    PV.toast('Payment collected');
  });
  $('[data-action=refresh-log]').addEventListener('click', function () { rerender(); });
  $('[data-action=reset]').addEventListener('click', function () {
    if (!confirm('Delete all test plans and events in this browser?')) return;
    PV.data.clear(); rerender(); PV.toast('Test data cleared');
  });
  // pick up plans created in the checkout tab
  window.addEventListener('storage', function (e) { if (e.key === 'pv_test_plans' || e.key === 'pv_test_events') rerender(); });
  window.addEventListener('focus', function () { rerender(); });

  /* ---------- products (Installments / Affiliates / Harjota) ---------- */
  // Accounts created before the product picker existed only had Installments.
  // Backend hook: GET /account/products, POST /account/products/{key}
  var PRODUCTS = [
    { key: 'installments', name: 'Installments', icon: 'fa-calendar-check', href: '#installments', live: true, blurb: 'Customers pay over 3 to 6 months.' },
    { key: 'affiliates', name: 'Affiliates', icon: 'fa-user-group', href: '#affiliates', live: false, blurb: 'Sign up, track and pay affiliates.' },
    { key: 'harjota', name: 'Harjota', icon: 'fa-chart-line', href: '#harjota', live: false, blurb: 'Weekly profit and loss across every outlet.' }
  ];
  function enabled() { return merchant.products && merchant.products.length ? merchant.products : ['installments']; }
  function isOn(key) { return enabled().indexOf(key) > -1; }
  function enable(key) {
    if (isOn(key)) return;
    merchant.products = enabled().concat(key);
    PV.store('pv_merchant', merchant);
    var p = PRODUCTS.filter(function (x) { return x.key === key; })[0];
    PV.toast(p.live ? p.name + ' is on.' : "You're on the " + p.name + " early access list.");
    rerender();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-enable]');
    if (!b) return;
    e.preventDefault();
    enable(b.getAttribute('data-enable'));
  });

  // early-access products a Harlero admin has opened for this business (admin.html)
  function granted(key) { return (merchant.access || []).indexOf(key) > -1; }
  function statusOf(p) {
    if (!isOn(p.key)) return { cls: '', text: 'Not turned on' };
    if (p.live) return { cls: 'on', text: 'Active' };
    return granted(p.key) ? { cls: 'on', text: 'Access granted' } : { cls: 'wait', text: 'On the early access list' };
  }

  function renderProducts() {
    $('[data-products]').innerHTML = PRODUCTS.map(function (p) {
      var on = isOn(p.key), st = statusOf(p);
      var status = '<span class="d-pstatus ' + st.cls + '">' + st.text + '</span>';
      var action = on ? '<a class="d-link fs-13" href="' + p.href + '">Open <i class="fa-regular fa-arrow-right"></i></a>'
        : '<button class="d-btn sm" data-enable="' + p.key + '">' + (p.live ? 'Turn on' : 'Join early access') + '</button>';
      return '<div class="col-lg-4"><div class="d-card d-product' + (on ? ' on' : '') + '">' +
        '<div class="d-product-top"><span class="d-chip"><i class="fa-regular ' + p.icon + '"></i></span>' + status + '</div>' +
        '<h4>' + p.name + '</h4><p>' + p.blurb + '</p>' + action + '</div></div>';
    }).join('');
    $$('[data-off]').forEach(function (el) { el.style.display = isOn(el.getAttribute('data-off')) ? 'none' : ''; });

    // Settings > Products tab
    var list = $('[data-products-settings]');
    if (list) list.innerHTML = PRODUCTS.map(function (p) {
      var on = isOn(p.key), st = statusOf(p);
      var right = on
        ? '<span class="d-pstatus ' + st.cls + '">' + st.text + '</span>'
        : '<button class="d-btn sm" data-enable="' + p.key + '">' + (p.live ? 'Turn on' : 'Join early access') + '</button>';
      return '<div class="d-row-toggle d-prow"><div class="d-flex align-items-center gap-3"><span class="d-chip"><i class="fa-regular ' + p.icon + '"></i></span>' +
        '<div><b>' + p.name + (p.live ? '' : ' <span class="d-soon">Early access</span>') + '</b><span>' + p.blurb + '</span></div></div>' + right + '</div>';
    }).join('');
  }

  function renderEarly(key) {
    var box = $('[data-early="' + key + '"]');
    var p = PRODUCTS.filter(function (x) { return x.key === key; })[0];
    box.innerHTML = isOn(key) && granted(key)
      ? '<div class="d-early-icon on"><i class="fa-regular fa-rocket-launch"></i></div><div><h4>' + p.name + ' is open for your account</h4>' +
        '<p>The PennyVault team has opened early access for <b>' + esc(merchant.business || 'your business') + '</b>. We\'ll walk you through setup on a short call. Look out for an email at <b>' + esc(merchant.email || 'your inbox') + '</b>.</p>' +
        '<a class="d-btn primary" href="contact.html?topic=' + key + '"><i class="fa-regular fa-calendar"></i> Book a setup call</a></div>'
      : isOn(key)
      ? '<div class="d-early-icon on"><i class="fa-regular fa-circle-check"></i></div><div><h4>You\'re on the ' + p.name + ' early access list</h4>' +
        '<p>We\'ll email <b>' + esc(merchant.email || 'you') + '</b> as soon as it opens for your account. Your PennyVault script tag is already in place, so there\'s nothing to install.</p></div>'
      : '<div class="d-early-icon"><i class="fa-regular ' + p.icon + '"></i></div><div><h4>' + p.name + ' isn\'t turned on yet</h4>' +
        '<p>' + p.blurb + ' Join early access and we\'ll set it up with you before launch.</p>' +
        '<button class="d-btn primary" data-enable="' + key + '"><i class="fa-regular fa-plus"></i> Join early access</button></div>';
  }

  /* ---------- routing ---------- */
  var current = { view: 'overview', param: '' };
  function rerender() { onRoute(current.view, current.param); }
  function onRoute(view, param) {
    current = { view: view, param: param };
    renderOverview(); // keeps counts fresh
    renderProducts();
    if (view === 'affiliates' || view === 'harjota') renderEarly(view);
    if (view === 'installments') renderPlans();
    if (view === 'plan') renderPlanDetail(param);
    if (view === 'customers') renderCustomers();
    if (view === 'customer') renderCustomer(param);
    if (view === 'payouts') renderPayouts();
    if (view === 'sandbox') renderLog();
  }

  renderWorkspace();
  PV.router('overview', onRoute);
  setMode(mode, false);
})();
