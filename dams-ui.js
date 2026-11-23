(function () {
  'use strict';

  function triggerPressFeedback(e) {
    const btn = e.target.closest(
      'button, .btn, .btn-primary, .btn-secondary, .btn-top, .tab-btn, .btn-danger, .btn-success, a.btn-primary, a.btn-top'
    );
    if (!btn || btn.disabled) return;

    // Subtle haptic tap on supported mobile/tablet browsers
    if (navigator.vibrate) {
      try { navigator.vibrate(10); } catch (err) {}
    }

    // Create ripple circle from click/tap coordinates
    const rect = btn.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const x = (e.clientX || (rect.left + rect.width / 2)) - rect.left - size / 2;
    const y = (e.clientY || (rect.top + rect.height / 2)) - rect.top - size / 2;

    const ripple = document.createElement('span');
    ripple.className = 'dams-ripple';
    ripple.style.width = size + 'px';
    ripple.style.height = size + 'px';
    ripple.style.left = x + 'px';
    ripple.style.top = y + 'px';

    btn.appendChild(ripple);
    setTimeout(() => ripple.remove(), 500);
  }

  document.addEventListener('pointerdown', triggerPressFeedback, { passive: true });
})();
