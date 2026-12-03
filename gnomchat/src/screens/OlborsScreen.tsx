import { Component, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import { Image } from 'expo-image';
import * as WebBrowser from 'expo-web-browser';
import * as Haptics from 'expo-haptics';
import EventSource from 'react-native-sse';
import { useQuery } from '@tanstack/react-query';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '@/theme/useTheme';
import { qk, queryClient } from '@/data/queryClient';
import { appApi, appUrl, errorText } from '@/services/appApi';
import { useAuthStore } from '@/store/authStore';
import { config } from '@/config';
import { pickImage } from '@/utils/images';
import { canShowOlborsGauge, isOlborsPrice, olborsServings } from '@/utils/olborsDisplay';
import { CAN_OUTLINE, volumeIllustration } from '@/utils/olborsVolume.generated';
import { formatGaugeBound, hourlyGaugeChange, PRICE_GAUGE_CENTER, PRICE_GAUGE_VIEWBOX, PRICE_GAUGE_ZONES, priceGaugeNeedle } from '@/utils/olborsPriceGauge.generated';
import { Avatar } from '@/components/Avatar';
import { Button, Card, Chip, Divider, Empty, ErrorBox, Field, IconButton, Loading, Row, Screen, Section, T, ToggleRow, type IconName } from '@/components/ui';
import { Sheet } from '@/components/Sheet';
import type { RootStackParamList } from '@/navigation/types';
import { OlborsAdminControls } from './OlborsAdminControls';

// Ølbørs: the beer stock exchange (docs/olbors.md). Prices move with demand; the
// server computes every quote and receipt; controls never recompute prices locally.

type Promotion = { id: string; percent: number; endsAt: string | null; remainingPurchases: number | null };
type Volume = { volume_ml: number; stock?: number | null };
type Beer = {
  id: string; name: string; brewery: string; style: string; description: string; image_url: string; abv: number; ibu: number;
  position: number; active: boolean; archived_at?: string; base_price: number; min_price: number; max_price: number; current_price: number; normal_price?: number;
  volumes: Volume[]; last_hours_change?: number;
  fixed_price?: boolean; allow_buy_for_others?: boolean; other_price_adjustment?: number; promotion?: Promotion | null;
};
type Customer = { id: string; uid?: number; avatarUpdatedAt?: number; name: string; liters: number; spend: number; bac: number; drinks?: number; alcoholUnits?: number; missingProfileFields?: string[]; peakBac?: number | null;
  bacDetails?: { available: boolean; breakdown: { beerId: string; name: string; qty: number; volume_ml: number; abv: number; grams: number }[] };
};
type Tx = { id: string; beer_name: string; customer_name: string; qty: number; volume_ml: number; unit_price: number; total_price?: number; customer_id: string; created_at: string; buyer_customer_id?: string | null; buyer_name?: string | null };
type Exchange = { id: string; name: string; status: 'draft' | 'live' | 'closed' | string; currency: string; adminUids: number[]; image_url?: string; maxUnitsPerPurchase?: number; checkoutRevision?: string; historySampleAt?: string | null; version?: number; superOffer?: { id: string; beerId: string; price: number } | null; marketEvent?: { id: string; type: 'crash' | 'surge'; percent: number; ends_at: string } | null };
type Snapshot = { event: Exchange; beers: Beer[]; customers: Customer[]; transactions: Tx[]; isAdmin: boolean; myCustomerId: string | null;
  summary?: ClosedSummary | null;
};
type SummaryBeer = { id: string; name: string; quantity: number; liters: number; spend: number; fans: number };
type SummaryTrade = { beerId: string; beer: string; customerId: string; customer: string; pricePerLiter: number };
type SummaryTotals = { transactions: number; quantity: number; liters: number; spend: number; variety: number; averagePrice: number | null; beers: SummaryBeer[]; bestTrade: SummaryTrade | null };
type ClosedSummary = SummaryTotals & { participants: number; buyers: number; favorite: SummaryBeer | null; explorer: { name: string; variety: number } | null; personal: SummaryTotals | null };
type Quote = { id: string; promotionId?: string | null; promotionPercent?: number | null; promotionDiscount?: number; expectedPrice: number; expiresAt: string; unitPrice: number; subtotal: number; commissionFee: number; adjustments: { name: string; percent: number }[]; total: number; superOfferApplied: boolean; recipientId?: string | null; recipientAdjustment?: number; adjustedSubtotal?: number };

type PricePoint = { updated_at: string; new_price: number; old_price: number };
type BeerTrade = { id: string; customer: string; pricePerLiter: number | null; qty: number; volume_ml: number; total: number; timestamp: string; buyer_name?: string | null };
type BeerStats = { quantity: number; liters: number; lowest: number; highest: number; averagePrice: number | null; topCustomers: { id: string; name: string; quantity: number }[]; recentTrades: BeerTrade[] };
type Rank = 'liters' | 'spend' | 'bac' | 'alcoholUnits';
type Tab = 'market' | 'participants' | 'history' | 'top' | 'me' | 'admin';
const rankingOptions: { key: Rank; title: string; short: string; suffix: string; icon: IconName }[] = [
  { key: 'liters', title: 'Mest væske', short: 'Væske', suffix: 'L', icon: 'water-outline' },
  { key: 'spend', title: 'Høyeste barregning', short: 'Regning', suffix: 'kr', icon: 'wallet-outline' },
  { key: 'bac', title: 'Estimert promille', short: 'Promille', suffix: '‰', icon: 'pulse-outline' },
  { key: 'alcoholUnits', title: 'Alkoholenheter', short: 'Enheter', suffix: 'enheter', icon: 'flask-outline' },
];
const mainTabs: { key: Tab; title: string; icon: IconName }[] = [
  { key: 'market', title: 'Marked', icon: 'trending-up-outline' },
  { key: 'participants', title: 'Deltagere', icon: 'people-outline' },
  { key: 'history', title: 'Kjøpshistorikk', icon: 'receipt-outline' },
  { key: 'top', title: 'Topplister', icon: 'podium-outline' },
];

const money = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('nb-NO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '–';
const hasStock = ({ stock }: Volume) => stock == null || stock > 0;
const media = (url?: string) => (url ? (url.startsWith('http') ? url : `${config.appApiHost}${url}`) : undefined);
const STATUS: Record<string, string> = { draft: 'Utkast', live: 'Åpen', closed: 'Stengt' };
const newRequestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function ExchangeThumbnail({ url }: { url?: string }) {
  const { tokens } = useTheme();
  const [failedUrl, setFailedUrl] = useState<string>();
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.exchangeThumb, { backgroundColor: tokens.accentMuted }]}>
      <Ionicons name="beer-outline" size={27} color={tokens.accent} />
      {url && url !== failedUrl ? <Image source={{ uri: media(url) }} recyclingKey={url} contentFit="cover" cachePolicy="memory-disk"
        style={StyleSheet.absoluteFill} onError={() => setFailedUrl(url)} /> : null}
    </View>
  );
}

function ExchangeList({ onOpen }: { onOpen: (id: string) => void }) {
  const { tokens } = useTheme();
  const list = useQuery({ queryKey: qk.olborsEvents, queryFn: () => appApi.get<Exchange[]>('/olbors') });
  const refreshList = list.refetch;
  useFocusEffect(useCallback(() => { void refreshList({ cancelRefetch: false }); }, [refreshList]));
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  return (
    <Screen refreshing={list.isRefetching} onRefresh={() => void list.refetch()}>
      <ErrorBox message={error || (list.error && !list.data ? errorText(list.error) : '')} />
      {list.isLoading && !list.data ? <Loading /> : null}
      {(list.data ?? []).map((exchange) => (
        <Card key={exchange.id} onPress={() => onOpen(exchange.id)} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <ExchangeThumbnail key={exchange.image_url ?? "empty"} url={exchange.image_url} />
          <View style={{ flex: 1 }}><T weight={800} size={17}>{exchange.name}</T><T size={12} muted>{STATUS[exchange.status] ?? exchange.status}</T></View>
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: exchange.status === 'live' ? tokens.success : exchange.status === 'draft' ? tokens.warning : tokens.textMuted }} />
        </Card>
      ))}
      {list.data && !list.data.length ? <Empty icon="beer-outline" title="Ingen børser ennå" /> : null}
      <Button variant="secondary" icon="add" title="Ny børs" onPress={() => setCreating(true)} />
      <Sheet visible={creating} onClose={() => setCreating(false)} title="Ny børs">
        <Field label="Navn" value={name} onChangeText={setName} maxLength={100} autoFocus />
        <Button title="Lag børs" disabled={!name.trim()} onPress={() => void appApi.post<Exchange>('/olbors', { name: name.trim() }).then((exchange) => { setCreating(false); setName(''); void list.refetch(); onOpen(exchange.id); }).catch((e) => setError(errorText(e)))} />
      </Sheet>
    </Screen>
  );
}

