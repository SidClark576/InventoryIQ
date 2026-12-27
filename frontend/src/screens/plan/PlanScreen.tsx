import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { useOrgShell } from "@/app/AppLayout";
import { useInventory } from "@/app/inventory-store";
import { PageHeader } from "@/components/page-header";
import { TEXT_LINK_CLASS } from "@/components/text-link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorText } from "@/lib/errors";
import { plural } from "@/lib/format";
import { PLAN_NAMES, type Offer, type Period } from "@/lib/plans";
import { isNativeApp } from "@/native-app";
import { getCurrentOrg, getCurrentOrgName } from "@/session";

const PERKS = {
  pro: ["No ads", "Unlimited items", "5 people", "Insights"],
  business: ["No ads", "Unlimited items", "25 people", "Insights"],
};
const PERIODS: { value: Period; label: string; short: string }[] = [
  { value: "month", label: "Monthly", short: "month" },
  { value: "year", label: "Yearly", short: "year" },
];

function dateOf(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
}

/** Google's plans and prices, for the owner inside the Android app. */
function Offers({ upgradeOnly, renews, onChanged }: { upgradeOnly: boolean; renews: boolean; onChanged: () => Promise<void> }) {
  const [offers, setOffers] = useState<Offer[] | null>(null);
  const [period, setPeriod] = useState<Period>("month");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    setError("");
    setOffers(null);
    try {
      const { loadOffers } = await import("@/native-store");
      const found = await loadOffers();
      setOffers(found);
      if (found.length === 0) setError("Google Play has no plans to show right now.");
    } catch {
      setOffers([]);
      setError("Couldn't reach Google Play. Check that you're signed in to the Play Store.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function run(name: string, task: () => Promise<string>) {
    if (busy) return;
    setBusy(name);
    try {
      const done = await task();
      if (done) {
        await onChanged();
        toast.success(done);
      }
    } catch (err: unknown) {
      toast.error("Your plan didn't change", { description: errorText(err, "Try again.") });
    } finally {
      setBusy("");
    }
  }

  const shown = (offers ?? []).filter((offer) => offer.period === period && !(upgradeOnly && offer.plan === "pro"));

  return (
    <section aria-label="Plans" className="flex flex-col gap-4">
      {offers === null ? (
        <Skeleton className="h-56 w-full rounded-3xl" />
      ) : error ? (
        <div role="alert" className="flex flex-col items-start gap-3 rounded-3xl border border-border bg-card px-5 py-4 text-sm">
          {error}
          <Button type="button" variant="outline" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          <div role="group" aria-label="Pay every" className="grid grid-cols-2 gap-1">
            {PERIODS.map(({ value, label }) => (
              <Button
                key={value}
                type="button"
                variant={period === value ? "secondary" : "ghost"}
                className="h-11"
                aria-pressed={period === value}
                onClick={() => setPeriod(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          {shown.map((offer) => {
            const name = PLAN_NAMES[offer.plan];
            const every = PERIODS.find(({ value }) => value === offer.period)?.short;
            return (
              <article key={offer.plan} className="flex flex-col gap-3 rounded-3xl border border-border bg-card px-5 py-4">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="font-heading text-lg font-semibold">{name}</h2>
                  <p className="text-sm">
                    <strong className="text-lg tabular-nums">{offer.price}</strong> a {every}
                  </p>
                </div>
                <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                  {PERKS[offer.plan].map((perk) => (
                    <li key={perk}>{perk}</li>
                  ))}
                </ul>
                <Button
                  type="button"
                  className="h-11"
                  disabled={busy !== ""}
                  onClick={() =>
                    void run(offer.plan, async () => {
                      const { subscribe } = await import("@/native-store");
                      return (await subscribe(getCurrentOrg(), offer, renews)) ? `You're on ${name}. Thank you!` : "";
                    })
                  }
                >
                  {busy === offer.plan ? "Opening Google Play…" : offer.trial ? `Start ${offer.trial} free trial` : `Get ${name}`}
                </Button>
                {offer.trial ? (
                  <p className="text-xs text-muted-foreground">
                    Free for the trial, then {offer.price} a {every} unless you cancel first.
                  </p>
                ) : null}
              </article>
            );
          })}
        </>
      )}
      <p className="text-xs text-muted-foreground">
        Paid through Google Play. Renews by itself until you cancel in Google Play.{" "}
        <a className={TEXT_LINK_CLASS} href="https://panindo.app/terms/" target="_blank" rel="noreferrer">
          Terms
        </a>{" "}
        ·{" "}
        <a className={TEXT_LINK_CLASS} href="https://panindo.app/privacy/" target="_blank" rel="noreferrer">
          Privacy
        </a>
      </p>
      <Button
        type="button"
        variant="outline"
        className="h-11"
        disabled={busy !== ""}
        onClick={() =>
          void run("restore", async () => {
            const { syncPurchases } = await import("@/native-store");
            if (await syncPurchases(getCurrentOrg())) return "Your plan is back";
            throw new Error("This Google account has no active plan for this store.");
          })
        }
      >
        {busy === "restore" ? "Checking…" : "Restore purchase"}
      </Button>
    </section>
  );
}

/** Only where the law asks for it, for example in Europe. */
function AdChoices() {
  const [needed, setNeeded] = useState(false);
  useEffect(() => {
    let active = true;
    void import("@/native-ads")
      .then(({ needsAdChoices }) => needsAdChoices())
      .then((value) => {
        if (active) setNeeded(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  if (!needed) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      className="h-11"
      onClick={() => {
        void import("@/native-ads")
          .then(({ openAdChoices }) => openAdChoices())
          .catch(() => toast.error("Couldn't open your ad choices. Try again."));
      }}
    >
      Ad privacy choices
    </Button>
  );
}

export function PlanScreen() {
  const { orgsReady, plan, isOwner, refreshOrgs } = useOrgShell();
  const { items } = useInventory();
  const native = isNativeApp();

  useEffect(() => {
    document.title = "Plan | Panindo";
  }, []);

  if (!orgsReady) return <Skeleton className="mx-auto h-48 w-full max-w-2xl rounded-3xl" />;
  if (!plan) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-6">
        <PageHeader title="Plan" />
        <p className="text-sm text-muted-foreground">Plans aren't available yet. Your store has no limits for now.</p>
      </div>
    );
  }
  const paid = plan.id !== "free";

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6">
      <PageHeader title="Plan" description={getCurrentOrgName()} />
      <section aria-labelledby="current-plan" className="flex flex-col gap-1 rounded-3xl border border-border bg-card px-5 py-4">
        <h2 id="current-plan" className="font-heading text-lg font-semibold">
          {PLAN_NAMES[plan.id]}
        </h2>
        <p className="text-sm">
          {plan.items === null
            ? `${plural(items.length, "item")}, no limit`
            : `${items.length} of ${plan.items} items`}{" "}
          · up to {plan.seats} people
        </p>
        <p className="text-sm text-muted-foreground">
          {paid && plan.expiresAt
            ? `${plan.renews ? "Renews" : "Ends"} on ${dateOf(plan.expiresAt)}.`
            : plan.paymentProblem
              ? "Google couldn't take the last payment, so your store is on Free. Fix it in Google Play to get your plan back."
              : "Free is paid for by a small ad on Today in the Android app."}
        </p>
      </section>
      {!isOwner ? (
        <p className="text-sm text-muted-foreground">Only the owner can change the plan.</p>
      ) : !native ? (
        <p className="text-sm text-muted-foreground">Plans are bought and changed in the Panindo Android app.</p>
      ) : (
        <>
          {plan.id === "business" || plan.paymentProblem ? null : (
            <Offers upgradeOnly={paid} renews={plan.renews === true} onChanged={refreshOrgs} />
          )}
          <Button
            type="button"
            variant="outline"
            className="h-11"
            onClick={() => {
              void import("@/native-store")
                .then(({ manageSubscription }) => manageSubscription())
                .catch(() => toast.error("Couldn't open Google Play."));
            }}
          >
            Change or cancel in Google Play
          </Button>
        </>
      )}
      {native && !paid ? <AdChoices /> : null}
    </div>
  );
}
