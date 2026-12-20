export const jobStates = [
  'starting',
  'running',
  'cancelling',
  'interrupted',
  'failed',
  'cancelled',
  'done',
] as const
export type AutomationState = (typeof jobStates)[number]
export type AutomationRow = {
  id: string
  name: string
  status: AutomationState
  attempt: number
  created: number
  updated: number
  total: number
  completed: number
  stage: string
  progress?: number
  error?: string
  remote: boolean
}
export const busyJob = (status: AutomationState) =>
  status === 'starting' || status === 'running' || status === 'cancelling'
export const jobId = (id: string) => typeof id === 'string' && /^job_[a-f0-9]{32}$/.test(id)

export type WorkflowItem = { input: string; duration: number; files: string[] }
export type WorkflowCheck = { token: string; items: WorkflowItem[] }
export type WorkflowSubmission = { id: string; directory: string }
