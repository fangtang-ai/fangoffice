import { afterEach, expect, it, vi } from 'vitest'
import { setBillingApprovalHandler } from '@genoffice/agent-core'
import { createAccountMcpFetch } from '../src/account-http'
afterEach(() => {
  vi.restoreAllMocks()
  setBillingApprovalHandler(undefined)
})
it('MCP实付确认后沿用原逻辑调用和请求ID；取消不重传', async () => {
  const endpoint = new URL('https://test.fang-tang.cn/api/office/mcp')
  const binding = { userId: 'user', sessionId: 1, signal: new AbortController().signal }
  const send = createAccountMcpFetch(
    endpoint,
    {
      apiBase: () => endpoint.origin,
      bind: () => binding,
      isCurrent: () => true,
      token: async () => 'token',
    },
    binding,
  )
  const request = {
    jsonrpc: '2.0',
    id: 10,
    method: 'tools/call',
    params: {
      name: 'search_policies',
      _meta: { 'fang-tang.cn/billing': { aiRunId: 'run', logicalCallId: 'logical' } },
    },
  }
  const refusal = () =>
    Response.json({
      jsonrpc: '2.0',
      id: 10,
      result: {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              code: 'billing_confirmation_required',
              message: 'BILLING_CONFIRMATION_REQUIRED 本次上限¥0.50',
            }),
          },
        ],
      },
    })
  const network = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(refusal())
    .mockResolvedValueOnce(Response.json({ jsonrpc: '2.0', id: 10, result: {} }))
  setBillingApprovalHandler(async () => true)
  await send(endpoint, { method: 'POST', body: JSON.stringify(request) })
  expect(network).toHaveBeenCalledTimes(2)
  const retried = JSON.parse(network.mock.calls[1][1]!.body as string)
  expect(retried.id).toBe(10)
  expect(retried.params._meta['fang-tang.cn/billing']).toMatchObject({
    aiRunId: 'run',
    logicalCallId: 'logical',
    paidBalanceConfirmed: true,
  })
  network.mockClear()
  network.mockResolvedValueOnce(refusal())
  setBillingApprovalHandler(async () => false)
  await send(endpoint, { method: 'POST', body: JSON.stringify(request) })
  expect(network).toHaveBeenCalledTimes(1)
})
