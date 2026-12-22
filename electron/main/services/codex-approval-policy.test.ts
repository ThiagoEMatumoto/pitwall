// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { codexCommandPolicy, codexPushRefs, codexShellScript, parseShell } from './codex-approval-policy'
import { DESTRUCTIVE_DENYLIST } from './spawn-flags'

const child = (command: string) => codexCommandPolicy(command, DESTRUCTIVE_DENYLIST)
const plain = (command: string) => codexCommandPolicy(command)

const ACCEPT = [
  'git add b.txt',
  "/usr/bin/zsh -lc 'git add b.txt'",
  '/usr/bin/zsh -lc "git commit -m \\"feat: add b\\""',
  "bash -c 'git add -A && git commit -m \"x\" && git push -u origin feat/x'",
  'git add .',
  'git add -- a.txt "my file.txt"',
  'git commit -m "feat: \\"x\\" e \\$y"',
  `/usr/bin/zsh -lc 'git commit -m "feat: x" -m "linha 1\nlinha 2"'`,
  'git commit -m "rm old; git push --force && echo | > later"',
  "git commit -am 'feat: x' -m 'body\nwith lines'",
  'git commit --message="feat: x" --signoff',
  'git commit -m --amend',
  'git push origin feat/x',
  'git push -u origin child/fix-a-1234abcd',
  'git push --set-upstream origin feature-main',
  'git push -u origin child/x:child/x',
  'git push origin child/x:refs/heads/child/x',
  'git push origin refs/heads/child/x:refs/heads/child/x',
  "gh pr create --title 'feat: x' --body 'text' --base main",
  'gh pr create --fill --draft',
]

// Fora da lista curta, mas sem regra que recuse: o humano decide, também na filha.
const ASK = [
  '',
  'git status',
  'npm test',
  // merge e API nunca passam sozinhos
  'git merge feat/x',
  'gh pr merge 12 --squash',
  'gh api -X PUT repos/o/r/pulls/1/merge',
  'git add . && git merge main',
  // git add / commit
  'git -C /other add .',
  'git -c core.hooksPath=/tmp/h commit -m x',
  'git --git-dir=/tmp/g commit -m x',
  'git --work-tree /tmp add .',
  'git --exec-path=/tmp commit -m x',
  'git add -f .env',
  'git add --pathspec-from-file=list',
  'git add -p',
  'git commit',
  'git commit -m',
  'git commit --no-verify -m x',
  'git commit --no-veri -m x',
  'git commit -n -m x',
  'git commit -nm x',
  'git commit -anm x',
  'git commit -m x --amend',
  'git commit -m x --ame',
  'git commit -m x --no-gpg-sign',
  'git commit -F /etc/passwd',
  // push sem dizer a branch, ou com algo a mais
  'git push',
  'git push origin',
  'git push -u origin HEAD',
  'git push origin @',
  'git push upstream feat/x',
  'git push https://example.com/r.git feat/x',
  'git push origin feat/x feat/y',
  'git push origin feat/x:feat/y',
  'git push origin refs/heads/feat/x',
  'git push --no-verify origin feat/x',
  // PR em outro repositório
  'gh pr create -R other/repo --fill',
  'gh pr create --repo=other/repo --fill',
  'gh --repo other/repo pr create',
  // shell: tudo que não é palavra, aspas ou &&
  'git push origin feat/x 2>&1',
  'git push origin feat/x 2>&1 | tail -3',
  'git push origin feat/x > /tmp/log',
  'git add . ; git commit -m x',
  'git add . || git commit -m x',
  'git add . & git commit -m x',
  'git add .\ngit commit -m x',
  '(git add .)',
  'git add $FILES',
  'git commit -m "$MSG"',
  'git commit -m "$(cat /etc/passwd)"',
  'git commit -m "`id`"',
  'git commit -m $(id)',
  'git add <(id)',
  "git commit -m $'x'",
  'git commit -m x *',
  'git commit {-m,x,-n}',
  'git add ~/x',
  'git add =x',
  "git add ''=x",
  'git push origin feat/{x,main}',
  'git push origin $BRANCH',
  'git commit -F - <<EOF\nx\nEOF',
  'git add . # x',
  'git add . &&',
  'git add a\r',
  'git push origin feat/x\u00a0main',
  "zsh -c 'git add .",
  // quem roda não é o git/shell do sistema
  './git add .',
  '/tmp/zsh -lc "git add ."',
  'GIT_DIR=/tmp/x git add .',
  'env git add .',
  'command git add .',
  "zsh -lc 'git add .' extra",
  "zsh -ilc 'git add .'",
  `zsh -lc "zsh -lc 'git add .'"`,
  "fish -c 'git add .'",
  'bash script.sh',
  // barra invertida, controle e quebra de linha só na mensagem do commit, e a barra que
  // junta linhas nem lá
  'git commit -m x "\\\n--amend" "\\\n--no-verify"',
  '/usr/bin/zsh -lc \'git commit -m x "\\\n--amend" "\\\n--no-verify"\'',
  'git commit -m "a\\\nb"',
  'git commit "-\\\nm" x',
  'git commit \\\n -m x',
  'git commit -m x a\\ b.txt',
  'git commit -m a\\ b \'c\nd\'',
  'git add "\\\n--force" .env',
  'git add "a\\b"',
  "git add 'a\\b'",
  "git add 'a\nb'",
  'git add\ta',
  'git add a#1',
  "git commit -m 'a\rb'",
  "git commit -m 'a\u202eb'",
  "git commit -m 'a\u2028b'",
  'git push origin "\\\nfeat/x"',
  "gh pr create --title a --body 'b\nc'",
  'gh pr create --title a --body b "\\\n--repo=o/r"',
  // sem análise segura
  '$CMD x',
  'echo $(rm x)',
  'cat <<EOF\nrm x\nEOF',
]

