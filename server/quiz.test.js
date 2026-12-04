import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { COLLECTIONS } from './mongo.js';
import { QuizError, createQuizService, defaultAnswers, isCorrectAnswer, normalizeAnswer, pointsFor, typoDistance } from './quiz.js';

test('answers match regardless of case and whitespace', () => {
  assert.equal(normalizeAnswer('  Big   JENS '), 'big jens');
  assert.equal(normalizeAnswer('Øyvind\tÅsen'), 'øyvind åsen');
  assert.deepEqual(defaultAnswers({ name: 'Kari N', fullName: 'Karianne Nordmann' }), ['Kari N', 'Karianne Nordmann', 'Karianne']);
  assert.deepEqual(defaultAnswers({ name: 'Ola' }), ['Ola']);
});

test('small typos still count, but never someone else\'s name', () => {
  assert.equal(typoDistance('mikkel', 'mikel'), 1);
  assert.equal(typoDistance('mikkel', 'mkikel'), 1);
  const mikkel = new Set(['mikkel', 'mikkel hansen']);
  const others = new Set(['mikael', 'ola', 'emil']);
  for (const answer of ['Mikkel', '  MIKKEL ', 'Mikkell', 'Mkikel', 'mikkel hanssen']) assert.ok(isCorrectAnswer(answer, mikkel, others), answer);
  // "Mikel" is one typo from both Mikkel and Mikael, so it only counts when there's no Mikael.
  assert.ok(!isCorrectAnswer('Mikel', mikkel, others));
  for (const answer of ['Mikel', 'MIkel']) assert.ok(isCorrectAnswer(answer, mikkel, new Set(['ola', 'emil'])), answer);
  for (const answer of ['Mikael', 'Mika', 'Ola', 'Mikkelsen', '']) assert.ok(!isCorrectAnswer(answer, mikkel, others), answer);
  // Short names must be exact.
  assert.ok(isCorrectAnswer('ola', new Set(['ola']), new Set()));
  assert.ok(!isCorrectAnswer('ole', new Set(['ola']), new Set()));
  // Equally close to both people: not accepted.
  assert.ok(!isCorrectAnswer('emi', new Set(['emil']), new Set(['emir'])));
});

test('correct answers score 1000 down to 500 with time; wrong answers 0', () => {
  assert.equal(pointsFor(true, 0, 20_000), 1000);
  assert.equal(pointsFor(true, 10_000, 20_000), 750);
  assert.equal(pointsFor(true, 20_000, 20_000), 500);
  assert.equal(pointsFor(true, 99_000, 20_000), 500);
  assert.equal(pointsFor(false, 0, 20_000), 0);
});

async function setup(t) {
  const memory = await MongoMemoryServer.create();
  const mongo = await MongoClient.connect(memory.getUri());
  t.after(async () => { await mongo.close(); await memory.stop(); });
  const db = mongo.db('quiz');
  await db.collection(COLLECTIONS.users).insertMany([
    { uid: 1, name: 'Admin', isAdmin: true },
    { uid: 2, name: 'Jens', fullName: 'Jens Mjåhle' },
    { uid: 3, name: 'Kari' },
    { uid: 4, name: 'Ola' },
  ]);
  await db.collection(COLLECTIONS.overheard).insertMany([
    { id: 'q1', text: 'Det er ikke fyll, det er kultur', author: 'jens', createdAt: 1 },
    { id: 'q2', text: 'Hvem tok osten?', author: 'Storebror', createdAt: 2 },
    { id: 'q3', text: 'Noen sa noe', author: 'Ukjent', createdAt: 3 },
  ]);
  let clock = 1_000_000;
  const timers = [];
  const service = createQuizService({
    getDatabase: async () => db,
    now: () => clock,
    random: () => 0,
    schedule: (fn, ms) => { const timer = { fn, at: clock + ms }; timers.push(timer); return timer; },
    cancel: (timer) => { timer.cancelled = true; },
    log: { error() {} },
  });
  const tick = (ms) => {
    clock += ms;
    for (const timer of timers) if (!timer.cancelled && !timer.done && timer.at <= clock) { timer.done = true; timer.fn(); }
  };
  return { db, service, tick };
}

