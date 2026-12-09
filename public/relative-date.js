// Text helpers of the home page (UI-D5). Same-origin file, no build step; Node can require it for tests.
(function (root, api) {
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.homeText = api;
})(this, {
  // "Edited today" / "Edited yesterday" / "Edited 3 days ago" (up to 7 days), then "Edited Nov 18" (plus the year if not this year).
  // Days are counted on local calendar days. A date in the future (clock skew) counts as today.
  formatEdited(iso, now = new Date()) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
    const days = Math.round((day(now) - day(d)) / 86400000);
    if (days <= 0) return 'Edited today';
    if (days === 1) return 'Edited yesterday';
    if (days <= 7) return 'Edited ' + days + ' days ago';
    const opts = d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' };
    return 'Edited ' + d.toLocaleDateString('en-US', opts);
  },
  countLabel(n) {
    return n + (n === 1 ? ' document' : ' documents');
  }
});
