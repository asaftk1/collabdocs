// The "More actions" menu of the editor page (UI-D6). Presentation only: it opens and closes the menu that doc.html fills.
(function () {
  const toggle = document.getElementById('menu-button');
  const menu = document.getElementById('menu-list');
  if (!toggle || !menu) return;

  const items = () => Array.from(menu.querySelectorAll('[role="menuitem"]'));
  const isOpen = () => !menu.hidden;
  function open() {
    menu.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    const first = items()[0];
    if (first) first.focus();
  }
  function close(returnFocus) {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (returnFocus) toggle.focus();
  }
  function move(step) {
    const list = items();
    if (list.length === 0) return;
    const at = list.indexOf(document.activeElement);
    list[step === 'first' ? 0 : step === 'last' ? list.length - 1 : (at + step + list.length) % list.length].focus();
  }

  toggle.addEventListener('click', () => (isOpen() ? close(false) : open()));
  toggle.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) open();
    }
  });
  menu.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      move(step);
    } else if (e.key === 'Tab') {
      close(false);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      e.preventDefault();
      close(true);
    }
  });
  document.addEventListener('click', (e) => {
    if (isOpen() && !menu.contains(e.target) && !toggle.contains(e.target)) close(false);
  });

  // An item click (Delete document opens a blocking confirm) must close the menu first, and the browser must paint that:
  // the first click is held back in the capture phase, the menu closes, and the same click is replayed after a frame.
  let replaying = false;
  menu.addEventListener('click', (e) => {
    if (replaying) {
      replaying = false;
      return;
    }
    const item = e.target.closest('[role="menuitem"]');
    if (!item) return;
    e.stopPropagation();
    close(true);
    requestAnimationFrame(() => setTimeout(() => {
      replaying = true;
      item.click();
    }, 0));
  }, true);
})();
