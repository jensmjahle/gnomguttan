import 'dotenv/config';
import express from 'express';
import { registerOlborsRoutes, registerOlborsPublicRoutes, ensureOlborsIndexes, olborsMediaDir, startOlborsMarketWorker, syncOlborsProfile, seedProfilesFromOlbors, EXCHANGES } from './olbors.js';
import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  HomeAssistantError,
  getHomeAssistantEntityState,
  getHomeAssistantEntityId,
  toggleHomeAssistantEntity,
} from './homeAssistant.js';
import { startCommunityEventReminderScheduler } from './communityEventReminders.js';
import { registerAlbumMediaRoutes, registerAlbumRoutes, startAlbumTempCleanup } from './albums.js';
import { startAlbumPhotoReminderScheduler, registerPhotoObligationRoutes } from './albumPhotoReminders.js';
import { buildRuntimeEnvJs } from './runtime.js';
import { COLLECTIONS, closeDatabase, ensureIndexes, getDatabase } from './mongo.js';
import { writeFeedItem, sanitizeFeedDocument, parseFeedTypes, queryFeedPage, queryActorFeedPage } from './feed.js';
import { createCommentService, feedItemThread, mergeLegacyComments, resolveMentions } from './comments.js';
import { createNotificationService, describeFeedItem } from './notifications.js';
import {
  normalizeCommunityEventComment,
  normalizeCommunityEventImageUrl,
  normalizeCommunityEventPerson,
  normalizeCommunityEventPoll,
  normalizeNumberList,
} from './communityEventNormalize.js';
import { createGitHubClient } from './github.js';
import { createPushService, registerPushNotificationRoutes, startVoceChatPushBridge } from './pushNotifications.js';
import { registerMatrixPushGateway } from './matrixPushGateway.js';
import { listValheimServers } from './valheim.js';
import { createMatrixInfoBot } from './matrixInfoBot.js';
import { matrixBotErrorCode } from './matrixBotTransport.js';
import { createAuthService, isSessionToken, publicUser, registerAuthRoutes, registerPublicAuthRoutes } from './auth.js';
import { createProfileService, profileEvents, registerAvatarRoutes, registerProfileRoutes } from './profiles.js';
import { createQuizService, registerQuizEventRoutes, registerQuizRoutes } from './quiz.js';
import { QUIZ_SEED_QUOTES } from './quizSeedQuotes.js';
import { createVoceChatMediaService, registerVoceChatMediaFileRoutes, registerVoceChatMediaRoutes } from './vocechatMedia.js';

const matrixInfoBot = createMatrixInfoBot({ getDatabase });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

const port = Number(process.env.PORT ?? 3001);
const vocechatHost = trimTrailingSlash(process.env.VOCECHAT_HOST ?? 'https://chat.gnomguttan.no');
const jellyfinHost = trimTrailingSlash(process.env.JELLYFIN_HOST ?? '');
const jellyfinToken = process.env.JELLYFIN_TOKEN?.trim() ?? '';
const botApiKey = process.env.VOCECHAT_BOT_API_KEY?.trim() ?? '';
const botTargetGroupId = process.env.VOCECHAT_BOT_TARGET_GROUP_ID?.trim() ?? '';
const githubWebhookSecret = process.env.GITHUB_WEBHOOK_SECRET?.trim() ?? '';
const githubToken = process.env.GITHUB_TOKEN?.trim() ?? '';
const githubRepo = process.env.GITHUB_REPO?.trim() ?? 'jensmjahle/gnomguttan';
const githubProjectNumber = process.env.GITHUB_PROJECT_NUMBER ? parseInt(process.env.GITHUB_PROJECT_NUMBER, 10) : null;
const isProduction = process.env.NODE_ENV === 'production';
const appPublicUrl = trimTrailingSlash(process.env.APP_PUBLIC_URL || 'https://gnomguttan.no');
// After this date VoceChat logins are no longer accepted or migrated (e.g. 2027-03-01).
const vocechatCutoff = parseCutoff(process.env.VOCECHAT_CUTOFF);
const githubClient = createGitHubClient({ token: githubToken, repo: githubRepo });
let stopCommunityEventReminderScheduler = () => {};
let stopAlbumPhotoReminderScheduler = () => {};
let stopAlbumTempCleanup = () => {};
let stopVoceChatPushBridge = () => {};
let stopOlborsMarketWorker = () => {};

const app = express();
app.disable('x-powered-by');
// Behind the reverse proxy, req.ip should be the visitor's address (used for login rate limits).
// By default only proxies on private networks (e.g. the Docker network) are trusted.
app.set('trust proxy', process.env.TRUST_PROXY?.trim() || 'loopback, linklocal, uniquelocal');

const meowClients = new Set();
// SSE response -> uid, so comment bumps can be pushed to the users they concern.
const feedClients = new Map();

const pushService = createPushService({ getDatabase });
const notificationService = createNotificationService({ getDatabase, sendFeedEventToUsers, sendPush: pushService.sendToUsers });
// Where GnomChat tells the Matrix homeserver to send chat push (see matrixPushGateway.js).
const matrixPushGatewayUrl = trimTrailingSlash(process.env.MATRIX_PUSH_GATEWAY_URL || `${appPublicUrl}/_matrix/push/v1/notify`);

const commentService = createCommentService({
  getDatabase,
  normalizeComment: normalizeCommunityEventComment,
  normalizePerson: normalizeCommunityEventPerson,
  normalizePoll: normalizeCommunityEventPoll,
  sanitizeEventDocument,
  canUserViewCommunityEvent,
  queueMatrixEventChange,
  broadcastFeedEvent,
  sendFeedEventToUsers,
  notify: notificationService.notify,
  removeNotificationsForComments: notificationService.removeForComments,
  botApiKey,
  vocechatHost,
  publicUrl: appPublicUrl,
});

const authService = createAuthService({ getDatabase, vocechatHost, vocechatCutoff, publicUrl: appPublicUrl });
const vocechatMedia = createVoceChatMediaService({ getDatabase, vocechatHost, isLegacyActive: authService.vocechatLegacyActive });
const profileService = createProfileService({
  getDatabase,
  vocechatHost,
  syncOlbors: async (uid) => syncOlborsProfile(await getDatabase(), uid),
});
const quizService = createQuizService({ getDatabase });

// Legacy VoceChat tokens, cached briefly so each request doesn't call VoceChat.
const authCache = new Map();
const AUTH_CACHE_TTL_MS = 60_000;
const INFO_MESSAGE = 'Det er opprettet et arrangement som du m\u00e5 inn og svare p\u00e5 gnomguttan.no.';

function buildEventAnnouncementMessage(event) {
  const title = typeof event?.title === 'string' && event.title.trim() ? event.title.trim() : 'Et arrangement';
  return `${title} ble opprettet på gnomguttan.no. GÅ INN og SVAR om du KOMMER!`;
}

app.get('/env.js', (_req, res) => {
  res.status(200);
  res.setHeader('Content-Type', 'application/javascript');
  res.setHeader('Cache-Control', 'no-store');
  res.end(buildRuntimeEnvJs());
});

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/_matrix/push/v1/notify', express.json({ limit: '256kb' }));
registerMatrixPushGateway(app, { getDatabase, sendToTokens: pushService.sendToTokens });

app.use('/bot', async (req, res) => {
  if (!botApiKey) {
    res.status(503).json({ error: 'Bot proxy is not configured.' });
    return;
  }

  try {
    const target = new URL(req.originalUrl.replace(/^\/bot/, '/api/bot'), vocechatHost);
    await proxyRequest(req, res, target, {
      'X-API-Key': botApiKey,
    });
  } catch (error) {
    console.error('[Proxy] Bot request failed', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Bot proxy request failed.' });
    }
  }
});

app.use('/jellyfin', async (req, res) => {
  if (!jellyfinHost) {
    res.status(503).json({ error: 'Jellyfin proxy is not configured.' });
    return;
  }

  try {
    const target = new URL(req.originalUrl.replace(/^\/jellyfin/, '') || '/', jellyfinHost);
    await proxyRequest(req, res, target, {
      'X-Emby-Token': jellyfinToken,
    });
  } catch (error) {
    console.error('[Proxy] Jellyfin request failed', error);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Jellyfin proxy request failed.' });
    }
  }
});

const appApi = express.Router();
appApi.get('/health', (_req, res) => {
  res.json({ ok: true });
});

// SSE subscription — before authMiddleware because EventSource can't send custom headers.
// Token is passed as a query parameter instead.
appApi.get('/meow/events', async (req, res) => {
  const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';

  if (!token) {
    console.error(`[Meow] Unauthorized SSE connection attempt from ${ip} — missing token`);
    res.status(401).json({ error: 'Missing token.' });
    return;
  }

  let user;
  try {
    user = await resolveCurrentUser(token);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      console.error(`[Meow] Unauthorized SSE connection attempt from ${ip} — invalid token`);
      res.status(401).json({ error: 'Invalid token.' });
      return;
    }
    console.error(`[Meow] Auth unavailable during SSE connect from ${ip}`, error);
    res.status(503).json({ error: 'Auth unavailable.' });
    return;
  }

  console.log(`[Meow] ${user.name} connected (${meowClients.size + 1} listeners)`);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.socket?.setNoDelay(true);
  res.flushHeaders();

  meowClients.add(res);

  const heartbeat = setInterval(() => {
    try { res.write(':heartbeat\n\n'); } catch { cleanup(); }
  }, 25000);

  function cleanup() {
    clearInterval(heartbeat);
    meowClients.delete(res);
    console.log(`[Meow] ${user.name} disconnected (${meowClients.size} listeners)`);
  }

  req.on('close', cleanup);
});

