import { randomUUID } from 'node:crypto';

const MAX_EVENTS = 500;
const events = [];

export function createEvent({ inboxId, method, path, headers, contentType, body }) {
  const event = {
    id: randomUUID(),
    inboxId,
    receivedAt: new Date().toISOString(),
    method,
    path,
    contentType,
    headers,
    body,
  };

  events.unshift(event);
  if (events.length > MAX_EVENTS) {
    events.length = MAX_EVENTS;
  }

  return event;
}

export function listEvents() {
  return [...events];
}

export function findEventById(id) {
  return events.find((event) => event.id === id) ?? null;
}
