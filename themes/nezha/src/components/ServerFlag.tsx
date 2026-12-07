import { cn } from "@/lib/utils";

export default function ServerFlag({
	country_code,
	className,
}: {
	country_code: string;
	className?: string;
}) {
	if (!/^[a-z]{2}$/i.test(country_code)) return null;
	return (
		<img
			alt=""
			className={cn("inline h-3 w-4 object-contain", className)}
			src={`/flags/${country_code.toLowerCase()}.svg`}
		/>
	);
}