function BeerRow({ beer, currency, onPress }: { beer: Beer; currency: string; onPress: () => void }) {
  const { tokens } = useTheme();
  const { width } = useWindowDimensions();
  const { direction, label } = hourlyGaugeChange(beer.last_hours_change ?? 0);
  const changeColor = direction > 0 ? tokens.error : direction < 0 ? tokens.success : tokens.textMuted;
  const needle = priceGaugeNeedle(beer.current_price, beer.min_price, beer.max_price);
  const servings = olborsServings(beer.volumes);
  const showGauge = !beer.fixed_price && canShowOlborsGauge(beer.current_price, beer.min_price, beer.max_price);
  const availability = !beer.active ? 'Ikke tilgjengelig' : !servings.length ? 'Ingen servering registrert' : !servings.some(hasStock) ? 'Utsolgt' : '';
  const unit = currency === 'NOK' ? 'kr/l' : `${currency}/l`;
  const priceDetails = beer.fixed_price ? 'Fast pris' : showGauge ? `Min ${formatGaugeBound(beer.min_price)}, maks ${formatGaugeBound(beer.max_price)}. ${label} siste time` : 'Prisintervall ikke tilgjengelig';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${beer.name}, ${money(beer.current_price)} ${unit}. ${priceDetails}.${availability ? ` ${availability}.` : ''}`}
      accessibilityHint="Vis detaljer og kjøpsvalg" onPress={onPress}
      style={({ pressed }) => [styles.beer, { backgroundColor: pressed ? tokens.bgHover : tokens.bgCard, borderColor: tokens.border }]}>
      {width > 375 ? beer.image_url
        ? <Image source={{ uri: media(beer.image_url) }} style={styles.beerImage} contentFit="cover" cachePolicy="memory-disk" />
        : <View style={[styles.beerImage, { backgroundColor: tokens.accentMuted, alignItems: 'center', justifyContent: 'center' }]}><Ionicons name="beer-outline" size={22} color={tokens.accent} /></View>
        : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <T weight={800} size={14} numberOfLines={2}>{beer.name}</T>
        <T size={11} muted numberOfLines={1}>{[beer.brewery, beer.style, `${beer.abv} %`].filter(Boolean).join(' · ')}</T>
        {beer.promotion ? <T size={11} weight={800} color={tokens.accent}>Tilbud −{beer.promotion.percent.toLocaleString('nb-NO')} %</T> : null}
        {availability ? <T size={11} color={tokens.error}>{availability}</T> : null}
      </View>
      <View style={styles.beerPrice}>
        <T weight={800} size={16} numberOfLines={1}>{money(beer.current_price)} <T size={10} muted>{unit}</T></T>
        {beer.fixed_price ? <T size={10} muted>Fast pris</T>
          : <T size={10} color={changeColor}>{direction === 0 ? label : `${label} /t`}</T>}
      </View>
      {showGauge ? (
        <View style={styles.beerGauge}>
          <Svg width={58} height={29} viewBox={PRICE_GAUGE_VIEWBOX}>
            {PRICE_GAUGE_ZONES.map(({ path, color }) => <Path key={color} d={path} stroke={color} strokeWidth={4} fill="none" />)}
            <Line x1={PRICE_GAUGE_CENTER.x} y1={PRICE_GAUGE_CENTER.y} x2={needle.x} y2={needle.y} stroke={tokens.textPrimary} strokeWidth={2.4} strokeLinecap="round" />
            <Circle cx={PRICE_GAUGE_CENTER.x} cy={PRICE_GAUGE_CENTER.y} r={3} fill={tokens.textPrimary} />
          </Svg>
          <View style={styles.beerGaugeBounds}>
            <T size={9} weight={600} muted>{formatGaugeBound(beer.min_price)}</T>
            <T size={9} weight={600} muted>{formatGaugeBound(beer.max_price)}</T>
          </View>
        </View>
      ) : null}
      <Ionicons name="chevron-forward" color={tokens.textMuted} size={14} />
    </Pressable>
  );
}

function PriceHistory({ exchangeId, beer, version, currency }: { exchangeId: string; beer: Beer; version?: number; currency: string }) {
  const { tokens } = useTheme();
  const { width } = useWindowDimensions();
  const chartWidth = Math.max(180, width - 64);
  const [period, setPeriod] = useState<'hour' | 'threeHours' | 'today' | 'all'>('all');
  const path = `/olbors/${exchangeId}/beers/${beer.id}`;
  const history = useQuery({
    queryKey: ['olbors', exchangeId, 'beer-history', beer.id],
    queryFn: () => appApi.get<PricePoint[]>(`${path}/history`),
    enabled: !beer.fixed_price,
  });
  const stats = useQuery({
    queryKey: ['olbors', exchangeId, 'beer-stats', beer.id],
    queryFn: () => appApi.get<BeerStats>(`${path}/stats`),
  });
  const seenVersion = useRef(version);
  const refreshHistory = history.refetch;
  const refreshStats = stats.refetch;
  useEffect(() => {
    if (seenVersion.current === version) return;
    seenVersion.current = version;
    if (!beer.fixed_price) void refreshHistory();
    void refreshStats();
  }, [version, beer.fixed_price, refreshHistory, refreshStats]);
  const points = useMemo(() => {
    const series = (history.data ?? []).flatMap((point) => {
      const at = Date.parse(point.updated_at);
      return Number.isFinite(at) && Number.isFinite(point.new_price) ? [{ at, price: point.new_price, old: point.old_price }] : [];
    }).sort((a, b) => a.at - b.at);
    if (!series.length) return [];
    const last = series[series.length - 1]!;
    const first = series[0]!;
    const end = Math.max(last.at, Date.now());
    const start = period === 'hour' ? end - 3_600_000 : period === 'threeHours' ? end - 10_800_000 : period === 'today' ? new Date(end).setHours(0, 0, 0, 0) : first.at - 1;
    const prior = series.filter((point) => point.at < start).pop();
    const startPrice = prior?.price ?? (Number.isFinite(first.old) ? first.old : first.price);
    const selected = [{ at: start, price: startPrice }, ...series.filter((point) => point.at >= start), { at: end, price: isOlborsPrice(beer.current_price) ? beer.current_price : last.price }];
    const { low, high } = selected.reduce((bounds, { price }) => ({ low: Math.min(bounds.low, price), high: Math.max(bounds.high, price) }), { low: Infinity, high: -Infinity });
    const range = high - low;
    const step = Math.ceil(selected.length / Math.max(120, chartWidth));
    return selected.filter((_, index) => index % step === 0 || index === selected.length - 1).map((point) => ({
      x: 4 + (point.at - start) / Math.max(1, end - start) * (chartWidth - 8),
      y: range ? 100 - (point.price - low) / range * 88 : 56,
    }));
  }, [history.data, beer.current_price, chartWidth, period]);

  return (
    <>
      {beer.fixed_price ? <T size={13} muted>Fast pris. Ølet påvirkes ikke av børsreglene.</T> : (
        <Card>
          <View style={styles.line}><T weight={800}>Prisutvikling</T><T size={12} muted>{currency}/L</T></View>
          <View style={styles.wrap}>
            {([{ key: 'hour', title: 'Siste time' }, { key: 'threeHours', title: 'Siste 3 timer' }, { key: 'today', title: 'I dag' }, { key: 'all', title: 'Hele børsen' }] as const).map(({ key, title }) => <Chip key={key} label={title} selected={period === key} onPress={() => setPeriod(key)} />)}
          </View>
          {history.isPending ? <Loading label="Henter prisgraf …" /> : history.isError ? <ErrorBox message={errorText(history.error)} onRetry={() => void history.refetch()} /> : points.length >= 2 ? (
            <View accessible accessibilityLabel={`Prisgraf, gjeldende pris ${money(beer.current_price)} ${currency} per liter`}>
              <Svg width="100%" height={112} viewBox={`0 0 ${chartWidth} 112`}>
                {[12, 56, 100].map((y) => <Line key={y} x1={4} x2={chartWidth - 4} y1={y} y2={y} stroke={tokens.border} strokeWidth={1} />)}
                <Polyline points={points.map((point) => `${point.x},${point.y}`).join(' ')} fill="none" stroke={tokens.accent} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
            </View>
          ) : <T size={13} muted>Ingen prisbevegelser registrert ennå.</T>}
          {stats.data ? <View style={styles.line}><T size={12} muted>Lavest {money(stats.data.lowest)}</T><T size={12} muted>Høyest {money(stats.data.highest)}</T></View> : null}
        </Card>
      )}
      {stats.data ? (
        <Card>
          <T weight={800}>Handelsoversikt</T>
          <T muted>{stats.data.quantity} solgt · {money(stats.data.liters)} L</T>
          {stats.data.averagePrice != null ? <T size={13} muted>Snittpris {money(stats.data.averagePrice)} {currency}/L</T> : null}
          {stats.data.topCustomers.slice(0, 5).map((customer) => (
            <View key={customer.id} style={styles.line}><T style={{ flex: 1 }}>{customer.name}</T><T size={13} muted>{customer.quantity} stk.</T></View>
          ))}
        </Card>
      ) : null}
      {stats.data && stats.data.recentTrades.length > 0 ? (
        <Section title="Siste kjøp av dette ølet">
          {stats.data.recentTrades.slice(0, 8).map((trade, index) => (
            <View key={trade.id}>
              {index ? <Divider /> : null}
              <Row title={`${trade.customer}${trade.buyer_name ? ` · Kjøpt av ${trade.buyer_name}` : ''}`} subtitle={`${trade.qty} × ${trade.volume_ml} ml · ${money(trade.total)} ${currency}`} chevron={false} />
            </View>
          ))}
        </Section>
      ) : null}
    </>
  );
}

function BuySheet({ exchangeId, beer, snapshot, onClose, onProfile }: { exchangeId: string; beer: Beer; snapshot: Snapshot; onClose: () => void; onProfile: () => void }) {
  const { tokens } = useTheme();
  const currency = snapshot.event.currency;
  const max = snapshot.event.maxUnitsPerPurchase ?? 1;
  const [mode, setMode] = useState<'checkout' | 'details'>(snapshot.event.status === 'live' && beer.active ? 'checkout' : 'details');
  const servings = olborsServings(beer.volumes);
  const [selectedVolume, setVolume] = useState(() => servings.find(hasStock)?.volume_ml ?? servings[0]?.volume_ml);
  const volume = servings.some((entry) => entry.volume_ml === selectedVolume)
    ? selectedVolume : servings.find(hasStock)?.volume_ml ?? servings[0]?.volume_ml;
  const [qty, setQty] = useState(1);
  const [buyForOthers, setBuyForOthers] = useState(false);
  const [recipientId, setRecipientId] = useState<string | null>(null);
  const [recipientSearch, setRecipientSearch] = useState('');
  const [recipientOpen, setRecipientOpen] = useState(false);
  const [quoted, setQuoted] = useState<{ key: string; quote: Quote } | null>(null);
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef<{ key: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const currentVolume = servings.find((entry) => entry.volume_ml === volume);
  const remaining = currentVolume ? Math.min(max, currentVolume.stock ?? max) : 0;
  const own = snapshot.customers.find((customer) => customer.id === snapshot.myCustomerId);
  const missing = (own?.missingProfileFields?.length ?? 0) > 0;
  const recipients = snapshot.customers.filter((customer) => customer.id !== snapshot.myCustomerId);
  const isGift = buyForOthers && !!beer.allow_buy_for_others;
  const recipient = isGift ? recipients.find((customer) => customer.id === recipientId) : undefined;
  const recipientKey = recipient?.id ?? null;
  const saleOpen = snapshot.event.status === 'live' && beer.active;
  const canQuote = mode === 'checkout' && saleOpen && !!own && !missing && !!currentVolume && qty <= remaining && (!isGift || !!recipient);
  const quoteKey = JSON.stringify([exchangeId, beer.id, beer.current_price, beer.base_price, beer.fixed_price, beer.allow_buy_for_others, beer.other_price_adjustment, beer.promotion?.id, qty, volume, recipientKey, snapshot.event.checkoutRevision, snapshot.event.superOffer?.id, nonce]);
  const quote = canQuote && quoted?.key === quoteKey ? quoted.quote : null;

  useEffect(() => {
    if (!canQuote) return;
    let cancelled = false;
    void appApi.post<Quote>(`/olbors/${exchangeId}/quote`, { beerId: beer.id, qty, volume_ml: volume, ...(recipientKey ? { recipientId: recipientKey } : {}) })
      .then((next) => { if (!cancelled) setQuoted({ key: quoteKey, quote: next }); })
      .catch((e) => { if (!cancelled) setError(errorText(e)); });
    return () => { cancelled = true; };
  }, [quoteKey, canQuote, exchangeId, beer.id, qty, volume, recipientKey]);

  useEffect(() => {
    if (!quote) return;
    const timer = setTimeout(() => setNonce((n) => n + 1), Math.max(500, Date.parse(quote.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [quote]);

  const buy = async () => {
    if (!quote || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError('');
    const key = JSON.stringify([beer.id, qty, volume, recipientKey]);
    if (requestId.current?.key !== key) requestId.current = { key, id: newRequestId() };
    try {
      await appApi.post(`/olbors/${exchangeId}/purchases`, { requestId: requestId.current.id, beerId: beer.id, quoteId: quote.id, qty, volume_ml: volume, expectedPrice: quote.expectedPrice, ...(recipientKey ? { recipientId: recipientKey } : {}) });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      onClose();
    } catch (reason) {
      setError(errorText(reason, 'Kjøpet gikk ikke gjennom. Sjekk prisen og prøv igjen.'));
      setNonce((n) => n + 1);
    } finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <Sheet visible onClose={() => { if (!inFlight.current) onClose(); }} title={beer.name}>
      <View style={styles.wrap}>
        <Chip label="Kjøp" icon="cart-outline" selected={mode === 'checkout'} onPress={() => { if (!busy) setMode('checkout'); }} />
        <Chip label="Se ølet" icon="information-circle-outline" selected={mode === 'details'} onPress={() => { if (!busy) setMode('details'); }} />
      </View>
      {mode === 'details' ? (
        <>
          {beer.image_url ? <Image accessibilityLabel={beer.name} source={{ uri: media(beer.image_url) }} style={styles.detailImage} contentFit="contain" cachePolicy="memory-disk" /> : null}
          <T weight={800} size={24}>{money(beer.current_price)} {currency}/L</T>
          <T size={13} muted>{[beer.brewery, beer.style, `${beer.abv} %`].filter(Boolean).join(' · ')}</T>
          {beer.promotion ? <T weight={700} color={tokens.accent}>Tilbud −{beer.promotion.percent.toLocaleString('nb-NO')} %{beer.promotion.remainingPurchases != null ? ' · ' + beer.promotion.remainingPurchases + ' kjøp igjen' : ''}</T> : null}
          {beer.description ? <T>{beer.description}</T> : null}
          {servings.length ? <T size={13} muted>Serveringer: {servings.map(({ volume_ml }) => `${volume_ml} ml`).join(' · ')}</T> : null}
          <PriceHistory exchangeId={exchangeId} beer={beer} version={snapshot.event.version} currency={currency} />
          {snapshot.event.status === 'live' && beer.active ? <Button title="Tilbake til kjøp" icon="cart-outline" onPress={() => setMode('checkout')} /> : null}
        </>
      ) : (
        <>
          {beer.fixed_price ? <T size={13} muted>Fastpris · {money(beer.current_price)} {currency}/L</T> : null}
          {servings.length === 0 ? <T muted>Ingen servering er registrert for dette ølet.</T> : servings.length === 1 ? (
            <View style={styles.line}><T weight={600} muted>Servering</T><T weight={700}>{servings[0].volume_ml} ml{servings[0].stock === 0 ? ' · Utsolgt' : ''}</T></View>
          ) : <>
          <T weight={600} muted>Volum</T>
          <View style={styles.wrap}>{servings.map((v) => v.stock === 0 ? (
            <T key={v.volume_ml} size={13} muted style={{ padding: 8 }}>{v.volume_ml} ml · Utsolgt</T>
          ) : (
            <Chip key={v.volume_ml} label={`${v.volume_ml} ml${v.stock != null ? ` · ${v.stock} igjen` : ''}`} selected={volume === v.volume_ml} onPress={() => { if (!busy) { setError(''); setVolume(v.volume_ml); setQty((n) => Math.max(1, Math.min(n, v.stock ?? max))); } }} />
          ))}</View>
          </>}
          {max > 1 ? (
            <View style={styles.qty}>
              <T style={{ flex: 1 }}>Antall</T>
              <IconButton icon="remove-circle-outline" label="Færre" disabled={busy || qty <= 1} onPress={() => { setError(''); setQty(qty - 1); }} />
              <T weight={800} size={18}>{qty}</T>
              <IconButton icon="add-circle-outline" label="Flere" disabled={busy || qty >= remaining} onPress={() => { setError(''); setQty(qty + 1); }} />
            </View>
          ) : null}
          {beer.allow_buy_for_others ? (
            <>
              <View style={[styles.wrap, { gap: 6 }]}>
                {[false, true].map((gift) => (
                  <Pressable key={String(gift)} accessibilityRole="button" accessibilityState={{ selected: isGift === gift, disabled: busy || (gift && !recipients.length) }} disabled={busy || (gift && !recipients.length)}
                    onPress={() => {
                      if (isGift === gift) return;
                      setError(''); setBuyForOthers(gift); setRecipientId(null); setRecipientOpen(false); setRecipientSearch('');
                    }}
                    style={({ pressed }) => [{ flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 10, padding: 6,
                      borderColor: isGift === gift ? tokens.accent : tokens.border, backgroundColor: isGift === gift ? tokens.accentMuted : pressed ? tokens.bgHover : tokens.bgCard }]}>
                    <T size={13} weight={700} color={isGift === gift ? tokens.accent : tokens.textPrimary} style={{ textAlign: 'center' }}>{gift ? 'Kjøp til andre' : 'Kjøp til meg'}</T>
                  </Pressable>
                ))}
              </View>
              {!recipients.length ? <T size={13} muted>Ingen andre har blitt med på børsen ennå.</T> : null}
              {isGift ? (
                <Card>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={recipient ? `Mottaker: ${recipient.name}` : 'Velg mottaker'}
                    accessibilityState={{ expanded: recipientOpen, disabled: busy }}
                    disabled={busy}
                    onPress={() => { setRecipientSearch(''); setRecipientOpen((open) => !open); }}
                    style={[styles.line, { minHeight: 44 }]}
                  >
                    <T weight={600} style={{ flex: 1 }}>{recipient?.name ?? 'Velg mottaker'}</T>
                    <Ionicons name={recipientOpen ? 'chevron-up' : 'chevron-down'} size={18} color={tokens.textMuted} />
                  </Pressable>
                  {recipientOpen ? (
                    <>
                      {recipients.length > 8 ? <Field label="Finn mottaker" value={recipientSearch} onChangeText={setRecipientSearch} /> : null}
                      {recipients.filter(({ name }) => name.toLocaleLowerCase('nb-NO').includes(recipientSearch.trim().toLocaleLowerCase('nb-NO'))).map((entry) => (
                        <Pressable key={entry.id} accessibilityRole="button" accessibilityState={{ selected: entry.id === recipientKey }} disabled={busy}
                          onPress={() => { setError(''); setRecipientId(entry.id); setRecipientOpen(false); }} style={[styles.line, { minHeight: 44 }]}>
                          <T style={{ flex: 1 }}>{entry.name}</T>
                          {entry.id === recipientKey ? <Ionicons name="checkmark" size={18} color={tokens.accent} /> : null}
                        </Pressable>
                      ))}
                    </>
                  ) : null}
                  {recipient ? <T size={13} muted>Beløpet legges på din barregning. {recipient.name} ser hvem som kjøpte.</T> : <T size={13} muted>Velg en mottaker for å se prisen.</T>}
                </Card>
              ) : null}
            </>
          ) : null}
          {!saleOpen ? <T size={13} muted>Kjøpet er ikke tilgjengelig lenger.</T> : currentVolume && remaining === 0 ? <T size={13} muted>Denne serveringen er utsolgt.</T> : qty > remaining ? <T size={13} muted>Bare {remaining} igjen. Velg et lavere antall.</T> : null}
          {!own ? <T size={13} muted>Bli med på markedet for å handle.</T> : missing ? <Button title="Fullfør profilen din" icon="person-outline" variant="secondary" onPress={onProfile} /> : null}
          {quote ? (
            <Card>
              <View style={styles.line}><T style={{ flex: 1 }}>Varepris{quote.superOfferApplied ? ' · Supertilbud' : ''}</T><T weight={700}>{money(quote.subtotal)} {currency}</T></View>
              {quote.commissionFee !== 0 ? <View style={styles.line}><T>Kurtasje</T><T weight={700}>{money(quote.commissionFee)} {currency}</T></View> : null}
              {quote.adjustments.map((adjustment, index) => <View key={index} style={styles.line}><T style={{ flex: 1 }}>{adjustment.name}</T><T color={adjustment.percent < 0 ? tokens.success : tokens.error}>{adjustment.percent > 0 ? '+' : ''}{money(adjustment.percent)} %</T></View>)}
              {quote.adjustments.length > 0 && quote.adjustedSubtotal != null ? <View style={styles.line}><T size={13} muted>Varepris etter påslag og rabatter</T><T weight={700}>{money(quote.adjustedSubtotal)} {currency}</T></View> : null}
              {(quote.promotionDiscount ?? 0) > 0 ? <View style={styles.line}><T style={{ flex: 1 }} color={tokens.success}>Øltilbud (−{quote.promotionPercent} %)</T><T color={tokens.success}>−{money(quote.promotionDiscount ?? 0)} {currency}</T></View> : null}
              {quote.recipientAdjustment ? <View style={styles.line}><T style={{ flex: 1 }}>Prisjustering ved gavekjøp</T><T>{quote.recipientAdjustment > 0 ? '+' : ''}{money(quote.recipientAdjustment)} {currency}</T></View> : null}
              <Divider />
              <View style={styles.line}><T weight={800}>Du betaler</T><T weight={800} size={18}>{money(quote.total)} {currency}</T></View>
            </Card>
          ) : canQuote && !error ? <Loading label="Henter pris …" /> : null}
          <ErrorBox message={error} onRetry={canQuote && !busy ? () => { setError(''); setNonce((n) => n + 1); } : undefined} />
          <Button title={quote ? `Kjøp for ${money(quote.total)} ${currency}` : 'Kjøp'} icon="cart" busy={busy} disabled={!quote} onPress={() => void buy()} />
        </>
      )}
    </Sheet>
  );
}

function BeerEditor({ exchangeId, beer, onClose }: { exchangeId: string; beer: Beer | null; onClose: () => void }) {
  const [form, setForm] = useState({
    name: beer?.name ?? '', brewery: beer?.brewery ?? '', style: beer?.style ?? '', description: beer?.description ?? '', image_url: beer?.image_url ?? '',
    fixed_price: beer?.fixed_price ?? false, allow_buy_for_others: beer?.allow_buy_for_others ?? false,
    other_price_adjustment: String(beer?.other_price_adjustment ?? 0),
    abv: String(beer?.abv ?? 4.5), base_price: String(beer?.base_price ?? 100), min_price: String(beer?.min_price ?? 50), max_price: String(beer?.max_price ?? 200),
    volumes: (beer ? olborsServings(beer.volumes) : [{ volume_ml: 500, stock: null }]).map((v) => `${v.volume_ml}${v.stock != null ? `:${v.stock}` : ''}`).join(', '), active: beer?.active ?? true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleting = useRef(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const save = async () => {
    if (busy || deleting.current) return;
    setBusy(true); setError('');
    try {
      const volumes = form.volumes.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
        const [ml, stock] = part.split(':').map((value) => Number(value.trim()));
        return { volume_ml: ml, ...(Number.isFinite(stock) ? { stock } : {}) };
      });
      const numeric = (value: string) => value.trim() ? Number(value.replace(',', '.')) : NaN;
      const abv = numeric(form.abv), price = numeric(form.base_price), min = numeric(form.min_price), max = numeric(form.max_price);
      const otherPrice = form.allow_buy_for_others ? numeric(form.other_price_adjustment) : 0;
      if (!Number.isFinite(abv) || abv < 0 || abv > 100 || !Number.isFinite(price) || !Number.isFinite(otherPrice)) throw new Error('Fyll ut gyldig alkoholprosent og pris.');
      if (form.fixed_price ? price < 0 : !Number.isFinite(min) || !Number.isFinite(max) || price < min || price > max) throw new Error(form.fixed_price ? 'Fastprisen kan ikke være negativ.' : 'Startprisen må ligge mellom min og maks.');
      if (!volumes.length || volumes.some((v) => !Number.isInteger(v.volume_ml) || v.volume_ml <= 0 || (v.stock != null && (!Number.isInteger(v.stock) || v.stock < 0)))) throw new Error('Oppgi minst én gyldig serveringsstørrelse.');
      const body = { ...form, abv, base_price: price, min_price: form.fixed_price ? price : min, max_price: form.fixed_price ? price : max, other_price_adjustment: otherPrice, volumes };
      if (beer) await appApi.put(`/olbors/${exchangeId}/beers/${beer.id}`, body);
      else await appApi.post(`/olbors/${exchangeId}/beers`, body);
      onClose();
    } catch (reason) { setError(errorText(reason)); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!beer || busy || deleting.current) return;
    deleting.current = true;
    setBusy(true); setError('');
    try {
      await appApi.delete(`/olbors/${exchangeId}/beers/${beer.id}`);
      onClose();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      deleting.current = false;
      setBusy(false);
    }
  };
  if (beer && confirmDelete) return (
    <Sheet visible title="Slett øl?" onClose={() => { if (!deleting.current) setConfirmDelete(false); }}>
      <T weight={700}>{beer.name}</T>
      <T>Ølet fjernes fra markedet og kan ikke kjøpes lenger. Tidligere kjøp og prishistorikk beholdes.</T>
      <ErrorBox message={error} />
      <Button title="Slett øl" icon="trash-outline" variant="danger" busy={busy} onPress={() => void remove()} />
      <Button title="Avbryt" disabled={busy} variant="secondary" onPress={() => { setConfirmDelete(false); setError(''); }} />
    </Sheet>
  );
  return (
    <Sheet visible onClose={() => { if (!busy) onClose(); }} title={beer ? `Rediger ${beer.name}` : 'Nytt øl'}>
      <Field label="Navn" value={form.name} onChangeText={(name) => set({ name })} />
      <Field label="Bryggeri" value={form.brewery} onChangeText={(brewery) => set({ brewery })} />
      <Field label="Stil" value={form.style} onChangeText={(style) => set({ style })} />
      <Field label="Beskrivelse" value={form.description} onChangeText={(description) => set({ description })} multiline />
      <Field label="Alkohol (%)" value={form.abv} onChangeText={(abv) => set({ abv })} keyboardType="decimal-pad" />
      <ToggleRow title="Fastpris" subtitle="Unntatt børsregler og kurtasje" value={form.fixed_price} onChange={(fixed_price) => set({ fixed_price })} />
      {form.fixed_price ? <Field label="Fastpris (kr/L)" value={form.base_price} onChangeText={(base_price) => set({ base_price })} keyboardType="decimal-pad" /> : (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Field label="Min (kr/L)" value={form.min_price} onChangeText={(min_price) => set({ min_price })} keyboardType="decimal-pad" style={{ flex: 1 }} />
          <Field label="Start (kr/L)" value={form.base_price} onChangeText={(base_price) => set({ base_price })} keyboardType="decimal-pad" style={{ flex: 1 }} />
          <Field label="Maks (kr/L)" value={form.max_price} onChangeText={(max_price) => set({ max_price })} keyboardType="decimal-pad" style={{ flex: 1 }} />
        </View>
      )}
      <ToggleRow title="Tillat kjøp til andre" subtitle="Kjøperen betaler. Mottakeren får drikken." value={form.allow_buy_for_others} onChange={(allow_buy_for_others) => set({ allow_buy_for_others })} />
      {form.allow_buy_for_others ? <Field label="Prisjustering til andre (kr per servering)" hint="Bruk 20 for å legge på 20 kr per servering." value={form.other_price_adjustment} onChangeText={(other_price_adjustment) => set({ other_price_adjustment })} keyboardType="decimal-pad" /> : null}
      <Field label="Volum (ml:lager, …)" value={form.volumes} onChangeText={(volumes) => set({ volumes })} hint="F.eks. «330, 500:24» – lager er valgfritt." />
      <Button small variant="secondary" icon="image-outline" title={form.image_url ? 'Bytt bilde' : 'Bilde'} onPress={() => void pickImage({ maxSize: 1000 }).then(async (image) => {
        if (!image) return;
        const { url } = await appApi.post<{ url: string }>(`/olbors/${exchangeId}/images`, { dataUrl: image.dataUrl, purpose: 'beer' });
        set({ image_url: url });
      }).catch((e) => setError(errorText(e)))} />
      <ToggleRow title="Aktiv" subtitle="Kan kjøpes" value={form.active} onChange={(active) => set({ active })} />
      <ErrorBox message={error} />
      <Button title="Lagre" busy={busy} disabled={!form.name.trim()} onPress={() => void save()} />
      {beer ? <Button title="Slett øl" icon="trash-outline" variant="danger" disabled={busy}
        onPress={() => { setError(''); setConfirmDelete(true); }} /> : null}
    </Sheet>
  );
}

function Purchases({ exchangeId, customerId, version, currency, title = 'Kjøpshistorikk' }: { exchangeId: string; customerId?: string; version?: number; currency: string; title?: string }) {
  const [limit, setLimit] = useState(30);
  const filter = customerId ? `&customerId=${encodeURIComponent(customerId)}` : '';
  const purchases = useQuery({
    queryKey: ['olbors', exchangeId, 'transactions', customerId, limit],
    queryFn: async () => {
      const chunks = await Promise.all(Array.from({ length: Math.ceil(limit / 100) }, (_, i) =>
        appApi.get<{ total: number; items: Tx[] }>(`/olbors/${exchangeId}/transactions?offset=${i * 100}&limit=${Math.min(100, limit - i * 100)}${filter}`)));
      const items = [...new Map(chunks.flatMap((chunk) => chunk.items).map((tx) => [tx.id, tx])).values()];
      return { total: chunks[0]?.total ?? 0, items };
    },
    placeholderData: (previous) => previous,
  });
  const prevVersion = useRef(version);
  const refetch = purchases.refetch;
  useEffect(() => {
    if (prevVersion.current === version) return;
    prevVersion.current = version;
    void refetch();
  }, [refetch, version]);
  return (
    <Section title={title}>
      {purchases.isPending ? <Loading label="Henter kjøp …" /> : null}
      {purchases.isError ? <ErrorBox message={errorText(purchases.error)} onRetry={() => void purchases.refetch()} /> : null}
      {purchases.data?.items.map((tx, index) => (
        <View key={tx.id}>
          {index ? <Divider /> : null}
          <Row
            title={`${customerId ? '' : `${tx.customer_name ?? 'Ukjent deltager'} · `}${tx.beer_name ?? 'Ukjent øl'}${tx.buyer_name ? customerId === tx.buyer_customer_id && customerId !== tx.customer_id ? ` · Kjøpt til ${tx.customer_name ?? 'Ukjent deltaker'}` : ` · Kjøpt av ${tx.buyer_name}` : ''}`}
            subtitle={`${tx.qty} × ${tx.volume_ml} ml · ${tx.buyer_customer_id && customerId === tx.customer_id && customerId !== tx.buyer_customer_id ? 'Ikke belastet' : `${money(tx.total_price ?? tx.unit_price)} ${currency}`} · ${new Date(tx.created_at).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' })}`}
            chevron={false}
          />
        </View>
      ))}
      {purchases.data && !purchases.data.items.length ? <T muted style={{ padding: 14 }}>Ingen kjøp ennå.</T> : null}
      {purchases.data && purchases.data.items.length < purchases.data.total ? (
        <View style={{ padding: 10 }}><Button title="Vis flere kjøp" variant="secondary" busy={purchases.isFetching} onPress={() => setLimit((n) => n + 30)} /></View>
      ) : null}
    </Section>
  );
}

