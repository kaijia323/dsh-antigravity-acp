/**
 * 离线回归：取消/看门狗超时被 agent 确认停止后，会话必须保留下来，下一轮只发送
 * 新增用户输入；映射带 cancelled 标记，跨 adapter（worker 切换/重启）也能
 * session/resume 接回，而不是进入有界历史重放或永久 SESSION_UNRECOVERABLE。
 *
 * 用假 AgentLink + 真实 AntigravityAcpAdapter / MCP 桥 / 磁盘映射，不起官方进程。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, RequestMessage, StreamChunk, ToolSchema } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { AgentLinkHandlers } from '../src/protocol/agent-link.js'
import type { AgentLink } from '../src/protocol/agent-link.js'
import { AntigravityAcpAdapter, AGY_PROVIDER_ID } from '../src/adapter/antigravity-adapter.js'
import { AGY_TURN_ERROR } from '../src/adapter/prompt-turn.js'
import { createFileSessionMapStore, readSessionMap } from '../src/runtime/session-map.js'
import type { SessionMapStore } from '../src/runtime/session-map.js'
import type { PromptRequest, PromptResponse } from '@agentclientprotocol/sdk'

const TOOL: ToolSchema = {
  name: 'echo_probe',
  description: '回显 text。',
  parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
}

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function user(text: string): RequestMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}
function assistant(text: string): RequestMessage {
  return createAssistantMessage({
    content: [{ type: 'text', text }],
    source: { provider: AGY_PROVIDER_ID, model: 'server-default' },
  })
}
function sid(value: string): NonNullable<GenerateOptions['sessionId']> {
  return brandString(value as NonNullable<GenerateOptions['sessionId']>)
}

class FakeAgentLink {
  closed = false
  handlers: AgentLinkHandlers | undefined
  /** 官方 agent 会声明 resume；image 能力这里不需要。 */
  initializeResponse = {
    protocolVersion: 1,
    agentCapabilities: { promptCapabilities: { image: false }, sessionCapabilities: { resume: true } },
  }
  prompts: PromptRequest[] = []
  resumeRequests: Array<Record<string, unknown>> = []
  newSessionCount = 0
  cancelCount = 0
  #pending: ((response: PromptResponse) => void) | undefined

  constructor(private readonly hangFirst: boolean) {}

  supportsSystemPromptAppend(): boolean { return false }
  supportsResumeSession(): boolean { return true }

  async newSession(): Promise<{ sessionId: string; configOptions: [] }> {
    this.newSessionCount += 1
    return { sessionId: `acp-${this.newSessionCount}`, configOptions: [] }
  }

  async resumeSession(request: { sessionId: string }): Promise<{ sessionId: string; configOptions: [] }> {
    this.resumeRequests.push(request as unknown as Record<string, unknown>)
    return { sessionId: request.sessionId, configOptions: [] }
  }

  async setConfigOption(): Promise<{ configOptions: [] }> { return { configOptions: [] } }
  async setMode(): Promise<Record<string, never>> { return {} }
  async closeSession(): Promise<void> {}

  async prompt(params: PromptRequest): Promise<PromptResponse> {
    this.prompts.push(params)
    if (this.hangFirst && this.prompts.length === 1) {
      return await new Promise<PromptResponse>((resolve) => { this.#pending = resolve })
    }
    this.handlers?.onSessionUpdate?.({
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', messageId: 'm-1', content: { type: 'text', text: '好' } },
    } as never)
    return { stopReason: 'end_turn' }
  }

  async cancel(): Promise<void> {
    this.cancelCount += 1
    const resolve = this.#pending
    this.#pending = undefined
    resolve?.({ stopReason: 'cancelled' })
  }

  async close(): Promise<void> {
    this.closed = true
    const resolve = this.#pending
    this.#pending = undefined
    resolve?.({ stopReason: 'cancelled' })
  }
}

function promptText(request: PromptRequest): string {
  return request.prompt.map((block) => ('text' in block ? block.text : '')).join('\n')
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<{
  blocks: ContentBlock[]
  finish: Extract<StreamChunk, { type: 'finish' }>['reason'] | undefined
  error: string | undefined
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
    error = thrown instanceof Error ? `${(thrown as { code?: string }).code ?? ''} ${thrown.message}`.trim() : String(thrown)
  }
  return { blocks, finish, error }
}

async function createAdapter(
  link: FakeAgentLink,
  cacheDir: string,
  store: SessionMapStore,
  options: { promptTimeoutMs?: number; promptIdleTimeoutMs?: number; cancelGraceMs?: number } = {},
) {
  const logs: string[] = []
  let teardown: (() => Promise<void>) | undefined
  const adapter = new AntigravityAcpAdapter({
    getLink: async (handlers) => {
      link.handlers = handlers
      return link as unknown as AgentLink
    },
    recycleLink: async (target) => { await target.close().catch(() => undefined) },
    registerBridgeTeardown: (fn) => { teardown = fn },
    sessionStore: store,
    resumeSessions: true,
    cancelGraceMs: options.cancelGraceMs ?? 500,
    parkSettleMs: 5,
    cwd: '/tmp',
    promptTimeoutMs: options.promptTimeoutMs ?? 0,
    promptIdleTimeoutMs: options.promptIdleTimeoutMs ?? 0,
    log: {
      info: (message) => { logs.push(message) },
      warn: (message, error) => { logs.push(`${message}${error ? `: ${String(error)}` : ''}`) },
    },
  })
  return {
    adapter,
    logs,
    async dispose() {
      await teardown?.().catch(() => undefined)
      await store.flush().catch(() => undefined)
    },
  }
}

function baseOptions(sessionId: string, messages: RequestMessage[]): GenerateOptions {
  return {
    provider: AGY_PROVIDER_ID,
    model: 'server-default',
    tools: [TOOL],
    sessionId: sid(sessionId),
    messages,
  } as GenerateOptions
}

async function waitForCancelledMapping(cacheDir: string, key: string): Promise<void> {
  await vi.waitFor(async () => {
    const map = await readSessionMap(cacheDir)
    expect(map[key]?.cancelled).toBe(true)
  })
}

describe('中断后保留 ACP 会话', () => {
  it('用户取消且 agent 确认停止后，下一轮复用同一会话并只发新增消息', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'agy-interrupt-'))
    dirs.push(cacheDir)
    const store = createFileSessionMapStore(cacheDir)
    const link = new FakeAgentLink(true)
    const { adapter, logs, dispose } = await createAdapter(link, cacheDir, store)
    const sessionId = 'session-cancel-reuse'
    const key = `${sessionId}::chat`
    const history1 = [user('旧问题'), assistant('旧回答'), user('被取消的问题')]
    const controller = new AbortController()
    const first = collect(adapter.stream({ ...baseOptions(sessionId, history1), signal: controller.signal }))
    await vi.waitFor(() => expect(link.prompts).toHaveLength(1))
    controller.abort('用户停止')
    const r1 = await first

    expect(r1.finish).toMatchObject({ kind: 'aborted', failure: { code: AGY_TURN_ERROR.ABORTED } })
    expect(link.cancelCount).toBe(1)
    await waitForCancelledMapping(cacheDir, key)
    expect(await readFile(join(cacheDir, 'sessions.json'), 'utf8')).toContain('"cancelled": true')

    const r2 = await collect(adapter.stream(baseOptions(sessionId, [...history1, user('继续')])))
    expect(r2.error).toBeUndefined()
    expect(r2.finish).toEqual({ kind: 'stop' })
    // 会话没有被重建：同一 ACP 会话的第二条 prompt 只带新增用户消息。
    expect(link.newSessionCount).toBe(1)
    expect(link.prompts).toHaveLength(2)
    expect(promptText(link.prompts[1]!)).toContain('继续')
    expect(promptText(link.prompts[1]!)).not.toContain('旧问题')
    expect(logs.join('\n')).toContain('复用 ACP 会话')
    await dispose()
    await store.close()
  })

  it('静默超时且 agent 确认后，映射可跨 adapter 用 session/resume 接回', async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), 'agy-interrupt-'))
    dirs.push(cacheDir)
    const store = createFileSessionMapStore(cacheDir)
    const link = new FakeAgentLink(true)
    const firstAdapter = await createAdapter(link, cacheDir, store, { promptIdleTimeoutMs: 30 })
    const sessionId = 'session-timeout-reuse'
    const key = `${sessionId}::chat`
    const history1 = [user('旧问题'), assistant('旧回答'), user('会超时的问题')]
    const r1 = await collect(firstAdapter.adapter.stream(baseOptions(sessionId, history1)))
    expect(r1.finish).toMatchObject({
      kind: 'error',
      failure: { code: AGY_TURN_ERROR.PROMPT_IDLE_TIMEOUT },
    })
    expect(link.cancelCount).toBe(1)
    await waitForCancelledMapping(cacheDir, key)
    await firstAdapter.dispose()
    await link.close()

    // 模拟换 worker / 宿主重启：新 adapter 只有磁盘映射，没有内存记录。
    const secondLink = new FakeAgentLink(false)
    const secondAdapter = await createAdapter(secondLink, cacheDir, store)
    const r2 = await collect(secondAdapter.adapter.stream(baseOptions(sessionId, [...history1, user('继续')])))
    expect(r2.error).toBeUndefined()
    expect(r2.finish).toEqual({ kind: 'stop' })
    expect(secondLink.newSessionCount).toBe(0)
    expect(secondLink.resumeRequests).toHaveLength(1)
    expect(secondLink.prompts).toHaveLength(1)
    expect(promptText(secondLink.prompts[0]!)).toContain('继续')
    expect(promptText(secondLink.prompts[0]!)).not.toContain('旧问题')
    expect(secondAdapter.logs.join('\n')).toContain('已恢复 ACP 会话')
    // 正常完成后清掉 cancelled 标记，下一次恢复重新按输出指纹严格校验。
    await store.flush()
    const mapAfter = await readSessionMap(cacheDir)
    expect(mapAfter[key]?.cancelled).toBeUndefined()
    expect(mapAfter[key]?.sentCount).toBe(4)
    await secondAdapter.dispose()
    await store.close()
  })
})
