// The collect sets as stored. Reading is strict: anything
// off is "corrupt" and never becomes an empty list.
import { normalizeAddress } from '../address';
import { SET_SIZE } from './limits';

export type CollectSet = { id: string; name: string; receiver: string; wallets: string[] };
export type Sets = { version: 1; sets: CollectSet[] };

export type SetsRead =
  | { kind: 'ok'; sets: CollectSet[] }
  | { kind: 'corrupt' }
  | { kind: 'unknown-version'; version: unknown };

export const MAX_SET_NAME = 24;
const ZERO = '0x0000000000000000000000000000000000000000';
const ID = /^[0-9a-f]{16}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => k in o);

// Stored addresses are written checksummed; anything else was not written by us.
function storedAddress(v: unknown): string | null {
  if (typeof v !== 'string') {
    return null;
  }
  const a = normalizeAddress(v);
  return a !== null && a === v && a.toLowerCase() !== ZERO ? a : null;
}

export type SetProblem =
  | 'bad-id'
  | 'duplicate-id'
  | 'bad-name'
  | 'bad-address'
  | 'size'
  | 'duplicate-wallet'
  | 'wallet-in-two-sets'
  | 'receiver-is-wallet';

// The rules every saved list must keep; null when it does.
export function checkSets(sets: CollectSet[]): SetProblem | null {
  const ids = new Set<string>();
  const owner = new Map<string, string>();
  const receivers = new Set(sets.map(s => s.receiver.toLowerCase()));
  for (const s of sets) {
    if (!ID.test(s.id)) {
      return 'bad-id';
    }
    if (ids.has(s.id)) {
      return 'duplicate-id';
    }
    ids.add(s.id);
    const name = s.name.trim();
    if (name.length === 0 || [...s.name].length > MAX_SET_NAME || name !== s.name) {
      return 'bad-name';
    }
    if (storedAddress(s.receiver) === null || s.wallets.some(w => storedAddress(w) === null)) {
      return 'bad-address';
    }
    if (s.wallets.length < 1 || s.wallets.length > SET_SIZE) {
      return 'size';
    }
    const inSet = new Set<string>();
    for (const w of s.wallets) {
      const k = w.toLowerCase();
      if (inSet.has(k)) {
        return 'duplicate-wallet';
      }
      inSet.add(k);
      if (owner.has(k) && owner.get(k) !== s.id) {
        return 'wallet-in-two-sets';
      }
      owner.set(k, s.id);
      if (receivers.has(k)) {
        return 'receiver-is-wallet';
      }
    }
  }
  return null;
}

export function readSets(text: string): SetsRead {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { kind: 'corrupt' };
  }
  if (!isObject(data)) {
    return { kind: 'corrupt' };
  }
  if (data.version !== 1) {
    return 'version' in data ? { kind: 'unknown-version', version: data.version } : { kind: 'corrupt' };
  }
  if (!onlyKeys(data, ['version', 'sets']) || !Array.isArray(data.sets)) {
    return { kind: 'corrupt' };
  }
  const sets: CollectSet[] = [];
  for (const s of data.sets) {
    if (!isObject(s) || !onlyKeys(s, ['id', 'name', 'receiver', 'wallets'])) {
      return { kind: 'corrupt' };
    }
    if (typeof s.id !== 'string' || typeof s.name !== 'string' || typeof s.receiver !== 'string' || !Array.isArray(s.wallets)) {
      return { kind: 'corrupt' };
    }
    if (!s.wallets.every((w): w is string => typeof w === 'string')) {
      return { kind: 'corrupt' };
    }
    sets.push({ id: s.id, name: s.name, receiver: s.receiver, wallets: [...s.wallets] });
  }
  return checkSets(sets) === null ? { kind: 'ok', sets } : { kind: 'corrupt' };
}

// Only a list that keeps every rule is ever written.
export function writeSets(sets: CollectSet[]): string {
  const problem = checkSets(sets);
  if (problem !== null) {
    throw new Error('refusing to store sets: ' + problem);
  }
  const doc: Sets = { version: 1, sets: sets.map(s => ({ id: s.id, name: s.name, receiver: s.receiver, wallets: [...s.wallets] })) };
  return JSON.stringify(doc);
}

// Where a 10mo wallet already sits, if anywhere (5.5: one set per wallet).
export function setOfWallet(sets: CollectSet[], wallet: string): CollectSet | null {
  const k = wallet.toLowerCase();
  return sets.find(s => s.wallets.some(w => w.toLowerCase() === k)) ?? null;
}

export function nextGroupName(sets: CollectSet[]): string {
  let n = 1;
  while (sets.some(s => s.name === `Group ${n}`)) {
    n++;
  }
  return `Group ${n}`;
}

// null when the name is empty or too long; the list given is not changed.
export function renameSet(sets: CollectSet[], id: string, name: string): CollectSet[] | null {
  const clean = name.trim();
  if (clean.length === 0 || [...clean].length > MAX_SET_NAME || !sets.some(s => s.id === id)) {
    return null;
  }
  return sets.map(s => (s.id === id ? { ...s, name: clean } : s));
}

// The rules of checkSets told while an address is entered, before any list is made.
export type EntryProblem =
  | { why: 'bad-address' }
  | { why: 'entered' } // already in the list being entered
  | { why: 'is-receiver' } // the receiver of this or another set
  | { why: 'in-set'; name: string };

export function receiverEntry(sets: CollectSet[], receiver: string): EntryProblem | null {
  const a = normalizeAddress(receiver);
  if (a === null || a.toLowerCase() === ZERO) {
    return { why: 'bad-address' };
  }
  const s = setOfWallet(sets, a);
  return s ? { why: 'in-set', name: s.name } : null;
}

export function walletEntry(sets: CollectSet[], receiver: string, entered: string[], wallet: string): EntryProblem | null {
  const a = normalizeAddress(wallet);
  if (a === null || a.toLowerCase() === ZERO) {
    return { why: 'bad-address' };
  }
  const is = (x: string) => x.toLowerCase() === a.toLowerCase();
  if (is(receiver) || sets.some(s => is(s.receiver))) {
    return { why: 'is-receiver' };
  }
  if (entered.some(is)) {
    return { why: 'entered' };
  }
  const s = setOfWallet(sets, a);
  return s ? { why: 'in-set', name: s.name } : null;
}

export const freeSlots = (s: CollectSet) => SET_SIZE - s.wallets.length;
