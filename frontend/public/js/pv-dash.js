/* ==================================================
   PennyVault - shared dashboard helpers
   Used by app.html, admin.html, account.html, checkout.html

   PV.data is a browser-only TEST store (localStorage). It only
   ever holds plans you create yourself in sandbox mode
   (test checkout or the merchant sandbox). Backend hook:
   replace PV.data with real API calls.
   ================================================== */
(function () {
  'use strict';

  var PV = window.PV = window.PV || {};

  PV.$ = function (s, c) { return (c || document).querySelector(s); };
  PV.$$ = function (s, c) { return Array.prototype.slice.call((c || document).querySelectorAll(s)); };
  PV.naira = function (n) { return '₦' + Math.round(n || 0).toLocaleString('en-NG'); };
  PV.num = function (v) { return parseFloat(String(v).replace(/[^0-9.]/g, '')) || 0; };
  PV.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  PV.date = function (d) { return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
  PV.store = function (k, v) {
    try {
      if (v === undefined) return JSON.parse(localStorage.getItem(k));
      if (v === null) return localStorage.removeItem(k);
      localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { return null; }
  };
  PV.initials = function (name) {
    return String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('');
  };

  /* ---------- toast ---------- */
  var toastTimer;
  PV.toast = function (msg) {
    var el = PV.$('[data-toast]');
    if (!el) return;
    el.innerHTML = '<i class="fa-regular fa-circle-check"></i>' + PV.esc(msg);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
  };

  /* ---------- router: #view or #view/param ---------- */
  PV.router = function (fallback, onRoute) {
    function run() {
      var parts = (location.hash || '#' + fallback).slice(1).split('/');
      var view = parts[0], param = parts.slice(1).join('/');
      if (!PV.$('#view-' + view)) { view = fallback; param = ''; }
      PV.$$('.d-view').forEach(function (s) { s.classList.toggle('active', s.id === 'view-' + view); });
      PV.$$('[data-nav]').forEach(function (a) {
        var keys = a.getAttribute('data-nav').split(' ');
        a.classList.toggle('active', keys.indexOf(view) > -1);
      });
      document.body.classList.remove('nav-open');
      window.scrollTo(0, 0);
      if (onRoute) onRoute(view, param);
    }
    window.addEventListener('hashchange', run);
    run();
    return run;
  };

  /* ---------- tabs: [data-tabs] > .d-tabs button[data-tab] + .d-pane#id ---------- */
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.d-tabs button[data-tab], .d-pills button[data-tab]');
    if (!b) return;
    var group = b.closest('[data-tabs]');
    PV.$$('[data-tab]', group).forEach(function (x) { x.classList.toggle('active', x === b); });
    PV.$$('.d-pane', group).forEach(function (p) { p.classList.toggle('active', p.id === b.getAttribute('data-tab')); });
  });

  /* ---------- nav toggle (mobile) ---------- */
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-action=nav]')) document.body.classList.toggle('nav-open');
  });

  /* ---------- drawer ---------- */
  PV.openDrawer = function (id) {
    PV.$('#' + id).classList.add('show');
    PV.$('.d-overlay').classList.add('show');
  };
  PV.closeDrawer = function () {
    PV.$$('.d-drawer.show').forEach(function (d) { d.classList.remove('show'); });
    var o = PV.$('.d-overlay'); if (o) o.classList.remove('show');
  };
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-close]') || e.target.classList.contains('d-overlay')) PV.closeDrawer();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') PV.closeDrawer(); });

  /* ---------- copy ---------- */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-copy]');
    if (!btn) return;
    e.preventDefault();
    var src = btn.getAttribute('data-copy');
    var el = src ? PV.$(src) : btn.closest('.pv-code, .d-key').querySelector('pre, span');
    var text = el ? (el.value || el.textContent).trim() : '';
    var done = function () { PV.toast('Copied to clipboard'); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done);
    else {
      var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (err) { /* ignore */ }
      document.body.removeChild(ta); done();
    }
  });

  /* ---------- test data store ---------- */
  PV.data = {
    plans: function () { return PV.store('pv_test_plans') || []; },
    save: function (plans) { PV.store('pv_test_plans', plans); },
    add: function (p) {
      var plans = PV.data.plans();
      p.id = p.id || 'PLN-' + Math.random().toString(36).slice(2, 8).toUpperCase();
      p.start = p.start || new Date().toISOString();
      p.paid = p.paid == null ? 1 : p.paid;
      p.status = p.status || 'active';
      p.payments = p.payments || [{ n: 1, amount: p.total / p.months, date: p.start, ref: 'TRX-' + Math.random().toString(36).slice(2, 10).toUpperCase() }];
      plans.unshift(p);
      PV.data.save(plans);
      return p;
    },
    get: function (id) { return PV.data.plans().filter(function (p) { return p.id === id; })[0]; },
    update: function (id, fn) {
      var plans = PV.data.plans();
      plans.forEach(function (p) { if (p.id === id) fn(p); });
      PV.data.save(plans);
    },
    pay: function (id) {
      var paid;
      PV.data.update(id, function (p) {
        if (p.paid >= p.months || p.status !== 'active') return;
        p.paid++;
        p.payments.push({ n: p.paid, amount: p.total / p.months, date: new Date().toISOString(), ref: 'TRX-' + Math.random().toString(36).slice(2, 10).toUpperCase() });
        if (p.paid >= p.months) p.status = 'completed';
        paid = p;
      });
      return paid;
    },
    payOff: function (id) {
      var done;
      PV.data.update(id, function (p) {
        if (p.status !== 'active') return;
        var left = p.months - p.paid;
        if (left <= 0) return;
        p.payments.push({ n: p.months, amount: (p.total / p.months) * left, date: new Date().toISOString(), ref: 'TRX-' + Math.random().toString(36).slice(2, 10).toUpperCase(), payoff: true });
        p.paid = p.months; p.status = 'completed'; done = p;
      });
      return done;
    },
    clear: function () { PV.store('pv_test_plans', null); PV.store('pv_test_events', null); },
    events: function () { return PV.store('pv_test_events') || []; },
    log: function (type, text, ok) {
      var ev = PV.data.events();
      ev.unshift({ t: new Date().toISOString(), type: type, text: text, ok: ok !== false });
      PV.store('pv_test_events', ev.slice(0, 200));
    }
  };

  /* schedule rows for a plan */
  PV.schedule = function (p) {
    var rows = [], start = new Date(p.start), each = p.total / p.months;
    for (var i = 1; i <= p.months; i++) {
      var due = new Date(start.getFullYear(), start.getMonth() + i - 1, start.getDate());
      var state = i <= p.paid ? 'paid' : (i === p.paid + 1 && p.status === 'active' ? 'next' : 'upcoming');
      rows.push({ n: i, due: due, amount: each, state: state });
    }
    return rows;
  };
  PV.timeline = function (p) {
    return '<ul class="d-timeline">' + PV.schedule(p).map(function (r) {
      var label = r.state === 'paid' ? 'Paid' : r.state === 'next' ? 'Next payment' : 'Upcoming';
      return '<li class="' + r.state + '"><span class="d-tl-dot">' + (r.state === 'paid' ? '<i class="fa-regular fa-check"></i>' : '') + '</span>' +
        '<div class="d-tl-text"><b>Payment ' + r.n + ' of ' + p.months + '</b><span>' + label + ' &middot; ' + PV.date(r.due) + '</span></div>' +
        '<span class="d-tl-amt">' + PV.naira(r.amount) + '</span></li>';
    }).join('') + '</ul>';
  };
  PV.statusBadge = function (p) {
    if (p.status === 'completed') return '<span class="d-badge blue">Completed</span>';
    if (p.status === 'cancelled') return '<span class="d-badge red">Cancelled</span>';
    return '<span class="d-badge green">Active</span>';
  };
  PV.nextDue = function (p) {
    var n = PV.schedule(p).filter(function (r) { return r.state === 'next'; })[0];
    return n ? PV.date(n.due) : '-';
  };
  PV.paidAmount = function (p) { return (p.total / p.months) * p.paid; };
})();
