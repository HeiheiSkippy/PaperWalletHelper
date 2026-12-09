import { Transaction } from 'micro-eth-signer';
import { sameAddress } from '../address';
import { addressOfKey, wipe } from '../key';
import type { EvmBatchTx } from '../qr';
import { EvmFinal, attachSignature } from './broadcast';
import { EvmAsset, EvmError, EvmView, readSend } from './send';
import { EvmSignature } from './sign';

// A multi-recipient send: one wallet, one asset, 2 to 10 recipients, one
// transaction each with consecutive nonces.
export const MIN_SEND_BATCH = 2;
export const MAX_SEND_BATCH = 10;

export type EvmBatchView = {
  from: string;
  asset: EvmAsset;
  gasPrice: bigint;
  items: EvmView[];
  total: bigint;
  maxFee: bigint;
};

function fail(code: EvmError['code'], message: string, index?: number): never {
  throw new EvmError(code, message, index);
}

export function readSendBatch(txs: EvmBatchTx[]): EvmBatchView {
  if (txs.length < MIN_SEND_BATCH || txs.length > MAX_SEND_BATCH) {
    fail('batch', `${txs.length} transactions is out of range`);
  }
  const from = txs[0].from;
  const items = txs.map(({ unsigned }, i) => {
    try {
      return readSend(unsigned);
    } catch (e) {
      if (e instanceof EvmError) {
        fail(e.code, e.message, i);
      }
      throw e;
    }
  });
  const first = items[0];
  items.forEach((item, i) => {
    if (!sameAddress(txs[i].from, from) || item.asset !== first.asset || item.gasPrice !== first.gasPrice) {
      fail('batch', 'sender, asset and gas price must be the same', i);
    }
    if (item.nonce !== first.nonce + BigInt(i)) {
      fail('nonce', 'nonces must follow one another', i);
    }
    if (sameAddress(item.to, from)) {
      fail('self', 'recipient is the sending wallet', i);
    }
    if (items.slice(0, i).some(other => sameAddress(other.to, item.to))) {
      fail('duplicate', 'same recipient twice', i);
    }
  });
  return {
    from,
    asset: first.asset,
    gasPrice: first.gasPrice,
    items,
    total: items.reduce((sum, item) => sum + item.amount, 0n),
    maxFee: items.reduce((sum, item) => sum + item.maxFee, 0n),
  };
}

// Checks the whole batch before touching the key, signs every transaction,
// and wipes the key once at the end. Nothing is returned unless all are signed.
export function signSendBatch(
  txs: EvmBatchTx[],
  key: Uint8Array,
): { view: EvmBatchView; signatures: EvmSignature[] } {
  try {
    const view = readSendBatch(txs);
    if (!sameAddress(addressOfKey(key), view.from)) {
      fail('wrong-key', 'key does not belong to the sending wallet');
    }
    const signatures = txs.map(({ unsigned }, i) => {
      const signed = Transaction.fromBytes(unsigned).signBy(key, false);
      const { r, s, yParity } = signed.raw as { r?: bigint; s?: bigint; yParity?: number };
      if (r === undefined || s === undefined || yParity === undefined || !sameAddress(signed.sender, view.from)) {
        fail('signature', 'signing did not produce a valid signature', i);
      }
      return { r, s, yParity };
    });
    return { view, signatures };
  } finally {
    wipe(key);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// Every signature is checked before any transaction is returned for sending.
export function attachBatch(
  txs: EvmBatchTx[],
  batchHash: Uint8Array,
  signed: { batchHash: Uint8Array; signatures: EvmSignature[] },
): EvmFinal[] {
  if (!sameBytes(signed.batchHash, batchHash)) {
    fail('different', 'signatures are for another batch');
  }
  if (signed.signatures.length !== txs.length) {
    fail('different', 'signature count does not match');
  }
  return txs.map(({ from, unsigned }, i) => {
    try {
      return attachSignature(unsigned, signed.signatures[i], from);
    } catch (e) {
      if (e instanceof EvmError) {
        fail(e.code, e.message, i);
      }
      throw e;
    }
  });
}
