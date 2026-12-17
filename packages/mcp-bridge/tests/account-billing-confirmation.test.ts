import { afterEach, expect, it, vi } from 'vitest'
import { createAccountMcpFetch } from '../src/account-http'
afterEach(() => {
  vi.restoreAllMocks()
})
it('MCP 计费拒绝不重复发起调用', async () => {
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
  const result = await send(endpoint, { method: 'POST', body: JSON.stringify(request) })
  expect((await result.json()).result.isError).toBe(true)
  expect(network).toHaveBeenCalledTimes(1)
})
