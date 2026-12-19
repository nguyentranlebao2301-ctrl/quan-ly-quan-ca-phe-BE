/**
 * Deterministic hourly Flash Sale (-30%) synchronized across Menu & Cart APIs
 * using Vietnam local time (UTC+7).
 */
export function getHourlyFlashSale(activeDrinks) {
  if (!activeDrinks || activeDrinks.length === 0) return null;

  // Vietnam time (UTC+7)
  const nowUtc = Date.now();
  const vnNow = new Date(nowUtc + 7 * 60 * 60 * 1000);
  const seed = vnNow.getUTCDate() * 31 + vnNow.getUTCHours() * 7 + vnNow.getUTCMonth() * 13;
  const picked = activeDrinks[seed % activeDrinks.length];

  const endsAtMs = Math.ceil((nowUtc + 1) / (60 * 60 * 1000)) * (60 * 60 * 1000);
  const basePrice = Number(picked.gia);

  return {
    item: picked,
    maMon: picked.maMon ?? picked.ma_mon,
    discountRate: 0.3,
    salePrice: Math.round(basePrice * 0.7),
    endsAt: new Date(endsAtMs).toISOString(),
  };
}

