import { useState } from "react";
import { BuildingsIcon, CaretUpDownIcon, CrownSimpleIcon, DesktopIcon, MoonIcon, SignOutIcon, SunIcon, TrashIcon } from "@phosphor-icons/react";
import { useTheme } from "next-themes";
import type { OrgRecord } from "@/api";
import { useOverlayHistory } from "@/hooks/use-overlay-history";
import { ThemeRadioGroup } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type OrgPicker = {
  orgs: OrgRecord[];
  current: string;
  switching: boolean;
  onSwitch: (orgID: string) => void;
};

type AccountMenuProps = {
  email: string;
  loggingOut: boolean;
  /** Missing while plans are switched off. */
  onPlan?: () => void;
  onLogout: () => void;
  onDeleteAccount: () => void;
  /** Sidebar trigger fills the width and opens upward. */
  variant?: "header" | "sidebar";
  /** Organization choices, shown in the menu where the sidebar switcher is hidden. */
  orgPicker?: OrgPicker;
};

function initialOf(email: string): string {
  return (email.trim()[0] ?? "?").toUpperCase();
}

const THEME_OPTIONS = [
  { value: "light", label: "Light", Icon: SunIcon },
  { value: "dark", label: "Dark", Icon: MoonIcon },
  { value: "system", label: "System", Icon: DesktopIcon },
] as const;

export function AccountActions({
  email,
  loggingOut,
  onPlan,
  onLogout,
  onDeleteAccount,
  orgPicker,
}: {
  email: string;
  loggingOut: boolean;
  /** Missing while plans are switched off. */
  onPlan?: () => void;
  onLogout: () => void;
  onDeleteAccount: () => void;
  orgPicker?: OrgPicker;
}) {
  const { theme = "system", setTheme } = useTheme();
  return (
    <div className="flex flex-col gap-3">
      <p className="truncate px-1 text-sm text-muted-foreground">{email || "Signed in"}</p>
      {orgPicker && orgPicker.orgs.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="px-1 text-xs text-muted-foreground">Organization</p>
          {orgPicker.orgs.map((org) => (
            <Button
              key={org.orgID}
              type="button"
              variant={org.orgID === orgPicker.current ? "secondary" : "ghost"}
              className="h-11 justify-start"
              disabled={orgPicker.switching}
              onClick={() => {
                if (org.orgID !== orgPicker.current) orgPicker.onSwitch(org.orgID);
              }}
            >
              <BuildingsIcon />
              <span className="truncate">{org.name || org.orgID}</span>
            </Button>
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <p className="px-1 text-xs text-muted-foreground">Theme</p>
        <div className="grid grid-cols-3 gap-1">
          {THEME_OPTIONS.map(({ value, label, Icon }) => (
            <Button
              key={value}
              type="button"
              variant={theme === value ? "secondary" : "ghost"}
              className="h-11"
              onClick={() => setTheme(value)}
            >
              <Icon />
              {label}
            </Button>
          ))}
        </div>
      </div>
      {onPlan ? (
        <Button type="button" variant="ghost" className="h-11 justify-start" onClick={onPlan}>
          <CrownSimpleIcon />
          Plan
        </Button>
      ) : null}
      <Button type="button" variant="ghost" className="h-11 justify-start" disabled={loggingOut} onClick={onLogout}>
        <SignOutIcon />
        Log out
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="h-11 justify-start text-destructive hover:text-destructive"
        onClick={onDeleteAccount}
      >
        <TrashIcon />
        Delete account
      </Button>
    </div>
  );
}

export function AccountMenu({
  email,
  loggingOut,
  onPlan,
  onLogout,
  onDeleteAccount,
  variant = "header",
  orgPicker,
}: AccountMenuProps) {
  const sidebar = variant === "sidebar";
  const [open, setOpen] = useState(false);
  useOverlayHistory(open, () => setOpen(false));
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className={cn(
              "h-9 gap-2 pr-3 pl-1.5",
              sidebar ? "h-11 w-full justify-start rounded-2xl" : "max-w-64",
            )}
            aria-label={email ? `Account menu for ${email}` : "Account menu"}
          />
        }
      >
        <span
          aria-hidden
          className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/12 text-xs font-semibold text-foreground ring-1 ring-primary/25"
        >
          {initialOf(email)}
        </span>
        <span
          id="nav-email"
          className={cn("truncate text-sm text-muted-foreground", sidebar ? "flex-1 text-left" : "hidden sm:inline")}
        >
          {email}
        </span>
        {sidebar ? <CaretUpDownIcon aria-hidden className="text-muted-foreground" /> : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={sidebar ? "start" : "end"}
        side={sidebar ? "top" : "bottom"}
        className="w-64"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel className="truncate">{email || "Signed in"}</DropdownMenuLabel>
        </DropdownMenuGroup>
        {orgPicker && orgPicker.orgs.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Organization</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={orgPicker.current}
                onValueChange={(next) => {
                  if (typeof next === "string" && next !== orgPicker.current) orgPicker.onSwitch(next);
                }}
              >
                {orgPicker.orgs.map((org) => (
                  <DropdownMenuRadioItem key={org.orgID} value={org.orgID} disabled={orgPicker.switching}>
                    <BuildingsIcon />
                    <span className="truncate">{org.name || org.orgID}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <ThemeRadioGroup />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {onPlan ? (
          <DropdownMenuItem onClick={onPlan}>
            <CrownSimpleIcon />
            Plan
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem disabled={loggingOut} onClick={onLogout}>
          <SignOutIcon />
          Log out
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onClick={onDeleteAccount}>
          <TrashIcon />
          Delete account
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
