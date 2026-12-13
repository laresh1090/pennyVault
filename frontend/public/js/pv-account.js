/* ==================================================
   PennyVault - customer portal (account.html)
   Passwordless sign-in, plans, schedule, pay next,
   pay off early, receipts, card, profile.
   Uses the PV.data TEST store until the API exists.
   ================================================== */
(function () {
  'use strict';
  var $ = PV.$, $$ = PV.$$;

  var buyer = PV.store('pv_buyer');
  var signin = $('[data-signin]'), portal = $('[data-portal]');

  /* ---------- sign in ---------- */
  function showSignin() {
    signin.style.display = 'flex';
    portal.style.display = 'none';
  }
  function sstep(name) {
    $$('[data-sstep]').forEach(function (s) { s.classList.toggle('active', s.getAttribute('data-sstep') === name); });
  }
  $('[data-s=send]').addEventListener('click', function () {
    var v = $('#s-id').value.trim();
    if (v.length < 5) { $('#s-id').classList.add('is-invalid'); return; }
    $('#s-id').classList.remove('is-invalid');
    // Backend hook: POST /customer/otp
    $('[data-s-id-out]').textContent = v;
    sstep('otp');
  });
  $('[data-s=back]').addEventListener('click', function () { sstep('id'); });
  $('[data-s=verify]').addEventListener('click', function () {
    // Backend hook: POST /customer/otp/verify
    if ($('#s-otp').value.trim() !== '123456') { $('#s-otp').classList.add('is-invalid'); return; }
    var id = $('#s-id').value.trim();
    var match = PV.data.plans().filter(function (p) { return p.buyer && (p.buyer.phone === id || p.buyer.email === id); })[0];
    buyer = match ? match.buyer : (id.indexOf('@') > 0 ? { name: '', email: id, phone: '' } : { name: '', phone: id, email: '' });
    PV.store('pv_buyer', buyer);
    start();
  });

  $('[data-action=signout]').addEventListener('click', function (e) {
    e.preventDefault();
    PV.store('pv_buyer', null);
    location.hash = '';
    location.reload();
  });

  /* ---------- data for this customer ---------- */
  function myPlans() {
    return PV.data.plans().filter(function (p) {
      return p.buyer && buyer && ((buyer.phone && p.buyer.phone === buyer.phone) || (buyer.email && p.buyer.email === buyer.email));
    });
  }

  /* ---------- renderers ---------- */
  function renderHeader() {
    var first = (buyer.name || '').split(' ')[0] || 'there';
    $$('[data-b-first]').forEach(function (el) { el.textContent = first; });
    $('[data-b-initials]').textContent = PV.initials(buyer.name || buyer.email || buyer.phone);
  }

  function renderPlans() {
    var plans = myPlans();
    var active = plans.filter(function (p) { return p.status === 'active'; });
    var remaining = active.reduce(function (s, p) { return s + (p.total - PV.paidAmount(p)); }, 0);
    $('[data-b-remaining]').textContent = PV.naira(remaining);
    $('[data-b-active]').textContent = active.length;
    $('[data-b-completed]').textContent = (plans.length - active.length) + ' completed';

    var nexts = active.map(function (p) { var n = PV.schedule(p).filter(function (r) { return r.state === 'next'; })[0]; return n && { p: p, r: n }; })
      .filter(Boolean).sort(function (a, b) { return a.r.due - b.r.due; });
    $('[data-b-next-amt]').textContent = nexts.length ? PV.naira(nexts[0].r.amount) : '₦0';
    $('[data-b-next-date]').textContent = nexts.length ? 'Due ' + PV.date(nexts[0].r.due) + ' - ' + nexts[0].p.item : 'Nothing due';

    $('[data-b-plans-empty]').style.display = plans.length ? 'none' : 'block';
    $('[data-b-plans]').innerHTML = plans.map(function (p) {
      var pct = Math.round(p.paid / p.months * 100);
      return '<a class="c-plan" href="#plan/' + p.id + '">' +
        '<span class="c-plan-icon"><i class="fa-regular fa-bag-shopping"></i></span>' +
        '<div class="c-plan-main"><b>' + PV.esc(p.item) + '</b><span class="fs-13">' + PV.esc(p.merchant || 'Store') + ' &middot; ' + p.id + '</span>' +
        '<div class="d-progress mt-2" style="max-width:280px"><span style="width:' + pct + '%"></span></div></div>' +
        '<div class="c-plan-meta"><small>Paid</small><b>' + p.paid + ' of ' + p.months + '</b></div>' +
        '<div class="c-plan-meta"><small>Next payment</small><b>' + PV.nextDue(p) + '</b></div>' +
        PV.statusBadge(p) + '</a>';
    }).join('');
  }

  function renderPlan(id) {
    var p = PV.data.get(id);
    var box = $('[data-b-plan]');
    if (!p) { box.innerHTML = '<div class="d-card"><div class="d-empty"><div class="d-empty-icon"><i class="fa-regular fa-circle-question"></i></div><h4>Plan not found</h4><p>This plan may have been removed.</p></div></div>'; return; }
    var each = p.total / p.months, left = p.total - PV.paidAmount(p), pct = Math.round(p.paid / p.months * 100);
    var active = p.status === 'active';
    box.innerHTML =
      '<div class="d-head"><div><h2>' + PV.esc(p.item) + '</h2><p>' + PV.esc(p.merchant || 'Store') + ' &middot; Plan ' + p.id + ' &middot; started ' + PV.date(p.start) + '</p></div>' + PV.statusBadge(p) + '</div>' +
      '<div class="row g-3">' +
        '<div class="col-lg-5">' +
          '<div class="d-card d-card-body mb-3 d-hero-card">' +
            '<div class="fs-14">Remaining balance</div><div class="d-val" style="font-family:var(--heading-font);font-size:36px;font-weight:600">' + PV.naira(left) + '</div>' +
            '<div class="d-progress my-3" style="background:rgba(255,255,255,.2)"><span style="width:' + pct + '%;background:#6FE0B4"></span></div>' +
            '<div class="fs-14">' + p.paid + ' of ' + p.months + ' payments made &middot; ' + PV.naira(PV.paidAmount(p)) + ' paid</div>' +
          '</div>' +
          '<div class="d-card d-card-body">' +
            '<div class="d-kv mb-3"><div><small>Total price</small><b>' + PV.naira(p.total) + '</b></div><div><small>Monthly</small><b>' + PV.naira(each) + '</b></div><div><small>Next payment</small><b>' + PV.nextDue(p) + '</b></div><div><small>Card</small><b>•••• 4081</b></div></div>' +
            (active ? '<button class="d-btn primary block mb-2" data-pay-next="' + p.id + '"><i class="fa-regular fa-credit-card"></i> Pay next installment (' + PV.naira(each) + ')</button>' +
                      '<button class="d-btn block" data-pay-off="' + p.id + '"><i class="fa-regular fa-flag-checkered"></i> Pay off early (' + PV.naira(left) + ')</button>'
                    : '<div class="text-center fs-14"><i class="fa-regular fa-circle-check id-color me-1"></i> This plan is fully paid.</div>') +
          '</div>' +
        '</div>' +
        '<div class="col-lg-7"><div class="d-card"><div class="d-card-head"><h4>Payment schedule</h4></div><div class="d-card-body">' + PV.timeline(p) + '</div></div></div>' +
      '</div>';
  }

  function renderPayments() {
    var rows = [];
    myPlans().forEach(function (p) { (p.payments || []).forEach(function (pay) { rows.push({ p: p, pay: pay }); }); });
    rows.sort(function (a, b) { return new Date(b.pay.date) - new Date(a.pay.date); });
    $('[data-b-payments-empty]').style.display = rows.length ? 'none' : 'block';
    $('[data-b-payments]').innerHTML = rows.map(function (r) {
      return '<tr><td>' + PV.date(r.pay.date) + '</td><td class="strong">' + PV.esc(r.p.item) + '</td><td>' + (r.pay.payoff ? 'Early payoff' : 'Payment ' + r.pay.n + ' of ' + r.p.months) + '</td>' +
        '<td><code>' + r.pay.ref + '</code></td><td class="num strong">' + PV.naira(r.pay.amount) + '</td>' +
        '<td class="num"><button class="d-btn sm" data-receipt="' + r.pay.ref + '"><i class="fa-regular fa-download"></i> Receipt</button></td></tr>';
    }).join('');
  }

  function renderCard() {
    var has = myPlans().length > 0;
    $('[data-b-card]').innerHTML = has
      ? '<h4 class="mb-3">Saved card</h4><div class="d-key mb-3" style="font-family:var(--body-font)"><i class="fa-brands fa-cc-visa fs-24 me-2" style="color:#1A1F71"></i><span><b>Visa •••• 4081</b> &middot; test card</span></div>' +
        '<button class="d-btn" data-action="update-card"><i class="fa-regular fa-pen"></i> Update card</button>'
      : '<div class="d-empty p-3"><div class="d-empty-icon"><i class="fa-regular fa-credit-card"></i></div><h4>No card saved</h4><p>Your card is saved when you make your first installment payment.</p></div>';
  }

  function renderProfile() {
    $('#p-name').value = buyer.name || '';
    $('#p-phone').value = buyer.phone || '';
    $('#p-email').value = buyer.email || '';
  }

  /* ---------- actions ---------- */
  document.addEventListener('click', function (e) {
    var t;
    if ((t = e.target.closest('[data-pay-next]'))) {
      // Backend hook: POST /plans/:id/pay
      var p = PV.data.pay(t.getAttribute('data-pay-next'));
      if (p) {
        PV.data.log('payment.successful', 'Payment ' + p.paid + ' of ' + p.months + ' - ' + PV.naira(p.total / p.months));
        if (p.status === 'completed') PV.data.log('installment.completed', p.id + ' fully paid');
        PV.toast('Payment successful');
      }
      renderPlan(t.getAttribute('data-pay-next'));
    }
    if ((t = e.target.closest('[data-pay-off]'))) {
      // Backend hook: POST /plans/:id/payoff
      var q = PV.data.payOff(t.getAttribute('data-pay-off'));
      if (q) { PV.data.log('installment.completed', q.id + ' paid off early'); PV.toast('Plan paid off. Well done!'); }
      renderPlan(t.getAttribute('data-pay-off'));
    }
    if ((t = e.target.closest('[data-receipt]'))) PV.toast('Receipt ' + t.getAttribute('data-receipt') + ' will download once the backend is connected.');
    if (e.target.closest('[data-action=update-card]')) PV.toast('You will be taken to Paystack to update your card.');
    if (e.target.closest('[data-action=save-profile]')) {
      buyer.name = $('#p-name').value.trim(); buyer.phone = $('#p-phone').value.trim(); buyer.email = $('#p-email').value.trim();
      PV.store('pv_buyer', buyer); renderHeader();
      PV.toast('Profile saved');
    }
  });

  /* ---------- start ---------- */
  function start() {
    signin.style.display = 'none';
    portal.style.display = 'block';
    renderHeader();
    PV.router('plans', function (view, param) {
      if (view === 'plans') renderPlans();
      if (view === 'plan') renderPlan(param);
      if (view === 'payments') renderPayments();
      if (view === 'cards') renderCard();
      if (view === 'profile') renderProfile();
    });
  }

  if (buyer) start(); else showSignin();
})();
