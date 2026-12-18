import { keccak_256 } from '@noble/hashes/sha3.js';
import { UR, URDecoder, UREncoder } from '@ngraveio/bc-ur';
import { Buffer } from 'buffer';
import { normalizeAddress } from './address';
import { CborError, CborValue, decodeCbor, encodeCbor } from './cbor';
import { EvmSignature } from './evm/sign';

// BTC and BMB travel as the standard crypto-psbt UR. EVM data travels as a
// bytes UR holding this app's own small record: a magic, a kind byte, then
// the body.
const PSBT_TYPE = 'crypto-psbt';
const BYTES_TYPE = 'bytes';
// EIP-4527, as sent by wallets that pair with a QR hardware signer.
const SIGN_REQUEST_TYPE = 'eth-sign-request';
const SIGNATURE_TYPE = 'eth-signature';
const DATA_TYPE_LEGACY_TX = 1n;
const UUID_TAG = 37;
const MAGIC = [0x42, 0x50, 0x57, 0x01]; // "BPW" v1
const KIND_EVM_TX = 0x01;
const KIND_EVM_SIG = 0x02;
const KIND_EVM_BATCH = 0x03;
const KIND_EVM_SIGS = 0x04;
const KIND_EVM_SIGS_PART = 0x05;
// The purpose byte is written by the broadcaster, so it is never trusted on
// its own. 0x01 (a send to several recipients) is no longer accepted.
const PURPOSE_COLLECT = 0x02;
const MAX_BATCH_TX_LENGTH = 512;
const SIG_LENGTH = 32 + 32 + 1;

// A 34KB PSBT at 600 bytes every 200ms reads in about 12s on a Galaxy Note8.
const PSBT_PART_LENGTH = 600;
export const QR_FRAME_MS = 200;
const BYTES_PART_LENGTH = 200;
// Caps on what one scan may collect, so a QR that never completes cannot
// grow memory without end. 500 pieces of 600 bytes is far above any PSBT
// this app builds.
const MAX_PIECES = 500;
const MAX_PARTS_SEEN = MAX_PIECES * 4;

export type QrPayload =
  | { kind: 'psbt'; psbt: Uint8Array }
  // request is set when the transaction came as an eth-sign-request; the
  // answer then goes back as an eth-signature.
  | { kind: 'evm-tx'; from: string; unsigned: Uint8Array; request?: { id: Uint8Array | null } }
  | { kind: 'evm-sig'; txHash: Uint8Array; signature: EvmSignature }
  | { kind: 'eth-sig'; requestId: Uint8Array | null; chainId: bigint; signature: EvmSignature }
  | { kind: 'collect-batch'; bundle: CollectBundle }
  // One place per transaction of the batch; null where the signer left one out.
  | { kind: 'evm-sigs'; batchHash: Uint8Array; signatures: (EvmSignature | null)[] };

export type EvmBatchTx = { from: string; unsigned: Uint8Array };

export type CollectWork = 'register' | 'collect' | 'revoke';

// receiver is R, other is O (the spender a revoke sets to zero).
export type CollectHeader = { work: CollectWork; receiver: string | null; other: string | null; wallets: string[] };

export type CollectBundle = { header: CollectHeader; txs: EvmBatchTx[] };

export type QrErrorCode = 'not-ur' | 'wrong-type' | 'broken' | 'not-this-app';

export class QrError extends Error {
  constructor(readonly code: QrErrorCode, message: string) {
    super(message);
    this.name = 'QrError';
  }
}

function toBig(bytes: Uint8Array): bigint {
  return BigInt('0x' + Buffer.from(bytes).toString('hex'));
}

function toBytes32(value: bigint): Uint8Array {
  const hex = value.toString(16);
  if (hex.length > 64) {
    throw new QrError('broken', 'value does not fit 32 bytes');
  }
  return Uint8Array.from(Buffer.from(hex.padStart(64, '0'), 'hex'));
}

export function evmTxHash(unsigned: Uint8Array): Uint8Array {
  return keccak_256(unsigned);
}

// v carries the EIP-155 value (chainId * 2 + 35 + yParity), as a legacy
// transaction stores it.
function encodeEthSignature(payload: Extract<QrPayload, { kind: 'eth-sig' }>): Uint8Array {
  const { r, s, yParity } = payload.signature;
  if (yParity !== 0 && yParity !== 1) {
    throw new QrError('broken', 'bad signature record');
  }
  let vHex = (payload.chainId * 2n + 35n + BigInt(yParity)).toString(16);
  if (vHex.length % 2) {
    vHex = '0' + vHex;
  }
  const signature = Uint8Array.from([...toBytes32(r), ...toBytes32(s), ...Buffer.from(vHex, 'hex')]);
  const map = new Map<CborValue, CborValue>();
  if (payload.requestId) {
    map.set(1n, { tag: UUID_TAG, value: payload.requestId });
  }
  map.set(2n, signature);
  return encodeCbor(map);
}