// Feed SSE — before authMiddleware; token passed as query param (EventSource can't send headers)
appApi.get('/feed/events', async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';

  if (!token) {
    res.status(401).json({ error: 'Missing token.' });
    return;
  }

  let user;
  try {
    user = await resolveCurrentUser(token);
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      res.status(401).json({ error: 'Invalid token.' });
      return;
    }
    res.status(503).json({ error: 'Auth unavailable.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.socket?.setNoDelay(true);
  res.flushHeaders();

  feedClients.set(res, user.uid);

  const heartbeat = setInterval(() => {
    try { res.write(':heartbeat\n\n'); } catch { cleanup(); }
  }, 25000);

  function cleanup() {
    clearInterval(heartbeat);
    feedClients.delete(res);
  }

  req.on('close', cleanup);
});

// GitHub webhook — raw body needed for HMAC verification, no auth required
appApi.post('/webhooks/github', express.raw({ type: '*/*', limit: '1mb' }), handleGithubWebhook);

// Image serving — before authMiddleware; <img> tags can't send custom headers,
// so the VoceChat token is passed as ?token= (same pattern as the SSE feed).
function serveStoredImage(collectionName, cacheControl) {
  return async (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Missing token.' });
      return;
    }
    try {
      await resolveCurrentUser(token);
    } catch (error) {
      if (error instanceof UnauthorizedError) {
        res.status(401).json({ error: 'Invalid token.' });
        return;
      }
      res.status(503).json({ error: 'Auth unavailable.' });
      return;
    }

    let objectId;
    try {
      objectId = new ObjectId(req.params.id);
    } catch {
      res.status(400).json({ error: 'Invalid image ID.' });
      return;
    }
    const db = await getDatabase();
    const doc = await db.collection(collectionName).findOne({ _id: objectId });
    if (!doc) {
      res.status(404).json({ error: 'Image not found.' });
      return;
    }
    // Normalise to a Uint8Array first: real MongoDB returns a BSON Binary whose
    // .buffer is already correctly sized; mongodb-memory-server returns the raw
    // Buffer directly.  Either way, use byteOffset+byteLength so we never send
    // the full underlying ArrayBuffer pool.
    const raw = Buffer.isBuffer(doc.data) ? doc.data : doc.data.buffer;
    const imageData = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    res.setHeader('Content-Type', doc.mimeType || 'image/jpeg');
    res.setHeader('Content-Length', imageData.byteLength);
    // private: token in URL means this must not be cached by proxies/CDNs
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(imageData);
  };
}

appApi.get('/statusrapport/image/:id', serveStoredImage(COLLECTIONS.statusrapportImages, 'private, max-age=3600'));
// Comment images never change once uploaded.
appApi.get('/comment-images/:id', serveStoredImage(COLLECTIONS.commentImages, 'private, max-age=31536000, immutable'));

// Album media streaming (file/thumbnail/zip) — before authMiddleware; <img>/<video>/
// <a download> can't send headers, so the VoceChat token is passed as ?token=.
registerAlbumMediaRoutes(appApi, { resolveUser: resolveCurrentUser });
registerVoceChatMediaFileRoutes(appApi, vocechatMedia, { resolveUser: resolveCurrentUser });
registerAvatarRoutes(appApi, profileService, { resolveUser: resolveCurrentUser, getDatabase, exchangesCollection: EXCHANGES });
registerQuizEventRoutes(appApi, quizService, { resolveUser: resolveCurrentUser });

// Image uploads have their own validation; exchange images have no size cap.
appApi.post('/olbors/:id/images', express.json({ limit: Infinity }));
appApi.use(express.json({ limit: '15mb' }));
registerPublicAuthRoutes(appApi, authService);
registerOlborsPublicRoutes(appApi, { getDatabase, resolveUser: resolveCurrentUser });
appApi.use(authMiddleware);
registerAuthRoutes(appApi, authService);
registerVoceChatMediaRoutes(appApi, vocechatMedia);
registerProfileRoutes(appApi, profileService);
registerQuizRoutes(appApi, quizService);
registerOlborsRoutes(appApi, { getDatabase });

appApi.get('/me', (req, res) => {
  res.json(req.currentUser);
});

registerPushNotificationRoutes(appApi, {
  getDatabase,
  vocechatHost,
  chatPushEnabled: Boolean(botApiKey),
  matrixPushGatewayUrl,
});

appApi.get('/feed', async (req, res) => {
  const limitRaw = parseInt(req.query.limit, 10);
  const limit = Math.min(Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20, 50);
  const before = typeof req.query.before === 'string' ? Number(req.query.before) : undefined;
  const uid = req.currentUser.uid;

  const db = await getDatabase();
  // ?actor=<uid>: only that person's posts, newest first (the mini feed on their profile).
  const actorUid = typeof req.query.actor === 'string' ? Number(req.query.actor) : NaN;
  const { items, hasMore } = Number.isInteger(actorUid)
    ? await queryActorFeedPage(db, { actorUid, before, limit, types: parseFeedTypes(req.query.types) })
    : await queryFeedPage(db, { uid, before, limit, types: parseFeedTypes(req.query.types) });
  res.json({
    items: await commentService.attachFeedExtras(db, items, uid),
    hasMore,
  });
});

// A single post, for direct links (/innlegg/:id).
appApi.get('/feed/:id', async (req, res) => {
  const db = await getDatabase();
  const item = await db.collection(COLLECTIONS.feed).findOne({ id: req.params.id });
  if (!item) {
    res.status(404).json({ error: 'Feed item not found.' });
    return;
  }

  const bump = await db.collection(COLLECTIONS.feedBumps).findOne({ uid: req.currentUser.uid, feedItemId: item.id });
  const [withExtras] = await commentService.attachFeedExtras(db, [sanitizeFeedDocument(item)], req.currentUser.uid);
  res.json({
    ...withExtras,
    ...(bump
      ? { bump: { at: bump.bumpedAt, reason: bump.reason, byUid: bump.byUid, byName: bump.byName, ...(bump.commentId ? { commentId: bump.commentId } : {}) } }
      : {}),
  });
});

appApi.post('/feed/:id/reactions', async (req, res) => {
  const { id } = req.params;
  const emoji = typeof req.body?.emoji === 'string' ? req.body.emoji.trim() : '';
  if (!emoji || emoji.length > 10) {
    res.status(400).json({ error: 'emoji is required.' });
    return;
  }

  const db = await getDatabase();
  const feedItem = await db.collection(COLLECTIONS.feed).findOne({ id });
  if (!feedItem) {
    res.status(404).json({ error: 'Feed item not found.' });
    return;
  }

  const filter = { feedItemId: id, uid: req.currentUser.uid, emoji };
  const { deletedCount } = await db.collection(COLLECTIONS.feedReactions).deleteOne(filter);

  if (deletedCount === 0) {
    try {
      await db.collection(COLLECTIONS.feedReactions).insertOne({
        ...filter,
        actorName: req.currentUser.name,
        createdAt: Date.now(),
      });
    } catch (err) {
      if (err?.code !== 11000) throw err;
      // E11000: concurrent request inserted first — reaction is present, proceed
    }
    void notifyPostReaction(db, feedItem, req.currentUser, emoji);
  }

  const reactions = await db.collection(COLLECTIONS.feedReactions)
    .find({ feedItemId: id })
    .project({ _id: 0, emoji: 1, uid: 1, actorName: 1 })
    .toArray();

  broadcastReactionUpdate(id, reactions);
  res.json({ reactions });
});

appApi.get('/users', async (_req, res) => {
  const db = await getDatabase();
  const users = await db
    .collection(COLLECTIONS.users)
    .find({ name: { $exists: true, $ne: '' } })
    .project({ uid: 1, name: 1, avatarUpdatedAt: 1, isAdmin: 1, bio: 1 })
    .sort({ name: 1, uid: 1 })
    .toArray();

  // Name, picture and bio are always public to members (they make up the hover card).
  res.json(users.map(({ uid, name, avatarUpdatedAt, isAdmin, bio }) => ({
    uid,
    name,
    avatarUpdatedAt,
    isAdmin,
    bio: bio ?? '',
  })));
});

