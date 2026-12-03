import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Share, StyleSheet, View } from 'react-native';
import { Sheet } from '@/components/Sheet';
import { Button, Card, Chip, ErrorBox, Field, Row, T, ToggleRow } from '@/components/ui';
import { appApi, errorText } from '@/services/appApi';
import { config } from '@/config';
import { pickImage } from '@/utils/images';

type Rule = { field: string; operator: string; value: string; amount: number };
type RandomRule = { id: string; name: string; percent: number };
type Configuration = Record<string, unknown>;
type Event = {
  name: string; status?: string; adminUids: number[]; maxUnitsPerPurchase?: number;
  marketSettings?: Configuration; checkoutSettings?: Configuration;
  pricingSettings?: Configuration; offerSettings?: Configuration;
  marketEvent?: { type: string; percent?: number } | null;
  superOffer?: { beerId: string; price: number; remainingPurchases?: number } | null;
  house?: { revenue: number; cost: number; balance: number; emergency?: boolean; estimatedReceipts?: number };
};
type Person = { uid: number; name: string };
type Participant = { id: string; name: string; uid?: number | null };
type Promotion = { id: string; percent: number; endsAt: string | null; remainingPurchases: number | null };
type Beer = { id: string; name: string; active?: boolean; fixed_price?: boolean; promotion?: Promotion | null };
type SectionKey = 'exchange' | 'market' | 'offer' | 'promotion' | 'pricing' | 'checkout' | 'members';
type NumberSpec = readonly [key: string, label: string, min: number, max: number, integer?: boolean];
type Setter = (key: string, value: unknown) => void;
type Configure = (draft: Configuration, set: Setter, busy: boolean) => ReactNode;
type Action = (fn: () => Promise<unknown>, message?: string) => Promise<boolean>;

