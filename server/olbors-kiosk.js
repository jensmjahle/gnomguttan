const osloDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit' });

export function kioskRecords(exchange, now = Date.now()) {
  const day = osloDay.format(now);
  const market = new Map(exchange.beers.filter((beer) => !beer.fixed_price).map((beer) => [beer.id, beer]));
  const highs = new Map([...market].filter(([, b]) => b.active && Number.isFinite(b.current_price)).map(([id, b]) => [id, b.current_price]));
  for (const update of exchange.priceUpdates) {
    if (!highs.has(update.event_beer_id)) continue;
    const at = Date.parse(update.updated_at);
    // A day in Oslo is no longer than 25 hours, even when clocks go back.
    if (!Number.isFinite(at) || at > now || now - at > 26 * 3600000 || osloDay.format(at) !== day) continue;
    for (const price of [update.old_price, update.new_price]) {
      if (Number.isFinite(price) && price > highs.get(update.event_beer_id)) highs.set(update.event_beer_id, price);
    }
  }

  let bestBuy = null;
  for (const purchase of exchange.transactions) {
    if (purchase.fixed_price_purchase || !market.has(purchase.event_beer_id)) continue;
    const liters = Number(purchase.qty) * Number(purchase.volume_ml) / 1000;
    const paid = Number(purchase.total_price ?? purchase.unit_price);
    const pricePerLiter = paid / liters;
    if (liters <= 0 || !Number.isFinite(pricePerLiter) || (bestBuy && bestBuy.pricePerLiter <= pricePerLiter)) continue;
    bestBuy = { txId: purchase.id, beerId: purchase.event_beer_id, pricePerLiter };
  }
  return { day, highs: [...highs].map(([beerId, price]) => ({ beerId, price })), bestBuy };
}
