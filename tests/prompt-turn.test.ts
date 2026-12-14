/**
 * PromptTurn 回合收尾的离线回归：agy 在出口 IP 被 Google 地理拒绝时，会把 API 错误
 * （HTTP 400）当成**正常回答文本**经 `agent_message_chunk` 回吐，prompt 仍以 end_turn
 * 正常应答。插件必须在空回复判定之前把整段命中转成 AGY_API_LOCATION_UNSUPPORTED，
 * 否则宿主只会看到一段"回答"、llm-retry 永远收不到 error。
 *
 * 全部用 fake AgentLink（可控 deferred prompt）+ fake 桥，不起子进程、不连网络；
 * 地区事件文件写进每个用例独立的临时目录，不碰真实 HOME。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PromptRequest, PromptResponse, SessionNotification, StopReason } from '@agentclientprotocol/sdk'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AgentLink } from '../src/protocol/agent-link.js'
import type { McpToolBridge } from '../src/bridge/mcp-bridge.js'
import { AGY_TURN_ERROR, PromptTurn } from '../src/adapter/prompt-turn.js'

const SESSION_ID = 'session-location-test'

/** agy 1.5.23 实测的回吐形状：整段就是这一行。 */
const BASE_TEXT = '⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.'
const MESSAGE_ONLY = 'FAILED_PRECONDITION (code 400): User location is not supported for the API use'

type TerminalRecord = { reason: string; info?: { clean?: boolean; aborted?: boolean } }

interface Harness {
  turn: PromptTurn
  /** 以给定 stopReason 完成当前在途的 session/prompt。 */
  settle(response: PromptResponse): void
  terminated: TerminalRecord[]
  /** 当前回合发出的 session/cancel 次数与 sessionId。 */
  cancels: string[]
  /** 传给 AgentLink.prompt 的请求选项（超时由 PromptTurn 的看门狗接管）。 */
  promptOptions: Array<{ timeoutMs?: number; signal?: AbortSignal }>
}

function createHarness(options: {
  oneShot?: boolean
  hasPending?: () => boolean
  promptTimeoutMs?: number
  promptIdleTimeoutMs?: number
} = {}): Harness {
  const pending: Array<{ resolve(response: PromptResponse): void; reject(error: Error): void }> = []
  const cancels: string[] = []
  const promptOptions: Array<{ timeoutMs?: number; signal?: AbortSignal }> = []
  const link = {
    prompt(_params: PromptRequest, requestOptions?: { timeoutMs?: number; signal?: AbortSignal }): Promise<PromptResponse> {
      promptOptions.push(requestOptions ?? {})
      return new Promise<PromptResponse>((resolve, reject) => {
        pending.push({ resolve, reject })
        // 模拟 AgentLink 的 signal 语义：中止时拒绝在途 prompt（生产中还会发 $/cancel_request）。
        requestOptions?.signal?.addEventListener('abort', () => {
          reject(new Error('ACP 请求被中止: session/prompt'))
        }, { once: true })
      })
    },
    cancel(sessionId: string): Promise<void> {
      cancels.push(sessionId)
      return Promise.resolve()
    },
  }
  const bridge = {
    toolNames: () => [],
    toolSchemas: () => [],
    hasPending: options.hasPending ?? (() => false),
    resetPending: () => {},
    deliverResults: async () => {},
  } as unknown as McpToolBridge
  const terminated: TerminalRecord[] = []
  const turn = new PromptTurn(SESSION_ID, {
    link: link as unknown as AgentLink,
    bridge,
    promptTimeoutMs: options.promptTimeoutMs ?? 5_000,
    ...(options.promptIdleTimeoutMs === undefined ? {} : { promptIdleTimeoutMs: options.promptIdleTimeoutMs }),
    parkSettleMs: 5,
    ...(options.oneShot ? { oneShot: true } : {}),
    onTerminate: (reason, info) => { terminated.push({ reason, info }) },
  })
  return {
    turn,
    settle(response) {
      const entry = pending.at(-1)
      if (!entry) throw new Error('本回合没有在途的 session/prompt')
      entry.resolve(response)
    },
    terminated,
    cancels,
    promptOptions,
  }
}

