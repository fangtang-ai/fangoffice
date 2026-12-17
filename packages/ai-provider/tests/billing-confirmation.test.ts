import { afterEach, expect, it, vi } from 'vitest'
import { streamForProvider } from '../src/stream'
import { okResponse, sseStream } from './test-utils'
afterEach(() => {
  vi.unstubAllGlobals()
})
const config = {
  apiKey: 'token',
  model: 'test',
  baseUrl: 'https://test.fang-tang.cn/api/office/ai/chat',
}
const cb = () => ({ signal: new AbortController().signal, onDelta: () => {}, onToolCall: () => {} })
const refusal = () =>
  Response.json(
    { success: false, message: 'BILLING_CONFIRMATION_REQUIRED 本次上限¥0.50' },
    { status: 402 },
  )
it('托管 AI 单次请求按量结算，拒付时不重发', async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(
      okResponse(
        sseStream([
          'data: {"type":"meta","requestId":"r","model":"test"}',
          'data: {"type":"done","requestId":"r"}',
        ]),
      ),
    )
  vi.stubGlobal('fetch', network)
  await streamForProvider(
    'fangtang',
    config,
    'system',
    [{ role: 'user', text: 'hello' }],
    [],
    4096,
    cb(),
  )
  expect(network).toHaveBeenCalledTimes(1)
  const first = network.mock.calls[0][1]
  expect(first.headers['idempotency-key']).toBeTruthy()
  expect(JSON.parse(first.body).billingConfirmed).toBe(true)
  network.mockReset().mockResolvedValue(refusal())
  await expect(
    streamForProvider(
      'fangtang',
      config,
      'system',
      [{ role: 'user', text: 'hello' }],
      [],
      4096,
      cb(),
    ),
  ).rejects.toThrow()
  expect(network).toHaveBeenCalledTimes(1)
})
