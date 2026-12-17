import { expect, test } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { launchShell } from './helpers'
import type { HomeApi } from '../apps/shell/src/shared/home-api'

test('managed usage is billed once per request without a payment dialog', async () => {
  const fees = [1, 50, 51]
  const approvals: number[] = []
  const keys = new Set<string>()
  let requests = 0
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/office/ai-endpoint') {
      res.end(
        JSON.stringify({
          data: { provider: 'fangtang', model: 'fixture', baseUrl: base + '/api/office/ai/chat' },
        }),
      )
      return
    }
    if (req.url !== '/api/office/ai/chat') {
      res.end(JSON.stringify({ data: { products: {} } }))
      return
    }
    let body = ''
    for await (const chunk of req) body += chunk
    requests++
    const key = req.headers['idempotency-key']
    if (typeof key === 'string' && key) keys.add(key)
    const fee = fees.shift()
    if (fee === undefined || !JSON.parse(body).billingConfirmed) {
      res.statusCode = 400
      res.end(JSON.stringify({ message: '余额不足' }))
      return
    }
    approvals.push(fee)
    res.setHeader('content-type', 'text/event-stream')
    res.end(
      `data: {"type":"meta","requestId":"fixture","model":"fixture"}\n\ndata: {"type":"delta","content":"OK"}\n\ndata: {"type":"charge","amountFen":${fee}}\n\ndata: {"type":"done","requestId":"fixture"}\n\n`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('missing test port')
  const base = 'http://127.0.0.1:' + address.port
  const dir = await mkdtemp(join(tmpdir(), 'office-reminder-'))
  const old = process.env.FANGTANG_ACCOUNT_API_BASE
  process.env.FANGTANG_ACCOUNT_API_BASE = base
  try {
    await writeFile(
      join(dir, 'auth-state.json'),
      JSON.stringify({
        version: 1,
        plain: JSON.stringify({
          userId: 'fixture',
          displayName: 'Billing Fixture',
          accessToken: 'synthetic',
          expiresAt: Date.now() + 3600000,
        }),
      }),
    )
    const { app, page } = await launchShell({
      userDataDir: dir,
      onboardingSeen: true,
      recordVideo: false,
    })
    try {
      await app.evaluate(({ dialog }) => {
        Object.assign(dialog, {
          showMessageBox: async () => {
            throw Error('unexpected native prompt')
          },
        })
      })
      const ask = () =>
        page.evaluate(async () => {
          const api = (window as unknown as { aiOffice: HomeApi }).aiOffice
          const settings = await api.getAiSettings()
          if (!settings.providers.fangtang?.baseUrl?.startsWith('http://127.0.0.1:'))
            throw Error('expected local fixture')
          return api.testAiSettings(settings)
        })
      for (let i = 0; i < 3; i++) expect(await ask()).toEqual({ ok: true })
      expect(await ask()).toMatchObject({ ok: false, error: expect.stringContaining('余额不足') })
      expect(requests).toBe(4)
      expect(keys.size).toBe(4)
      expect(approvals).toEqual([1, 50, 51])
    } finally {
      await app.close()
    }
  } finally {
    if (old === undefined) delete process.env.FANGTANG_ACCOUNT_API_BASE
    else process.env.FANGTANG_ACCOUNT_API_BASE = old
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
})
