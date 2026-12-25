import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { toast } from "sonner";
import { acceptInvite } from "@/api";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getSessionToken, setCurrentOrg, setCurrentOrgName, setCurrentRole, setInviteToken } from "@/session";
import { errorText } from "@/lib/errors";
import { HOME_ROUTE } from "@/app/routes";
import { BrandScreen } from "@/components/brand-screen";
import { moveLogo } from "@/lib/move-logo";

const acceptInflight = new Map<string, Promise<Record<string, unknown>>>();

function acceptOnce(token: string): Promise<Record<string, unknown>> {
  const existing = acceptInflight.get(token);
  if (existing) return existing;
  const pending = acceptInvite(token).catch((err: unknown) => {
    acceptInflight.delete(token);
    throw err;
  });
  acceptInflight.set(token, pending);
  return pending;
}

export function AcceptScreen() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") || "";
  const [message, setMessage] = useState("Checking invite…");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    document.title = "Panindo | Accept invite";
  }, []);

  useEffect(() => {
    let active = true;
    if (!getSessionToken()) {
      setInviteToken(token);
      navigate("/login", { replace: true });
      return;
    }
    if (!token) {
      setMessage("Missing invite token.");
      setFailed(true);
      return;
    }
    setMessage("Checking invite…");
    setFailed(false);
    void acceptOnce(token)
      .then((data) => {
        if (!active) return;
        if (data.orgID) {
          setCurrentOrg(String(data.orgID));
          if (data.role) setCurrentRole(String(data.role));
          // Replace the previous org's name; the layout fills it from GET /orgs if the response has none.
          const name = data.orgName ?? data.name;
          setCurrentOrgName(typeof name === "string" ? name : "");
        }
        toast.success("You joined the store.");
        moveLogo(() => void navigate(HOME_ROUTE, { replace: true }));
      })
      .catch((err: unknown) => {
        if (!active) return;
        setMessage(errorText(err, "Could not accept invite."));
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [navigate, token]);

  if (!failed) return <BrandScreen id="accept-msg" text={message} />;

  return (
    <main className="flex min-h-svh items-center justify-center bg-background px-6 py-10">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Accept invitation</CardTitle>
          <CardDescription id="accept-msg">{message}</CardDescription>
        </CardHeader>
      </Card>
    </main>
  );
}
