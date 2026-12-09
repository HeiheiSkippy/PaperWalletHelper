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
// The purpose byte is written by the broadcaster, so it is never trusted on
// its own: each purpose has its own checks and its own signer screen.
const PURPOSE_SEND = 0x01;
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
  | { kind: 'evm-batch'; purpose: 'send'; txs: EvmBatchTx[] }
  | { kind: 'evm-sigs'; batchHash: Uint8Array; signatures: EvmSignature[] };

export type EvmBatchTx = { from: string; unsigned: Uint8Array };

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

function encodeBatch(txs: EvmBatchTx[]): Uint8Array {
  if (txs.length < 1 || txs.length > 255) {
    throw new QrError('broken', 'bad batch size');
  }
  const out: number[] = [...MAGIC, KIND_EVM_BATCH, PURPOSE_SEND, txs.length];
  for (const { from, unsigned } of txs) {
    const address = normalizeAddress(from);
    if (!address || unsigned.length < 1 || unsigned.length > MAX_BATCH_TX_LENGTH) {
      throw new QrError('broken', 'bad batch item');
    }
    out.push(...Buffer.from(address.slice(2), 'hex'), Math.floor(unsigned.length / 256), unsigned.length % 256, ...unsigned);
  }
  return Uint8Array.from(out);
}

// The signature batch names the request by this hash, taken over the whole
// record so the purpose and order are covered too.
export function evmBatchHash(txs: EvmBatchTx[]): Uint8Array {
  return keccak_256(encodeBatch(txs));
}

function decodeBatch(bytes: Uint8Array): QrPayload {
  const body = bytes.slice(MAGIC.length + 1);
  if (body.length < 2 || body[0] !== PURPOSE_SEND) {
    throw new QrError('not-this-app', `unknown batch purpose ${body[0]}`);
  }
  const count = body[1];
  const txs: EvmBatchTx[] = [];
  let at = 2;
  for (let i = 0; i < count; i++) {
    if (at + 22 > body.length) {
      throw new QrError('broken', 'batch item is cut');
    }
    const from = normalizeAddress('0x' + Buffer.from(body.slice(at, at + 20)).toString('hex'));
    const length = body[at + 20] * 256 + body[at + 21];
    at += 22;
    if (!from || length < 1 || length > MAX_BATCH_TX_LENGTH || at + length > body.length) {
      throw new QrError('broken', 'bad batch item');
    }
    txs.push({ from, unsigned: body.slice(at, at + length) });
    at += length;
  }
  if (count === 0 || at !== body.length) {
    throw new QrError('broken', 'batch size does not match');
  }
  return { kind: 'evm-batch', purpose: 'send', txs };
}

function decodeSigs(body: Uint8Array): QrPayload {
  const count = body.length < 33 ? 0 : body[32];
  if (count === 0 || body.length !== 33 + count * SIG_LENGTH) {
    throw new QrError('broken', 'signature batch size does not match');
  }
  const signatures: EvmSignature[] = [];
  for (let i = 0; i < count; i++) {
    const at = 33 + i * SIG_LENGTH;
    if (body[at + 64] > 1) {
      throw new QrError('broken', 'bad signature record');
    }
    signatures.push({
      r: toBig(body.slice(at, at + 32)),
      s: toBig(body.slice(at + 32, at + 64)),
      yParity: body[at + 64],
    });
  }
  return { kind: 'evm-sigs', batchHash: body.slice(0, 32), signatures };
}

function encodeRecord(payload: QrPayload): Uint8Array {
  switch (payload.kind) {
    case 'evm-batch':
      return encodeBatch(payload.txs);
    case 'evm-sigs': {
      const { batchHash, signatures } = payload;
      if (batchHash.length !== 32 || signatures.length < 1 || signatures.length > 255) {
        throw new QrError('broken', 'bad signature batch');
      }
      const out: number[] = [...MAGIC, KIND_EVM_SIGS, ...batchHash, signatures.length];
      for (const { r, s, yParity } of signatures) {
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
