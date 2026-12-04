import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AppLayout } from '@/components/layout/AppLayout';
import { quizApi, type QuizAuthor, type QuizPerson, type QuizQuote, type QuizSetup } from '@/services/quiz';
import { useAuthStore } from '@/store/authStore';
import { BackButton } from '@/components/quiz/BackButton';
import styles from '@/components/quiz/Quiz.module.css';

const IGNORE = 'ignore';
const AUTO = 'auto';

function aliasValue(author: QuizAuthor) {
  if (author.source === 'ignored') return IGNORE;
  if (author.source === 'alias') return String(author.uid);
  return AUTO;
}

function StatusBadge({ author, people }: { author: QuizAuthor; people: Map<number, QuizPerson> }) {
  switch (author.source) {
    case 'auto':
      return <span className={styles.badgeOk}>Automatisk: {people.get(author.uid ?? -1)?.name}</span>;
    case 'alias':
      return <span className={styles.badgeOk}>Koblet</span>;
    case 'ignored':
      return <span className={styles.badge}>Utelatt</span>;
    case 'ambiguous':
      return <span className={styles.badgeWarn}>Passer flere</span>;
    default:
      return <span className={styles.badgeWarn}>Ikke koblet</span>;
  }
}

function AuthorRow({ author, people, onChange }: { author: QuizAuthor; people: QuizPerson[]; onChange: (value: string) => void }) {
  const byUid = useMemo(() => new Map(people.map((p) => [p.uid, p])), [people]);
  const warn = author.source === 'none' || author.source === 'ambiguous';
  return (
    <tr className={warn ? styles.rowWarn : undefined}>
      <td><strong>{author.author}</strong></td>
      <td>{author.count}</td>
      <td><StatusBadge author={author} people={byUid} /></td>
      <td>
        <select className={styles.select} value={aliasValue(author)} onChange={(e) => onChange(e.target.value)}>
          <option value={AUTO}>Automatisk</option>
          <option value={IGNORE}>Utelat fra quizen</option>
          <optgroup label="Personer">
            {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
          </optgroup>
        </select>
      </td>
    </tr>
  );
}

function PersonRow({ person, onSaved }: { person: QuizPerson; onSaved: (p: QuizPerson) => void }) {
  const [text, setText] = useState(person.answers.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => setText(person.answers.join(', ')), [person.answers]);
  const dirty = text !== person.answers.join(', ');

  async function save(answers: string[]) {
    setBusy(true);
    setError('');
    try {
      onSaved(await quizApi.setAnswers(person.uid, answers));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke lagre.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
      <td>
        <strong>{person.name}</strong>
        {!person.custom && <div className={styles.small}>Standard (navnene)</div>}
      </td>
      <td style={{ width: '60%' }}>
        <input
          className={styles.select}
          style={{ width: '100%' }}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && dirty) save(text.split(',')); }}
          placeholder="Navn, kallenavn, …"
        />
        {error && <div className={styles.error}>{error}</div>}
      </td>
      <td style={{ whiteSpace: 'nowrap' }}>
        <button className={`${styles.btn} ${styles.btnSmall}`} disabled={!dirty || busy} onClick={() => save(text.split(','))}>Lagre</button>{' '}
        {person.custom && (
          <button className={`${styles.btnSecondary} ${styles.btnSmall}`} disabled={busy} onClick={() => save([])} title="Tilbake til bare navnene">
            Nullstill
          </button>
        )}
      </td>
    </tr>
  );
}

function QuoteRow({ quote, onSave, onDelete }: {
  quote: QuizQuote;
  onSave: (text: string, author: string) => Promise<void>;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(quote.text);
  const [author, setAuthor] = useState(quote.author);
  const [busy, setBusy] = useState(false);

  function startEdit() {
    setText(quote.text);
    setAuthor(quote.author);
    setEditing(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || !author.trim()) return;
    setBusy(true);
    await onSave(text, author);
    setBusy(false);
    setEditing(false);
  }

  if (editing) {
    return (
      <form className={styles.listRow} style={{ flexDirection: 'column', alignItems: 'stretch' }} onSubmit={save}>
        <textarea className={styles.textarea} value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} autoFocus />
        <div className={styles.row}>
          <input className={styles.input} style={{ flex: 1 }} value={author} onChange={(e) => setAuthor(e.target.value)} list="quiz-people" maxLength={80} />
          <button className={`${styles.btn} ${styles.btnSmall}`} type="submit" disabled={busy || !text.trim() || !author.trim()}>Lagre</button>
          <button className={`${styles.btnSecondary} ${styles.btnSmall}`} type="button" onClick={() => setEditing(false)}>Avbryt</button>
        </div>
      </form>
    );
  }

  return (
    <div className={styles.listRow}>
      <div className={styles.grow} style={{ whiteSpace: 'normal' }}>
        <div className={styles.quote} style={{ fontSize: 15 }}>«{quote.text}»</div>
        <div className={styles.small}>
          — {quote.author}
          {quote.uid == null && <span className={styles.badgeWarn} style={{ marginLeft: 6 }}>Ikke koblet</span>}
        </div>
      </div>
      <button className={`${styles.btnSecondary} ${styles.btnSmall}`} onClick={startEdit}>Rediger</button>
      <button className={`${styles.btnDanger} ${styles.btnSmall}`} onClick={onDelete}>Slett</button>
    </div>
  );
}