// The events someone is going to, for their profile. Only events the viewer may see.
appApi.get('/profiles/:uid/events', async (req, res) => {
  const uid = Number(req.params.uid);
  if (!Number.isInteger(uid)) {
    res.status(400).json({ error: 'Ugyldig bruker.' });
    return;
  }
  const db = await getDatabase();
  const events = await db.collection(COLLECTIONS.events)
    .find({ $or: [{ 'responses.uid': uid }, { 'createdBy.uid': uid }, { 'coOrganizers.uid': uid }] })
    .toArray();
  const visible = events.map(sanitizeEventDocument).filter((event) => canUserViewCommunityEvent(event, req.currentUser));
  res.json(profileEvents(visible, uid));
});

appApi.get('/community-events', async (req, res) => {
  const includeDraftsRaw = typeof req.query.includeDrafts === 'string' ? req.query.includeDrafts.trim().toLowerCase() : '';
  const includeDrafts = includeDraftsRaw === '1' || includeDraftsRaw === 'true' || includeDraftsRaw === 'yes';

  const db = await getDatabase();
  const eventsCollection = db.collection(COLLECTIONS.events);
  const currentUser = req.currentUser ?? null;
  const publishedFilter = {
    $or: [
      { status: 'published' },
      { status: { $exists: false } },
    ],
  };
  const filter = includeDrafts
    ? currentUser?.isAdmin
      ? {}
      : currentUser
        ? {
            $or: [
              publishedFilter,
              { 'createdBy.uid': currentUser.uid },
              { 'coOrganizers.uid': currentUser.uid },
            ],
          }
        : publishedFilter
    : publishedFilter;

  const events = await eventsCollection
    .find(filter)
    .sort({ status: 1, startsAt: 1, updatedAt: -1, createdAt: -1 })
    .toArray();

  res.json(events.map(sanitizeEventDocument));
});

appApi.get('/community-events/:eventId', async (req, res) => {
  const db = await getDatabase();
  const eventsCollection = db.collection(COLLECTIONS.events);
  const existing = await eventsCollection.findOne({ id: req.params.eventId });
  const event = existing ? sanitizeEventDocument(existing) : null;

  if (!event || !canUserViewCommunityEvent(event, req.currentUser)) {
    res.status(404).json({ error: 'Event not found.' });
    return;
  }

  res.json(event);
});

appApi.post('/community-events', async (req, res) => {
  const db = await getDatabase();
  const currentUser = req.currentUser;
  const payload = req.body ?? {};
  const requestedStatus = normalizeCommunityEventStatus(payload.status, 'published');
  const eventId = typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : randomUUID();
  const existing = await db.collection(COLLECTIONS.events).findOne({ id: eventId });

  if (existing) {
    res.status(409).json({ error: 'Event already exists.' });
    return;
  }

  const event = buildCommunityEventRecord(
    null,
    {
      ...payload,
      id: eventId,
      status: requestedStatus,
    },
    currentUser,
    { defaultStatus: requestedStatus }
  );

  const validationError = validateCommunityEventRecord(event);
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }

  await db.collection(COLLECTIONS.events).insertOne(event);
  const cleanEvent = sanitizeEventDocument(event);
  await queueMatrixEventChange(null, cleanEvent, currentUser);

  if (cleanEvent.status === 'published') {
    void handleCommunityEventPublished(cleanEvent, currentUser).catch((error) => {
      console.error('[CommunityEvents] Failed to announce published event', error);
    });
  }

  res.status(201).json(cleanEvent);
});

appApi.put('/community-events/:eventId', async (req, res) => {
  const { eventId } = req.params;
  const db = await getDatabase();
  const eventsCollection = db.collection(COLLECTIONS.events);
  const existing = await eventsCollection.findOne({ id: eventId });
  const normalizedExisting = existing ? sanitizeEventDocument(existing) : null;

  if (normalizedExisting && !canUserEditCommunityEvent(normalizedExisting, req.currentUser)) {
    res.status(403).json({ error: 'Forbidden.' });
    return;
  }

  const currentUser = req.currentUser;
  const payload = req.body ?? {};
  const hasCommentsPayload = payload.comments !== undefined;
  const event = buildCommunityEventRecord(
    normalizedExisting,
    {
      ...payload,
      // Comments are written through /comment-threads; only legacy clients still send the array.
      ...(hasCommentsPayload
        ? { comments: mergeLegacyComments(normalizedExisting?.comments ?? [], payload.comments, normalizeCommunityEventPerson(currentUser, currentUser.name)) }
        : {}),
      id: eventId,
    },
    currentUser,
    { defaultStatus: normalizedExisting?.status ?? 'draft' }
  );

  const validationError = validateCommunityEventRecord(event);
  if (validationError) {
    res.status(400).json({ error: validationError });
    return;
  }

  if (existing) {
    // Leave comments alone unless they were sent, so concurrent comment writes aren't overwritten.
    // Guest additions are also written separately and must survive concurrent edits.
    const { guests: _guests, ...eventWithoutGuests } = event;
    const { comments: _comments, ...eventWithoutComments } = eventWithoutGuests;
    await eventsCollection.updateOne({ id: eventId }, { $set: hasCommentsPayload ? eventWithoutGuests : eventWithoutComments });
  } else {
    await eventsCollection.insertOne(event);
  }

  const cleanEvent = sanitizeEventDocument(event);
  await queueMatrixEventChange(normalizedExisting, cleanEvent, currentUser);
  if (hasCommentsPayload && normalizedExisting) {
    void commentService.syncLegacyEventComments(normalizedExisting, cleanEvent, currentUser).catch((error) => {
      console.error('[Comments] Failed to sync legacy event comments', error);
    });
  }
  if (cleanEvent.status === 'published' && normalizeCommunityEventStatus(normalizedExisting?.status, 'draft') !== 'published') {
    void handleCommunityEventPublished(cleanEvent, currentUser).catch((error) => {
      console.error('[CommunityEvents] Failed to announce published event', error);
    });
  }

  res.json(cleanEvent);
});

appApi.delete('/community-events/:eventId', async (req, res) => {
  const { eventId } = req.params;
  const db = await getDatabase();
  const eventsCollection = db.collection(COLLECTIONS.events);
  const existing = await eventsCollection.findOne({ id: eventId });
  const normalizedExisting = existing ? sanitizeEventDocument(existing) : null;

  if (!normalizedExisting) {
    res.status(404).json({ error: 'Event not found.' });
    return;
  }

  if (!canUserEditCommunityEvent(normalizedExisting, req.currentUser)) {
    res.status(403).json({ error: 'Forbidden.' });
    return;
  }

  await eventsCollection.deleteOne({ id: eventId });
  await queueMatrixEventChange(normalizedExisting, null, req.currentUser);
  await removeEventFromFeed(db, normalizedExisting).catch((error) => {
    console.error('[CommunityEvents] Failed to clean up after deleted event', error);
  });
  res.status(204).end();
});

/** A deleted event takes its feed posts with it, plus everything hanging off them. */
async function removeEventFromFeed(db, event) {
  const feedItems = await db.collection(COLLECTIONS.feed)
    .find({ type: 'community_event_created', 'payload.id': event.id })
    .project({ _id: 0, id: 1 })
    .toArray();
  const feedItemIds = feedItems.map((item) => item.id);

  await Promise.all([
    db.collection(COLLECTIONS.feed).deleteMany({ id: { $in: feedItemIds } }),
    db.collection(COLLECTIONS.feedReactions).deleteMany({ feedItemId: { $in: feedItemIds } }),
    db.collection(COLLECTIONS.feedBumps).deleteMany({ feedItemId: { $in: feedItemIds } }),
    db.collection(COLLECTIONS.feedMutes).deleteMany({ threadKind: 'event', threadId: event.id }),
    notificationService.removeForEvent(event.id, feedItemIds),
    commentService.deleteThreadImages(event.comments),
  ]);

  for (const feedItemId of feedItemIds) broadcastFeedEvent({ __type: 'feed_item_removed', feedItemId });
}

// Guests are separate from member RSVPs: they have no account or reminder obligations.
appApi.post('/community-events/:eventId/guests', async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 100) {
    res.status(400).json({ error: 'Navnet må være mellom 1 og 100 tegn.' });
    return;
  }
  const db = await getDatabase();
  const collection = db.collection(COLLECTIONS.events);
  const existing = await collection.findOne({ id: req.params.eventId });
  const event = existing ? sanitizeEventDocument(existing) : null;
  if (!event || event.status !== 'published' || !canUserViewCommunityEvent(event, req.currentUser)) {
    res.status(404).json({ error: 'Event not found.' });
    return;
  }
  const guest = { id: randomUUID(), name, addedBy: req.currentUser.uid, createdAt: Date.now() };
  // Push atomically so simultaneous additions cannot overwrite each other.
  const updated = await collection.findOneAndUpdate(
    { id: event.id, $or: [{ status: 'published' }, { status: { $exists: false } }] },
    { $push: { guests: guest }, $set: { updatedAt: Date.now() } },
    { returnDocument: 'after' },
  );
  if (!updated) {
    res.status(404).json({ error: 'Event not found.' });
    return;
  }
  res.status(201).json(sanitizeEventDocument(updated));
});

