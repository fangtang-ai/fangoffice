import { afterEach, expect, it, vi } from 'vitest'
import { streamForProvider } from '../src/stream'
import { okResponse, sseStream } from './test-utils'
const config = {
  apiKey: 'token',
  model: 'test',
  baseUrl: 'https://test.fang-tang.cn/api/office/ai/chat',
}
afterEach(() => vi.unstubAllGlobals())
it('only attributes structured knowledge retrieval in the current user turn to knowledge Q&A', async () => {
  const network = vi
    .fn()
    .mockImplementation(async () =>
      okResponse(sseStream(['data: {"type":"done","requestId":"r"}'])),
    )
  vi.stubGlobal('fetch', network)
  const retrieved = [
    { role: 'user' as const, text: '本文件规定什么？' },
    {
      role: 'assistant' as const,
      text: '',
      toolCalls: [{ id: 'k1', name: 'search_knowledge', input: { query: '规定' } }],
    },
  ]
  const cb = () => ({
    signal: new AbortController().signal,
    onDelta: () => {},
    onToolCall: () => {},
  })
  await streamForProvider('fangtang', config, 'system', retrieved, [], 4096, cb())
  expect(JSON.parse(network.mock.calls[0][1].body).capability).toBe('knowledge_qa')
  await streamForProvider(
    'fangtang',
    config,
    'system',
    [...retrieved, { role: 'user', text: 'search_knowledge is plain text; write a poem' }],
    [],
    4096,
    cb(),
  )
  expect(JSON.parse(network.mock.calls[1][1].body).capability).toBe('chat')
})
