import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
    DynamoDBDocumentClient,
    PutCommand,
    GetCommand,
    DeleteCommand,
    UpdateCommand,
    QueryCommand,
    TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import crypto from "crypto";

let Sentry = {
  init() {},
  wrapHandler(fn) { return fn; },
  captureException() {},
};
try {
  Sentry = await import("@sentry/aws-serverless");
} catch {
  console.warn("Sentry package not bundled; continuing without it");
}

if (process.env.SENTRY_DSN && typeof Sentry.init === "function") {
  Sentry.init({ dsn: process.env.SENTRY_DSN, tracesSampleRate: 1.0 });
}

// ── Inline Metric helper ──────────────────────────────────
// Prints a single structured JSON log.
// Stripped of CloudWatch EMF envelope to save costs on custom metrics.
function emitAuthMetric(metricName, path, email) {
    const userHash = email
        ? crypto.createHash('sha256').update(email).digest('hex').slice(0, 12)
        : undefined;
    const record = {
        level: "INFO",
        function: "Authentication",
        [metricName]: 1,
        path,
        ...(userHash ? { userID_hash: userHash } : {})
    };
    console.log(JSON.stringify(record));
}

const client = new DynamoDBClient({});
const docClient = DynamoDBDocumentClient.from(client);
const sesClient = new SESClient({});

const USERS_TABLE          = process.env.USERS_TABLE           || "Users";
const SESSIONS_TABLE       = process.env.SESSIONS_TABLE        || "Sessions";
const AUTH_ATTEMPTS_TABLE  = process.env.AUTH_ATTEMPTS_TABLE   || "AuthAttempts";
const PASSWORD_RESETS_TABLE = process.env.PASSWORD_RESETS_TABLE || "PasswordResets";
const SES_SENDER           = process.env.SES_SENDER            || "";  // verified SES sender email
const APP_URL              = process.env.APP_URL               || "https://app.panindo.app";
const REPLY_TO             = "support@panindo.app";
const ORGS_TABLE           = process.env.ORGS_TABLE            || "Organizations";
const MEMBERS_TABLE        = process.env.MEMBERS_TABLE         || "OrgMembers";

// Lifetimes
const SESSION_TTL_SECONDS = 8 * 60 * 60;   // 8 h
const LOCKOUT_SECONDS     = 15 * 60;        // 15 min rate-limit window
const RESET_TTL_SECONDS   = 60 * 60;        // 1 h password-reset link
const MAX_FAILURES        = 5;              // max failed logins before 429

// Password must have lowercase, uppercase, digit, min 8 chars
const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

const _CORS_ORIGIN = process.env.CORS_ORIGIN || 'https://app.panindo.app,https://development.panindo-app.pages.dev,https://theinventoryiq.netlify.app,http://localhost:8000,http://127.0.0.1:8000,http://localhost:5500,capacitor://localhost,https://localhost';
const _CORS_ORIGINS = _CORS_ORIGIN !== '*'
    ? new Set(_CORS_ORIGIN.split(',').map(o => o.trim()).filter(Boolean))
    : null;

function _corsHeaders(requestOrigin = '') {
    const base = {
        "Access-Control-Allow-Headers": "Content-Type,x-api-key,X-Session-Token",
        "Access-Control-Allow-Methods": "OPTIONS,POST",
        "Content-Type": "application/json"
    };
    if (_CORS_ORIGINS === null) {
        base["Access-Control-Allow-Origin"] = '*';
    } else if (requestOrigin && _CORS_ORIGINS.has(requestOrigin)) {
        base["Access-Control-Allow-Origin"] = requestOrigin;
        base["Vary"] = "Origin";
    }
    return base;
}