appApi.post('/community-events/:eventId/respond', async (req, res) => {
  const { eventId } = req.params;
  const payload = req.body ?? {};
  const status = typeof payload.status === 'string' ? payload.status.trim() : '';

  if (!['coming', 'maybe', 'cannot'].includes(status)) {
    res.status(400).json({ error: 'Invalid RSVP status.' });
    return;
  }

  const db = await getDatabase();
  const collection = db.collection(COLLECTIONS.events);
  const existing = await collection.findOne({ id: eventId });
  const event = existing ? sanitizeEventDocument(existing) : null;

  if (!event || !canUserViewCommunityEvent(event, req.currentUser) || event.status !== 'published') {
    res.status(404).json({ error: 'Event not found.' });
    return;
  }

  const remainingResponses = Array.isArray(existing.responses)
    ? existing.responses.filter((response) => response.uid !== req.currentUser.uid)
    : [];

  const updatedEvent = {
    ...existing,
    responses: [
      ...remainingResponses,
      {
        uid: req.currentUser.uid,
        name: req.currentUser.name,
        status,
        respondedAt: Date.now(),
      },
    ],
    updatedAt: Date.now(),
  };

  await collection.updateOne(
    { id: eventId },
    {
      $set: {
        responses: updatedEvent.responses,
        updatedAt: updatedEvent.updatedAt,
      },
    }
  );

  const cleanUpdatedEvent = sanitizeEventDocument(updatedEvent);
  await queueMatrixEventChange(event, cleanUpdatedEvent, req.currentUser);
  res.json(cleanUpdatedEvent);
});

appApi.post('/wheel/spin-result', async (req, res) => {
  const payload = req.body ?? {};
  const winner = typeof payload.winner === 'string' ? payload.winner.trim().slice(0, 100) : '';
  const totalOptions = typeof payload.totalOptions === 'number' ? Math.round(payload.totalOptions) : NaN;

  if (!winner || !Number.isFinite(totalOptions) || totalOptions < 2 || totalOptions > 32) {
    res.status(400).json({ error: 'winner is required and totalOptions must be between 2 and 32.' });
    return;
  }

  try {
    const feedItem = await writeFeedItem({
      type: 'wheel_spin_result',
      source: 'internal',
      payload: { winner, totalOptions },
      actorUid: req.currentUser.uid,
      actorName: req.currentUser.name,
    });
    broadcastFeedItem(feedItem);
    res.status(201).json(feedItem);
  } catch (error) {
    console.error('[Feed] Failed to write wheel spin result feed item', error);
    res.status(500).json({ error: 'Failed to post result.' });
  }
});

appApi.post('/pigs/round-score', async (req, res) => {
  const payload = req.body ?? {};
  const score = typeof payload.score === 'number' ? Math.round(payload.score) : NaN;

  if (!Number.isFinite(score) || score <= 0 || score > 9999) {
    res.status(400).json({ error: 'Score must be a positive integer.' });
    return;
  }

  try {
    const feedItem = await writeFeedItem({
      type: 'pigs_round_score',
      source: 'internal',
      payload: { score },
      actorUid: req.currentUser.uid,
      actorName: req.currentUser.name,
    });
    broadcastFeedItem(feedItem);
    res.status(201).json(feedItem);
  } catch (error) {
    console.error('[Feed] Failed to write pigs round score feed item', error);
    res.status(500).json({ error: 'Failed to post score.' });
  }
});

appApi.post('/krokodil/result', async (req, res) => {
  const payload = req.body ?? {};
  const loser = typeof payload.loser === 'string' ? payload.loser.trim().slice(0, 100) : '';
  const players = typeof payload.players === 'number' ? Math.round(payload.players) : NaN;
  const presses = typeof payload.presses === 'number' ? Math.round(payload.presses) : NaN;

  if (!loser || !Number.isFinite(players) || players < 2 || players > 32 || !Number.isFinite(presses) || presses < 1 || presses > 64) {
    res.status(400).json({ error: 'loser is required, players must be between 2 and 32 and presses between 1 and 64.' });
    return;
  }

  try {
    const feedItem = await writeFeedItem({
      type: 'krokodil_result',
      source: 'internal',
      payload: { loser, players, presses },
      actorUid: req.currentUser.uid,
      actorName: req.currentUser.name,
    });
    broadcastFeedItem(feedItem);
    res.status(201).json(feedItem);
  } catch (error) {
    console.error('[Feed] Failed to write krokodil result feed item', error);
    res.status(500).json({ error: 'Failed to post result.' });
  }
});

appApi.get('/home-assistant/entity', handleHomeAssistantEntityRead);
appApi.get('/home-assistant/light', handleHomeAssistantEntityRead);
appApi.post('/home-assistant/entity/toggle', handleHomeAssistantEntityToggle);
appApi.post('/home-assistant/light/toggle', handleHomeAssistantEntityToggle);

appApi.get('/valheim', handleValheimList);

appApi.post('/meow', (req, res) => {
  console.log(`[Meow] ${req.currentUser.name} triggered a meow (${meowClients.size} listeners)`);
  const payload = `data: meow\n\n`;
  for (const client of meowClients) {
    try { client.write(payload); } catch { meowClients.delete(client); }
  }
  // The web app now hears meows on its single live feed stream; /meow/events stays for older tabs.
  broadcastFeedEvent({ __type: 'meow' });
  res.json({ ok: true, listeners: meowClients.size + feedClients.size });
});

appApi.get('/overheard', async (_req, res) => {
  const db = await getDatabase();
  const quotes = await db.collection(COLLECTIONS.overheard).find({}).sort({ createdAt: 1, id: 1 }).toArray();
  res.json(quotes.map(sanitizeOverheardDocument));
});

appApi.post('/overheard', async (req, res) => {
  const payload = req.body ?? {};
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const author = typeof payload.author === 'string' ? payload.author.trim() : '';

  if (!text || !author) {
    res.status(400).json({ error: 'Text and author are required.' });
    return;
  }

  const quote = {
    id: randomUUID(),
    text,
    author,
    createdAt: Date.now(),
    createdBy: {
      uid: req.currentUser.uid,
      name: req.currentUser.name,
    },
  };

  const db = await getDatabase();
  await db.collection(COLLECTIONS.overheard).insertOne(quote);
  const cleanQuote = sanitizeOverheardDocument(quote);

  void writeFeedItem({
    type: 'overheard_added',
    source: 'internal',
    payload: cleanQuote,
    actorUid: req.currentUser.uid,
    actorName: req.currentUser.name,
  }).then(broadcastFeedItem).catch((error) => {
    console.error('[Feed] Failed to write overheard feed item', error);
  });

  res.status(201).json(cleanQuote);
});

const STATUSRAPPORT_IMAGES_DEFAULT_LIMIT = 500;
const STATUSRAPPORT_IMAGES_MAX_LIMIT = 1000;

appApi.get('/statusrapport/images', async (req, res) => {
  const uid = typeof req.query.uid === 'string' ? parseInt(req.query.uid, 10) : undefined;
  const rawLimit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : NaN;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(rawLimit, STATUSRAPPORT_IMAGES_MAX_LIMIT)
    : STATUSRAPPORT_IMAGES_DEFAULT_LIMIT;
  const db = await getDatabase();
  const filter = {
    type: 'statusrapport_created',
    'payload.imageId': { $exists: true, $type: 'string' },
    ...(uid !== undefined && Number.isFinite(uid) ? { actorUid: uid } : {}),
  };
  const items = await db.collection(COLLECTIONS.feed)
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .project({ _id: 0, actorUid: 1, actorName: 1, createdAt: 1, 'payload.imageId': 1, 'payload.text': 1 })
    .toArray();
  res.json(items.map(item => ({
    imageId: item.payload.imageId,
    actorUid: item.actorUid ?? null,
    actorName: item.actorName ?? 'Ukjent',
    createdAt: item.createdAt,
    caption: item.payload.text ?? '',
  })));
});

