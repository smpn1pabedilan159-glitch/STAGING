import {
  onSnapshot,
  serverTimestamp,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type FirestoreError,
  type Query,
  type QuerySnapshot,
  type Unsubscribe,
} from 'firebase/firestore';
import { registerAuthTeardownHook, waitForAuthReady } from './auth';
import { auth, isNetworkOrOfflineError, verifyFirestoreConnection } from './firebase';

export type DataSyncState = 'idle' | 'saving' | 'saved' | 'error';

const activeListenerRegistry = new Map<string, Unsubscribe>();
const protectedListenerSet = new Set<Unsubscribe>();

export function registerProtectedListener(unsubscribe: Unsubscribe): Unsubscribe {
  protectedListenerSet.add(unsubscribe);
  return () => {
    protectedListenerSet.delete(unsubscribe);
    try {
      unsubscribe();
    } catch {
      // Ignore cleanup error
    }
  };
}

export function registerManagedListener(key: string, unsubscribe: Unsubscribe): () => void {
  const existing = activeListenerRegistry.get(key);
  if (existing) {
    try {
      existing();
    } catch {
      // Ignore cleanup error
    }
    activeListenerRegistry.delete(key);
  }
  activeListenerRegistry.set(key, unsubscribe);

  return () => {
    const current = activeListenerRegistry.get(key);
    if (current === unsubscribe) {
      activeListenerRegistry.delete(key);
    }
    try {
      unsubscribe();
    } catch {
      // Ignore cleanup error
    }
  };
}

export function clearAllManagedListeners(): void {
  for (const [, unsub] of activeListenerRegistry.entries()) {
    try {
      unsub();
    } catch {
      // Ignore cleanup error
    }
  }
  activeListenerRegistry.clear();

  for (const unsub of Array.from(protectedListenerSet)) {
    try {
      unsub();
    } catch {
      // Ignore cleanup error
    }
  }
  protectedListenerSet.clear();
}

registerAuthTeardownHook(clearAllManagedListeners);

export function subscribeRealtimeQuery<T = DocumentData>(
  subscriptionKey: string,
  buildQuery: (uid: string) => Query<T> | null,
  onNext: (snapshot: QuerySnapshot<T>) => void,
  onError?: (error: FirestoreError | Error) => void
): () => void {
  let cancelled = false;
  let innerUnsub: Unsubscribe | null = null;

  void waitForAuthReady()
    .then((user) => {
      if (cancelled) return;
      if (!user) {
        onError?.(new Error('Autentikasi Firebase belum aktif untuk berlangganan data.'));
        return;
      }

      const targetQuery = buildQuery(user.uid);
      if (!targetQuery) return;

      const rawUnsub = onSnapshot(
        targetQuery,
        (snapshot) => {
          if (!cancelled) {
            onNext(snapshot);
          }
        },
        (err) => {
          if (!cancelled && auth.currentUser) {
            if (isNetworkOrOfflineError(err)) {
              void verifyFirestoreConnection();
            }
            onError?.(err);
          }
        }
      );

      innerUnsub = registerManagedListener(subscriptionKey, rawUnsub);
    })
    .catch((err) => {
      if (!cancelled) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });

  return () => {
    cancelled = true;
    if (innerUnsub) {
      innerUnsub();
      innerUnsub = null;
    }
  };
}

export function subscribeRealtimeDocument<T = DocumentData>(
  subscriptionKey: string,
  buildDocRef: (uid: string) => DocumentReference<T> | null,
  onNext: (snapshot: DocumentSnapshot<T>) => void,
  onError?: (error: FirestoreError | Error) => void
): () => void {
  let cancelled = false;
  let innerUnsub: Unsubscribe | null = null;

  void waitForAuthReady()
    .then((user) => {
      if (cancelled) return;
      if (!user) {
        onError?.(new Error('Autentikasi Firebase belum aktif untuk membaca dokumen.'));
        return;
      }

      const targetRef = buildDocRef(user.uid);
      if (!targetRef) return;

      const rawUnsub = onSnapshot(
        targetRef,
        (snapshot) => {
          if (!cancelled) {
            onNext(snapshot);
          }
        },
        (err) => {
          if (!cancelled && auth.currentUser) {
            onError?.(err);
          }
        }
      );

      innerUnsub = registerManagedListener(subscriptionKey, rawUnsub);
    })
    .catch((err) => {
      if (!cancelled) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });

  return () => {
    cancelled = true;
    if (innerUnsub) {
      innerUnsub();
      innerUnsub = null;
    }
  };
}

export function getServerTimestampValue() {
  return serverTimestamp();
}

export function subscribeNetworkReconnect(
  onConnectivityChange: (online: boolean) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  const handleOnline = async () => {
    const check = await verifyFirestoreConnection();
    if (check.online && !auth.currentUser) {
      await waitForAuthReady().catch(() => null);
    }
    onConnectivityChange(check.online);
  };
  const handleOffline = () => {
    onConnectivityChange(false);
  };

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  };
}
