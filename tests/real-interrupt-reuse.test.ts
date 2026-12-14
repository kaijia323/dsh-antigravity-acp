/**
 * 真机回归（默认 skip，`AGY_REAL_ACP=1` 才跑）：
 * 1. 长工具执行期间静默计时暂停：DSH 侧延迟 22 秒回填工具结果，超过
 *    promptIdleTimeoutMs（20 秒）也不会被看门狗误杀；
 * 2. 用户取消一轮后被 agent 确认停止：进程、会话与 MCP 桥授权都保留，
 *    下一轮以增量继续，并且还能继续调用 DSH 工具（claims #32）。
 *
 * 每个用例都会消耗账号额度；需要本机已登录的官方 agy CLI（可用 AGY_ACP_BIN 指向）。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContentBlock, GenerateOptions, RequestMessage, StreamChunk, ToolSchema } from '@deepseek-ai/dsh-llm'
import { createRealAdapter, type RealAdapter } from './helpers/real-adapter.js'

const ENABLED = process.env.AGY_REAL_ACP === '1'
const MODEL = process.env.AGY_REAL_MODEL ?? 'gemini-4-neon'
const ECHO_TOOL: ToolSchema = {
  name: 'echo_probe',
  description: '回显传入的 text。本会话里这是唯一可用的工具。',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string', description: '要回显的文本' } },
    required: ['text'],
  },
}

const instances: RealAdapter[] = []
afterAll(async () => { for (const item of instances) await item.dispose() })

function userTurn(text: string): RequestMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}
function sessionId(value: string): NonNullable<GenerateOptions['sessionId']> {
  return brandString(value as never)
}
async function drain(stream: AsyncIterable<StreamChunk>): Promise<{
  blocks: ContentBlock[]
  finish?: Extract<StreamChunk, { type: 'finish' }>['reason']
  error?: string
}> {
  const blocks: ContentBlock[] = []
  let finish: Extract<StreamChunk, { type: 'finish' }>['reason'] | undefined
  let error: string | undefined
  try {
    for await (const chunk of stream) {
      if (chunk.type === 'block-end') blocks.push(chunk.block)
      if (chunk.type === 'finish') finish = chunk.reason
    }
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown)
  }
  return { blocks, finish, error }
}

describe.skipIf(!ENABLED)('真机回归：长工具等待与取消后会话/桥保留', () => {
  it('延迟回填工具结果不被静默超时误杀；取消确认后下一轮继续调用同一桥工具', async () => {
    const target = await createRealAdapter({
      cwd: '/tmp', parkSettleMs: 400, promptTimeoutMs: 0, promptIdleTimeoutMs: 20_000, cancelGraceMs: 10_000,
    })
    instances.push(target)
    await target.adapter.prepareCall('antigravity-acp', MODEL)
    const base: GenerateOptions = {
      provider: 'antigravity-acp', model: MODEL, reasoningEffort: 'low' as never,
      tools: [ECHO_TOOL], messages: [], sessionId: sessionId('session-real-interrupt-reuse'),
    }
    const logs = (): string => target.logs.map((line) => line.message).join('\n')
    const history: RequestMessage[] = []

    // ── 1. 工具等待 22 秒（> promptIdleTimeoutMs=20s），看门狗必须暂停 ─────────
    const ask1 = userTurn('请调用 echo_probe 工具，把 text 设为 "slow-ok"。只做这一步，不要解释。')
    history.push(ask1)
    const first = await drain(target.adapter.stream({ ...base, messages: [...history] }))
    expect(first.finish?.kind, `未进入工具续轮：${JSON.stringify(first.finish)} 日志=${logs()}`).toBe('tool-calls')
    const call1 = first.blocks.find((block) => block.type === 'tool-call')
    expect(call1?.type).toBe('tool-call')
    history.push(createAssistantMessage({ content: [...first.blocks], source: { provider: 'antigravity-acp', model: MODEL } }))
    history.push(createToolResultMessage({
      callId: ToolCallId(String((call1 as { id: string }).id)),
      content: [{ type: 'text', text: 'pong:slow-ok' }],
      isError: false,
    }))
    await new Promise((resolve) => setTimeout(resolve, 22_000))
    const resumed1 = await drain(target.adapter.stream({ ...base, messages: [...history] }))
    expect(resumed1.finish?.kind, `工具等待被误杀：${JSON.stringify(resumed1.finish)} 日志=${logs()}`).toBe('stop')
    history.push(createAssistantMessage({ content: [...resumed1.blocks], source: { provider: 'antigravity-acp', model: MODEL } }))
    const text1 = resumed1.blocks.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text).join('')
    expect(text1).toContain('pong:slow-ok')

    // ── 2. 中途取消：等 agent 确认停止；会话与桥必须保留 ─────────────────────
    const ask2 = userTurn('请用至少四十句话详细解释 TCP 拥塞控制，不要调用任何工具。')
    history.push(ask2)
    const controller = new AbortController()
    let aborted = false
    const abortOnce = (): void => {
      if (aborted) return
      aborted = true
      controller.abort('用户停止')
    }
    const fallback = setTimeout(abortOnce, 45_000)
    let abortedFinish: Extract<StreamChunk, { type: 'finish' }>['reason'] | undefined
    try {
      for await (const chunk of target.adapter.stream({ ...base, messages: [...history], signal: controller.signal })) {
        if (chunk.type === 'text-delta' && !aborted) setTimeout(abortOnce, 100)
        if (chunk.type === 'finish') abortedFinish = chunk.reason
      }
    } finally {
      clearTimeout(fallback)
    }
    expect(abortedFinish).toMatchObject({ kind: 'aborted' })
    await vi.waitFor(() => expect(logs()).toContain('agent 已确认停止'), { timeout: 20_000 })

    // ── 3. 取消后继续：同一会话增量 + 同一 MCP 桥授权仍可调用工具 ─────────────
    const ask3 = userTurn('请再次调用 echo_probe 工具，把 text 设为 "after-cancel"，然后只回复工具返回的内容。')
    history.push(ask3)
    const afterCancel = await drain(target.adapter.stream({ ...base, messages: [...history] }))
    expect(logs()).toContain('复用 ACP 会话')
    expect(afterCancel.finish?.kind, `取消后未能继续工具续轮：${JSON.stringify(afterCancel.finish)} 日志=${logs()}`).toBe('tool-calls')
    const call2 = afterCancel.blocks.find((block) => block.type === 'tool-call')
    expect(call2?.type).toBe('tool-call')
    history.push(createAssistantMessage({ content: [...afterCancel.blocks], source: { provider: 'antigravity-acp', model: MODEL } }))
    history.push(createToolResultMessage({
      callId: ToolCallId(String((call2 as { id: string }).id)),
      content: [{ type: 'text', text: 'pong:after-cancel' }],
      isError: false,
    }))
    const finished = await drain(target.adapter.stream({ ...base, messages: [...history] }))
    expect(finished.finish?.kind, `取消后工具续轮未收尾：${JSON.stringify(finished.finish)} 日志=${logs()}`).toBe('stop')
    const text2 = finished.blocks.filter((block) => block.type === 'text').map((block) => (block as { text: string }).text).join('')
    expect(text2).toContain('pong:after-cancel')
  }, 900_000)
})
