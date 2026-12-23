// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CodexNativeClient } from './codex-native-client'
import { DESTRUCTIVE_DENYLIST } from './spawn-flags'

// A real stdio pipe, with the non-experimental v2 envelopes from codex-cli 0.179.
const stub = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const write = msg => process.stdout.write(JSON.stringify(msg) + '\\n')
let initialized = false
const threadId = 't1', turnId = 'v1'
const event = (method, params) => write({method, params: {threadId,turnId,...params}})
const item = (type, id, fields) => event('item/started',{item:{type,id,...fields}})
const approval = (id, kind, fields) => write({
  id,method:'item/'+kind+'/requestApproval',params:{threadId,turnId,startedAtMs:1,...fields},
})
const done = () => event('turn/completed',{turn:{id:turnId,status:'completed',items:[]}})
rl.on('line', line => {
  const {id,method,params:p,result,error} = JSON.parse(line)
  const reply = result => write({id,result})
  if (method === 'initialize') {
    if (initialized || p.clientInfo.name !== (process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE || 'pitwall')) process.exit(2)
    return reply({userAgent:'fake'})
  }
  if (method === 'initialized') { initialized = true; return }
  if (!initialized) process.exit(3)
  if (method === 'model/list') return reply({
    data:[{id:'m',model:'m',displayName:'Model',supportedReasoningEfforts:[{reasoningEffort:'low'}],defaultReasoningEffort:'low'}]
  })
  if (method === 'thread/start' || method === 'thread/resume') {
    if (p.approvalPolicy !== 'on-request' || p.approvalsReviewer !== 'user') process.exit(4)
    const history = [
      {type:'userMessage',id:'u',content:[{type:'text',text:'Earlier'}]},
      {type:'reasoning',id:'r',summary:['internal']},
      {type:'agentMessage',id:'a',text:'Hidden SECRET'},
    ]
    const cwd = p.model === 'wrong-cwd' ? '/missing-folder' : p.cwd
    const sandbox = {type:p.model === 'unsafe' ? 'dangerFullAccess' : p.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite'}
    return reply({cwd,sandbox,approvalPolicy:p.approvalPolicy,approvalsReviewer:p.approvalsReviewer,model:p.model,thread:{id:threadId,turns:p.threadId ? [{id:'v0',items:history,status:'completed'}] : []}})
  }
  if (method === 'turn/start') {
    if (p.threadId !== threadId || p.effort !== 'low') process.exit(5)
    const text = p.input[0].text
    if (text === 'error') return write({id,error:{code:-32603,message:'private database path'}})
    if (text === 'exit') return process.exit(12)
    reply({turn:{id:turnId,status:'inProgress',items:[]}})
    event('turn/started',{turn:{id:turnId,status:'inProgress',items:[]}})
    item('userMessage','u1',{content:p.input})
    const tokenUsage = {total:{totalTokens:8020,outputTokens:20},last:{totalTokens:420},modelContextWindow:10000}
    event('thread/tokenUsage/updated',{tokenUsage})
    event('thread/tokenUsage/updated',{turnId:'other',tokenUsage:{...tokenUsage,modelContextWindow:1}})
    event('item/agentMessage/delta',{itemId:'a1',delta:'foreign',threadId:'other'})
    event('item/agentMessage/delta',{itemId:'a1',delta:'stale',turnId:'past'})
    event('item/reasoning/textDelta',{itemId:'r',delta:'internal'})
    item('agentMessage','a1',{text:''})
    event('item/agentMessage/delta',{itemId:'a1',delta:'Hi SE'})
    event('item/agentMessage/delta',{itemId:'a1',delta:'CRET'})
    event('turn/completed',{turn:{id:'v0',status:'completed',items:[]}})
    if (text === 'approval') {
      item('commandExecution','c',{command:'ls',cwd:'/repo'})
      approval(11,'commandExecution',{itemId:'c',command:'ls',cwd:'/repo',reason:'Check SECRET'})
      item('fileChange','f',{changes:[{path:'a.ts',kind:{type:'add'},diff:'+example'}]})
      approval('req-file','fileChange',{itemId:'f'})
    }
    if (text === 'masked') {
      item('commandExecution','masked-command',{command:'echo SECRET',cwd:'/repo'})
      approval(27,'commandExecution',{itemId:'masked-command'})
      item('commandExecution','masked-cwd',{command:'ls',cwd:'/SECRET'})
      approval(28,'commandExecution',{itemId:'masked-cwd'})
      item('fileChange','masked-file',{changes:[{path:'a.ts',kind:{type:'add'},diff:'+SECRET'}]})
      approval(29,'fileChange',{itemId:'masked-file'})
    }
    if (text === 'unsupported') {
      item('commandExecution','priv',{command:'ls',cwd:'/repo'})
      approval(25,'commandExecution',{itemId:'priv',additionalPermissions:{network:{enabled:true}}})
      approval(26,'commandExecution',{itemId:'priv',availableDecisions:['decline']})
      approval(21,'commandExecution',{itemId:'c',threadId:'other',command:'rm'})
      approval(22,'commandExecution',{itemId:'missing',command:'ls'})
      approval(23,'permissions',{itemId:'p'})
    }
    // Shape observed with codex-cli 0.179: shell-wrapped, and no "decline" on offer.
    const offered = command => ({
      kind:'command',environmentId:null,command:"/usr/bin/zsh -lc '"+command+"'",
      commandActions:[{type:'unknown',command}],
      availableDecisions:['accept',{acceptWithExecpolicyAmendment:{execpolicy_amendment:command.split(' ')}},'cancel'],
    })
    if (text === 'destructive') {
      item('commandExecution','push',{command:"/usr/bin/zsh -lc 'git add . && git push -f origin x'",cwd:'/repo'})
      approval(31,'commandExecution',{itemId:'push',...offered('git add . && git push -f origin x')})
      item('commandExecution','other',{command:'ls',cwd:'/repo'})
      approval(32,'commandExecution',{itemId:'other',...offered('ls'),commandActions:[{type:'unknown',command:'rm -rf SECRET'}]})
      approval(33,'commandExecution',{itemId:'other',...offered('git merge x')})
    }
    if (text.startsWith('git ')) {
      const wrapped = "/usr/bin/zsh -lc '"+text+"'"
      item('commandExecution','auto',{command:wrapped,cwd:process.cwd()})
      approval(38,'commandExecution',{itemId:'auto',...offered(text),cwd:process.cwd()})
    }
    if (text === 'outside') {
      item('commandExecution','auto',{command:'git add .',cwd:'/'})
      approval(38,'commandExecution',{itemId:'auto',command:'git add .',cwd:'/'})
    }
    if (text === 'push network') {
      const command = 'git push origin feat/x', cwd = process.cwd()
      item('commandExecution','auto',{command,cwd})
      approval(38,'commandExecution',{itemId:'auto',command,cwd,networkApprovalContext:{host:'github.com',protocol:'https'}})
    }
    if (text === 'mismatch') {
      const cwd = process.cwd()
      item('commandExecution','auto',{command:'curl x',cwd})
      approval(38,'commandExecution',{itemId:'auto',command:'git add .',cwd})
    }
    if (text === 'network') {
      item('commandExecution','fetch',{command:'curl https://api.example.com',cwd:'/repo'})
      approval(34,'commandExecution',{itemId:'fetch',command:null,networkApprovalContext:{host:'SECRET.example.com',protocol:'https'}})
      approval(35,'commandExecution',{itemId:'fetch',command:null,networkApprovalContext:{protocol:'https'}})
      approval(36,'commandExecution',{itemId:'fetch',command:null,networkApprovalContext:{host:'api.example.com',protocol:'https'}})
    }
    if (text === 'grants') {
      item('commandExecution','grant',{command:'ls',cwd:'/repo'})
      approval(37,'commandExecution',{itemId:'grant',grantRoot:'/repo'})
    }
    if (text === 'cancel') {
      item('commandExecution','x',{command:'ls',cwd:'/repo'})
      approval(24,'commandExecution',{itemId:'x',command:'ls'})
      event('serverRequest/resolved',{requestId:24})
      done()
    }
    return
  }
  if (method === 'turn/interrupt') {
    if (p.threadId !== threadId || p.turnId !== turnId) process.exit(6)
    reply({})
    event('turn/completed',{turn:{id:turnId,status:'interrupted',items:[]}})
    return
  }
  if ([27,28,29].includes(id)) {
    if (result?.decision !== 'decline') process.exit(9)
    if (id === 29) done()
    return
  }
  if ([31,32,34,35].includes(id)) {
    if (result?.decision !== 'decline') process.exit(10)
    return
  }
  if (id === 33 || id === 36 || id === 38) {
    event('item/agentMessage/delta',{itemId:'a1',delta:' '+id+':'+JSON.stringify(result.decision)})
    return done()
  }
  if (id === 37) {
    if (result?.decision !== 'decline') process.exit(11)
    return done()
  }
  if (id === 11 && result.decision === 'accept') return
  if (id === 'req-file' && result.decision === 'decline') {
    event('item/completed',{item:{type:'agentMessage',id:'a1',text:'Final SECRET'}})
    return done()
  }
  if ([21,22,23,25,26].includes(id)) {
    if (result?.decision !== 'decline' && !error) process.exit(7)
    if (id === 23) done()
    return
  }
  process.exit(8)
})
`

const clients: CodexNativeClient[] = []
let repo: string
beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'codex-client-')))
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'init')
  git('branch', 'feat/x')
  git('remote', 'add', 'origin', 'https://example.com/r.git')
})
const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
afterEach(() => rmSync(repo, { recursive: true, force: true }))
function setup(command = process.execPath, denylist?: readonly string[]) {
  const onExit = vi.fn()
  const onThread = vi.fn()
  const client = new CodexNativeClient({
    command,
    args: ['-e', stub],
    env: { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'pitwall_0123', PATH: process.env.PATH },
    cwd: repo,
    onExit,
    onThread,
    onChange: () => {},
    denylist,
    redact: (text) => text.replaceAll('SECRET', '***'),
  })
  clients.push(client)
  return { client, onExit, onThread }
}
const options = { sandbox: 'read-only', model: 'm', effort: 'low' } as const
afterEach(() => {
  for (const client of clients.splice(0)) client.close()
})

it('chooses supported effort for the actual child model and leaves an explicit choice alone', async () => {
  for (const settings of [
    { model: 'm', complexity: 'routine' },
    { model: 'm', complexity: 'complex', effort: 'low' },
  ] as const) {
    const { client } = setup()
    await client.start({ ...settings, sandbox: 'read-only' })
    // The stdio peer refuses any effort other than 'low', including an omitted one.
    await client.send('cancel')
    await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  }
})

it('initializes once, hydrates only visible history, streams the active turn and interrupts it', async () => {
  const { client, onThread } = setup()
  expect(await client.models()).toEqual([
    { id: 'm', name: 'Model', efforts: ['low'], defaultEffort: 'low' },
  ])
  await client.start({ ...options, threadId: 't1' })
  expect(onThread).toHaveBeenCalledWith('t1')
  expect(client.state.messages).toEqual([
    { role: 'user', text: 'Earlier' },
    { role: 'assistant', text: 'Hidden ***' },
  ])
  await client.send('new')
  await vi.waitFor(() =>
    expect(client.state.messages.slice(2)).toEqual([
      { role: 'user', text: 'new' },
      { role: 'assistant', text: 'Hi ***' },
    ]),
  )
  expect(client.state.status).toBe('working')
  expect(client.state.usage).toEqual({ total: 8020, output: 20, context: 420, limit: 10000 })
  await expect(client.send('extra')).rejects.toThrow()
  await client.interrupt()
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(client.turnInterrupted).toBe(true)
  await client.send('cancel')
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(client.turnInterrupted).toBe(false)
})
it('correlates simultaneous requests, rejects stale answers and replaces deltas with final text', async () => {
  const { client } = setup()
  await client.start(options)
  await client.send('approval')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(2))
  expect(client.state.status).toBe('waiting')
  const [cmd, file] = client.state.approvals
  expect(cmd).toMatchObject({ kind: 'command', detail: 'ls', cwd: '/repo', reason: 'Check ***' })
  expect(file.kind).toBe('file')
  expect(file.detail).toContain('a.ts')
  expect(JSON.stringify(client.state)).not.toContain('SECRET')
  client.answer(cmd.id, 'accept')
  expect(() => client.answer(cmd.id, 'accept')).toThrow()
  expect(client.state.status).toBe('waiting')
  client.answer(file.id, 'decline')
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(client.state.messages).toEqual([
    { role: 'user', text: 'approval' },
    { role: 'assistant', text: 'Final ***' },
  ])
})
it('declines actions automatically when any command, path or change is hidden', async () => {
  const { client } = setup()
  await client.start(options)
  await client.send('masked')
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(client.state.approvals).toEqual([])
  expect(client.state.error).toContain('ocultos')
  expect(JSON.stringify(client.state)).not.toContain('SECRET')
})

it('refuses destructive commands of a handoff child by itself and leaves the rest to the user', async () => {
  const { client } = setup(undefined, DESTRUCTIVE_DENYLIST)
  await client.start(options)
  await client.send('destructive')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(1))
  const [merge] = client.state.approvals
  expect(merge.detail).toBe("/usr/bin/zsh -lc 'git merge x'")
  expect(client.state.status).toBe('waiting')
  expect(client.state.messages.filter((m) => m.role === 'notice')).toEqual([
    { role: 'notice', text: expect.stringMatching(/recusado.*zsh -lc '.*git push -f origin x'/) },
    { role: 'notice', text: expect.stringMatching(/recusado.*rm -rf \*\*\*/) },
  ])
  expect(JSON.stringify(client.state)).not.toContain('SECRET')
  client.answer(merge.id, 'decline')
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(JSON.stringify(client.state.messages)).toContain('33:\\"decline')
})
const editing = { ...options, sandbox: 'workspace-write' } as const
it.each([undefined, DESTRUCTIVE_DENYLIST])(
  'accepts a safe push once, on the record, with denylist %s',
  async (denylist) => {
    const { client } = setup(undefined, denylist)
    await client.start(editing)
    await client.send('git push -u origin feat/x')
    await vi.waitFor(() => expect(client.state.status).toBe('idle'))
    expect(client.state.approvals).toEqual([])
    expect(JSON.stringify(client.state.messages)).toContain('38:\\"accept\\"')
    expect(client.state.messages).toContainEqual({
      role: 'notice',
      text: 'Permitido automaticamente pelo Pitwall: git push -u origin feat/x',
    })
  },
)
it('asks, with the reason, when the session could have written the hooks', async () => {
  execFileSync('git', ['-C', repo, 'config', 'core.hooksPath', '.hooks'])
  const { client } = setup(undefined, DESTRUCTIVE_DENYLIST)
  await client.start(editing)
  writeFileSync(join(repo, '.hooks'), 'x')
  await client.send('git push -u origin feat/x')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(1))
  expect(client.state.approvals[0].reason).toMatch(/hooks do git/)
  expect(JSON.stringify(client.state.messages)).not.toContain('38:')
  client.answer(client.state.approvals[0].id, 'accept')
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
})
it('asks, with the reason, when the git configuration can send the push elsewhere', async () => {
  git('config', 'push.default', 'upstream')
  const { client } = setup(undefined, DESTRUCTIVE_DENYLIST)
  await client.start(editing)
  await client.send('git add . && git push -u origin feat/x')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(1))
  expect(client.state.approvals[0]).toMatchObject({
    reason: expect.stringMatching(/mesma branch/),
    detail: "/usr/bin/zsh -lc 'git add . && git push -u origin feat/x'",
  })
  expect(JSON.stringify(client.state.messages)).not.toContain('38:')
})
it('drops the hook check when the turn is interrupted meanwhile', async () => {
  const { client } = setup(undefined, DESTRUCTIVE_DENYLIST)
  await client.start(editing)
  await client.send('git push -u origin feat/x')
  await client.interrupt()
  await new Promise((done) => setTimeout(done, 150))
  expect(client.state.approvals).toEqual([])
  expect(JSON.stringify(client.state.messages)).not.toContain('Permitido')
})
it.each(['outside', 'push network', 'mismatch', 'git merge feat/x'])(
  'leaves %s to the user',
  async (text) => {
    const { client } = setup(undefined, DESTRUCTIVE_DENYLIST)
    await client.start(editing)
    await client.send(text)
    await vi.waitFor(() => expect(client.state.approvals).toHaveLength(1))
    expect(client.state.messages.some((m) => m.role === 'notice')).toBe(false)
  },
)
it('never accepts a git write by itself in a read-only session', async () => {
  const { client } = setup()
  await client.start(options)
  await client.send('git add b.txt')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(1))
})
it('asks the user about destructive commands outside of a handoff', async () => {
  const { client } = setup()
  await client.start(options)
  await client.send('destructive')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(3))
  expect(client.state.error).toBeNull()
})
it('shows the host of a network request and approves it only once', async () => {
  const { client } = setup(undefined, DESTRUCTIVE_DENYLIST)
  await client.start(options)
  await client.send('network')
  await vi.waitFor(() => expect(client.state.approvals).toHaveLength(1))
  const [request] = client.state.approvals
  expect(request).toMatchObject({
    kind: 'command',
    detail: 'curl https://api.example.com',
    network: { host: 'api.example.com', protocol: 'https' },
  })
  client.answer(request.id, 'accept')
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(JSON.stringify(client.state.messages)).toContain('36:\\"accept')
})

it.each(['unsupported', 'grants', 'cancel'])('does not leave %s approvals actionable', async (text) => {
  const { client } = setup()
  await client.start(options)
  await client.send(text)
  await vi.waitFor(() => expect(client.state.status).toBe('idle'))
  expect(client.state.approvals).toEqual([])
  expect(() => client.answer('24', 'accept')).toThrow()
})
it('never exposes raw errors and rejects outstanding requests on exit', async () => {
  const { client, onExit } = setup()
  await client.start(options)
  await expect(client.send('error')).rejects.not.toThrow(/private database/)
  expect(JSON.stringify(client.state)).not.toContain('private database')
  await expect(client.send('exit')).rejects.toThrow()
  await vi.waitFor(() => expect(onExit).toHaveBeenCalledWith(12))
  expect(client.state.status).toBe('ended')
})
it('fails closed on missing executables and wrong resumed threads', async () => {
  const { client, onExit } = setup('/missing-pitwall-codex')
  await expect(client.start(options)).rejects.toThrow()
  await vi.waitFor(() => expect(onExit).toHaveBeenCalledTimes(1))
  await expect(setup().client.start({ ...options, threadId: 'other' })).rejects.toThrow()
})

it.each(['wrong-cwd', 'unsafe'])('does not expose a thread with unexpected %s', async (model) => {
  const { client, onThread } = setup()
  await expect(client.start({ ...options, model })).rejects.toThrow()
  expect(onThread).not.toHaveBeenCalled()
  await expect(client.send('new')).rejects.toThrow()
})

it('isolates approvals even when two app servers reuse every wire ID', async () => {
  const a = setup().client
  const b = setup().client
  await Promise.all([a.start(options), b.start(options)])
  await Promise.all([a.send('approval'), b.send('approval')])
  await vi.waitFor(() => {
    expect(a.state.approvals).toHaveLength(2)
    expect(b.state.approvals).toHaveLength(2)
  })
  const [command, file] = a.state.approvals
  expect(() => b.answer(command.id, 'accept')).toThrow()
  a.answer(command.id, 'accept')
  a.answer(file.id, 'decline')
  await vi.waitFor(() => expect(a.state.status).toBe('idle'))
  expect(b.state.status).toBe('waiting')
  expect(b.state.approvals).toHaveLength(2)
})
