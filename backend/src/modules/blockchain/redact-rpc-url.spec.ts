import { redactRpcUrl } from './chain-client.service.js';

describe('redactRpcUrl', () => {
  const rpc = 'https://polygon-amoy.example-rpc.io/v2/k3y-0123456789abcdef';

  it('removes the private RPC URL, with or without scheme, and its key-bearing path', () => {
    const messages = [
      `request to ${rpc} failed, reason: getaddrinfo ENOTFOUND`,
      `missing response for request (url="${rpc}/")`,
      'POST polygon-amoy.example-rpc.io/v2/k3y-0123456789abcdef 401',
      'path /v2/k3y-0123456789abcdef rejected',
    ];
    for (const m of messages) {
      const out = redactRpcUrl(m, rpc);
      expect(out).not.toContain('k3y-0123456789abcdef');
      expect(out).toContain('[CHAIN_RPC_URL]');
    }
  });

  it('leaves other text, such as transaction hashes, alone', () => {
    const msg = `execution reverted: 0x${'ab'.repeat(32)}`;
    expect(redactRpcUrl(msg, rpc)).toBe(msg);
    expect(redactRpcUrl(msg, undefined)).toBe(msg);
  });
});
