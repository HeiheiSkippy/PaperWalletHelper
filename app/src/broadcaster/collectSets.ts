// Opening and saving the collect sets through the encrypted store. A lost key,
// a cancelled prompt and a corrupt value are kept apart: only the user's
// confirmation after "lost" erases anything.
import { CollectSet, readSets, writeSets } from '../core/collect/setStore';
import { Spec, collectStore } from '../specs/NativeCollectStore';

export type Opened =
  | { kind: 'ok'; sets: CollectSet[]; session: number } // drop the copy when this opening ends
  | { kind: 'empty' } // nothing stored yet
  | { kind: 'cancelled' } // the user closed the prompt: still locked
  | { kind: 'failed' } // could not authenticate or reach the key now, or busy: still locked
  | { kind: 'lost' } // the screen lock was removed: the key is gone
  | { kind: 'corrupt' } // the value does not decrypt or does not pass the checks
  | { kind: 'unknown-version' };

// The native side caps the plain text at 32 KiB as well.
const MAX_TEXT = 32 * 1024;

const codeOf = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');

const REPORTED = ['cancelled', 'lost', 'corrupt', 'empty', 'unknown-version'] as const;
const reported = (code: string): Opened =>
  (REPORTED as readonly string[]).includes(code) ? ({ kind: code } as Opened) : { kind: 'failed' };

// Closes only the opening this call holds, never one that started since.
function closeOwn(store: Spec, session: number) {
  try {
    store.closeSession(session);
  } catch {
    // Nothing more to do: the store refuses reads once it is not open.
  }
}

export async function openSets(title: string, store: Spec = collectStore()): Promise<Opened> {
  let state: string;
  let session: number;
  let text: string;
  try {
    state = store.state();
    if (state === 'empty' || state === 'lost' || state === 'corrupt' || state === 'unknown-version' || state === 'failed') {
      return { kind: state };
    }
    if (state === 'open') {
      session = store.session();
      try {
        text = store.read();
      } catch (e) {
        // The opening this call found cannot be read: close it.
        closeOwn(store, session);
        return reported(codeOf(e));
      }
    } else {
      try {
        ({ session, text } = await store.open(title));
      } catch (e) {
        // A refused open has already ended on the native side and opened
        // nothing. Closing here could end another open that started since.
        return reported(codeOf(e));
      }
    }
    // Closed (the app went to the background) or opened again while this
    // result was on its way: it is not the current one.
    if (session === 0 || store.session() !== session) {
      return { kind: 'cancelled' };
    }
  } catch {
    return { kind: 'failed' };
  }
  // A store always holds a document; an empty value is corruption.
  if (typeof text !== 'string' || text === '' || text.length > MAX_TEXT) {
    closeOwn(store, session);
    return { kind: 'corrupt' };
  }
  const r = readSets(text);
  if (r.kind !== 'ok') {
    closeOwn(store, session);
    return r.kind === 'corrupt' ? { kind: 'corrupt' } : { kind: 'unknown-version' };
  }
  return { ...r, session };
}

export type Saved = 'saved' | 'not-open' | 'not-written';

// Writes the whole list, then decrypts it back and compares, so the caller
// knows it is on disk before moving on.
export function saveSets(sets: CollectSet[], store: Spec = collectStore()): Saved {
  // A list that breaks a rule throws before anything is written.
  const text = writeSets(sets);
  try {
    if (store.state() !== 'open') {
      return 'not-open';
    }
    if (!store.save(text)) {
      return 'not-written';
    }
    return store.read() === text ? 'saved' : 'not-written';
  } catch {
    return 'not-written';
  }
}

// For an empty store: makes the keys with one authentication.
export async function createStore(title: string, store: Spec = collectStore()): Promise<'created' | 'cancelled' | 'failed' | 'exists'> {
  try {
    const state = store.state();
    if (state !== 'empty') {
      return state === 'failed' ? 'failed' : 'exists';
    }
    await store.create(title);
    return 'created';
  } catch (e) {
    const code = codeOf(e);
    return code === 'cancelled' || code === 'exists' ? code : 'failed';
  }
}
