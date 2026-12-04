import { useEffect, useRef, useState } from 'react';
import { appApi } from '@/services/appApi';
import { useAuthStore } from '@/store/authStore';

/** Which quotes a game uses: both, only the quiz's own, or only Overhørt. */
export type QuizSource = 'all' | 'quiz' | 'overheard';

/** Whose quotes: everyone's (also people without a user), or only the players'. */
export type QuizWho = 'all' | 'joined';

export type QuizPhase = 'lobby' | 'question' | 'reveal' | 'leaderboard' | 'finished';

export interface QuizAnswerRow {
  uid: number;
  name: string;
  text: string;
  correct: boolean;
  points: number;
  ms: number;
}

export interface QuizLeaderboardRow {
  uid: number;
  name: string;
  avatarUpdatedAt: number;
  score: number;
  lastPoints: number;
  correctCount: number;
  rank: number;
}

export interface QuizGame {
  id: string;
  phase: QuizPhase;
  index: number;
  total: number;
  durationMs: number;
  who: QuizWho;
  startedAt: number | null;
  endsAt: number | null;
  playerCount: number;
  players: { uid: number; name: string; avatarUpdatedAt: number }[];
  answeredCount: number;
  answeredUids: number[];
  /** Who said it (uid, name, author, answers) only arrives at the reveal. */
  question: {
    text: string;
    uid?: number | null;
    name?: string;
    author?: string;
    answers?: QuizAnswerRow[];
  } | null;
  leaderboard: QuizLeaderboardRow[];
  me: {
    joined: boolean;
    score: number;
    rank: number | null;
    answer: { text: string; correct?: boolean; points?: number } | null;
  };
}

export interface QuizView {
  serverNow: number;
  isAdmin: boolean;
  game: QuizGame | null;
}

export type QuizAuthorSource = 'alias' | 'auto' | 'none' | 'ambiguous' | 'ignored';

export interface QuizPerson {
  uid: number;
  name: string;
  answers: string[];
  custom: boolean;
}

export interface QuizAuthor {
  authorKey: string;
  author: string;
  count: number;
  uid: number | null;
  source: QuizAuthorSource;
}

export interface QuizQuote {
  id: string;
  text: string;
  author: string;
  createdAt: number;
  uid?: number | null;
  source?: QuizAuthorSource;
}

export interface QuizSetup {
  people: QuizPerson[];
  authors: QuizAuthor[];
  quizQuotes: QuizQuote[];
  /** Linked to a user. */
  playable: number;
  /** Left out on purpose. */
  ignored: number;
  total: number;
}

export const quizApi = {
  state: () => appApi.get<QuizView>('/quiz/state'),
  join: () => appApi.post<QuizView>('/quiz/join'),
  answer: (answer: string) => appApi.post<QuizView>('/quiz/answer', { answer }),
  start: (options: { count: number | 'all'; seconds: number; source: QuizSource; who: QuizWho; replace?: boolean }) => appApi.post<QuizView>('/quiz/game', options),
  next: () => appApi.post<QuizView>('/quiz/game/next'),
  end: () => appApi.delete<{ ok: true }>('/quiz/game'),
  setup: () => appApi.get<QuizSetup>('/quiz/setup'),
  /** uid: a person; null: leave these quotes out; undefined: back to automatic. */
  setAlias: (author: string, uid: number | null | undefined) => appApi.put('/quiz/aliases', { author, uid }),
  setAnswers: (uid: number, answers: string[]) => appApi.put<QuizPerson>(`/quiz/people/${uid}/answers`, { answers }),
  addQuote: (text: string, author: string) => appApi.post<QuizQuote>('/quiz/quotes', { text, author }),
  updateQuote: (id: string, text: string, author: string) => appApi.put<QuizQuote>(`/quiz/quotes/${encodeURIComponent(id)}`, { text, author }),
  deleteQuote: (id: string) => appApi.delete(`/quiz/quotes/${encodeURIComponent(id)}`),
};

const RECONNECT_DELAY_MS = 2000;

/**
 * The live game as this user sees it, kept up to date over SSE.
 * `clockOffset` is server time minus local time, for counting down to `endsAt`.
 */
export function useQuizStream() {
  const [view, setView] = useState<QuizView | null>(null);
  const [connected, setConnected] = useState(false);
  const [clockOffset, setClockOffset] = useState(0);
  const token = useAuthStore((s) => s.token);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    const es = new EventSource(`/app-api/quiz/events?token=${encodeURIComponent(token)}`);
    es.onopen = () => setConnected(true);
    es.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as QuizView;
        setClockOffset(data.serverNow - Date.now());
        setView(data);
      } catch { /* ignore malformed */ }
    };
    es.onerror = () => {
      setConnected(false);
      es.close();
      retryRef.current = setTimeout(() => setAttempt((n) => n + 1), RECONNECT_DELAY_MS);
    };
    return () => {
      es.close();
      if (retryRef.current) clearTimeout(retryRef.current);
    };
  }, [token, attempt]);

  return { view, setView, connected, clockOffset };
}

/** Milliseconds left until `endsAt`, ticking a few times a second. */
export function useCountdown(endsAt: number | null, clockOffset: number) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!endsAt) {
      setLeft(0);
      return;
    }
    const update = () => setLeft(Math.max(0, endsAt - (Date.now() + clockOffset)));
    update();
    const id = setInterval(update, 100);
    return () => clearInterval(id);
  }, [endsAt, clockOffset]);
  return left;
}

/** True when the quote was written under a nickname rather than (part of) the person's name. */
export function writtenAsNickname(author: string | undefined, name: string | undefined) {
  const a = (author ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const n = ` ${(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')} `;
  return Boolean(a) && !n.includes(` ${a} `);
}
