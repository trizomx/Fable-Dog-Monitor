import {
	createContext,
	type ReactNode,
	useCallback,
	useLayoutEffect,
	useState,
} from "react";
import { safeLocalStorage } from "@/lib/storage";

export type Theme = "dark" | "light" | "system";

type ThemeProviderProps = {
	children: ReactNode;
	defaultTheme?: Theme;
	storageKey?: string;
};

type ThemeProviderState = {
	theme: Theme;
	setTheme: (theme: Theme) => void;
};

const initialState: ThemeProviderState = {
	theme: "system",
	setTheme: () => null,
};

const ThemeProviderContext = createContext<ThemeProviderState>(initialState);

export function ThemeProvider({
	children,
	defaultTheme = "system",
	storageKey = "vite-ui-theme",
}: ThemeProviderProps) {
	const [theme, setTheme] = useState<Theme>(() => {
		const stored = safeLocalStorage.getItem(storageKey);
		return stored === "light" || stored === "dark" || stored === "system"
			? stored
			: defaultTheme;
	});

	useLayoutEffect(() => {
		const root = window.document.documentElement;
		const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
		let transitionFrame = 0;

		const updateThemeColor = (nextTheme: "light" | "dark") => {
			const themeColor =
				nextTheme === "dark" ? "hsl(30 15% 8%)" : "hsl(0 0% 98%)";
			document
				.querySelector('meta[name="theme-color"]')
				?.setAttribute("content", themeColor);
		};

		const applyTheme = (nextTheme: "light" | "dark") => {
			if (!root.classList.contains(nextTheme)) {
				window.cancelAnimationFrame(transitionFrame);
				root.classList.add("disable-transitions");
				// Keep color transitions disabled through the first paint of the new palette.
				transitionFrame = window.requestAnimationFrame(() => {
					transitionFrame = window.requestAnimationFrame(() => {
						root.classList.remove("disable-transitions");
					});
				});
			}
			root.classList.remove("light", "dark");
			root.classList.add(nextTheme);
			root.style.colorScheme = nextTheme;
			root.style.backgroundColor =
				nextTheme === "dark" ? "hsl(30 15% 8%)" : "hsl(0 0% 98%)";
			updateThemeColor(nextTheme);
		};

		let cleanupMediaListener: (() => void) | undefined;

		if (theme === "system") {
			const applySystemTheme = () => {
				applyTheme(mediaQuery.matches ? "dark" : "light");
			};

			applySystemTheme();
			mediaQuery.addEventListener("change", applySystemTheme);
			cleanupMediaListener = () =>
				mediaQuery.removeEventListener("change", applySystemTheme);
		} else {
			applyTheme(theme);
		}

		return () => {
			window.cancelAnimationFrame(transitionFrame);
			root.classList.remove("disable-transitions");
			cleanupMediaListener?.();
		};
	}, [theme]);

	const updateTheme = useCallback(
		(theme: Theme) => {
			safeLocalStorage.setItem(storageKey, theme);
			setTheme(theme);
		},
		[storageKey],
	);

	return (
		<ThemeProviderContext.Provider value={{ theme, setTheme: updateTheme }}>
			{children}
		</ThemeProviderContext.Provider>
	);
}

export { ThemeProviderContext };
