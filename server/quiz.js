// "Hvem sa?": a live quote quiz for parties. The host screen shows a quote, players type
// who said it on their phones, and points go to correct answers, more for quick ones.
//
// Setup (admins): each quote's free-text author is mapped to a user, either by an alias
// or automatically when the author is one of that user's accepted answers. Accepted
// answers are the user's names unless an admin has written a list of their own.
// Quiz-only quotes live in their own collection and never reach Overhørt or the feed.
//
// The game itself lives in memory, one at a time: a restart ends it.
import { randomUUID } from 'node:crypto';
import { COLLECTIONS } from './mongo.js';

export const QUESTION_MS_DEFAULT = 20_000;
export const QUESTION_COUNT_DEFAULT = 15;
const QUESTION_MS_MIN = 5_000;
const QUESTION_MS_MAX = 120_000;
const QUESTION_COUNT_MAX = 100;
const MAX_POINTS = 1000;
const MIN_CORRECT_POINTS = 500;
const ANSWER_MAX = 80;
const ANSWERS_PER_PERSON_MAX = 30;
const QUOTE_TEXT_MAX = 1000;
const AUTHOR_MAX = 80;
// Quotes from the code's list that an admin deleted stay as hidden rows.
const LIVE = { deleted: { $ne: true } };

export class QuizError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.name = 'QuizError';
  }
}