function EventResults({ summary, currency, onBeer, onHistory }: { summary: ClosedSummary; currency: string; onBeer: (id: string) => void; onHistory: () => void }) {
  const metrics = (totals: SummaryTotals) => <>
    <T>{totals.quantity} serveringer · {money(totals.liters)} L · {money(totals.spend)} {currency}</T>
    <T size={13} muted>{totals.transactions} kjøp · {totals.variety} ulike varer{totals.averagePrice == null ? '' : ` · ${money(totals.averagePrice)} ${currency}/L i snitt`}</T>
  </>;
  return <>
    <Card>
      <T weight={800}>Børsen i tall</T>
      {metrics(summary)}
      <T size={13} muted>{summary.buyers} handlet · {summary.participants} deltakere totalt</T>
      <Button small variant="secondary" title="Se hele kjøpshistorikken" onPress={onHistory} />
    </Card>
    {summary.personal && <Card>
      <T weight={800}>Din børs</T>
      {metrics(summary.personal)}
      {summary.personal.beers[0] && <Row title="Ditt favorittøl" subtitle={summary.personal.beers[0].name} onPress={() => onBeer(summary.personal!.beers[0]!.id)} />}
      {summary.personal.bestTrade && <Row title="Ditt beste kupp" subtitle={`${summary.personal.bestTrade.beer} · ${money(summary.personal.bestTrade.pricePerLiter)} ${currency}/L`} onPress={() => onBeer(summary.personal!.bestTrade!.beerId)} />}
    </Card>}
    <Section title="Kveldens kåringer">
      {summary.favorite && <Row title="Publikumsfavoritten" subtitle={`${summary.favorite.name} · ${summary.favorite.fans} kjøpere`} onPress={() => onBeer(summary.favorite!.id)} />}
      {summary.beers[0] && <Row title="Bestselgeren" subtitle={`${summary.beers[0].name} · ${summary.beers[0].quantity} serveringer`} onPress={() => onBeer(summary.beers[0]!.id)} />}
      {summary.explorer && <Row title="Smakseventyreren" subtitle={`${summary.explorer.name} · ${summary.explorer.variety} ulike varer`} chevron={false} />}
      {summary.bestTrade && <Row title="Børsens beste kupp" subtitle={`${summary.bestTrade.customer} · ${summary.bestTrade.beer} · ${money(summary.bestTrade.pricePerLiter)} ${currency}/L`} onPress={() => onBeer(summary.bestTrade!.beerId)} />}
      {!summary.transactions && <T muted>Ingen kjøp ble registrert på børsen.</T>}
    </Section>
  </>;
}