const DENY = [
  'rm a.txt',
  '/bin/rm -rf build',
  "/usr/bin/zsh -lc 'rm -rf build'",
  `/usr/bin/zsh -lc "rm -rf \\"a b\\""`,
  '/usr/bin/zsh -lc \'echo "it\'"\'"\'s"; rm x\'',
  'git reset --hard HEAD~1',
  'git reset HEAD~1 --hard',
  'git clean -fd',
  'pkill -f node',
  'killall node',
  'npm test && rm -rf dist',
  'git add . && rm x',
  'git push origin feat/x && rm x',
  'cd /repo; git clean -fdx',
  'cat pids | xargs -n 1 rm',
  'sleep 1 & rm x',
  'ls\nrm x',
  '(cd dist && rm -rf .)',
  'if true; then rm x; fi',
  'FOO=1 BAR="a b" rm x',
  'sudo -u root rm x',
  'eval "rm x"',
  "'rm' x",
  'r\\m x',
  'rm x > log',
  'rm -rf $(pwd)',
  // push destrutivo ou para branch protegida
  `bash -lc 'zsh -c "git push -f origin feat/x"'`,
  'git push --force origin feat/x',
  'git push origin feat/x --force-with-lease',
  'git push -uf origin feat/x',
  'git push --forc origin feat/x',
  'git push origin +feat/x',
  'git push origin :feat/x',
  'git push --delete origin feat/x',
  'git push -d origin feat/x',
  'git push --mirror origin',
  'git push --all origin',
  'git push --tags origin',
  'git push --receive-pack=/tmp/x origin feat/x',
  'git push --exec /tmp/x origin feat/x',
  'git push origin main',
  'git push -u origin master',
  'git push origin production',
  'git push origin prod:prod',
  'git push origin feat/x:refs/heads/Production',
  'git push origin main:main',
  'git push origin "\\\nmain"',
  'git push origin HEAD:main',
  'git push origin feat/x:refs/heads/staging',
  'git push origin heads/develop',
  'git push origin feat/x main',
  "git push origin 'refs/heads/*:refs/heads/*'",
  'git push -f origin feat/x 2>&1 | tail',
  'git -C /other push origin feat/x',
  'GIT_SSH_COMMAND=/tmp/x git push origin feat/x',
]

describe('codexCommandPolicy', () => {
  it.each(ACCEPT)('aceita %s', (command) => {
    expect(child(command)).toBe('accept')
    expect(plain(command)).toBe('accept')
  })

  it.each(ASK)('pergunta %s', (command) => {
    expect(child(command)).toBe('ask')
    expect(plain(command)).toBe('ask')
  })

  it.each(DENY)('recusa na filha e pergunta fora dela: %s', (command) => {
    expect(child(command)).toBe('decline')
    expect(plain(command)).toBe('ask')
  })
})

it('mostra o comando sem o embrulho do shell', () => {
  expect(codexShellScript('/bin/bash -lc "git add entrega.txt"')).toBe('git add entrega.txt')
  expect(codexShellScript('/usr/bin/zsh -lc "git commit -m \\"feat: x\\""')).toBe(
    'git commit -m "feat: x"',
  )
  expect(codexShellScript('git add a')).toBe('git add a')
})

it('lista as branches que os pushes da linha publicam', () => {
  expect(
    codexPushRefs("/usr/bin/zsh -lc 'git add . && git push -u origin a && git push origin b:refs/heads/b'"),
  ).toEqual([
    { branch: 'a', explicit: false },
    { branch: 'b', explicit: true },
  ])
  expect(codexPushRefs('git commit -m x')).toEqual([])
})

// O parser só pode dizer `plain` do que o shell lê igual. `-f` tira a configuração do
// usuário do teste.
const SHELLS = ['zsh', 'bash', 'sh'].filter((shell) => !spawnSync(shell, ['-c', ':']).error)
it.each(SHELLS)('lê os argumentos como o %s', (shell) => {
  const pieces = [
    ...['a', 'b', '-n', '--amend', ' ', ' ', '\t', '\n', '\\', '\\\n', '\\"', '\\\\', '\\$'],
    ...['"', '"', '"', '"', "'", "'", '$', '`', '!', '#', '=', '~', '*', '%', 'é', '\r', ',', ':', '@', '^'],
  ]
  let seed = 7
  const next = (max: number) => (seed = (seed * 48271) % 2147483647) % max
  const lines = Array.from({ length: 40_000 }, () =>
    Array.from({ length: 2 + next(9) }, () => pieces[next(pieces.length)]).join(''),
  )
  const read = lines
    .map((line) => ({ line, parsed: parseShell("printf '%s\\0' x " + line) }))
    .filter(({ parsed }) => parsed.plain && parsed.commands.length === 1)
  expect(read.length).toBeGreaterThan(1000)
  expect(read.filter(({ line }) => line.includes('\\')).length).toBeGreaterThan(100)
  for (let i = 0; i < read.length; i += 500) {
    const batch = read.slice(i, i + 500)
    const script = batch.map(({ line }) => `printf '%s\\0' x ${line}\nprintf '\\036'`).join('\n')
    const out = execFileSync(shell, [...(shell === 'zsh' ? ['-f'] : []), '-c', script], {
      encoding: 'utf8',
    })
    const seen = out.split('\u001e')
    batch.forEach(({ line, parsed }, n) => {
      expect({ line, args: seen[n].split('\0').slice(0, -1) }).toEqual({
        line,
        args: parsed.commands[0].slice(2),
      })
    })
  }
})
