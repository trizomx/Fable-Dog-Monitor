// The admin list receives a display string in `os`, not an OS ID or a
// separate release number. Only shorten recognized names; never infer versions.
const families = [
  [/^debian(?:\s+gnu\/linux)?\b/i, 'Debian'],
  [/^ubuntu(?:\s+linux)?\b/i, 'Ubuntu'],
  [/^alpine(?:\s+linux)?\b/i, 'Alpine'],
  [/^fedora(?:\s+linux)?\b/i, 'Fedora'],
  [/^rocky(?:\s+linux)?\b/i, 'Rocky Linux'],
  [/^alma\s?linux\b/i, 'AlmaLinux'],
  [/^centos\s+stream\b/i, 'CentOS Stream'],
  [/^centos(?:\s+linux)?\b/i, 'CentOS'],
  [/^linux\s+mint\b/i, 'Linux Mint'],
  [/^(?:red\s+hat\s+enterprise\s+linux|rhel)\b/i, 'RHEL'],
  [/^openwrt\b/i, 'OpenWrt'],
  [/^arch\s+linux\b/i, 'Arch Linux'],
  [/^(?:microsoft\s+)?windows\s+server\b/i, 'Windows Server'],
  [/^(?:microsoft\s+)?windows\b/i, 'Windows'],
  [/^(?:mac\s?os(?:\s+x)?|os\s+x)\b/i, 'macOS']
]

export function formatAdminOperatingSystem(value) {
  const reported = typeof value === 'string' ? value.trim() : ''
  if (!reported || /^(?:unknown|n\/a|-)$/i.test(reported)) return ''

  for (const [pattern, name] of families) {
    const matched = reported.match(pattern)
    if (!matched) continue

    const suffix = reported.slice(matched[0].length).trim()
    if (!suffix || /^\([^()]*\)$/.test(suffix)) return name

    const release = suffix.match(/^v?(\d+(?:\.\d+)*)(?=$|[\s(])/i)?.[1]
    return release ? `${name} ${release}` : reported
  }

  return reported
}
