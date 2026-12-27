import {
  createContext,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import {
  BarcodeIcon,
  ChartLineUpIcon,
  DotsThreeIcon,
  HouseSimpleIcon,
  PackageIcon,
  PulseIcon,
  UsersThreeIcon,
  type IconProps,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import {
  ensureOrgContext,
  getOrgs,
  isLocalPreview,
  switchOrg,
  type OrgRecord,
  type Plan,
} from "@/api";
import { InventoryProvider, useInventory } from "@/app/inventory-store";
import { forgetSavedStock, outbox } from "@/app/offline";
import { canEditRole } from "@/lib/org-shell";
import { AccountActions, AccountMenu } from "@/components/account-menu";
import { DeleteAccountDialog } from "@/components/delete-account-dialog";
import { SyncBanner } from "@/components/sync-banner";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { dropOverlayHistoryFlag, useOverlayHistory } from "@/hooks/use-overlay-history";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { countByLevel } from "@/lib/dashboardStats";
import { cn } from "@/lib/utils";
import { CONFIG } from "@/config";
import {
  clearSession,
  getCurrentOrg,
  getCurrentOrgName,
  getCurrentRole,
  getSessionToken,
  getUserEmail,
  setCurrentOrgName,
  setLocalLogout,
} from "@/session";
import { errorText, isNetworkError } from "@/lib/errors";
import { plural } from "@/lib/format";
import { isNativeApp } from "@/native-app";
import { BrandMark } from "@/components/brand-mark";
import { takeOrgs } from "@/app/login-preload";

export type OrgShellContextValue = {
  orgs: OrgRecord[];
  /** True once GET /orgs answered with at least one org. False in legacy (no-org) mode. */
  orgsAvailable: boolean;
  /** False until the first GET /orgs settles (success or 403/404). */
  orgsReady: boolean;
  /** Bumps after a successful org switch so later screens can refetch. */
  orgEpoch: number;
  refreshOrgs: () => Promise<void>;
  /** False for viewers. True for editor/admin/owner and in legacy (no-org) mode. */
  canEdit: boolean;
  isOwner: boolean;
  /** The current store's plan; undefined while plans are switched off on the server. */
  plan: Plan | undefined;
};

const OrgShellContext = createContext<OrgShellContextValue | null>(null);

export function useOrgShell(): OrgShellContextValue {
  const value = useContext(OrgShellContext);
  if (!value) {
    throw new Error("useOrgShell must be used inside the authenticated layout");
  }
  return value;
}

type NavItem = {
  to: string;
  label: string;
  icon: ComponentType<IconProps>;
};

const NAV: readonly NavItem[] = [
  { to: "/today", label: "Today", icon: HouseSimpleIcon },
  { to: "/stock", label: "Stock", icon: PackageIcon },
  { to: "/activity", label: "Activity", icon: PulseIcon },
  { to: "/team", label: "Team", icon: UsersThreeIcon },
];

function currentRoleOf(orgs: OrgRecord[]): string {
  return orgs.find((org) => org.orgID === getCurrentOrg())?.role ?? getCurrentRole();
}

function roleText(role: string | undefined): string {
  return role ? role.charAt(0).toUpperCase() + role.slice(1) : "";
}

export function AppLayout() {
  const navigate = useNavigate();
  const email = getUserEmail();
  const [orgs, setOrgs] = useState<OrgRecord[]>([]);
  const [orgsReady, setOrgsReady] = useState(false);
  const [orgEpoch, setOrgEpoch] = useState(0);
  const [switching, setSwitching] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const refreshOrgs = useCallback(async () => {
    try {
      setOrgs(takeOrgs() ?? (await getOrgs()).orgs ?? []);
    } catch (err: unknown) {
      // GET /orgs is 403/404 where org tables are not deployed: legacy mode, Team hidden.
      if (!outbox || !isNetworkError(err)) setOrgs([]);
    } finally {
      setOrgsReady(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await ensureOrgContext();
      } catch {
        /* org APIs may not be deployed yet */
      }
      if (!cancelled) await refreshOrgs();
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshOrgs]);

  const changeOrg = useCallback(
    async (orgID: string) => {
      if (switching || orgID === getCurrentOrg()) return;
      setSwitching(true);
      try {
        await switchOrg(orgID);
        const chosen = orgs.find((org) => org.orgID === orgID);
        if (chosen?.name) setCurrentOrgName(chosen.name);
        // Screens refetch for the new org right away; the org list refresh only updates names and roles.
        setOrgEpoch((epoch) => epoch + 1);
        // Undo toasts would act on the old org's items.
        toast.dismiss();
        await refreshOrgs();
        toast.success(`Switched to ${chosen?.name || "store"}`);
      } catch (err: unknown) {
        toast.error(errorText(err, "Failed to switch store"));
      } finally {
        setSwitching(false);
      }
    },
    [orgs, refreshOrgs, switching],
  );

  const leave = useCallback(() => {
    forgetSavedStock();
    clearSession();
    if (isLocalPreview()) setLocalLogout();
    navigate("/login", { replace: true });
  }, [navigate]);

  const logout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    const token = getSessionToken();
    if (token) {
      try {
        await fetch(`${CONFIG.AUTH_ENDPOINT}/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Session-Token": token },
        });
      } catch {
        // Network error on logout is non-fatal — always clear local session
      }
    }
    const unsent = outbox?.list().length ?? 0;
    if (unsent) {
      toast.warning(`${plural(unsent, "stock change")} not sent yet`, {
        description: "Kept on this phone. Log in again with the same email to send.",
      });
    }
    leave();
  }, [loggingOut, leave]);

  const shell = useMemo<OrgShellContextValue>(() => {
    const role = currentRoleOf(orgs);
    const plan = orgs.find((org) => org.orgID === getCurrentOrg())?.plan;
    return {
      orgs,
      orgsAvailable: orgs.length > 0,
      orgsReady,
      orgEpoch,
      refreshOrgs,
      canEdit: canEditRole(role, orgs.length),
      isOwner: role === "owner",
      plan,
    };
  }, [orgs, orgsReady, orgEpoch, refreshOrgs]);

  // A purchase that Google finished but the app never reported (closed too early, or a pending payment).
  const syncPlan = isNativeApp() && shell.isOwner ? shell.plan?.id : undefined;
  useEffect(() => {
    if (!syncPlan) return;
    void import("@/native-store")
      .then(async ({ syncPurchases }) => {
        if (await syncPurchases(getCurrentOrg(), syncPlan !== "free")) await refreshOrgs();
      })
      .catch(() => undefined); // the Plan screen has a Restore button that shows the error
  }, [syncPlan, orgEpoch, refreshOrgs]);

  const account = {
    email,
    loggingOut,
    onPlan: shell.plan ? () => void navigate("/plan") : undefined,
    onLogout: () => void logout(),
    onDeleteAccount: () => setDeleting(true),
  };

  return (
    <OrgShellContext.Provider value={shell}>
      <InventoryProvider orgEpoch={orgEpoch} onReconnect={refreshOrgs}>
        <div className="min-h-svh bg-background text-foreground md:flex">
          <a
            href="#main"
            className="sr-only z-50 rounded-xl bg-background px-3 py-2 text-sm font-medium focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:ring-[3px] focus:ring-ring/50"
          >
            Skip to content
          </a>
          <aside className="sticky top-0 [view-transition-name:app-sidebar] hidden h-svh w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex">
            <div className="flex h-16 items-center px-5">
              <Brand />
            </div>
            <OrgSwitcher orgs={orgs} switching={switching} onSwitch={(id) => void changeOrg(id)} />
            <SideNav showTeam={orgs.length > 0} />
            <div className="mt-auto border-t border-sidebar-border p-3">
              <AccountMenu {...account} variant="sidebar" />
            </div>
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">
            <header className="sticky top-0 z-30 [view-transition-name:app-header] flex min-h-14 pt-[env(safe-area-inset-top)] items-center gap-2 border-b border-border bg-background/90 px-4 backdrop-blur-md md:hidden">
              <Brand />
              <div className="ml-auto min-w-0">
                <AccountMenu
                  {...account}
                  orgPicker={{
                    orgs,
                    current: getCurrentOrg(),
                    switching,
                    onSwitch: (id) => void changeOrg(id),
                  }}
                />
              </div>
            </header>
            <main
              id="main"
              tabIndex={-1}
              className="flex-1 px-4 pt-5 pb-28 outline-none md:px-8 md:pt-8 md:pb-12"
            >
              <div className="mx-auto w-full max-w-6xl">
                {shell.canEdit ? null : (
                  <p className="mb-4 rounded-2xl border border-border bg-muted/50 px-4 py-2 text-sm text-muted-foreground">
                    View only. Ask an admin for edit access.
                  </p>
                )}
                <SyncBanner canEdit={shell.canEdit} />
                <Suspense fallback={<ScreenSkeleton />}>
                  <Outlet />
                </Suspense>
              </div>
            </main>
          </div>
          <TabBar
            showTeam={orgs.length > 0}
            {...account}
            orgs={orgs}
            switching={switching}
            onSwitch={(id) => void changeOrg(id)}
          />
          <DeleteAccountDialog
            open={deleting}
            onOpenChange={setDeleting}
            onOwnerChanged={refreshOrgs}
            onDeleted={() => {
              outbox?.forget();
              leave();
            }}
          />
        </div>
      </InventoryProvider>
    </OrgShellContext.Provider>
  );
}

function ScreenSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

function Brand() {
  return (
    <span className="flex items-center gap-2.5 font-heading text-base font-semibold tracking-tight">
      <BrandMark className="brand-anchor" />
      Panindo
    </span>
  );
}

function OrgSwitcher({
  orgs,
  switching,
  onSwitch,
}: {
  orgs: OrgRecord[];
  switching: boolean;
  onSwitch: (orgID: string) => void;
}) {
  const current = getCurrentOrg();
  const selected = orgs.some((org) => org.orgID === current) ? current : null;
  const items = orgs.map((org) => ({ value: org.orgID, label: org.name || org.orgID }));
  const role = roleText(currentRoleOf(orgs));
  const fallbackLabel = getCurrentOrgName() || "Workspace";

  return (
    <div className="px-3 pb-4" id="org-switcher">
      <Label htmlFor="org-select" className="mb-1.5 px-2 text-xs text-muted-foreground">
        Store
      </Label>
      {orgs.length > 0 ? (
        <Select
          items={items}
          value={selected}
          disabled={switching}
          onValueChange={(next) => {
            if (typeof next === "string") onSwitch(next);
          }}
        >
          <SelectTrigger id="org-select" className="w-full">
            <SelectValue placeholder={fallbackLabel} />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="truncate px-2 text-sm font-medium">{fallbackLabel}</p>
      )}
      {role ? <p className="mt-1.5 px-2 text-xs text-muted-foreground">Your role: {role}</p> : null}
    </div>
  );
}

function useRestockCount(): number {
  const { items } = useInventory();
  return useMemo(() => {
    const counts = countByLevel(items);
    return counts.out + counts.low;
  }, [items]);
}

function visibleNav(showTeam: boolean): readonly NavItem[] {
  return showTeam ? NAV : NAV.filter((item) => item.to !== "/team");
}

/**
 * Nav-link clicks cross-fade the page content (index.css). BrowserRouter ignores NavLink's `viewTransition`, so this
 * wraps the navigation itself. Modified clicks, back/forward and `?item=`-style URL changes keep today's behaviour.
 */
function useNavClick(): (event: MouseEvent<HTMLAnchorElement>, to: string) => void {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return (event, to) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    document.getElementById("main")?.focus({ preventScroll: true });
    // Same page: no fade, but still navigate so `?status=`/`?item=` clear as before.
    if (to === pathname || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      void navigate(to);
      return;
    }
    // A newer click skips the running transition, so the last click wins.
    document.startViewTransition(() => flushSync(() => void navigate(to)));
  };
}

function SideNav({ showTeam }: { showTeam: boolean }) {
  const restock = useRestockCount();
  const onNavClick = useNavClick();
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5 px-3">
      {visibleNav(showTeam).map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          onClick={(event) => onNavClick(event, item.to)}
          className={({ isActive }) =>
            cn(
              "group flex h-10 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-sidebar-ring/50",
              isActive
                ? "bg-sidebar-accent text-sidebar-accent-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
            )
          }
        >
          {({ isActive }) => (
            <>
              <item.icon className="size-[18px]" weight={isActive ? "fill" : "regular"} />
              {item.label}
              {item.to === "/today" && restock > 0 ? (
                <span className="ml-auto min-w-5 rounded-full bg-warning px-1.5 text-center text-xs leading-5 font-semibold text-background tabular-nums">
                  {restock}
                  <span className="sr-only"> to restock</span>
                </span>
              ) : null}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function TabBar({
  showTeam,
  email,
  loggingOut,
  onPlan,
  onLogout,
  onDeleteAccount,
  orgs,
  switching,
  onSwitch,
}: {
  showTeam: boolean;
  email: string;
  loggingOut: boolean;
  onPlan?: () => void;
  onLogout: () => void;
  onDeleteAccount: () => void;
  orgs: OrgRecord[];
  switching: boolean;
  onSwitch: (orgID: string) => void;
}) {
  const restock = useRestockCount();
  const onNavClick = useNavClick();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  useOverlayHistory(moreOpen, () => setMoreOpen(false));
  const tabs = [
    { to: "/today", label: "Today", icon: HouseSimpleIcon },
    { to: "/stock", label: "Stock", icon: PackageIcon },
  ] as const;
  const tabClass = (active: boolean) =>
    cn(
      "relative flex h-16 w-full flex-col items-center justify-center gap-1 text-xs font-medium outline-none focus-visible:bg-muted",
      active ? "text-foreground" : "text-muted-foreground",
    );
  const iconWrap = (active: boolean) =>
    cn("flex h-7 w-full max-w-12 items-center justify-center rounded-full transition-colors", active && "bg-primary/12");

  return (
    <>
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-40 [view-transition-name:app-tabbar] border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      >
        <ul className="grid grid-cols-[repeat(5,minmax(max-content,1fr))]">
          {tabs.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                onClick={(event) => onNavClick(event, item.to)}
                className={({ isActive }) => tabClass(isActive)}
              >
                {({ isActive }) => (
                  <>
                    <span className={iconWrap(isActive)}>
                      <item.icon className="size-5" weight={isActive ? "fill" : "regular"} />
                    </span>
                    {item.label}
                    {item.to === "/today" && restock > 0 ? (
                      <span className="absolute top-1.5 right-[max(0px,50%-1.625rem)] min-w-4 rounded-full bg-warning px-1 text-center text-xs leading-4 font-semibold text-background tabular-nums">
                        {restock}
                        <span className="sr-only"> to restock</span>
                      </span>
                    ) : null}
                  </>
                )}
              </NavLink>
            </li>
          ))}
          <li>
            <button type="button" className={tabClass(false)} onClick={() => void navigate("/stock?scan=1")}>
              <span className={iconWrap(false)}>
                <BarcodeIcon className="size-5" />
              </span>
              Scan
            </button>
          </li>
          <li>
            <NavLink
              to="/activity"
              onClick={(event) => onNavClick(event, "/activity")}
              className={({ isActive }) => tabClass(isActive)}
            >
              {({ isActive }) => (
                <>
                  <span className={iconWrap(isActive)}>
                    <PulseIcon className="size-5" weight={isActive ? "fill" : "regular"} />
                  </span>
                  Activity
                </>
              )}
            </NavLink>
          </li>
          <li>
            <button
              type="button"
              className={tabClass(moreOpen || pathname === "/team" || pathname === "/insights")}
              aria-expanded={moreOpen}
              aria-haspopup="dialog"
              onClick={() => setMoreOpen(true)}
            >
              <span className={iconWrap(moreOpen || pathname === "/team" || pathname === "/insights")}>
                <DotsThreeIcon className="size-5" weight="bold" />
              </span>
              More
            </button>
          </li>
        </ul>
      </nav>
      <Drawer open={moreOpen} onOpenChange={setMoreOpen}>
        <DrawerContent>
          <div className="flex flex-col gap-4 px-4 pb-6">
            <DrawerTitle>More</DrawerTitle>
            <nav aria-label="More" className="flex flex-col gap-1">
              {showTeam ? (
                <NavLink
                  to="/team"
                  onClick={(event) => {
                    dropOverlayHistoryFlag();
                    setMoreOpen(false);
                    onNavClick(event, "/team");
                  }}
                  className="flex h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <UsersThreeIcon className="size-5" />
                  Team
                </NavLink>
              ) : null}
              <NavLink
                to="/insights"
                onClick={(event) => {
                  dropOverlayHistoryFlag();
                  setMoreOpen(false);
                  onNavClick(event, "/insights");
                }}
                className="flex h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <ChartLineUpIcon className="size-5" />
                Insights
              </NavLink>
            </nav>
            <AccountActions
              email={email}
              loggingOut={loggingOut}
              onPlan={
                onPlan &&
                (() => {
                  dropOverlayHistoryFlag();
                  setMoreOpen(false);
                  onPlan();
                })
              }
              onLogout={onLogout}
              onDeleteAccount={() => {
                setMoreOpen(false);
                onDeleteAccount();
              }}
              orgPicker={{
                orgs,
                current: getCurrentOrg(),
                switching,
                onSwitch,
              }}
            />
          </div>
        </DrawerContent>
      </Drawer>
    </>
  );
}