const admin = { uid: 1, name: 'Admin', isAdmin: true };
const jens = { uid: 2, name: 'Jens' };
const kari = { uid: 3, name: 'Kari' };
const ola = { uid: 4, name: 'Ola' };

test('setup maps authors automatically, by alias, or leaves them out', async (t) => {
  const { db, service } = await setup(t);
  await assert.rejects(service.getSetup(kari), (e) => e instanceof QuizError && e.status === 403);

  let data = await service.getSetup(admin);
  const byKey = Object.fromEntries(data.authors.map((a) => [a.authorKey, a]));
  assert.equal(byKey.jens.source, 'auto');
  assert.equal(byKey.jens.uid, 2);
  assert.equal(byKey.storebror.source, 'none');
  assert.equal(data.playable, 1);

  await service.setAlias(admin, { author: '  STOREBROR ', uid: 4 });
  await service.setAlias(admin, { author: 'Ukjent', uid: null });
  data = await service.getSetup(admin);
  const after = Object.fromEntries(data.authors.map((a) => [a.authorKey, a]));
  assert.equal(after.storebror.source, 'alias');
  assert.equal(after.storebror.uid, 4);
  assert.equal(after.ukjent.source, 'ignored');
  assert.equal(data.playable, 2);

  // Back to automatic.
  await service.setAlias(admin, { author: 'storebror' });
  assert.equal((await service.getSetup(admin)).playable, 1);

  // Custom accepted answers replace the names; an empty list restores them.
  const saved = await service.setAnswers(admin, 3, { answers: ['Kari', ' kari ', 'Kæsj'] });
  assert.deepEqual(saved.answers, ['Kari', 'Kæsj']);
  assert.equal((await service.getSetup(admin)).people.find((p) => p.uid === 3).custom, true);
  const reset = await service.setAnswers(admin, 3, { answers: [] });
  assert.deepEqual(reset.answers, ['Kari']);
  assert.equal(await db.collection(COLLECTIONS.quizPeople).countDocuments(), 0);
});

test('quiz-only quotes stay out of Overhørt', async (t) => {
  const { db, service } = await setup(t);
  await assert.rejects(service.addQuizQuote(kari, { text: 'x', author: 'y' }), /admin/);
  const quote = await service.addQuizQuote(admin, { text: 'Hemmelig sitat', author: 'Kari' });
  assert.equal(await db.collection(COLLECTIONS.overheard).countDocuments(), 3);
  const data = await service.getSetup(admin);
  assert.equal(data.quizQuotes.length, 1);
  assert.equal(data.quizQuotes[0].uid, 3);
  assert.equal(data.playable, 2);
  await assert.rejects(service.updateQuizQuote(kari, quote.id, { text: 'x', author: 'y' }), /admin/);
  const edited = await service.updateQuizQuote(admin, quote.id, { text: ' Nytt sitat ', author: 'Ola' });
  assert.equal(edited.text, 'Nytt sitat');
  assert.equal((await service.getSetup(admin)).quizQuotes[0].uid, 4);
  await service.deleteQuizQuote(admin, quote.id);
  assert.equal((await service.getSetup(admin)).quizQuotes.length, 0);
  await assert.rejects(service.updateQuizQuote(admin, quote.id, { text: 'x', author: 'y' }), /Fant ikke/);
});