function decodeSignRequest(cbor: Uint8Array): QrPayload {
  let value: CborValue;
  try {
    value = decodeCbor(cbor);
  } catch (e) {
    if (e instanceof CborError) {
      throw new QrError('broken', e.message);
    }
    throw e;
  }
  if (!(value instanceof Map)) {
    throw new QrError('not-this-app', 'sign request is not a map');
  }
  const signData = value.get(2n);
  const dataType = value.get(3n) ?? DATA_TYPE_LEGACY_TX;
  const address = value.get(6n);
  if (!(signData instanceof Uint8Array) || signData.length === 0) {
    throw new QrError('not-this-app', 'sign request has no transaction');
  }
  if (dataType !== DATA_TYPE_LEGACY_TX) {
    throw new QrError('not-this-app', `sign request data type ${String(dataType)} is not a legacy transaction`);
  }
  const from =
    address instanceof Uint8Array && address.length === 20
      ? normalizeAddress('0x' + Buffer.from(address).toString('hex'))
      : null;
  if (!from) {
    throw new QrError('not-this-app', 'sign request has no address');
  }
  let id: Uint8Array | null = null;
  const tagged = value.get(1n);
  if (tagged !== undefined) {
    const raw = tagged !== null && typeof tagged === 'object' && 'tag' in tagged ? tagged.value : tagged;
    if (!(raw instanceof Uint8Array) || raw.length > 64) {
      throw new QrError('not-this-app', 'bad request id');
    }
    id = raw;
  }
  return { kind: 'evm-tx', from, unsigned: signData, request: { id } };
}

// The collect batch: purpose 0x02, then the header the signer checks against
// the transactions. Decoding checks only the layout; the meaning is checked
// by core/collect/bundle.ts.
const WORKS: Record<CollectWork, number> = { register: 0x01, collect: 0x02, revoke: 0x03 };

function addressBytes(address: string): number[] {
  const normal = normalizeAddress(address);
  if (!normal) {
    throw new QrError('broken', 'bad address');
  }
  return [...Buffer.from(normal.slice(2), 'hex')];
}

export function collectRecord(bundle: CollectBundle): Uint8Array {
  const { header, txs } = bundle;
  if (txs.length < 1 || txs.length > 255 || header.wallets.length < 1 || header.wallets.length > 255) {
    throw new QrError('broken', 'bad batch size');
  }
  const optional = (a: string | null) => (a === null ? [0] : [1, ...addressBytes(a)]);
  const out: number[] = [
    ...MAGIC,
    KIND_EVM_BATCH,
    PURPOSE_COLLECT,
    WORKS[header.work],
    ...optional(header.receiver),
    ...optional(header.other),
    header.wallets.length,
    ...header.wallets.flatMap(addressBytes),
    txs.length,
  ];
  for (const { from, unsigned } of txs) {
    if (unsigned.length < 1 || unsigned.length > MAX_BATCH_TX_LENGTH) {
      throw new QrError('broken', 'bad batch item');
    }
    out.push(...addressBytes(from), Math.floor(unsigned.length / 256), unsigned.length % 256, ...unsigned);
  }
  return Uint8Array.from(out);
}

// The signature batch names the request by this hash, taken over the whole
// record so the header, the work and the order are covered too.
export function collectBatchHash(bundle: CollectBundle): Uint8Array {
  return keccak_256(collectRecord(bundle));
}

