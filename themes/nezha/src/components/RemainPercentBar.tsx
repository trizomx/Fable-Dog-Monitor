import { cn } from "@/lib/utils";

import { Progress } from "./ui/progress";

export default function RemainPercentBar({
	value,
	label,
	className,
}: {
	value: number;
	label: string;
	className?: string;
}) {
	return (
		<Progress
			aria-label={label}
			value={value}
			indicatorClassName={
				value < 30
					? "bg-red-500"
					: value < 70
						? "bg-orange-400"
						: "bg-green-500"
			}
			className={cn("h-[3px] rounded-sm w-[70px]", className)}
		/>
	);
}