test('a game runs from lobby through questions to the podium, hiding the answer until the reveal', async (t) => {
  const { service, tick } = await setup(t);
  await service.setAlias(admin, { author: 'Storebror', uid: 4 });
  await service.setAlias(admin, { author: 'Ukjent', uid: null });
  await assert.rejects(service.startGame(kari, {}), /admin/);
  const started = await service.startGame(admin, { count: 5, seconds: 10 });
  assert.equal(started.game.phase, 'lobby');
  assert.equal(started.game.total, 2); // only two quotes can be played
  await assert.rejects(service.startGame(admin, {}), (e) => e.status === 409);

  service.join(jens);
  service.join(kari);
  service.join(ola);
  assert.equal(service.viewFor(kari).game.playerCount, 3);

  // Question 1: the author must not leak to players.
  let view = service.next(admin);
  assert.equal(view.game.phase, 'question');
  const json = JSON.stringify(service.viewFor(kari));
  assert.ok(!/Storebror|"uid":2,"name":"Jens","author"/.test(json));
  assert.equal(service.viewFor(kari).game.question.name, undefined);
  assert.equal(service.viewFor(kari).game.question.author, undefined);

  // With random() = 0 the shuffle puts q2 (Storebror → Ola) first.
  const first = service.viewFor(admin).game.question.text;
  assert.equal(first, 'Hvem tok osten?');

  tick(2_000);
  view = service.answer(kari, { answer: '  storebror ' }); // the alias counts as an answer
  assert.equal(view.game.me.answer.text, '  storebror '.trim());
  assert.equal(view.game.me.answer.correct, undefined); // not until the reveal
  await assert.throws(() => service.answer(kari, { answer: 'Ola' }), /allerede/);
  tick(3_000);
  service.answer(ola, { answer: 'jens' });
  assert.equal(service.viewFor(admin).game.answeredCount, 2);
  tick(5_000); // time runs out before Jens answers
  view = service.viewFor(kari);
  assert.equal(view.game.phase, 'reveal');
  assert.equal(view.game.question.name, 'Ola');
  assert.equal(view.game.question.author, 'Storebror');
  assert.equal(view.game.me.answer.correct, true);
  assert.equal(view.game.me.answer.points, 900);
  assert.throws(() => service.answer(jens, { answer: 'Ola' }), /ikke noe spørsmål/);

  view = service.next(admin);
  assert.equal(view.game.phase, 'leaderboard');
  assert.deepEqual(view.game.leaderboard.map((r) => [r.name, r.score, r.rank]), [['Kari', 900, 1], ['Jens', 0, 2], ['Ola', 0, 2]]);

  // Question 2 closes as soon as everyone has answered.
  service.next(admin);
  service.answer(jens, { answer: 'JENS   MJÅHLE' });
  service.answer(kari, { answer: 'Ola' });
  service.answer(ola, { answer: 'Jens' });
  view = service.viewFor(jens);
  assert.equal(view.game.phase, 'reveal');
  assert.equal(view.game.me.answer.points, 1000);
  assert.equal(view.game.question.answers.length, 3);

  view = service.next(admin);
  assert.equal(view.game.phase, 'finished');
  assert.deepEqual(view.game.leaderboard.map((r) => [r.name, r.score]), [['Jens', 1000], ['Ola', 1000], ['Kari', 900]]);
  assert.throws(() => service.next(admin), /ferdig/);

  // A finished game can be replaced without asking.
  const again = await service.startGame(admin, {});
  assert.equal(again.game.phase, 'lobby');
  service.endGame(admin);
  assert.equal(service.viewFor(kari).game, null);
});

test('listeners hear every change', async (t) => {
  const { service } = await setup(t);
  let calls = 0;
  const unsubscribe = service.subscribe(() => { calls += 1; });
  await service.startGame(admin, {});
  service.join(kari);
  service.join(kari); // already in: no change
  unsubscribe();
  service.join(ola);
  assert.equal(calls, 2);
});

