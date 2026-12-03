import { avatarUrl } from '@/utils/avatar';
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { AppLayout } from "@/components/layout/AppLayout";
import { appApi } from "@/services/appApi";
import { CustomerAvatar } from "@/components/olbors/CustomerAvatar";
import { CheckoutControls, SuperOfferControls, type CheckoutSettings, type OfferSettings, type SuperOffer, type PurchaseQuote } from "@/components/olbors/CheckoutControls";
import { BeerImagePicker, defaultBeerIcon } from "@/components/olbors/BeerImagePicker";
import { HouseSummary, PricingControls, type PricingSettings, type House } from "@/components/olbors/PricingControls";
import { MarketEventBanner, MarketEventControls, type MarketEvent, type MarketSettings } from "@/components/olbors/MarketEvents";
import { useAuthStore } from "@/store/authStore";
import { MobileHourlyChange, PriceGauge } from "@/components/olbors/PriceGauge";
import { BeerPromotionControls, PromotionBadge, type BeerPromotion } from "@/components/olbors/BeerPromotionControls";
import { KioskDashboard, type KioskRecords } from "@/components/olbors/KioskDashboard";
import "./OlborsPage.css";
import {
  BeerDetails,
  CustomerDetails,
  type BeerStats,
  type BacDetails,
  type HistoryPoint,
} from "@/components/olbors/ExchangeDetails";
import { ClosedOverview, type ClosedSummary } from "@/components/olbors/ClosedOverview";
import {
  LiveIndicator,
  PriceRange,
} from "@/components/olbors/MarketIndicators";

type Exchange = {
  id: string;
  name: string;
  status: string;
  currency: string;
  adminUids: number[];
  image_url?: string;
  version?: number;
  pricingSettings?: PricingSettings;
  house?: House;
  marketEvent?: MarketEvent | null;
  marketSettings?: MarketSettings;
  historySampleAt?: string | null;
  ends_at?: string | null;
  maxUnitsPerPurchase?: number;
  checkoutSettings?: CheckoutSettings;
  checkoutRevision?: string;
  offerSettings?: OfferSettings;
  superOffer?: SuperOffer | null;
};
type Volume = { volume_ml: number; stock?: number };
type Beer = {
  id: string;
  promotion?: BeerPromotion | null;
  name: string;
  brewery: string;
  style: string;
  description: string;
  image_url: string;
  abv: number;
  ibu: number;
  position: number;
  active: boolean;
  archived_at?: string;
  base_price: number;
  cost_price?: number;
  min_price: number;
  max_price: number;
  current_price: number;
  normal_price?: number;
  fixed_price?: boolean;
  allow_buy_for_others?: boolean;
  other_price_adjustment?: number;
  volumes: Volume[];
  last_hours_change?: number;
};
type Customer = {
  drinks?: number;
  bacDetails?: BacDetails;
  id: string;
  uid?: number;
  avatarUpdatedAt?: number;
  name: string;
  liters: number;
  spend: number;
  bac: number;
  alcoholUnits?: number;
  peakBac?: number | null;
  weight?: string;
  height?: string;
  marital_status?: string;
  missingProfileFields?: string[];
  gender?: string;
  work_relationship?: string;
  commissionRate?: number;
  phone?: string;
  shoe_size?: string;
  sexual_orientation?: string;
  ethnicity?: string;
  experience_level?: string;
  profile_image_url?: string;
};
type Tx = {
  id: string;
  beer_name: string;
  customer_name: string;
  buyer_customer_id?: string;
  buyer_name?: string;
  qty: number;
  volume_ml: number;
  unit_price: number;
  total_price?: number;
  customer_id: string;
  event_beer_id: string;
  created_at: string;
};
type Snapshot = {
  event: Exchange;
  beers: Beer[];
  customers: Customer[];
  transactions: Tx[];
  beerPopularity?: { id: string; name: string; quantity: number; liters: number; revenue: number }[];
  kioskRecords?: KioskRecords;
  isAdmin: boolean;
  myCustomerId: string | null;
  summary?: ClosedSummary | null;
};
type Person = { uid: number; name: string };
const money = (n: number) =>
  Number(n).toLocaleString("nb-NO", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const blankBeer = {
  name: "",
  brewery: "",
  style: "",
  description: "",
  image_url: "",
  abv: 4.5,
  ibu: 0,
  base_price: 100,
  min_price: 50,
  max_price: 150,
  current_price: 100,
  position: 0,
  active: true,
  volumes: [{ volume_ml: 500 }],
};
const workLabel = (value?: string) =>
  ["Student", "Deltidsjobb", "Fulltidsjobb", "Arbeidsledig"].find(
    (v) => v.toLowerCase() === value?.toLowerCase(),
  ) ?? "";
const RANKINGS = [
  { field: "liters", label: "Mest væske konsumert", short: "Væske", icon: "water", unit: "L" },
  { field: "spend", label: "Høyest barregning", short: "Regning", icon: "wallet", unit: "kr" },
  { field: "bac", label: "Estimert promille nå", short: "Promille", icon: "activity", unit: "‰" },
  { field: "alcoholUnits", label: "Alkoholenheter", short: "Enheter", icon: "flask", unit: "enh." },
] as const;
const ALCOHOL_UNIT_HELP = "Én alkoholenhet er 12 gram ren alkohol, omtrent det samme som 33 cl pils på 4,6 % eller 4 cl brennevin på 40 %. Volum og alkoholprosent bestemmer antallet.";
const BAC_HELP = "Promille er et grovt estimat basert på registrerte kjøp, ikke en måling. Det kan ikke brukes til å vurdere om du kan kjøre.";
const hourlyPercent = (b: Beer) => {
  const change = b.last_hours_change ?? 0,
    previous = b.current_price - change;
  return previous === 0 ? 0 : (change / Math.abs(previous)) * 100;
};
const message = (e: unknown) => {
  if (!(e instanceof Error)) return "Noe gikk galt.";
  try {
    return JSON.parse(e.message).error ?? e.message;
  } catch {
    return e.message;
  }
};

function OlborsTabIcon({ icon }: { icon: "market" | "customers" | "history" | "rankings" | "water" | "wallet" | "activity" | "flask" | "cart" }) {
  const paths = {
    market: "M3 17l6-6 4 4 7-8m-5 0h5v5",
    customers: "M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m18 0v-2a4 4 0 0 0-3-3.9M9.5 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM17 5a3.5 3.5 0 0 1 0 6",
    history: "M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21V3Zm4 5h6m-6 4h6",
    rankings: "M3 20v-8h6v8m0 0V5h6v15m0 0v-5h6v5M3 20h18",
    water: "M12 3c3 4 6 7 6 11a6 6 0 0 1-12 0c0-4 3-7 6-11Zm-3 11a3 3 0 0 0 3 3",
    wallet: "M20 8V6H5a2 2 0 0 0 0 4h15v9H5a2 2 0 0 1-2-2V8m17 4h-4a2 2 0 0 0 0 4h4m-4-2h.01",
    activity: "M3 12h4l3-6 4 12 3-6h4",
    flask: "M9 3h6m-5 0v7L5 18a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-8V3m-6 12h8",
    cart: "M3 4h2l2.2 12h11L21 8H6m3 13h.01m8 0h.01",
  };
  return <svg className="ol-tab-icon" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[icon]} /></svg>;
}

export function OlborsPage({ kiosk = false }: { kiosk?: boolean }) {
  const { eventId, beerId, customerId } = useParams();
  // Exchange state belongs to one route. Remount when leaving or switching
  // exchanges so dialogs, tabs and delayed responses cannot leak into the next view.
  return <OlborsView key={`${kiosk ? "kiosk" : "app"}:${eventId ?? "list"}:${beerId ?? ""}:${customerId ?? ""}`} kiosk={kiosk} />;
}