function ParticipantStats({ customer, currency }: { customer: Customer; currency: string }) {
  const { tokens } = useTheme();
  const illustration = volumeIllustration(customer.liters);
  const stats = [
    { label: 'Barregning', value: `${money(customer.spend)} ${currency === 'NOK' ? 'kr' : currency}`, icon: 'wallet-outline' },
    { label: 'Serveringer', value: String(customer.drinks ?? 0), icon: 'beer-outline' },
    { label: 'Alkoholenheter', value: money(customer.alcoholUnits ?? 0), icon: 'flask-outline' },
  ] as const;
  return (
    <>
      <T weight={800} size={19}>{customer.name}</T>
      <Card style={{ gap: 9 }}>
        <View style={styles.line}><T weight={700}>Registrert drikke</T><T weight={800} size={22}>{typeof customer.liters === 'number' && Number.isFinite(customer.liters) ? customer.liters.toLocaleString('nb-NO', { maximumFractionDigits: 2 }) + ' L' : '–'}</T></View>
        {illustration.fills.length ? <>
          <View importantForAccessibility="no-hide-descendants" style={styles.profileCans}>
            {illustration.fills.map((fill, i) => <Svg key={i} width={26} height={32} viewBox="0 0 24 24">
              <Rect x={7.2} y={17.7 - 11 * fill} width={9.6} height={11 * fill} rx={1} fill={tokens.accent} />
              <Path d={CAN_OUTLINE} stroke={tokens.accent} strokeWidth={1.35} strokeLinejoin="round" fill="none" />
            </Svg>)}
            {illustration.overflow ? <T weight={700} size={12}>{illustration.overflow}</T> : null}
          </View>
          <T muted size={13}>{illustration.equivalent}</T>
        </> : <T muted size={13}>Ingen drikke registrert ennå.</T>}
      </Card>
      <View style={styles.profileStats}>
        {stats.map(({ label, value, icon }) => <View key={label} style={[styles.profileStat, { backgroundColor: tokens.bgCard, borderColor: tokens.border }]}>
          <Ionicons name={icon} color={tokens.accent} size={17} />
          <T muted size={11}>{label}</T>
          <T weight={800} size={14}>{value}</T>
        </View>)}
      </View>
      <Card>
        <View style={styles.line}><T weight={700}>Estimert promille</T><T weight={800} size={18}>{customer.bacDetails?.available ? `${money(customer.bac)} ‰` : '–'}</T></View>
        {customer.bacDetails?.available && customer.peakBac != null ? <T muted size={12}>Høyeste estimat: {money(customer.peakBac)} ‰</T> : null}
        <T muted size={12}>Grovt anslag fra registrerte kjøp, ikke en måling.</T>
      </Card>
      {customer.bacDetails?.breakdown?.length ? (
        <Card>
          <T weight={800}>Registrert alkohol</T>
          {customer.bacDetails.breakdown.map((entry) => (
            <View key={`${entry.beerId}:${entry.volume_ml}:${entry.abv}`} style={styles.line}>
              <T style={{ flex: 1 }}>{entry.name} · {entry.qty} × {entry.volume_ml} ml</T>
              <T size={13} muted>{money(entry.grams / 12)} enh.</T>
            </View>
          ))}
        </Card>
      ) : null}
    </>
  );
}

