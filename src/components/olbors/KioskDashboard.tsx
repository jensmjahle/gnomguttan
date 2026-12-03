import { useEffect, useRef, useState, type CSSProperties } from "react";
import { PromotionBadge, type BeerPromotion } from "./BeerPromotionControls";
import { Podium } from "./Podium";
import { defaultBeerIcon } from "./BeerImagePicker";
import { PriceRange } from "./MarketIndicators";
import { MarketEventBanner, type MarketEvent } from "./MarketEvents";
import "./KioskDashboard.css";

type Beer = { id: string; name: string; style: string; abv: number; image_url: string; fixed_price?: boolean; current_price: number; min_price: number; max_price: number; base_price: number; last_hours_change?: number; promotion?: BeerPromotion | null };
type Receipt = { id: string; beer_name: string; customer_name: string; buyer_name?: string; qty: number; volume_ml: number; unit_price: number; total_price?: number; created_at: string };
type Ranking = { label: string; unit: string; entries: { id: string; name: string; profile_image_url?: string; score: number }[] };
type Popularity = { id: string; name: string; revenue: number };
export type KioskRecords = { day: string; highs: { beerId: string; price: number }[]; bestBuy: { txId: string; beerId: string; pricePerLiter: number } | null };
type Offer = { beerId: string; price: number; remainingPurchases: number };
type Notice = { key: number; title: string; lines: string[] };
const COLORS = ["#3b94dc", "#22966d", "#e3a138", "#9376ca", "#ce6585", "#3ea1a6", "#bbaa6d"];
const amount = (n: number, maximumFractionDigits = 2) => n.toLocaleString("nb-NO", { maximumFractionDigits });
const money = (n: number) => n.toLocaleString("nb-NO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const time = (date: string) => new Date(date).toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Oslo" });

function PopularityChart({ items }: { items: Popularity[] }) {
  const ranked = items.filter((item) => item.revenue > 0).sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name, "nb-NO"));
  const top = ranked.slice(0, 6);
  const remaining = ranked.slice(6).reduce((sum, item) => sum + item.revenue, 0);
  if (remaining) top.push({ id: "others", name: "Andre", revenue: remaining });
  const total = top.reduce((sum, item) => sum + item.revenue, 0);
  let running = 0;
  const slices = top.map((item, index) => {
    const start = running / total * 100;
    running += item.revenue;
    return `${COLORS[index]} ${start}% ${running / total * 100}%`;
  });
  return <section className="ol-tv-panel ol-tv-popularity">
    <h2>Mest omsatte øl</h2>
    {!total ? <p className="ol-tv-muted">Ingen omsetning ennå.</p> : <div className="ol-tv-chart">
      <div className="ol-tv-donut" aria-hidden="true" style={{ background: `conic-gradient(${slices.join(",")})` }}><span><strong>{amount(total)}</strong>kr</span></div>
      <ul aria-label="Omsetning per øl i kroner">{top.map((row, i) => <li key={row.id}>
        <span className="ol-tv-color-dot" style={{ background: COLORS[i] }} aria-hidden="true" /><span className="ol-tv-chart-name" title={row.name}>{row.name}</span><strong>{amount(row.revenue)} kr</strong>
      </li>)}</ul>
    </div>}
  </section>;
}

function MarketChanges({ beers }: { beers: Beer[] }) {
  const moving = beers.filter((beer) => !beer.fixed_price && Math.abs(beer.last_hours_change ?? 0) >= .005);
  const row = (beer: Beer) => {
    const change = beer.last_hours_change ?? 0;
    return <li key={beer.id}><span title={beer.name}>{beer.name}</span>
      <strong className={change > 0 ? "ol-up" : "ol-down"}>{change > 0 ? "+" : "−"}{money(Math.abs(change))} kr/l</strong></li>;
  };
  return <section className="ol-tv-panel ol-tv-moves"><h2>Endring siste time</h2>
    {moving.length ? <div className="ol-tv-moves-grid">
      <div><h3>Størst oppgang</h3><ol>{moving.filter((beer) => (beer.last_hours_change ?? 0) > 0)
        .sort((a, b) => (b.last_hours_change ?? 0) - (a.last_hours_change ?? 0)).slice(0, 3).map(row)}</ol></div>
      <div><h3>Størst nedgang</h3><ol>{moving.filter((beer) => (beer.last_hours_change ?? 0) < 0)
        .sort((a, b) => (a.last_hours_change ?? 0) - (b.last_hours_change ?? 0)).slice(0, 3).map(row)}</ol></div>
    </div> : <p className="ol-tv-muted">Ingen prisendringer siste time.</p>}
  </section>;
}

