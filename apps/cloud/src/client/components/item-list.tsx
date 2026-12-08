import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// Rows separated by a rule; children stack and keep their own width, so buttons do not stretch.
const rows = "*:flex *:flex-col *:items-start *:gap-1 *:border-t *:py-3";

export const ItemList = ({ className, ...props }: ComponentProps<"ul">) => <ul className={cn(rows, className)} {...props} />;

export const OrderedItemList = ({ className, ...props }: ComponentProps<"ol">) => <ol className={cn(rows, className)} {...props} />;
