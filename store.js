// In-app purchase provider. Web/dev builds simulate the store; native builds swap
// the internals for RevenueCat (@revenuecat/purchases-capacitor) keeping the same
// interface. Entitlement is cached in localStorage either way so the game reads
// one source of truth. Wiring guide: docs/MONETIZATION.md
window.GravitapStore = (() => {
  const KEY = 'gravitap.noads';

  const hasNoAds = () => localStorage.getItem(KEY) === 'true';

  function buyRemoveAds(onDone) {
    setTimeout(() => {
      localStorage.setItem(KEY, 'true');
      onDone(true);
    }, 900);
  }

  function restore(onDone) {
    setTimeout(() => onDone(hasNoAds()), 400);
  }

  return { hasNoAds, buyRemoveAds, restore, PRICE: '$2.99' };
})();