function OlborsView({ kiosk = false }: { kiosk?: boolean }) {
  const { eventId, beerId, customerId } = useParams();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const requestedTab = search.get("view");
  const tab = requestedTab && ["market", "customers", "history", "rankings", "admin"].includes(requestedTab) ? requestedTab : "market";
  const scrollArea = useRef<HTMLDivElement>(null);
  const stickyNav = useRef<HTMLElement>(null);
  useEffect(() => { scrollArea.current?.scrollTo({ top: 0 }); }, [eventId, tab, beerId, customerId]);
  const setTab = useCallback((next: string) => {
    navigate(`/olbors/${eventId}${next === "market" ? "" : `?view=${next}`}`);
  }, [eventId, navigate]);
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const [ranking, setRanking] = useState<(typeof RANKINGS)[number]["field"]>(() => RANKINGS.find((entry) => entry.field === search.get("list"))?.field ?? "liters");
  const returnRanking = search.get("from") === "rankings" ? RANKINGS.find((entry) => entry.field === search.get("list"))?.field ?? "liters" : null;
  const [pricingSaved, setPricingSaved] = useState(false);
  const [addMember, setAddMember] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (buyDialog.current?.open) return;
        setEditing(null);
        setProfile(null);
        setAddMember(false);
        setProfileWarning(null);
        if (search.get("edit") === "profile") navigate(`/olbors/${eventId}/customer/${customerId}`, { replace: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [search, navigate, eventId, customerId]);
  const [connected, setConnected] = useState(false);
  const [events, setEvents] = useState<Exchange[]>([]),
    [data, setData] = useState<Snapshot | null>(null);
  const hasStickyNav = !kiosk && !!data;
  useEffect(() => {
    const area = scrollArea.current;
    const nav = stickyNav.current;
    if (!hasStickyNav || !area || !nav) return;
    let lastDirectionY = area.scrollTop;
    let compact = false;
    const update = () => {
      const y = area.scrollTop;
      const top = area.getBoundingClientRect().top + area.clientTop;
      const pinned = y > 0 && nav.getBoundingClientRect().top <= top + 0.5;
      const distance = y - lastDirectionY;
      if (!pinned || Math.abs(distance) >= 8) {
        compact = pinned && distance > 0;
        lastDirectionY = y;
      }
      nav.toggleAttribute("data-pinned", pinned);
      nav.toggleAttribute("data-compact", compact);
    };
    area.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(area);
    observer.observe(nav);
    update();
    return () => { area.removeEventListener("scroll", update); observer.disconnect(); };
  }, [hasStickyNav]);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const [people, setPeople] = useState<Person[]>([]);
  const [buyId, setBuyId] = useState<string | null>(null),
    [volume, setVolume] = useState(500),
    [qty, setQty] = useState(1);
  const [buyForOthers, setBuyForOthers] = useState(false);
  const [recipientId, setRecipientId] = useState("");
  const [editing, setEditing] = useState<Partial<Beer> | null>(null),
    [history, setHistory] = useState<HistoryPoint[]>([]);
  const [profile, setProfile] = useState<Customer | null>(null);
  const [receiptPage, setReceiptPage] = useState<{ key: string; total: number; items: Tx[]; error?: string }>();
  const [offset, setOffset] = useState(0);
  const pagedReceipts = !kiosk && (!!beerId || !!customerId || tab === "history");
  const receiptsKey = JSON.stringify([eventId, beerId, customerId, offset]);
  const currentReceipts = receiptPage?.key === receiptsKey ? receiptPage : undefined;
  const buy = data?.beers.find((b) => b.id === buyId);
  const buyDialog = useRef<HTMLDialogElement>(null);
  const checkoutInFlight = useRef(false);
  const purchaseRequest = useRef<{ key: string; id: string } | null>(null);
  const [checkout, setCheckout] = useState<{ key: string; quote?: PurchaseQuote; error?: string } | null>(null);
  const [checkoutError, setCheckoutError] = useState("");
  const [quoteNonce, setQuoteNonce] = useState(0);
  const [profileWarning, setProfileWarning] = useState<Customer | null>(null);
  const managedBeers = (data?.beers ?? []).filter((beer) => !beer.archived_at);
  const marketBeers = managedBeers.filter((beer) => beer.active || (!kiosk && data?.isAdmin));

  const [beerStats, setBeerStats] = useState<BeerStats | null>(null);
  const latestTransactionId = data?.transactions[0]?.id;
  const exchangeVersion = data?.event.version;
  const historySampleAt = data?.event.historySampleAt;
  const maxUnitsPerPurchase = data?.event.maxUnitsPerPurchase ?? 1;
  useEffect(() => { setQty((current) => Math.min(current, maxUnitsPerPurchase)); }, [maxUnitsPerPurchase]);
  useEffect(() => {
    if (data && !data.isAdmin && tab === "admin") setTab("market");
  }, [data, tab, setTab]);
  const key = search.get("key") ?? "";
  const load = useCallback(async () => {
    if (eventId) {
      const d = kiosk
        ? await appApi.get<Snapshot>(
            `/olbors/kiosk/${eventId}?key=${encodeURIComponent(key)}`,
            { skipAuth: true },
          )
        : await appApi.get<Snapshot>(`/olbors/${eventId}`);
      const accountAvatar = <T extends { uid?: number; avatarUpdatedAt?: number; profile_image_url?: string }>(customer: T): T => ({ ...customer,
        profile_image_url: customer.uid != null ? avatarUrl(customer.uid, customer.avatarUpdatedAt, kiosk ? { eventId, key } : undefined) : customer.profile_image_url,
      });
      d.customers = d.customers.map(accountAvatar);
      if (d.summary) d.summary.customers = d.summary.customers.map(accountAvatar);
      setData((previous) => (previous?.event.version ?? -1) > (d.event.version ?? -1) ? previous : d);
    } else setEvents(await appApi.get<Exchange[]>("/olbors"));
  }, [eventId, kiosk, key]);
  useEffect(() => {
    if (!eventId || (!kiosk && !token)) return;
    const query = kiosk
      ? `key=${encodeURIComponent(key)}`
      : `token=${encodeURIComponent(token ?? "")}`;
    const source = new EventSource(
      `/app-api/olbors/stream/${eventId}?${query}`,
    );
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load().catch(() => {}), 100);
    };
    // Re-read on connect/reconnect to catch changes made before the stream opened.
    source.addEventListener("ready", refresh);
    source.addEventListener("change", refresh);
    return () => {
      source.close();
      clearTimeout(timer);
    };
  }, [eventId, kiosk, key, token, load]);
  useEffect(() => {
    let stopped = false,
      timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        await load();
        if (!stopped) {
          setError("");
          setConnected(true);
        }
      } catch (e) {
        if (!stopped) {
          setError(message(e));
          setConnected(false);
        }
      } finally {
        if (!stopped) {
          setLoading(false);
          timer = setTimeout(tick, 4000);
        }
      }
    };
    void tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [load]);
  useEffect(() => {
    if (data?.isAdmin)
      void appApi
        .get<Person[]>("/users")
        .then(setPeople)
        .catch((e) => setError(message(e)));
  }, [data?.isAdmin]);
  useEffect(() => {
    if (eventId && beerId)
      void Promise.all([
        appApi.get<typeof history>(
          `/olbors/${eventId}/beers/${beerId}/history`,
        ),
        appApi.get<typeof beerStats>(
          `/olbors/${eventId}/beers/${beerId}/stats`,
        ),
      ])
        .then(([h, stats]) => {
          setHistory(h);
          setBeerStats(stats);
        })
        .catch((e) => setError(message(e)));
  }, [eventId, beerId, latestTransactionId, exchangeVersion, historySampleAt]);
  useEffect(() => {
    if (!eventId || !pagedReceipts) return;
    let cancelled = false;
    void appApi.get<{ total: number; items: Tx[] }>(
      `/olbors/${eventId}/transactions?offset=${offset}&limit=100${beerId ? `&beerId=${beerId}` : ""}${customerId ? `&customerId=${customerId}` : ""}`,
    )
      .then((next) => { if (!cancelled) setReceiptPage({ ...next, key: receiptsKey }); })
      .catch((e) => { if (!cancelled) setReceiptPage({ key: receiptsKey, total: 0, items: [], error: message(e) }); });
    return () => { cancelled = true; };
  }, [eventId, beerId, customerId, offset, pagedReceipts, receiptsKey, latestTransactionId, exchangeVersion]);
  useEffect(() => {
    setOffset(0);
  }, [eventId, beerId, customerId, tab]);
  useEffect(() => {
    if (search.get("edit") !== "profile") return;
    const own = data?.customers.find((c) => c.uid === user?.uid && c.id === customerId);
    if (own) setProfile((current) => current ?? own);
  }, [search, data?.customers, customerId, user?.uid]);
  const recipients = data?.customers.filter((c) => c.id !== data.myCustomerId) ?? [];
  const isGift = Boolean(buy?.allow_buy_for_others && buyForOthers);
  const effectiveRecipientId = isGift && recipients.some((c) => c.id === recipientId) ? recipientId : "";
  const awaitingRecipient = isGift && !effectiveRecipientId;
  const activeServing = buy?.volumes.find((entry) => entry.volume_ml === volume);
  const quantityLimit = Math.min(maxUnitsPerPurchase, activeServing?.stock ?? maxUnitsPerPurchase);
  const purchasable = data?.event.status === "live" && buy?.active && !!activeServing && quantityLimit > 0;
  const canQuote = purchasable && !awaitingRecipient && Number.isInteger(qty) && qty >= 1 && qty <= quantityLimit;
  const quoteKey = JSON.stringify([eventId, buyId, buy?.current_price, buy?.base_price, buy?.fixed_price, buy?.allow_buy_for_others, buy?.other_price_adjustment, buy?.promotion?.id, data?.event.checkoutRevision, data?.event.superOffer?.id, qty, volume, effectiveRecipientId, quoteNonce]);
  const activeCheckout = canQuote && checkout?.key === quoteKey ? checkout : null;
  const currentQuote = activeCheckout?.quote;
  const quoteLoading = canQuote && !activeCheckout;
  const hasCheckout = !!buy;
  useEffect(() => {
    if (!hasCheckout) return;
    const dialog = buyDialog.current;
    dialog?.showModal();
    return () => { dialog?.close(); };
  }, [hasCheckout]);
  useEffect(() => {
    if (!canQuote || !buyId) return;
    let cancelled = false;
    void appApi.post<PurchaseQuote>(`/olbors/${eventId}/quote`, { beerId: buyId, qty, volume_ml: volume, ...(effectiveRecipientId ? { recipientId: effectiveRecipientId } : {}) })
      .then((quote) => { if (!cancelled) setCheckout({ key: quoteKey, quote }); })
      .catch((e) => { if (!cancelled) setCheckout({ key: quoteKey, error: message(e) }); });
    return () => { cancelled = true; };
  }, [eventId, buyId, qty, volume, quoteKey, canQuote, effectiveRecipientId]);
  useEffect(() => {
    if (!currentQuote) return;
    const timer = setTimeout(() => setQuoteNonce((n) => n + 1), Math.max(1, Date.parse(currentQuote.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [currentQuote]);
  async function upload(file: File, purpose: "beer" | "exchange" = "beer"): Promise<string> {
    if (purpose !== "exchange" && file.size > 5 * 1024 * 1024)
      throw new Error("Maksimal bildestørrelse er 5 MB.");
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("Kunne ikke lese bildet."));
      r.readAsDataURL(file);
    });
    return (
      await appApi.post<{ url: string }>(`/olbors/${eventId}/images`, {
        dataUrl,
        purpose,
      })
    ).url;
  }
  async function action(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(message(e));
      // A protected quote can commit new prices while rejecting the sale.
      // Refresh before allowing another confirmation, even without the live stream.
      await load().catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await action(async () => {
      const d = await appApi.post<Exchange>("/olbors", { name: f.get("name") });
      window.location.assign(`/olbors/${d.id}`);
    });
  }
  async function saveBeer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      body: Record<string, unknown> = {};
    for (const k of ["name", "brewery", "style", "description", "image_url"])
      body[k] = f.get(k);
    for (const k of [
      "abv",
      "ibu",
      "position",
      "base_price",
      "min_price",
      "max_price",
      "current_price",
    ])
      body[k] = Number(f.get(k));
    body.cost_price = String(f.get("cost_price") ?? "").trim() ? Number(f.get("cost_price")) : null;
    body.active = f.get("active") === "on";
    body.fixed_price = f.get("fixed_price") === "on";
    body.allow_buy_for_others = f.get("allow_buy_for_others") === "on";
    body.other_price_adjustment = Number(f.get("other_price_adjustment") ?? 0);
    body.volumes = String(f.get("volumes"))
      .split(",")
      .map((s) => {
        const [ml, stock] = s.trim().split(":");
        return {
          volume_ml: Number(ml),
          ...(stock?.trim() ? { stock: Number(stock) } : {}),
        };
      });
    await action(async () => {
      const file = f.get("image");
      if (file instanceof File && file.size)
        body.image_url = await upload(file);
      if (editing?.id)
        await appApi.put(`/olbors/${eventId}/beers/${editing.id}`, body);
      else await appApi.post(`/olbors/${eventId}/beers`, body);
      setEditing(null);
    });
  }
  const selectedCustomer = data?.customers.find((c) => c.id === data.myCustomerId);
  const startPurchase = async (beer: Beer) => {
    let own = selectedCustomer;
    if (!own) {
      try { own = await appApi.post<Customer>(`/olbors/${eventId}/join`); await load(); }
      catch (e) { setError(message(e)); return; }
    }
    if (!own.missingProfileFields || own.missingProfileFields.length) { setProfileWarning(own); return; }
    setError(""); setCheckoutError(""); setBuyForOthers(false); setRecipientId(""); setCheckout(null);
    purchaseRequest.current = null;
    setBuyId(beer.id); setVolume(beer.volumes.find((serving) => serving.stock !== 0)?.volume_ml ?? beer.volumes[0]?.volume_ml ?? 500); setQty(1);
  };
  const detailBeer = data?.beers.find((b) => b.id === beerId),
    detailCustomer = data?.customers.find((c) => c.id === customerId);
  const txs =
    kiosk || (tab === "market" && !beerId && !customerId)
      ? (data?.transactions ?? [])
      : currentReceipts?.items ?? [];
  const rankingConfig = RANKINGS.find((entry) => entry.field === ranking) ?? RANKINGS[0];
  const rankValue = (customer: Customer, field: typeof ranking) => {
    if (field === "bac") return customer.bacDetails?.available ? customer.bac : null;
    return customer[field] ?? 0;
  };
  const sortedRanking = (field: typeof ranking) => [...(data?.customers ?? [])].sort((a, b) =>
    (rankValue(b, field) ?? -1) - (rankValue(a, field) ?? -1) || a.name.localeCompare(b.name, "nb-NO")
  );
  const chosenRecipient = effectiveRecipientId ? data?.customers.find((c) => c.id === effectiveRecipientId) : selectedCustomer;
  const closedOverview = data?.event.status === "closed" && !beerId && !customerId && (tab === "market" || kiosk);
  const openKiosk = () => void action(async () => {
    const link = await appApi.get<{ path: string }>(`/olbors/${eventId}/kiosk-link`);
    window.open(link.path, "_blank", "noopener,noreferrer");
  });
  const selectTab = setTab;
  if (kiosk && data && !closedOverview) {
    const beers = marketBeers.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, "nb-NO"));
    return <KioskDashboard name={data.event.name} marketBeers={beers}
      purchases={data.transactions} popularity={data.beerPopularity ?? []} records={data.kioskRecords}
      event={data.event.marketEvent} offer={data.event.superOffer} active={data.event.status === "live"}
      error={error}
      rankings={RANKINGS.map(({ field, label, unit }) => ({
        label, unit, entries: sortedRanking(field).filter((customer) => rankValue(customer, field) != null).slice(0, 3)
          .map((customer) => ({ ...customer, score: rankValue(customer, field) ?? 0 })),
      }))} />;
  }
  const content = (
    <div
      ref={scrollArea}
      className={`olbors ${kiosk ? "ol-kiosk" : ""} ${kiosk && closedOverview ? "ol-kiosk-closed" : ""}`}
    >
      <header className="ol-header">
        {!kiosk && data?.event.image_url && (
          <img
            className="ol-event-image"
            src={data.event.image_url}
            alt=""
            onError={(e) => {
              e.currentTarget.hidden = true;
            }}
          />
        )}
        <div className="ol-event-heading">
          <h1>{data?.event.name ?? "Ølbørs"}</h1>
          {!kiosk && data && (
            <div className="ol-market-status">
              <LiveIndicator status={data.event.status} connected={connected} />
              <span>
                {new Date().toLocaleDateString("nb-NO", {
                  day: "numeric",
                  month: "long",
                })}
              </span>
            </div>
          )}
        </div>
        {!kiosk && data?.isAdmin && <button className="ol-header-admin" aria-pressed={tab === "admin"} onClick={() => selectTab("admin")}>Administrasjon</button>}
        {!kiosk && data && !data.myCustomerId && data.event.status !== "closed" && (
          <div className="ol-header-buttons"><button disabled={busy} onClick={() => void action(() => appApi.post(`/olbors/${eventId}/join`))}>Bli med på børsen</button></div>
        )}
      </header>
      {error && (
        <p role="alert" className="ol-error">
          {error}
        </p>
      )}
      {loading && <p>Henter børsen …</p>}
      {!eventId && !loading && (
        <>
          <form onSubmit={create} className="ol-card ol-actions">
            <label>
              Navn på ny børs
              <input
                name="name"
                required
                maxLength={150}
                placeholder="Gnomguttans ølbørs"
              />
            </label>
            <button disabled={busy}>Opprett børs</button>
          </form>
          <div className="ol-grid ol-exchange-list">
            {events.map((e) => (
              <Link className="ol-card ol-exchange-card" key={e.id} to={`/olbors/${e.id}`}>
                <span className="ol-exchange-thumb" aria-hidden="true">
                  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 9h12v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9Zm12 1h2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-2M4 9a2.5 2.5 0 0 1 2.6-3.6 3.5 3.5 0 0 1 6-.9A3 3 0 0 1 17 9m-8 3v5m4-5v5" />
                  </svg>
                  {e.image_url && <img key={e.image_url} src={e.image_url} alt="" loading="lazy" decoding="async" onError={(event) => { event.currentTarget.hidden = true; }} />}
                </span>
                <div className="ol-exchange-card-text">
                  <h2>{e.name}</h2>
                  <span>{e.status === "live" ? "Åpen" : e.status === "closed" ? "Avsluttet" : "Klargjøres"}</span>
                  {e.adminUids.includes(user?.uid ?? 0) && <small>Administrator</small>}
                </div>
                <span className="ol-exchange-card-arrow" aria-hidden="true">›</span>
              </Link>
            ))}
          </div>
          {!events.length && (
            <p>Ingen børser ennå. Opprett den første ovenfor.</p>
          )}
        </>
      )}
      {data && (
        <>
          {!kiosk && (
            <nav ref={stickyNav} className="ol-tabs" aria-label="Ølbørs">
              <button
                aria-label={data.event.status === "closed" ? "Oppsummering" : "Marked"}
                aria-pressed={tab === "market" && !beerId && !customerId}
                onClick={() => selectTab("market")}
              >
                <OlborsTabIcon icon="market" />
                <span className="ol-tab-label">{data.event.status === "closed" ? <>
                  <span className="ol-full-label">Oppsummering</span>
                  <span className="ol-short-label">Resultat</span>
                </> : "Marked"}</span>
              </button>
              <button
                aria-label="Deltakere"
                aria-pressed={tab === "customers" && !beerId && !customerId}
                onClick={() => selectTab("customers")}
              >
                <OlborsTabIcon icon="customers" />
                <span className="ol-tab-label">Deltakere</span>
              </button>
              <button
                aria-label="Kjøpshistorikk"
                aria-pressed={tab === "history" && !beerId && !customerId}
                onClick={() => selectTab("history")}
              >
                <OlborsTabIcon icon="history" />
                <span className="ol-tab-label"><span className="ol-full-label">Kjøpshistorikk</span>
                <span className="ol-short-label">Historikk</span></span>
              </button>
              <button aria-label="Topplister" aria-pressed={tab === "rankings" && !beerId && !customerId} onClick={() => selectTab("rankings")}><OlborsTabIcon icon="rankings" /><span className="ol-tab-label">Topplister</span></button>
            </nav>
          )}
          {!beerId && !customerId && tab === "market" && (data.event.marketEvent || data.event.superOffer) && (
            <div className="ol-live-notices">
              {data.event.marketEvent && <MarketEventBanner key={data.event.marketEvent.id} event={data.event.marketEvent} />}
              {data.event.superOffer && <div className="ol-super-offer-banner" role="status"><strong>⚡ Supertilbud · {data.beers.find((b) => b.id === data.event.superOffer?.beerId)?.name}</strong><span>{money(data.event.superOffer.price)} kr/l · {data.event.superOffer.remainingPurchases} tilbudskjøpere igjen · Førstemann til mølla</span></div>}
            </div>
          )}
          {!kiosk && (beerId || customerId) && (
            <Link className="ol-detail-back" to={`/olbors/${eventId}${returnRanking ? `?view=rankings&list=${returnRanking}` : customerId ? "?view=customers" : ""}`}>
              ← {returnRanking ? "Tilbake til topplistene" : customerId ? "Tilbake til deltakerne" : "Tilbake til børsen"}
            </Link>
          )}
          {detailBeer && eventId && (
            <BeerDetails
              eventId={eventId}
              beer={detailBeer}
              history={history}
              stats={beerStats}
              onBuy={() => void startPurchase(detailBeer)}
              busy={busy}
              notForSale={!detailBeer.active ? "Ikke tilgjengelig" : data.event.status !== "live" ? "Børsen er ikke åpen" : detailBeer.volumes.every((serving) => serving.stock === 0) ? "Utsolgt" : undefined}
              endsAt={data.event.ends_at}
              customers={data.customers}
            />
          )}
          {detailCustomer && (
            <CustomerDetails
              customer={detailCustomer}
              canEdit={detailCustomer.uid === user?.uid}
              onEdit={() => setProfile(detailCustomer)}
              closed={data.event.status === "closed"}
            />
          )}{" "}
          {closedOverview && data.summary && eventId && (
            <ClosedOverview
              summary={data.summary}
              customers={data.customers}
              eventId={eventId}
              kiosk={kiosk}
              onHistory={() => setTab("history")}
              myCustomerId={data.myCustomerId}
            />
          )}
          {!closedOverview && (tab === "market" || kiosk) &&
            !beerId &&
            !customerId &&
            data.beers.some((b) => b.active && !b.fixed_price) && (
              <div className="ol-grid ol-market-movers">
                {[
                  ["Vinnere siste timen", true],
                  ["Tapere siste timen", false],
                ].map(([title, winners]) => {
                  const movers = data.beers
                    .filter((b) => b.active && !b.fixed_price && (winners ? hourlyPercent(b) > 0 : hourlyPercent(b) < 0))
                    .sort((a, b) => winners ? hourlyPercent(b) - hourlyPercent(a) : hourlyPercent(a) - hourlyPercent(b))
                    .slice(0, 3);
                  return <section className="ol-card" key={String(title)}>
                    <h2>{title}</h2>
                    {movers.map((b) => (
                        <div className="ol-row" key={b.id}>
                          {kiosk ? <span>{b.name}</span> : <Link to={`/olbors/${eventId}/beer/${b.id}`}>{b.name}</Link>}
                          <strong>{money(hourlyPercent(b))}%</strong>
                        </div>
                      ))}
                    <small>{movers.length ? "Endring siste 60 minutter" : winners ? "Ingen prisøkninger siste time." : "Ingen prisfall siste time."}</small>
                  </section>;
                })}
              </div>
            )}
          {!closedOverview && (tab === "market" || kiosk) && !customerId && !beerId && (
            <div className="ol-grid ol-market-grid">
              {!kiosk && (
                <div className="ol-market-heading">
                  <div>
                    <h2>Øl på børsen</h2>
                    <span>
                      {data.beers.filter((b) => b.active).length} øl · priser
                      per liter
                    </span>
                  </div>
                </div>
              )}
              {marketBeers.length === 0 && <p className="ol-market-empty">Ingen øl er lagt ut på børsen ennå.</p>}
              {marketBeers
                .sort((a, b) => a.position - b.position)

                .map((b) => {
                  const soldOut = b.volumes.every((serving) => serving.stock === 0);
                  return <article
                    className={`ol-card ol-beer ${b.fixed_price ? "ol-market-fixed" : "ol-market-variable"} ${!b.active ? "ol-inactive" : ""}`}
                    key={b.id}
                  >
                    <div className="ol-beer-heading">
                      <img className="ol-mobile-beer-image" src={b.image_url || defaultBeerIcon} alt="" />
                      <h2>{kiosk ? b.name : <Link to={`/olbors/${eventId}/beer/${b.id}`}>{b.name}</Link>}</h2>
                      <p>{b.abv}%{b.style ? ` · ${b.style}` : ""}</p>
                      {b.promotion && <PromotionBadge promotion={b.promotion} compact />}
                    </div>
                    <strong className="ol-price">
                      {money(b.current_price)} <small>kr/l</small>
                      {!kiosk && (b.fixed_price ? <span className="ol-gauge-hour">Fast pris</span> : <MobileHourlyChange change={b.last_hours_change ?? 0} />)}
                    </strong>
                    {b.fixed_price ? <span className="ol-fixed-price">Fast pris</span> : <PriceRange
                      name={b.name}
                      price={b.current_price}
                      min={b.min_price}
                      max={b.max_price}
                      base={b.base_price}
                      change={b.last_hours_change ?? 0}
                    />}
                    {!kiosk && !b.fixed_price && <PriceGauge name={b.name} price={b.current_price} min={b.min_price} max={b.max_price} />}
                    {!kiosk && (
                      <div className="ol-actions">
                        <button
                          className="ol-buy-button"
                          disabled={
                            busy ||
                            !b.active || soldOut ||
                            data.event.status !== "live"
                          }
                          onClick={() => void startPurchase(b)}
                        >
                          {!b.active ? "Skjult" : soldOut ? "Utsolgt" : data.event.status !== "live" ? "Ikke åpen" : <><OlborsTabIcon icon="cart" /> Kjøp</>}
                        </button>
                      </div>
                    )}
                  </article>;
                })}
            </div>
          )}
          {!kiosk && tab === "rankings" && !beerId && !customerId && (
            <section className="ol-card ol-leaderboard">
              <div className="ol-section-heading">
                <h2>Topplister</h2>
                {selectedCustomer && <button type="button" onClick={() => navigate(`/olbors/${eventId}/customer/${selectedCustomer.id}`)}>Min profil</button>}
              </div>
              <nav className="ol-ranking-tabs" aria-label="Velg toppliste">
                {RANKINGS.map(({ field, short, icon }) => <button key={field} type="button" aria-pressed={ranking === field} onClick={() => setRanking(field)}><OlborsTabIcon icon={icon} />{short}</button>)}
              </nav>
              <h3>{rankingConfig.label}</h3>
              {ranking === "alcoholUnits" && <p className="ol-leaderboard-help">{ALCOHOL_UNIT_HELP}</p>}
              {ranking === "bac" && <p className="ol-leaderboard-help">{BAC_HELP}</p>}
              {!data.customers.length && <p>Ingen deltakere ennå.</p>}
              <ol className="ol-ranking-list">
                {sortedRanking(ranking).map((c, i) => {
                  const value = rankValue(c, ranking);
                  return <li key={c.id}>
                    <Link className="ol-ranking-row" to={`/olbors/${eventId}/customer/${c.id}?from=rankings&list=${ranking}`}>
                      <span className="ol-ranking-place" aria-label={value == null ? "Ikke rangert" : `Plass ${i + 1}`}>{value == null ? "–" : i + 1}</span>
                      <CustomerAvatar name={c.name} src={c.profile_image_url} />
                      <span>{c.name}{c.id === data.myCustomerId && <small> · Deg</small>}</span>
                      <strong>{value == null ? "–" : `${money(value)} ${rankingConfig.unit}`}</strong>
                    </Link>
                  </li>;
                })}
              </ol>
            </section>
          )}
          {!kiosk && tab === "customers" && !beerId && !customerId && (
                  <section className="ol-card">
                    <div className="ol-section-heading">
                      <h2>Deltakere</h2>
                      <div className="ol-actions">
                        {data.myCustomerId && <button onClick={() => setProfile(data.customers.find((c) => c.id === data.myCustomerId) ?? null)}>Min profil</button>}
                        {data.isAdmin && (
                          <button onClick={() => setAddMember(true)}>
                            Legg til deltaker
                          </button>
                        )}
                      </div>
                    </div>
                    {!data.customers.length && <p className="ol-view-empty">Ingen deltakere ennå.{data.isAdmin ? " Legg til en deltaker, eller bli med selv." : ""}</p>}
                    {[...data.customers]
                      .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name, "nb-NO"))
                      .map((c) => (
                        <div className="ol-row ol-participant-row" key={c.id}>
                          <Link
                            className="ol-customer-link"
                            to={`/olbors/${eventId}/customer/${c.id}`}
                          >
                            <span className="ol-customer-summary">
                              <CustomerAvatar name={c.name} src={c.profile_image_url} />
                              <span>
                                <strong>{c.name}</strong>
                                <small>
                                  {c.drinks ?? 0} serveringer ·{" "}
                                  {money(c.liters)} L ·{" "}
                                  {c.bacDetails?.available
                                    ? data.event.status === "closed" ? `${money(c.peakBac ?? 0)} ‰ toppromille` : `${money(c.bac)} ‰`
                                    : "Promille: –"}
                                </small>
                              </span>
                            </span>
                            <strong>{money(c.spend)} kr</strong>
                          </Link>

                        </div>
                      ))}
                  </section>
          )}
          {!closedOverview && (tab === "history" ||
            tab === "market" ||
            kiosk ||
            beerId ||
            customerId) && (
            <section className="ol-card ol-purchases">
              <div className="ol-purchases-heading">
                <h2>{customerId ? "Deltakerens kjøpshistorikk" : tab === "history" ? "Kjøpshistorikk" : "Siste kjøp"}</h2>
                {tab === "market" && !beerId && !customerId && !kiosk && (
                  <button onClick={() => setTab("history")}>Se hele historikken</button>
                )}
              </div>
              {txs.length > 0 && <div className="ol-table">
                <table>
                  <thead>
                    <tr>
                      <th>Tid</th>
                      <th>Deltaker</th>
                      <th>Øl</th>
                      <th>Antall</th>
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {txs
                      .slice(
                        0,
                        kiosk
                          ? 3
                          : tab === "market" && !beerId && !customerId
                            ? 10
                            : undefined,
                      )
                      .map((t) => (
                        <tr key={t.id}>
                          <td>
                            {new Date(t.created_at).toLocaleString("nb-NO")}
                          </td>
                          <td>
                            {kiosk ? (
                              t.customer_name
                            ) : (
                              <Link
                                to={`/olbors/${eventId}/customer/${t.customer_id}`}
                              >
                                {t.customer_name}
                              </Link>
                            )}
                            {t.buyer_name && <small className="ol-gift-origin">{customerId === t.buyer_customer_id && customerId !== t.customer_id ? `Kjøpt til ${t.customer_name ?? "Ukjent deltaker"}` : `Kjøpt av ${t.buyer_name}`}</small>}
                          </td>
                          <td>
                            {kiosk ? (
                              t.beer_name
                            ) : (
                              <Link
                                to={`/olbors/${eventId}/beer/${t.event_beer_id}`}
                              >
                                {t.beer_name}
                              </Link>
                            )}
                          </td>
                          <td>
                            {t.qty} × {t.volume_ml} ml
                          </td>
                          <td>{t.buyer_customer_id && customerId === t.customer_id && customerId !== t.buyer_customer_id ? "Ikke belastet" : `${money(t.total_price ?? t.unit_price)} kr`}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>}
              {pagedReceipts && !currentReceipts ? <p role="status" className="ol-view-empty">Henter kjøpshistorikk …</p>
                : currentReceipts?.error && pagedReceipts ? <p role="alert" className="ol-view-empty">{currentReceipts.error}</p>
                  : !txs.length && <p className="ol-view-empty">Ingen kjøp ennå.</p>}
              {pagedReceipts && currentReceipts && !currentReceipts.error && currentReceipts.total > 100 && (
                <div className="ol-purchases-pager">
                  <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Forrige</button>
                  <span>{offset + 1}–{offset + txs.length} av {currentReceipts.total}</span>
                  <button disabled={offset + 100 >= currentReceipts.total} onClick={() => setOffset(offset + 100)}>Neste</button>
                </div>
              )}
            </section>
          )}
          {tab === "admin" && data.isAdmin && !kiosk && (
            <>
              <div className="ol-admin-kiosk"><button type="button" onClick={openKiosk}>Åpne kiosk</button></div>
              <nav className="ol-admin-sections" aria-label="Administrasjonsområder">
                {[["events", "Markedshendelser", "Børskrakk, boom og automatikk"], ["offers", "Supertilbud", "Tilbudspris og førstemann til mølla"], ["promotions", "Rabatt på et øl", "Tidsbegrenset eller for neste kjøp"], ["checkout", "Kurtasje og rabatter", "Personlige kjøpsregler"], ["pricing", "Prisalgoritme", "Kjøpstrykk og tapsvern"], ["beers", "Øl og lager", "Bilder, priser og serveringer"], ["roles", "Brukerroller", "Administratorer og deltakere"]].map(([id, label, description]) => <a key={id} href={`#ol-admin-${id}`}><strong>{label}</strong><small>{description}</small></a>)}
              </nav>
              {data.event.house && <HouseSummary house={data.event.house} />}
              {data.event.offerSettings && <SuperOfferControls key={JSON.stringify(data.event.offerSettings)} settings={data.event.offerSettings} offer={data.event.superOffer ?? null} beers={managedBeers} busy={busy}
                onSave={async (offerSettings) => { if (!await action(() => appApi.put(`/olbors/${eventId}`, { offerSettings }))) throw new Error("Kunne ikke lagre supertilbud."); }}
                onStart={async () => { if (!await action(() => appApi.post(`/olbors/${eventId}/super-offer`, {}))) throw new Error("Kunne ikke starte tilbud."); }}
                onStop={async () => { if (!await action(() => appApi.delete(`/olbors/${eventId}/super-offer`))) throw new Error("Kunne ikke stoppe tilbud."); }} />}
              {data.event.checkoutSettings && <CheckoutControls key={JSON.stringify(data.event.checkoutSettings)} settings={data.event.checkoutSettings} busy={busy}
                onSave={async (checkoutSettings) => { if (!await action(() => appApi.put(`/olbors/${eventId}`, { checkoutSettings }))) throw new Error("Kunne ikke lagre kjøpsregler."); }} />}
              <section className="ol-card">
                <h2>Kjøpsregler</h2>
                <form key={maxUnitsPerPurchase} onSubmit={(e) => {
                  e.preventDefault();
                  const limit = Number(new FormData(e.currentTarget).get("maxUnitsPerPurchase"));
                  void action(() => appApi.put(`/olbors/${eventId}`, { maxUnitsPerPurchase: limit }));
                }}>
                  <label>Maks enheter per kjøp
                    <input name="maxUnitsPerPurchase" type="number" min="1" max="100" step="1" required defaultValue={maxUnitsPerPurchase} disabled={busy} />
                  </label>
                  <p>Standard er 1 enhet. Grensen gjelder alle deltakere og serveren avviser kjøp over grensen.</p>
                  <button disabled={busy}>Lagre kjøpsgrense</button>
                </form>
              </section>
              <BeerPromotionControls beers={managedBeers} live={data.event.status === "live"} busy={busy}
                onStart={(id, request) => action(() => appApi.post(`/olbors/${eventId}/beers/${id}/promotion`, request))}
                onStop={(id) => action(() => appApi.delete(`/olbors/${eventId}/beers/${id}/promotion`))} />
              {data.event.pricingSettings && data.event.house && <PricingControls
                key={JSON.stringify(data.event.pricingSettings)}
                settings={data.event.pricingSettings} house={data.event.house} busy={busy}
                onSave={async (pricingSettings) => { setPricingSaved(false); if (!await action(() => appApi.put(`/olbors/${eventId}`, { pricingSettings }))) throw new Error("Kunne ikke lagre prisreglene."); setPricingSaved(true); }}
              />}
              {pricingSaved && <p role="status">Prisreglene er lagret.</p>}
              {data.event.marketSettings && <MarketEventControls
                key={JSON.stringify(data.event.marketSettings)} settings={data.event.marketSettings} event={data.event.marketEvent ?? null} busy={busy}
                onSave={async (marketSettings) => { if (!await action(() => appApi.put(`/olbors/${eventId}`, { marketSettings }))) throw new Error("Kunne ikke lagre hendelsesreglene."); }}
                onStart={async (type, percent, durationSeconds) => { if (!await action(() => appApi.post(`/olbors/${eventId}/market-events`, { type, percent, durationSeconds }))) throw new Error("Kunne ikke starte hendelsen."); }}
                onStop={async () => { if (!await action(() => appApi.delete(`/olbors/${eventId}/market-events/current`))) throw new Error("Kunne ikke avslutte hendelsen."); }}
              />}
              <section className="ol-card">
                <h2>Styr børsen</h2>
                <label>
                  Børsbilde
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={busy}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file)
                        void action(async () =>
                          appApi.put(`/olbors/${eventId}`, {
                            image_url: await upload(file, "exchange"),
                          }),
                        );
                    }}
                  />
                </label>
                <div className="ol-actions">
                  <label>
                    Status
                    <select
                      aria-label="Status"
                      value={data.event.status}
                      disabled={busy}
                      onChange={(e) =>
                        void action(() =>
                          appApi.put(`/olbors/${eventId}`, {
                            status: e.target.value,
                          }),
                        )
                      }
                    >
                      <option value="draft">Klargjøres</option>
                      <option value="live">Åpen</option>
                      <option value="closed">Avsluttet</option>
                    </select>
                  </label>
                  <button onClick={() => setEditing(blankBeer)}>
                    Legg til øl
                  </button>
                  <button
                    onClick={() => {
                      const name = window.prompt(
                        "Navn på børsen",
                        data.event.name,
                      );
                      if (name)
                        void action(() =>
                          appApi.put(`/olbors/${eventId}`, { name }),
                        );
                    }}
                  >
                    Endre navn
                  </button>
                </div>
              </section>
              <section id="ol-admin-beers" className="ol-card">
                <h2>Administrer øl</h2>
                {!managedBeers.length && <p>Ingen øl å administrere.</p>}
                {managedBeers.map((beer) => (
                  <div className="ol-row" key={beer.id}>
                    <span>
                      {beer.name}{!beer.active && " · Inaktiv"}
                    </span>
                    <button
                      disabled={busy}
                      aria-label={`Rediger ${beer.name}`}
                      onClick={() => setEditing(beer)}
                    >
                      Rediger
                    </button>
                  </div>
                ))}
              </section>
              <section id="ol-admin-roles" className="ol-card">
                <h2>Administratorer og vanlige brukere</h2>
                {people.map((p) => (
                  <div className="ol-row" key={p.uid}>
                    <span>{p.name}</span>
                    <select
                      aria-label={`Rolle for ${p.name}`}
                      disabled={busy}
                      value={
                        data.event.adminUids.includes(p.uid)
                          ? "admin"
                          : "regular"
                      }
                      onChange={(e) =>
                        void action(() =>
                          appApi.put(`/olbors/${eventId}/roles`, {
                            uid: p.uid,
                            role: e.target.value,
                          }),
                        )
                      }
                    >
                      <option value="regular">Vanlig</option>
                      <option value="admin">Administrator</option>
                    </select>
                  </div>
                ))}
              </section>
              <section className="ol-card">
                <h2>Koble historiske kunder</h2>
                <p>Koblingen beholder kundens kjøp og statistikk.</p>
                {data.customers.map((c) => (
                  <div className="ol-row" key={c.id}>
                    <span>{c.name}</span>
                    <select
                      aria-label={`Bruker for ${c.name}`}
                      disabled={busy}
                      value={c.uid ?? ""}
                      onChange={(e) => {
                        const uid = e.target.value
                          ? Number(e.target.value)
                          : null;
                        const existing = data.customers.find(
                          (other) =>
                            other.id !== c.id &&
                            other.uid === uid &&
                            uid !== null,
                        );
                        if (
                          existing &&
                          !window.confirm(
                            `Slå sammen ${existing.name} med ${c.name}? Begge kundenes kjøp blir beholdt på ${c.name}.`,
                          )
                        )
                          return;
                        void action(() =>
                          appApi.put(`/olbors/${eventId}/customers/${c.id}`, {
                            uid,
                            merge: Boolean(existing),
                          }),
                        );
                      }}
                    >
                      <option value="">Ikke koblet</option>
                      {people.map((p) => (
                        <option key={p.uid} value={p.uid}>
                          {p.name}
                        </option>
                      ))}
                    </select>

                  </div>
                ))}
              </section>
              <section className="ol-card">
                <h2>Slett ølbørs</h2>
                <p>Sletter børsen, deltakerprofilene på børsen, alle kjøp og hele prishistorikken permanent.</p>
                <button disabled={busy} onClick={async () => {
                  if (!window.confirm(`Slette «${data.event.name}» permanent? Alle kjøp, deltakerprofiler på børsen og prishistorikk slettes. Dette kan ikke angres.`)) return;
                  setBusy(true);
                  setError("");
                  try {
                    await appApi.delete(`/olbors/${eventId}`);
                    navigate("/olbors", { replace: true });
                  } catch (e) {
                    setError(message(e));
                  } finally {
                    setBusy(false);
                  }
                }}>Slett ølbørs</button>
              </section>
            </>
          )}
        </>
      )}
      {buy && (
        <dialog ref={buyDialog} className="ol-modal ol-purchase-dialog" aria-labelledby="ol-purchase-title"
          onCancel={(e) => { e.preventDefault(); if (!checkoutInFlight.current) setBuyId(null); }}
          onClick={(e) => { if (e.target === e.currentTarget && !checkoutInFlight.current) setBuyId(null); }}>
          <form className="ol-card ol-purchase-card" onSubmit={async (e) => {
            e.preventDefault();
            if (!currentQuote || busy || checkoutInFlight.current) return;
            const key = JSON.stringify([buy.id, volume, qty, effectiveRecipientId]);
            const request = purchaseRequest.current?.key === key ? purchaseRequest.current : { key, id: crypto.randomUUID() };
            purchaseRequest.current = request;
            checkoutInFlight.current = true;
            setBusy(true); setCheckoutError("");
            try {
              await appApi.post(`/olbors/${eventId}/purchases`, {
                requestId: request.id, beerId: buy.id, quoteId: currentQuote.id, qty, volume_ml: volume,
                expectedPrice: currentQuote.expectedPrice, ...(effectiveRecipientId ? { recipientId: effectiveRecipientId } : {}),
              });
              setBuyId(null);
              await load().catch(() => {});
            } catch (e) {
              setCheckoutError(message(e));
              await load().catch(() => {});
              setQuoteNonce((n) => n + 1);
            } finally {
              checkoutInFlight.current = false;
              setBusy(false);
            }
          }}>
            <header className="ol-purchase-header">
              <div><span className="ol-purchase-eyebrow">Ølbørs · Kjøp øl</span><h2 id="ol-purchase-title">{buy.name}</h2></div>
              <button className="ol-purchase-close" type="button" disabled={busy} aria-label="Lukk kjøpet" onClick={() => setBuyId(null)}>×</button>
            </header>
            <div className="ol-purchase-fields">
              {buy.allow_buy_for_others && <>
                <div className="ol-gift-toggle" role="group" aria-label="Hvem er kjøpet til?">
                  {[false, true].map((gift) => <button key={String(gift)} type="button" disabled={busy || (gift && !recipients.length)} aria-pressed={isGift === gift} onClick={() => {
                    if (isGift === gift) return;
                    setBuyForOthers(gift); setRecipientId(""); setCheckoutError("");
                  }}>{gift ? "Kjøp til andre" : "Kjøp til meg"}</button>)}
                </div>
                {isGift && <label htmlFor="ol-purchase-recipient">Mottaker
                  <select id="ol-purchase-recipient" required disabled={busy} value={effectiveRecipientId} onChange={(e) => { setRecipientId(e.target.value); setCheckoutError(""); }}>
                    <option value="">Velg mottaker</option>
                    {recipients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </label>}
              </>}
              {buy.allow_buy_for_others && !recipients.length && <p className="ol-purchase-hint">Ingen andre har blitt med på børsen ennå.</p>}
              {isGift && chosenRecipient && !awaitingRecipient && <div className="ol-purchase-recipient">
                <CustomerAvatar name={chosenRecipient.name} src={chosenRecipient.profile_image_url} />
                <div><strong>Til {chosenRecipient.name}</strong><small>Beløpet legges på din barregning. Mottakeren ser hvem som kjøpte.</small></div>
              </div>}
              {(buy.volumes.length === 1 && maxUnitsPerPurchase === 1) ? (
                <p className="ol-serving-summary"><span>Servering</span><strong>1 × {buy.volumes[0].volume_ml} ml</strong></p>
              ) : <div className="ol-purchase-quantity">
                <label>Volum
                  <select value={volume} disabled={busy} onChange={(e) => {
                    const next = Number(e.target.value);
                    const serving = buy.volumes.find((entry) => entry.volume_ml === next);
                    setVolume(next); setQty((count) => Math.max(1, Math.min(count, serving?.stock ?? maxUnitsPerPurchase)));
                    setCheckoutError("");
                  }}>
                    {buy.volumes.map((v) => <option disabled={v.stock === 0} key={v.volume_ml} value={v.volume_ml}>{v.volume_ml} ml{v.stock === 0 ? " · Utsolgt" : ""}</option>)}
                  </select>
                </label>
                {maxUnitsPerPurchase > 1 && <label>Antall
                  <input type="number" min={1} max={Math.max(1, quantityLimit)} step={1} value={qty} disabled={busy} onChange={(e) => {
                    setQty(Number(e.target.value)); setCheckoutError("");
                  }} required />
                </label>}
              </div>}
              {!purchasable && <p className="ol-purchase-hint">{data?.event.status !== "live" || !buy.active ? "Kjøpet er ikke tilgjengelig lenger." : "Denne serveringen er utsolgt."}</p>}
              {purchasable && qty > quantityLimit && <p className="ol-purchase-hint">Bare {quantityLimit} igjen. Velg et lavere antall.</p>}
              {currentQuote && <div className="ol-checkout-totals">
                <p><span>{buy.fixed_price ? "Fast pris" : "Ølpris"}{currentQuote.superOfferApplied ? " · Supertilbud" : ""}</span><strong>{money(currentQuote.subtotal)} kr</strong></p>
                {currentQuote.adjustments.map((adjustment, index) => <p key={index} className={adjustment.percent < 0 ? "ol-up" : "ol-down"}><span>{adjustment.name}</span><strong>{adjustment.percent > 0 ? "+" : ""}{money(adjustment.percent)} %</strong></p>)}
                {currentQuote.adjustments.length > 0 && <p><span>Pris etter rabatt og påslag</span><strong>{money(currentQuote.adjustedSubtotal)} kr</strong></p>}
                {(currentQuote.promotionDiscount ?? 0) > 0 && <p className="ol-up"><span>Øltilbud (−{currentQuote.promotionPercent} %)</span><strong>−{money(currentQuote.promotionDiscount ?? 0)} kr</strong></p>}
                {currentQuote.commissionFee !== 0 && <p><span>Kurtasje</span><strong>{money(currentQuote.commissionFee)} kr</strong></p>}
                {effectiveRecipientId && <p><span>Prisjustering ved gavekjøp</span><strong>{(currentQuote.recipientAdjustment ?? 0) > 0 ? "+" : ""}{money(currentQuote.recipientAdjustment ?? 0)} kr</strong></p>}
              </div>}
              {activeCheckout?.error && <div className="ol-purchase-error" role="alert"><p>{activeCheckout.error}</p><button type="button" disabled={busy} onClick={() => setQuoteNonce((n) => n + 1)}>Hent pris på nytt</button></div>}
              {checkoutError && <p className="ol-purchase-error" role="alert">{checkoutError}</p>}
            </div>
            <footer className="ol-purchase-footer">
              <p className="ol-checkout-total" aria-live="polite"><span>Du betaler</span><strong>{currentQuote ? `${money(currentQuote.total)} kr` : quoteLoading ? "Henter pris …" : "–"}</strong></p>
              <button type="submit" disabled={busy || !currentQuote}><OlborsTabIcon icon="cart" /> {busy ? "Registrerer kjøpet …" : "Bekreft kjøp"}</button>
            </footer>
          </form>
        </dialog>
      )}
      {profileWarning && <div className="ol-modal" role="dialog" aria-modal="true" aria-label="Fyll ut profilen">
        <section className="ol-card"><h2>Fyll ut profilen før du kjøper</h2><p>Du må fylle ut vekt, høyde, skostørrelse, kjønn, arbeidsforhold og sivilstatus først. Eventuelle ekstra felt som brukes av børsens kjøpsregler, må også fylles ut.</p>
          <div className="ol-actions"><button onClick={() => { const own = profileWarning; setProfileWarning(null); navigate(`/olbors/${eventId}/customer/${own.id}?edit=profile`); }}>Fyll ut min profil</button><button onClick={() => setProfileWarning(null)}>Avbryt</button></div>
        </section></div>}
      {editing && (
        <div
          className="ol-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Rediger øl"
        >
          <form className="ol-card" onSubmit={saveBeer}>
            <h2>{editing.id ? "Rediger øl" : "Legg til øl"}</h2>
            <div className="ol-grid">
              <label>Innkjøpspris kr/l
                <input name="cost_price" type="number" min="0" max="100000" step="any" defaultValue={editing.cost_price ?? ""} />
                <small>Tomt felt bruker grunnpris som estimert kostnad.</small>
              </label>
              {[
                ["name", "Navn"],
                ["brewery", "Bryggeri"],
                ["style", "Stil"],
                ["description", "Beskrivelse"],
              ].map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    name={k}
                    required={k === "name"}
                    defaultValue={String(editing[k as keyof Beer] ?? "")}
                  />
                </label>
              ))}
              {[
                ["base_price", "Grunnpris kr/l"],
                ["min_price", "Minstepris"],
                ["max_price", "Makspris"],
                ["current_price", "Nåværende pris"],
                ["abv", "Alkohol %"],
                ["ibu", "IBU"],
                ["position", "Rekkefølge"],
              ].map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    name={k}
                    type="number"
                    min={k.includes("price") ? -100000 : 0}
                    step="any"
                    required
                    defaultValue={Number(k === "current_price" ? editing.normal_price ?? editing.current_price ?? 0 : editing[k as keyof Beer] ?? 0)}
                  />
                </label>
              ))}
            </div>
            <fieldset className="ol-beer-rules">
              <legend>Kjøpsregler for ølet</legend>
              <label className="ol-inline-check"><input name="fixed_price" type="checkbox" defaultChecked={editing.fixed_price} /> Fast pris, uten børsregler, påslag eller kurtasje</label>
              <small>Grunnpris pr. liter brukes også som fast pris. Sett den til 0 for gratis serveringer.</small>
              <label className="ol-inline-check"><input name="allow_buy_for_others" type="checkbox" defaultChecked={editing.allow_buy_for_others} /> Tillat kjøp til andre deltakere</label>
              <label>Prisjustering ved kjøp til andre (kr per servering)
                <input name="other_price_adjustment" type="number" step="0.01" defaultValue={editing.other_price_adjustment ?? 0} />
              </label>
            </fieldset>
            <BeerImagePicker key={editing.id || "new"} initialImage={editing.image_url} />
            <label>
              Volum og lager (ml:antall, komma mellom volum)
              <input
                name="volumes"
                required
                defaultValue={editing.volumes
                  ?.map(
                    (v) =>
                      `${v.volume_ml}${v.stock == null ? "" : `:${v.stock}`}`,
                  )
                  .join(", ")}
                placeholder="330:24, 500:12"
              />
            </label>
            <label>
              <input
                name="active"
                type="checkbox"
                defaultChecked={editing.active}
              />{" "}
              Aktiv på børsen
            </label>
            <div className="ol-actions">
              <button disabled={busy}>Lagre øl</button>
              {editing.id && data?.isAdmin && <button
                type="button"
                className="ol-delete-beer"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Slette «${editing.name}» fra børsen? Ølet kan ikke kjøpes lenger. Tidligere kjøp og prishistorikk beholdes.`)) return;
                  void action(async () => {
                    await appApi.delete(`/olbors/${eventId}/beers/${editing.id}`);
                    setEditing(null);
                  });
                }}
              >Slett øl</button>}
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditing(null)}
              >
                Avbryt
              </button>
            </div>
            {error && <p role="alert">{error}</p>}
          </form>
        </div>
      )}
    </div>
  );
  const profileDialog = profile && (
    <div
      className="ol-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Rediger deltaker"
    >
      <form
        className="ol-card"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body: Record<string, unknown> = {};
          for (const k of [
            "phone",
            "shoe_size",
            "weight",
            "height",
            "marital_status",
            "gender",
            "work_relationship",
            "sexual_orientation",
            "ethnicity",
            "experience_level",
          ])
            body[k] = f.get(k);
          void action(async () => {
            await appApi.put(
              `/olbors/${eventId}/customers/${profile.id}`,
              body,
            );
            setProfile(null);
            if (search.get("edit") === "profile") navigate(`/olbors/${eventId}/customer/${profile.id}`, { replace: true });
          });
        }}
      >
        <h2>{profile.name}</h2>
        <p>
          Dette lagres på <Link to={`/profil/${profile.uid ?? ""}`}>profilen din</Link> og brukes i alle børser du er med i. Profilbildet hentes også derfra.
        </p>
        <div className="ol-grid">
          {[
            ["phone", "Telefon"],
            ["shoe_size", "Skostørrelse"],
            ["weight", "Vekt i kg"],
            ["height", "Høyde i cm"],
            ["marital_status", "Sivilstatus"],
            ["sexual_orientation", "Legning"],
            ["ethnicity", "Etnisitet"],
            ["experience_level", "Erfaring"],
          ].map(([k, label]) => (
            <label key={k}>
              {label}
              <input
                name={k}
                required={["shoe_size", "weight", "height", "marital_status", ...(profile.missingProfileFields ?? [])].includes(k)}
                type={["shoe_size", "weight", "height"].includes(k) ? "number" : "text"}
                min={["shoe_size", "weight", "height"].includes(k) ? "1" : undefined}
                step="any"
                defaultValue={String(profile[k as keyof Customer] ?? "")}
              />
            </label>
          ))}
        </div>
        <label>
          Kjønn
          <select name="gender" required defaultValue={profile.gender ?? ""}>
            <option value="">Ikke oppgitt</option>
            <option value="male">Mann</option>
            <option value="female">Kvinne</option>
            <option value="other">Annet</option>
          </select>
        </label>
        <label>
          Arbeidsforhold
          <select
            name="work_relationship"
            required
            defaultValue={workLabel(profile.work_relationship)}
          >
            <option value="">Velg arbeidsforhold</option>
            {["Student", "Deltidsjobb", "Fulltidsjobb", "Arbeidsledig", "Pensjonist", "Annet"].map(
              (v) => (
                <option key={v}>{v}</option>
              ),
            )}
          </select>
        </label>
        <div className="ol-actions">
          <button disabled={busy}>Lagre profil</button>
          <button
            type="button"
            disabled={busy}
            onClick={() => { setProfile(null); if (search.get("edit") === "profile") navigate(`/olbors/${eventId}/customer/${profile.id}`, { replace: true }); }}
          >
            Avbryt
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </div>
  );
  return kiosk ? (
    content
  ) : (
    <AppLayout>
      {content}
      {profileDialog}
      {addMember && (
        <div
          className="ol-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Legg til deltaker"
        >
          <form
            className="ol-card"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void action(async () => {
                const c = await appApi.post<Customer>(
                  `/olbors/${eventId}/members`,
                  { uid: Number(f.get("uid")) },
                );
                setAddMember(false);
                if (c.uid === user?.uid) setProfile(c);
              });
            }}
          >
            <h2>Legg til deltaker</h2>
            <p>
              Velg en Gnomguttan-bruker. Brukeren får sin egen børsprofil, med
              samme innlogging.
            </p>
            <label>
              Gnomguttan-bruker
              <select
                name="uid"
                aria-label="Gnomguttan-bruker"
                required
                defaultValue=""
              >
                <option value="">Velg bruker</option>
                {people
                  .filter((p) => !data?.customers.some((c) => c.uid === p.uid))
                  .map((p) => (
                    <option key={p.uid} value={p.uid}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            <div className="ol-actions">
              <button disabled={busy}>Legg til bruker</button>
              <button type="button" onClick={() => setAddMember(false)}>
                Avbryt
              </button>
            </div>
          </form>
        </div>
      )}
    </AppLayout>
  );
}
