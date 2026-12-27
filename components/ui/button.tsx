"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full text-sm font-semibold whitespace-nowrap cursor-pointer transition-[color,background-color,border-color,box-shadow,scale,filter] duration-150 ease-out active:scale-[0.97] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "btn-navy text-white hover:brightness-110",
        destructive:
          "bg-destructive-solid text-white hover:bg-destructive-solid/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline:
          "border border-input bg-card shadow-xs hover:bg-muted hover:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-muted hover:text-foreground",
        link: "text-brand underline-offset-4 hover:underline",
      },
      size: {
        default: "h-11 px-[18px] py-2 has-[>svg]:px-4",
        xs: "h-6 gap-1 rounded-full px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-9 gap-1.5 rounded-full px-3.5 has-[>svg]:px-3",
        lg: "h-12 rounded-full px-6 has-[>svg]:px-4",
        icon: "size-10",
        "icon-xs": "size-6 rounded-full [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

/** a button that has just appeared in a pop-up ignores taps this long (ms): they belong to the button before it */
const FRESH_MS = 400

/**
 * One tap, one action. A tap is ignored while the action of the tap before is still running (its handler
 * returned a promise that is not settled), so a double tap never saves or sends twice.
 */
function useOneTap(onClick?: React.MouseEventHandler<HTMLButtonElement>) {
  const running = React.useRef(false)
  const shownAt = React.useRef(0)
  React.useEffect(() => {
    shownAt.current = performance.now()
  }, [])
  if (!onClick) return undefined
  return (e: React.MouseEvent<HTMLButtonElement>) => {
    const fresh = performance.now() - shownAt.current < FRESH_MS && !!e.currentTarget.closest('[role="dialog"]')
    if (running.current || fresh) {
      e.preventDefault()
      return
    }
    const result: unknown = onClick(e)
    if (result instanceof Promise) {
      running.current = true
      void result.finally(() => {
        running.current = false
      })
    }
  }
}

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  onClick,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"
  const tap = useOneTap(onClick)

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
      onClick={tap}
    />
  )
}

export { Button, buttonVariants }
