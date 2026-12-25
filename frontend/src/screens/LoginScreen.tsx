import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { authLogin, authRegister, getOrgs, switchOrg, type OrgRecord } from "@/api";
import { preloadStore } from "@/app/login-preload";
import { TEXT_LINK_CLASS } from "@/components/text-link";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { SubmitButton } from "@/components/submit-button";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  clearInviteToken,
  getInviteToken,
  setCurrentOrgName,
  setSessionToken,
  setUserEmail,
} from "@/session";
import { HOME_ROUTE } from "@/app/routes";
import { BrandMark } from "@/components/brand-mark";
import { BrandScreen } from "@/components/brand-screen";
import { moveLogo } from "@/lib/move-logo";
import { needsOnboarding } from "@/lib/onboarding";

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

type AuthTab = "login" | "register";
type MsgKind = "err" | "info" | "ok";

type StatusMsg = {
  kind: MsgKind;
  text: string;
};

function serverMessage(data: Record<string, unknown>, fallback: string): string {
  return data.message ? String(data.message) : fallback;
}

function StatusAlert({ id, msg }: { id: string; msg: StatusMsg | null }) {
  if (!msg) return null;
  return (
    <Alert id={id} variant={msg.kind === "err" ? "destructive" : "default"}>
      <AlertTitle>{msg.text}</AlertTitle>
    </Alert>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  placeholder,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  placeholder: string;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          placeholder={placeholder}
          className="pr-10"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute top-1/2 right-1 -translate-y-1/2"
          tabIndex={-1}
          aria-label={visible ? "Hide password" : "Show password"}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeSlashIcon /> : <EyeIcon />}
        </Button>
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

// A quick login goes straight to the app. A slower one gets the loading screen, for long enough not to flash.
const SHOW_LOADER_AFTER_MS = 400;
const LOADER_MIN_MS = 800;
// Past this the app opens anyway and shows its own placeholders.
const ITEMS_WAIT_MS = 5000;

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type OpenedOrg = { next: string; orgs: OrgRecord[] | null };

/** Selects the user's first org and says where to go next: onboarding for an unnamed new store, else home. */
async function openFirstOrg(): Promise<OpenedOrg> {
  let orgs: OrgRecord[] | null = null;
  try {
    orgs = (await getOrgs()).orgs ?? [];
    const first = orgs[0];
    if (!first) return { next: HOME_ROUTE, orgs };
    const org = await switchOrg(first.orgID);
    if (first.name) setCurrentOrgName(first.name);
    return { next: needsOnboarding(org) ? "/onboarding" : HOME_ROUTE, orgs };
  } catch {
    return { next: HOME_ROUTE, orgs }; // org endpoints not deployed yet
  }
}

/** Gets the store ready and returns the route to open. Home waits for its items, so it opens with numbers on it. */
async function openStore(preloadHome: () => Promise<unknown>): Promise<string> {
  const { next, orgs } = await openFirstOrg();
  const pendingInvite = getInviteToken();
  if (pendingInvite) {
    clearInviteToken();
    return `/accept?token=${encodeURIComponent(pendingInvite)}`;
  }
  if (next === HOME_ROUTE) {
    await Promise.race([Promise.allSettled([preloadHome(), preloadStore(orgs)]), sleep(ITEMS_WAIT_MS)]);
  }
  return next;
}

export function LoginScreen({ preloadHome }: { preloadHome: () => Promise<unknown> }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<AuthTab>("login");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [regEmail, setRegEmail] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [loginMsg, setLoginMsg] = useState<StatusMsg | null>(() =>
    searchParams.get("expired") === "1"
      ? { kind: "err", text: "Session expired. Please log in again." }
      : null,
  );
  const [regMsg, setRegMsg] = useState<StatusMsg | null>(null);
  const [loginPending, setLoginPending] = useState(false);
  const [opening, setOpening] = useState(false);
  const [regPending, setRegPending] = useState(false);
  const switchTimer = useRef<number | null>(null);

  useEffect(() => {
    const title = tab === "login" ? "Panindo | Login" : "Panindo | Sign up";
    document.title = title;
  }, [tab]);

  useEffect(() => {
    return () => {
      if (switchTimer.current !== null) window.clearTimeout(switchTimer.current);
    };
  }, []);

  function selectTab(next: unknown): void {
    setTab(next === "register" ? "register" : "login");
  }

  async function handleLogin(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const email = loginEmail.trim();
    const pwd = loginPassword;
    if (!email || !pwd) {
      const text = "Enter email & password.";
      setLoginMsg({ kind: "err", text });
      return;
    }
    setLoginPending(true);
    setLoginMsg(null);
    let signedIn = false;
    try {
      const { status, data } = await authLogin(email, pwd);
      if (status === 200) {
        signedIn = true;
        setSessionToken(String(data.token));
        setUserEmail(String(data.email));
        const store = openStore(preloadHome);
        const slow = await Promise.race([store.then(() => false), sleep(SHOW_LOADER_AFTER_MS).then(() => true)]);
        if (slow) {
          moveLogo(() => setOpening(true));
          await sleep(LOADER_MIN_MS);
        }
        const next = await store;
        moveLogo(() => void navigate(next, { replace: true }));
        return;
      }
      const text = serverMessage(data, "Login failed.");
      setLoginMsg({ kind: "err", text });
    } catch {
      const text = "Network error. Please try again.";
      setLoginMsg({ kind: "err", text });
    } finally {
      if (!signedIn) setLoginPending(false);
    }
  }

  async function handleRegister(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const email = regEmail.trim();
    const pwd = regPassword;
    if (!email || !pwd) {
      const text = "Enter email & password.";
      setRegMsg({ kind: "err", text });
      return;
    }
    if (!PASSWORD_REGEX.test(pwd)) {
      const text = "Password must be 8+ chars with uppercase, lowercase, and a number.";
      setRegMsg({ kind: "err", text });
      return;
    }
    setRegPending(true);
    setRegMsg(null);
    let created = false;
    try {
      const { status, data } = await authRegister(email, pwd);
      if (status === 200) {
        created = true;
        const text = "Account created!";
        setRegMsg({ kind: "ok", text });
        switchTimer.current = window.setTimeout(() => setTab("login"), 1500);
        return;
      }
      const text = serverMessage(data, "Registration failed.");
      setRegMsg({ kind: "err", text });
    } catch {
      const text = "Network error. Please try again.";
      setRegMsg({ kind: "err", text });
    } finally {
      if (!created) setRegPending(false);
    }
  }

  const title = tab === "login" ? "Welcome back" : "Create account";
  const subtitle =
    tab === "login"
      ? "Manage your inventory with precision"
      : "Start managing your inventory today";

  if (opening) return <BrandScreen text="Opening your store…" />;

  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-6 py-10">
      <div className="flex w-full max-w-[400px] flex-col gap-6">
        <p className="flex items-center justify-center gap-2 text-base font-semibold tracking-tight">
          <BrandMark className="brand-anchor" />
          Panindo
        </p>
        <Card>
          <CardHeader>
            <CardTitle id="auth-title">{title}</CardTitle>
            <CardDescription id="auth-subtitle">{subtitle}</CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs value={tab} onValueChange={selectTab} className="gap-5">
              <TabsList className="w-full">
                <TabsTrigger value="login">Log in</TabsTrigger>
                <TabsTrigger value="register">Sign up</TabsTrigger>
              </TabsList>
              <TabsContent value="login">
                <form className="flex flex-col gap-5" onSubmit={(event) => void handleLogin(event)}>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="login-email">Email address</Label>
                    <Input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      placeholder="name@company.com"
                      value={loginEmail}
                      onChange={(event) => setLoginEmail(event.target.value)}
                    />
                  </div>
                  <PasswordField
                    id="login-password"
                    label="Password"
                    value={loginPassword}
                    onChange={setLoginPassword}
                    autoComplete="current-password"
                    placeholder="••••••••"
                  />
                  <div className="flex justify-end">
                    <Link
                      to="/forgot-password"
                      className={cn(TEXT_LINK_CLASS, "text-sm")}
                    >
                      Forgot password?
                    </Link>
                  </div>
                  <SubmitButton pending={loginPending} pendingText="Logging in…">
                    Login
                  </SubmitButton>
                  <StatusAlert id="login-msg" msg={loginMsg} />
                  <p className="border-t pt-5 text-center text-sm text-muted-foreground">
                    Don&apos;t have an account?{" "}
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto px-0"
                      onClick={() => setTab("register")}
                    >
                      Sign Up
                    </Button>
                  </p>
                </form>
              </TabsContent>
              <TabsContent value="register">
                <form className="flex flex-col gap-5" onSubmit={(event) => void handleRegister(event)}>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="reg-email">Email address</Label>
                    <Input
                      id="reg-email"
                      type="email"
                      autoComplete="email"
                      placeholder="name@company.com"
                      value={regEmail}
                      onChange={(event) => setRegEmail(event.target.value)}
                    />
                  </div>
                  <PasswordField
                    id="reg-password"
                    label="Password"
                    value={regPassword}
                    onChange={setRegPassword}
                    autoComplete="new-password"
                    placeholder="Create password"
                    hint="8+ chars with uppercase, lowercase, and a number."
                  />
                  <SubmitButton pending={regPending && !regMsg} pendingText="Creating account…" disabled={regPending}>
                    Create Account
                  </SubmitButton>
                  <StatusAlert id="reg-msg" msg={regMsg} />
                  <p className="border-t pt-5 text-center text-sm text-muted-foreground">
                    Already have an account?{" "}
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto px-0"
                      onClick={() => setTab("login")}
                    >
                      Log In
                    </Button>
                  </p>
                </form>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
