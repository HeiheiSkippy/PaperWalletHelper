import { loadStored, saveStoredKey } from '../settings';

// A BSC send that has not been seen through to the end. Only facts the app
// knew are kept: what it meant to send and which transactions it handed to a
// node. Signed transactions are not kept.
// result: what a receipt said, kept so the user sees it before the record goes.
export type SendRecordTx = { to: string; amount: string; hash: string; submitted: boolean; result?: 'ok' | 'failed' };

export type SendRecord = {
  id: string;
  wallet: string;
  asset: string;
  created: number;
  txs: SendRecordTx[];
};

const KEY = 'sendRecords';

function isTx(v: unknown): v is SendRecordTx {
  const t = v as SendRecordTx;
  return (
    !!t &&
    typeof t.to === 'string' &&
    typeof t.amount === 'string' &&
    typeof t.hash === 'string' &&
    typeof t.submitted === 'boolean' &&
    (t.result === undefined || t.result === 'ok' || t.result === 'failed')
  );
}

function isRecord(v: unknown): v is SendRecord {
  const r = v as SendRecord;
  return (
    !!r &&
    typeof r.id === 'string' &&
    typeof r.wallet === 'string' &&
    typeof r.asset === 'string' &&
    typeof r.created === 'number' &&
    Array.isArray(r.txs) &&
    r.txs.every(isTx)
  );
}

export function readRecords(data: Record<string, unknown> | null = loadStored()): SendRecord[] {
  const list = data?.[KEY];
  return Array.isArray(list) ? list.filter(isRecord) : [];
}

// Every change is written and read back before the caller goes on; a send
// does not start, and a transaction is not submitted, unless this returns true.
function write(records: SendRecord[]): boolean {
  return saveStoredKey(KEY, records);
}

export function addRecord(record: SendRecord): boolean {
  return write([...readRecords().filter(r => r.id !== record.id), record]);
}

export function markSubmitted(id: string, index: number): boolean {
  return write(
    readRecords().map(r =>
      r.id !== id ? r : { ...r, txs: r.txs.map((t, i) => (i === index ? { ...t, submitted: true } : t)) },
    ),
  );
}

export function markResult(id: string, index: number, ok: boolean): boolean {
  return write(
    readRecords().map(r =>
      r.id !== id ? r : { ...r, txs: r.txs.map((t, i) => (i === index ? { ...t, result: ok ? 'ok' : 'failed' } : t)) },
    ),
  );
}

export const hasResult = (r: SendRecord) => r.txs.every(tx => tx.result !== undefined);

// Dismissing removes the notice only; it says nothing about the transactions.
export function removeRecord(id: string): boolean {
  return write(readRecords().filter(r => r.id !== id));
}
