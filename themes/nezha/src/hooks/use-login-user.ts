import { useSiteConfig } from "@/context/site-config";

export function useLoginUser() {
	const { authorization } = useSiteConfig();
	return {
		isAuthenticated: authorization,
		authStatus: authorization ? "authenticated" : "anonymous",
	} as const;
}
