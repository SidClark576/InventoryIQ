export type Role = 'viewer' | 'editor' | 'admin' | 'owner';

export const SESSION_KEYS = {
  sessionToken: 'sessionToken',
  userEmail: 'userEmail',
  currentOrg: 'currentOrg',
  currentOrgName: 'currentOrgName',
  currentRole: 'currentRole',
  currentCurrency: 'currentCurrency',
  editItem: 'iq_editItem',
  localLogout: 'iq_local_logout',
  inviteToken: 'iq_inviteToken',
} as const;

/** What the Android app keeps after it closes. Invite, edit and preview keys stay per launch. */
const SAVED_KEYS = [
  SESSION_KEYS.sessionToken,
  SESSION_KEYS.userEmail,
  SESSION_KEYS.currentOrg,
  SESSION_KEYS.currentOrgName,
  SESSION_KEYS.currentRole,
  SESSION_KEYS.currentCurrency,
];

let changed: () => void = () => {};

export function onSessionChange(listener: () => void): void {
  changed = listener;
}

/** The saved keys as JSON, or null when signed out. */
export function readSession(): string | null {
  if (!getSessionToken()) return null;
  return JSON.stringify(Object.fromEntries(SAVED_KEYS.map((key) => [key, sessionStorage.getItem(key) ?? ''])));
}

export function restoreSession(json: string): void {
  const saved = JSON.parse(json) as Record<string, unknown>;
  for (const key of SAVED_KEYS) {
    const value = saved[key];
    if (typeof value === 'string' && value) sessionStorage.setItem(key, value);
  }
}

function put(key: string, value: string): void {
  sessionStorage.setItem(key, value);
  changed();
}

export function getSessionToken(): string {
  return sessionStorage.getItem(SESSION_KEYS.sessionToken) || '';
}

export function setSessionToken(token: string): void {
  put(SESSION_KEYS.sessionToken, token);
}

export function getUserEmail(): string {
  return sessionStorage.getItem(SESSION_KEYS.userEmail) || '';
}

export function setUserEmail(email: string): void {
  put(SESSION_KEYS.userEmail, email);
}

export function getCurrentOrg(): string {
  return sessionStorage.getItem(SESSION_KEYS.currentOrg) || '';
}

export function setCurrentOrg(orgID: string): void {
  put(SESSION_KEYS.currentOrg, orgID);
}

export function getCurrentOrgName(): string {
  return sessionStorage.getItem(SESSION_KEYS.currentOrgName) || '';
}

export function setCurrentOrgName(name: string): void {
  put(SESSION_KEYS.currentOrgName, name);
}

export function getCurrentRole(): string {
  return sessionStorage.getItem(SESSION_KEYS.currentRole) || '';
}

export function setCurrentRole(role: string): void {
  put(SESSION_KEYS.currentRole, role);
}

export function getCurrentCurrency(): string {
  return sessionStorage.getItem(SESSION_KEYS.currentCurrency) || '';
}

export function setCurrentCurrency(currency: string): void {
  put(SESSION_KEYS.currentCurrency, currency);
}

export function getEditItem(): string | null {
  return sessionStorage.getItem(SESSION_KEYS.editItem);
}

export function setEditItem(json: string): void {
  sessionStorage.setItem(SESSION_KEYS.editItem, json);
}

export function clearEditItem(): void {
  sessionStorage.removeItem(SESSION_KEYS.editItem);
}

export function getLocalLogout(): string | null {
  return sessionStorage.getItem(SESSION_KEYS.localLogout);
}

export function setLocalLogout(): void {
  sessionStorage.setItem(SESSION_KEYS.localLogout, '1');
}

export function getInviteToken(): string | null {
  return sessionStorage.getItem(SESSION_KEYS.inviteToken);
}

export function setInviteToken(token: string): void {
  sessionStorage.setItem(SESSION_KEYS.inviteToken, token);
}

export function clearInviteToken(): void {
  sessionStorage.removeItem(SESSION_KEYS.inviteToken);
}

export function clearSession(): void {
  sessionStorage.clear();
  changed();
}
