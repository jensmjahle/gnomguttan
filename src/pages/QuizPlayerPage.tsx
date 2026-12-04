import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppLayout } from '@/components/layout/AppLayout';
import { quizApi, useCountdown, useQuizStream, writtenAsNickname, type QuizGame } from '@/services/quiz';
import { useAuthStore } from '@/store/authStore';
import { BackButton } from '@/components/quiz/BackButton';
import { PlayerAvatar } from '@/components/quiz/PlayerAvatar';
import styles from '@/components/quiz/Quiz.module.css';

function Countdown({ game, clockOffset }: { game: QuizGame; clockOffset: number }) {
  const left = useCountdown(game.endsAt, clockOffset);
  return (
    <div className={styles.bar} aria-label={`${Math.ceil(left / 1000)} sekunder igjen`}>
      <div className={styles.barFill} style={{ width: `${(left / game.durationMs) * 100}%` }} />
    </div>
  );
}

function Standing({ game }: { game: QuizGame }) {
  return (
    <div className={styles.spread}>
      <span className={styles.muted}>
        {game.me.rank ? `Plass ${game.me.rank} av ${game.playerCount}` : 'Ikke med ennå'}
      </span>
      <span className={styles.score}>{game.me.score} poeng</span>
    </div>
  );
}

function AnswerForm({ game, onSent }: { game: QuizGame; onSent: () => void }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText('');
    setError('');
    inputRef.current?.focus();
  }, [game.index]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    setError('');
    try {
      await quizApi.answer(text);
      onSent();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunne ikke sende svaret.');
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} className={styles.column} style={{ maxWidth: 'none', gap: 10 }}>
      <input
        ref={inputRef}
        className={styles.input}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Hvem sa det?"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="words"
        enterKeyHint="send"
        maxLength={80}
      />
      <button className={styles.btn} type="submit" disabled={!text.trim() || sending}>
        {sending ? 'Sender…' : 'Svar'}
      </button>
      {error && <div className={styles.error}>{error}</div>}
    </form>
  );
}

function TopList({ game }: { game: QuizGame }) {
  const myUid = useAuthStore((s) => s.user?.uid);
  const top = game.leaderboard.slice(0, 5);
  return (
    <div className={styles.list}>
      {top.map((row) => (
        <div key={row.uid} className={row.uid === myUid ? styles.listRowMe : styles.listRow}>
          <span className={styles.rank}>{row.rank}.</span>
          <PlayerAvatar uid={row.uid} name={row.name} avatarUpdatedAt={row.avatarUpdatedAt} />
          <span className={styles.grow}>{row.name}</span>
          <span className={styles.score}>{row.score}</span>
        </div>
      ))}
    </div>
  );
}

function GameBody({ game, clockOffset, refresh }: { game: QuizGame; clockOffset: number; refresh: () => void }) {
  const question = game.question;
  const answer = game.me.answer;

  switch (game.phase) {
    case 'lobby':
      return (
        <div className={styles.card}>
          <div className={styles.title}>Du er med! 🎄</div>
          <div className={styles.muted}>
            Venter på at verten starter. {game.playerCount} {game.playerCount === 1 ? 'spiller' : 'spillere'} er klare.
          </div>
        </div>
      );

    case 'question':
      return (
        <div className={styles.card}>
          <div className={styles.spread}>
            <span className={styles.small}>Spørsmål {game.index + 1} av {game.total}</span>
            <span className={styles.small}>{game.answeredCount}/{game.playerCount} har svart</span>
          </div>
          <Countdown game={game} clockOffset={clockOffset} />
          {question && <div className={styles.quote}>«{question.text}»</div>}
          {answer ? (
            <div className={styles.muted}>Låst inn: <strong>{answer.text}</strong>. Venter på de andre…</div>
          ) : (
            <AnswerForm game={game} onSent={refresh} />
          )}
        </div>
      );

    case 'reveal':
    case 'leaderboard':
      return (
        <div className={styles.card}>
          <span className={styles.small}>Spørsmål {game.index + 1} av {game.total}</span>
          {answer ? (
            <div className={`${styles.result} ${answer.correct ? styles.correct : styles.wrong}`}>
              {answer.correct ? `Riktig! +${answer.points}` : 'Feil'}
            </div>
          ) : (
            <div className={`${styles.result} ${styles.wrong}`}>Ingen svar</div>
          )}
          {question?.name && (
            <div className={styles.muted}>
              Det var <strong>{question.name}</strong>
              {writtenAsNickname(question.author, question.name) ? ` («${question.author}»)` : ''}
              {answer && !answer.correct ? `. Du svarte «${answer.text}».` : '.'}
            </div>
          )}
          <Standing game={game} />
          {game.phase === 'leaderboard' && <TopList game={game} />}
        </div>
      );

    case 'finished':
      return (
        <div className={styles.card}>
          <div className={styles.title}>Ferdig! 🏆</div>
          <div className={styles.hostBig} style={{ fontSize: 28 }}>
            {game.me.rank ? `Du kom på ${game.me.rank}. plass` : 'Du var ikke med denne gangen'}
          </div>
          <Standing game={game} />
          <TopList game={game} />
        </div>
      );
  }
}

export function QuizPlayerPage() {
  const { view, setView, connected, clockOffset } = useQuizStream();
  const game = view?.game ?? null;
  const joiningRef = useRef<string | null>(null);
  const [joinError, setJoinError] = useState('');

  // Opening the page while a game is on means you're playing.
  useEffect(() => {
    if (!game || game.me.joined || game.phase === 'finished' || joiningRef.current === game.id) return;
    joiningRef.current = game.id;
    quizApi.join().then(setView).catch((err) => {
      joiningRef.current = null;
      setJoinError(err instanceof Error ? err.message : 'Kunne ikke bli med.');
    });
  }, [game, setView]);

  const refresh = () => { quizApi.state().then(setView).catch(() => {}); };

  return (
    <AppLayout>
      <div className={styles.page}>
        <div className={styles.column}>
          <div className={styles.spread}>
            <div className={styles.title}>Hvem sa?</div>
            <div className={styles.row}>
              <BackButton />
              {view?.isAdmin && (
                <>
                <Link className={`${styles.btnSecondary} ${styles.btnSmall}`} to="/sitater/quiz/vert">Vertsskjerm</Link>
                <Link className={`${styles.btnSecondary} ${styles.btnSmall}`} to="/sitater/quiz/oppsett">Oppsett</Link>
                </>
              )}
            </div>
          </div>

          {!view && <div className={styles.muted}>{connected ? 'Laster…' : 'Kobler til…'}</div>}

          {view && !game && (
            <div className={styles.card}>
              <div className={styles.h2}>Ingen quiz akkurat nå</div>
              <div className={styles.muted}>
                Hold siden åpen, så dukker spørsmålene opp her når verten starter.
              </div>
            </div>
          )}

          {game && <GameBody game={game} clockOffset={clockOffset} refresh={refresh} />}
          {joinError && <div className={styles.error}>{joinError}</div>}
        </div>
      </div>
    </AppLayout>
  );
}
