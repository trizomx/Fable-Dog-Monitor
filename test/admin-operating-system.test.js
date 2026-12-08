import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatAdminOperatingSystem } from '../src/frontend/views/admin/operatingSystemLabel.js'

test('admin labels shorten Debian without inventing or dropping a reported release', () => {
  assert.equal(formatAdminOperatingSystem(' Debian GNU/Linux 12 (bookworm) '), 'Debian 12')
  assert.equal(formatAdminOperatingSystem('Debian GNU/Linux 13.2 (trixie)'), 'Debian 13.2')
  assert.equal(formatAdminOperatingSystem('Debian GNU/Linux (bookworm)'), 'Debian')
  assert.equal(formatAdminOperatingSystem('Debian GNU/Linux'), 'Debian')
  assert.equal(formatAdminOperatingSystem('Debian GNU/Linux trixie/sid'), 'Debian GNU/Linux trixie/sid')
})

test('other operating systems keep meaningful family and release information', () => {
  assert.equal(formatAdminOperatingSystem('Ubuntu 24.04.2 LTS (Noble Numbat)'), 'Ubuntu 24.04.2')
  assert.equal(formatAdminOperatingSystem('Ubuntu Studio 24.04'), 'Ubuntu Studio 24.04')
  assert.equal(formatAdminOperatingSystem('Alpine Linux v3.22'), 'Alpine 3.22')
  assert.equal(formatAdminOperatingSystem('Microsoft Windows Server 2022 Datacenter'), 'Windows Server 2022')
  assert.equal(formatAdminOperatingSystem('Windows 11 Pro'), 'Windows 11')
  assert.equal(formatAdminOperatingSystem('CentOS Stream 9'), 'CentOS Stream 9')
  assert.equal(formatAdminOperatingSystem('Linux'), 'Linux')
  assert.equal(formatAdminOperatingSystem('Test OS based on Debian 12'), 'Test OS based on Debian 12')
})

test('an unreported or placeholder OS produces no misleading label', () => {
  for (const input of [undefined, null, 12, '', '  ', 'UNKNOWN', 'N/A', '-']) {
    assert.equal(formatAdminOperatingSystem(input), '')
  }
})