const sections: { key: SectionKey; title: string }[] = [
  { key: 'exchange', title: 'Børs og kiosk' },
  { key: 'market', title: 'Markedshendelser' },
  { key: 'offer', title: 'Supertilbud' },
  { key: 'promotion', title: 'Rabatt per drikke' },
  { key: 'pricing', title: 'Pris og tapsvern' },
  { key: 'checkout', title: 'Kurtasje og rabatter' },
  { key: 'members', title: 'Brukere og roller' },
];
const markets: NumberSpec[] = [
  ['crashPercent', 'Prisfall ved krakk (%)', 1, 90],
  ['surgePercent', 'Prisøkning ved boom (%)', 1, 200],
  ['durationSeconds', 'Varighet (sekunder)', 10, 3600],
  ['cooldownSeconds', 'Pause mellom hendelser (sekunder)', 10, 86400],
  ['profitTriggerAmount', 'Overskudd før krakk (kr)', 1, 1000000],
  ['profitTriggerPercent', 'Overskudd før krakk (% av solgt kostnad)', 0.1, 1000],
  ['randomIntervalMinutes', 'Intervall for trekning (minutter)', 1, 1440],
  ['randomChancePercent', 'Sjanse per trekning (%)', 0, 100],
];
const offers: NumberSpec[] = [
  ['intervalMinutes', 'Hyppighet (minutter)', 1, 1440],
  ['discountPercent', 'Prisfall (%)', 1, 90],
  ['purchaseSlots', 'Antall tilbudskjøpere', 1, 100, true],
  ['durationSeconds', 'Maks varighet (sekunder)', 10, 3600],
];
const prices: NumberSpec[] = [
  ['aggressionPercent', 'Prisfølsomhet (%)', 0, 30],
  ['crossImpactPercent', 'Kobling mellom ølene (%)', 0, 300],
  ['targetMarginPercent', 'Mål for husets overskudd (%)', 0, 50],
  ['marginResponsePercent', 'Styrke på prisregulering (%)', 0, 30],
  ['maxChangePercent', 'Maks normal prisendring (%)', 0.1, 50],
  ['reversionPercent', 'Tilbake mot grunnpris (%)', 0, 20],
  ['lossLimit', 'Tapsgrense for huset (kr)', 0, 1000000],
  ['recoveryMarkupPercent', 'Påslag ved tapsvern (%)', 0, 100],
];
const friendFields: NumberSpec[] = [
  ['friendGiftThreshold', 'Minst antall serveringer kjøpt til andre', 1, 1000, true],
  ['friendDiscountPercent', 'Kompis-rabatt (%)', 0, 90],
];
const checkoutFields: NumberSpec[] = [
  ['fixedFee', 'Fast beløp / grunnbeløp (kr)', 0, 10000],
  ['graceMinutes', 'Ventetid etter første kjøp (minutter)', 0, 1440],
  ['minimumPurchases', 'Minst antall kjøp i børsen', 0, 1000, true],
  ['leaderDiscountPercent', 'Rabatt for promilleleder (%)', 0, 90],
  ['lowBacThreshold', 'Lav promille: under (‰)', 0, 10],
  ['lowBacSurchargePercent', 'Påslag ved lav promille (%)', 0, 100],
  ['volumeThreshold', 'Volumrabatt: minst kjøpt (L)', 0, 1000],
  ['volumeDiscountPercent', 'Volumrabatt (%)', 0, 90],
  ['lowVolumeThreshold', 'Lite kjøpt: under (L)', 0, 1000],
  ['lowVolumeSurchargePercent', 'Påslag ved lite kjøpt (%)', 0, 100],
  ['varietyThreshold', 'Variasjonsrabatt: minst ulike øl', 1, 1000, true],
  ['varietyDiscountPercent', 'Variasjonsrabatt (%)', 0, 90],
  ['lowVarietyThreshold', 'Lite variasjon: maks ulike øl', 0, 1000, true],
  ['lowVarietySurchargePercent', 'Påslag ved lite variasjon (%)', 0, 100],
  ['randomChancePercent', 'Sjanse per deltaker (%)', 0, 100],
  ['randomIntervalMinutes', 'Ny trekning etter (minutter)', 1, 1440],
];
const profileFields = [['work_relationship', 'Arbeidsforhold'], ['marital_status', 'Sivilstatus'], ['height', 'Høyde'], ['weight', 'Vekt'], ['shoe_size', 'Skostørrelse'], ['gender', 'Kjønn'], ['experience_level', 'Erfaring']];
const operators = [['eq', 'Er lik'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤']];
const numberText = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const localAmount = (value: number) => value.toLocaleString('nb-NO', { maximumFractionDigits: 2 }) + ' kr';
function parseNumber(raw: unknown, [, label, min, max, integer]: NumberSpec) {
  const str = numberText(raw).trim();
  const value = Number(str.replace(',', '.'));
  if (!str || !Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(label + ': skriv ' + (integer ? 'et heltall' : 'et tall') + ' fra ' + min + ' til ' + max + '.');
  }
  return value;
}
function numbers(draft: Configuration, fields: NumberSpec[]) {
  return Object.fromEntries(fields.map(spec => [spec[0], parseNumber(draft[spec[0]], spec)]));
}
function Options({ title, value, choices, onPick }: {
  title: string; value: unknown; choices: readonly (readonly string[])[]; onPick: (key: string) => void;
}) {
  return <View style={styles.group}><T weight={600}>{title}</T><View style={styles.chips}>
    {choices.map(([key, label]) => <Chip key={key} label={label} selected={key === value} onPress={() => onPick(key)} />)}
  </View></View>;
}
function NumericFields({ fields, draft, set, busy }: { fields: NumberSpec[]; draft: Configuration; set: Setter; busy: boolean }) {
  return <>{fields.map(([key, label, , , integer]) => <Field key={key} label={label} value={numberText(draft[key])}
    onChangeText={value => set(key, value)} keyboardType={integer ? 'number-pad' : 'numbers-and-punctuation'} editable={!busy} />)}</>;
}
function ConfigForm({ title, value, fields, busy, run, save, configure, extra, normalize }: {
  title: string; value: Configuration; fields: NumberSpec[]; busy: boolean; run: Action;
  save: (value: Configuration) => Promise<unknown>; configure?: Configure;
  extra?: (draft: Configuration) => ReactNode; normalize?: (draft: Configuration) => Configuration;
}) {
  const [draft, setDraft] = useState(value);
  const set: Setter = (key, next) => setDraft(previous => ({ ...previous, [key]: next }));
  return <Card style={styles.group}><T size={18} weight={700}>{title}</T>
    {extra?.(draft)}
    {configure?.(draft, set, busy)}
    <NumericFields fields={fields} draft={draft} set={set} busy={busy} />
    <Button title="Lagre innstillinger" busy={busy} onPress={() => void run(() => save({ ...draft, ...numbers(draft, fields), ...normalize?.(draft) }))} />
  </Card>;
}
function Rules({ draft, set, busy }: { draft: Configuration; set: Setter; busy: boolean }) {
  const profile = (draft.commissionRules ?? []) as (Omit<Rule, 'amount'> & { amount: number | string })[];
  const random = (draft.randomRules ?? []) as (Omit<RandomRule, 'percent'> & { percent: number | string })[];
  const replaceProfile = (index: number, patch: Partial<typeof profile[number]>) => set('commissionRules', profile.map((row, i) => i === index ? { ...row, ...patch } : row));
  const replaceRandom = (id: string, patch: Partial<typeof random[number]>) => set('randomRules', random.map(row => row.id === id ? { ...row, ...patch } : row));
  return <View style={styles.group}>
    <Options title="Beregningsmåte" value={draft.commissionMode} choices={[[ 'fixed', 'Fast beløp' ], [ 'profile', 'Grunnbeløp + profilregler' ]]} onPick={v => set('commissionMode', v)} />
    {draft.commissionMode === 'profile' ? <>
      <T muted>Kurtasjen er summen av grunnbeløpet og alle profilregler som passer.</T>
      {profile.map((row, index) => <View style={styles.rule} key={index}>
        <T weight={700}>Profilregel {index + 1}</T>
        <Options title="Profilfelt" value={row.field} choices={profileFields} onPick={field => replaceProfile(index, { field })} />
        <Options title="Vilkår" value={row.operator} choices={operators} onPick={operator => replaceProfile(index, { operator })} />
        <Field label="Verdi" value={row.value} onChangeText={value => replaceProfile(index, { value })} editable={!busy} />
        <Field label="Tillegg (kr)" value={numberText(row.amount)} onChangeText={amount => replaceProfile(index, { amount })} keyboardType="numbers-and-punctuation" editable={!busy} />
        <Button title="Fjern profilregel" variant="ghost" small disabled={busy} onPress={() => set('commissionRules', profile.filter((_, i) => i !== index))} />
      </View>)}
      <Button title="Legg til profilregel" variant="secondary" small disabled={busy || profile.length >= 50}
        onPress={() => set('commissionRules', [...profile, { field: 'work_relationship', operator: 'eq', value: 'Student', amount: 1 }])} />
    </> : null}
    <ToggleRow title="Deltakerrabatter og påslag" subtitle="Gjelder også Kompis-rabatt." value={Boolean(draft.adjustmentsEnabled)} onChange={v => set('adjustmentsEnabled', v)} disabled={busy} />
    <View style={styles.rule}>
      <T weight={700}>Kompis-rabatt</T>
      <T size={12} muted>Rabatt på senere kjøp til børspris etter nok serveringer kjøpt til andre. Sett rabatten til 0 % for å slå den av.</T>
      <NumericFields fields={friendFields} draft={draft} set={set} busy={busy} />
    </View>
    <ToggleRow title="Tilfeldige rabatter og påslag" subtitle="Ny åpning av kjøpsvinduet gir ikke ny trekning i samme periode." value={Boolean(draft.randomEnabled)} onChange={v => set('randomEnabled', v)} disabled={busy} />
    {random.map(row => <View style={styles.rule} key={row.id}>
      <Field label="Navn" value={row.name} maxLength={100} onChangeText={name => replaceRandom(row.id, { name })} editable={!busy} />
      <Field label="Effekt (%)" hint="Minus = rabatt, pluss = påslag." value={numberText(row.percent)} onChangeText={percent => replaceRandom(row.id, { percent })} keyboardType="numbers-and-punctuation" editable={!busy} />
      <Button title="Fjern tilfeldig regel" variant="ghost" small disabled={busy} onPress={() => set('randomRules', random.filter(r => r.id !== row.id))} />
    </View>)}
    <Button title="Legg til tilfeldig regel" variant="secondary" small disabled={busy || random.length >= 50} onPress={() => set('randomRules', [...random, { id: 'rule-' + Date.now() + '-' + random.length, name: 'Ny rabatt', percent: -5 }])} />
  </View>;
}
function normalizeRules(draft: Configuration) {
  const commissionRules = ((draft.commissionRules ?? []) as Rule[]).map((r, i) => {
    if (!r.value.trim()) throw new Error('Fyll ut verdien i profilregel ' + (i + 1) + '.');
    return { ...r, value: r.value.trim(), amount: parseNumber(r.amount, ['amount', 'Tillegg i profilregel ' + (i + 1), 0, 10000]) };
  });
  const randomRules = ((draft.randomRules ?? []) as RandomRule[]).map((r, i) => {
    if (!r.name.trim()) throw new Error('Skriv inn navnet på tilfeldig regel ' + (i + 1) + '.');
    return { ...r, name: r.name.trim(), percent: parseNumber(r.percent, ['percent', 'Effekt i tilfeldig regel ' + (i + 1), -90, 100]) };
  });
  return { commissionRules, randomRules, ...numbers(draft, friendFields) };
}

function BeerPromotions({ base, beers, live, busy, run }: { base: string; beers: Beer[]; live: boolean; busy: boolean; run: Action }) {
  const [beerId, setBeerId] = useState('');
  const [percent, setPercent] = useState('15');
  const [mode, setMode] = useState<'time' | 'purchases'>('time');
  const [minutes, setMinutes] = useState('15');
  const [purchases, setPurchases] = useState('5');
  const [now, setNow] = useState(Date.now);
  const hasTimedOffer = beers.some(beer => Boolean(beer.promotion?.endsAt));
  useEffect(() => {
    if (!hasTimedOffer) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasTimedOffer]);
  const isRunning = (promotion: Promotion) => promotion.endsAt != null && Date.parse(promotion.endsAt) > now
    || promotion.remainingPurchases != null && promotion.remainingPurchases > 0;
  const running = beers.flatMap(beer => beer.promotion && isRunning(beer.promotion) ? [{ beer, promotion: beer.promotion }] : []);
  const eligible = beers.filter(beer => beer.active !== false && !beer.fixed_price && !running.some(row => row.beer.id === beer.id));
  const selected = eligible.find(beer => beer.id === beerId);
  const url = (id: string) => base + '/beers/' + encodeURIComponent(id) + '/promotion';
  const remaining = (promotion: Promotion) => {
    if (promotion.remainingPurchases != null) return promotion.remainingPurchases + ' kjøp igjen';
    const seconds = Math.max(0, Math.ceil((Date.parse(promotion.endsAt ?? '') - now) / 1000));
    return 'Tid igjen: ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  };

  return <Card style={styles.group}>
    <T size={18} weight={700}>Rabatt per drikke</T>
    <T muted>Sett en midlertidig rabatt på én drikke. Den kan vare et bestemt antall minutter eller gjelde de neste fullførte kjøpene av drikken. Låste priser er unntatt.</T>
    {running.length > 0 ? <T weight={700}>Aktive rabatter</T> : <T muted>Ingen aktive rabatter.</T>}
    {running.map(({ beer, promotion }) => <View key={promotion.id} style={styles.rule}>
      <T weight={700}>{beer.name} · −{promotion.percent.toLocaleString('nb-NO')} %</T>
      <T muted>{remaining(promotion)}</T>
      <Button title="Stopp rabatt" variant="secondary" small disabled={busy} onPress={() => void run(() => appApi.delete(url(beer.id)), 'Rabatten er stoppet.')} />
    </View>)}
    {!live ? <T muted>Børsen må være åpen for å starte en rabatt.</T> : eligible.length === 0 ? <T muted>Ingen aktive drikker med bevegelig pris er tilgjengelige for ny rabatt.</T> : <>
      <Options title="Velg drikke" value={beerId} choices={eligible.map(beer => [beer.id, beer.name])} onPick={setBeerId} />
      <Field label="Rabatt (%)" value={percent} onChangeText={setPercent} editable={!busy} keyboardType="numbers-and-punctuation" />
      <Options title="Rabatten gjelder" value={mode} choices={[[ 'time', 'Tid' ], [ 'purchases', 'Antall kjøp' ]]} onPick={v => setMode(v === 'purchases' ? 'purchases' : 'time')} />
      {mode === 'time' ? <Field label="Varighet (minutter)" value={minutes} onChangeText={setMinutes} editable={!busy} keyboardType="number-pad" />
        : <Field label="Antall fullførte kjøp" hint="Ett kjøp bruker én plass, uansett antall serveringer." value={purchases} onChangeText={setPurchases} editable={!busy} keyboardType="number-pad" />}
      <Button title="Start rabatt nå" busy={busy} disabled={!selected} onPress={() => {
        if (!selected) return;
        void run(() => appApi.post(url(selected.id), {
          percent: parseNumber(percent, ['percent', 'Rabatt', 1, 90]),
          ...(mode === 'time'
            ? { durationMinutes: parseNumber(minutes, ['durationMinutes', 'Varighet', 1, 1440, true]) }
            : { purchaseCount: parseNumber(purchases, ['purchaseCount', 'Antall kjøp', 1, 1000, true]) }),
        }), 'Rabatten er aktiv.');
      }} />
    </>}
  </Card>;
}

type Confirmation = { title: string; text: string; action: () => Promise<unknown>; success?: string; onSuccess?: () => void };
export function OlborsAdminControls({ exchangeId, event, beers, customers, onRefresh, onDeleted }: {
  exchangeId: string; event: Event; beers: Beer[]; customers: Participant[]; onRefresh: () => void; onDeleted?: () => void;
}) {
  const base = '/olbors/' + encodeURIComponent(exchangeId);
  const [section, setSection] = useState<SectionKey>('exchange');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [name, setName] = useState(event.name);
  const [limit, setLimit] = useState(String(event.maxUnitsPerPurchase ?? 1));
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleError, setPeopleError] = useState('');
  const [peopleLoading, setPeopleLoading] = useState(false);
  const [personQuery, setPersonQuery] = useState('');
  const [linkTarget, setLinkTarget] = useState<Participant | null>(null);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  useEffect(() => setName(event.name), [event.name]);
  useEffect(() => setLimit(String(event.maxUnitsPerPurchase ?? 1)), [event.maxUnitsPerPurchase]);
  const run: Action = async (fn, message = 'Endringen er lagret.') => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true); setError(''); setNotice('');
    try { await fn(); setNotice(message); onRefresh(); return true; }
    catch (failure) { setError(errorText(failure)); return false; }
    finally { lock.current = false; setBusy(false); }
  };
  const loadPeople = async () => {
    setPeopleLoading(true); setPeopleError('');
    try { setPeople(await appApi.get<Person[]>('/users')); }
    catch (failure) { setPeopleError(errorText(failure)); }
    finally { setPeopleLoading(false); }
  };
  const put = (config: Configuration) => appApi.put(base, config);
  const selectedPeople = people.filter(person => person.name.toLocaleLowerCase('nb-NO').includes(personQuery.trim().toLocaleLowerCase('nb-NO')));
  const updateLink = (target: Participant, person?: Person, merge = false) => appApi.put(base + '/customers/' + encodeURIComponent(target.id), { uid: person?.uid ?? null, merge });

  return <View style={styles.group}>
    <T weight={700} size={20}>Administrer ølbørsen</T>
    <View style={styles.chips}>{sections.map(item => <Chip key={item.key} label={item.title} selected={section === item.key}
      onPress={() => { setSection(item.key); setError(''); setNotice(''); if (item.key === 'members' && !peopleLoading && !people.length) void loadPeople(); }} />)}</View>
    {error ? <ErrorBox message={error} /> : null}
    {notice ? <T size={13} muted>{notice}</T> : null}

    {section === 'exchange' ? <Card style={styles.group}>
      <T size={18} weight={700}>Børs og kiosk</T>
      <Field label="Navn på børsen" value={name} maxLength={150} onChangeText={setName} editable={!busy} />
      <Button title="Lagre navn" variant="secondary" disabled={busy || !name.trim() || name.trim() === event.name} onPress={() => void run(() => put({ name: name.trim() }))} />
      <Button title="Endre børsbilde" variant="secondary" disabled={busy} icon="image-outline" onPress={() => void run(async () => {
        const image = await pickImage({ maxSize: 2400 });
        if (!image) return;
        const upload = await appApi.post<{ url: string }>(base + '/images', { dataUrl: image.dataUrl, purpose: 'exchange' });
        await put({ image_url: upload.url });
      }, '')} />
      <Field label="Maks enheter per kjøp" hint="Serveren håndhever denne grensen for alle deltakere." value={limit} onChangeText={setLimit} keyboardType="number-pad" editable={!busy} />
      <Button title="Lagre kjøpsgrense" variant="secondary" disabled={busy} onPress={() => void run(() => put({ maxUnitsPerPurchase: parseNumber(limit, ['limit', 'Kjøpsgrense', 1, 100, true]) }))} />
      <Button title="Del kiosklenke til TV" variant="secondary" disabled={busy} icon="share-outline" onPress={() => void run(async () => {
        const link = await appApi.get<{ path: string }>(base + '/kiosk-link');
        await Share.share({ message: config.appApiHost + link.path });
      }, '')} />
      <Button title="Bytt kiosklenke" variant="ghost" disabled={busy} onPress={() => setConfirm({ title: 'Bytt kiosklenke?', text: 'Den gamle lenken slutter å fungere. Del den nye med dem som skal vise børsen.', action: () => put({ rotateKiosk: true }) })} />
      {onDeleted ? <Button title="Slett ølbørs" variant="danger" disabled={busy} onPress={() => setConfirm({
        title: 'Slett ' + event.name + '?',
        text: 'Børsen, deltakerprofilene på børsen, alle kjøp og hele prishistorikken slettes permanent. Dette kan ikke angres.',
        action: () => appApi.delete(base),
        success: 'Børsen er slettet.',
        onSuccess: onDeleted,
      })} /> : null}
    </Card> : null}

    {section === 'promotion' ? <BeerPromotions base={base} beers={beers} live={event.status === 'live'} busy={busy} run={run} /> : null}

    {section === 'pricing' && event.pricingSettings ? <ConfigForm key={'pricing:' + JSON.stringify(event.pricingSettings)}
      title="Prisalgoritme og tapsvern" value={event.pricingSettings} fields={prices} busy={busy} run={run} save={pricingSettings => put({ pricingSettings })}
      configure={(draft, set) => <><ToggleRow title="Aktiver tapsvern" value={Boolean(draft.houseProtection)} onChange={v => set('houseProtection', v)} disabled={busy} />
        {event.house ? <View style={styles.rule}>
          <T weight={700}>Husets økonomi</T>
          <T>Omsetning: {localAmount(event.house.revenue)} · Varekost: {localAmount(event.house.cost)}</T>
          <T>Netto: {localAmount(event.house.balance)}</T>
          {event.house.emergency ? <T muted>Tapsvernet er aktivt.</T> : null}
          {event.house.estimatedReceipts ? <T muted>{event.house.estimatedReceipts} kjøp har estimert kostnad.</T> : null}
        </View> : null}</>} /> : null}

    {section === 'checkout' && event.checkoutSettings ? <ConfigForm key={'checkout:' + JSON.stringify(event.checkoutSettings)}
      title="Kurtasje, rabatter og påslag" value={{ friendGiftThreshold: 5, friendDiscountPercent: 0, ...event.checkoutSettings }} fields={checkoutFields} busy={busy} run={run} save={checkoutSettings => put({ checkoutSettings })}
      configure={(draft, set) => <Rules draft={draft} set={set} busy={busy} />} normalize={normalizeRules} /> : null}

    {section === 'market' && event.marketSettings ? <ConfigForm key={'market:' + JSON.stringify(event.marketSettings)}
      title="Markedshendelser" value={event.marketSettings} fields={markets} busy={busy} run={run} save={marketSettings => put({ marketSettings })}
      extra={draft => <>
        {event.marketEvent ? <>
          <T muted>{event.marketEvent.type === 'crash' ? 'Krakk' : 'Boom'} · {event.marketEvent.percent ?? 0} % aktivt</T>
          <Button title="Avslutt hendelse" variant="secondary" disabled={busy} onPress={() => void run(() => appApi.delete(base + '/market-events/current'))} />
        </> : <View style={styles.chips}>{( ['crash', 'surge'] as const ).map(type => <Button key={type} title={type === 'crash' ? 'Start børskrakk' : 'Start prisboom'} variant="secondary" small disabled={busy} onPress={() => void run(() => {
          const key = type === 'crash' ? 'crashPercent' : 'surgePercent';
          return appApi.post(base + '/market-events', { type, percent: parseNumber(draft[key], markets.find(spec => spec[0] === key)!), durationSeconds: parseNumber(draft.durationSeconds, markets[2]) });
        })} />)}</View>}
      </>}
      configure={(draft, set) => <>
        <ToggleRow title="Automatisk krakk ved overskudd" value={Boolean(draft.profitCrashEnabled)} onChange={v => set('profitCrashEnabled', v)} disabled={busy} />
        <Options title="Utløs krakk etter" value={draft.profitTriggerMode} choices={[[ 'amount', 'Beløp i kroner' ], [ 'percent', 'Prosent av kostnaden' ]]} onPick={v => set('profitTriggerMode', v)} />
        <ToggleRow title="Tilfeldige markedshendelser" value={Boolean(draft.randomEventsEnabled)} onChange={v => set('randomEventsEnabled', v)} disabled={busy} />
        <Options title="Type ved tilfeldig trekning" value={draft.randomEventType} choices={[[ 'mixed', 'Begge' ], [ 'crash', 'Bare krakk' ], [ 'surge', 'Bare boom' ]]} onPick={v => set('randomEventType', v)} />
      </>} /> : null}

    {section === 'offer' && event.offerSettings ? <ConfigForm key={'offer:' + JSON.stringify(event.offerSettings)}
      title="Supertilbud" value={event.offerSettings} fields={offers} busy={busy} run={run} save={offerSettings => put({ offerSettings })}
      extra={() => event.superOffer ? <>
        <T muted>{beers.find(b => b.id === event.superOffer?.beerId)?.name ?? 'Aktivt tilbud'} · {localAmount(event.superOffer.price)}/l{event.superOffer.remainingPurchases == null ? '' : ' · ' + event.superOffer.remainingPurchases + ' plasser igjen'}</T>
        <Button title="Avslutt supertilbud" variant="secondary" disabled={busy} onPress={() => void run(() => appApi.delete(base + '/super-offer'))} />
      </> : <Button title="Trekk supertilbud nå" variant="secondary" disabled={busy} onPress={() => void run(() => appApi.post(base + '/super-offer', {}))} />}
      configure={(draft, set) => {
        const excluded = (Array.isArray(draft.excludedBeerIds) ? draft.excludedBeerIds : []) as string[];
        return <>
          <ToggleRow title="Automatiske supertilbud" value={Boolean(draft.enabled)} onChange={v => set('enabled', v)} disabled={busy} />
          <Options title="Tilbudspris" value={draft.mode} choices={[[ 'minimum', 'Minstepris' ], [ 'percent', 'Prosentavslag' ]]} onPick={v => set('mode', v)} />
          <T weight={700}>Unnta drikke fra supertilbud</T>
          {beers.filter(b => !b.fixed_price).map(b => <ToggleRow key={b.id} title={b.name} value={excluded.includes(b.id)} onChange={v => set('excludedBeerIds', v ? [...excluded, b.id] : excluded.filter(id => id !== b.id))} disabled={busy} />)}
          <T muted>Drikke med låst pris er allerede unntatt.</T>
        </>;
      }} /> : null}

    {section === 'members' ? <Card style={styles.group}>
      <T size={18} weight={700}>Brukere og roller</T>
      {peopleError ? <ErrorBox message={peopleError} onRetry={() => void loadPeople()} /> : null}
      {peopleLoading ? <T muted>Henter brukere …</T> : null}
      <Field label="Søk etter Gnomguttan-bruker" value={personQuery} onChangeText={setPersonQuery} />
      {selectedPeople.map(person => {
        const admin = event.adminUids.includes(person.uid);
        const member = customers.some(c => c.uid === person.uid);
        return <View key={person.uid} style={styles.rule}>
          <T weight={700}>{person.name}</T>
          <View style={styles.chips}>
            <Button small variant="secondary" title={admin ? 'Fjern adminrolle' : 'Gjør til admin'} disabled={busy || (admin && event.adminUids.length <= 1)} onPress={() => setConfirm({
              title: (admin ? 'Fjern adminrollen for ' : 'Gi adminrolle til ') + person.name + '?',
              text: admin ? 'Brukeren beholder deltakerprofilen sin.' : 'Administratoren får tilgang til innstillinger, historiske koblinger og kiosk.',
              action: () => appApi.put(base + '/roles', { uid: person.uid, role: admin ? 'regular' : 'admin' }),
            })} />
            {!member ? <Button small variant="secondary" title="Legg til deltaker" disabled={busy} onPress={() => void run(() => appApi.post(base + '/members', { uid: person.uid }))} /> : <T size={13} muted>Deltaker</T>}
          </View>
        </View>;
      })}
      {!peopleLoading && !selectedPeople.length ? <T muted>Ingen brukere å vise.</T> : null}
      <T weight={700}>Koble historiske kunder</T>
      <T muted>Koblingen beholder kjøp og statistikk. Søkefeltet over filtrerer også brukerne i velgeren.</T>
      {customers.map(customer => <Row key={customer.id} title={customer.name} subtitle={customer.uid == null ? 'Ikke koblet' : people.find(p => p.uid === customer.uid)?.name ?? 'Koblet'} onPress={() => setLinkTarget(customer)} />)}
    </Card> : null}
    <Sheet visible={Boolean(linkTarget)} onClose={() => setLinkTarget(null)} title={linkTarget ? 'Koble ' + linkTarget.name : ''}>
      <Field label="Søk etter bruker" value={personQuery} onChangeText={setPersonQuery} />
      {linkTarget?.uid != null ? <Row title="Fjern kobling" danger onPress={() => {
        const target = linkTarget; setLinkTarget(null);
        setConfirm({ title: 'Fjern koblingen?', text: 'Børsens kjøp blir fortsatt liggende på den historiske deltakeren.', action: () => updateLink(target) });
      }} /> : null}
      {linkTarget ? selectedPeople.filter(person => person.uid !== linkTarget.uid).map(person => <Row key={person.uid} title={person.name} onPress={() => {
        const target = linkTarget;
        const existing = customers.find(c => c.id !== target.id && c.uid === person.uid);
        setLinkTarget(null);
        if (existing) setConfirm({ title: 'Slå sammen ' + existing.name + ' og ' + target.name + '?', text: 'Begge kundenes kjøp beholdes på ' + target.name + '.', action: () => updateLink(target, person, true) });
        else void run(() => updateLink(target, person));
      }} />) : null}
    </Sheet>
    <Sheet visible={Boolean(confirm)} onClose={() => setConfirm(null)} title={confirm?.title}>
      <T muted>{confirm?.text}</T>
      <Button title="Bekreft" variant="danger" disabled={busy} onPress={() => { const action = confirm; setConfirm(null); if (action) void run(action.action, action.success).then(saved => { if (saved) action.onSuccess?.(); }); }} />
      <Button title="Avbryt" variant="ghost" onPress={() => setConfirm(null)} />
    </Sheet>
  </View>;
}
const styles = StyleSheet.create({
  group: { gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  rule: { gap: 7, padding: 10, backgroundColor: 'rgba(128,128,128,0.08)', borderRadius: 10 },
});
