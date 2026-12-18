// One request to one node at a time; the collect feature never falls back to
// another node inside a request (lookups ask every node,
// submissions go to one node once).
import { CHAIN_ID } from '../chain';
import { NODES } from '../rpc';
import { Envelope, envelope, quantity, submitReply } from './rpcParse';
import { SubmitReply } from './txState';

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type Answer = Envelope | { kind: 'unreached' };

export type Nodes = {
  count: number;
  // Whether this node is on chain 56; checked once per node and remembered.
  ready(node: number): Promise<boolean>;
  call(node: number, method: string, params: unknown[]): Promise<Answer>;
  // Only after ready(node). Any failure once the request may have left is unclear.
  submit(node: number, raw: string, expectedHash: string): Promise<SubmitReply>;
};

export function createNodes(
  fetchFn: FetchLike = fetch as unknown as FetchLike,
  urls: readonly string[] = NODES,
  timeoutMs = 10_000,
): Nodes {
  let id = 0;
  const chain = new Map<number, Promise<boolean>>();

  async function post(node: number, method: string, params: unknown[]): Promise<Answer> {
    const url = urls[node];
    if (url === undefined) {
      return { kind: 'unreached' };
    }
    const myId = ++id;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: myId, method, params }),
        signal: controller.signal,
      });
      if (res.status !== 200) {
        return { kind: 'unreached' };
      }
      return envelope(await res.json(), myId);
    } catch {
      return { kind: 'unreached' };
    } finally {
      clearTimeout(timer);
    }
  }

  function ready(node: number): Promise<boolean> {
    let p = chain.get(node);
    if (!p) {
      // A node on another chain stays out; a check that got no answer is tried again later.
      p = post(node, 'eth_chainId', []).then(a => {
        const chainId = a.kind === 'result' ? quantity(a.value) : null;
        if (chainId !== null) {
          return chainId === CHAIN_ID;
        }
        chain.delete(node);
        return false;
      });
      chain.set(node, p);
    }
    return p;
  }

  return {
    count: urls.length,
    ready,
    async call(node, method, params) {
      if (!(await ready(node))) {
        return { kind: 'unreached' };
      }
      return post(node, method, params);
    },
    async submit(node, raw, expectedHash) {
      const a = await post(node, 'eth_sendRawTransaction', [raw]);
      return a.kind === 'unreached' ? 'unclear' : submitReply(a, expectedHash);
    },
  };
}
