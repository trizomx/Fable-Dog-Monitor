import { expect, test } from "vitest";
import { operatingSystem } from "@/lib/operating-system";

test.each([
	["Debian GNU/Linux 12 (bookworm)", "Debian", "os-debian.svg"],
	["debian", "Debian", "os-debian.svg"],
	["Ubuntu 24.04 LTS", "Ubuntu", "os-ubuntu.svg"],
	["Microsoft Windows Server 2022", "Windows", "os-windows.svg"],
	["Alpine Linux v3.20", "Alpine", "os-alpine.webp"],
	["openSUSE Tumbleweed", "openSUSE", "os-openSUSE.svg"],
	["Rocky Linux 9.5", "Rocky", "os-rocky.svg"],
])("matches the reported distribution %s to existing artwork", (raw, compact, asset) => {
	const os = operatingSystem(raw);
	expect(os.detail).toBe(raw === "debian" ? "Debian" : raw);
	expect(os.compact).toBe(compact);
	expect(os.icon).toContain(asset);
});

test.each([
	"Linux",
	"Linux aarch64",
	"FreeBSD 14.1-RELEASE",
	"Acme OS (Debian compatible)",
])("doesn't invent a distro for %s", (name) => {
	expect(operatingSystem(name)).toEqual({
		detail: name,
		compact: name,
		icon: undefined,
	});
});
test.each([" ", "unknown", "N/A", "-"])("treats %s as unreported", (name) => {
	expect(operatingSystem(name)).toEqual({
		detail: "",
		compact: "",
		icon: undefined,
	});
});
test("preserves a separately reported Nezha version without repeating an embedded release", () => {
	expect(operatingSystem("Debian", "12").detail).toBe("Debian 12");
	expect(operatingSystem("Debian GNU/Linux 12 (bookworm)", "12").detail).toBe(
		"Debian GNU/Linux 12 (bookworm)",
	);
});
