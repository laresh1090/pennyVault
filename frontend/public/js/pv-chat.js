/* ==================================================
   PennyVault - chat widget + contact form (public site)
   UI only. Answers below are canned so the widget can be
   demoed; "Backend hook" marks where a real assistant /
   support inbox plugs in.
   ================================================== */
(function () {
  'use strict';

  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  /* ---------- canned answers ---------- */
  var TOPICS = {
    installments: {
      label: 'Installments',
      reply: 'PennyVault Installments lets your customers pay for big-ticket items over 3 to 6 months. You paste one script tag on your site and every payment settles to your bank through Paystack. It\'s live now and you can test it free in sandbox.',
      link: { href: 'installments.html', text: 'Explore Installments' }
    },
    affiliates: {
      label: 'Affiliates',
      reply: 'PennyVault Affiliates is a no-code affiliate program: a sign-up page for affiliates, tracked links, and commission payouts in one go. It\'s in early access, so you can join the list and we\'ll set it up with you.',
      link: { href: 'affiliates.html', text: 'Explore Affiliates' }
    },
    harjota: {
      label: 'Harjota',
      reply: 'Harjota brings sales from all your outlets (shop, website, social, PennyVault) together with your costs, and tells you every Monday whether you made a profit and which outlet made the difference. It\'s in early access.',
      link: { href: 'harjota.html', text: 'Explore Harjota' }
    },
    pricing: {
      label: 'Pricing',
      reply: 'There\'s no setup fee and sandbox testing is always free. Installments charges a small percentage only when a customer\'s payment goes through. Pricing for Affiliates and Harjota will be shared with early-access businesses before launch.',
      link: { href: 'pricing.html', text: 'See pricing' }
    },
    human: {
      label: 'Talk to a person',
      reply: 'Sure. Leave your email and a short message below and someone from the team will get back to you, usually within one working day.',
      handoff: true
    }
  };
  var MATCH = [
    [/install|instal|plan|pay later|monthly/i, 'installments'],
    [/affiliat|referr|commission|partner/i, 'affiliates'],
    [/harjota|profit|loss|report|outlet|accounting/i, 'harjota'],
    [/price|pricing|cost|fee|how much/i, 'pricing'],
    [/human|person|agent|someone|call|speak|talk/i, 'human']
  ];

  /* ---------- widget markup ---------- */
  var root = document.createElement('div');
  root.className = 'pvc';
  root.innerHTML =
    '<button class="pvc-launch" type="button" aria-label="Chat with PennyVault" aria-expanded="false">' +
      '<i class="fa-regular fa-comments pvc-i-open"></i><i class="fa-regular fa-xmark pvc-i-close"></i>' +
      '<span class="pvc-dot"></span>' +
    '</button>' +
    '<div class="pvc-panel" role="dialog" aria-label="PennyVault chat" hidden>' +
      '<div class="pvc-head">' +
        '<span class="pvc-avatar"><i class="fa-regular fa-vault"></i></span>' +
        '<div><b>PennyVault</b><span><i class="pvc-online"></i>Usually replies in a few minutes</span></div>' +
        '<button class="pvc-x" type="button" aria-label="Close chat"><i class="fa-regular fa-xmark"></i></button>' +
      '</div>' +
      '<div class="pvc-body" data-pvc-body aria-live="polite"></div>' +
      '<div class="pvc-chips" data-pvc-chips></div>' +
      '<form class="pvc-input" data-pvc-form>' +
        '<input type="text" name="q" placeholder="Type your question..." autocomplete="off" aria-label="Message">' +
        '<button type="submit" aria-label="Send"><i class="fa-regular fa-paper-plane-top"></i></button>' +
      '</form>' +
      '<div class="pvc-foot">Powered by PennyVault &middot; <a href="contact.html">Other ways to reach us</a></div>' +
    '</div>';
  document.body.appendChild(root);

  var panel = $('.pvc-panel', root), body = $('[data-pvc-body]', root), chips = $('[data-pvc-chips]', root);
  var launch = $('.pvc-launch', root), form = $('[data-pvc-form]', root), input = $('[name=q]', form);
  var started = false, awaitingEmail = false;

  function scroll() { body.scrollTop = body.scrollHeight; }
  function bubble(html, who) {
    var el = document.createElement('div');
    el.className = 'pvc-msg ' + (who || 'bot');
    el.innerHTML = html;
    body.appendChild(el); scroll();
    return el;
  }
  function typing(then) {
    var t = bubble('<span class="pvc-typing"><i></i><i></i><i></i></span>', 'bot');
    setTimeout(function () { t.remove(); then(); }, 700);
  }
  function showChips(keys) {
    chips.innerHTML = keys.map(function (k) { return '<button type="button" data-topic="' + k + '">' + TOPICS[k].label + '</button>'; }).join('');
  }
  function answer(key) {
    var t = TOPICS[key];
    typing(function () {
      var html = esc(t.reply);
      if (t.link) html += '<a class="pvc-link" href="' + t.link.href + '">' + t.link.text + ' <i class="fa-regular fa-arrow-right"></i></a>';
      bubble(html);
      if (t.handoff) { awaitingEmail = true; input.placeholder = 'Your email and message...'; showChips([]); }
      else showChips(['installments', 'affiliates', 'harjota', 'pricing', 'human'].filter(function (k) { return k !== key; }));
    });
  }
  function start() {
    if (started) return;
    started = true;
    bubble('Hi there! I\'m the PennyVault assistant. What would you like to know about?');
    showChips(['installments', 'affiliates', 'harjota', 'pricing', 'human']);
  }
  function open(state) {
    var on = state === undefined ? panel.hidden : state;
    panel.hidden = !on;
    root.classList.toggle('open', on);
    launch.setAttribute('aria-expanded', on);
    if (on) { start(); $('.pvc-dot', root).style.display = 'none'; setTimeout(function () { input.focus(); }, 50); }
  }

  launch.addEventListener('click', function () { open(); });
  $('.pvc-x', root).addEventListener('click', function () { open(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) open(false); });
  document.addEventListener('click', function (e) {
    var o = e.target.closest('[data-chat-open]');
    if (o) { e.preventDefault(); open(true); }
  });
  chips.addEventListener('click', function (e) {
    var b = e.target.closest('[data-topic]'); if (!b) return;
    bubble(esc(TOPICS[b.getAttribute('data-topic')].label), 'me');
    chips.innerHTML = '';
    answer(b.getAttribute('data-topic'));
  });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var q = input.value.trim(); if (!q) return;
    input.value = '';
    bubble(esc(q), 'me');
    chips.innerHTML = '';
    if (awaitingEmail) {
      // Backend hook: POST /support/messages { text, page: location.pathname }
      var email = (q.match(/[^\s@]+@[^\s@]+\.[^\s@]+/) || [])[0];
      typing(function () {
        bubble(email
          ? 'Thanks! We\'ve got your message and will reply to <b>' + esc(email) + '</b> soon.'
          : 'Thanks! Please include your email address too, so the team knows where to reply.');
        if (email) { awaitingEmail = false; input.placeholder = 'Type your question...'; showChips(['installments', 'affiliates', 'harjota', 'pricing']); }
      });
      return;
    }
    // Backend hook: send q to the assistant API and render its reply
    var hit = MATCH.filter(function (m) { return m[0].test(q); })[0];
    if (hit) { answer(hit[1]); return; }
    typing(function () {
      bubble('I\'m not sure about that one yet. Would you like to ask the team directly?');
      showChips(['human', 'installments', 'affiliates', 'harjota']);
    });
  });

  /* ---------- contact page form ---------- */
  var cf = $('[data-contact-form]');
  if (cf) {
    $$('[data-choices]', cf).forEach(function (group) {
      var hidden = $('[name=' + group.getAttribute('data-choices') + ']', cf);
      group.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        $$('button', group).forEach(function (x) { x.classList.toggle('active', x === b); });
        hidden.value = b.getAttribute('data-v');
        group.classList.remove('is-invalid');
      });
    });
    // preselect the topic from ?topic=harjota
    var want = (location.search.match(/[?&]topic=([a-z]+)/i) || [])[1];
    if (want) $$('[data-choices] button', cf).forEach(function (b) { if (b.getAttribute('data-v').toLowerCase() === want.toLowerCase()) b.click(); });

    cf.addEventListener('submit', function (e) {
      e.preventDefault();
      var ok = true;
      $$('[required]', cf).forEach(function (f) {
        var bad = !f.value.trim() || (f.type === 'email' && f.value.indexOf('@') < 1);
        (f.type === 'hidden' ? f.previousElementSibling : f).classList.toggle('is-invalid', bad);
        if (bad) ok = false;
      });
      if (!ok) return;
      // Backend hook: POST /contact with the form fields
      $('[data-contact-name]', cf).textContent = $('[name=name]', cf).value.trim().split(' ')[0];
      $('[data-contact-email]', cf).textContent = $('[name=email]', cf).value.trim();
      $('[data-contact-fields]', cf).hidden = true;
      $('[data-contact-done]', cf).hidden = false;
    });
  }
})();
