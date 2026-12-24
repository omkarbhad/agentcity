"use client"

import * as React from "react"
import { PanelLeftIcon } from "@/components/ui/icons"
import { Dialog } from "radix-ui"

import { useIsMobile } from "@/hooks/use-mobile"
import { Button } from "@/components/base/buttons/button"
import { cn } from "@codecity/ui/lib/utils"

const SIDEBAR_WIDTH = "16rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"

type SidebarContextProps = {
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  isMobile: boolean
  toggleSidebar: () => void
}

const SidebarContext = React.createContext<SidebarContextProps | null>(null)

function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) throw new Error("useSidebar must be used within a SidebarProvider.")
  return context
}

/** Holds a sidebar and its page. `open` belongs to the caller, so it can be remembered. ⌘B toggles it. */
function SidebarProvider({
  open,
  onOpenChange: setOpen,
  collapsedWidth,
  className,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Width of the icon rail that is left when the sidebar is closed. */
  collapsedWidth: string
  className?: string
  children: React.ReactNode
}) {
  const isMobile = useIsMobile()
  const [openMobile, setOpenMobile] = React.useState(false)

  const toggleSidebar = React.useCallback(() => {
    if (isMobile) setOpenMobile((v) => !v)
    else setOpen(!open)
  }, [isMobile, open, setOpen])

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === SIDEBAR_KEYBOARD_SHORTCUT && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        toggleSidebar()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [toggleSidebar])

  const context = React.useMemo<SidebarContextProps>(
    () => ({ open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar }),
    [open, setOpen, isMobile, openMobile, toggleSidebar],
  )

  return (
    <SidebarContext.Provider value={context}>
      <div
        style={{ "--sidebar-width": SIDEBAR_WIDTH, "--sidebar-width-icon": collapsedWidth } as React.CSSProperties}
        className={cn("flex w-full", className)}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

/** The sidebar itself: beside the page, divided by a hairline; over the page on a narrow window. */
function Sidebar({ children }: { children: React.ReactNode }) {
  const { isMobile, open, openMobile, setOpenMobile } = useSidebar()

  if (isMobile) {
    return (
      <Dialog.Root open={openMobile} onOpenChange={setOpenMobile}>
        <Dialog.Portal>
          <Dialog.Overlay data-dims-window className="cc-overlay-in fixed inset-0 z-50 bg-black/60" />
          <Dialog.Content
            aria-describedby={undefined}
            className="cc-drill-in fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
          >
            <Dialog.Title className="sr-only">Sidebar</Dialog.Title>
            {children}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    )
  }

  return (
    <aside
      className={cn(
        "hidden h-full shrink-0 flex-col overflow-hidden bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-out md:flex",
        open ? "w-[var(--sidebar-width)]" : "w-[var(--sidebar-width-icon)]",
      )}
    >
      {children}
    </aside>
  )
}

function SidebarTrigger({ className, title }: { className?: string; title: string }) {
  const { toggleSidebar } = useSidebar()
  return (
    <Button
      variant="quiet"
      size="small"
      iconOnly
      leadingIcon={PanelLeftIcon}
      className={className}
      title={title}
      aria-label={title}
      onClick={toggleSidebar}
    />
  )
}

/** The page beside the sidebar. */
function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return <main className={cn("relative flex min-w-0 flex-1 flex-col overflow-hidden", className)} {...props} />
}

export { Sidebar, SidebarInset, SidebarProvider, SidebarTrigger, useSidebar }
