/**
 * Global holding slot for an external `.dance` file URI handed to the app
 * (e.g., from AirDrop, Files, WeChat via Linking / Expo Router).
 * Root layout writes via `setPendingOpenUri`; active screen consumes once via `takePendingOpenUri`
 * and subscribes for future URIs via `subscribePendingOpenUri`.
 */

export type PendingOpenListener = (uri: string | null) => void;

let pendingOpenUri: string | null = null;
const listeners = new Set<PendingOpenListener>();

function notify(): void {
  const current = pendingOpenUri;
  for (const listener of [...listeners]) {
    listener(current);
  }
}

export function setPendingOpenUri(uri: string | null): void {
  const normalized = typeof uri === "string" ? uri.trim() : "";
  const next = normalized.length > 0 ? normalized : null;
  if (next === pendingOpenUri) return;
  pendingOpenUri = next;
  notify();
}

export function peekPendingOpenUri(): string | null {
  return pendingOpenUri;
}

export function takePendingOpenUri(): string | null {
  const current = pendingOpenUri;
  if (current === null) return null;
  pendingOpenUri = null;
  notify();
  return current;
}

export function subscribePendingOpenUri(listener: PendingOpenListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
