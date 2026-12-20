import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyIssues, type IssueAction, listOpenIssues, type OpenIssue, planIssues } from './issues.ts'
import type { StepResult } from './run.ts'

const RUN = 'https://github.com/notKvS/chomusuke/actions/runs/1'
const NAMES = { audius: 'Audius', jamendo: 'Jamendo' }
const step = (plugin: string, name: string, kind: StepResult['kind'], detail = ''): StepResult => ({
  plugin,
  step: name,
  kind,
  detail,
  ms: 1
})
const failing = [step('audius', 'search', 'fail', '0 results'), step('audius', 'test', 'ok')]
const passing = [step('audius', 'search', 'ok', '12 results')]

function openIssueFrom(actions: IssueAction[]): OpenIssue {
  const open = actions[0]
  assert.equal(open.kind, 'open')
  return { number: 7, title: open.kind === 'open' ? open.title : '', body: open.kind === 'open' ? open.body : '' }
}

test('opens an issue for a new failure', () => {
  const actions = planIssues(failing, [], NAMES, RUN)
  assert.equal(actions.length, 1)
  const [action] = actions
  assert.equal(action.kind, 'open')
  if (action.kind !== 'open') return
  assert.equal(action.title, 'Plugin check: Audius is failing')
  assert.ok(action.body.includes('search'))
  assert.ok(action.body.includes('0 results'))
  assert.ok(action.body.includes(RUN))
})

test('updates without a comment when the error is the same', () => {
  const issue = openIssueFrom(planIssues(failing, [], NAMES, RUN))
  const [action] = planIssues(failing, [issue], NAMES, 'https://github.com/notKvS/chomusuke/actions/runs/2')
  assert.equal(action.kind, 'update')
  if (action.kind !== 'update') return
  assert.equal(action.number, 7)
  assert.equal(action.comment, undefined)
  assert.ok(action.body.includes('runs/2'))
})

test('comments when the error changed', () => {
  const issue = openIssueFrom(planIssues(failing, [], NAMES, RUN))
  const changed = [step('audius', 'search', 'fail', 'HTTP 503')]
  const [action] = planIssues(changed, [issue], NAMES, RUN)
  assert.equal(action.kind, 'update')
  if (action.kind !== 'update') return
  assert.ok(action.comment?.includes('HTTP 503'))
  assert.ok(action.body.includes('HTTP 503'))
})

test('closes when passing again', () => {
  const issue = openIssueFrom(planIssues(failing, [], NAMES, RUN))
  assert.deepEqual(planIssues(passing, [issue], NAMES, RUN), [
    { kind: 'close', number: 7, comment: `Passing again (${RUN}).` }
  ])
})

test('leaves passing plugins with no issue alone', () => {
  assert.deepEqual(planIssues(passing, [], NAMES, RUN), [])
})

test('leaves an issue alone when its plugin was not checked', () => {
  const stray: OpenIssue = { number: 3, title: 'Plugin check: Jamendo is failing', body: '' }
  assert.deepEqual(planIssues(passing, [stray], NAMES, RUN), [])
})

test('a warning alone does not open an issue', () => {
  assert.deepEqual(planIssues([step('audius', 'open', 'warn', 'not a bot')], [], NAMES, RUN), [])
})

test('applyIssues sends the label', async () => {
  const calls: { method: string; url: string; body: unknown; auth: string | null }[] = []
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({
      method: init?.method ?? 'GET',
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get('authorization')
    })
    return new Response('{}', { status: 201 })
  }) as typeof fetch
  await applyIssues(
    [
      { kind: 'open', title: 'T', body: 'B' },
      { kind: 'update', number: 4, body: 'B2', comment: 'changed' },
      { kind: 'close', number: 5, comment: 'Passing again.' }
    ],
    'o/r',
    'tok',
    fetchImpl
  )
  assert.deepEqual(
    calls.map(c => `${c.method} ${c.url.replace('https://api.github.com', '')}`),
    [
      'POST /repos/o/r/issues',
      'PATCH /repos/o/r/issues/4',
      'POST /repos/o/r/issues/4/comments',
      'POST /repos/o/r/issues/5/comments',
      'PATCH /repos/o/r/issues/5'
    ]
  )
  assert.deepEqual(calls[0].body, { title: 'T', body: 'B', labels: ['plugin-check'] })
  assert.deepEqual(calls[4].body, { state: 'closed', state_reason: 'completed' })
  assert.ok(calls.every(c => c.auth === 'Bearer tok'))
})

test('applyIssues fails loudly when GitHub refuses', async () => {
  const fetchImpl = (async () => new Response('no', { status: 403 })) as typeof fetch
  await assert.rejects(applyIssues([{ kind: 'open', title: 'T', body: 'B' }], 'o/r', 'tok', fetchImpl), /403/)
})

test('listOpenIssues finds the check’s issues by label or, if the label was dropped, by title', async () => {
  const issue = (number: number, title: string, labels: string[], extra = {}) => ({
    number,
    title,
    body: 'B',
    labels: labels.map(name => ({ name })),
    ...extra
  })
  const labelled = issue(1, 'Plugin check: Audius is failing', ['plugin-check'])
  const unlabelled = issue(2, 'Plugin check: Jamendo is failing', [])
  const urls: string[] = []
  const fetchImpl = (async (url: unknown) => {
    urls.push(String(url))
    const all = [
      labelled,
      unlabelled,
      issue(3, 'Something else', []),
      issue(4, 'Plugin check: a pull request', ['plugin-check'], { pull_request: {} })
    ]
    const list = String(url).includes('labels=plugin-check')
      ? all.filter(i => i.labels.some(l => l.name === 'plugin-check'))
      : all
    return new Response(JSON.stringify(list))
  }) as typeof fetch
  const open = await listOpenIssues('o/r', 'tok', fetchImpl)
  assert.deepEqual(open.map(i => i.number).sort(), [1, 2])
  assert.ok(urls.every(url => url.startsWith('https://api.github.com/repos/o/r/issues?') && url.includes('state=open')))
})