function KioskActivity({ purchases, records, event, beers }: { purchases: Receipt[]; records?: KioskRecords; event?: MarketEvent | null; beers: Beer[] }) {
  const previous = useRef<{ ids: Set<string>; records?: KioskRecords; eventId?: string }>();
  const counter = useRef(0);
  const [notice, setNotice] = useState<Notice>();
  const [pulse, setPulse] = useState<MarketEvent>();
  useEffect(() => {
    const old = previous.current;
    previous.current = { ids: new Set(purchases.map((purchase) => purchase.id)), records, eventId: event?.id };
    if (!old) return; // Opening a TV never celebrates historic purchases or records.
    if (event && event.id !== old.eventId) setPulse(event);
    const fresh = purchases.filter((purchase) => !old.ids.has(purchase.id));
    const names = new Map(beers.map((beer) => [beer.id, beer.name]));
    const today = new Map(old.records?.highs.map((row) => [row.beerId, row.price]));
    const highs = records && old.records?.day === records.day
      ? records.highs.filter((row) => today.has(row.beerId) && row.price > today.get(row.beerId)!)
      : [];
    const best = records?.bestBuy;
    const bestIsNew = best && old.records && fresh.some((purchase) => purchase.id === best.txId)
      && (!old.records.bestBuy || best.pricePerLiter < old.records.bestBuy.pricePerLiter);
    if (!fresh.length && !highs.length && !bestIsNew) return;
    const latest = fresh[0];
    const lines = [
      ...(latest ? [fresh.length > 1
        ? `${fresh.length} nye kjøp · Siste: ${latest.beer_name ?? "Øl"}`
        : `${latest.buyer_name ?? latest.customer_name ?? "En deltaker"} kjøpte ${latest.qty > 1 ? `${latest.qty} × ` : ""}${latest.beer_name ?? "øl"}${latest.buyer_name && latest.customer_name ? ` til ${latest.customer_name}` : ""}`] : []),
      ...(bestIsNew ? [`Beste kjøp: ${names.get(best.beerId) ?? "Øl"} · ${amount(best.pricePerLiter)} kr/l`] : []),
      ...(highs.length === 1 ? [`Dagens høyeste kurs: ${names.get(highs[0].beerId) ?? "Øl"} · ${amount(highs[0].price)} kr/l`]
        : highs.length ? [`${highs.length} øl satte ny prisrekord i dag`] : []),
    ];
    setNotice({ key: ++counter.current, title: bestIsNew || highs.length ? "Ny rekord" : fresh.length > 1 ? "Nye kjøp" : "Nytt kjøp", lines });
  }, [purchases, records, event, beers]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 4900);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!pulse) return;
    const timer = setTimeout(() => setPulse(undefined), 1950);
    return () => clearTimeout(timer);
  }, [pulse]);

  return <>
    {pulse && <div key={pulse.id} className={`ol-tv-pulse ol-tv-pulse-${pulse.type}`} aria-hidden="true" />}
    <div className="ol-tv-announcements" aria-live="polite" aria-atomic="true">
      {notice && <div className="ol-tv-notice" key={notice.key}>
        <div className="ol-tv-confetti" aria-hidden="true">{Array.from({ length: 16 }, (_, i) => <i key={i} style={{
          "--pop-x": `${(i % 2 ? 1 : -1) * (42 + i * 7)}px`,
          "--pop-y": `${-52 + (i % 5) * 29}px`,
          "--pop-tilt": `${(i % 2 ? 1 : -1) * (100 + i * 23)}deg`,
          "--pop-color": COLORS[i % COLORS.length],
        } as CSSProperties} />)}</div>
        <strong>{notice.title}</strong>
        {notice.lines.map((line) => <p key={line}>{line}</p>)}
      </div>}
    </div>
  </>;
}