function textChunk(text: string, messageId = 'm1'): SessionNotification {
  return {
    sessionId: SESSION_ID,
    update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } },
  }
}

function thoughtChunk(text: string, messageId = 't1'): SessionNotification {
  return {
    sessionId: SESSION_ID,
    update: { sessionUpdate: 'agent_thought_chunk', messageId, content: { type: 'text', text } },
  }
}

async function drain(turn: PromptTurn): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for (;;) {
    const chunk = await turn.nextChunk()
    if (!chunk) return chunks
    chunks.push(chunk)
  }
}

function finishReason(chunks: StreamChunk[]): Extract<StreamChunk, { type: 'finish' }>['reason'] {
  const last = chunks.at(-1)
  if (!last || last.type !== 'finish') throw new Error('最后一个 chunk 不是 finish：' + JSON.stringify(last))
  return last.reason
}

/** 起一轮、喂若干 session/update、以给定 stopReason 应答并收齐 chunk。 */
async function runTurn(
  harness: Harness,
  updates: SessionNotification[],
  stopReason: StopReason = 'end_turn',
  promptText = '请回答',
): Promise<StreamChunk[]> {
  harness.turn.startPrompt([{ type: 'text', text: promptText }])
  for (const update of updates) harness.turn.handleSessionUpdate(update)
  harness.settle({ stopReason })
  return await drain(harness.turn)
}

function apiLocationError(): unknown {
  return {
    kind: 'error',
    failure: expect.objectContaining({ code: AGY_TURN_ERROR.API_LOCATION_UNSUPPORTED, status: 400 }),
  }
}

let tempRoot = ''
let eventFile = ''
let previousEventsPath: string | undefined

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'agy-location-events-'))
  eventFile = join(tempRoot, 'state', 'location-events.jsonl')
  previousEventsPath = process.env.DSH_ANTIGRAVITY_LOCATION_EVENTS
  process.env.DSH_ANTIGRAVITY_LOCATION_EVENTS = eventFile
})

afterEach(() => {
  vi.useRealTimers()
  if (previousEventsPath === undefined) delete process.env.DSH_ANTIGRAVITY_LOCATION_EVENTS
  else process.env.DSH_ANTIGRAVITY_LOCATION_EVENTS = previousEventsPath
  rmSync(tempRoot, { recursive: true, force: true })
  tempRoot = ''
  eventFile = ''
})

