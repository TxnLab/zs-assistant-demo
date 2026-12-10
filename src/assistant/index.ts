/**
 * The app-specific half of the assistant: its instructions, the data it is
 * shown, its tools, and the chat controller the UI renders. The generic half,
 * which pays for and runs each answer, is `src/zs`.
 */
export { createApprovals } from './approvals'
export type { Approvals, PendingApproval, Proposal } from './approvals'
export { createChat } from './chat'
export type { Chat, ChatState, ChatTurn } from './chat'
export { contextPack } from './context'
export { systemMessage } from './system-prompt'
export { spendingTools } from './tools'
export type { ToolDeps } from './tools'
export { untrusted } from './untrusted'
