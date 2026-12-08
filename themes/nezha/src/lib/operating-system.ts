// The monitor sends a single os-release-style display name in `os`, not
// Nezha's lowercase host.platform ID. Never identify a distro from the kernel,
// architecture, agent version, or a word inside an unfamiliar distro's name.
const families: ReadonlyArray<readonly [RegExp, string, string]> = [
	[/^debian\b/i, "Debian", "os-debian.svg"],
	[/^ubuntu\b/i, "Ubuntu", "os-ubuntu.svg"],
	[
		/^(?:microsoft\s+windows|windows|win32|win64)\b/i,
		"Windows",
		"os-windows.svg",
	],
	[/^(?:mac\s?os(?:\s+x)?|darwin|os x)\b/i, "macOS", "os-macos.svg"],
	[/^alma(?:linux)?\b/i, "AlmaLinux", "os-alma.svg"],
	[/^alpine\b/i, "Alpine", "os-alpine.webp"],
	[/^cent\s?os\b/i, "CentOS", "os-centos.svg"],
	[/^arch(?:\s?linux)?\b/i, "Arch Linux", "os-arch.svg"],
	[/^kali\b/i, "Kali", "os-kail.svg"],
	[/^istore\s?os\b/i, "iStoreOS", "os-istore.png"],
	[/^open[ -]?wrt\b/i, "OpenWrt", "os-openwrt.svg"],
	[/^immortalwrt\b/i, "ImmortalWrt", "os-openwrt.svg"],
	[/^nix\s?os\b/i, "NixOS", "os-nix.svg"],
	[/^rocky\b/i, "Rocky", "os-rocky.svg"],
	[/^fedora\b/i, "Fedora", "os-fedora.svg"],
	[/^open\s?suse\b/i, "openSUSE", "os-openSUSE.svg"],
	[/^suse\b/i, "SUSE", "os-openSUSE.svg"],
	[/^gentoo\b/i, "Gentoo", "os-gentoo.svg"],
	[/^(?:red\s?hat|rhel)\b/i, "Red Hat", "os-redhat.svg"],
	[/^linux mint\b/i, "Linux Mint", "os-mint.svg"],
	[/^manjaro\b/i, "Manjaro", "os-manjaro-.svg"],
	[/^armbian\b/i, "Armbian", "os-armbian.png"],
	[/^(?:synology|dsm)\b/i, "Synology", "os-synology.ico"],
	[/^(?:proxmox|pve)\b/i, "Proxmox", "os-proxmox.ico"],
	[
		/^(?:alibaba cloud linux|alinux)\b/i,
		"Alibaba Cloud Linux",
		"os-alibaba.svg",
	],
	[/^open\s?cloud\s?os\b/i, "OpenCloudOS", "os-opencloud.svg"],
	[/^oracle\s+linux\b/i, "Oracle Linux", "os-oracle.svg"],
];

// Use the same artwork as the built-in dashboard. Emit the files in the theme's
// own assets/ directory, so pinned GitHub installs and standalone hosts both work.
const icons = import.meta.glob<string>("../../../../public/os-icons/*", {
	eager: true,
	import: "default",
	query: "?url&no-inline",
});

export function operatingSystem(platform: string, version = "") {
	const raw = platform.trim();
	const family = families.find(([pattern]) => pattern.test(raw));
	const reported = !raw || /^(unknown|n\/a|-)$/i.test(raw) ? "" : raw;
	const name =
		family && reported.toLowerCase() === family[1].toLowerCase()
			? family[1]
			: reported;
	const release = version.trim();
	const detail =
		name &&
		release &&
		!(
			name.toLowerCase() === release.toLowerCase() ||
			name
				.toLowerCase()
				.split(/[\s()]+/)
				.includes(release.toLowerCase())
		)
			? `${name} ${release}`
			: name;
	return {
		detail,
		compact: family?.[1] ?? name,
		icon: family
			? icons[`../../../../public/os-icons/${family[2]}`]
			: undefined,
	};
}

/** Shorten the recognized Debian display name without guessing its release. */
export function operatingSystemDetailLabel(platform: string, version = "") {
	const { detail } = operatingSystem(platform, version);
	const debian =
		/^debian(?:\s+gnu\/linux)?(?:\s+(\d+(?:\.\d+)*))?(?:\s+\([^()]*\))?$/i.exec(
			detail,
		);
	if (!debian) return detail;
	return debian[1] ? `Debian ${debian[1]}` : "Debian";
}
