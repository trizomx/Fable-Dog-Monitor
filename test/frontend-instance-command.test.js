import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FABLE_AGENT_INSTALL_SHA256, FABLE_AGENT_INSTALL_URL, FABLE_AGENT_INSTALL_SCRIPT_VERSION, FABLE_AGENT_RELEASE_VERSION, fableAgentInstallTargetForOS, isFableAgentReleaseVersion } from '../src/shared/fableAgentRelease.js'
import {
  buildInstallInstanceFlag,
  buildUninstallScopeFlag,
  hasInvalidInstanceChars,
  normalizeInstanceName
} from '../src/frontend/utils/instance-command.js'
import {
  buildAutoDiscoveryInstallCommand,
  buildCustomInstallCommand,
  buildUninstallCommand
} from '../src/frontend/utils/install-command.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const readSource = (relativePath) => readFileSync(resolve(root, relativePath), 'utf8')

const HOST = 'https://api.test'
const SECRET = 'sec123'
const SERVER_ID = 'SID'
const RAW_BASE = 'https://raw.githubusercontent.com/huilang-me/cfsm-agent/main'
const trans = {
  dedicatedUserUninstallUnsupported: 'unsupported',
  nonRootUninstallUserMissing: 'missing',
  nonRootInstallSudoRequired: 'sudo required',
  dedicatedUserSystemdRequired: 'systemd required',
  nonRootInstallRunStep: 'install'
}

test('normalizeInstanceName trims, strips unsafe characters and caps the length', () => {
  assert.equal(normalizeInstanceName('  alpha  '), 'alpha')
  assert.equal(normalizeInstanceName('a b!@#'), 'ab')
  assert.equal(normalizeInstanceName('测试'), '')
  assert.equal(normalizeInstanceName('a\nb'), 'ab')
  assert.equal(normalizeInstanceName(null), '')
  assert.equal(normalizeInstanceName(undefined), '')
  assert.equal(normalizeInstanceName('a'.repeat(40)).length, 32)
})

test('hasInvalidInstanceChars reports unsafe input without flagging surrounding whitespace', () => {
  assert.equal(hasInvalidInstanceChars('alpha'), false)
  assert.equal(hasInvalidInstanceChars('  alpha  '), false)
  assert.equal(hasInvalidInstanceChars('my instance'), true)
  assert.equal(hasInvalidInstanceChars('测试'), true)
  assert.equal(hasInvalidInstanceChars('a'.repeat(33)), true)
})

test('buildInstallInstanceFlag emits a sanitized -instance flag only when needed', () => {
  assert.equal(buildInstallInstanceFlag(''), '')
  assert.equal(buildInstallInstanceFlag('   '), '')
  assert.equal(buildInstallInstanceFlag('alpha'), '-instance=alpha')
  assert.equal(buildInstallInstanceFlag('a b'), '-instance=ab')
  assert.equal(buildInstallInstanceFlag('a;rm -rf /'), '-instance=arm-rf')
})

test('buildUninstallScopeFlag prefers --all over an instance name', () => {
  assert.equal(buildUninstallScopeFlag({}), '')
  assert.equal(buildUninstallScopeFlag({ instance: 'alpha' }), '-instance=alpha')
  assert.equal(buildUninstallScopeFlag({ all: true }), '--all')
  assert.equal(buildUninstallScopeFlag({ instance: 'alpha', all: true }), '--all')
})

// 以下用例直接调用 index.vue 使用的命令构建函数，断言最终命令字符串，
// 覆盖参数顺序、空格与引号，而不是只检查源码里的片段。