function NativeMarketMovers({ beers, onOpen }: { beers: Beer[]; onOpen: (beer: Beer) => void }) {
  const { tokens } = useTheme();
  const moving = beers.filter((beer) => beer.active && !beer.fixed_price).flatMap((beer) => {
    const delta = beer.last_hours_change ?? 0;
    const prior = beer.current_price - delta;
    const percent = prior === 0 ? 0 : 100 * delta / Math.abs(prior);
    return Math.abs(percent) < .005 ? [] : [{ beer, percent }];
  });
  if (!moving.length) return <T size={12} muted>Ingen prisendringer siste time.</T>;
  return <View style={styles.moversRow}>
    {([true, false] as const).map((up) => {
      const rows = moving.filter((row) => (row.percent > 0) === up)
        .sort((a, b) => up ? b.percent - a.percent : a.percent - b.percent).slice(0, 3);
      return <View key={String(up)} style={[styles.moverBox, { backgroundColor: tokens.bgCard, borderColor: tokens.border }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          <Ionicons name={up ? 'trending-up-outline' : 'trending-down-outline'} color={up ? tokens.success : tokens.error} size={17} />
          <T weight={800} size={13}>{up ? 'Vinnere' : 'Tapere'}</T>
        </View>
        <T muted size={10}>Siste time</T>
        {rows.length ? rows.map(({ beer, percent }) => <Pressable key={beer.id} accessibilityRole="button" onPress={() => onOpen(beer)} style={styles.moverRow}>
          <T style={{ flex: 1, minWidth: 0 }} numberOfLines={1} size={11}>{beer.name}</T>
          <T weight={700} size={11} color={up ? tokens.success : tokens.error}>{up ? '+' : '−'}{money(Math.abs(percent))} %</T>
        </Pressable>) : <T size={11} muted>Ingen {up ? 'oppgang' : 'nedgang'}</T>}
      </View>;
    })}
  </View>;
}

function ExchangeView({ exchangeId, onTitle, onProfileEdit, onDeleted }: { exchangeId: string; onTitle: (title: string) => void; onProfileEdit: () => void; onDeleted: () => void }) {
  const { tokens } = useTheme();
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ScrollView>(null);
  const token = useAuthStore((s) => s.token);
  const snapshot = useQuery({ queryKey: qk.olborsEvent(exchangeId), queryFn: () => appApi.get<Snapshot>(`/olbors/${exchangeId}`), refetchInterval: 15_000 });
  const [tab, setTab] = useState<Tab>('market');
  const goTo = (next: Tab) => { setTab(next); scrollRef.current?.scrollTo({ y: 0, animated: false }); };
  const [buying, setBuying] = useState<Beer | null>(null);
  const [editing, setEditing] = useState<Beer | null | 'new'>(null);
  const [ranking, setRanking] = useState<Rank>('liters');
  const [memberSearch, setMemberSearch] = useState('');
  const [memberId, setMemberId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const data = snapshot.data;

  useEffect(() => { if (data?.event.name) onTitle(data.event.name); }, [data?.event.name, onTitle]);
  useFocusEffect(useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.olborsEvent(exchangeId) });
  }, [exchangeId]));

  // Live: the server says "change" after every committed write.
  useFocusEffect(useCallback(() => {
    if (!token) return;
    const source = new EventSource(appUrl(`/olbors/stream/${exchangeId}?token=${encodeURIComponent(token)}`), { pollingInterval: 0 });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => { if (timer) clearTimeout(timer); timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: qk.olborsEvent(exchangeId) }), 120); };
    source.addEventListener('ready' as never, refresh);
    source.addEventListener('change' as never, refresh);
    return () => { if (timer) clearTimeout(timer); source.removeAllEventListeners(); source.close(); };
  }, [exchangeId, token]));

  const ranked = useMemo(() => {
    const metric = (customer: Customer) => ranking === 'bac' && customer.bacDetails?.available === false ? null : customer[ranking] ?? 0;
    const sorted = [...(data?.customers ?? [])].sort((a, b) => (metric(b) ?? -Infinity) - (metric(a) ?? -Infinity) || a.name.localeCompare(b.name, 'nb-NO'));
    let rank = 0;
    return sorted.map((customer, index) => {
      const value = metric(customer);
      if (index === 0 || value !== metric(sorted[index - 1]!)) rank = index + 1;
      return { customer, rank, value };
    });
  }, [data?.customers, ranking]);
  const mine = data?.customers.find((customer) => customer.id === data.myCustomerId);
  const selectedMember = data?.customers.find((customer) => customer.id === memberId);
  const beers = (data?.beers ?? []).filter((beer) => !beer.archived_at).sort((a, b) => a.position - b.position);
  const members = [...(data?.customers ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'nb-NO')).filter(({ name }) => name.toLocaleLowerCase('nb-NO').includes(memberSearch.trim().toLocaleLowerCase('nb-NO')));

  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); await snapshot.refetch(); } catch (reason) { setError(errorText(reason)); }
  };

  if (!data) return <Screen>{snapshot.error ? <ErrorBox message={errorText(snapshot.error)} onRetry={() => void snapshot.refetch()} /> : <Loading />}</Screen>;
  const live = data.event.status === 'live';

  return (
    <Screen scroll={false} padded={false}>
      <ScrollView
        key={tab}
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={styles.screenContent}
        refreshControl={<RefreshControl refreshing={snapshot.isRefetching} onRefresh={() => void snapshot.refetch()} tintColor={tokens.accent} colors={[tokens.accent]} />}
      >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: live ? tokens.success : tokens.textMuted }} />
        <T size={13} muted weight={700} style={{ flex: 1 }}>{STATUS[data.event.status] ?? data.event.status}</T>
        {!data.myCustomerId && data.event.status !== 'closed' ? <Button small title="Bli med" icon="person-add-outline" onPress={() => void act(() => appApi.post(`/olbors/${exchangeId}/join`))} /> : null}
        {mine && tab !== 'me' ? <Button small variant="secondary" title="Min profil" icon="person-outline" onPress={() => goTo('me')} /> : null}
        {data.isAdmin && tab !== 'admin' ? <IconButton icon="construct-outline" label="Administrasjon" onPress={() => goTo('admin')} /> : null}
      </View>
      <ErrorBox message={error} />

      {tab === 'market' ? (
        <>
          {!live ? <T muted>{data.event.status === 'draft' ? 'Børsen er ikke åpnet ennå.' : 'Børsen er stengt.'}</T> : null}
          <View style={styles.line}><T weight={800} size={22}>Marked</T><T size={12} muted>{beers.filter(({ active }) => active).length} varer</T></View>
          {data.summary && <EventResults summary={data.summary} currency={data.event.currency} onBeer={(id) => setBuying(data.beers.find((beer) => beer.id === id) ?? null)} onHistory={() => goTo('history')} />}
          {data.event.marketEvent ? (
            <Card>
              <T weight={800}>{data.event.marketEvent.type === 'crash' ? 'Børscrash · −' : 'Prisboom · +'}{data.event.marketEvent.percent} %</T>
              <T muted size={13}>Til {new Date(data.event.marketEvent.ends_at).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' })} · Gjelder varer med børspris</T>
            </Card>
          ) : null}
          {data.event.superOffer ? (
            <Card><T weight={800}>Supertilbud</T><T size={13} muted>{beers.find((beer) => beer.id === data.event.superOffer?.beerId)?.name ?? 'Valgt øl'} · {money(data.event.superOffer.price)} {data.event.currency}/L</T></Card>
          ) : null}
          {live && beers.some((beer) => beer.active && !beer.fixed_price) ? <NativeMarketMovers beers={beers} onOpen={setBuying} /> : null}
          {beers.filter((beer) => beer.active || data.isAdmin).map((beer) => <BeerRow key={beer.id} beer={beer} currency={data.event.currency} onPress={() => setBuying(beer)} />)}
          {!beers.some((beer) => beer.active || data.isAdmin) ? <Empty icon="beer-outline" title="Ingen øl på børsen ennå" /> : null}
        </>
      ) : null}

      {tab === 'participants' ? (
        <>
          <T weight={800} size={22}>Deltagere</T>
          {data.customers.length > 6 ? <Field label="Søk etter deltager" value={memberSearch} onChangeText={setMemberSearch} /> : null}
          <Section>
            {members.map((customer, index) => (
              <View key={customer.id}>
                {index ? <Divider /> : null}
                <Row
                  title={`${customer.name}${customer.id === data.myCustomerId ? ' (deg)' : ''}`}
                  subtitle={`${customer.drinks ?? 0} kjøpt · ${money(customer.liters)} L`}
                  right={customer.uid ? <Avatar uid={customer.uid} name={customer.name} avatarUpdatedAt={customer.avatarUpdatedAt} size={32} /> : undefined}
                  onPress={() => { if (customer.id === data.myCustomerId) goTo('me'); else setMemberId(customer.id); }}
                  chevron
                />
              </View>
            ))}
            {!members.length ? <T muted style={{ padding: 14 }}>{data.customers.length ? 'Ingen treff.' : 'Ingen deltagere ennå.'}</T> : null}
          </Section>
        </>
      ) : null}

      {tab === 'top' ? (
        <>
          <T weight={800} size={22}>Topplister</T>
          <View accessibilityRole="tablist" style={[styles.rankSegments, { backgroundColor: tokens.bgCard, borderColor: tokens.border }]}>
            {rankingOptions.map((option) => <Pressable key={option.key} accessibilityRole="tab" accessibilityLabel={option.title}
              accessibilityState={{ selected: ranking === option.key }} onPress={() => setRanking(option.key)}
              style={[styles.rankSegment, { backgroundColor: ranking === option.key ? tokens.accentMuted : 'transparent' }]}>
              <Ionicons name={option.icon} size={18} color={ranking === option.key ? tokens.accent : tokens.textMuted} />
              <T weight={ranking === option.key ? 800 : 600} size={10} muted={ranking !== option.key}>{option.short}</T>
            </Pressable>)}
          </View>
          {ranking === 'alcoholUnits' ? <T size={13} muted>Én alkoholenhet er 12 g ren alkohol. En liten øl og en shot kan tilsvare omtrent én enhet hver, avhengig av størrelse og styrke.</T> : null}
          {ranking === 'bac' ? <T size={13} muted>Promille er et grovt anslag basert på registrerte kjøp, ikke en måling. Ikke bruk anslaget til å avgjøre om du kan kjøre.</T> : null}
          <Section>
            {ranked.map(({ customer, rank, value }, index) => (
              <View key={customer.id}>
                {index ? <Divider /> : null}
                <Row
                  title={`${value == null ? '–' : `${rank}.`} ${customer.name}${customer.id === data.myCustomerId ? ' (deg)' : ''}`}
                  subtitle={value == null ? 'Ikke tilgjengelig' : `${money(value)} ${rankingOptions.find(({ key }) => key === ranking)?.suffix}`}
                  right={customer.uid ? <Avatar uid={customer.uid} name={customer.name} avatarUpdatedAt={customer.avatarUpdatedAt} size={32} /> : undefined}
                  onPress={() => { if (customer.id === data.myCustomerId) goTo('me'); else setMemberId(customer.id); }}
                  chevron
                />
              </View>
            ))}
            {!ranked.length ? <T muted style={{ padding: 14 }}>Ingen deltagere ennå.</T> : null}
          </Section>
        </>
      ) : null}

      {tab === 'history' ? (
        <Purchases exchangeId={exchangeId} version={data.event.version} currency={data.event.currency} />
      ) : null}

      {tab === 'me' && mine ? (
        <>
          <View style={styles.line}>
            <T weight={800} size={22}>Min profil</T>
            <Button small title="Rediger" icon="person-outline" variant="secondary" onPress={onProfileEdit} />
          </View>
          <ParticipantStats customer={mine} currency={data.event.currency} />
          <Purchases key={mine.id} exchangeId={exchangeId} version={data.event.version} customerId={mine.id} currency={data.event.currency} title="Mine kjøp" />
        </>
      ) : null}

      {tab === 'admin' && data.isAdmin ? (
        <>
          <Section title="Status">
            <View style={[styles.wrap, { padding: 14 }]}>
              {(['draft', 'live', 'closed'] as const).map((status) => <Chip key={status} label={STATUS[status]} selected={data.event.status === status} onPress={() => data.event.status !== status && void act(() => appApi.put(`/olbors/${exchangeId}`, { status }))} />)}
            </View>
          </Section>
          <Section title="Øl" action={<Button small icon="add" title="Nytt øl" onPress={() => setEditing('new')} />}>
            {beers.map((beer, index) => <View key={beer.id}>{index ? <Divider /> : null}<Row title={beer.name} subtitle={`${money(beer.current_price)} kr · ${beer.active ? 'aktiv' : 'skjult'}`} onPress={() => setEditing(beer)} /></View>)}
          </Section>
          <OlborsAdminControls exchangeId={exchangeId} event={data.event} beers={beers} customers={data.customers} onRefresh={() => { void snapshot.refetch(); }} onDeleted={onDeleted} />
          <Card>
            <Button variant="secondary" icon="tv-outline" title="Åpne kiosk" onPress={() => void act(async () => {
              const { path } = await appApi.get<{ path: string }>(`/olbors/${exchangeId}/kiosk-link`);
              await WebBrowser.openBrowserAsync(`${config.appApiHost}${path}`);
            })} />
          </Card>
        </>
      ) : null}

      </ScrollView>
      <View accessibilityRole="tablist" style={[styles.nav, { backgroundColor: tokens.bgCard, borderTopColor: tokens.border, paddingBottom: Math.max(6, insets.bottom) }]}>
        {mainTabs.map(({ key, title, icon }) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === key }} key={key} onPress={() => goTo(key)} style={({ pressed }) => [styles.navItem, { backgroundColor: tab === key ? tokens.accentMuted : pressed ? tokens.bgHover : 'transparent' }]}>
            <Ionicons name={icon} size={20} color={tab === key ? tokens.accent : tokens.textMuted} />
            <T size={10} weight={tab === key ? 800 : 600} muted={tab !== key} style={{ textAlign: 'center' }}>{title}</T>
          </Pressable>
        ))}
      </View>
      {buying ? <BuySheet key={buying.id} exchangeId={exchangeId} beer={data.beers.find((beer) => beer.id === buying.id) ?? buying} snapshot={data} onClose={() => { setBuying(null); void snapshot.refetch(); }} onProfile={() => { setBuying(null); onProfileEdit(); }} /> : null}
      {selectedMember ? (
        <Sheet visible title="Deltager" onClose={() => setMemberId(null)}>
          <ParticipantStats customer={selectedMember} currency={data.event.currency} />
          <Purchases key={selectedMember.id} exchangeId={exchangeId} version={data.event.version} customerId={selectedMember.id} currency={data.event.currency} title="Kjøp" />
        </Sheet>
      ) : null}
      {editing && data.isAdmin ? <BeerEditor key={editing === 'new' ? 'new' : editing.id} exchangeId={exchangeId} beer={editing === 'new' ? null : editing} onClose={() => { setEditing(null); void snapshot.refetch(); }} /> : null}
    </Screen>
  );
}

