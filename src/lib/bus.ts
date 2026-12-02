import { EventEmitter } from "node:events";

type BusState = {
  emitter: EventEmitter;
  recent: Record<string, unknown>[];
  counters: { events: number; since: number };
};

const g = globalThis as typeof globalThis & { __cdrBus?: BusState };

if (!g.__cdrBus) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  g.__cdrBus = { emitter, recent: [], counters: { events: 0, since: Date.now() } };
}

const bus = g.__cdrBus;
const MAX_RECENT = 1000;

export function broadcast(event: Record<string, unknown>) {
  bus.counters.events++;
  bus.recent.unshift(event);
  if (bus.recent.length > MAX_RECENT) bus.recent.length = MAX_RECENT;
  bus.emitter.emit("event", event);
}

export function subscribe(fn: (e: Record<string, unknown>) => void) {
  bus.emitter.on("event", fn);
  return () => bus.emitter.off("event", fn);
}

export function recentEvents(n = 100) {
  return bus.recent.slice(0, n);
}

export function busCounters() {
  return { ...bus.counters, listeners: bus.emitter.listenerCount("event"), buffered: bus.recent.length };
}
