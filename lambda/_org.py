"""Shared org/membership/RBAC helpers. Imported by Proxy + org Lambdas + data handlers.

Tenant model: orgID is the data boundary; userID (email) is the actor.
Role authz is looked up live (never trusted from client/JWT) so removal is instant.
"""
import os
import time
import boto3
from botocore.exceptions import ClientError
from boto3.dynamodb.conditions import Attr, Key
import _logging

ORGS_TABLE    = os.environ.get('ORGS_TABLE',    'Organizations')
MEMBERS_TABLE = os.environ.get('MEMBERS_TABLE', 'OrgMembers')
INVITES_TABLE = os.environ.get('INVITES_TABLE', 'OrgInvites')
USERS_TABLE   = os.environ.get('USERS_TABLE',   'Users')

# Plan limits (docs/PRD-mobile-app-launch.md R4). None = no limit.
PLANS = {'free': {'items': 100, 'seats': 2}, 'pro': {'items': None, 'seats': 5}, 'business': {'items': None, 'seats': 25}}
# Off until people can buy a plan: every store then has Pro's limits and the client shows no plan and no ads.
PLANS_ON = os.environ.get('PLANS_ON') == '1'
# Billing.mjs refreshes expiry dates once a day, so a renewed plan may look expired until its next run.
PLAN_SLACK_SECONDS = 2 * 86400

# Higher number = more privilege. Role check is `rank(have) >= rank(need)`.
ROLE_RANK = {'viewer': 1, 'editor': 2, 'admin': 3, 'owner': 4}

_ddb = boto3.resource('dynamodb')
_orgs    = _ddb.Table(ORGS_TABLE)
_members = _ddb.Table(MEMBERS_TABLE)
_invites = _ddb.Table(INVITES_TABLE)
_users   = _ddb.Table(USERS_TABLE)


def normalize_email(email):
    return (email or '').strip().lower()


def header(headers, name):
    """Case-insensitive header read (API Gateway lowercases; clients may not)."""
    headers = headers or {}
    return (headers.get(name) or headers.get(name.title()) or
            headers.get(name.upper()) or '').strip()


def user_exists(user_id):
    """False once the account is deleted: its token stays validly signed until it expires."""
    return 'Item' in _users.get_item(Key={'Email': user_id}, ProjectionExpression='Email', ConsistentRead=True)


def get_membership(org_id, user_id):
    """Active membership item or None. Single GetItem — the instant-revoke read."""
    if not org_id or not user_id:
        return None
    try:
        item = _members.get_item(Key={'orgID': org_id, 'userID': user_id}).get('Item')
    except ClientError as e:
        if e.response['Error']['Code'] == 'ResourceNotFoundException':
            return None
        raise
    if not item or item.get('status') != 'active':
        return None
    return item


def has_role(role, minimum):
    return ROLE_RANK.get(role, 0) >= ROLE_RANK.get(minimum, 99)


def require_member(headers, minimum=None):
    """Validate proxy-injected identity. Returns (ctx, error_response).

    ctx keys: user_id, org_id, role, legacy.
    `legacy=True` when org tables are not provisioned or no workspace is selected
    — handlers must fall back to userID-scoped reads so current prod keeps working.
    """
    user_id = normalize_email(header(headers, 'x-iq-user'))
    org_id = header(headers, 'x-iq-org')
    if not user_id:
        return None, _logging.response(401, {'error': 'Unauthorized'})

    # Fail closed (PRD A6): get_membership returns None for a missing OrgMembers table → 403
    membership = get_membership(org_id, user_id)
    if org_id and not membership:
        return None, _logging.response(403, {'error': 'Not a member of this organization'})

    if not org_id:
        return {'user_id': user_id, 'org_id': '', 'role': 'owner', 'legacy': True}, None

    role = membership.get('role')
    if minimum and not has_role(role, minimum):
        return None, _logging.response(403, {'error': f'Requires {minimum} role'})
    return {'user_id': user_id, 'org_id': org_id, 'role': role, 'legacy': False}, None


def plan_of(org):
    """'free', 'pro' or 'business' for an Organizations row. A paid plan needs a date that has not passed."""
    if not PLANS_ON:
        return 'pro'
    paid = org.get('plan') in PLANS and int(org.get('planExpiresAt', 0)) + PLAN_SLACK_SECONDS > time.time()
    return org['plan'] if paid else 'free'


