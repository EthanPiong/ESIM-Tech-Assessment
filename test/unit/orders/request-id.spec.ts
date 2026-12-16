import {
  hasValidRequestId,
  issueRequestId,
} from '../../../src/modules/orders/helpers/request-id.js';

describe('request id', () => {
  const secret = 'a-test-secret-that-is-long-enough-123';

  it('accepts its own ids and rejects changed or foreign ones', () => {
    const requestId = issueRequestId(secret);
    expect(hasValidRequestId(requestId, secret)).toBe(true);
    expect(hasValidRequestId(requestId, `${secret}x`)).toBe(false);
    const [id] = requestId.split('.');
    expect(hasValidRequestId(`${id}.${'0'.repeat(32)}`, secret)).toBe(false);
    expect(
      hasValidRequestId(
        `${issueRequestId(secret).split('.')[0]}.${requestId.split('.')[1]}`,
        secret,
      ),
    ).toBe(false);
    expect(hasValidRequestId('not-signed', secret)).toBe(false);
    expect(hasValidRequestId(`${requestId}.more`, secret)).toBe(false);
  });

  it('fits Order.channelRef', () => {
    expect(issueRequestId(secret).length).toBeLessThanOrEqual(80);
  });

  it('issues a new id every time', () => {
    expect(issueRequestId(secret)).not.toBe(issueRequestId(secret));
  });
});
