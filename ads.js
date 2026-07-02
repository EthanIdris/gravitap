// Rewarded-ad provider. Web/dev builds use this simulator; store builds swap the
// internals for @capacitor-community/admob keeping the same interface.
// The game only ever calls GravitapAds.showRewarded / isAvailable.
// Wiring guide: docs/MONETIZATION.md
window.GravitapAds = (() => {
  const sim = document.getElementById('adSim');
  const count = document.getElementById('adCount');

  function showRewarded(onReward, onFail) {
    let n = 3;
    count.textContent = n;
    sim.classList.remove('hidden');
    const iv = setInterval(() => {
      n--;
      if (n > 0) { count.textContent = n; return; }
      clearInterval(iv);
      count.textContent = '✓';
      setTimeout(() => {
        sim.classList.add('hidden');
        onReward();
      }, 500);
    }, 1000);
  }

  return {
    isAvailable: () => true,
    showRewarded,
  };
})();
