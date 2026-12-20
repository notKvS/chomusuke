// GitHub issues for the plugin check: one open issue per failing plugin, updated while it keeps failing and closed
// once it passes again.
import type { StepResult } from './run.ts'

export interface OpenIssue {
  number: number
  title: string
  body: string
}

export type IssueAction =
  | { kind: 'open'; title: string; body: string }
  | { kind: 'update'; number: number; body: string; comment?: string }
  | { kind: 'close'; number: number; comment: string }

const LABEL = 'plugin-check'
const API = 'https://api.github.com'
const MAX_DETAIL = 300

const TITLE_PREFIX = 'Plugin check: '

const titleOf = (name: string): string => `${TITLE_PREFIX}${name} is failing`

/** One line per failing step: the part of the body that says what is wrong. */
function failureLines(results: StepResult[]): string[] {
  return results
    .filter(r => r.kind === 'fail')
    .map(r => `- \`${r.step}\`: ${r.detail.replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL)}`)
}

const isFailureLine = (line: string): boolean => line.startsWith('- `')

function bodyOf(name: string, lines: string[], runUrl: string): string {
  return `The daily plugin check found ${name} failing (${runUrl}).\n\n${lines.join('\n')}\n`
}

/** What to do on GitHub so the open issues match this run's results. */
export function planIssues(
  results: StepResult[],
  open: OpenIssue[],
  names: Record<string, string>,
  runUrl: string
): IssueAction[] {
  const actions: IssueAction[] = []
  for (const id of new Set(results.map(r => r.plugin))) {
    const mine = results.filter(r => r.plugin === id)
    const name = names[id] ?? id
    const title = titleOf(name)
    const issue = open.find(i => i.title === title)
    const lines = failureLines(mine)
    if (lines.length === 0) {
      if (issue) actions.push({ kind: 'close', number: issue.number, comment: `Passing again (${runUrl}).` })
      continue
    }
    const body = bodyOf(name, lines, runUrl)
    if (!issue) {
      actions.push({ kind: 'open', title, body })
      continue
    }
    const before = issue.body.split('\n').filter(isFailureLine)
    const same = before.length === lines.length && before.every((line, i) => line === lines[i])
    actions.push({
      kind: 'update',
      number: issue.number,
      body,
      ...(same ? {} : { comment: `Failing differently now (${runUrl}):\n\n${lines.join('\n')}` })
    })
  }
  return actions
}

async function github(
  fetchImpl: typeof fetch,
  token: string,
  method: string,
  endpoint: string,
  body?: unknown
): Promise<unknown> {
  const res = await fetchImpl(`${API}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'chomusuke-plugin-check',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${endpoint}`)
  return res.json()
}

/**
 * The check's open issues: labelled plugin-check, or titled like one in case GitHub didn't keep the label (each run
 * would open a duplicate otherwise). Pull requests share the endpoint and are skipped.
 */
export async function listOpenIssues(repo: string, token: string, fetchImpl = fetch): Promise<OpenIssue[]> {
  type Listed = { number: number; title: string; body?: string | null; pull_request?: unknown }
  const list = async (query: string) =>
    (await github(fetchImpl, token, 'GET', `/repos/${repo}/issues?${query}state=open&per_page=100`)) as Listed[]
  const labelled = await list(`labels=${LABEL}&`)
  const titled = (await list('')).filter(issue => issue.title.startsWith(TITLE_PREFIX))
  const found = new Map<number, OpenIssue>()
  for (const { number, title, body, pull_request } of [...labelled, ...titled])
    if (!pull_request) found.set(number, { number, title, body: body ?? '' })
  return [...found.values()]
}

export async function applyIssues(
  actions: IssueAction[],
  repo: string,
  token: string,
  fetchImpl = fetch
): Promise<void> {
  const call = (method: string, endpoint: string, body: unknown) => github(fetchImpl, token, method, endpoint, body)
  for (const action of actions) {
    if (action.kind === 'open') {
      await call('POST', `/repos/${repo}/issues`, { title: action.title, body: action.body, labels: [LABEL] })
    } else if (action.kind === 'update') {
      await call('PATCH', `/repos/${repo}/issues/${action.number}`, { body: action.body })
      if (action.comment)
        await call('POST', `/repos/${repo}/issues/${action.number}/comments`, { body: action.comment })
    } else {
      await call('POST', `/repos/${repo}/issues/${action.number}/comments`, { body: action.comment })
      await call('PATCH', `/repos/${repo}/issues/${action.number}`, { state: 'closed', state_reason: 'completed' })
    }
  }
}