export function QuizSetupPage() {
  const isAdmin = useAuthStore((s) => Boolean(s.user?.isAdmin));
  const [data, setData] = useState<QuizSetup | null>(null);
  const [error, setError] = useState('');
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const [quoteText, setQuoteText] = useState('');
  const [quoteAuthor, setQuoteAuthor] = useState('');
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    quizApi.setup().then(setData).catch((err) => setError(err instanceof Error ? err.message : 'Kunne ikke laste.'));
  }, []);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  if (!isAdmin) return <Navigate to="/sitater/quiz" replace />;

  async function act(action: () => Promise<unknown>) {
    setError('');
    try {
      await action();
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Noe gikk galt.');
    }
  }

  function changeAlias(author: QuizAuthor, value: string) {
    const uid = value === AUTO ? undefined : value === IGNORE ? null : Number(value);
    act(() => quizApi.setAlias(author.author, uid));
  }

  async function addQuote(event: FormEvent) {
    event.preventDefault();
    if (!quoteText.trim() || !quoteAuthor.trim()) return;
    setAdding(true);
    await act(async () => {
      await quizApi.addQuote(quoteText, quoteAuthor);
      setQuoteText('');
      setQuoteAuthor('');
    });
    setAdding(false);
  }

  const unmapped = data?.authors.filter((a) => a.source === 'none' || a.source === 'ambiguous').length ?? 0;
  const authors = data?.authors.filter((a) => !onlyUnmapped || a.source === 'none' || a.source === 'ambiguous') ?? [];

  return (
    <AppLayout>
      <div className={styles.page}>
        <div className={`${styles.column} ${styles.wide}`}>
          <div className={styles.spread}>
            <div className={styles.title}>Hvem sa? · oppsett</div>
            <div className={styles.row}>
              <BackButton />
              <Link className={`${styles.btnSecondary} ${styles.btnSmall}`} to="/sitater/quiz">Spill</Link>
              <Link className={`${styles.btn} ${styles.btnSmall}`} to="/sitater/quiz/vert">Vertsskjerm</Link>
            </div>
          </div>

          {error && <div className={styles.error}>{error}</div>}
          {!data && !error && <div className={styles.muted}>Laster…</div>}

          {data && (
            <>
              <div className={styles.card}>
                <div className={styles.muted}>
                  <strong>{data.total - data.ignored}</strong> av {data.total} sitater er med i quizen når du velger «Alle». <strong>{data.playable}</strong> av dem er koblet til en bruker, og bare de kan brukes med «Bare fra de som er med».
                  {unmapped > 0 && ` ${unmapped} navn er ikke koblet til en bruker. Der er navnet på sitatet riktig svar.`}
                </div>
                <div className={styles.small}>
                  Et navn kobles automatisk når det er et godkjent svar for nøyaktig én person. Store/små bokstaver og mellomrom spiller ingen rolle.
                  Navnet som står på sitatet godtas også alltid som svar, og små skrivefeil («Mikel» for «Mikkel») teller som riktig så lenge svaret ikke ligner like mye på noen andre.
                </div>
              </div>

              <div className={styles.card}>
                <div className={styles.spread}>
                  <div className={styles.h2}>Hvem er hvem</div>
                  <label className={styles.small}>
                    <input type="checkbox" checked={onlyUnmapped} onChange={(e) => setOnlyUnmapped(e.target.checked)} /> Bare de som mangler
                  </label>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table className={styles.table}>
                    <thead>
                      <tr><th>Skrevet som</th><th>Sitater</th><th>Status</th><th>Person</th></tr>
                    </thead>
                    <tbody>
                      {authors.map((author) => (
                        <AuthorRow key={author.authorKey} author={author} people={data.people} onChange={(v) => changeAlias(author, v)} />
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className={styles.card}>
                <div className={styles.h2}>Godkjente svar</div>
                <div className={styles.small}>Skill med komma. Tom liste = bare navnene til personen.</div>
                <div style={{ overflowX: 'auto' }}>
                  <table className={styles.table}>
                    <tbody>
                      {data.people.map((person) => (
                        <PersonRow
                          key={person.uid}
                          person={person}
                          onSaved={(saved) => setData((d) => d && { ...d, people: d.people.map((p) => (p.uid === saved.uid ? { ...p, ...saved } : p)) })}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className={styles.card}>
                <div className={styles.h2}>Ekstra sitater (bare i quizen)</div>
                <div className={styles.small}>Vises ikke på Overhørt eller i feeden.</div>
                <form onSubmit={addQuote} className={styles.list}>
                  <textarea className={styles.textarea} value={quoteText} onChange={(e) => setQuoteText(e.target.value)} placeholder="Sitatet" maxLength={1000} />
                  <div className={styles.row}>
                    <input
                      className={styles.input}
                      style={{ flex: 1 }}
                      value={quoteAuthor}
                      onChange={(e) => setQuoteAuthor(e.target.value)}
                      placeholder="Hvem sa det?"
                      list="quiz-people"
                      maxLength={80}
                    />
                    <datalist id="quiz-people">
                      {data.people.map((p) => <option key={p.uid} value={p.name} />)}
                    </datalist>
                    <button className={styles.btn} type="submit" disabled={adding || !quoteText.trim() || !quoteAuthor.trim()}>Legg til</button>
                  </div>
                </form>
                <div className={styles.list}>
                  {data.quizQuotes.map((quote) => (
                    <QuoteRow
                      key={quote.id}
                      quote={quote}
                      onSave={(text, author) => act(() => quizApi.updateQuote(quote.id, text, author))}
                      onDelete={() => { if (window.confirm('Slette sitatet?')) act(() => quizApi.deleteQuote(quote.id)); }}
                    />
                  ))}
                  {data.quizQuotes.length === 0 && <div className={styles.small}>Ingen ekstra sitater ennå.</div>}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </AppLayout>
  );
}
