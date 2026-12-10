const MAX_EVENTS = 500;
const events = [];

export function cacheEvent(event) {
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
