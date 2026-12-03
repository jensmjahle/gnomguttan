import { useState, type FormEvent } from "react";

export type BeerPromotion = { id: string; percent: number; endsAt: string | null; remainingPurchases: number | null };
type PromoBeer = { id: string; name: string; active: boolean; fixed_price?: boolean; promotion?: BeerPromotion | null };
type Limit = "time" | "count";

export function promotionLimitLabel(promotion: BeerPromotion) {
  if (promotion.remainingPurchases != null) return `${promotion.remainingPurchases} kjøp igjen`;
  if (promotion.endsAt) return `Til ${new Date(promotion.endsAt).toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" })}`;
  return "";
}

export function PromotionBadge({ promotion, compact = false }: { promotion: BeerPromotion; compact?: boolean }) {
  return <span className="ol-beer-promotion" title={promotionLimitLabel(promotion)}>
    −{promotion.percent.toLocaleString("nb-NO")} % tilbud{!compact && promotionLimitLabel(promotion) ? ` · ${promotionLimitLabel(promotion)}` : ""}
  </span>;
}

export function BeerPromotionControls({ beers, live, busy, onStart, onStop }: {
  beers: PromoBeer[]; live: boolean; busy: boolean;
  onStart: (id: string, request: { percent: number; durationMinutes?: number; purchaseCount?: number }) => Promise<boolean | undefined>;
  onStop: (id: string) => Promise<boolean | undefined>;
}) {
  const [beerId, setBeerId] = useState("");
  const [percent, setPercent] = useState("20");
  const [limit, setLimit] = useState<Limit>("time");
  const [minutes, setMinutes] = useState("30");
  const [count, setCount] = useState("3");
  const [feedback, setFeedback] = useState("");
  const selectable = beers.filter((beer) => beer.active && !beer.fixed_price && !beer.promotion);
  const selection = selectable.find((beer) => beer.id === beerId);
  const active = beers.filter((beer) => beer.promotion);
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selection || !live || busy) return;
    setFeedback("");
    const ok = await onStart(selection.id, { percent: Number(percent), ...(limit === "time" ? { durationMinutes: Number(minutes) } : { purchaseCount: Number(count) }) });
    if (ok) { setBeerId(""); setFeedback(`Tilbudet på ${selection.name} er aktivt.`); }
  };
  return <section id="ol-admin-promotions" className="ol-card ol-promo-controls">
    <h2>Rabatt på et øl</h2>
    <p>Gjelder ølprisen før kurtasje. Fastprisøl er unntatt.</p>
    {!live ? <p className="ol-view-empty">Åpne børsen for å starte et tilbud.</p> : !selectable.length ? <p className="ol-view-empty">Ingen tilgjengelige øl uten en aktiv rabatt.</p> : <form onSubmit={onSubmit}>
      <div className="ol-pricing-fields">
        <label>Øl<select required disabled={busy} value={selection?.id ?? ""} onChange={(event) => setBeerId(event.target.value)}>
          <option value="">Velg øl</option>{selectable.map((beer) => <option value={beer.id} key={beer.id}>{beer.name}</option>)}
        </select></label>
        <label>Rabatt (%)<input type="number" min={1} max={90} step=".01" required disabled={busy} value={percent} onChange={(event) => setPercent(event.target.value)} /></label>
      </div>
      <div className="ol-promo-switch" role="group" aria-label="Begrens tilbudet">
        <button type="button" aria-pressed={limit === "time"} disabled={busy} onClick={() => setLimit("time")}>Minutter</button>
        <button type="button" aria-pressed={limit === "count"} disabled={busy} onClick={() => setLimit("count")}>Neste kjøp</button>
      </div>
      {limit === "time" ? <label>Varighet (minutter)<input required disabled={busy} type="number" min={1} max={1440} step="1" value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
        : <label>Antall fullførte kjøp<input required disabled={busy} type="number" min={1} max={1000} step="1" value={count} onChange={(event) => setCount(event.target.value)} /></label>}
      <button type="submit" disabled={busy || !selection}>Start tilbud</button>
    </form>}
    {feedback && <p role="status">{feedback}</p>}
    {!!active.length && <ul className="ol-promo-active">
      {active.map((beer) => beer.promotion && <li key={beer.id}>
        <div><strong>{beer.name}</strong><PromotionBadge promotion={beer.promotion} /></div>
        <button type="button" disabled={busy} onClick={() => void onStop(beer.id)}>Avslutt</button>
      </li>)}
    </ul>}
  </section>;
}
