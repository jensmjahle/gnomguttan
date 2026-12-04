import { FormEvent, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Link, Navigate } from 'react-router-dom';
import { quizApi, useCountdown, useQuizStream, writtenAsNickname, type QuizGame, type QuizSource, type QuizView, type QuizWho } from '@/services/quiz';
import { useAuthStore } from '@/store/authStore';
import { BackButton } from '@/components/quiz/BackButton';
import { PlayerAvatar } from '@/components/quiz/PlayerAvatar';
import styles from '@/components/quiz/Quiz.module.css';

function joinUrl() {
  return `${window.location.host}/sitater/quiz`;
}

/** A QR code that opens the player page, so people can scan it from the big screen. */
function JoinQr({ size }: { size: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(`${window.location.origin}/sitater/quiz`, { margin: 1, width: size * 2, errorCorrectionLevel: 'M' })
      .then(setSrc)
      .catch(() => setSrc(''));
  }, [size]);
  if (!src) return null;
  return (
    <img
      src={src}
      alt={`QR-kode til ${joinUrl()}`}
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: 12, background: '#fff', padding: 8, boxSizing: 'content-box' }}
    />
  );
}

const SOURCE_KEY = 'gnomguttan-quiz-source';
const ALL_KEY = 'gnomguttan-quiz-all';
const WHO_KEY = 'gnomguttan-quiz-who';

