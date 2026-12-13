/* ==================================================
   PennyVault - guest site scripts
   (calculator, copy buttons, onboarding wizard, sign-in)
   Backend calls are marked "Backend hook".
   ================================================== */
(function () {
  'use strict';

  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  function naira(n) { return '₦' + Math.round(n).toLocaleString('en-NG'); }
  function toNumber(v) { return parseFloat(String(v).replace(/[^0-9.]/g, '')) || 0; }

  /* ---------- copy buttons ---------- */
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-copy]');
    if (!btn) return;
    e.preventDefault();
    var pre = btn.closest('.pv-code').querySelector('pre');
    var text = pre ? pre.textContent.trim() : '';
    var done = function () {
      var old = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(function () { btn.textContent = old; }, 1500);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done);
    } else {
      var ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (err) { /* ignore */ }
      document.body.removeChild(ta); done();
    }
  });

  /* ---------- installment calculator (homepage) ---------- */
  var calc = $('[data-pv-calc]');
  if (calc) {
    var priceIn = $('[name=price]', calc);
    var monthBtns = $$('[data-months]', calc);
    var months = 3;

    var render = function () {
      var price = toNumber(priceIn.value);
      var monthly = price / months;
      var amt = $('[data-out=monthly]', calc);
      amt.textContent = naira(monthly);
      amt.classList.remove('bump'); void amt.offsetWidth; amt.classList.add('bump'); // replay bump animation
      $('[data-out=months]', calc).textContent = months;
      var bars = $('[data-out=bars]', calc); // one bar per payment, first is paid today
      if (bars) bars.innerHTML = new Array(months + 1).join('<i></i>').replace('<i>', '<i class="on">');
      var list = $('[data-out=schedule]', calc); // optional schedule list
      if (!list) return;
      var html = '', d = new Date();
      for (var i = 1; i <= months; i++) {
        var due = new Date(d.getFullYear(), d.getMonth() + i - 1, d.getDate());
        var label = i === 1 ? 'Today' : due.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        html += '<li><span>Payment ' + i + ' &middot; ' + label + '</span><b>' + naira(monthly) + '</b></li>';
      }
      list.innerHTML = html;
    };

    priceIn.addEventListener('input', function () {
      var n = toNumber(priceIn.value);
      priceIn.value = n ? n.toLocaleString('en-NG') : '';
      render();
    });
    monthBtns.forEach(function (b) {
      b.addEventListener('click', function () {
        months = parseInt(b.getAttribute('data-months'), 10);
        monthBtns.forEach(function (x) { x.classList.toggle('active', x === b); });
        render();
      });
    });
    render();
  }

  /* ---------- onboarding wizard ---------- */
  var wiz = $('[data-pv-wizard]');
  if (wiz) {
    var form = $('form', wiz);
    var step = 1;
    var total = $$('.pv-pane', form).length; // Products, Business, Payouts, Install
    var PAYOUT_STEP = 3;
    var PRODUCTS = {
      installments: { name: 'Installments', icon: 'fa-calendar-check', status: 'Active in sandbox', live: true },
      affiliates: { name: 'Affiliates', icon: 'fa-user-group', status: "Early access: we'll email you when it opens", live: false },
      harjota: { name: 'Harjota', icon: 'fa-chart-line', status: "Early access: we'll email you when it opens", live: false }
    };
    var picked = function () { var v = $('[name=products]', form).value; return v ? v.split(',') : []; };
    // the payout step is only needed when money moves (Installments or Affiliates)
    var needsBank = function () { return picked().some(function (p) { return p !== 'harjota'; }); };
    var steps = $$('.pv-steps li', wiz);
    var back = $('[data-wiz=back]', wiz);
    var next = $('[data-wiz=next]', wiz);
    var nav = $('[data-wiz-nav]', wiz);
    var CUR = { NG: 'NGN', GH: 'GHS', KE: 'KES', ZA: 'ZAR' };

    $('[name=country]', form).addEventListener('change', function () {
      $('[name=currency]', form).value = CUR[this.value] || 'NGN';
    });
    $('[name=account]', form).addEventListener('input', function () {
      this.value = this.value.replace(/\D/g, '');
    });
    // tile pickers (e.g. industry) write into a hidden input
    $$('[data-choices]', form).forEach(function (group) {
      var input = $('[name=' + group.getAttribute('data-choices') + ']', form);
      group.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        $$('button', group).forEach(function (x) { x.classList.toggle('active', x === b); });
        input.value = b.getAttribute('data-v');
        group.classList.remove('is-invalid');
      });
    });

    // product picker: multi-select, writes a comma list into the hidden "products" input
    var picks = $('[data-picks=products]', form);
    var syncPicks = function () {
      var vals = $$('button.active', picks).map(function (b) { return b.getAttribute('data-v'); });
      $('[name=products]', form).value = vals.join(',');
      picks.classList.remove('is-invalid');
      var skip = vals.length && !needsBank();
      var li = $('[data-step-payout]', wiz);
      if (li) li.classList.toggle('skipped', !!skip);
      var note = $('[data-payout-note]', wiz);
      if (note) note.textContent = skip ? 'Not needed for Harjota' : 'Where your money settles';
    };
    picks.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      b.classList.toggle('active');
      syncPicks();
    });
    // preselect from ?product=affiliates (links from product and pricing pages)
    var want = (location.search.match(/[?&]product=([a-z]+)/) || [])[1];
    $$('button', picks).forEach(function (b) { if (b.getAttribute('data-v') === want) b.classList.add('active'); });
    syncPicks();

    var valid = function (n) {
      var ok = true;
      $$('[data-step="' + n + '"] [required]', form).forEach(function (f) {
        var bad = !f.value.trim() || (f.type === 'email' && f.value.indexOf('@') < 1) || (f.name === 'account' && f.value.length !== 10);
        var target = f.type === 'hidden' ? f.previousElementSibling : f;
        target.classList.toggle('is-invalid', bad);
        if (bad) ok = false;
      });
      return ok;
    };

    var show = function (n) {
      step = n;
      $$('.pv-pane', form).forEach(function (p) { p.classList.toggle('active', +p.getAttribute('data-step') === n); });
      steps.forEach(function (li, i) {
        li.classList.toggle('active', i + 1 === n);
        li.classList.toggle('done', i + 1 < n);
      });
      back.style.visibility = n === 1 ? 'hidden' : 'visible';
      nav.style.display = n === total ? 'none' : 'flex';
      var lastInput = needsBank() ? total - 1 : PAYOUT_STEP - 1;
      next.textContent = n === lastInput ? 'Create Account' : 'Continue';
      var bar = $('[data-onb-bar]', wiz);
      if (bar) bar.style.width = (n / total * 100) + '%';
      if ((n > 1 || back.dataset.used) && wiz.getBoundingClientRect().top < 0) window.scrollTo({ top: wiz.getBoundingClientRect().top + window.scrollY - 120, behavior: 'smooth' });
    };

    var finish = function () {
      // Backend hook: create merchant + return real merchant ID.
      var slug = $('[name=business]', form).value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12) || 'merchant';
      var mid = 'pv_test_' + slug;
      var profile = {
        business: $('[name=business]', form).value.trim(),
        industry: $('[name=industry]', form).value,
        email: $('[name=email]', form).value.trim(),
        country: $('[name=country]', form).value,
        currency: $('[name=currency]', form).value,
        bank: $('[name=bank]', form).value.trim(),
        account: needsBank() ? $('[name=account]', form).value.trim() : '',
        products: picked(),
        merchantId: mid
      };
      try { localStorage.setItem('pv_merchant', JSON.stringify(profile)); } catch (err) { /* ignore */ }
      $('[data-out=mid]', form).textContent = mid;
      var list = $('[data-onb-products]', form);
      if (list) list.innerHTML = picked().map(function (k) {
        var p = PRODUCTS[k];
        return '<li><span class="pvh-product-icon"><i class="fa-regular ' + p.icon + '"></i></span><div><b>' + p.name + '</b><span>' + p.status + '</span></div>' +
          '<em class="pvh-badge ' + (p.live ? 'live' : 'soon') + '">' + (p.live ? 'Live' : 'Early access') + '</em></li>';
      }).join('');
    };

    next.addEventListener('click', function () {
      if (!valid(step)) return;
      if (step === PAYOUT_STEP - 1 && !needsBank()) {
        // Harjota only: no bank details needed, go straight to the last step
        finish(); show(total);
        return;
      }
      if (step === PAYOUT_STEP) {
        // Backend hook: provision the Paystack subaccount here, then continue.
        var box = $('[data-provision]', form);
        box.classList.add('show');
        next.disabled = true;
        setTimeout(function () { box.classList.remove('show'); next.disabled = false; finish(); show(total); }, 1200);
        return;
      }
      show(step + 1);
    });
    back.addEventListener('click', function () {
      back.dataset.used = 1;
      if (step === total && !needsBank()) { show(PAYOUT_STEP - 1); return; }
      if (step > 1) show(step - 1);
    });
    form.addEventListener('submit', function (e) { e.preventDefault(); });
    show(1);
  }

  /* ---------- sign in ---------- */
  var login = $('#login_form');
  if (login) {
    login.addEventListener('submit', function (e) {
      e.preventDefault();
      var ok = true;
      $$('[required]', login).forEach(function (f) {
        var bad = !f.value.trim();
        f.classList.toggle('is-invalid', bad);
        if (bad) ok = false;
      });
      // Backend hook: authenticate, then redirect.
      if (ok) window.location.href = 'app.html#overview';
    });
  }
})();