/** Case- and whitespace-insensitive form used for every comparison. */
export function normalizeAnswer(value) {
  return String(value ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Edit distance where swapping two neighbouring letters counts as one typo. */
export function typoDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Typos allowed for a name of this length: none for short names, 1 up to 7 letters, then 2. */
function typosAllowed(length) {
  if (length <= 3) return 0;
  if (length <= 7) return 1;
  return 2;
}

/**
 * Right if the answer is one of `accepted` give or take a typo or two (case and spaces
 * never matter), unless it is at least as close to someone else's name: "Mikel" is
 * Mikkel, but "Mikael" is wrong if there is also a Mikael.
 */
export function isCorrectAnswer(answer, accepted, others = new Set()) {
  const key = normalizeAnswer(answer);
  if (!key) return false;
  if (accepted.has(key)) return true;
  if (others.has(key)) return false;
  const closest = (keys) => {
    let best = Infinity;
    for (const k of keys) best = Math.min(best, typoDistance(key, k));
    return best;
  };
  const mine = Math.min(...[...accepted].map((k) => (typoDistance(key, k) <= typosAllowed(k.length) ? typoDistance(key, k) : Infinity)));
  if (!Number.isFinite(mine)) return false;
  return mine < closest(others);
}

/** A user's names: display name, full name and first name. */
export function defaultAnswers(user) {
  const names = [user?.name, user?.fullName, String(user?.fullName || user?.name || '').trim().split(/\s+/)[0]];
  return uniqueAnswers(names);
}

function uniqueAnswers(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    const key = normalizeAnswer(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

/** Kahoot-style: 1000 for an instant answer, falling linearly to 500 at the buzzer. */
export function pointsFor(correct, elapsedMs, durationMs) {
  if (!correct) return 0;
  const fraction = Math.min(1, Math.max(0, elapsedMs / durationMs));
  return Math.max(MIN_CORRECT_POINTS, Math.round(MAX_POINTS * (1 - fraction / 2)));
}

function cleanText(value, max, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new QuizError(400, `${label} mangler.`);
  if (text.length > max) throw new QuizError(400, `${label} kan ha maks ${max} tegn.`);
  return text;
}

function requireAdmin(user) {
  if (!user?.isAdmin) throw new QuizError(403, 'Bare admin kan styre quizen.');
}

function shuffle(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function createQuizService({
  getDatabase,
  now = () => Date.now(),
  random = Math.random,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (timer) => clearTimeout(timer),
  log = console,
}) {
  const collection = async (name) => (await getDatabase()).collection(name);
  const listeners = new Set();
  let game = null;
  let timer = null;

  // ── Setup ─────────────────────────────────────────────────────────────────

  /** Everyone who can be an answer, with their accepted answers. */
  async function loadPeople() {
    const [users, custom] = await Promise.all([
      (await collection(COLLECTIONS.users))
        .find({ name: { $exists: true, $ne: '' } })
        .project({ uid: 1, name: 1, fullName: 1 })
        .sort({ name: 1, uid: 1 })
        .toArray(),
      (await collection(COLLECTIONS.quizPeople)).find({}).toArray(),
    ]);
    const customByUid = new Map(custom.map((doc) => [doc.uid, doc.answers]));
    return users.map((user) => {
      const own = customByUid.get(user.uid);
      return {
        uid: user.uid,
        name: user.name,
        answers: Array.isArray(own) && own.length ? own : defaultAnswers(user),
        custom: Array.isArray(own) && own.length > 0,
      };
    });
  }

  async function loadAllQuotes() {
    const [overheard, extra] = await Promise.all([
      (await collection(COLLECTIONS.overheard)).find({}).sort({ createdAt: 1 }).toArray(),
      (await collection(COLLECTIONS.quizQuotes)).find(LIVE).sort({ createdAt: 1 }).toArray(),
    ]);
    return [
      ...overheard.map((q) => ({ id: q.id, text: q.text, author: q.author, source: 'overheard' })),
      ...extra.map((q) => ({ id: q.id, text: q.text, author: q.author, source: 'quiz' })),
    ];
  }

  /**
   * Who each author string means. An alias wins (uid null = left out on purpose);
   * otherwise an author that is exactly one person's accepted answer maps to them.
   */
  function resolver(people, aliases) {
    const aliasByKey = new Map(aliases.map((a) => [a.authorKey, a.uid ?? null]));
    const byAnswer = new Map();
    for (const person of people) {
      for (const answer of person.answers) {
        const key = normalizeAnswer(answer);
        const owners = byAnswer.get(key) ?? new Set();
        owners.add(person.uid);
        byAnswer.set(key, owners);
      }
    }
    const peopleByUid = new Map(people.map((p) => [p.uid, p]));
    return (author) => {
      const authorKey = normalizeAnswer(author);
      if (aliasByKey.has(authorKey)) {
        const uid = aliasByKey.get(authorKey);
        if (uid === null) return { authorKey, uid: null, source: 'ignored' };
        if (peopleByUid.has(uid)) return { authorKey, uid, source: 'alias' };
      }
      const owners = byAnswer.get(authorKey);
      if (owners?.size === 1) return { authorKey, uid: [...owners][0], source: 'auto' };
      return { authorKey, uid: null, source: owners?.size > 1 ? 'ambiguous' : 'none' };
    };
  }

  async function loadContext() {
    const [people, aliases, quotes] = await Promise.all([
      loadPeople(),
      (await collection(COLLECTIONS.quizAliases)).find({}).toArray(),
      loadAllQuotes(),
    ]);
    return { people, aliases, quotes, resolve: resolver(people, aliases) };
  }

  /** Accepted answers for a person: their own list plus every author string that means them. */
  function acceptedAnswers(person, quotes, resolve) {
    const keys = new Set(person.answers.map(normalizeAnswer));
    for (const quote of quotes) {
      const resolved = resolve(quote.author);
      if (resolved.uid === person.uid) keys.add(resolved.authorKey);
    }
    keys.delete('');
    return keys;
  }

  async function getSetup(user) {
    requireAdmin(user);
    const { people, quotes, resolve } = await loadContext();
    const authors = new Map();
    for (const quote of quotes) {
      const resolved = resolve(quote.author);
      const entry = authors.get(resolved.authorKey) ?? { ...resolved, author: quote.author, count: 0 };
      entry.count += 1;
      authors.set(resolved.authorKey, entry);
    }
    const extra = (await (await collection(COLLECTIONS.quizQuotes)).find(LIVE).sort({ createdAt: -1 }).toArray())
      .map(({ _id, deleted, ...quote }) => ({ ...quote, ...pick(resolve(quote.author), ['uid', 'source']) }));
    // Linked to a user: playable in every game. The rest (except left-out ones) only
    // with "everyone", answered by the name on the quote.
    const playable = quotes.filter((q) => resolve(q.author).uid !== null).length;
    const ignored = quotes.filter((q) => resolve(q.author).source === 'ignored').length;
    return {
      people,
      authors: [...authors.values()].sort((a, b) => a.author.localeCompare(b.author, 'nb')),
      quizQuotes: extra,
      playable,
      ignored,
      total: quotes.length,
    };
  }

  async function setAlias(user, body) {
    requireAdmin(user);
    const authorKey = normalizeAnswer(body?.author);
    if (!authorKey) throw new QuizError(400, 'Forfatter mangler.');
    const aliases = await collection(COLLECTIONS.quizAliases);
    // undefined/'' = back to automatic; null = leave these quotes out; a uid = this person.
    if (body.uid === undefined || body.uid === '') {
      await aliases.deleteOne({ authorKey });
      return { ok: true };
    }
    let uid = null;
    if (body.uid !== null) {
      uid = Number(body.uid);
      const exists = Number.isInteger(uid) && await (await collection(COLLECTIONS.users)).findOne({ uid });
      if (!exists) throw new QuizError(404, 'Fant ikke personen.');
    }
    await aliases.updateOne({ authorKey }, { $set: { authorKey, uid, updatedAt: now() } }, { upsert: true });
    return { ok: true };
  }

  async function setAnswers(user, uid, body) {
    requireAdmin(user);
    const target = Number.isInteger(uid) && await (await collection(COLLECTIONS.users)).findOne({ uid });
    if (!target) throw new QuizError(404, 'Fant ikke personen.');
    if (!Array.isArray(body?.answers)) throw new QuizError(400, 'Svar må være en liste.');
    const answers = uniqueAnswers(body.answers);
    if (answers.length > ANSWERS_PER_PERSON_MAX) throw new QuizError(400, `Maks ${ANSWERS_PER_PERSON_MAX} svar per person.`);
    if (answers.some((a) => a.length > ANSWER_MAX)) throw new QuizError(400, `Et svar kan ha maks ${ANSWER_MAX} tegn.`);
    const people = await collection(COLLECTIONS.quizPeople);
    // An empty list means "use their names again".
    if (answers.length === 0) await people.deleteOne({ uid });
    else await people.updateOne({ uid }, { $set: { uid, answers, updatedAt: now() } }, { upsert: true });
    return { uid, answers: answers.length ? answers : defaultAnswers(target), custom: answers.length > 0 };
  }

  async function addQuizQuote(user, body) {
    requireAdmin(user);
    const quote = {
      id: randomUUID(),
      text: cleanText(body?.text, QUOTE_TEXT_MAX, 'Sitatet'),
      author: cleanText(body?.author, AUTHOR_MAX, 'Hvem som sa det'),
      createdAt: now(),
      createdBy: { uid: user.uid, name: user.name },
    };
    await (await collection(COLLECTIONS.quizQuotes)).insertOne(quote);
    const { _id, ...clean } = quote;
    return clean;
  }

  async function updateQuizQuote(user, id, body) {
    requireAdmin(user);
    const text = cleanText(body?.text, QUOTE_TEXT_MAX, 'Sitatet');
    const author = cleanText(body?.author, AUTHOR_MAX, 'Hvem som sa det');
    const quotes = await collection(COLLECTIONS.quizQuotes);
    const result = await quotes.findOneAndUpdate(
      { id: String(id ?? ''), ...LIVE },
      { $set: { text, author, updatedAt: now() } },
      { returnDocument: 'after' },
    );
    if (!result) throw new QuizError(404, 'Fant ikke sitatet.');
    const { _id, deleted, ...clean } = result;
    return clean;
  }

  async function deleteQuizQuote(user, id) {
    requireAdmin(user);
    const quotes = await collection(COLLECTIONS.quizQuotes);
    const quote = await quotes.findOne({ id: String(id ?? ''), ...LIVE });
    if (!quote) throw new QuizError(404, 'Fant ikke sitatet.');
    // A quote from the code's list is only hidden, or the next start would add it back.
    if (quote.seedKey) await quotes.updateOne({ id: quote.id }, { $set: { deleted: true } });
    else await quotes.deleteOne({ id: quote.id });
    return { ok: true };
  }

  /** Adds each quote from the code's list once (by key); returns how many were new. */
  async function seedQuotes(list) {
    const quotes = await collection(COLLECTIONS.quizQuotes);
    let added = 0;
    for (const { key, text, author } of list) {
      if (!key || !text || !author) continue;
      const result = await quotes.updateOne(
        { seedKey: key },
        { $setOnInsert: { id: randomUUID(), seedKey: key, text, author, createdAt: now(), createdBy: { uid: 0, name: 'Quiz-lista' } } },
        { upsert: true },
      );
      if (result.upsertedCount) added += 1;
    }
    return added;
  }

  // ── Live game ─────────────────────────────────────────────────────────────

  async function startGame(user, body = {}) {
    requireAdmin(user);
    if (game && game.phase !== 'finished' && !body.replace) {
      throw new QuizError(409, 'En quiz er allerede i gang.');
    }
    // count 'all' = every playable quote, in random order.
    const count = body.count === 'all'
      ? Infinity
      : Math.min(QUESTION_COUNT_MAX, Math.max(1, Math.round(Number(body.count) || QUESTION_COUNT_DEFAULT)));
    const durationMs = Math.min(QUESTION_MS_MAX, Math.max(QUESTION_MS_MIN, Math.round(Number(body.seconds) * 1000) || QUESTION_MS_DEFAULT));
    const { people, quotes, resolve } = await loadContext();
    const peopleByUid = new Map(people.map((p) => [p.uid, p]));
    const acceptedByUid = new Map(people.map((p) => [p.uid, acceptedAnswers(p, quotes, resolve)]));
    // 'quiz' = only the quiz's own quotes, 'overheard' = only Overhørt, anything else = both.
    const source = body.source === 'quiz' || body.source === 'overheard' ? body.source : 'all';
    // 'joined' = only quotes from people who join this game; anything else = every quote,
    // also from people without a user here (their answer is the name on the quote).
    const who = body.who === 'joined' ? 'joined' : 'all';

    const candidates = [];
    for (const quote of quotes) {
      if (source !== 'all' && quote.source !== source) continue;
      const resolved = resolve(quote.author);
      if (resolved.source === 'ignored') continue;
      if (resolved.uid !== null) {
        const person = peopleByUid.get(resolved.uid);
        candidates.push({ quote, uid: person.uid, name: person.name, accepted: acceptedByUid.get(person.uid) });
      } else if (who === 'all') {
        candidates.push({ quote, uid: null, name: quote.author.replace(/\s+/g, ' ').trim(), accepted: new Set([resolved.authorKey]) });
      }
    }
    if (candidates.length === 0) {
      throw new QuizError(400, who === 'joined'
        ? 'Ingen sitater i dette utvalget er koblet til en person ennå. Se oppsettet.'
        : 'Ingen sitater i dette utvalget.');
    }

    // Someone else's name never counts as a typo of the right one.
    const everyKey = new Set();
    for (const accepted of acceptedByUid.values()) for (const k of accepted) everyKey.add(k);
    for (const c of candidates) for (const k of c.accepted) everyKey.add(k);
    const pool = shuffle(candidates, random).map((c) => ({
      quoteId: c.quote.id,
      text: c.quote.text,
      author: c.quote.author,
      uid: c.uid,
      name: c.name,
      accepted: c.accepted,
      others: new Set([...everyKey].filter((k) => !c.accepted.has(k))),
    }));

    stopTimer();
    game = {
      id: randomUUID(),
      phase: 'lobby',
      hostUid: user.uid,
      durationMs,
      who,
      count,
      pool,
      // Picked when the host starts, so 'joined' knows who is playing.
      questions: who === 'joined' ? [] : pool.slice(0, count),
      index: -1,
      startedAt: null,
      endsAt: null,
      players: new Map(),
      updatedAt: now(),
    };
    changed();
    return viewFor(user);
  }

  function newPlayer(user) {
    return { uid: user.uid, name: user.name, avatarUpdatedAt: Number(user.avatarUpdatedAt) || 0, score: 0, answers: new Map() };
  }

  function requireGame() {
    if (!game) throw new QuizError(404, 'Ingen quiz er i gang.');
    return game;
  }

  /** The host's "Neste" button: lobby → question → reveal → leaderboard → question … → finished. */
  function next(user) {
    requireAdmin(user);
    const g = requireGame();
    switch (g.phase) {
      case 'lobby':
        if (g.who === 'joined') {
          const questions = lobbyQuestions(g);
          if (questions.length === 0) throw new QuizError(409, 'Ingen av de som er med har sitater ennå.');
          g.questions = questions;
        }
        openQuestion(0);
        break;
      case 'leaderboard':
        openQuestion(g.index + 1);
        break;
      case 'question':
        closeQuestion();
        break;
      case 'reveal':
        if (g.index >= g.questions.length - 1) setPhase('finished');
        else setPhase('leaderboard');
        break;
      default:
        throw new QuizError(409, 'Quizen er ferdig.');
    }
    return viewFor(user);
  }

  /** The questions a 'joined' game would get with the players in the lobby right now. */
  function lobbyQuestions(g) {
    return g.pool.filter((q) => g.players.has(q.uid)).slice(0, g.count);
  }

  function endGame(user) {
    requireAdmin(user);
    stopTimer();
    game = null;
    changed();
    return { ok: true };
  }

  function join(user) {
    const g = requireGame();
    if (g.phase === 'finished') throw new QuizError(409, 'Quizen er ferdig.');
    if (!g.players.has(user.uid)) {
      g.players.set(user.uid, newPlayer(user));
      changed();
    }
    return viewFor(user);
  }

  function answer(user, body) {
    const g = requireGame();
    if (g.phase !== 'question') throw new QuizError(409, 'Det er ikke noe spørsmål å svare på nå.');
    const text = cleanText(body?.answer, ANSWER_MAX, 'Svaret');
    if (!g.players.has(user.uid)) g.players.set(user.uid, newPlayer(user));
    const player = g.players.get(user.uid);
    if (player.answers.has(g.index)) throw new QuizError(409, 'Du har allerede svart.');
    const at = now();
    if (at > g.endsAt) throw new QuizError(409, 'Tiden er ute.');
    const question = g.questions[g.index];
    const correct = isCorrectAnswer(text, question.accepted, question.others);
    const points = pointsFor(correct, at - g.startedAt, g.durationMs);
    player.answers.set(g.index, { text, correct, points, ms: at - g.startedAt });
    player.score += points;
    const everyone = [...g.players.values()].every((p) => p.answers.has(g.index));
    if (everyone) closeQuestion();
    else changed();
    return viewFor(user);
  }

  function openQuestion(index) {
    const g = game;
    if (index >= g.questions.length) {
      setPhase('finished');
      return;
    }
    g.index = index;
    g.phase = 'question';
    g.startedAt = now();
    g.endsAt = g.startedAt + g.durationMs;
    stopTimer();
    const gameId = g.id;
    timer = schedule(() => {
      timer = null;
      if (game?.id === gameId && game.phase === 'question' && game.index === index) closeQuestion();
    }, g.durationMs);
    changed();
  }

  function closeQuestion() {
    stopTimer();
    setPhase('reveal');
  }

  function setPhase(phase) {
    game.phase = phase;
    changed();
  }

  function stopTimer() {
    if (timer) cancel(timer);
    timer = null;
  }

  function leaderboard(g) {
    const rows = [...g.players.values()]
      .map((p) => ({
        uid: p.uid,
        name: p.name,
        avatarUpdatedAt: p.avatarUpdatedAt,
        score: p.score,
        lastPoints: g.index >= 0 ? (p.answers.get(g.index)?.points ?? 0) : 0,
        correctCount: [...p.answers.values()].filter((a) => a.correct).length,
      }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'nb'));
    let rank = 0;
    rows.forEach((row, i) => {
      if (i === 0 || row.score !== rows[i - 1].score) rank = i + 1;
      row.rank = rank;
    });
    return rows;
  }

  /**
   * What `user` may see. Who said the quote stays on the server until the reveal;
   * everyone gets the same picture plus their own answer and rank.
   */
  function viewFor(user) {
    const g = game;
    const base = { serverNow: now(), isAdmin: Boolean(user?.isAdmin) };
    if (!g) return { ...base, game: null };
    const question = g.index >= 0 ? g.questions[g.index] : null;
    const revealed = g.phase === 'reveal' || g.phase === 'leaderboard' || g.phase === 'finished';
    const players = [...g.players.values()];
    const board = leaderboard(g);
    const meRow = board.find((row) => row.uid === user?.uid) ?? null;
    const meAnswer = question ? g.players.get(user?.uid)?.answers.get(g.index) ?? null : null;
    return {
      ...base,
      game: {
        id: g.id,
        phase: g.phase,
        index: g.index,
        total: g.phase === 'lobby' && g.who === 'joined' ? lobbyQuestions(g).length : g.questions.length,
        who: g.who,
        durationMs: g.durationMs,
        startedAt: g.phase === 'question' ? g.startedAt : null,
        endsAt: g.phase === 'question' ? g.endsAt : null,
        playerCount: players.length,
        players: players.map((p) => ({ uid: p.uid, name: p.name, avatarUpdatedAt: p.avatarUpdatedAt })),
        answeredCount: question ? players.filter((p) => p.answers.has(g.index)).length : 0,
        answeredUids: question ? players.filter((p) => p.answers.has(g.index)).map((p) => p.uid) : [],
        question: question && g.phase !== 'lobby'
          ? {
            text: question.text,
            ...(revealed ? {
              uid: question.uid,
              name: question.name,
              author: question.author,
              answers: players
                .filter((p) => p.answers.has(g.index))
                .map((p) => ({ uid: p.uid, name: p.name, ...pick(p.answers.get(g.index), ['text', 'correct', 'points', 'ms']) }))
                .sort((a, b) => Number(b.correct) - Number(a.correct) || a.ms - b.ms),
            } : {}),
          }
          : null,
        leaderboard: board,
        me: {
          joined: g.players.has(user?.uid),
          score: meRow?.score ?? 0,
          rank: meRow?.rank ?? null,
          answer: meAnswer
            ? { text: meAnswer.text, ...(revealed ? { correct: meAnswer.correct, points: meAnswer.points } : {}) }
            : null,
        },
      },
    };
  }

  // ── Live updates ──────────────────────────────────────────────────────────

  function changed() {
    if (game) game.updatedAt = now();
    for (const listener of listeners) {
      try { listener(); } catch (error) { log.error?.('[Quiz] listener failed', error); }
    }
  }

  /** Calls `fn` on every change; returns the unsubscribe. */
  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return {
    getSetup,
    setAlias,
    setAnswers,
    addQuizQuote,
    updateQuizQuote,
    deleteQuizQuote,
    seedQuotes,
    startGame,
    next,
    endGame,
    join,
    answer,
    viewFor,
    subscribe,
  };
}

function pick(source, keys) {
  const result = {};
  for (const key of keys) if (source && key in source) result[key] = source[key];
  return result;
}

// ── Routes ──────────────────────────────────────────────────────────────────

function handle(fn) {
  return async (req, res) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) res.json(result ?? { ok: true });
    } catch (error) {
      if (error instanceof QuizError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      console.error('[Quiz]', error);
      res.status(500).json({ error: 'Noe gikk galt. Prøv igjen.' });
    }
  };
}

/**
 * The live stream, for EventSource (which can't send headers): authorised by ?token=.
 * Register before the auth middleware. Sends the caller's view on connect and on every change.
 */
export function registerQuizEventRoutes(router, service, { resolveUser }) {
  router.get('/quiz/events', async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Missing token.' });
      return;
    }
    let user;
    try {
      user = await resolveUser(token);
    } catch {
      res.status(401).json({ error: 'Invalid token.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.socket?.setNoDelay(true);
    res.flushHeaders();

    const send = () => {
      try { res.write(`data: ${JSON.stringify(service.viewFor(user))}\n\n`); } catch { cleanup(); }
    };
    const unsubscribe = service.subscribe(send);
    const heartbeat = setInterval(() => {
      try { res.write(':heartbeat\n\n'); } catch { cleanup(); }
    }, 25000);
    function cleanup() {
      clearInterval(heartbeat);
      unsubscribe();
    }
    req.on('close', cleanup);
    send();
  });
}

export function registerQuizRoutes(router, service) {
  router.get('/quiz/state', handle((req) => service.viewFor(req.currentUser)));
  router.post('/quiz/join', handle((req) => service.join(req.currentUser)));
  router.post('/quiz/answer', handle((req) => service.answer(req.currentUser, req.body)));
  router.post('/quiz/game', handle((req) => service.startGame(req.currentUser, req.body ?? {})));
  router.post('/quiz/game/next', handle((req) => service.next(req.currentUser)));
  router.delete('/quiz/game', handle((req) => service.endGame(req.currentUser)));
  router.get('/quiz/setup', handle((req) => service.getSetup(req.currentUser)));
  router.put('/quiz/aliases', handle((req) => service.setAlias(req.currentUser, req.body)));
  router.put('/quiz/people/:uid/answers', handle((req) => service.setAnswers(req.currentUser, Number(req.params.uid), req.body)));
  router.post('/quiz/quotes', handle((req) => service.addQuizQuote(req.currentUser, req.body)));
  router.put('/quiz/quotes/:id', handle((req) => service.updateQuizQuote(req.currentUser, req.params.id, req.body)));
  router.delete('/quiz/quotes/:id', handle((req) => service.deleteQuizQuote(req.currentUser, req.params.id)));
}