function StartForm({ finished, onStarted }: { finished: boolean; onStarted: (view: QuizView) => void }) {
  const [count, setCount] = useState(15);
  const [who, setWho] = useState<QuizWho>(() => (localStorage.getItem(WHO_KEY) === 'joined' ? 'joined' : 'all'));
  const [allQuestions, setAllQuestions] = useState(() => localStorage.getItem(ALL_KEY) === '1');
  const [seconds, setSeconds] = useState(20);
  // Remembered on this device, so a test machine can stay on "only the quiz's own".
  const [source, setSource] = useState<QuizSource>(() => {
    const saved = localStorage.getItem(SOURCE_KEY);
    return saved === 'quiz' || saved === 'overheard' ? saved : 'all';
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function start(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      localStorage.setItem(SOURCE_KEY, source);
      localStorage.setItem(ALL_KEY, allQuestions ? '1' : '0');
      localStorage.setItem(WHO_KEY, who);
      onStarted(await quizApi.start({ count: allQuestions ? 'all' : count, seconds, source, who, replace: finished }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke starte.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={start} className={styles.card} style={{ width: 'min(480px, 92vw)', textAlign: 'left' }}>
      <div className={styles.h2}>{finished ? 'Ny runde?' : 'Start en quiz'}</div>
      <label className={styles.muted}>
        Sitater
        <select className={styles.input} value={source} onChange={(e) => setSource(e.target.value as QuizSource)}>
          <option value="all">Alle (Overhørt + ekstrasitatene)</option>
          <option value="quiz">Bare ekstrasitatene</option>
          <option value="overheard">Bare Overhørt</option>
        </select>
      </label>
      <label className={styles.muted}>
        Hvem sine sitater
        <select className={styles.input} value={who} onChange={(e) => setWho(e.target.value as QuizWho)}>
          <option value="all">Alle, også de som ikke har bruker</option>
          <option value="joined">Bare fra de som er med i quizen</option>
        </select>
      </label>
      <div className={styles.muted}>
        Antall spørsmål
        <div className={styles.row} style={{ flexWrap: 'nowrap' }}>
          <input
            className={styles.input}
            aria-label="Antall spørsmål"
            type="number"
            min={1}
            max={100}
            value={count}
            disabled={allQuestions}
            style={{ opacity: allQuestions ? 0.5 : 1 }}
            onChange={(e) => setCount(Number(e.target.value))}
          />
          <label className={styles.row} style={{ whiteSpace: 'nowrap', gap: 6, color: 'var(--text-primary)' }}>
            <input type="checkbox" checked={allQuestions} onChange={(e) => setAllQuestions(e.target.checked)} />
            Alle
          </label>
        </div>
      </div>
      <label className={styles.muted}>
        Sekunder per spørsmål
        <input className={styles.input} type="number" min={5} max={120} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} />
      </label>
      <button className={styles.btn} type="submit" disabled={busy}>{busy ? 'Starter…' : 'Åpne lobbyen'}</button>
      {error && <div className={styles.error}>{error}</div>}
      <Link className={styles.small} to="/sitater/quiz/oppsett">Oppsett: hvem er hvem, godkjente svar og ekstra sitater →</Link>
    </form>
  );
}

function Timer({ game, clockOffset }: { game: QuizGame; clockOffset: number }) {
  const left = useCountdown(game.endsAt, clockOffset);
  return (
    <>
      <div className={styles.hostTimer}>{Math.ceil(left / 1000)}</div>
      <div className={styles.hostBar}>
        <div className={styles.barFill} style={{ width: `${(left / game.durationMs) * 100}%` }} />
      </div>
    </>
  );
}

function Leaderboard({ game, limit = 10 }: { game: QuizGame; limit?: number }) {
  return (
    <div className={styles.hostList}>
      {game.leaderboard.slice(0, limit).map((row) => (
        <div key={row.uid} className={styles.hostRow}>
          <span className={styles.rank} style={{ width: '2.2em' }}>{row.rank}.</span>
          <PlayerAvatar uid={row.uid} name={row.name} avatarUpdatedAt={row.avatarUpdatedAt} className={styles.avatarBig} />
          <span className={styles.grow}>{row.name}</span>
          {game.phase !== 'finished' && row.lastPoints > 0 && <span className={styles.delta}>+{row.lastPoints}</span>}
          <span className={styles.score}>{row.score}</span>
        </div>
      ))}
    </div>
  );
}

function Podium({ game }: { game: QuizGame }) {
  const [first, second, third] = game.leaderboard;
  const steps = [
    { row: second, height: '22vh', place: 2 },
    { row: first, height: '32vh', place: 1 },
    { row: third, height: '15vh', place: 3 },
  ];
  return (
    <div className={styles.podium}>
      {steps.map(({ row, height, place }) => (
        <div key={place} className={styles.podiumStep}>
          {row && <PlayerAvatar uid={row.uid} name={row.name} avatarUpdatedAt={row.avatarUpdatedAt} className={styles.podiumAvatar} />}
          {row && <div className={styles.podiumName}>{row.name}</div>}
          <div className={styles.podiumBlock} style={{ height, opacity: row ? 1 : 0.25 }}>
            {place}
            {row && <span className={styles.podiumScore}>{row.score} poeng</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Stage({ game, clockOffset }: { game: QuizGame; clockOffset: number }) {
  const question = game.question;
  switch (game.phase) {
    case 'lobby':
      return (
        <>
          <div className={styles.hostBig}>Skann for å bli med</div>
          <JoinQr size={260} />
          <div className={styles.muted} style={{ fontSize: 'clamp(16px, 1.8vw, 28px)' }}>eller gå til <strong>{joinUrl()}</strong></div>
          <div className={styles.muted} style={{ fontSize: 'clamp(16px, 1.6vw, 26px)' }}>
            {game.playerCount} {game.playerCount === 1 ? 'spiller' : 'spillere'} · {game.total} spørsmål
            {game.who === 'joined' && ' fra de som er med'}
          </div>
          <div className={styles.chips}>
            {game.players.map((p) => <span key={p.uid} className={styles.chip}>{p.name}</span>)}
          </div>
        </>
      );

    case 'question': {
      const answered = new Set(game.answeredUids);
      return (
        <>
          {question && <div className={styles.hostQuote}>«{question.text}»</div>}
          <Timer game={game} clockOffset={clockOffset} />
          <div className={styles.chips}>
            {game.players.map((p) => (
              <span key={p.uid} className={answered.has(p.uid) ? styles.chipDone : styles.chip}>{p.name}</span>
            ))}
          </div>
        </>
      );
    }

    case 'reveal': {
      const author = question?.author?.trim();
      const showAuthor = writtenAsNickname(author, question?.name);
      return (
        <>
          {question && <div className={styles.hostQuoteSmall}>«{question.text}»</div>}
          <div className={styles.hostAnswer}>{question?.name}</div>
          {showAuthor && <div className={styles.muted} style={{ fontSize: 'clamp(16px, 1.8vw, 28px)' }}>(skrevet som «{author}»)</div>}
          <div className={styles.hostList}>
            {(question?.answers ?? []).map((a) => (
              <div key={a.uid} className={a.correct ? styles.hostRowCorrect : styles.hostRowWrong}>
                <span>{a.correct ? '✅' : '❌'}</span>
                <span className={styles.grow}><strong>{a.name}</strong>: {a.text}</span>
                {a.correct && <span className={styles.delta}>+{a.points}</span>}
              </div>
            ))}
            {(question?.answers ?? []).length === 0 && <div className={styles.hostBig} style={{ textAlign: 'center' }}>Ingen svarte 😶</div>}
          </div>
        </>
      );
    }

    case 'leaderboard':
      return (
        <>
          <div className={styles.hostBig}>Poengtavle</div>
          <Leaderboard game={game} />
        </>
      );

    case 'finished':
      return (
        <>
          <div className={styles.hostBig}>🏆 Vinneren er {game.leaderboard[0]?.name ?? 'ingen'}! 🏆</div>
          <Podium game={game} />
          {game.leaderboard.length > 3 && (
            <div className={styles.hostList}>
              {game.leaderboard.slice(3, 10).map((row) => (
                <div key={row.uid} className={styles.hostRow} style={{ fontSize: 'clamp(14px, 1.5vw, 24px)' }}>
                  <span className={styles.rank} style={{ width: '2.2em' }}>{row.rank}.</span>
                  <PlayerAvatar uid={row.uid} name={row.name} avatarUpdatedAt={row.avatarUpdatedAt} className={styles.avatarBig} />
                  <span className={styles.grow}>{row.name}</span>
                  <span className={styles.score}>{row.score}</span>
                </div>
              ))}
            </div>
          )}
        </>
      );
  }
}

const NEXT_LABEL: Record<QuizGame['phase'], string> = {
  lobby: 'Start quizen',
  question: 'Avslutt spørsmålet',
  reveal: 'Vis poengtavla',
  leaderboard: 'Neste spørsmål',
  finished: '',
};

export function QuizHostPage() {
  const isAdmin = useAuthStore((s) => Boolean(s.user?.isAdmin));
  const { view, setView, clockOffset } = useQuizStream();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const game = view?.game ?? null;

  if (!isAdmin) return <Navigate to="/sitater/quiz" replace />;

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Noe gikk galt.');
    } finally {
      setBusy(false);
    }
  }

  const nextLabel = game
    ? game.phase === 'reveal' && game.index >= game.total - 1 ? 'Vis vinneren' : NEXT_LABEL[game.phase]
    : '';

  return (
    <div className={styles.host}>
      <div className={styles.hostTop}>
        <div className={styles.row} style={{ gap: 16 }}>
          <BackButton />
          <span className={styles.hostBrand}>Hvem sa? 🎅</span>
        </div>
        {game && game.phase !== 'lobby' && game.phase !== 'finished' && (
          <div className={styles.row} style={{ gap: 16 }}>
            <span className={styles.hostBig} style={{ fontSize: 'clamp(16px, 1.8vw, 28px)' }}>
              {game.index + 1} / {game.total}
            </span>
            {/* Small code for latecomers. */}
            <JoinQr size={72} />
          </div>
        )}
      </div>

      <div className={styles.hostCenter}>
        {!view && <div className={styles.hostBig}>Kobler til…</div>}
        {view && (!game || game.phase === 'finished') && (
          <>
            {game ? <Stage game={game} clockOffset={clockOffset} /> : (
              <>
                {/* People can scan before the lobby opens; their phone joins as soon as it does. */}
                <div className={styles.hostBig}>Skann for å bli med</div>
                <JoinQr size={220} />
                <div className={styles.muted} style={{ fontSize: 'clamp(16px, 1.8vw, 28px)' }}>eller gå til <strong>{joinUrl()}</strong></div>
              </>
            )}
            <StartForm finished={Boolean(game)} onStarted={setView} />
          </>
        )}
        {game && game.phase !== 'finished' && <Stage game={game} clockOffset={clockOffset} />}
      </div>

      <div className={styles.hostControls}>
        {error && <span className={styles.error} style={{ alignSelf: 'center' }}>{error}</span>}
        <Link className={`${styles.btnSecondary} ${styles.btnSmall}`} to="/sitater/quiz/oppsett">Oppsett</Link>
        {game && (
          <button
            className={`${styles.btnDanger} ${styles.btnSmall}`}
            disabled={busy}
            onClick={() => { if (window.confirm('Avslutte quizen?')) run(() => quizApi.end()); }}
          >
            Avslutt quiz
          </button>
        )}
        {game && game.phase !== 'finished' && (
          <button className={styles.btn} style={{ height: 56, fontSize: 18, padding: '0 32px' }} disabled={busy} onClick={() => run(async () => setView(await quizApi.next()))}>
            {nextLabel}
          </button>
        )}
      </div>
    </div>
  );
}