def plan_view(org):
    """What the client needs to know about a store's plan."""
    name = plan_of(org)
    view = {'id': name, **PLANS[name]}
    if name != 'free':
        view.update(expiresAt=int(org['planExpiresAt']), renews=bool(org.get('planRenews')))
    elif org.get('planToken'):
        view['paymentProblem'] = True  # Google holds the subscription until its payment is fixed
    return view


def over_item_limit(table, org_id, adding=1):
    """An error response when `adding` more items would pass the store's plan limit, else None."""
    if not PLANS_ON:
        return None
    if not org_id:  # items saved outside a store would never count toward its limit
        return _logging.response(400, {'error': 'Choose a store first.'})
    limit = PLANS[plan_of(_orgs.get_item(Key={'orgID': org_id}).get('Item') or {})]['items']
    if limit is None:
        return None
    # shortcut: counted, not reserved, so adds running at the same moment can pass the limit together; use a counter if that matters
    kwargs = {'IndexName': 'orgID-index', 'KeyConditionExpression': Key('orgID').eq(org_id), 'Select': 'COUNT',
              'FilterExpression': Attr('deletedAt').not_exists()}
    count = 0
    while True:
        page = table.query(**kwargs)
        count += page['Count']
        if count + adding > limit:
            return _logging.response(402, {'error': f'The Free plan holds {limit} items. The owner can upgrade under '
                                                    'Plan in the Panindo Android app.', 'code': 'plan_limit'})
        if 'LastEvaluatedKey' not in page:
            return None
        kwargs['ExclusiveStartKey'] = page['LastEvaluatedKey']


def item_in_scope(item, org_id, user_id):
    """Org-scoped when orgID is stamped; otherwise only the creating user."""
    if not item:
        return False
    if item.get('orgID'):
        return bool(org_id) and item['orgID'] == org_id
    return bool(user_id) and item.get('userID') == user_id


def query_gsi(table, index, key_name, key_value, filter_expr=None):
    kwargs = {
        'IndexName': index,
        'KeyConditionExpression': Key(key_name).eq(key_value),
    }
    if filter_expr is not None:
        kwargs['FilterExpression'] = filter_expr
    result = table.query(**kwargs)
    items = result.get('Items', [])
    while 'LastEvaluatedKey' in result:
        kwargs['ExclusiveStartKey'] = result['LastEvaluatedKey']
        result = table.query(**kwargs)
        items.extend(result.get('Items', []))
    return items


def list_scoped_items(table, org_id, user_id, filter_expr=None):
    """Prefer orgID-index; fall back to userID-index (legacy / missing GSI)."""
    if org_id:
        try:
            return query_gsi(table, 'orgID-index', 'orgID', org_id, filter_expr)
        except ClientError:
            pass
    if not user_id:
        return []
    return query_gsi(table, 'userID-index', 'userID', user_id, filter_expr)


def list_user_orgs(user_id):
    """Orgs the user is an active member of (for the switcher). Uses userID-index GSI + one BatchGetItem per 100 orgs."""
    res = _members.query(IndexName='userID-index',
                         KeyConditionExpression=Key('userID').eq(user_id))
    rows = [m for m in res.get('Items', []) if m.get('status') == 'active']
    orgs = _batch_get_orgs([m['orgID'] for m in rows])
    return [{'orgID': org['orgID'], 'name': org.get('name', ''),
             'role': m.get('role'), 'memberCount': int(org.get('memberCount', 1)),
             **({'plan': plan_view(org)} if PLANS_ON else {})}
            for m in rows if (org := orgs.get(m['orgID'])) and not org.get('deletedAt')]


def _batch_get_orgs(org_ids):
    """orgID -> Organizations row, BatchGetItem's 100-key limit per request."""
    found = {}
    for i in range(0, len(org_ids), 100):
        req = {ORGS_TABLE: {'Keys': [{'orgID': o} for o in org_ids[i:i + 100]]}}
        while req:  # ponytail: retries UnprocessedKeys at once; add backoff if throttling shows up
            res = _ddb.batch_get_item(RequestItems=req)
            found.update((o['orgID'], o) for o in res.get('Responses', {}).get(ORGS_TABLE, []))
            req = res.get('UnprocessedKeys')
    return found
