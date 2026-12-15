export type BillingApprovalHandler = (message: string, signal?: AbortSignal) => Promise<boolean>
let approval: BillingApprovalHandler | undefined

/** 仅由宿主安装原生费用确认；没有交互处理器时拒绝切换到实付。 */
export function setBillingApprovalHandler(handler: BillingApprovalHandler | undefined) {
  approval = handler
}
export async function confirmBillingCharge(message: string, signal?: AbortSignal) {
  if (!approval || signal?.aborted) return false
  const accepted = await approval(
    message.replace('BILLING_CONFIRMATION_REQUIRED', '').trim(),
    signal,
  )
  return accepted && !signal?.aborted
}
