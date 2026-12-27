import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { deleteAccount, getMembers, getOrgs, transferOwner, type OrgRecord } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useOverlayHistory } from "@/hooks/use-overlay-history";
import { errorText } from "@/lib/errors";

type Member = { userID: string; role?: string };

const nameOf = (org: OrgRecord) => org.name || "Your store";
const isOwner = (org: OrgRecord) => org.role === "owner";
const hasStaff = (org: OrgRecord) => (org.memberCount ?? 1) > 1;

/** A store with staff outlives its owner's account, so someone else must own it first. */
function NewOwner({ org, onChanged }: { org: OrgRecord; onChanged: () => Promise<void> }) {
  const [people, setPeople] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const id = `new-owner-${org.orgID}`;

  useEffect(() => {
    let active = true;
    getMembers(org.orgID)
      .then((data) => {
        const members = Array.isArray(data.members) ? (data.members as Member[]) : [];
        if (active) setPeople(members.filter((member) => member.role !== "owner").map((member) => member.userID));
      })
      .catch((err: unknown) => {
        if (active) setError(errorText(err, "Couldn't load the team."));
      });
    return () => {
      active = false;
    };
  }, [org.orgID]);

  async function save() {
    if (!chosen) return;
    setSaving(true);
    setError("");
    try {
      await transferOwner(org.orgID, chosen);
      toast.success(`${chosen} now owns ${nameOf(org)}`);
      await onChanged();
    } catch (err: unknown) {
      setError(errorText(err, "Couldn't change the owner."));
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border p-4">
      <Label htmlFor={id}>New owner for {nameOf(org)}</Label>
      <div className="flex gap-2">
        <Select
          items={people.map((person) => ({ value: person, label: person }))}
          value={chosen}
          disabled={saving || people.length === 0}
          onValueChange={(next) => setChosen(typeof next === "string" ? next : null)}
        >
          <SelectTrigger id={id} className="min-w-0 flex-1">
            <SelectValue placeholder="Choose a person" />
          </SelectTrigger>
          <SelectContent>
            {people.map((person) => (
              <SelectItem key={person} value={person}>
                {person}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button type="button" variant="outline" disabled={!chosen || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Make owner"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

type DeleteAccountDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOwnerChanged: () => Promise<void>;
  onDeleted: () => void;
};

export function DeleteAccountDialog({ open, onOpenChange, onOwnerChanged, onDeleted }: DeleteAccountDialogProps) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Loaded on every open, and null until then: the list of what gets erased must never be a stale or failed one.
  const [stores, setStores] = useState<OrgRecord[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const orgs = stores ?? [];
  const toHandOver = orgs.filter((org) => isOwner(org) && hasStaff(org));
  const toErase = orgs.filter((org) => isOwner(org) && !hasStaff(org));
  const toLeave = orgs.filter((org) => !isOwner(org));

  const load = useCallback(async () => {
    setLoadError("");
    try {
      setStores((await getOrgs()).orgs ?? []);
    } catch (err: unknown) {
      setStores(null);
      setLoadError(errorText(err, "Couldn't load your stores."));
    }
  }, []);

  useEffect(() => {
    if (open) void load();
    else setStores(null);
  }, [open, load]);

  function change(next: boolean) {
    if (busy) return;
    setPassword("");
    setError("");
    onOpenChange(next);
  }
  useOverlayHistory(open, () => change(false));

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !password) return;
    setBusy(true);
    setError("");
    try {
      await deleteAccount(
        password,
        toErase.map((org) => org.orgID),
      );
      toast.success("Your account is deleted");
      onDeleted();
    } catch (err: unknown) {
      setError(errorText(err, "Couldn't delete the account. Try again."));
      setBusy(false);
      // Someone may have joined since this opened: show the right step.
      void load();
    }
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete your account?</DialogTitle>
          <DialogDescription>
            This can't be undone. To keep a copy of your stock, export it from Stock first.
          </DialogDescription>
        </DialogHeader>
        {loadError ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-destructive">
              {loadError}
            </p>
            <Button type="button" variant="outline" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : !stores ? (
          <Skeleton className="h-28 w-full" />
        ) : toHandOver.length > 0 ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm">Other people use your store. Choose who owns it before you go.</p>
            {toHandOver.some((org) => org.plan?.renews) ? (
              <p className="text-sm">
                <strong>Your subscription does not move to the new owner.</strong> Cancel it in Google Play, or Google keeps
                charging you.
              </p>
            ) : null}
            {toHandOver.map((org) => (
              <NewOwner
                key={org.orgID}
                org={org}
                onChanged={async () => {
                  await Promise.all([load(), onOwnerChanged()]);
                }}
              />
            ))}
          </div>
        ) : (
          <form id="delete-account-form" className="flex flex-col gap-4" onSubmit={(event) => void onSubmit(event)}>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
              <li>Your login and email address are deleted.</li>
              {toErase.map((org) => (
                <li key={org.orgID}>
                  <strong>{nameOf(org)}</strong> is deleted, with all its items and activity.
                </li>
              ))}
              {toErase.some((org) => org.plan?.renews) ? (
                <li>
                  <strong>Your subscription does not stop by itself.</strong> Cancel it in Google Play, or Google keeps
                  charging you.
                </li>
              ) : null}
              {toLeave.map((org) => (
                <li key={org.orgID}>
                  You leave <strong>{nameOf(org)}</strong>. Its stock and activity stay, without your email.
                  {org.plan?.renews ? " If you pay for its plan, cancel that in Google Play: this does not stop it." : null}
                </li>
              ))}
            </ul>
            <div className="flex flex-col gap-2">
              <Label htmlFor="delete-account-password">Your password</Label>
              <Input
                id="delete-account-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                disabled={busy}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "delete-account-error" : undefined}
                onChange={(event) => setPassword(event.target.value)}
              />
              {error ? (
                <p id="delete-account-error" role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
          </form>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={() => change(false)}>
            Cancel
          </Button>
          {stores && toHandOver.length === 0 ? (
            <Button type="submit" form="delete-account-form" variant="destructive" disabled={busy || !password}>
              {busy ? "Deleting…" : "Delete account"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
