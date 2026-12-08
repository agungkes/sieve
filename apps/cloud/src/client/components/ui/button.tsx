import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"
import { cn } from "@/lib/utils"

// Console changes to the shadcn defaults: 44 px tap targets, a solid focus ring (the 50% ring fails 3:1),
// an always-underlined link variant, and a solid destructive variant for the confirm step. Filled variants offset
// the ring so it does not merge with their own fill.
const variants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-base font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        // The one accent: the single action that moves the user forward.
        default: "bg-primary font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        outline:
          "border-input bg-card shadow-xs hover:border-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        // Destructive actions: red text until confirmed, solid red only on the confirm step.
        destructive:
          "border-input bg-card text-destructive shadow-xs hover:border-destructive hover:bg-destructive/10 dark:hover:bg-destructive/20",
        "destructive-solid":
          "bg-destructive font-semibold text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        link: "font-semibold text-primary underline underline-offset-4 hover:decoration-2",
      },
      size: {
        default:
          "h-11 gap-1.5 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        // Text-like controls (links, link buttons): no padding, still a 44 px tall target, wraps on narrow screens.
        inline: "min-h-11 px-0 text-left whitespace-normal wrap-anywhere",
        icon: "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

// Merged through cn() so a variant's classes replace the base ones (border-input over border-transparent)
// when links and other elements use these classes without the Button component.
const buttonVariants = (props?: VariantProps<typeof variants>) => cn(variants(props))

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof variants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(variants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Button, buttonVariants }