export function KioskDashboard({ name, marketBeers, purchases, popularity, rankings, records, event, offer, active, error }: {
  name: string; marketBeers: Beer[]; purchases: Receipt[]; popularity: Popularity[]; rankings: Ranking[];
  records?: KioskRecords; event?: MarketEvent | null; offer?: Offer | null; active: boolean; error: string;
}) {
  const shelf = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ columns: 1, rows: 1, height: 1080, television: false });
  const [currentPage, setCurrentPage] = useState(0);
  useEffect(() => {
    const element = shelf.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const television = window.innerWidth >= 1050;
      const rows = 2;
      const height = window.innerHeight;
      const minWidth = television ? (window.innerWidth >= 1550 ? 145 : 130) : 125;
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      const columns = Math.max(1, Math.floor((width + gap) / (minWidth + gap)));
      setLayout((previous) => previous.columns === columns && previous.rows === rows && previous.height === height && previous.television === television
        ? previous : { columns, rows, height, television });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); };
  }, []);
  const capacity = layout.television ? layout.rows * layout.columns : Math.max(1, marketBeers.length);
  const pages = Math.max(1, Math.ceil(marketBeers.length / capacity));
  const page = currentPage % pages;
  const beers = marketBeers.slice(page * capacity, (page + 1) * capacity);
  const rowsUsed = layout.television ? Math.min(layout.rows, Math.max(1, beers.length)) : Math.max(1, Math.ceil(beers.length / layout.columns));
  const columns = Math.max(1, Math.ceil(beers.length / rowsUsed));
  const receiptLimit = layout.television
    ? Math.max(3, Math.min(10, Math.floor((layout.height - (rowsUsed > 1 ? 530 : 360)) / 74)))
    : 10;
  useEffect(() => {
    setCurrentPage(0);
    if (pages <= 1) return;
    const timer = setInterval(() => setCurrentPage((value) => (value + 1) % pages), 15000);
    return () => clearInterval(timer);
  }, [capacity, pages]);
  return <main className={`olbors ol-tv ${event ? `ol-tv-market-${event.type}` : ""}`}>
    <header className="ol-tv-header"><h1>{name}</h1></header>
    {error && <p className="ol-tv-connection" role="status">Mistet forbindelsen. Prøver igjen automatisk.</p>}
    <div className="ol-tv-layout">
      <div className="ol-tv-main">
        {(event || offer) && <div className="ol-tv-events">
          {event && <MarketEventBanner key={event.id} event={event} />}
          {offer && <p className="ol-tv-offer"><strong>Supertilbud · {marketBeers.find((beer) => beer.id === offer.beerId)?.name ?? "Valgt øl"}</strong><span>{amount(offer.price)} kr/l · {offer.remainingPurchases} igjen</span></p>}
        </div>}
        <section className="ol-tv-panel ol-tv-market">
          <div className="ol-tv-heading"><h2>Marked</h2>{pages > 1 && <span className="ol-tv-muted">Side {page + 1} av {pages}</span>}</div>
          <div ref={shelf} className="ol-tv-beers" style={{ "--tv-columns": columns, "--tv-card-width": columns >= 4 ? "1fr" : "255px" } as CSSProperties}>{beers.map((beer) => <article className="ol-tv-beer" key={beer.id}>
            <div className="ol-tv-beer-heading">
              <img src={beer.image_url || defaultBeerIcon} alt="" onError={(e) => { if (e.currentTarget.getAttribute("src") !== defaultBeerIcon) e.currentTarget.src = defaultBeerIcon; }} />
              <h3 title={beer.name}>{beer.name}</h3>
            </div>
            <div className="ol-tv-beer-type">{beer.promotion ? <PromotionBadge promotion={beer.promotion} compact /> : <>{amount(beer.abv, 1)} % {beer.style && `· ${beer.style}`}</>}</div>
            <strong className="ol-tv-price">{money(beer.current_price)} <small>kr/l</small></strong>
            {beer.fixed_price ? <span className="ol-tv-fixed">Fast pris</span> : <PriceRange name={beer.name} min={beer.min_price} max={beer.max_price} price={beer.current_price} base={beer.base_price} change={beer.last_hours_change ?? 0} />}
          </article>)}</div>
          {!beers.length && <p className="ol-tv-muted">Ingen øl lagt ut ennå.</p>}
        </section>
        <div className="ol-tv-secondary">
          <section className="ol-tv-panel ol-tv-recent">
            <h2>Siste kjøp</h2>
            {purchases.length ? <ol>{purchases.slice(0, receiptLimit).map((purchase) => <li key={purchase.id}>
              <span><strong>{purchase.beer_name ?? "Øl"}</strong><small>{purchase.buyer_name ? `${purchase.buyer_name} → ${purchase.customer_name}` : purchase.customer_name}</small></span>
              <span>{purchase.qty} × {purchase.volume_ml} ml</span>
              <strong>{amount(purchase.total_price ?? purchase.unit_price)} kr</strong>
              <time dateTime={purchase.created_at}>{time(purchase.created_at)}</time>
            </li>)}</ol> : <p className="ol-tv-muted">Ingen kjøp ennå.</p>}
          </section>
          <div className="ol-tv-side-insights"><PopularityChart items={popularity} /><MarketChanges beers={marketBeers} /></div>
        </div>
      </div>
      <aside className="ol-tv-rankings" aria-label="Topplister">
        {rankings.map((ranking) => <Podium key={ranking.label} title={ranking.label} unit={ranking.unit} entries={ranking.entries} />)}
      </aside>
    </div>
    {active && <KioskActivity purchases={purchases} records={records} event={event} beers={marketBeers} />}
  </main>;
}
