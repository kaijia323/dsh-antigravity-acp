/**
 * Declare the auxiliary request purpose this bundle consumes.
 *
 * The harness's producers augment `LlmRequestPurposeMap` on their own:
 * `@deepseek-ai/dsh-session-title-llm` declares `'session-title'` and
 * `@deepseek-ai/dsh-compaction-basic` declares `'compaction'`. This bundle
 * special-cases both purposes (deadlines, worker reuse), so declaring them here
 * keeps the comparisons meaningful when those producer packages are not part of
 * the bundle's own dependency graph. Interface merging keeps every declaration
 * compatible when they meet.
 * @module dsh-bundle-antigravity-acp/request-purpose
 */
import '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface LlmRequestPurposeMap {
    'session-title': true
    'compaction': true
  }
}