test('uninstall command: default instance has no scope flag', () => {
  assert.equal(
    buildUninstallCommand({ host: HOST }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall`
  )
})

test('uninstall command: instance and --all produce the expected scope flag', () => {
  const base = { host: HOST }
  assert.equal(
    buildUninstallCommand({ ...base, instance: 'alpha' }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall -instance=alpha`
  )
  assert.equal(
    buildUninstallCommand({ ...base, instance: 'alpha', all: true }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall --all`
  )
  assert.equal(
    buildUninstallCommand({ ...base, all: true, ghProxy: 'https://ghfast.top/' }),
    `curl -fsSL 'https://ghfast.top/${RAW_BASE}/install.sh' | sh -s -- uninstall --all --install-ghproxy='https://ghfast.top/'`
  )
})

test('uninstall command: mac uses sudo and windows wraps the script download', () => {
  assert.equal(
    buildUninstallCommand({ host: HOST, targetOs: 'mac', instance: 'alpha' }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sudo sh -s -- uninstall -instance=alpha`
  )
  assert.equal(
    buildUninstallCommand({ host: HOST, targetOs: 'windows', all: true }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${RAW_BASE}/install.ps1' -OutFile $script -UseBasicParsing; ` +
      'PowerShell -ExecutionPolicy Bypass -File $script uninstall --all'
  )
})

test('uninstall command: legacy shell version ignores instance flags', () => {
  assert.equal(
    buildUninstallCommand({ host: HOST, version: 'shell', instance: 'alpha', all: true }),
    `curl -fsSL '${HOST}/uninstall.sh' | sh -s`
  )
  assert.equal(
    buildUninstallCommand({ host: HOST, version: 'shell', targetOs: 'windows' }),
    '$script = Join-Path (Get-Location) \'uninstall-cf-probe.ps1\'; ' +
      `Invoke-WebRequest -Uri '${HOST}/uninstall.ps1' -OutFile $script -UseBasicParsing; ` +
      'PowerShell -ExecutionPolicy Bypass -File $script'
  )
})

test('uninstall command: cfsm-user mode wraps the final command for the dedicated user', () => {
  const runuser = `runuser -u cfsm -- env HOME="\${CFSM_HOME}" XDG_RUNTIME_DIR="/run/user/\${CFSM_UID}" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/\${CFSM_UID}/bus" sh -c "curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- uninstall -instance=alpha"`
  const expected = [
    '(',
    'set -e',
    'if ! command -v runuser >/dev/null 2>&1; then echo "unsupported" >&2; exit 1; fi',
    'id cfsm >/dev/null 2>&1 || { echo "missing" >&2; exit 1; }',
    'CFSM_UID=$(id -u cfsm)',
    'CFSM_HOME=$(getent passwd cfsm | cut -d: -f6); [ -n "${CFSM_HOME}" ] || CFSM_HOME=/home/cfsm',
    'if [ "$(id -u)" -eq 0 ]; then',
    `  ${runuser}`,
    'elif command -v sudo >/dev/null 2>&1; then',
    `  sudo ${runuser}`,
    'else',
    '  echo "sudo required" >&2; exit 1',
    'fi',
    ')'
  ].join('\n')
  assert.equal(
    buildUninstallCommand({
      host: HOST,
      instance: 'alpha',
      installMode: 'cfsm-user',
      trans
    }),
    expected
  )
})

test('custom install command: linux keeps the required params in order', () => {
  assert.equal(
    buildCustomInstallCommand({ host: HOST, serverId: SERVER_ID, secret: SECRET }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- install -id=${SERVER_ID} -secret='${SECRET}' -url=${HOST}/update -auto_update=0`
  )
})

test('custom install command: instance, proxy, version, UA and auto update are all emitted', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'linux',
      instance: 'alpha',
      ghProxy: 'https://ghfast.top/',
      version: '1.1.4',
      autoUpdate: true,
      ua: 'myUA'
    }),
    `curl -fsSL 'https://ghfast.top/${RAW_BASE}/install.sh' | sh -s -- install ` +
      `--install-ghproxy='https://ghfast.top/' --install-version='1.1.4' -instance=alpha ` +
      `-id=${SERVER_ID} -secret='${SECRET}' -url=${HOST}/update -auto_update=1 -ua='myUA'`
  )
})

test('custom install command: windows uses the instance flag and PowerShell quoting', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'windows',
      instance: 'beta'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${RAW_BASE}/install.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -instance=beta -id='${SERVER_ID}' ` +
      `-secret='${SECRET}' -url='${HOST}/update' -auto_update='0'`
  )
})

test('custom install command: ping_source is emitted and trimmed when specified', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      pingSource: '  192.0.2.10  '
    }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- install -ping_source='192.0.2.10' ` +
      `-id=${SERVER_ID} -secret='${SECRET}' -url=${HOST}/update -auto_update=0`
  )
})

test('custom install command: windows quotes IPv6 ping_source for PowerShell', () => {
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'windows',
      pingSource: '2001:db8::1'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${RAW_BASE}/install.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -ping_source='2001:db8::1' ` +
      `-id='${SERVER_ID}' -secret='${SECRET}' -url='${HOST}/update' -auto_update='0'`
  )
})

test('custom install command: blank ping_source is omitted and docker ignores it', () => {
  const base = { host: HOST, serverId: SERVER_ID, secret: SECRET }
  assert.ok(!buildCustomInstallCommand({ ...base, pingSource: '   ' }).includes('ping_source'))
  assert.ok(!buildCustomInstallCommand({ ...base, targetOs: 'docker', pingSource: '192.0.2.10' }).includes('PING_SOURCE'))
})

test('custom install command: docker ignores the instance name', () => {
  const expected = [
    'docker run -d --name cf-probe --restart=unless-stopped --network=host --pid=host --cap-drop=ALL --cap-add=NET_RAW \\',
    '  -v cf-probe-data:/data \\',
    '  -v /etc/os-release:/etc/os-release:ro \\',
    `  -e SERVER_ID='${SERVER_ID}' -e SECRET='${SECRET}' -e WORKER_URL='${HOST}/update' -e UA='myUA' \\`,
    '  ghcr.io/huilang-me/cfsm-agent:1.1.4'
  ].join('\n')
  assert.equal(
    buildCustomInstallCommand({
      host: HOST,
      serverId: SERVER_ID,
      secret: SECRET,
      targetOs: 'docker',
      instance: 'alpha',
      version: '1.1.4',
      ua: 'myUA'
    }),
    expected
  )
})

test('auto discovery command: linux installs by secret only, with instance and name', () => {
  assert.equal(
    buildAutoDiscoveryInstallCommand({
      host: HOST,
      secret: SECRET,
      instance: 'beta',
      name: 'My Server',
      autoUpdate: true
    }),
    `curl -fsSL '${RAW_BASE}/install.sh' | sh -s -- install -instance=beta ` +
      `-secret='${SECRET}' -url=${HOST}/update -auto_update=1 -name='My Server'`
  )
})

test('auto discovery command: windows includes the instance flag', () => {
  assert.equal(
    buildAutoDiscoveryInstallCommand({
      host: HOST,
      secret: SECRET,
      targetOs: 'windows',
      instance: 'beta'
    }),
    '$script = "$env:TEMP\\install-cf-probe.ps1"; Invoke-WebRequest -Uri ' +
      `'${RAW_BASE}/install.ps1' -OutFile $script -UseBasicParsing; ` +
      `PowerShell -ExecutionPolicy Bypass -File $script install -instance=beta -secret='${SECRET}' ` +
      `-url='${HOST}/update' -auto_update='0'`
  )
})

test('index.vue delegates command generation to the pure module', () => {
  const source = readSource('src/frontend/views/admin/index.vue')
  assert.match(source, /buildUninstallCommand\(\{/, 'uninstall should use the shared builder')
  assert.match(source, /buildCustomInstallCommand\(\{/, 'custom install should use the shared builder')
  assert.match(source, /buildAutoDiscoveryInstallCommand\(\{/, 'auto discovery should use the shared builder')
  // 命令拼接逻辑只允许存在于共享模块，避免后台命令与表单提示使用不同规则。
  assert.doesNotMatch(source, /const normalizeInstanceName\s*=/)
  assert.doesNotMatch(source, /const buildGhRawUrl\s*=/)
  assert.doesNotMatch(source, /const quotePosixShellArg\s*=/)
})

test('all three command modals surface invalid instance name feedback', () => {
  const modals = [
    'src/frontend/views/admin/components/CopyCommandModal.vue',
    'src/frontend/views/admin/components/AutoDiscoveryCommandModal.vue',
    'src/frontend/views/admin/components/DeleteServerModal.vue'
  ]
  for (const modal of modals) {
    const source = readSource(modal)
    assert.match(source, /hasInvalidInstanceChars/, `${modal} should import the shared validator`)
    assert.match(source, /instanceHasInvalidChars/, `${modal} should compute the warning state`)
    assert.match(source, /trans\.instanceNameInvalid/, `${modal} should render the warning`)
    assert.match(source, /text-red text-sm/, `${modal} warning should use the defined red text class`)
    assert.doesNotMatch(source, /text-danger/, `${modal} should not use the undefined text-danger class`)
  }
})

test('copy command modal exposes the ping_source input and its update event', () => {
  const source = readSource('src/frontend/views/admin/components/CopyCommandModal.vue')
  assert.match(source, /trans\.pingSource/, 'the input label should use the localized ping source text')
  assert.match(source, /update:ping-source/, 'the input should emit its value to index.vue')
  assert.match(source, /pingSource:\s*\{\s*type: String/, 'the modal should declare the pingSource prop')
})

test('copy command summary hides legacy probe slots without hiding traffic correction or copy', () => {
  const source = readSource('src/frontend/views/admin/components/CopyCommandModal.vue')
  const summary = source.match(/<div class="config-list">([\s\S]*?)<div class="form-group">/)?.[1]
  assert.ok(summary)
  for (const field of ['rxCorrection', 'txCorrection', 'pingMode', 'wssReportInterval']) {
    assert.ok(summary.includes('trans.' + field), field)
  }
  assert.doesNotMatch(summary, /custom_(?:ct|cu|cm|bd)_name|node_.*_name|\b(?:custom(?:Ct|Cu|Cm|Bd)|node[1-4])\b/)
  assert.match(source, /\$emit\('copy-cmd'\)/)
  assert.match(source, /\{\{ installCommand \}\}/)
  assert.match(source, /last-child:nth-child\(odd\)\s*\{\s*grid-column: 1 \/ -1;/)
})

test('copy command modal hides the instance field when Docker is selected', () => {
  const source = readSource('src/frontend/views/admin/components/CopyCommandModal.vue')
  assert.match(
    source,
    /<div v-if="targetOs !== 'docker'" class="form-row">/,
    'the row containing the instance field should be hidden for docker'
  )
})

test('uninstall-all hides the instance warning while the input is disabled', () => {
  const source = readSource('src/frontend/views/admin/components/DeleteServerModal.vue')
  assert.match(
    source,
    /v-if="instanceHasInvalidChars && !deleteAllInstances"/,
    'warning should not show while uninstall-all disables the instance input'
  )
})

test('one-line same-origin command rejects partial responses and runs only a verified release', async (t) => {
  const fixture = mkdtempSync(resolve(tmpdir(), 'fable-install-cmd-'))
  t.after(() => rmSync(fixture, { recursive: true, force: true }))
  const capture = resolve(fixture, 'args')
  const urlLog = resolve(fixture, 'urls')
  const fetched = resolve(fixture, 'files')
  const official = resolve(fixture, 'official')
  const wrapper = resolve(fixture, 'wrapper')
  const initial = `${HOST}/agent/install`
  const { default: worker } = await import('../src/index.js')
  const response = await worker.fetch(new Request(initial), {}, {})
  assert.equal(response.status, 200)
  assert.match(response.headers.get('Content-Type'), /^text\/x-shellscript/)
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.equal((await worker.fetch(new Request(initial, { method: 'POST' }), {}, {})).status, 405)
  assert.equal((await worker.fetch(new Request(`${initial}?credential=fixture`), {}, {})).status, 400)
  assert.equal((await worker.fetch(new Request(initial.replace('https:', 'http:')), {}, {})).status, 400)
  assert.equal(await (await worker.fetch(new Request(initial, { method: 'HEAD' }), {}, {})).text(), '')
  const bootstrap = await response.text()
  assert.ok(bootstrap.trimEnd().endsWith('# FABLE_DOG_BOOTSTRAP_V1_END'))
  const unpublishedManager = readSource('agent/scripts/fable-agent-menu.sh')
    .replaceAll('__FABLE_AGENT_RELEASE_VERSION__', FABLE_AGENT_RELEASE_VERSION)
    .replaceAll('__FABLE_AGENT_SCRIPT_VERSION__', FABLE_AGENT_INSTALL_SCRIPT_VERSION)
  const fixtureDigest = createHash('sha256').update(unpublishedManager).digest('hex')
  assert.ok(bootstrap.includes(FABLE_AGENT_INSTALL_SHA256))
  assert.ok(bootstrap.includes(FABLE_AGENT_INSTALL_URL))
  writeFileSync(official, unpublishedManager)
  // The Worker keeps using the real published pin until the next paired
  // asset is released. Exercise the unchanged verification path separately
  // with a locally rendered manager fixture and its own expected digest.
  const fixtureBootstrap = bootstrap.replace(FABLE_AGENT_INSTALL_SHA256, fixtureDigest)
  writeFileSync(wrapper, fixtureBootstrap)
  function mock(name, content) {
    const path = resolve(fixture, name)
    writeFileSync(path, content)
    chmodSync(path, 0o755)
  }
  // GNU and BusyBox both support -c; the BusyBox checker lacks --status.
  mock('sha256sum', `#!/bin/sh
[ "$#" -eq 2 ] && [ "$1" = -c ] && [ "$2" = - ] || exit 64
exec /usr/bin/env -i PATH=/usr/bin:/bin sha256sum "$@"
`)
  mock('curl', `#!/bin/bash
set -eu
while (($#)); do
  case "$1" in
    https://*) url=$1;;
    -o|-fsSo) out=$2; shift;;
  esac
  shift
done
printf '%s\\n' "$url" >> "$URL_LOG"
printf '%s\\n' "$out" >> "$FILES_LOG"
case "$url" in
  https://api.test/agent/install)
    case "\${MOCK_DOWNLOAD:-}" in
      error) head -c 25 "$WRAPPER" > "$out"; exit 18;;
      incomplete) head -n -2 "$WRAPPER" > "$out";;
      html) printf '<html>SPA fallback</html>\\n' > "$out";;
      *) cp "$WRAPPER" "$out";;
    esac
    ;;
  ${FABLE_AGENT_INSTALL_URL})
    case "\${MOCK_DOWNLOAD:-}" in
      upstream-error) head -c 25 "$OFFICIAL" > "$out"; exit 18;;
      upstream-incomplete) head -c 25 "$OFFICIAL" > "$out";;
      *) cp "$OFFICIAL" "$out";;
    esac
    ;;
  *) exit 77;;
esac
`)
  mock('bash', `#!/bin/sh
if [ "$1" = -n ]; then exec /bin/bash "$@"; fi
if grep -qx '# FABLE_DOG_BOOTSTRAP_V1_END' "$1"; then exec /bin/bash "$@"; fi
shift
printf '%s\\n' "$@" > "$CAPTURE"
`)
  const env = { ...process.env, PATH: `${fixture}:${process.env.PATH}`, CAPTURE: capture,
    URL_LOG: urlLog, FILES_LOG: fetched, WRAPPER: wrapper, OFFICIAL: official }
  const upstream = FABLE_AGENT_INSTALL_URL
  function run(command, mockDownload) {
    for (const file of [capture, urlLog, fetched]) rmSync(file, { force: true })
    const result = spawnSync('/bin/sh', ['-c', command], { env: { ...env, MOCK_DOWNLOAD: mockDownload ?? '' }, encoding: 'utf8' })
    for (const path of readFileSync(fetched, 'utf8').trimEnd().split('\n')) {
      assert.throws(() => readFileSync(path), { code: 'ENOENT' }, 'temporary download was not removed')
    }
    return result
  }
  for (const targetOs of ['fable-linux', 'fable-alpine']) {
    const base = { targetOs, host: HOST + '/', secret: "x'; literal $(echo no)", ua: 'site probe',
      version: '1.1.999', autoUpdate: true, ghProxy: 'https://other.invalid' }
    const install = buildCustomInstallCommand({ ...base, serverId: SERVER_ID, pingSource: ' 192.0.2.1 ' })
    if (fixtureDigest !== FABLE_AGENT_INSTALL_SHA256) {
      writeFileSync(wrapper, bootstrap)
      assert.notEqual(run(install).status, 0, 'the real bootstrap must still reject unpublished manager bytes')
      assert.throws(() => readFileSync(capture), { code: 'ENOENT' })
      writeFileSync(wrapper, fixtureBootstrap)
    }
    for (const bad of ['error', 'incomplete', 'html', 'upstream-error', 'upstream-incomplete']) {
      assert.notEqual(run(install, bad).status, 0)
      assert.throws(() => readFileSync(capture), { code: 'ENOENT' }, 'unsafe response reached the actual installer')
    }
    const outputs = [
      [install, ['install', `--url=${HOST}/update`, `--secret=${base.secret}`, `--server-id=${SERVER_ID}`,
        '--user-agent=site probe', '--ping-source=192.0.2.1']],
      [buildAutoDiscoveryInstallCommand({ ...base, name: 'localized node' }), ['install', `--url=${HOST}/update`,
        `--secret=${base.secret}`, '--user-agent=site probe', '--name=localized node']],
      [buildCustomInstallCommand({ ...base, serverId: SERVER_ID, blockPanelUpgrade: true }), ['install',
        `--url=${HOST}/update`, `--secret=${base.secret}`, `--server-id=${SERVER_ID}`, '--user-agent=site probe', '--panel-upgrade=off']],
      [buildAutoDiscoveryInstallCommand({ ...base, blockPanelUpgrade: true }), ['install',
        `--url=${HOST}/update`, `--secret=${base.secret}`, '--user-agent=site probe', '--panel-upgrade=off']],
      [buildUninstallCommand({ ...base, version: 'shell' }), ['uninstall']]
    ]
    for (const [command, expected] of outputs) {
      assert.doesNotMatch(command, /latest|other\.invalid|auto_update|1\.1\.999|[\r\n]|sudo|doas|https:\/\/github\.com/)
      if (expected[0] === 'install') {
        assert.match(command, /\/etc\/alpine-release.*apk info -e.*apk add --no-cache/)
      } else {
        assert.doesNotMatch(command, /apk add/)
      }
      assert.match(command, /--proto =https/)
      assert.equal(command.split(HOST).length - 1, 1, 'the panel address appears only once')
      const result = run(command)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(readFileSync(urlLog, 'utf8').trimEnd().split('\n'), [initial, upstream])
      assert.deepEqual(readFileSync(capture, 'utf8').trimEnd().split('\n'), expected)
    }
  }
  for (const targetOs of ['linux', 'windows', 'mac', 'unix', 'docker']) {
    assert.doesNotMatch(buildCustomInstallCommand({ host: HOST, serverId: SERVER_ID, secret: SECRET, targetOs, blockPanelUpgrade: true }), /\/agent\/install|--panel-upgrade/)
  }
})

test('Alpine offers separate setup instructions and both Fable versions use the uninstall entry', () => {
  assert.equal(fableAgentInstallTargetForOS('Alpine Linux v3.25'), 'fable-alpine')
  assert.equal(fableAgentInstallTargetForOS('Debian GNU/Linux 12'), 'fable-linux')
  assert.equal(fableAgentInstallTargetForOS(''), 'fable-linux')
  assert.equal(fableAgentInstallTargetForOS('notalpine'), 'fable-linux')
  assert.equal(isFableAgentReleaseVersion('v1.1.5c'), true)
  assert.equal(isFableAgentReleaseVersion('1.1.5d'), true)
  assert.equal(isFableAgentReleaseVersion('1.1.5e'), true)
  assert.equal(isFableAgentReleaseVersion('1.1.5f'), true)
  assert.equal(isFableAgentReleaseVersion('1.1.5'), false)
  for (const name of ['CopyCommandModal', 'AutoDiscoveryCommandModal', 'DeleteServerModal']) {
    const modal = readSource(`src/frontend/views/admin/components/${name}.vue`)
    assert.match(modal, /Fable Dog Agent/)
    assert.match(modal, /:value="FABLE_AGENT_INSTALL_TARGET"/)
    assert.match(modal, /:value="FABLE_AGENT_ALPINE_INSTALL_TARGET"/)
    assert.match(modal, /Linux \(systemd\) · Upstream/)
    assert.match(modal, /trans.fableAgentAlpineTip.*FABLE_AGENT_ALPINE_PREREQUISITES/)
  }
  const admin = readSource('src/frontend/views/admin/index.vue')
  assert.match(admin, /targetOs\.value = fableAgentInstallTargetForOS\(server\?\.os\)/)
  assert.match(admin, /autoDiscoveryTargetOs = ref\(FABLE_AGENT_INSTALL_TARGET\)/)
  assert.match(admin, /isFableAgentReleaseVersion\(server\?\.agent_version\)/)
})
