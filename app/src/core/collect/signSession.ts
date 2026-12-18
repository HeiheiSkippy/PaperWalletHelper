import { Transaction, addr } from 'micro-eth-signer';
import { sameAddress } from '../address';
import type { EvmSignature } from '../evm/sign';
import { addressOfKey, wipe } from '../key';
import { CollectBundle, collectBatchHash } from '../qr';
import { BundleView, attachBundle, verifyBundle } from './bundle';

// Offline signing of one collect batch with several keys.

export type KeyNeed = { address: string; role: 'receiver' | 'wallet'; done: boolean };

export type AddKeyResult =
  | { ok: true; address: string; signed: number }
  | { ok: false; code: 'already'; address: string }
  | { ok: false; code: 'bad-key' | 'not-needed' | 'receiver-first' | 'ended' | 'failed' };

// null where a wallet was left out of a revoke.
export type SignedBatch = { batchHash: Uint8Array; signatures: (EvmSignature | null)[] };

export type SigningSession = {
  view: BundleView;
  needs(): KeyNeed[];
  addKey(key: Uint8Array): AddKeyResult;
  // The whole result once every key is in, then the session ends.
  result(): SignedBatch | null;
  // The unread wallets a revoke may go on without; none until one is read.
  leavable(): string[];
  // The result without them, only if wallets names exactly those; then the
  // session ends.
  resultWithout(wallets: string[]): SignedBatch | null;
  discard(): void;
  ended(): boolean;
};

function copyBundle(b: CollectBundle): CollectBundle {
  return {
    header: { ...b.header, wallets: [...b.header.wallets] },
    txs: b.txs.map(t => ({ from: t.from, unsigned: Uint8Array.from(t.unsigned) })),
  };
}

export function startSigning(input: CollectBundle): SigningSession {
  const bundle = copyBundle(input);
  // The view handed out is a separate result, so changing it cannot change
  // which key signs which transaction.
  const view = verifyBundle(bundle);
  const shown = verifyBundle(copyBundle(bundle));
  const hash = collectBatchHash(bundle);

  const needs: KeyNeed[] = [];
  if (view.work !== 'revoke' || view.receiver !== null) {
    needs.push({ address: view.receiver as string, role: 'receiver', done: false });
  }
  if (view.work !== 'collect') {
    needs.push(...view.wallets.map(address => ({ address, role: 'wallet' as const, done: false })));
  }

  let signatures: (EvmSignature | null)[] = bundle.txs.map(() => null);
  let over = false;
  const end = () => {
    over = true;
    signatures = [];
  };

  const addKey = (key: Uint8Array): AddKeyResult => {
    try {
      if (over) {
        return { ok: false, code: 'ended' };
      }
      if (key.length !== 32 || !addr.isValidPrivateKey(key)) {
        return { ok: false, code: 'bad-key' };
      }
      const address = addressOfKey(key);
      const need = needs.find(n => sameAddress(n.address, address));
      if (!need) {
        return { ok: false, code: 'not-needed' };
      }
      if (need.done) {
        return { ok: false, code: 'already', address: need.address };
      }
      const receiver = needs.find(n => n.role === 'receiver');
      if (receiver && !receiver.done && need !== receiver) {
        return { ok: false, code: 'receiver-first' };
      }
      let signed = 0;
      bundle.txs.forEach(({ unsigned }, i) => {
        if (!sameAddress(view.items[i].from, address)) {
          return;
        }
        // Deterministic nonces: no dependence on the platform random source.
        const tx = Transaction.fromBytes(unsigned).signBy(key, false);
        const { r, s, yParity } = tx.raw as { r?: bigint; s?: bigint; yParity?: number };
        if (r === undefined || s === undefined || yParity === undefined || !sameAddress(tx.sender, address)) {
          throw new Error('signing did not produce a valid signature');
        }
        signatures[i] = { r, s, yParity };
        signed++;
      });
      need.done = true;
      return { ok: true, address: need.address, signed };
    } catch {
      // The rejections above happen before any signing and leave the session
      // as it was; anything unexpected drops every partial signature.
      end();
      return { ok: false, code: 'failed' };
    } finally {
      wipe(key);
    }
  };

  const finish = (): SignedBatch | null => {
    const out: SignedBatch = { batchHash: Uint8Array.from(hash), signatures: signatures.map(s => (s === null ? null : { ...s })) };
    try {
      // The broadcaster's own check, run here first: every signature must
      // recover to the wallet that sends that transaction.
      attachBundle(bundle, out);
    } catch {
      end();
      return null;
    }
    end();
    return out;
  };

  const result = (): SignedBatch | null =>
    over || needs.some(n => !n.done) || signatures.some(s => s === null) ? null : finish();

  const leavable = (): string[] =>
    !over && view.work === 'revoke' && needs.some(n => n.role === 'wallet' && n.done)
      ? needs.filter(n => !n.done).map(n => n.address)
      : [];

  const resultWithout = (wallets: string[]): SignedBatch | null => {
    const left = leavable();
    const same = left.length === wallets.length && left.every(a => wallets.some(w => sameAddress(a, w)));
    return left.length > 0 && same ? finish() : null;
  };

  return {
    view: shown,
    needs: () => needs.map(n => ({ ...n })),
    addKey,
    result,
    leavable,
    resultWithout,
    discard: end,
    ended: () => over,
  };
}
