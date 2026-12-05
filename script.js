  const burgerBtn = document.getElementById('burgerBtn');
  const mobileMenu = document.getElementById('mobileMenu');
  function closeMenu(){
    burgerBtn.classList.remove('active');
    mobileMenu.classList.remove('open');
    burgerBtn.setAttribute('aria-expanded','false');
    document.querySelectorAll('.mobile-submenu.open').forEach(sm => {
      sm.classList.remove('open');
      const toggle = sm.querySelector('.mobile-submenu-toggle');
      if (toggle) toggle.setAttribute('aria-expanded', 'false');
    });
  }
  burgerBtn.addEventListener('click', () => {
    const isOpen = mobileMenu.classList.toggle('open');
    burgerBtn.classList.toggle('active', isOpen);
    burgerBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });
  mobileMenu.querySelectorAll('.mobile-menu > a, .mobile-submenu-panel a').forEach(a => a.addEventListener('click', closeMenu));

  // ==== TAAL ====
  const IS_EN = document.documentElement.lang === 'en';
  const LOCALE = IS_EN ? 'en-GB' : 'nl-NL';

  // ==== PRIJSCALCULATORS ====
  // LET OP: onderstaande bedragen zijn indicatieve richtprijzen op basis van
  // marktgemiddelden, GEEN echte RJ Bouwgroep-tarieven. Pas de PRICES-objecten hieronder
  // aan naar de werkelijke prijzen van RJ Bouwgroep.
  function euro(n){
    return '\u20ac ' + Math.round(n).toLocaleString(LOCALE);
  }

  function initToggleCalculator(rootId, resultAmountId, resultSubId, compute){
    const root = document.getElementById(rootId);
    if (!root) return;
    root.querySelectorAll('.calc-toggle-btns').forEach(group => {
      group.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
          group.querySelectorAll('button').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          update();
        });
      });
    });
    root.querySelectorAll('input[type="number"]').forEach(inp => {
      inp.addEventListener('input', update);
    });
    function update(){
      const result = compute(root);
      const amountEl = document.getElementById(resultAmountId);
      const subEl = document.getElementById(resultSubId);
      if (amountEl) {
        amountEl.textContent = euro(result.total);
        amountEl.classList.toggle('is-empty', !result.hasValue);
      }
      if (subEl) subEl.textContent = result.sub;
    }
    update();
  }

  // Aanbouw & uitbouw calculator
  initToggleCalculator('aanbouwCalc', 'aanbouwCalcAmount', 'aanbouwCalcSub', (root) => {
    const PRICES = {
      perM2: 1800,       // richtprijs per m² (standaard afgewerkt)
      doorbraak: 4500,   // incl. staalconstructie
      schuifpui: 2500,
      harmonicadeuren: 3200,
      daklicht: 3000,
      stopcontacten: 800,
      radiatoren: 300,
      vloerverwarming: 1800,
      buitenkraan: 350,
      kleinformaatToeslag: 3000, // toeslag als breedte of diepte < 3 meter
    };
    const MINIMUMPRIJS = 20000; // een aanbouw kost altijd minimaal dit bedrag
    const breedte = parseFloat(root.querySelector('#calcBreedte').value) || 0;
    const diepte = parseFloat(root.querySelector('#calcDiepte').value) || 0;
    const m2 = breedte * diepte;
    let total = m2 * PRICES.perM2;
    let toeslagActief = false;
    if (m2 > 0 && (breedte < 3 || diepte < 3)) {
      total += PRICES.kleinformaatToeslag;
      toeslagActief = true;
    }
    root.querySelectorAll('.calc-toggle-btns').forEach(group => {
      const key = group.dataset.option;
      const active = group.querySelector('button.active');
      if (active && active.dataset.value === 'ja' && PRICES[key]) {
        total += PRICES[key];
      }
    });
    const hasValue = m2 > 0;
    let sub;
    if (!hasValue) {
      sub = IS_EN ? 'Fill in the dimensions for an estimate' : 'Vul de afmetingen in voor een richtprijs';
    } else {
      const ruweTotal = total;
      total = Math.max(total, MINIMUMPRIJS);
      sub = IS_EN
        ? `Based on ${m2.toFixed(1)} m² \u00d7 \u20ac${PRICES.perM2}/m², incl. selected options`
        : `Op basis van ${m2.toFixed(1)} m² \u00d7 \u20ac${PRICES.perM2}/m², incl. gekozen opties`;
      if (toeslagActief) sub += IS_EN ? ' + small extension surcharge (< 3 m)' : ' + toeslag kleine aanbouw (< 3 m)';
      if (ruweTotal < MINIMUMPRIJS) sub += IS_EN
        ? ` \u2014 minimum extension price of \u20ac${MINIMUMPRIJS.toLocaleString(LOCALE)} applies`
        : ` \u2014 minimumprijs aanbouw van \u20ac${MINIMUMPRIJS.toLocaleString(LOCALE)} van toepassing`;
    }
    return { total, sub, hasValue };
  });

  // Badkamer calculator — toont uitsluitend montage/arbeidskosten (excl. materialen).
  // Aanname: montage is ca. 60% van de totale badkamerprijs, materiaal (tegels, sanitair) ca. 40%.
  // Alle bedragen hieronder zijn dus al x0,6 t.o.v. de volledige (incl. materiaal) richtprijs.
  initToggleCalculator('badkamerCalc', 'badkamerCalcAmount', 'badkamerCalcSub', (root) => {
    const MONTAGE_AANDEEL = 0.6; // 60% montage / 40% materiaal
    const MINIMUMPRIJS = 5000; // een badkamer kost altijd minimaal dit bedrag
    const PRICES = {
      perM2: Math.round(1900 * MONTAGE_AANDEEL),               // 1140
      sloopwerk: Math.round(900 * MONTAGE_AANDEEL),             // 540
      inloopdouche: Math.round(1800 * MONTAGE_AANDEEL),         // 1080
      dubbeleWastafel: Math.round(1200 * MONTAGE_AANDEEL),      // 720
      verlaagdPlafond: Math.round(1100 * MONTAGE_AANDEEL),      // 660
      nieuwKozijn: Math.round(1400 * MONTAGE_AANDEEL),          // 840
      vloerverwarming: 200,
      grootformaatTegels: Math.round(750 * MONTAGE_AANDEEL),    // 450
      inbouwWc: 600,
    };
    const m2 = parseFloat(root.querySelector('#calcBadkamerM2').value) || 0;
    let total = m2 * PRICES.perM2;
    root.querySelectorAll('.calc-toggle-btns').forEach(group => {
      const key = group.dataset.option;
      const active = group.querySelector('button.active');
      if (active && active.dataset.value === 'ja' && PRICES[key]) {
        total += PRICES[key];
      }
    });
    const hasValue = m2 > 0;
    let sub;
    if (!hasValue) {
      sub = IS_EN ? 'Fill in the surface area for an estimate (installation, excl. materials)' : 'Vul het aantal m² in voor een richtprijs (montage, excl. materialen)';
    } else {
      const ruweTotal = total;
      total = Math.max(total, MINIMUMPRIJS);
      sub = IS_EN
        ? `Installation: ${m2.toFixed(1)} m² \u00d7 \u20ac${PRICES.perM2}/m² + selected options \u2014 excl. materials`
        : `Montage: ${m2.toFixed(1)} m² \u00d7 \u20ac${PRICES.perM2}/m² + gekozen opties \u2014 excl. materialen`;
      if (ruweTotal < MINIMUMPRIJS) sub += IS_EN
        ? ` \u2014 minimum bathroom price of \u20ac${MINIMUMPRIJS.toLocaleString(LOCALE)} applies`
        : ` \u2014 minimumprijs badkamer van \u20ac${MINIMUMPRIJS.toLocaleString(LOCALE)} van toepassing`;
    }
    return { total, sub, hasValue };
  });

  document.querySelectorAll('.mobile-submenu-toggle').forEach(toggle => {
    toggle.addEventListener('click', () => {
      const submenu = toggle.closest('.mobile-submenu');
      const isOpen = submenu.classList.toggle('open');
      toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  });

  const offerteForm = document.getElementById('offerteForm');
  const formNote = document.getElementById('formNote');
  if (offerteForm) {
    // Formulier gaat naar onze eigen /api/offerte serverless functie, die
    // de aanvraag rechtstreeks in onze eigen database opslaat.
    offerteForm.addEventListener('submit', function(e){
      e.preventDefault();

      const submitBtn = offerteForm.querySelector('button[type="submit"]');
      submitBtn.disabled = true;
      formNote.textContent = IS_EN ? 'Sending…' : 'Bezig met verzenden…';
      formNote.classList.remove('success');

      const fd = new FormData(offerteForm);
      const payload = {
        naam: fd.get('naam') || '',
        telefoon: fd.get('telefoon') || '',
        email: fd.get('email') || '',
        postcode: fd.get('postcode') || '',
        type: fd.get('type') || '',
        periode: fd.get('periode') || '',
        budget: fd.get('budget') || '',
        bericht: fd.get('bericht') || '',
        website: fd.get('website') || '' // honeypot
      };

      fetch('/api/aanvragen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
      .then(res => {
        if (!res.ok) throw new Error('Verzenden mislukt ' + res.status);
        return res.json();
      })
      .then(() => {
        formNote.textContent = IS_EN
          ? 'Thank you! Your request has been sent — we will contact you within 24 hours.'
          : 'Bedankt! Uw aanvraag is verzonden — wij nemen binnen 24 uur contact met u op.';
        formNote.classList.add('success');
        offerteForm.reset();
      })
      .catch(() => {
        formNote.textContent = IS_EN
          ? 'Something went wrong while sending. Please try again, or contact us directly via WhatsApp.'
          : 'Er ging iets mis bij het verzenden. Probeer het opnieuw, of neem direct contact op via WhatsApp.';
      })
      .finally(() => {
        submitBtn.disabled = false;
      });
    });
  }

  // ==== SCROLL-REVEAL ====
  // Voegt automatisch een subtiele fade/slide-in toe zodra kaarten en blokken
  // in beeld scrollen. Geen HTML-aanpassingen nodig; werkt op elke pagina.
  const revealSelectors = '.service-card, .project-card, .review-card, .usp-item, .mini-step, .founder-card, .process-card, .service-detail, .house-build-scene';
  const revealTargets = document.querySelectorAll(revealSelectors);
  if (revealTargets.length && 'IntersectionObserver' in window) {
    revealTargets.forEach(el => el.classList.add('reveal'));
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('revealed');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    revealTargets.forEach(el => revealObserver.observe(el));
  }

  // ==== TELLENDE CIJFERS (COUNT-UP) ====
  // Telt getallen met [data-count-to] op van 0 naar hun waarde zodra ze in
  // beeld scrollen. De HTML bevat als starttekst altijd al het eindgetal
  // (voor zoekmachines, screenreaders en als JS uitvalt) — dit script
  // overschrijft die waarde alleen tijdens de animatie zelf.
  const countTargets = document.querySelectorAll('[data-count-to]');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (countTargets.length && 'IntersectionObserver' in window && !prefersReducedMotion) {
    const countObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const target = parseInt(el.dataset.countTo, 10);
        const duration = 1400;
        const start = performance.now();
        function tick(now) {
          const progress = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - progress, 3);
          el.textContent = Math.round(eased * target);
          if (progress < 1) requestAnimationFrame(tick);
          else el.textContent = target;
        }
        requestAnimationFrame(tick);
        countObserver.unobserve(el);
      });
    }, { threshold: 0.4 });
    countTargets.forEach(el => countObserver.observe(el));
  }

  // ==== SWIPE-CAROUSEL (TEGELS OP TELEFOON) ====
  // Zet tegel-secties (USP's, werkwijze, voorbeelden, reviews, team,
  // diensten, projecten) om in een horizontaal swipebare carousel op de
  // telefoon (styling in styles.css, @media max-width:700px), met
  // paginastipjes en een korte "swipe"-hint. Geen HTML-aanpassingen nodig;
  // werkt op elke pagina waar deze secties voorkomen. Op breder scherm
  // blijft het gewone grid staan (CSS regelt zichtbaarheid van hint/stipjes).
  (function initSwipeCarousels(){
    const carouselSelectors = '.usp-grid, .usp-grid-3, .mini-process, .example-gallery, .reviews-grid, .founder-grid, .services-grid, .projects-grid, .process-track, .photo-gallery-placeholder';
    const carousels = document.querySelectorAll(carouselSelectors);
    carousels.forEach(track => {
      const items = Array.from(track.children);
      if (items.length < 2) return;

      const hint = document.createElement('div');
      hint.className = 'swipe-carousel-hint';
      hint.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M4 12H20M20 12L15 7M20 12L15 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Swipe voor meer</span>';
      track.insertAdjacentElement('beforebegin', hint);

      const dots = document.createElement('div');
      dots.className = 'swipe-dots';
      items.forEach((_, i) => {
        const dot = document.createElement('span');
        if (i === 0) dot.classList.add('active');
        dots.appendChild(dot);
      });
      track.insertAdjacentElement('afterend', dots);
      const dotEls = Array.from(dots.children);

      let ticking = false;
      track.addEventListener('scroll', () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(() => {
          const itemWidth = items[0].getBoundingClientRect().width + 14;
          const idx = itemWidth ? Math.min(items.length - 1, Math.max(0, Math.round(track.scrollLeft / itemWidth))) : 0;
          dotEls.forEach((d, i) => d.classList.toggle('active', i === idx));
          ticking = false;
        });
      }, { passive: true });
    });
  })();

  // ==== CALCULATOR PULSE ====
  // Korte visuele puls op het bedrag zodra de calculator herberekent.
  function pulseResult(id){
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('pulse');
    void el.offsetWidth; // forceer reflow zodat de animatie opnieuw start
    el.classList.add('pulse');
    setTimeout(() => el.classList.remove('pulse'), 260);
  }
  document.querySelectorAll('#aanbouwCalc, #badkamerCalc').forEach(calc => {
    const amountId = calc.id === 'aanbouwCalc' ? 'aanbouwCalcAmount' : 'badkamerCalcAmount';
    calc.addEventListener('input', () => pulseResult(amountId));
    calc.addEventListener('click', (e) => {
      if (e.target.closest('.calc-toggle-btns button')) pulseResult(amountId);
    });
  });

  // ==== COOKIEMELDING ====
  // Toont de banner bij een eerste bezoek en onthoudt de keuze in localStorage.
  (function(){
    const banner = document.getElementById('cookieBanner');
    if (!banner) return;
    const CONSENT_KEY = 'rolaCookieConsent';

    function setBannerHeightVar(){
      document.documentElement.style.setProperty('--cookie-banner-h', banner.offsetHeight + 'px');
    }

    let hasConsent = false;
    try { hasConsent = !!localStorage.getItem(CONSENT_KEY); } catch (e) { hasConsent = false; }

    if (!hasConsent) {
      setBannerHeightVar();
      requestAnimationFrame(() => banner.classList.add('visible'));
      window.addEventListener('resize', setBannerHeightVar);
    }

    const acceptBtn = document.getElementById('cookieAccept');
    if (acceptBtn) {
      acceptBtn.addEventListener('click', () => {
        try { localStorage.setItem(CONSENT_KEY, 'accepted'); } catch (e) {}
        banner.classList.remove('visible');
        document.documentElement.style.setProperty('--cookie-banner-h', '0px');
        window.removeEventListener('resize', setBannerHeightVar);
      });
    }
  })();