type Props = NativeStackScreenProps<RootStackParamList, 'Olbors'>;

export function OlborsScreen({ navigation, route }: Props) {
  const eventId = route.params?.eventId;
  const [title, setTitle] = useState('Ølbørs');
  useLayoutEffect(() => { navigation.setOptions({ title }); }, [navigation, title]);
  return (
    <OlborsErrorBoundary key={eventId ? `exchange:${eventId}` : 'list'} onBack={() => {
      if (eventId) navigation.replace('Olbors', {});
      else navigation.goBack();
    }}>
      {!eventId ? <ExchangeList onOpen={(id) => navigation.push('Olbors', { eventId: id })} />
        : <ExchangeView exchangeId={eventId} onTitle={setTitle} onProfileEdit={() => navigation.navigate('ProfileEdit')} onDeleted={() => navigation.replace('Olbors', {})} />}
    </OlborsErrorBoundary>
  );
}

class OlborsErrorBoundary extends Component<{ children: ReactNode; onBack: () => void }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Screen>
        <ErrorBox message="Ølbørsen kunne ikke vises. Resten av appen er fortsatt tilgjengelig."
          onRetry={() => {
            void queryClient.invalidateQueries({ queryKey: qk.olborsEvents });
            this.setState({ failed: false });
          }} />
        <Button title="Gå tilbake" variant="secondary" onPress={this.props.onBack} />
      </Screen>
    );
  }
}

