import { afterEach, expect, it, vi } from 'vitest'
import { setBillingApprovalHandler } from '@genoffice/agent-core'
import { streamForProvider } from '../src/stream'
import { okResponse, sseStream } from './test-utils'
afterEach(() => {
  vi.unstubAllGlobals()
  setBillingApprovalHandler(undefined)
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
it('批准实付后保留幂等键；取消时不再次调用服务端', async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(refusal())
    .mockResolvedValueOnce(
      okResponse(
        sseStream([
          'data: {"type":"meta","requestId":"r","model":"test"}',
          'data: {"type":"done","requestId":"r"}',
        ]),
      ),
    )
  vi.stubGlobal('fetch', network)
  setBillingApprovalHandler(async () => true)
  await streamForProvider(
    'fangtang',
    config,
    'system',
    [{ role: 'user', text: 'hello' }],
    [],
    4096,
    cb(),
  )
  expect(network).toHaveBeenCalledTimes(2)
  const first = network.mock.calls[0][1],
    second = network.mock.calls[1][1]
  expect(first.headers['idempotency-key']).toBe(second.headers['idempotency-key'])
  expect(JSON.parse(second.body).billingConfirmed).toBe(true)
  network.mockReset().mockResolvedValue(refusal())
  setBillingApprovalHandler(async () => false)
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
  ).rejects.toThrow('取消')
  expect(network).toHaveBeenCalledTimes(1)
})
