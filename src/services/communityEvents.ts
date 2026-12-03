import { appApi } from '@/services/appApi';
import { useCommunityEventStore } from '@/store/communityEventStore';
import type {
  CommentMention,
  CommunityEvent,
  CommunityEventComment,
  CommunityEventCommentReply,
  CommunityEventInput,
  CommunityEventPerson,
  CommunityEventPoll,
  CommunityEventPollOption,
  CommunityEventReactions,
  CommunityEventTimeProposal,
  CommunityEventTodo,
  EventResponse,
  EventRsvpStatus,
} from '@/types';

export interface LoadCommunityEventsOptions {
  includeDrafts?: boolean;
  throwOnError?: boolean;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizePerson(value: unknown): CommunityEventPerson {
  const person = value as Partial<CommunityEventPerson> | null | undefined;
  const uid = asNumber(person?.uid, 0);
  const name = asString(person?.name) || 'Ukjent';
  const avatarUpdatedAt = typeof person?.avatarUpdatedAt === 'number' ? person.avatarUpdatedAt : undefined;
  return { uid, name, ...(avatarUpdatedAt !== undefined ? { avatarUpdatedAt } : {}) };
}

function uniqueNumbers(values: unknown[]): number[] {
  return [...new Set(values.map((value) => Number(value)).filter((value) => Number.isFinite(value)))];
}

function normalizeResponse(value: unknown): EventResponse | null {
  const response = value as Partial<EventResponse> | null | undefined;
  const uid = asNumber(response?.uid, NaN);
  const name = asString(response?.name);
  const status = response?.status;
  if (!Number.isFinite(uid) || !name || status !== 'coming' && status !== 'maybe' && status !== 'cannot') {
    return null;
  }

  return {
    uid,
    name,
    status,
    respondedAt: asNumber(response?.respondedAt, Date.now()),
  };
}

function normalizeTimeProposal(value: unknown): CommunityEventTimeProposal | null {
  const proposal = value as Partial<CommunityEventTimeProposal> | null | undefined;
  const id = asString(proposal?.id);
  const label = asString(proposal?.label);
  const startsAt = asString(proposal?.startsAt);
  const endsAt = asString(proposal?.endsAt);
  if (!id || !label || !startsAt || Number.isNaN(Date.parse(startsAt))) {
    return null;
  }

  return {
    id,
    label,
    startsAt: new Date(startsAt).toISOString(),
    ...(endsAt && !Number.isNaN(Date.parse(endsAt)) ? { endsAt: new Date(endsAt).toISOString() } : {}),
    votes: uniqueNumbers(Array.isArray(proposal?.votes) ? proposal.votes : []),
  };
}

function normalizePollOption(value: unknown): CommunityEventPollOption | null {
  const option = value as Partial<CommunityEventPollOption> | null | undefined;
  const id = asString(option?.id);
  const label = asString(option?.label);
  const imageUrl = asString(option?.imageUrl);
  // An option needs a label or a picture — an image-only option is valid.
  if (!id || (!label && !imageUrl)) {
    return null;
  }

  return {
    id,
    label,
    ...(imageUrl ? { imageUrl } : {}),
    votes: uniqueNumbers(Array.isArray(option?.votes) ? option.votes : []),
  };
}

function normalizeReactions(value: unknown): CommunityEventReactions | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }

  const result: CommunityEventReactions = {};
  for (const [emoji, uids] of Object.entries(value as Record<string, unknown>)) {
    const key = asString(emoji);
    const voters = uniqueNumbers(Array.isArray(uids) ? uids : []);
    if (key && voters.length > 0) {
      result[key] = voters;
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeMentions(value: unknown): CommentMention[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<number>();
  return value.flatMap((entry) => {
    const uid = Number((entry as Partial<CommentMention> | null)?.uid);
    const name = asString((entry as Partial<CommentMention> | null)?.name);
    if (!Number.isFinite(uid) || !name || seen.has(uid)) {
      return [];
    }
    seen.add(uid);
    return [{ uid, name }];
  });
}

function normalizeReply(value: unknown): CommunityEventCommentReply | null {
  const reply = value as Partial<CommunityEventCommentReply> | null | undefined;
  const id = asString(reply?.id);
  const text = asString(reply?.text);
  const imageId = asString(reply?.imageId);
  if (!id || (!text && !imageId)) {
    return null;
  }

  const reactions = normalizeReactions(reply?.reactions);
  const mentions = normalizeMentions(reply?.mentions);
  const editedAt = asNumber(reply?.editedAt, 0);

  return {
    id,
    author: normalizePerson(reply?.author),
    text,
    ...(mentions.length > 0 ? { mentions } : {}),
    createdAt: asNumber(reply?.createdAt, Date.now()),
    ...(editedAt > 0 ? { editedAt } : {}),
    ...(imageId ? { imageId } : {}),
    ...(reactions ? { reactions } : {}),
  };
}

function normalizePoll(value: unknown, author: CommunityEventPerson, createdAt: number): CommunityEventPoll | null {
  const poll = value as Partial<CommunityEventPoll> | null | undefined;
  const id = asString(poll?.id);
  const question = asString(poll?.question);
  if (!id || !question) {
    return null;
  }

  const options = (Array.isArray(poll?.options) ? poll.options : [])
    .map(normalizePollOption)
    .filter((option): option is CommunityEventPollOption => Boolean(option));

  return {
    id,
    question,
    allowMultiple: Boolean(poll?.allowMultiple),
    options,
    createdAt: asNumber(poll?.createdAt, createdAt),
    createdBy: normalizePerson(poll?.createdBy ?? author),
  };
}

function normalizeComment(value: unknown): CommunityEventComment | null {
  const comment = value as Partial<CommunityEventComment> | null | undefined;
  const id = asString(comment?.id);
  const author = normalizePerson(comment?.author);
  const createdAt = asNumber(comment?.createdAt, Date.now());
  const text = asString(comment?.text);
  const imageUrl = asString(comment?.imageUrl);
  const imageId = asString(comment?.imageId);
  const replies = (Array.isArray(comment?.replies) ? comment.replies : [])
    .map(normalizeReply)
    .filter((reply): reply is CommunityEventCommentReply => Boolean(reply));

  // A deleted comment that still has replies is kept as an empty placeholder.
  if (id && comment?.deleted === true && replies.length > 0) {
    return { id, author, createdAt, deleted: true, deletedAt: asNumber(comment.deletedAt, createdAt), text: '', replies };
  }

  if (!id || (!text && !imageUrl && !imageId && !comment?.poll)) {
    return null;
  }

  const poll = comment?.poll ? normalizePoll(comment.poll, author, createdAt) : undefined;
  if (!text && !imageUrl && !imageId && !poll) {
    return null;
  }

  const reactions = normalizeReactions(comment?.reactions);
  const mentions = normalizeMentions(comment?.mentions);
  const editedAt = asNumber(comment?.editedAt, 0);

  return {
    id,
    author,
    ...(text ? { text } : {}),
    ...(mentions.length > 0 ? { mentions } : {}),
    createdAt,
    ...(editedAt > 0 ? { editedAt } : {}),
    ...(imageUrl ? { imageUrl } : {}),
    ...(imageId ? { imageId } : {}),
    ...(poll ? { poll } : {}),
    ...(replies.length > 0 ? { replies } : {}),
    ...(reactions ? { reactions } : {}),
  };
}

function normalizeTodo(value: unknown): CommunityEventTodo | null {
  const todo = value as Partial<CommunityEventTodo> | null | undefined;
  const id = asString(todo?.id);
  const title = asString(todo?.title);
  const mode = todo?.mode;
  if (!id || !title || mode !== 'open' && mode !== 'assigned' && mode !== 'claimable') {
    return null;
  }

  return {
    id,
    title,
    mode,
    ...(todo?.assignee ? { assignee: normalizePerson(todo.assignee) } : {}),
    ...(todo?.claimedBy ? { claimedBy: normalizePerson(todo.claimedBy) } : {}),
    ...(typeof todo?.completedAt === 'number' ? { completedAt: todo.completedAt } : {}),
    createdAt: asNumber(todo?.createdAt, Date.now()),
  };
}

function resolveStartsAt(event: Partial<CommunityEvent>, timeProposals: CommunityEventTimeProposal[], createdAt: number) {
  const rawStartsAt = asString(event.startsAt);
  if (event.timeMode === 'proposed') {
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

export function normalizeCommunityEvent(event: unknown): CommunityEvent {
  const raw = event as Partial<CommunityEvent> | null | undefined;
  const createdAt = asNumber(raw?.createdAt, Date.now());
  const timeProposals = (Array.isArray(raw?.timeProposals) ? raw.timeProposals : [])
    .map(normalizeTimeProposal)
    .filter((proposal): proposal is CommunityEventTimeProposal => Boolean(proposal));
  const responses = (Array.isArray(raw?.responses) ? raw.responses : [])
    .map(normalizeResponse)
    .filter((response): response is EventResponse => Boolean(response));
  const comments = (Array.isArray(raw?.comments) ? raw.comments : [])
    .map(normalizeComment)
    .filter((comment): comment is CommunityEventComment => Boolean(comment));
  const todos = (Array.isArray(raw?.todos) ? raw.todos : [])
    .map(normalizeTodo)
    .filter((todo): todo is CommunityEventTodo => Boolean(todo));

  return {
    id: asString(raw?.id),
    title: asString(raw?.title),
    startsAt: resolveStartsAt(raw ?? {}, timeProposals, createdAt),
    endsAt: typeof raw?.endsAt === 'string' && raw.endsAt.trim() && !Number.isNaN(Date.parse(raw.endsAt))
      ? new Date(raw.endsAt).toISOString()
      : undefined,
    location: asString(raw?.location) || undefined,
    description: asString(raw?.description) || undefined,
    createdAt,
    createdBy: normalizePerson(raw?.createdBy),
    responses,
    guests: Array.isArray(raw?.guests) ? raw.guests : [],
    status: raw?.status === 'draft' ? 'draft' : 'published',
    updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : createdAt,
    publishedAt: typeof raw?.publishedAt === 'number' ? raw.publishedAt : undefined,
    imageUrl: asString(raw?.imageUrl) || undefined,
    eventType: asString(raw?.eventType) || undefined,
    customEventType: asString(raw?.customEventType) || undefined,
    timeMode: raw?.timeMode === 'proposed' ? 'proposed' : 'fixed',
    timeProposals,
    timeProposalEditingEnabled: raw?.timeProposalEditingEnabled === true,
    editMode: raw?.editMode === 'open' ? 'open' : 'locked',
    coOrganizers: (Array.isArray(raw?.coOrganizers) ? raw.coOrganizers : [])
      .map((person) => normalizePerson(person))
      .filter((person) => Boolean(person.uid || person.name)),
    comments,
    todos,
    todoEditingEnabled: raw?.todoEditingEnabled === true,
  };
}

function normalizeEventPayload<T extends CommunityEvent | CommunityEventInput>(input: T): Partial<CommunityEventInput> {
  const payload: Partial<CommunityEventInput> = {};

  if (input.title !== undefined) {
    payload.title = asString(input.title);
  }
  if (input.startsAt !== undefined) {
    const startsAt = asString(input.startsAt);
    if (startsAt) {
      payload.startsAt = new Date(startsAt).toISOString();
    }
  }
  if (input.endsAt !== undefined) {
    const endsAt = asString(input.endsAt);
    if (endsAt) {
      payload.endsAt = new Date(endsAt).toISOString();
    }
  }
  if (input.location !== undefined) {
    payload.location = asString(input.location);
  }
  if (input.description !== undefined) {
    payload.description = asString(input.description);
  }
  if (input.imageUrl !== undefined) {
    payload.imageUrl = asString(input.imageUrl);
  }
  if (input.eventType !== undefined) {
    payload.eventType = asString(input.eventType);
  }
  if (input.customEventType !== undefined) {
    payload.customEventType = asString(input.customEventType);
  }
  if (input.timeMode !== undefined) {
    payload.timeMode = input.timeMode;
  }
  if (input.timeProposals !== undefined) {
    payload.timeProposals = input.timeProposals;
  }
  if (input.timeProposalEditingEnabled !== undefined) {
    payload.timeProposalEditingEnabled = Boolean(input.timeProposalEditingEnabled);
  }
  if (input.editMode !== undefined) {
    payload.editMode = input.editMode;
  }
  if (input.coOrganizers !== undefined) {
    payload.coOrganizers = input.coOrganizers;
  }
  if (input.comments !== undefined) {
    payload.comments = input.comments;
  }
  if (input.todos !== undefined) {
    payload.todos = input.todos;
  }
  if (input.todoEditingEnabled !== undefined) {
    payload.todoEditingEnabled = input.todoEditingEnabled;
  }
  if (input.responses !== undefined) {
    payload.responses = input.responses;
  }
  if (input.status !== undefined) {
    payload.status = input.status;
  }
  if (input.id !== undefined) {
    payload.id = input.id;
  }

  return payload;
}

export async function loadCommunityEvents(options: LoadCommunityEventsOptions = {}): Promise<CommunityEvent[]> {
  const query = new URLSearchParams();
  if (options.includeDrafts) {
    query.set('includeDrafts', 'true');
  }

  const path = `/community-events${query.toString() ? `?${query.toString()}` : ''}`;
  try {
    const events = await appApi.get<CommunityEvent[]>(path);
    const normalized = events.map(normalizeCommunityEvent);
    useCommunityEventStore.getState().setEvents(normalized);
    return normalized;
  } catch (error) {
    if (options.throwOnError) {
      throw error;
    }
    return [];
  }
}

export async function loadCommunityEvent(eventId: string): Promise<CommunityEvent> {
  const event = await appApi.get<CommunityEvent>(`/community-events/${eventId}`);
  const normalized = normalizeCommunityEvent(event);
  useCommunityEventStore.getState().upsertEvent(normalized);
  return normalized;
}

export async function createCommunityEvent(input: CommunityEventInput): Promise<CommunityEvent> {
  const payload = normalizeEventPayload({
    ...input,
    status: 'published',
  } as CommunityEventInput);
  const event = await appApi.post<CommunityEvent>('/community-events', payload);
  const normalized = normalizeCommunityEvent(event);
  useCommunityEventStore.getState().upsertEvent(normalized);
  return normalized;
}

export async function saveCommunityEvent(eventId: string, input: Partial<CommunityEventInput>): Promise<CommunityEvent> {
  const payload = normalizeEventPayload(input as CommunityEventInput);
  const event = await appApi.put<CommunityEvent>(`/community-events/${eventId}`, payload);
  const normalized = normalizeCommunityEvent(event);
  useCommunityEventStore.getState().upsertEvent(normalized);
  return normalized;
}

export async function publishCommunityEvent(eventId: string, input: Partial<CommunityEventInput> = {}): Promise<CommunityEvent> {
  return saveCommunityEvent(eventId, {
    ...input,
    status: 'published',
  });
}

export async function deleteCommunityEvent(eventId: string): Promise<void> {
  await appApi.delete(`/community-events/${eventId}`);
  useCommunityEventStore.getState().removeEvent(eventId);
}

export async function respondToCommunityEvent(eventId: string, status: EventRsvpStatus): Promise<CommunityEvent> {
  const event = await appApi.post<CommunityEvent>(`/community-events/${eventId}/respond`, { status });
  const normalized = normalizeCommunityEvent(event);
  useCommunityEventStore.getState().upsertEvent(normalized);
  return normalized;
}

export async function addCommunityEventGuest(eventId: string, name: string): Promise<CommunityEvent> {
  const event = await appApi.post<CommunityEvent>(`/community-events/${eventId}/guests`, { name });
  const normalized = normalizeCommunityEvent(event);
  useCommunityEventStore.getState().upsertEvent(normalized);
  return normalized;
}