const styles = StyleSheet.create({
  screenContent: { padding: 16, gap: 12, paddingBottom: 18 },
  nav: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 8, paddingTop: 6, gap: 4 },
  navItem: { flex: 1, minHeight: 47, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2, paddingVertical: 4, gap: 3 },
  exchangeThumb: { width: 66, height: 58, borderRadius: 10, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  profileCans: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  profileStats: { flexDirection: 'row', alignItems: 'stretch', gap: 6 },
  profileStat: { flex: 1, minWidth: 0, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 8, gap: 4 },
  rankSegments: { flexDirection: 'row', alignItems: 'stretch', padding: 3, gap: 2, borderWidth: 1, borderRadius: 14 },
  rankSegment: { flex: 1, minWidth: 0, minHeight: 45, padding: 3, borderRadius: 10, alignItems: 'center', justifyContent: 'center', gap: 2 },
  moversRow: { flexDirection: 'row', alignItems: 'stretch', gap: 7 },
  moverBox: { flex: 1, minWidth: 0, padding: 8, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, gap: 4 },
  moverRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 4, minHeight: 34 },
  detailImage: { width: '100%', height: 150, borderRadius: 14 },

  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  beer: { gap: 7, minHeight: 58, padding: 7, flexDirection: 'row', alignItems: 'center', borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  beerPrice: { alignItems: 'flex-end' },
  beerGauge: { width: 58, alignItems: 'center' },
  beerGaugeBounds: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', columnGap: 3, justifyContent: 'space-between' },
  beerImage: { width: 36, height: 36, borderRadius: 8 },
  qty: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
});