// JWT secret (must match Proxy): SSM SecureString JWT_SECRET_PARAM, read once per cold start; the JWT_SECRET env
// var when the param is unset or the read fails. client-ssm ships in the Lambda Node runtime (no npm dependency).
let JWT_SECRET = process.env.JWT_SECRET || '';
if (process.env.JWT_SECRET_PARAM) {
    try {
        const { SSMClient, GetParameterCommand } = await import("@aws-sdk/client-ssm");
        const out = await new SSMClient({}).send(
            new GetParameterCommand({ Name: process.env.JWT_SECRET_PARAM, WithDecryption: true }));
        JWT_SECRET = out.Parameter?.Value || JWT_SECRET;
    } catch (err) {
        console.error('JWT_SECRET_PARAM read failed; using the JWT_SECRET env var:', err?.name);
    }
}
if (!JWT_SECRET) {
    console.error('FATAL: JWT_SECRET environment variable is not set');
}

function _base64url(buf) {
    return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function _signJWT(sub, exp) {
    const h = _base64url(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const p = _base64url(Buffer.from(JSON.stringify({ sub, exp, iat: Math.floor(Date.now() / 1000) })));
    const msg = `${h}.${p}`;
    const sig = _base64url(crypto.createHmac('sha256', JWT_SECRET).update(msg).digest());
    return `${msg}.${sig}`;
}

const hashPassword = (password, salt) => {
    return crypto.scryptSync(password, salt, 64).toString("hex");
};

// ── Rate-limit helpers ────────────────────────────────────────

async function _isRateLimited(email) {
    const key = email.toLowerCase();
    const resp = await docClient.send(new GetCommand({
        TableName: AUTH_ATTEMPTS_TABLE,
        Key: { email: key }
    }));
    const item = resp.Item;
    if (!item) return false;
    const nowEpoch = Math.floor(Date.now() / 1000);
    // If the TTL window already expired (DynamoDB cleanup lag), treat as clear
    if (item.ttl && item.ttl < nowEpoch) return false;
    return (item.failCount || 0) >= MAX_FAILURES;
}

async function _recordFailedAttempt(email) {
    const key = email.toLowerCase();
    const ttl = Math.floor(Date.now() / 1000) + LOCKOUT_SECONDS;
    await docClient.send(new UpdateCommand({
        TableName: AUTH_ATTEMPTS_TABLE,
        Key: { email: key },
        // Increment counter; set TTL only on first failure (if_not_exists)
        UpdateExpression: 'ADD failCount :one SET #ttl = if_not_exists(#ttl, :ttl)',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':ttl': ttl }
    }));
}

async function _clearAttempts(email) {
    await docClient.send(new DeleteCommand({
        TableName: AUTH_ATTEMPTS_TABLE,
        Key: { email: email.toLowerCase() }
    }));
}

export const handler = Sentry.wrapHandler(async (event) => {
    // Outside try so the catch below can still answer with CORS headers.
    const requestOrigin = (event.headers && (event.headers['Origin'] || event.headers['origin'])) || '';
    const headers = _corsHeaders(requestOrigin);
    try {

        if (event.httpMethod === "OPTIONS") {
            return { statusCode: 200, headers, body: JSON.stringify({}) };
        }

        const body = event.body ? JSON.parse(event.body) : {};
        const path = event.path || event.rawPath || "";

        // ── REGISTER ──────────────────────────────────────────
        if (path.endsWith("/register")) {
            const { email, password } = body;

            if (await _isRateLimited(email)) {
                return { statusCode: 429, headers: { ...headers, 'Retry-After': String(LOCKOUT_SECONDS) }, body: JSON.stringify({ message: "Too many attempts. Please wait 15 minutes." }) };
            }

            if (!email || !password) {
                return {
                    statusCode: 400,
                    headers,
                    body: JSON.stringify({ message: "Email and password are required." })
                };
            }

            // Enforce password complexity: min 8 chars, uppercase, lowercase, digit
            if (!PASSWORD_REGEX.test(password)) {
                return {
                    statusCode: 400,
                    headers,
                    body: JSON.stringify({
                        message: "Password must be at least 8 characters and include uppercase, lowercase, and a number."
                    })
                };
            }

            const salt = crypto.randomBytes(16).toString("hex");
            const hashedPassword = hashPassword(password, salt);
            const emailKey = email.toLowerCase();
            const now = new Date().toISOString();
            const orgId = crypto.randomUUID();

            const userItem = {
                Email: emailKey,
                passwordHash: hashedPassword,
                salt: salt,
                createdAt: now
            };
            try {
                await docClient.send(new TransactWriteCommand({
                    TransactItems: [
                        {
                            Put: {
                                TableName: USERS_TABLE,
                                ConditionExpression: "attribute_not_exists(Email)",
                                Item: userItem
                            }
                        },
                        {
                            Put: {
                                TableName: ORGS_TABLE,
                                Item: {
                                    orgID: orgId,
                                    name: "My Inventory",
                                    ownerUserID: emailKey,
                                    memberCount: 1,
                                    seatCount: 1,
                                    createdAt: now,
                                    updatedAt: now
                                }
                            }
                        },
                        {
                            Put: {
                                TableName: MEMBERS_TABLE,
                                Item: {
                                    orgID: orgId,
                                    userID: emailKey,
                                    role: "owner",
                                    status: "active",
                                    joinedAt: now
                                }
                            }
                        }
                    ]
                }));
            } catch (orgErr) {
                // Org tables are not live yet — still create the user so signup works.
                Sentry.captureException(orgErr);
                await docClient.send(new PutCommand({
                    TableName: USERS_TABLE,
                    ConditionExpression: "attribute_not_exists(Email)",
                    Item: userItem
                }));
            }

            // No SNS subscription here: the alert topic is shared by all users with no
            // filter policy, so a subscriber would receive every user's stock alerts.
            // Per-user alert delivery replaces it (docs/PRD-mobile-app-launch.md R10).

            return {
                statusCode: 200,
                headers,
                body: JSON.stringify({
                    message: "User registered successfully!"
                })
            };
        }

        // ── LOGIN ─────────────────────────────────────────────
        if (path.endsWith("/login")) {
            const { email, password } = body;

            if (!email || !password) {
                return {
                    statusCode: 400,
                    headers,
                    body: JSON.stringify({ message: "Email and password are required." })
                };
            }

            // Rate limit: reject if >= 5 failures in last 15 min
            if (await _isRateLimited(email)) {
                emitAuthMetric("iq.auth.rate_limited", path, email);
                return {
                    statusCode: 429,
                    headers: { ...headers, 'Retry-After': String(LOCKOUT_SECONDS) },
                    body: JSON.stringify({ message: "Too many failed attempts. Please wait 15 minutes before trying again." })
                };
            }

            const result = await docClient.send(new GetCommand({
                TableName: USERS_TABLE,
                Key: { Email: email.toLowerCase() }
            }));

            const user = result.Item;

            if (!user) {
                await _recordFailedAttempt(email);
                emitAuthMetric("iq.auth.login_fail", path, email);
                return {
                    statusCode: 401,
                    headers,
                    body: JSON.stringify({ message: "Invalid email or password." })
                };
            }

            const isValid = crypto.timingSafeEqual(
                Buffer.from(hashPassword(password, user.salt)),
                Buffer.from(user.passwordHash)
            );

            if (!isValid) {
                await _recordFailedAttempt(email);
                emitAuthMetric("iq.auth.login_fail", path, email);
                return {
                    statusCode: 401,
                    headers,
                    body: JSON.stringify({ message: "Invalid email or password." })
                };
            }

            // Successful login: clear any prior failed attempts
            await _clearAttempts(email);

            const nowEpoch = Math.floor(Date.now() / 1000);
            const expiresAt = nowEpoch + SESSION_TTL_SECONDS;

            // Sign a JWT — stateless, no DB lookup needed for validation
            const sessionToken = _signJWT(email.toLowerCase(), expiresAt);

            // Keep Sessions entry for audit trail and logout cleanup
            await docClient.send(new PutCommand({
                TableName: SESSIONS_TABLE,
                Item: {
                    sessionToken,
                    userID: email.toLowerCase(),
                    createdAt: new Date().toISOString(),
                    expiresAt,
                    userAgent: (event.headers && (event.headers['User-Agent'] || event.headers['user-agent'] || '')).slice(0, 200)
                }
            }));

            emitAuthMetric("iq.auth.login_success", path, email);
            return {
                statusCode: 200,
                headers,
                body: JSON.stringify({
                    message: "Login successful!",
                    token: sessionToken,
                    email: user.Email,
                    expiresAt: new Date(expiresAt * 1000).toISOString() // C2: ISO out; Sessions row keeps epoch
                })
            };
        }

        // ── LOGOUT ────────────────────────────────────────────
        if (path.endsWith("/logout")) {
            // Read token from header; idempotent — no 404 if already gone
            const reqHeaders = event.headers || {};
            const token = reqHeaders['X-Session-Token'] || reqHeaders['x-session-token'] || '';
            if (token) {
                await docClient.send(new DeleteCommand({
                    TableName: SESSIONS_TABLE,
                    Key: { sessionToken: token }
                }));
            }
            return {
                statusCode: 200,
                headers,
                body: JSON.stringify({ message: "Logged out." })
            };
        }

        // ── FORGOT PASSWORD ───────────────────────────────────
        if (path.endsWith("/forgot-password")) {
            const { email } = body;
            if (!email) {
                return { statusCode: 400, headers, body: JSON.stringify({ message: "Email required." }) };
            }

            if (await _isRateLimited(email)) {
                return { statusCode: 429, headers: { ...headers, 'Retry-After': String(LOCKOUT_SECONDS) }, body: JSON.stringify({ message: "Too many attempts. Please wait 15 minutes." }) };
            }

            // Check user exists — but always return 200 to prevent email enumeration
            const userResp = await docClient.send(new GetCommand({
                TableName: USERS_TABLE,
                Key: { Email: email.toLowerCase() }
            }));

            if (userResp.Item && SES_SENDER && APP_URL) {
                try {
                    const resetToken = crypto.randomUUID();
                    const nowEpoch = Math.floor(Date.now() / 1000);
                    await docClient.send(new PutCommand({
                        TableName: PASSWORD_RESETS_TABLE,
                        Item: {
                            resetToken,
                            userID: email.toLowerCase(),
                            createdAt: new Date().toISOString(),
                            expiresAt: nowEpoch + RESET_TTL_SECONDS
                        }
                    }));
                    const baseUrl = APP_URL.replace(/\/$/, '');
                    await sesClient.send(new SendEmailCommand({
                        Source: SES_SENDER,
                        ReplyToAddresses: [REPLY_TO],
                        Destination: { ToAddresses: [email] },
                        Message: {
                            Subject: { Data: 'Panindo — Password Reset' },
                            Body: {
                                Text: {
                                    Data: [
                                        `You requested a password reset for your Panindo account.`,
                                        ``,
                                        `Reset link (valid 1 hour):`,
                                        `${baseUrl}/reset-password.html?token=${resetToken}`,
                                        ``,
                                        `If you did not request this, ignore this email — your password has not changed.`
                                    ].join('\n')
                                }
                            }
                        }
                    }));
                } catch (e) {
                    console.error("forgot-password send failed:", e);
                    // swallow — always return 200 to prevent email enumeration
                }
            }

            return {
                statusCode: 200,
                headers,
                body: JSON.stringify({ message: "If that email is registered, a reset link has been sent." })
            };
        }

        // ── RESET PASSWORD ────────────────────────────────────
        if (path.endsWith("/reset-password")) {
            const { token, newPassword } = body;
            if (!token || !newPassword) {
                return { statusCode: 400, headers, body: JSON.stringify({ message: "token and newPassword required." }) };
            }
            if (!PASSWORD_REGEX.test(newPassword)) {
                return {
                    statusCode: 400,
                    headers,
                    body: JSON.stringify({ message: "Password must be at least 8 characters and include uppercase, lowercase, and a number." })
                };
            }

            // Verify reset token
            const resetResp = await docClient.send(new GetCommand({
                TableName: PASSWORD_RESETS_TABLE,
                Key: { resetToken: token }
            }));
            const resetItem = resetResp.Item;
            if (!resetItem) {
                return { statusCode: 400, headers, body: JSON.stringify({ message: "Invalid or expired reset link." }) };
            }
            const nowEpoch = Math.floor(Date.now() / 1000);
            if (resetItem.expiresAt < nowEpoch) {
                return { statusCode: 400, headers, body: JSON.stringify({ message: "Reset link has expired. Please request a new one." }) };
            }

            const userEmail = resetItem.userID.toLowerCase();

            // Update password
            const newSalt = crypto.randomBytes(16).toString("hex");
            const newHash = hashPassword(newPassword, newSalt);
            try {
                await docClient.send(new UpdateCommand({
                    TableName: USERS_TABLE,
                    Key: { Email: userEmail },
                    // Without this, a link used after the account is deleted would create the login again.
                    ConditionExpression: 'attribute_exists(Email)',
                    UpdateExpression: 'SET passwordHash = :h, salt = :s, updatedAt = :u',
                    ExpressionAttributeValues: {
                        ':h': newHash,
                        ':s': newSalt,
                        ':u': new Date().toISOString()
                    }
                }));
            } catch (err) {
                if (err.name !== 'ConditionalCheckFailedException') throw err;
                return { statusCode: 400, headers, body: JSON.stringify({ message: "Invalid or expired reset link." }) };
            }

            // Delete the used reset token
            await docClient.send(new DeleteCommand({
                TableName: PASSWORD_RESETS_TABLE,
                Key: { resetToken: token }
            }));

            // Invalidate all active sessions for this user (force re-login everywhere)
            let lastKey;
            do {
                const sessionsResp = await docClient.send(new QueryCommand({
                    TableName: SESSIONS_TABLE,
                    IndexName: 'userID-index',
                    KeyConditionExpression: 'userID = :uid',
                    ExpressionAttributeValues: { ':uid': userEmail },
                    ProjectionExpression: 'sessionToken',
                    ExclusiveStartKey: lastKey
                }));
                for (const s of (sessionsResp.Items || [])) {
                    await docClient.send(new DeleteCommand({
                        TableName: SESSIONS_TABLE,
                        Key: { sessionToken: s.sessionToken }
                    }));
                }
                lastKey = sessionsResp.LastEvaluatedKey;
            } while (lastKey);

            // Clear any rate-limit lockout for this email
            await _clearAttempts(userEmail);

            return {
                statusCode: 200,
                headers,
                body: JSON.stringify({ message: "Password reset successfully. Please log in with your new password." })
            };
        }

        // ── NOT FOUND ─────────────────────────────────────────
        return {
            statusCode: 404,
            headers,
            body: JSON.stringify({ message: "Endpoint not found." })
        };

    } catch (error) {
        console.error("Auth Error:", { name: error.name, message: error.message });

        if (error.name === "ConditionalCheckFailedException") {
            return {
                statusCode: 409,
                headers,
                body: JSON.stringify({ message: "An account with this email already exists." })
            };
        }

        const requestId = event.headers?.['x-request-id'] || event.headers?.['X-Request-Id'] || event.requestContext?.requestId;
        Sentry.captureException(error, { tags: { requestId, path: event.path || event.rawPath || "" } });
        return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ message: "Internal Server Error" })
        };
    }
});