appApi.post('/statusrapport', async (req, res) => {
  const payload = req.body ?? {};
  const text = typeof payload.text === 'string' ? payload.text.trim() : '';
  const imageDataUrl = typeof payload.imageDataUrl === 'string' ? payload.imageDataUrl : null;

  if (!text) {
    res.status(400).json({ error: 'Text is required.' });
    return;
  }
  if (text.length > 1000) {
    res.status(400).json({ error: 'Text must be 1000 characters or fewer.' });
    return;
  }

  const mentions = await resolveMentions(await getDatabase(), text, payload.mentions);

  let imageId = null;
  if (imageDataUrl) {
    const match = imageDataUrl.match(/^data:(image\/(?:jpeg|png|gif|webp));base64,(.+)$/);
    if (!match) {
      res.status(400).json({ error: 'Invalid image format.' });
      return;
    }
    const [, mimeType, base64Data] = match;
    const imageBuffer = Buffer.from(base64Data, 'base64');
    if (imageBuffer.length > 3 * 1024 * 1024) {
      res.status(400).json({ error: 'Image too large (max 3 MB).' });
      return;
    }
    const db = await getDatabase();
    const result = await db.collection(COLLECTIONS.statusrapportImages).insertOne({
      data: imageBuffer,
      mimeType,
      createdAt: Date.now(),
    });
    imageId = result.insertedId.toString();
  }

  try {
    const feedItem = await writeFeedItem({
      type: 'statusrapport_created',
      source: 'internal',
      payload: {
        text,
        actorAvatarUpdatedAt: req.currentUser.avatarUpdatedAt ?? 0,
        ...(imageId ? { imageId } : {}),
        ...(mentions.length > 0 ? { mentions } : {}),
      },
      actorUid: req.currentUser.uid,
      actorName: req.currentUser.name,
    });
    broadcastFeedItem(feedItem);
    res.status(201).json(feedItem);
    commentService.notifyMentions(req.currentUser, mentions.map((mention) => mention.uid), {
      context: 'i en statusrapport',
      snippet: text,
      link: `${appPublicUrl}/innlegg/${encodeURIComponent(feedItem.id)}`,
    });
    void notificationService.notify({
      type: 'mention',
      recipients: mentions.map((mention) => mention.uid),
      actor: req.currentUser,
      subject: 'post',
      target: { kind: 'feed', id: feedItem.id },
      context: describeFeedItem(feedItem),
      snippet: text,
      link: `/innlegg/${encodeURIComponent(feedItem.id)}`,
    });
  } catch (error) {
    console.error('[Feed] Failed to write statusrapport feed item', error);
    if (imageId) {
      const db = await getDatabase();
      await db.collection(COLLECTIONS.statusrapportImages)
        .deleteOne({ _id: new ObjectId(imageId) })
        .catch((e) => console.error('[Feed] Failed to clean up orphaned image', e));
    }
    res.status(500).json({ error: 'Failed to create statusrapport.' });
  }
});

// ── GitHub Dev routes ───────────────────────────────────────────────────────

appApi.get('/dev', async (_req, res) => {
  if (!githubClient) {
    res.status(503).json({ error: 'GitHub not configured. Set GITHUB_TOKEN in environment.' });
    return;
  }
  async function safe(label, fn) {
    try {
      return await fn();
    } catch (err) {
      console.error(`[GitHub] ${label} failed:`, err.message);
      return null;
    }
  }

  const [issues, pullRequests, releases, workflowRuns, labels] = await Promise.all([
    safe('getIssues',       () => githubClient.getIssues()),
    safe('getPullRequests', () => githubClient.getPullRequests()),
    safe('getReleases',     () => githubClient.getReleases()),
    safe('getWorkflowRuns', () => githubClient.getWorkflowRuns()),
    safe('getRepoLabels',   () => githubClient.getRepoLabels()),
  ]);

  res.json({
    issues:       issues       ?? [],
    pullRequests: pullRequests ?? [],
    releases:     releases     ?? [],
    workflowRuns: workflowRuns ?? [],
    labels:       labels       ?? [],
  });
});

appApi.post('/dev/upload-image', async (req, res) => {
  if (!githubClient) { res.status(503).json({ error: 'GitHub not configured.' }); return; }
  const dataUrl = typeof req.body?.imageDataUrl === 'string' ? req.body.imageDataUrl : '';
  const match = dataUrl.match(/^data:image\/(jpeg|png|gif|webp);base64,(.+)$/);
  if (!match) {
    res.status(400).json({ error: 'Invalid image format.' });
    return;
  }
  const [, ext, base64Data] = match;
  if (Buffer.byteLength(base64Data, 'base64') > 10 * 1024 * 1024) {
    res.status(400).json({ error: 'Image too large (max 10 MB).' });
    return;
  }
  try {
    const extension = ext === 'jpeg' ? 'jpg' : ext;
    const url = await githubClient.uploadImage(base64Data, extension);
    res.status(201).json({ url });
  } catch (error) {
    console.error('[GitHub] Failed to upload image to repo', error);
    res.status(502).json({ error: error?.message ?? 'Failed to upload image to GitHub.' });
  }
});

appApi.post('/dev/issues', async (req, res) => {
  if (!githubClient) {
    res.status(503).json({ error: 'GitHub not configured.' });
    return;
  }
  const { title, body, labels, assignees } = req.body ?? {};
  if (!title || typeof title !== 'string' || !title.trim()) {
    res.status(400).json({ error: 'title is required.' });
    return;
  }
  try {
    const issue = await githubClient.createIssue({
      title: title.trim(),
      body: typeof body === 'string' ? body : undefined,
      labels: Array.isArray(labels) ? labels : [],
      assignees: Array.isArray(assignees) ? assignees : [],
    });
    res.status(201).json(issue);
  } catch (error) {
    console.error('[GitHub] Failed to create issue', error);
    res.status(502).json({ error: 'Failed to create issue on GitHub.' });
  }
});

appApi.post('/dev/issue-detail', async (req, res) => {
  if (!githubClient) { res.status(503).json({ error: 'GitHub not configured.' }); return; }
  const number = parseInt(req.body?.number, 10);
  if (!Number.isFinite(number)) { res.status(400).json({ error: 'number is required.' }); return; }
  try {
    res.json(await githubClient.getIssueDetail(number));
  } catch (error) {
    console.error(`[GitHub] Failed to fetch issue #${number}:`, error?.message ?? error);
    res.status(502).json({ error: error?.message ?? 'Failed to fetch issue.' });
  }
});

appApi.post('/dev/issue-comment', async (req, res) => {
  if (!githubClient) { res.status(503).json({ error: 'GitHub not configured.' }); return; }
  const number = parseInt(req.body?.number, 10);
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!Number.isFinite(number) || !body) { res.status(400).json({ error: 'number and body are required.' }); return; }
  try {
    const comment = await githubClient.addComment(number, body);
    res.status(201).json({
      id: comment.id,
      body: comment.body ?? '',
      user: { login: comment.user?.login ?? '', avatar_url: comment.user?.avatar_url ?? '', html_url: comment.user?.html_url ?? '' },
      created_at: comment.created_at,
      updated_at: comment.updated_at,
      html_url: comment.html_url,
    });
  } catch (error) {
    console.error(`[GitHub] Failed to add comment on #${number}`, error);
    res.status(502).json({ error: error?.message ?? 'Failed to add comment.' });
  }
});

appApi.post('/dev/issue-patch', async (req, res) => {
  if (!githubClient) { res.status(503).json({ error: 'GitHub not configured.' }); return; }
  const number = parseInt(req.body?.number, 10);
  if (!Number.isFinite(number)) { res.status(400).json({ error: 'number is required.' }); return; }
  const { assignees, labels, state, title, body } = req.body ?? {};
  try {
    res.json(await githubClient.updateIssue(number, { assignees, labels, state, title, body }));
  } catch (error) {
    console.error(`[GitHub] Failed to update issue #${number}`, error);
    res.status(502).json({ error: error?.message ?? 'Failed to update issue.' });
  }
});

registerAlbumRoutes(appApi);
registerPhotoObligationRoutes(appApi);
commentService.registerRoutes(appApi);
notificationService.registerRoutes(appApi);

app.use('/app-api', appApi);
app.use('/olbors-media', express.static(olborsMediaDir, { dotfiles: 'deny', index: false, setHeaders: res => res.setHeader('X-Content-Type-Options', 'nosniff') }));

