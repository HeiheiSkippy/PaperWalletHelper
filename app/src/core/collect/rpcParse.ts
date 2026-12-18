// Reading JSON-RPC replies for the collect feature. Anything malformed or new
// is an error, never an empty answer or a refusal.
import { Receipt } from './finality';
import { SubmitReply } from './txState';

export type Envelope =
  | { kind: 'result'; value: unknown }
  | { kind: 'error'; code: number; message: string }
  | { kind: 'garbled' };

const QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const DATA = /^0x(?:[0-9a-fA-F]{2})*$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function quantity(v: unknown): bigint | null {
  return typeof v === 'string' && QUANTITY.test(v) ? BigInt(v) : null;
}
const hash32 = (v: unknown): string | null => (typeof v === 'string' && HASH.test(v) ? v : null);
const address = (v: unknown): string | null => (typeof v === 'string' && ADDRESS.test(v) ? v : null);
const data = (v: unknown): string | null => (typeof v === 'string' && DATA.test(v) ? v : null);

// The reply must be JSON-RPC 2.0 for exactly the request we sent.
export function envelope(body: unknown, id: number): Envelope {
  if (!isObject(body) || body.jsonrpc !== '2.0' || body.id !== id) {
    return { kind: 'garbled' };
  }
  const hasResult = 'result' in body;
  const hasError = 'error' in body;
  if (hasResult === hasError) {
    return { kind: 'garbled' };
  }
  if (hasError) {
    const e = body.error;
    // JSON-RPC requires an integer code; without one the reply is not read at all.
    if (!isObject(e) || typeof e.message !== 'string' || !Number.isInteger(e.code)) {
      return { kind: 'garbled' };
    }
    return { kind: 'error', code: e.code as number, message: e.message };
  }
  return { kind: 'result', value: body.result };
}

// Only refusals that prove the node did not keep the transaction. "already
// known", "nonce too low" and every message not listed stay unclear.
const KNOWN_REFUSALS = [
  'insufficient funds for gas * price + value',
  'replacement transaction underpriced',
  'transaction underpriced',
  'intrinsic gas too low',
  'exceeds block gas limit',
  'invalid sender',
];

export function isKnownRefusal(message: string): boolean {
  const m = message.trim().toLowerCase();
  return KNOWN_REFUSALS.some(k => m === k || m.startsWith(k + ':'));
}

export function submitReply(env: Envelope, expectedHash: string): SubmitReply {
  if (env.kind === 'result') {
    const h = hash32(env.value);
    return h !== null && same(h, expectedHash) ? 'expected-hash' : 'unclear';
  }
  if (env.kind === 'error') {
    return isKnownRefusal(env.message) ? 'known-refusal' : 'unclear';
  }
  return 'unclear';
}

export function receipt(env: Envelope, txHash: string): Receipt | null | 'error' {
  if (env.kind !== 'result') {
    return 'error';
  }
  const r = env.value;
  if (r === null) {
    return null;
  }
  if (!isObject(r)) {
    return 'error';
  }
  const h = hash32(r.transactionHash);
  const block = quantity(r.blockNumber);
  const blockHash = hash32(r.blockHash);
  if (h === null || !same(h, txHash) || block === null || blockHash === null) {
    return 'error';
  }
  if (r.status !== '0x1' && r.status !== '0x0') {
    return 'error';
  }
  return { ok: r.status === '0x1', block, blockHash };
}

// eth_getTransactionByHash: in a pool when known with no block yet.
export function knownByHash(env: Envelope, txHash: string): { seen: boolean; pending: boolean } | 'error' {
  if (env.kind !== 'result') {
    return 'error';
  }
  const t = env.value;
  if (t === null) {
    return { seen: false, pending: false };
  }
  if (!isObject(t)) {
    return 'error';
  }
  const h = hash32(t.hash);
  if (h === null || !same(h, txHash)) {
    return 'error';
  }
  if (t.blockNumber === null) {
    return { seen: true, pending: true };
  }
  return quantity(t.blockNumber) === null ? 'error' : { seen: true, pending: false };
}

export type BlockHead = { number: bigint; hash: string };

export function blockHead(env: Envelope): BlockHead | 'error' {
  if (env.kind !== 'result' || !isObject(env.value)) {
    return 'error';
  }
  const number = quantity(env.value.number);
  const hash = hash32(env.value.hash);
  return number === null || hash === null ? 'error' : { number, hash };
}

// A state read by block hash. The node prunes old state: "missing trie node"
// means H must be chosen again, not that the value is zero.
export type StateRead<T> = { ok: true; value: T } | { ok: false; why: 'state-gone' | 'error' };

const stateGone = (env: Envelope) => env.kind === 'error' && /missing trie node/i.test(env.message);

export function stateQuantity(env: Envelope): StateRead<bigint> {
  if (env.kind === 'result') {
    const q = quantity(env.value);
    return q === null ? { ok: false, why: 'error' } : { ok: true, value: q };
  }
  return { ok: false, why: stateGone(env) ? 'state-gone' : 'error' };
}

// eth_call returning one 32-byte word.
export function stateWord(env: Envelope): StateRead<bigint> {
  if (env.kind === 'result') {
    const d = data(env.value);
    return d === null || d.length !== 66 ? { ok: false, why: 'error' } : { ok: true, value: BigInt(d) };
  }
  return { ok: false, why: stateGone(env) ? 'state-gone' : 'error' };
}

export function stateBool(env: Envelope): StateRead<boolean> {
  const w = stateWord(env);
  if (!w.ok) {
    return w;
  }
  return w.value === 0n || w.value === 1n ? { ok: true, value: w.value === 1n } : { ok: false, why: 'error' };
}

export type PoolEntry = {
  hash: string;
  from: string;
  to: string | null;
  nonce: bigint;
  value: bigint;
  gasPrice: bigint;
  input: string;
  chainId: bigint | null;
  queued: boolean;
};

// txpool_contentFrom(sender). Not supported, failed or odd: 'error', never empty.
export function poolContentFrom(env: Envelope, sender: string): PoolEntry[] | 'error' {
  if (env.kind !== 'result' || !isObject(env.value)) {
    return 'error';
  }
  const out: PoolEntry[] = [];
  for (const part of ['pending', 'queued'] as const) {
    const group = env.value[part];
    if (!isObject(group)) {
      return 'error';
    }
    for (const [key, t] of Object.entries(group)) {
      if (!/^\d+$/.test(key) || !isObject(t)) {
        return 'error';
      }
      const hash = hash32(t.hash);
      const from = address(t.from);
      const nonce = quantity(t.nonce);
      const value = quantity(t.value);
      const gasPrice = quantity(t.gasPrice);
      const input = data(t.input);
      const to = t.to === null ? null : address(t.to);
      const chainId = t.chainId === undefined || t.chainId === null ? null : quantity(t.chainId);
      if (hash === null || from === null || nonce === null || value === null || gasPrice === null || input === null ||
        (t.to !== null && to === null) || (t.chainId !== undefined && t.chainId !== null && chainId === null)) {
        return 'error';
      }
      if (!same(from, sender) || BigInt(key) !== nonce) {
        return 'error';
      }
      out.push({ hash, from, to, nonce, value, gasPrice, input, chainId, queued: part === 'queued' });
    }
  }
  return out;
}