describe('PromptTurn：agy 把 400 地理限制当回答文本回吐', () => {
  it('end_turn + 单块完整文案 → error finish + 新错误码 + clean', async () => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(BASE_TEXT)])
    // 队列不动：文案照旧流给宿主（外部守护靠 finish 的 error 判断失败）。
    expect(chunks.some((chunk) => chunk.type === 'text-delta')).toBe(true)
    expect(finishReason(chunks)).toEqual(apiLocationError())
    expect(harness.terminated).toHaveLength(1)
    expect(harness.terminated[0]?.info).toEqual({ clean: true })
    expect(harness.terminated[0]?.reason).toContain('400')
  })

  it('同一文案拆成多个 chunk → 仍报错', async () => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [
      textChunk('⚠ FAILED_PRECONDITION '),
      textChunk('(code 400): User location is '),
      textChunk('not supported for the API use.'),
    ])
    expect(finishReason(chunks)).toEqual(apiLocationError())
  })

  const normalized = [
    { name: '首尾换行', text: '\n' + BASE_TEXT + '\n' },
    { name: 'CRLF 包裹', text: '\r\n' + BASE_TEXT + '\r\n' },
    { name: 'VS16 变体且省略句号', text: '\u26A0\uFE0F ' + MESSAGE_ONLY },
    { name: '省略警告符号与句号', text: MESSAGE_ONLY },
    { name: '句末多空格', text: BASE_TEXT + '   ' },
    { name: '内部多空白', text: '⚠   ' + MESSAGE_ONLY + '  ' },
  ]
  it.each(normalized)('空白/变体归一后仍命中：$name', async ({ text }) => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(text)])
    expect(finishReason(chunks)).toEqual(apiLocationError())
  })

  const backtick = String.fromCharCode(96)
  const negatives = [
    { name: '被反引号包裹（引用）', text: backtick + BASE_TEXT + backtick },
    { name: '错误行前后有解释', text: '上游把错误当成回答了：\n' + BASE_TEXT + '\n请检查代理后重试。' },
    { name: '错误行前有前缀', text: 'The request failed: ' + BASE_TEXT },
  ]
  it.each(negatives)('正常回答不误判：$name', async ({ text }) => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(text)])
    expect(finishReason(chunks)).toEqual({ kind: 'stop' })
    expect(harness.terminated).toHaveLength(0)
    expect(existsSync(eventFile)).toBe(false)
  })

  const sameShape = [
    { name: 'code 500', text: '⚠ FAILED_PRECONDITION (code 500): User location is not supported for the API use.' },
    { name: '文案不同', text: '⚠ FAILED_PRECONDITION (code 400): Quota exceeded for this project.' },
    { name: '状态不同', text: '⚠ RESOURCE_EXHAUSTED (code 400): User location is not supported for the API use.' },
  ]
  it.each(sameShape)('句式相同但不命中：$name', async ({ text }) => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(text)])
    expect(finishReason(chunks)).toEqual({ kind: 'stop' })
    expect(existsSync(eventFile)).toBe(false)
  })

  it('max_turn_requests + 整段文案 → 仍转成新码并写事件', async () => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(BASE_TEXT)], 'max_turn_requests')
    expect(finishReason(chunks)).toEqual(apiLocationError())
    expect(readFileSync(eventFile, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('max_tokens + 整段文案 → 仍转成新码并写事件', async () => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(BASE_TEXT)], 'max_tokens')
    expect(finishReason(chunks)).toEqual(apiLocationError())
    expect(readFileSync(eventFile, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('max_turn_requests + 正常文本 → 仍是 max-tokens', async () => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk('这是一个正常但被截断的回答。')], 'max_turn_requests')
    expect(finishReason(chunks)).toEqual({ kind: 'max-tokens' })
    expect(harness.terminated).toHaveLength(0)
    expect(existsSync(eventFile)).toBe(false)
  })

  it('aborted 优先：整段文案不改写取消语义', async () => {
    const harness = createHarness()
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    harness.turn.handleSessionUpdate(textChunk(BASE_TEXT))
    harness.turn.abort('用户取消')
    const chunks = await drain(harness.turn)
    expect(finishReason(chunks)).toEqual({
      kind: 'aborted',
      failure: expect.objectContaining({ code: AGY_TURN_ERROR.ABORTED }),
    })
    // 迟到的正常应答不能再改写已封口的回合，也不能补写事件。
    harness.settle({ stopReason: 'end_turn' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(existsSync(eventFile)).toBe(false)
    expect(harness.terminated).toHaveLength(1)
  })

  it('只有思考块含该文案 → 仍是空回复，不是新码', async () => {
    const harness = createHarness()
    const chunks = await runTurn(harness, [thoughtChunk(BASE_TEXT)])
    expect(finishReason(chunks)).toEqual({
      kind: 'error',
      failure: expect.objectContaining({ code: AGY_TURN_ERROR.EMPTY_RESPONSE }),
    })
    expect(existsSync(eventFile)).toBe(false)
  })

  it('一次性请求（标题生成）同样转成错误，不把文案当标题', async () => {
    const harness = createHarness({ oneShot: true })
    const chunks = await runTurn(harness, [textChunk(BASE_TEXT)], 'end_turn', '给这段对话起个标题')
    expect(finishReason(chunks)).toEqual(apiLocationError())
  })

  it('续轮复位：上一段的可见文本不参与本轮的整段识别', async () => {
    let pending = true
    const harness = createHarness({ hasPending: () => pending })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    harness.turn.handleSessionUpdate(textChunk('⚠ FAILED_PRECONDITION '))
    harness.turn.handleParked({ callId: 'call-1', name: 'read', arguments: '{}' })
    // 等 park 聚合窗口封口：有未回喂调用 → finish(tool-calls)。
    expect(finishReason(await drain(harness.turn))).toEqual({ kind: 'tool-calls' })

    pending = false
    harness.turn.resume()
    harness.turn.handleSessionUpdate(textChunk('(code 400): User location is not supported for the API use.'))
    harness.settle({ stopReason: 'end_turn' })
    const chunks = await drain(harness.turn)
    // 若没在 resume 复位 #visibleText，两段拼起来正好是错误文案 → 会误判。
    expect(finishReason(chunks)).toEqual({ kind: 'stop' })
    expect(existsSync(eventFile)).toBe(false)
  })

  it('命中时追加脱敏事件行：目录 0700 / 文件 0600 / 只追加', async () => {
    const first = createHarness()
    const chunks = await runTurn(first, [textChunk(BASE_TEXT)], 'end_turn', 'PROMPT_MARKER_不落盘')
    expect(finishReason(chunks)).toEqual(apiLocationError())
    // 第二次命中必须追加，而不是覆盖。
    const second = createHarness()
    await runTurn(second, [textChunk(BASE_TEXT)])

    const lines = readFileSync(eventFile, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    const event = JSON.parse(lines[0] ?? '') as Record<string, unknown>
    expect(Object.keys(event).sort()).toEqual(['code', 'message', 'pid', 'status', 'ts'])
    expect(event.code).toBe(AGY_TURN_ERROR.API_LOCATION_UNSUPPORTED)
    expect(event.status).toBe(400)
    expect(event.pid).toBe(process.pid)
    expect(new Date(String(event.ts)).toISOString()).toBe(event.ts)
    expect(typeof event.message).toBe('string')
    expect(String(event.message)).not.toBe('')
    // 不写 prompt、模型输出、会话 id 或凭据。
    expect(JSON.stringify(event)).not.toContain('PROMPT_MARKER')
    expect(JSON.stringify(event)).not.toContain(SESSION_ID)
    expect(statSync(dirname(eventFile)).mode & 0o777).toBe(0o700)
    expect(statSync(eventFile).mode & 0o777).toBe(0o600)
  })

  it('事件写入失败（路径被目录占住）→ 回合仍返回同一个 error finish', async () => {
    const blocked = join(tempRoot, 'blocked-events.jsonl')
    mkdirSync(blocked, { recursive: true })
    process.env.DSH_ANTIGRAVITY_LOCATION_EVENTS = blocked
    const harness = createHarness()
    const chunks = await runTurn(harness, [textChunk(BASE_TEXT)])
    expect(finishReason(chunks)).toEqual(apiLocationError())
    expect(harness.terminated[0]?.info).toEqual({ clean: true })
    expect(statSync(blocked).isDirectory()).toBe(true)
  })
})

describe('PromptTurn：活动看门狗（静默超时 / 总时长上限）', () => {
  it('连续静默超过 promptIdleTimeoutMs → AGY_PROMPT_IDLE_TIMEOUT，并请求取消且结束在途请求', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ promptTimeoutMs: 0, promptIdleTimeoutMs: 1_000 })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    const drained = drain(harness.turn)

    await vi.advanceTimersByTimeAsync(999)
    expect(harness.terminated).toHaveLength(0)
    expect(harness.cancels).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    const chunks = await drained

    expect(finishReason(chunks)).toEqual({
      kind: 'error',
      failure: expect.objectContaining({
        code: AGY_TURN_ERROR.PROMPT_IDLE_TIMEOUT,
        message: expect.stringContaining('1000ms'),
      }),
    })
    expect(harness.terminated).toHaveLength(1)
    expect(harness.terminated[0]?.info).toEqual({ timedOut: true })
    expect(harness.cancels).toEqual([SESSION_ID])
    // 传输层 deadline 已交给 PromptTurn 管理；看门狗只发 session/cancel，
    // 在途 prompt 请求保留给 agent 的 `cancelled` 应答（取消确认）。
    expect(harness.promptOptions[0]?.timeoutMs).toBe(0)
    expect(harness.promptOptions[0]?.signal).toBeUndefined()
  })

  it('持续有 ACP 活动时会重置静默计时：总时长远超静默上限仍可正常完成', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ promptTimeoutMs: 0, promptIdleTimeoutMs: 1_000 })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])

    await vi.advanceTimersByTimeAsync(800)
    harness.turn.handleSessionUpdate(thoughtChunk('思考中'))
    await vi.advanceTimersByTimeAsync(800)
    harness.turn.handleSessionUpdate(textChunk('回答中'))
    await vi.advanceTimersByTimeAsync(800)
    harness.settle({ stopReason: 'end_turn' })
    const chunks = await drain(harness.turn)

    expect(finishReason(chunks)).toEqual({ kind: 'stop' })
    expect(harness.terminated).toHaveLength(0)
    expect(harness.cancels).toHaveLength(0)
  })

  it('等待 DSH 执行工具结果期间暂停静默计时；resume 后重新计时', async () => {
    vi.useFakeTimers()
    let pending = true
    const harness = createHarness({
      promptTimeoutMs: 0,
      promptIdleTimeoutMs: 1_000,
      hasPending: () => pending,
    })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    harness.turn.handleParked({ callId: 'call-1', name: 'read', arguments: '{}' })
    await vi.advanceTimersByTimeAsync(5)
    const first = await drain(harness.turn)
    expect(finishReason(first)).toEqual({ kind: 'tool-calls' })

    // 工具执行 10 秒：远超过静默上限，但工具等待不应触发看门狗。
    await vi.advanceTimersByTimeAsync(10_000)
    expect(harness.terminated).toHaveLength(0)
    expect(harness.cancels).toHaveLength(0)

    pending = false
    harness.turn.resume()
    const second = drain(harness.turn)
    await vi.advanceTimersByTimeAsync(1_000)
    const chunks = await second
    expect(finishReason(chunks)).toEqual({
      kind: 'error',
      failure: expect.objectContaining({ code: AGY_TURN_ERROR.PROMPT_IDLE_TIMEOUT }),
    })
  })

  it('promptTimeoutMs 是可选的总时长上限：持续有活动也会到点失败', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ promptTimeoutMs: 1_000, promptIdleTimeoutMs: 0 })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    const drained = drain(harness.turn)
    await vi.advanceTimersByTimeAsync(500)
    harness.turn.handleSessionUpdate(textChunk('仍在输出'))
    await vi.advanceTimersByTimeAsync(500)
    const chunks = await drained

    expect(finishReason(chunks)).toEqual({
      kind: 'error',
      failure: expect.objectContaining({ code: AGY_TURN_ERROR.PROMPT_TIMEOUT }),
    })
    expect(harness.cancels).toEqual([SESSION_ID])
  })

  it('等待工具结果期间总时长也暂停，resume 后只继续剩余预算', async () => {
    vi.useFakeTimers()
    let pending = true
    const harness = createHarness({
      promptTimeoutMs: 1_000,
      promptIdleTimeoutMs: 0,
      hasPending: () => pending,
    })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    await vi.advanceTimersByTimeAsync(400)
    harness.turn.handleParked({ callId: 'call-1', name: 'read', arguments: '{}' })
    await vi.advanceTimersByTimeAsync(5)
    expect(finishReason(await drain(harness.turn))).toEqual({ kind: 'tool-calls' })

    // 工具执行 10 秒不消耗总时长预算。
    await vi.advanceTimersByTimeAsync(10_000)
    expect(harness.terminated).toHaveLength(0)

    pending = false
    harness.turn.resume()
    const drained = drain(harness.turn)
    // 已消耗约 405ms（含 park 聚合窗口），剩余预算应小于 600ms、明显大于 590ms。
    await vi.advanceTimersByTimeAsync(590)
    expect(harness.terminated).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(10)
    const chunks = await drained
    expect(finishReason(chunks)).toEqual({
      kind: 'error',
      failure: expect.objectContaining({ code: AGY_TURN_ERROR.PROMPT_TIMEOUT }),
    })
  })

  it('promptTimeoutMs=0 且 promptIdleTimeoutMs=0 时不设任何时长限制', async () => {
    vi.useFakeTimers()
    const harness = createHarness({ promptTimeoutMs: 0, promptIdleTimeoutMs: 0 })
    harness.turn.startPrompt([{ type: 'text', text: '你好' }])
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(harness.terminated).toHaveLength(0)
    expect(harness.cancels).toHaveLength(0)

    harness.turn.handleSessionUpdate(textChunk('想好了'))
    harness.settle({ stopReason: 'end_turn' })
    const chunks = await drain(harness.turn)
    expect(finishReason(chunks)).toEqual({ kind: 'stop' })
  })
})
