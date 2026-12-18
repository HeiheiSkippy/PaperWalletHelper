import type { TurboModule } from 'react-native';
import { TurboModuleRegistry } from 'react-native';

export interface Spec extends TurboModule {
  // 'empty' | 'locked' | 'open' | 'lost' | 'corrupt' | 'unknown-version' |
  // 'failed' (the key store could not be asked). Never asks for authentication.
  // 'empty' means no field at all, or only an unfinished create.
  state(): string;
  // Authenticates with the screen lock to unwrap the data key, then returns the
  // stored JSON (a store always holds a document, at least an empty list) and
  // the number of this opening.
  // Rejects with code 'cancelled' | 'failed' | 'busy' | 'lost' | 'corrupt' |
  // 'empty' | 'unknown-version'; a rejected open has opened nothing.
  // Refused while the app is in the background.
  open(title: string): Promise<{ session: number; text: string }>;
  // Makes the lock key and a new data key and stores an empty list; only when
  // the store is empty. Rejects with 'cancelled' | 'failed' | 'busy' | 'exists'.
  create(title: string): Promise<void>;
  // Decrypts what is on disk with the data key in memory; for reading back a save.
  // Throws when the store is not open or the stored value fails to decrypt.
  read(): string;
  // false when the store is not open or the value did not reach disk.
  save(json: string): boolean;
  // Forgets the data key and ends the open or create in progress as
  // 'cancelled'; a prompt that started before can no longer open the store.
  // Going to the background does the same. Returns once closed (a void
  // method would return before the native side ran).
  close(): boolean;
  // The number of the current opening, 0 when closed. A result whose number
  // is not current belongs to an opening that was closed since.
  session(): number;
  // Closes only if that opening is still the open one.
  closeSession(session: number): boolean;
  // Deletes the stored value and the lock key.
  erase(): boolean;
}

let cached: Spec | null = null;

export function collectStore(): Spec {
  if (cached === null) {
    cached = TurboModuleRegistry.getEnforcing<Spec>('CollectStore');
  }
  return cached;
}
