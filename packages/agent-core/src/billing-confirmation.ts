export type BillingApprovalHandler = (message: string, signal?: AbortSignal) => Promise<boolean>
let approval: BillingApprovalHandler | undefined

/** Only the host installs the native prompt. Without it, paid requests fail closed. */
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