test('quotes from the code\'s list are added once and stay deleted', async (t) => {
  const { db, service } = await setup(t);
  const list = [{ key: 'a', text: 'Ikke dytt!', author: 'Kari' }];
  assert.equal(await service.seedQuotes(list), 1);
  assert.equal(await service.seedQuotes(list), 0);
  let data = await service.getSetup(admin);
  assert.equal(data.quizQuotes.length, 1);
  assert.equal(data.quizQuotes[0].uid, 3);
  // An edit survives the next start.
  await service.updateQuizQuote(admin, data.quizQuotes[0].id, { text: 'Ikke dytt for faen!', author: 'Kari' });
  assert.equal(await service.seedQuotes(list), 0);
  assert.equal((await service.getSetup(admin)).quizQuotes[0].text, 'Ikke dytt for faen!');
  await service.deleteQuizQuote(admin, data.quizQuotes[0].id);
  assert.equal(await service.seedQuotes(list), 0);
  data = await service.getSetup(admin);
  assert.equal(data.quizQuotes.length, 0);
  assert.equal(data.total, 3);
  assert.equal(await db.collection(COLLECTIONS.overheard).countDocuments(), 3);
});

test('the host can play only the quiz\'s own quotes or only Overhørt', async (t) => {
  const { service } = await setup(t);
  await service.addQuizQuote(admin, { text: 'Bare i quizen', author: 'Kari' });
  let view = await service.startGame(admin, { source: 'quiz' });
  assert.equal(view.game.total, 1);
  service.next(admin);
  assert.equal(service.viewFor(admin).game.question.text, 'Bare i quizen');
  view = await service.startGame(admin, { source: 'overheard', replace: true });
  assert.equal(view.game.total, 3); // Overhørt has three quotes
  view = await service.startGame(admin, { replace: true });
  assert.equal(view.game.total, 4);
  view = await service.startGame(admin, { count: 'all', replace: true });
  assert.equal(view.game.total, 4);
  view = await service.startGame(admin, { count: 1, replace: true });
  assert.equal(view.game.total, 1);
});

test('a game can use only quotes from the people who joined', async (t) => {
  const { service } = await setup(t);
  await service.setAlias(admin, { author: 'Storebror', uid: 4 });
  let view = await service.startGame(admin, { who: 'joined', count: 'all' });
  assert.equal(view.game.total, 0);
  assert.throws(() => service.next(admin), /Ingen av de som er med/);
  service.join(ola);
  assert.equal(service.viewFor(admin).game.total, 1);
  service.join(jens);
  assert.equal(service.viewFor(admin).game.total, 2); // "Ukjent" has no user, so not here
  view = service.next(admin);
  assert.equal(view.game.phase, 'question');
  assert.equal(view.game.total, 2);
  service.join(kari); // joining late doesn't add questions
  assert.equal(service.viewFor(admin).game.total, 2);
});

test('with everyone, quotes from people without a user are answered by the name on the quote', async (t) => {
  const { db, service } = await setup(t);
  await db.collection(COLLECTIONS.overheard).deleteMany({ id: { $in: ['q1', 'q2'] } });
  await service.addQuizQuote(admin, { text: 'Ikke dytt for faen!', author: 'Mikkel' });
  await db.collection(COLLECTIONS.overheard).deleteMany({ id: 'q3' });
  let view = await service.startGame(admin, { who: 'all' });
  assert.equal(view.game.total, 1);
  service.join(kari);
  service.join(ola);
  service.next(admin);
  service.answer(kari, { answer: 'mikel' });
  service.answer(ola, { answer: 'Ola' });
  view = service.viewFor(kari);
  assert.equal(view.game.question.name, 'Mikkel');
  assert.equal(view.game.question.uid, null);
  assert.equal(view.game.me.answer.correct, true);
  assert.equal(service.viewFor(ola).game.me.answer.correct, false);
  // Left out on purpose stays out.
  await service.setAlias(admin, { author: 'Mikkel', uid: null });
  await assert.rejects(service.startGame(admin, { replace: true }), /Ingen sitater/);
});

test('no playable quotes means no game', async (t) => {
  const { db, service } = await setup(t);
  await db.collection(COLLECTIONS.overheard).deleteMany({});
  await assert.rejects(service.startGame(admin, {}), /Ingen sitater/);
});
