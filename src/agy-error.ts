/**
 * 构造携带 Antigravity 自定义失败码的 LlmError。
 *
 * 0.3.0 起 `LlmError` 的构造函数只接受内置 `BuiltinLlmFailureCode`，但运行时仍保留
 * 任意非空 code，官方给出的自定义码路径是 `LlmError.fromFailure(failure)`。这里统一
 * 走该路径，既保住 AGY_* 自定义码（重试策略与诊断依赖它），又满足类型约束。
 * @module dsh-bundle-antigravity-acp/agy-error
 */
import { LlmError } from '@deepseek-ai/dsh-llm'
import type { LlmErrorOptions } from '@deepseek-ai/dsh-llm'
import type { LlmFailure } from '@deepseek-ai/dsh-llm/types'

/**
 * Build an LlmError that keeps a provider-specific failure code.
 * @param message - non-empty human-readable failure summary.
 * @param code - provider-specific stable machine code such as `AGY_LINK_CLOSED`.
 * @param options - optional cause and validated serializable provider facts.
 * @returns an LlmError carrying the same message, code, and provider facts.
 */
export function agyError(message: string, code: string, options: LlmErrorOptions = {}): LlmError {
  const failure: LlmFailure = {
    message,
    code,
    ...(options.status === undefined ? {} : { status: options.status }),
    ...(options.providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs: options.providerRetryAfterMs }),
    ...(options.requestId === undefined ? {} : { requestId: options.requestId }),
    ...(options.offloadImages === undefined ? {} : { offloadImages: options.offloadImages }),
  }
  return LlmError.fromFailure(failure, options.cause === undefined ? undefined : { cause: options.cause })
}