if (existsSync(distDir)) {
  app.use(express.static(distDir, { index: false }));
  app.get(/.*/, (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

async function main() {
  if (!githubWebhookSecret && isProduction) {
    console.warn('[GitHub Webhook] GITHUB_WEBHOOK_SECRET is not set — webhook endpoint will refuse all requests in production.');
  }
  await ensureIndexes();
  quizService.seedQuotes(QUIZ_SEED_QUOTES)
    .then((added) => { if (added) console.log(`[Quiz] Added ${added} quiz quotes from the list.`); })
    .catch((error) => console.error('[Quiz] Failed to add quiz quotes from the list', error));
  matrixInfoBot.start();
  await ensureOlborsIndexes(await getDatabase());
  stopOlborsMarketWorker = startOlborsMarketWorker({ getDatabase });
  stopCommunityEventReminderScheduler = startCommunityEventReminderScheduler({
    getDatabase,
    vocechatHost,
    botApiKey,
  });
  stopAlbumPhotoReminderScheduler = startAlbumPhotoReminderScheduler({
    getDatabase,
    vocechatHost,
    botApiKey,
  });
  stopAlbumTempCleanup = startAlbumTempCleanup();
  vocechatMedia.kick(); // resume copying VoceChat media left over from before a restart
  // Background: profiles take over the Ølbørs answers once, and VoceChat pictures are copied.
  void seedProfilesFromOlbors(await getDatabase())
    .then((seeded) => { if (seeded) console.log(`[Profiles] Filled ${seeded} profiles from earlier Ølbørs answers.`); })
    .catch((error) => console.warn('[Profiles] Could not fill profiles from Ølbørs:', error.message));
  void profileService.importVoceChatAvatars().catch((error) => console.warn('[Profiles] Avatar copy failed:', error.message));
  stopVoceChatPushBridge = startVoceChatPushBridge({
    getDatabase,
    vocechatHost,
    botApiKey,
  });
  app.listen(port, '0.0.0.0', () => {
    console.log(`[server] listening on ${port}`);
  });
}

main().catch((error) => {
  console.error('[server] failed to start', error);
  process.exit(1);
});

process.on('SIGINT', async () => {
  await matrixInfoBot.stop();
  stopCommunityEventReminderScheduler();
  stopAlbumPhotoReminderScheduler();
  stopAlbumTempCleanup();
  stopVoceChatPushBridge();
  stopOlborsMarketWorker();
  for (const client of meowClients) { try { client.end(); } catch {} }
  meowClients.clear();
  for (const client of feedClients) { try { client.end(); } catch {} }
  feedClients.clear();
  await closeDatabase().catch(() => {});
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await matrixInfoBot.stop();
  stopOlborsMarketWorker();
  stopCommunityEventReminderScheduler();
  stopAlbumPhotoReminderScheduler();
  stopAlbumTempCleanup();
  stopVoceChatPushBridge();
  for (const client of meowClients) { try { client.end(); } catch {} }
  meowClients.clear();
  for (const client of feedClients) { try { client.end(); } catch {} }
  feedClients.clear();
  await closeDatabase().catch(() => {});
  process.exit(0);
});

async function authMiddleware(req, res, next) {
  const isHomeAssistantRequest = req.originalUrl.startsWith('/app-api/home-assistant/');
  const isPublicCommunityEventRead =
    req.method === 'GET' &&
    (req.path === '/community-events' || req.path.startsWith('/community-events/'));
  if (isHomeAssistantRequest) {
    console.log(`[HomeAssistant] Incoming ${req.method} ${req.originalUrl}`);
  }

  const apiKey = req.get('X-API-Key')?.trim();
  if (!apiKey) {
    if (isPublicCommunityEventRead) {
      req.currentUser = null;
      res.locals.currentUser = null;
      next();
      return;
    }
    if (isHomeAssistantRequest) {
      console.error('[HomeAssistant] Missing X-API-Key on request to app backend.');
    }
    res.status(401).json({ error: 'Missing X-API-Key header.' });
    return;
  }

  try {
    const { user: currentUser, sessionId, legacy } = await resolveAuth(apiKey);
    req.apiKey = apiKey;
    req.sessionId = sessionId;
    req.currentUser = currentUser;
    res.locals.currentUser = currentUser;

    // VoceChat tokens act as the user stored here (who may have renamed themselves since).
    if (legacy) {
      req.currentUser = await upsertUser(await getDatabase(), currentUser);
      res.locals.currentUser = req.currentUser;
    }

    next();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      if (isPublicCommunityEventRead) {
        req.currentUser = null;
        res.locals.currentUser = null;
        next();
        return;
      }
      if (isHomeAssistantRequest) {
        console.error('[HomeAssistant] Invalid VoceChat token while serving Home Assistant request.');
      }
      res.status(401).json({ error: 'Ugyldig eller utløpt innlogging.' });
      return;
    }

    if (isPublicCommunityEventRead) {
      console.warn('[CommunityEvents] Falling back to public published events because auth lookup failed.', error);
      req.currentUser = null;
      res.locals.currentUser = null;
      next();
      return;
    }

    console.error('[Auth] Failed to resolve current user', error);
    res.status(503).json({ error: 'VoceChat authentication unavailable.' });
  }
}

async function resolveCurrentUser(apiKey) {
  return (await resolveAuth(apiKey)).user;
}

/** Our session tokens first; VoceChat access tokens are still accepted until the cutoff. */
async function resolveAuth(apiKey) {
  if (isSessionToken(apiKey)) {
    const resolved = await authService.resolveSession(apiKey);
    if (!resolved) throw new UnauthorizedError();
    return { user: resolved.user, sessionId: resolved.sessionId, legacy: false };
  }
  if (!authService.vocechatLegacyActive()) throw new UnauthorizedError();
  return { user: await resolveVoceChatUser(apiKey), sessionId: null, legacy: true };
}

async function resolveVoceChatUser(apiKey) {
  const cached = authCache.get(apiKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const response = await fetch(`${vocechatHost}/api/user/me`, {
    headers: {
      'X-API-Key': apiKey,
    },
  });

  if (response.status === 401 || response.status === 403) {
    throw new UnauthorizedError();
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(body || `VoceChat user lookup failed (${response.status})`);
  }

  const payload = await response.json();
  const user = normalizeVoceChatUser(payload);
  authCache.set(apiKey, {
    user,
    expiresAt: Date.now() + AUTH_CACHE_TTL_MS,
  });
  return user;
}

/**
 * For VoceChat tokens: records the visit and returns the user as stored here. Name,
 * picture and admin status are ours now (people can rename themselves), so VoceChat
 * only fills them in for someone we haven't seen before.
 */
async function upsertUser(db, user) {
  const stored = await db.collection(COLLECTIONS.users).findOneAndUpdate(
    { uid: user.uid },
    {
      $set: { lastSeenAt: Date.now() },
      $setOnInsert: {
        uid: user.uid,
        name: user.name,
        email: user.email ?? '',
        avatarUpdatedAt: 0,
        isAdmin: Boolean(user.isAdmin),
        createdAt: Date.now(),
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return publicUser(stored);
}

function parseCutoff(value) {
  if (!value?.trim()) return null;
  const time = Date.parse(value.trim());
  if (Number.isNaN(time)) {
    console.warn(`[Auth] Ignoring VOCECHAT_CUTOFF=${value}: not a date.`);
    return null;
  }
  return time;
}

function normalizeVoceChatUser(payload) {
  return {
    uid: Number(payload.uid),
    name: String(payload.name ?? ''),
    email: String(payload.email ?? ''),
    avatarUpdatedAt: Number(payload.avatar_updated_at ?? 0),
    isAdmin: Boolean(payload.is_admin),
    isBot: Boolean(payload.is_bot),
  };
}

function sanitizeEventDocument(document) {
  const { _id, reminderSentTokens, ...rest } = document;
  return normalizeCommunityEventDocument(rest);
}

function sanitizeOverheardDocument(document) {
  const { _id, ...rest } = document;
  return rest;
}

function normalizeCommunityEventStatus(value, fallback = 'draft') {
  return value === 'published' || value === 'draft' ? value : fallback;
}

function normalizeCommunityEventEditMode(value, fallback = 'locked') {
  return value === 'open' || value === 'locked' ? value : fallback;
}

function normalizeCommunityEventTimeMode(value, fallback = 'fixed') {
  return value === 'proposed' || value === 'fixed' ? value : fallback;
}

function normalizeCommunityEventResponse(value) {
  const uid = Number(value?.uid);
  const name = typeof value?.name === 'string' ? value.name.trim() : '';
  const status = value?.status;

  if (!Number.isFinite(uid) || !name || !['coming', 'maybe', 'cannot'].includes(status)) {
    return null;
  }

  return {
    uid,
    name,
    status,
    respondedAt: Number.isFinite(Number(value?.respondedAt)) ? Number(value.respondedAt) : Date.now(),
  };
}

function normalizeCommunityEventTimeProposal(value) {
  const id = typeof value?.id === 'string' ? value.id.trim() : '';
  const label = typeof value?.label === 'string' ? value.label.trim() : '';
  const startsAt = typeof value?.startsAt === 'string' ? value.startsAt.trim() : '';
  const endsAt = typeof value?.endsAt === 'string' ? value.endsAt.trim() : '';

  if (!id || !label || !startsAt || Number.isNaN(Date.parse(startsAt))) {
    return null;
  }

  return {
    id,
    label,
    startsAt: new Date(startsAt).toISOString(),
    ...(endsAt && !Number.isNaN(Date.parse(endsAt)) ? { endsAt: new Date(endsAt).toISOString() } : {}),
    votes: normalizeNumberList(value?.votes),
  };
}

function normalizeCommunityEventTodo(value) {
  const id = typeof value?.id === 'string' ? value.id.trim() : '';
  const title = typeof value?.title === 'string' ? value.title.trim() : '';
  const mode = normalizeCommunityEventTodoMode(value?.mode);

  if (!id || !title) {
    return null;
  }

  return {
    id,
    title,
    mode,
    ...(value?.assignee ? { assignee: normalizeCommunityEventPerson(value.assignee) } : {}),
    ...(value?.claimedBy ? { claimedBy: normalizeCommunityEventPerson(value.claimedBy) } : {}),
    ...(Number.isFinite(Number(value?.completedAt)) ? { completedAt: Number(value.completedAt) } : {}),
    createdAt: Number.isFinite(Number(value?.createdAt)) ? Number(value.createdAt) : Date.now(),
  };
}

function normalizeCommunityEventTodoMode(value) {
  return value === 'open' || value === 'assigned' || value === 'claimable' ? value : 'open';
}

function resolveCommunityEventStartsAt(event, timeProposals, createdAt) {
  const rawStartsAt = typeof event?.startsAt === 'string' ? event.startsAt.trim() : '';

  if (normalizeCommunityEventTimeMode(event?.timeMode) === 'proposed') {
    if (timeProposals.length > 0) {
      return timeProposals[0].startsAt;
    }

    if (rawStartsAt && !Number.isNaN(Date.parse(rawStartsAt))) {
      return new Date(rawStartsAt).toISOString();
    }

    return new Date(createdAt + 60 * 60 * 1000).toISOString();
  }

  if (rawStartsAt && !Number.isNaN(Date.parse(rawStartsAt))) {
    return new Date(rawStartsAt).toISOString();
  }

  if (timeProposals.length > 0) {
    return timeProposals[0].startsAt;
  }

  return new Date(createdAt + 60 * 60 * 1000).toISOString();
}

function normalizeCommunityEventDocument(document) {
  const createdAt = Number.isFinite(Number(document?.createdAt)) ? Number(document.createdAt) : Date.now();
  const timeProposals = (Array.isArray(document?.timeProposals) ? document.timeProposals : [])
    .map(normalizeCommunityEventTimeProposal)
    .filter(Boolean);
  const responses = normalizeCommunityEventResponses(document?.responses);
  const comments = (Array.isArray(document?.comments) ? document.comments : [])
    .map(normalizeCommunityEventComment)
    .filter(Boolean);
  const todos = (Array.isArray(document?.todos) ? document.todos : [])
    .map(normalizeCommunityEventTodo)
    .filter(Boolean);
  const coOrganizers = (Array.isArray(document?.coOrganizers) ? document.coOrganizers : [])
    .map((person) => normalizeCommunityEventPerson(person))
    .filter((person) => person.uid || person.name);

  return {
    id: typeof document?.id === 'string' && document.id.trim() ? document.id.trim() : randomUUID(),
    title: typeof document?.title === 'string' ? document.title.trim() : '',
    startsAt: resolveCommunityEventStartsAt(document, timeProposals, createdAt),
    endsAt: typeof document?.endsAt === 'string' && document.endsAt.trim() && !Number.isNaN(Date.parse(document.endsAt))
      ? new Date(document.endsAt).toISOString()
      : undefined,
    location: typeof document?.location === 'string' && document.location.trim() ? document.location.trim() : undefined,
    description: typeof document?.description === 'string' && document.description.trim() ? document.description.trim() : undefined,
    createdAt,
    createdBy: normalizeCommunityEventPerson(document?.createdBy),
    responses,
    guests: Array.isArray(document?.guests) ? document.guests : [],
    status: normalizeCommunityEventStatus(document?.status, 'published'),
    updatedAt: Number.isFinite(Number(document?.updatedAt)) ? Number(document.updatedAt) : createdAt,
    publishedAt: Number.isFinite(Number(document?.publishedAt)) ? Number(document.publishedAt) : undefined,
    imageUrl: typeof document?.imageUrl === 'string' && document.imageUrl.trim() ? document.imageUrl.trim() : undefined,
    eventType: typeof document?.eventType === 'string' && document.eventType.trim() ? document.eventType.trim() : undefined,
    customEventType: typeof document?.customEventType === 'string' && document.customEventType.trim() ? document.customEventType.trim() : undefined,
    timeMode: normalizeCommunityEventTimeMode(document?.timeMode, 'fixed'),
    timeProposals,
    timeProposalEditingEnabled: document?.timeProposalEditingEnabled === true,
    editMode: normalizeCommunityEventEditMode(document?.editMode, 'locked'),
    coOrganizers,
    comments,
    todos,
    todoEditingEnabled: document?.todoEditingEnabled === true,
  };
}

function normalizeCommunityEventResponses(responses) {
  if (!Array.isArray(responses)) {
    return [];
  }

  const nextByUid = new Map();
  for (const response of responses) {
    const normalized = normalizeCommunityEventResponse(response);
    if (normalized) {
      nextByUid.set(normalized.uid, normalized);
    }
  }

  return [...nextByUid.values()];
}

function createBaseCommunityEvent(currentUser, eventId, defaultStatus) {
  const now = Date.now();
  return {
    id: eventId,
    title: '',
    startsAt: new Date(now + 60 * 60 * 1000).toISOString(),
    endsAt: undefined,
    location: undefined,
    description: undefined,
    createdAt: now,
    createdBy: normalizeCommunityEventPerson(currentUser, currentUser.name),
    responses: [],
    status: defaultStatus,
    updatedAt: now,
    publishedAt: defaultStatus === 'published' ? now : undefined,
    imageUrl: undefined,
    eventType: undefined,
    customEventType: undefined,
    timeMode: 'fixed',
    timeProposals: [],
    timeProposalEditingEnabled: false,
    editMode: 'locked',
    coOrganizers: [],
    comments: [],
    todos: [],
    todoEditingEnabled: false,
  };
}

function buildCommunityEventRecord(existing, payload, currentUser, options = {}) {
  const defaultStatus = normalizeCommunityEventStatus(options.defaultStatus, 'draft');
  const base = existing ? normalizeCommunityEventDocument(existing) : createBaseCommunityEvent(currentUser, payload.id || randomUUID(), defaultStatus);
  const merged = {
    ...base,
    ...payload,
    id: typeof payload.id === 'string' && payload.id.trim() ? payload.id.trim() : base.id,
    createdAt: base.createdAt,
    createdBy: base.createdBy,
    status: normalizeCommunityEventStatus(payload.status, base.status ?? defaultStatus),
    editMode: normalizeCommunityEventEditMode(payload.editMode, base.editMode),
    timeMode: normalizeCommunityEventTimeMode(payload.timeMode, base.timeMode),
    updatedAt: Date.now(),
  };

  if (payload.title !== undefined) merged.title = typeof payload.title === 'string' ? payload.title.trim() : base.title;
  if (payload.startsAt !== undefined) merged.startsAt = typeof payload.startsAt === 'string' ? payload.startsAt.trim() : base.startsAt;
  if (payload.endsAt !== undefined) merged.endsAt = typeof payload.endsAt === 'string' ? payload.endsAt.trim() : undefined;
  if (payload.location !== undefined) merged.location = typeof payload.location === 'string' ? payload.location.trim() : undefined;
  if (payload.description !== undefined) merged.description = typeof payload.description === 'string' ? payload.description.trim() : undefined;
  if (payload.imageUrl !== undefined) merged.imageUrl = typeof payload.imageUrl === 'string' ? payload.imageUrl.trim() : undefined;
  if (payload.eventType !== undefined) merged.eventType = typeof payload.eventType === 'string' ? payload.eventType.trim() : undefined;
  if (payload.customEventType !== undefined) merged.customEventType = typeof payload.customEventType === 'string' ? payload.customEventType.trim() : undefined;
  if (payload.timeProposals !== undefined) merged.timeProposals = payload.timeProposals;
  if (payload.timeProposalEditingEnabled !== undefined) merged.timeProposalEditingEnabled = Boolean(payload.timeProposalEditingEnabled);
  if (payload.coOrganizers !== undefined) merged.coOrganizers = payload.coOrganizers;
  if (payload.comments !== undefined) merged.comments = payload.comments;
  if (payload.todos !== undefined) merged.todos = payload.todos;
  if (payload.responses !== undefined) merged.responses = payload.responses;

  const normalized = normalizeCommunityEventDocument(merged);
  if (normalized.status === 'published' && !normalized.publishedAt) {
    normalized.publishedAt = base.publishedAt ?? Date.now();
  }

  return normalized;
}

function validateCommunityEventRecord(event) {
  if (event.status === 'published' && !event.title) {
    return 'Title is required.';
  }

  if (event.status === 'published' && event.timeMode === 'fixed' && (!event.startsAt || Number.isNaN(Date.parse(event.startsAt)))) {
    return 'A valid startsAt date is required.';
  }

  return null;
}

function canUserViewCommunityEvent(event, user) {
  if (!event) return false;
  if (user?.isAdmin) return true;
  if (event.status === 'published') return true;
  return canUserEditCommunityEvent(event, user);
}

function canUserEditCommunityEvent(event, user) {
  if (!event || !user) return false;
  if (user.isAdmin) return true;

  const isOwner = event.createdBy?.uid === user.uid;
  const isCoOrganizer = Array.isArray(event.coOrganizers) && event.coOrganizers.some((person) => person.uid === user.uid);

  if (event.status === 'draft') {
    return isOwner || isCoOrganizer;
  }

  if (event.editMode === 'open') {
    return true;
  }

  return isOwner || isCoOrganizer;
}

async function handleCommunityEventPublished(event, currentUser) {
  if (botApiKey && botTargetGroupId) {
    void announceEventCreated(event).catch((error) => {
      console.error('[Bot] Failed to announce event publication', error);
    });
  }

  const feedItem = await writeFeedItem({
    type: 'community_event_created',
    source: 'internal',
    payload: event,
    actorUid: currentUser.uid,
    actorName: currentUser.name,
  });

  broadcastFeedItem(feedItem);

  const db = await getDatabase();
  const users = await db.collection(COLLECTIONS.users).find({}, { projection: { uid: 1 } }).toArray();
  void notificationService.notify({
    type: 'event',
    recipients: users.map((user) => user.uid),
    actor: currentUser,
    subject: 'event',
    target: { kind: 'event', id: event.id },
    context: event.title || 'Et arrangement',
    link: `/arrangementer/${encodeURIComponent(event.id)}`,
  });
}

/** Tell a post's author about a new reaction, unless they muted the post. */
async function notifyPostReaction(db, feedItem, actor, emoji) {
  try {
    const ownerUid = feedItem.actorUid;
    if (!ownerUid || ownerUid === actor.uid) return;
    const thread = feedItemThread(feedItem);
    const muted = await db.collection(COLLECTIONS.feedMutes).findOne({ uid: ownerUid, threadKind: thread.kind, threadId: thread.id });
    if (muted) return;
    await notificationService.notify({
      type: 'reaction',
      recipients: [ownerUid],
      actor,
      subject: feedItem.type === 'community_event_created' ? 'event' : 'post',
      target: { kind: 'feed', id: feedItem.id },
      context: describeFeedItem(feedItem),
      emoji,
      link: `/innlegg/${encodeURIComponent(feedItem.id)}`,
      groupKey: `reaction:post:${feedItem.id}`,
    });
  } catch (error) {
    console.error('[Notifications] Failed to notify post reaction', error);
  }
}

async function queueMatrixEventChange(previous, event, currentUser) {
  try { await matrixInfoBot.enqueueChange(previous, event, currentUser); }
  catch (error) { console.error(`[MatrixBot] Could not queue event notice (${matrixBotErrorCode(error)}).`); }
}

async function handleHomeAssistantEntityRead(_req, res) {
  try {
    console.log(`[HomeAssistant] Read request for ${getHomeAssistantEntityId()}`);
    const entity = await getHomeAssistantEntityState();
    res.setHeader('Cache-Control', 'no-store');
    res.json(entity);
  } catch (error) {
    respondHomeAssistantError(res, error, 'Kunne ikke hente status.');
  }
}

async function handleHomeAssistantEntityToggle(req, res) {
  try {
    console.log(`[HomeAssistant] Toggle request for ${getHomeAssistantEntityId()}`);
    const entity = await toggleHomeAssistantEntity();
    res.setHeader('Cache-Control', 'no-store');
    res.json(entity);

    void writeFeedItem({
      type: 'lamp_toggled',
      source: 'internal',
      payload: { isOn: entity.isOn },
      actorUid: req.currentUser.uid,
      actorName: req.currentUser.name,
    }).then(broadcastFeedItem).catch((error) => {
      console.error('[Feed] Failed to write lamp toggle feed item', error);
    });
  } catch (error) {
    respondHomeAssistantError(res, error, 'Kunne ikke bytte status.');
  }
}

async function handleValheimList(_req, res) {
  try {
    const result = await listValheimServers();
    res.setHeader('Cache-Control', 'no-store');
    res.json(result);
  } catch (error) {
    console.error('[Valheim] Failed to read server status', error);
    res.status(502).json({ error: 'Kunne ikke hente status fra Valheim-serveren.' });
  }
}

function broadcastFeedEvent(data) {
  if (feedClients.size === 0) return;
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of feedClients.keys()) {
    try { client.write(payload); } catch { feedClients.delete(client); }
  }
}

function sendFeedEventToUsers(uids, data) {
  if (feedClients.size === 0) return;
  const targets = new Set(uids);
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  for (const [client, uid] of feedClients) {
    if (!targets.has(uid)) continue;
    try { client.write(payload); } catch { feedClients.delete(client); }
  }
}

function broadcastFeedItem(item) {
  broadcastFeedEvent(item);
}

function broadcastReactionUpdate(feedItemId, reactions) {
  broadcastFeedEvent({ __type: 'reaction_update', feedItemId, reactions });
}

async function handleGithubWebhook(req, res) {
  if (!githubWebhookSecret) {
    if (isProduction) {
      res.status(503).json({ error: 'Webhook not configured.' });
      return;
    }
    console.warn('[GitHub Webhook] GITHUB_WEBHOOK_SECRET is not set — skipping signature verification (dev only).');
  }

  const rawBody = req.body; // Buffer (express.raw middleware)
  const signature = req.get('X-Hub-Signature-256') ?? '';
  const event = req.get('X-GitHub-Event') ?? '';

  if (githubWebhookSecret) {
    const expected = Buffer.from(`sha256=${createHmac('sha256', githubWebhookSecret).update(rawBody).digest('hex')}`);
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.status(401).json({ error: 'Invalid signature.' });
      return;
    }
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    res.status(400).json({ error: 'Invalid JSON.' });
    return;
  }

  const repo = typeof payload.repository?.full_name === 'string' ? payload.repository.full_name : 'unknown';

  try {
    if (event === 'issues') {
      const action = payload.action;
      if (action === 'opened' || action === 'closed' || action === 'reopened') {
        broadcastFeedItem(await writeFeedItem({
          type: `github_issue_${action}`,
          source: 'github',
          payload: {
            repo,
            number: payload.issue?.number,
            title: payload.issue?.title ?? '',
            url: payload.issue?.html_url ?? '',
            user: payload.issue?.user?.login ?? '',
            userAvatarUrl: payload.issue?.user?.avatar_url ?? '',
            body: typeof payload.issue?.body === 'string' ? payload.issue.body.slice(0, 500) : undefined,
            action,
          },
        }));
      }
    } else if (event === 'pull_request') {
      const action = payload.action;
      if (action === 'opened' || action === 'closed' || action === 'reopened') {
        const merged = payload.pull_request?.merged === true;
        const feedType = action === 'closed' && merged ? 'github_pr_merged' : `github_pr_${action}`;
        broadcastFeedItem(await writeFeedItem({
          type: feedType,
          source: 'github',
          payload: {
            repo,
            number: payload.pull_request?.number,
            title: payload.pull_request?.title ?? '',
            url: payload.pull_request?.html_url ?? '',
            user: payload.pull_request?.user?.login ?? '',
            userAvatarUrl: payload.pull_request?.user?.avatar_url ?? '',
            body: typeof payload.pull_request?.body === 'string' ? payload.pull_request.body.slice(0, 500) : undefined,
            action,
            merged,
          },
        }));
      }
    } else if (event === 'release') {
      if (payload.action === 'published') {
        broadcastFeedItem(await writeFeedItem({
          type: 'github_release_published',
          source: 'github',
          payload: {
            repo,
            tagName: payload.release?.tag_name ?? '',
            name: payload.release?.name ?? payload.release?.tag_name ?? '',
            url: payload.release?.html_url ?? '',
            user: payload.release?.author?.login ?? '',
            userAvatarUrl: payload.release?.author?.avatar_url ?? '',
            body: typeof payload.release?.body === 'string' ? payload.release.body.slice(0, 500) : undefined,
            prerelease: payload.release?.prerelease === true,
          },
        }));
      }
    }
  } catch (error) {
    // Log but always return 200 so GitHub doesn't retry
    console.error('[GitHub Webhook] Failed to write feed item', error);
  }

  res.json({ ok: true });
}

async function announceEventCreated(event) {
  if (!botApiKey || !botTargetGroupId) {
    return;
  }

  const response = await fetch(`${vocechatHost}/api/bot/send_to_group/${botTargetGroupId}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain',
      'X-API-Key': botApiKey,
    },
    body: buildEventAnnouncementMessage(event),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(body || `Bot announcement failed (${response.status})`);
  }
}

async function proxyRequest(req, res, targetUrl, extraHeaders = {}) {
  const method = req.method ?? 'GET';
  const headers = buildForwardHeaders(req, extraHeaders);
  const init = {
    method,
    headers,
    redirect: 'manual',
  };

  if (!['GET', 'HEAD'].includes(method.toUpperCase())) {
    init.body = await readRequestBody(req);
  }

  const upstream = await fetch(targetUrl, init);
  res.status(upstream.status);

  for (const [key, value] of upstream.headers) {
    if (!isHopByHopHeader(key)) {
      res.setHeader(key, value);
    }
  }

  if (!upstream.body) {
    res.end();
    return;
  }

  Readable.fromWeb(upstream.body).pipe(res);
}

function buildForwardHeaders(req, extraHeaders) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || value === null) {
      continue;
    }

    if (isHopByHopHeader(key) || key.toLowerCase() === 'content-length') {
      continue;
    }

    if (key.toLowerCase() === 'host') {
      continue;
    }

    if (Array.isArray(value)) {
      headers.set(key, value.join(','));
    } else {
      headers.set(key, String(value));
    }
  }

  for (const [key, value] of Object.entries(extraHeaders)) {
    if (value !== undefined && value !== null) {
      headers.set(key, String(value));
    }
  }

  return headers;
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, '');
}

function respondHomeAssistantError(res, error, fallbackMessage) {
  if (error instanceof HomeAssistantError) {
    res.status(error.status).send(error.message);
    return;
  }

  console.error('[HomeAssistant] request failed', error);
  if (!res.headersSent) {
    res.status(502).send(fallbackMessage);
  }
}

function isHopByHopHeader(name) {
  const lower = name.toLowerCase();
  return [
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
  ].includes(lower);
}

class UnauthorizedError extends Error {
  constructor() {
    super('Unauthorized');
    this.name = 'UnauthorizedError';
  }
}

export {};
