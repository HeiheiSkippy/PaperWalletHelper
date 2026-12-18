// 7.4 / 7.6: judged against one base node's finalized chain only.

export type Base = {
  node: number;
  finalized: bigint; // H
  finalizedHash: string;
  hashAt: (height: bigint) => string | null; // that node's canonical hash, null if not read
  senderNonceAtH: bigint | null; // that node's nonce of the sender at H
};

export type Receipt = { ok: boolean; block: bigint; blockHash: string };

export type ReceiptJudgement =
  | 'final' // in the base finalized chain
  | 'included' // above H: wait
  | 'conflict' // same height, other hash: ignore this receipt
  | 'unchecked'; // the base hash could not be read

export function judgeReceipt(base: Base, r: { block: bigint; blockHash: string }): ReceiptJudgement {
  if (r.block > base.finalized) {
    return 'included';
  }
  const h = base.hashAt(r.block);
  if (h === null) {
    return 'unchecked';
  }
  return h.toLowerCase() === r.blockHash.toLowerCase() ? 'final' : 'conflict';
}

// The nonce is spent in the finalized chain: this transaction can no longer change anything.
export function nonceSpent(base: Base, txNonce: bigint): boolean {
  return base.senderNonceAtH !== null && base.senderNonceAtH > txNonce;
}

// Where a set of state reads came from. All reads behind one decision must share it.
export type Basis = { node: number; height: bigint; hash: string };

export type BasisProblem = 'mixed-node' | 'mixed-height' | 'stale' | 'none-read';

// floor: the highest block this session already saw a transaction of ours in.
export function checkBasis(reads: Basis[], floor: bigint | null): BasisProblem | null {
  if (reads.length === 0) {
    return 'none-read';
  }
  const [first] = reads;
  for (const b of reads) {
    if (b.node !== first.node) {
      return 'mixed-node';
    }
    if (b.height !== first.height || b.hash.toLowerCase() !== first.hash.toLowerCase()) {
      return 'mixed-height';
    }
  }
  return floor !== null && first.height < floor ? 'stale' : null;
}
