import { Transaction } from 'micro-eth-signer';
import { normalizeAddress, sameAddress } from '../address';
import { CollectBundle } from '../qr';
import { BundleError, RefusalReason } from './bundle';
import { MAX_ALLOWANCE } from './limits';
import { MOVN_ADDRESS } from './plan';

// What a transaction of a refused batch tries to do, read without trusting
// it, so the signer can show which one is wrong and why.

export type TxFacts =
  | { action: 'approve'; from: string; spender: string; amount: bigint | 'unlimited' }
  | { action: 'collect'; from: string; owner: string; to: string; amount: bigint }
  | { action: 'transfer'; from: string; to: string; amount: bigint }
  | { action: 'bnb'; from: string; to: string; amount: bigint }
  | { action: 'call'; from: string; contract: string }
  | { action: 'unreadable'; from: string | null };

export type Refusal = {
  reason: RefusalReason;
  // The transaction it is about, counted from 1, and how many there are; null
  // when the batch as a whole is wrong (its header, list, order or size).
  at: { number: number; of: number; facts: TxFacts } | null;
};

const word = (data: string, k: number) => data.slice(8 + 64 * k, 8 + 64 * (k + 1));
// An address word with anything in its top 12 bytes is not an address.
const wordAddress = (w: string) => (w.startsWith('0'.repeat(24)) ? normalizeAddress('0x' + w.slice(24)) : null);

export function describeTx(from: string, unsigned: Uint8Array): TxFacts {
  const sender = normalizeAddress(from);
  try {
    const raw = Transaction.fromBytes(unsigned).raw as { to?: string; value?: bigint; data?: string };
    const to = normalizeAddress(raw.to ?? '');
    const data = (raw.data ?? '').replace(/^0x/, '').toLowerCase();
    if (!sender || !to) {
      return { action: 'unreadable', from: sender };
    }
    if (data === '') {
      return { action: 'bnb', from: sender, to, amount: raw.value ?? 0n };
    }
    if (!sameAddress(to, MOVN_ADDRESS)) {
      return { action: 'call', from: sender, contract: to };
    }
    // Only exact, well-formed calls are named; anything else is shown as a call.
    const selector = data.slice(0, 8);
    if (selector === '095ea7b3' && data.length === 8 + 128) {
      const spender = wordAddress(word(data, 0));
      const amount = BigInt('0x' + word(data, 1));
      if (spender) {
        return { action: 'approve', from: sender, spender, amount: amount === MAX_ALLOWANCE ? 'unlimited' : amount };
      }
    }
    if (selector === '23b872dd' && data.length === 8 + 192) {
      const owner = wordAddress(word(data, 0));
      const target = wordAddress(word(data, 1));
      if (owner && target) {
        return { action: 'collect', from: sender, owner, to: target, amount: BigInt('0x' + word(data, 2)) };
      }
    }
    if (selector === 'a9059cbb' && data.length === 8 + 128) {
      const target = wordAddress(word(data, 0));
      if (target) {
        return { action: 'transfer', from: sender, to: target, amount: BigInt('0x' + word(data, 1)) };
      }
    }
    return { action: 'call', from: sender, contract: to };
  } catch {
    return { action: 'unreadable', from: sender };
  }
}

export function explainRefusal(bundle: CollectBundle, e: BundleError): Refusal {
  const i = e.index;
  if (i === undefined || i < 0 || i >= bundle.txs.length) {
    return { reason: e.reason, at: null };
  }
  const tx = bundle.txs[i];
  return { reason: e.reason, at: { number: i + 1, of: bundle.txs.length, facts: describeTx(tx.from, tx.unsigned) } };
}

// What the user is told. Risks a user should know are said in words; every
// other cause is one sentence, and the exact cause is only the error code.
const USER_REASONS: ReadonlySet<RefusalReason> = new Set<RefusalReason>(['collect-to', 'approve-spender', 'transfer', 'topup-to', 'topup-amount']);

export function userReason(r: RefusalReason): RefusalReason | 'invalid' {
  return USER_REASONS.has(r) ? r : 'invalid';
}

// The reason the refused screen tells, and only when the transaction it shows
// reads as that kind; otherwise nothing of it is shown as fact.
const SHOWS: Partial<Record<RefusalReason, TxFacts['action']>> = {
  'collect-to': 'collect',
  'approve-spender': 'approve',
  transfer: 'transfer',
  'topup-to': 'bnb',
  'topup-amount': 'bnb',
};
export function toldReason(refusal: Refusal): RefusalReason | 'invalid' {
  const r = userReason(refusal.reason);
  return r !== 'invalid' && refusal.at !== null && SHOWS[r] === refusal.at.facts.action ? r : 'invalid';
}