function decodeBatch(bytes: Uint8Array): QrPayload {
  const body = bytes.slice(MAGIC.length + 1);
  if (body.length < 1 || body[0] !== PURPOSE_COLLECT) {
    throw new QrError('not-this-app', `unknown batch purpose ${body[0]}`);
  }
  let at = 1;
  const need = (n: number) => {
    if (at + n > body.length) {
      throw new QrError('broken', 'batch is cut');
    }
  };
  const byte = () => {
    need(1);
    return body[at++];
  };
  const address = () => {
    need(20);
    const a = normalizeAddress('0x' + Buffer.from(body.slice(at, at + 20)).toString('hex'));
    at += 20;
    if (!a) {
      throw new QrError('broken', 'bad address');
    }
    return a;
  };
  const optional = () => {
    const flag = byte();
    if (flag > 1) {
      throw new QrError('broken', 'bad presence flag');
    }
    return flag === 1 ? address() : null;
  };
  const workByte = byte();
  const work = (Object.keys(WORKS) as CollectWork[]).find(w => WORKS[w] === workByte);
  if (!work) {
    throw new QrError('not-this-app', `unknown collect work ${workByte}`);
  }
  const receiver = optional();
  const other = optional();
  const walletCount = byte();
  const wallets = Array.from({ length: walletCount }, address);
  const count = byte();
  const txs: EvmBatchTx[] = [];
  for (let i = 0; i < count; i++) {
    const from = address();
    need(2);
    const length = body[at] * 256 + body[at + 1];
    at += 2;
    if (length < 1 || length > MAX_BATCH_TX_LENGTH) {
      throw new QrError('broken', 'bad batch item');
    }
    need(length);
    txs.push({ from, unsigned: body.slice(at, at + length) });
    at += length;
  }
  if (walletCount === 0 || count === 0 || at !== body.length) {
    throw new QrError('broken', 'batch size does not match');
  }
  return { kind: 'collect-batch', bundle: { header: { work, receiver, other, wallets }, txs } };
}

function readSig(body: Uint8Array, at: number): EvmSignature {
  if (body[at + 64] > 1) {
    throw new QrError('broken', 'bad signature record');
  }
  return { r: toBig(body.slice(at, at + 32)), s: toBig(body.slice(at + 32, at + 64)), yParity: body[at + 64] };
}

function decodeSigs(body: Uint8Array): QrPayload {
  const count = body.length < 33 ? 0 : body[32];
  if (count === 0 || body.length !== 33 + count * SIG_LENGTH) {
    throw new QrError('broken', 'signature batch size does not match');
  }
  const signatures = Array.from({ length: count }, (_, i) => readSig(body, 33 + i * SIG_LENGTH));
  return { kind: 'evm-sigs', batchHash: body.slice(0, 32), signatures };
}

// A batch signed only in part: each signature follows a presence byte. A full
// or an empty one is refused, so no result has two records.
function decodePartSigs(body: Uint8Array): QrPayload {
  const count = body.length < 33 ? 0 : body[32];
  const signatures: (EvmSignature | null)[] = [];
  let at = 33;
  for (let i = 0; i < count; i++) {
    const flag = body[at++];
    if (flag === 0) {
      signatures.push(null);
      continue;
    }
    if (flag !== 1 || at + SIG_LENGTH > body.length) {
      throw new QrError('broken', 'bad signature record');
    }
    signatures.push(readSig(body, at));
    at += SIG_LENGTH;
  }
  if (at !== body.length || !signatures.includes(null) || signatures.every(s => s === null)) {
    throw new QrError('broken', 'signature batch size does not match');
  }
  return { kind: 'evm-sigs', batchHash: body.slice(0, 32), signatures };
}

function encodeRecord(payload: QrPayload): Uint8Array {
  switch (payload.kind) {
    case 'collect-batch':
      return collectRecord(payload.bundle);
    case 'evm-sigs': {
      const { batchHash, signatures } = payload;
      if (batchHash.length !== 32 || signatures.length > 255 || signatures.every(s => s === null)) {
        throw new QrError('broken', 'bad signature batch');
      }
      const part = signatures.includes(null);
      const out: number[] = [...MAGIC, part ? KIND_EVM_SIGS_PART : KIND_EVM_SIGS, ...batchHash, signatures.length];
      for (const signature of signatures) {
        if (part) {
          out.push(signature === null ? 0 : 1);
        }
        if (signature === null) {
          continue;
        }
        const { r, s, yParity } = signature;
        if (yParity !== 0 && yParity !== 1) {
          throw new QrError('broken', 'bad signature record');
        }
        out.push(...toBytes32(r), ...toBytes32(s), yParity);
      }
      return Uint8Array.from(out);
    }
    case 'eth-sig':
      return encodeEthSignature(payload);
    case 'psbt':
      return payload.psbt;
    case 'evm-tx':
      return Uint8Array.from([
        ...MAGIC,
        KIND_EVM_TX,
        ...Buffer.from(payload.from.slice(2), 'hex'),
        ...payload.unsigned,
      ]);
    case 'evm-sig': {
      const { r, s, yParity } = payload.signature;
      if (payload.txHash.length !== 32 || (yParity !== 0 && yParity !== 1)) {
        throw new QrError('broken', 'bad signature record');
      }
      return Uint8Array.from([
        ...MAGIC,
        KIND_EVM_SIG,
        ...payload.txHash,
        ...toBytes32(r),
        ...toBytes32(s),
        yParity,
      ]);
    }
  }
}

