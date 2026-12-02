import * as React from "react"
import { cn } from "cn"

// shadcn/ui's input at 44px, with a 16px font so iOS does not zoom in on focus.
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-11 w-full min-w-0 rounded-md border border-input bg-card px-3 py-1 text-base transition-colors outline-none selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
        "focus-visible:ring-2 focus-visible:ring-ring",
        "aria-invalid:border-attention",
        className
      )}
      {...props}
    />
  )
}

export { Input }
