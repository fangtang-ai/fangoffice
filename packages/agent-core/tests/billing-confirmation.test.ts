import { afterEach, expect, it, vi } from 'vitest'
import { confirmBillingCharge, setBillingApprovalHandler } from '../src/billing-confirmation'
afterEach(() => setBillingApprovalHandler(undefined))
it('未安装交互、用户取消或账号请求已取消时均不能批准实付', async () => {
  expect(await confirmBillingCharge('test')).toBe(false)
  const denied = vi.fn(async () => false)
  setBillingApprovalHandler(denied)
  expect(await confirmBillingCharge('BILLING_CONFIRMATION_REQUIRED ¥0.50')).toBe(false)
  const abort = new AbortController()
  setBillingApprovalHandler(async () => {
    abort.abort()
    return true
  })
  expect(await confirmBillingCharge('费用', abort.signal)).toBe(false)
})
it('仅将明确批准传回，界面不显示内部错误前缀', async () => {
  const accepted = vi.fn(async () => true)
  setBillingApprovalHandler(accepted)
  expect(await confirmBillingCharge('BILLING_CONFIRMATION_REQUIRED 本次上限¥0.50')).toBe(true)
  expect(accepted).toHaveBeenCalledWith('本次上限¥0.50', undefined)
})
