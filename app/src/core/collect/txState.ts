export type TxStatus =
  | 'unsent'
  | 'maybe'
  | 'accepted'
  | 'unknown'
  | 'refused'
  | 'included-ok'
  | 'included-fail'
  | 'final-ok'
  | 'final-fail'
  | 'superseded';

export type Inclusion = { block: bigint; blockHash: string };

export type TxState = {
  status: TxStatus;
  // Once the outcome of any attempt was unclear, a later refusal proves nothing.
  murky: boolean;
  attempt: number;
  inclusion?: Inclusion;
};

export type SubmitReply = 'expected-hash' | 'known-refusal' | 'unclear';

export type TxEvent =
  | { kind: 'submitting' }
  | { kind: 'reply'; attempt: number; reply: SubmitReply }
  | { kind: 'seen-in-pool' }
  | { kind: 'receipt'; ok: boolean; inclusion: Inclusion }
  | { kind: 'receipt-gone' }
  | { kind: 'finalized' }
  | { kind: 'nonce-final' };

export const initialTx = (): TxState => ({ status: 'unsent', murky: false, attempt: 0 });

const isIncluded = (s: TxStatus) => s === 'included-ok' || s === 'included-fail';
const isFinal = (s: TxStatus) => s === 'final-ok' || s === 'final-fail';

export function canSubmit(state: TxState): boolean {
  return (
    state.status === 'unsent' ||
    state.status === 'refused' ||
    state.status === 'unknown' ||
    state.status === 'accepted'
  );
}

export function nextTx(state: TxState, event: TxEvent): TxState {
  const s = state.status;
  if (isFinal(s)) {
    return state;
  }
  switch (event.kind) {
    case 'submitting': {
      if (!canSubmit(state)) {
        return state;
      }
      const attempt = state.attempt + 1;
      // A resend of the same raw bytes keeps what is already known.
      if (s === 'unknown' || s === 'accepted') {
        return { ...state, attempt };
      }
      return { ...state, status: 'maybe', attempt };
    }
    case 'reply': {
      const current = event.attempt === state.attempt;
      if (event.reply === 'unclear') {
        const murky = { ...state, murky: true };
        return current && s === 'maybe' ? { ...murky, status: 'unknown' } : murky;
      }
      if (event.reply === 'expected-hash') {
        if (s === 'maybe' || s === 'unknown' || s === 'refused') {
          return { ...state, status: 'accepted' };
        }
        return state;
      }
      if (current && s === 'maybe') {
        return { ...state, status: state.murky ? 'unknown' : 'refused' };
      }
      return state;
    }
    case 'seen-in-pool':
      if (s === 'maybe' || s === 'unknown' || s === 'refused') {
        return { ...state, status: 'accepted' };
      }
      return state;
    case 'receipt':
      return { ...state, status: event.ok ? 'included-ok' : 'included-fail', inclusion: event.inclusion };
    case 'receipt-gone':
      if (isIncluded(s)) {
        return { status: 'unknown', murky: true, attempt: state.attempt };
      }
      return state;
    case 'finalized':
      if (s === 'included-ok') {
        return { ...state, status: 'final-ok' };
      }
      if (s === 'included-fail') {
        return { ...state, status: 'final-fail' };
      }
      return state;
    case 'nonce-final':
      if (s === 'superseded') {
        return state;
      }
      return { status: 'superseded', murky: state.murky, attempt: state.attempt };
  }
}
