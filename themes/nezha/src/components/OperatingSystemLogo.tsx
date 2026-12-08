import { Monitor } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

// Adjacent text always names the OS. Neither a missing asset nor a failed
// request should leave a broken image or duplicate that name for screen readers.
export default function OperatingSystemLogo({
	src,
	className,
}: {
	src?: string;
	className?: string;
}) {
	const [failedSrc, setFailedSrc] = useState<string>();
	const size = cn("size-4 shrink-0", className);
	return src && src !== failedSrc ? (
		<img
			aria-hidden="true"
			alt=""
			className={cn(
				size,
				"rounded-sm object-contain dark:bg-zinc-100 dark:p-px",
			)}
			src={src}
			onError={() => setFailedSrc(src)}
		/>
	) : (
		<Monitor aria-hidden="true" className={cn(size, "text-muted-foreground")} />
	);
}