function decodeRecord(type: string, bytes: Uint8Array): QrPayload {
  if (type === PSBT_TYPE) {
    return { kind: 'psbt', psbt: bytes };
  }
  if (bytes.length < MAGIC.length + 1 || MAGIC.some((b, i) => bytes[i] !== b)) {
    throw new QrError('not-this-app', 'bytes QR is not from this app');
  }
  const kind = bytes[MAGIC.length];
  const body = bytes.slice(MAGIC.length + 1);
  if (kind === KIND_EVM_TX && body.length > 20) {
    const from = normalizeAddress('0x' + Buffer.from(body.slice(0, 20)).toString('hex'));
    if (from) {
      return { kind: 'evm-tx', from, unsigned: body.slice(20) };
    }
  }
  if (kind === KIND_EVM_SIG && body.length === 32 + 32 + 32 + 1 && body[96] <= 1) {
    return {
      kind: 'evm-sig',
      txHash: body.slice(0, 32),
      signature: { r: toBig(body.slice(32, 64)), s: toBig(body.slice(64, 96)), yParity: body[96] },
    };
  }
  if (kind === KIND_EVM_BATCH) {
    return decodeBatch(bytes);
  }
  if (kind === KIND_EVM_SIGS) {
    return decodeSigs(body);
  }
  if (kind === KIND_EVM_SIGS_PART) {
    return decodePartSigs(body);
  }
  throw new QrError('not-this-app', `unknown record kind ${kind}`);
}

// Upper case lets the QR use alphanumeric mode. Mixed fountain parts follow the
// pieces so a missed frame does not cost a whole loop.
export function qrParts(payload: QrPayload): string[] {
  const record = Buffer.from(encodeRecord(payload));
  const ur =
    payload.kind === 'eth-sig'
      ? new UR(record, SIGNATURE_TYPE)
      : payload.kind === 'psbt'
        ? new UR(UR.fromBuffer(record).cbor, PSBT_TYPE)
        : UR.fromBuffer(record);
  const length = payload.kind === 'psbt' ? PSBT_PART_LENGTH : BYTES_PART_LENGTH;
  const encoder = new UREncoder(ur, length);
  const count = encoder.fragmentsLength === 1 ? 1 : encoder.fragmentsLength * 2;
  return Array.from({ length: count }, () => encoder.nextPart().toUpperCase());
}

export function qrPieceCount(parts: string[]): number {
  const match = /^UR:[^/]+\/\d+-(\d+)\//i.exec(parts[0] ?? '');
  return match ? Number(match[1]) : 1;
}

export type Collecting = { done: false; got: number; total: number | null };

export type Collected = { done: true; payload: QrPayload };

export class QrCollector {
  private decoder = new URDecoder();
  private seen = new Set<string>();
  private type: string | null = null;

  receive(text: string): Collecting | Collected {
    const part = text.trim().toLowerCase();
    if (!part.startsWith('ur:')) {
      throw new QrError('not-ur', 'not a BC-UR string');
    }
    const type = part.slice(3).split('/')[0];
    if (type !== PSBT_TYPE && type !== BYTES_TYPE && type !== SIGN_REQUEST_TYPE) {
      throw new QrError('wrong-type', `${type} is not used by this app`);
    }
    if (this.type !== null && type !== this.type) {
      throw new QrError('wrong-type', 'parts of different QR codes were mixed');
    }
    this.type = type;

    const header = /^ur:[^/]+\/\d+-(\d+)\//.exec(part);
    if (header && Number(header[1]) > MAX_PIECES) {
      throw new QrError('broken', 'too many pieces');
    }
    if (!this.seen.has(part)) {
      if (this.seen.size >= MAX_PARTS_SEEN) {
        throw new QrError('broken', 'too many parts without completing');
      }
      this.seen.add(part);
      if (!this.decoder.receivePart(part)) {
        throw new QrError('broken', 'part did not decode');
      }
    }
    if (!this.decoder.isComplete()) {
      // Mixed parts can outnumber the pieces.
      const total = this.decoder.expectedPartCount();
      return {
        done: false,
        got: Math.round(this.decoder.getProgress() * total),
        total: total || null,
      };
    }
    if (!this.decoder.isSuccess()) {
      throw new QrError('broken', this.decoder.resultError());
    }
    const ur = this.decoder.resultUR();
    if (ur.type === SIGN_REQUEST_TYPE) {
      return { done: true, payload: decodeSignRequest(Uint8Array.from(ur.cbor)) };
    }
    return { done: true, payload: decodeRecord(ur.type, Uint8Array.from(ur.decodeCBOR())) };
  }

  reset(): void {
    this.decoder = new URDecoder();
    this.seen.clear();
    this.type = null;
  }
}
