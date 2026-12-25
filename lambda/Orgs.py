"""Org CRUD + switch + ownership transfer.

Routes (behind Proxy, which injects x-iq-user):
  GET    /orgs                       -> list current user's orgs (switcher)
  POST   /orgs/{id}/switch           -> validate the user may select this org
  PUT    /orgs/{id}                  -> update store fields (owner only; PATCH too, but CORS has no PATCH)
  POST   /orgs/{id}/transfer-owner   -> transfer ownership (owner only)
  DELETE /orgs/{id}                  -> delete a solo org (owner only)
  POST   /account/delete             -> delete the signed-in user's account (password required)
"""
import hashlib
import hmac
import json
import os
import re
import time as _time
from datetime import datetime, timezone
import boto3
from boto3.dynamodb.conditions import Key
import _logging
import _org

FUNCTION_NAME = 'Orgs'
response = _logging.response
STORE_FIELDS = ('name', 'storeType', 'country', 'currency', 'onboardedAt')
STORE_TYPES = {'sari-sari', 'grocery', 'pharmacy', 'hardware', 'other'}

# Shared with Authentication.mjs, so guesses here and at login count toward the same lockout.
AUTH_ATTEMPTS_TABLE = os.environ.get('AUTH_ATTEMPTS_TABLE', 'AuthAttempts')
MAX_FAILURES, LOCKOUT_SECONDS = 5, 15 * 60

_client = boto3.client('dynamodb')
_attempts = boto3.resource('dynamodb').Table(AUTH_ATTEMPTS_TABLE)


def lambda_handler(event, context):
    t0 = _time.time()
    res = _handle(event)
    _logging.log_json(event=event, function=FUNCTION_NAME,
                      latency_ms=(_time.time() - t0) * 1000,
                      status=res.get('statusCode'),
                      is_error=res.get('statusCode', 200) >= 500)
    return res


def _handle(event):
    method = event.get('httpMethod', 'GET')
    if method == 'OPTIONS':
        return response(200, {})

    headers = event.get('headers') or {}
    user_id = _org.normalize_email(_org.header(headers, 'x-iq-user'))
    if not user_id:
        return response(401, {'error': 'Unauthorized'})

    path = (event.get('path') or event.get('resource') or '')
    pp = event.get('pathParameters') or {}
    org_id = pp.get('id') or pp.get('orgID')

    try:
        if path.endswith('/account/delete'):
            return _delete_account(event, user_id)

        if method == 'GET' and not org_id:
            return response(200, {'orgs': _org.list_user_orgs(user_id)})

        if not org_id:
            return response(400, {'error': 'Missing org id'})

        membership = _org.get_membership(org_id, user_id)
        if not membership:
            return response(403, {'error': 'Not a member of this organization'})
        role = membership.get('role')

        if path.endswith('/switch'):
            org = _org._orgs.get_item(Key={'orgID': org_id}).get('Item')
            if not org or org.get('deletedAt'):
                return response(404, {'error': 'Organization not found'})
            return response(200, {'orgID': org_id, 'role': role, 'name': org.get('name', ''),
                                  **{k: org[k] for k in STORE_FIELDS[1:] if org.get(k)}})

        if path.endswith('/transfer-owner'):
            return _transfer(event, org_id, user_id, role)

        if method in ('PUT', 'PATCH'):
            return _update(event, org_id, role)

        if method == 'DELETE':
            return _delete(org_id, role)

        return response(400, {'error': 'Unsupported operation'})
    except Exception as e:
        _logging.capture_error(e, function=FUNCTION_NAME)
        return response(500, {'error': 'Internal Server Error'})


def _store_body(event):
    """Validated {name, storeType?, country?, currency?}: (fields, None) or (None, 400 response)."""
    body, err = _logging.json_body(event)
    if err:
        return None, err
    fields = {k: str(body[k]).strip() for k in STORE_FIELDS[:4] if body.get(k) is not None}
    name, store_type = fields.get('name', ''), fields.get('storeType')
    if not name or len(name) > 80:
        return None, response(400, {'error': 'name is required (80 characters max)'})
    if store_type is not None and store_type not in STORE_TYPES:
        return None, response(400, {'error': 'storeType is not valid'})
    if not re.fullmatch(r'[A-Z]{2}', fields.get('country', 'PH')):
        return None, response(400, {'error': 'country must be a 2-letter code'})
    if not re.fullmatch(r'[A-Z]{3}', fields.get('currency', 'PHP')):
        return None, response(400, {'error': 'currency must be a 3-letter code'})
    return fields, None


def _update(event, org_id, role):
    if role != 'owner':
        return response(403, {'error': 'Only the owner can change the store details'})
    fields, err = _store_body(event)
    if err:
        return err
    names = {f'#{k}': k for k in fields}
    values = {f':{k}': v for k, v in fields.items()}
    values.update({':u': datetime.now(timezone.utc).isoformat()})
    sets = [f'#{k} = :{k}' for k in fields] + ['updatedAt = :u', 'onboardedAt = if_not_exists(onboardedAt, :u)']
    try:
        org = _org._orgs.update_item(
            Key={'orgID': org_id}, UpdateExpression='SET ' + ', '.join(sets),
            ExpressionAttributeNames=names, ExpressionAttributeValues=values,
            ConditionExpression='attribute_exists(orgID) AND attribute_not_exists(deletedAt)',
            ReturnValues='ALL_NEW')['Attributes']
    except _org._orgs.meta.client.exceptions.ConditionalCheckFailedException:
        return response(404, {'error': 'Organization not found'})
    return response(200, {'orgID': org_id, **{k: org[k] for k in STORE_FIELDS if org.get(k)}})


def _delete(org_id, role):
    if role != 'owner':
        return response(403, {'error': 'Only the owner can delete the organization'})
    org = _org._orgs.get_item(Key={'orgID': org_id}).get('Item')
    if not org:
        return response(404, {'error': 'Organization not found'})
    if int(org.get('memberCount', 1)) > 1 or int(org.get('seatCount', 1)) > 1:
        return response(409, {'error': 'Remove other members and pending invites before deleting'})
    _org._orgs.update_item(
        Key={'orgID': org_id},
        UpdateExpression='SET deletedAt = :d',
        ExpressionAttributeValues={':d': datetime.now(timezone.utc).isoformat()})
    _org._members.delete_item(Key={'orgID': org_id, 'userID': org['ownerUserID']})
    return response(200, {'message': 'Organization deleted'})


def _transfer(event, org_id, user_id, role):
    if role != 'owner':
        return response(403, {'error': 'Only the owner can transfer ownership'})
    target = _org.normalize_email(json.loads(event.get('body') or '{}').get('userID'))
    if not target or target == user_id:
        return response(400, {'error': 'Provide a different member to transfer to'})
    if not _org.get_membership(org_id, target):
        return response(400, {'error': 'Target must be an active member'})
    # Atomic: promote target -> owner, demote current owner -> admin, point org at new owner.
    try:
        _client.transact_write_items(TransactItems=[
            {'Update': {
                'TableName': _org.MEMBERS_TABLE,
                'Key': {'orgID': {'S': org_id}, 'userID': {'S': target}},
                'UpdateExpression': 'SET #r = :owner',
                'ExpressionAttributeNames': {'#r': 'role'},
                'ExpressionAttributeValues': {':owner': {'S': 'owner'}},
                'ConditionExpression': 'attribute_exists(userID)'}},
            {'Update': {
                'TableName': _org.MEMBERS_TABLE,
                'Key': {'orgID': {'S': org_id}, 'userID': {'S': user_id}},
                'UpdateExpression': 'SET #r = :admin',
                'ExpressionAttributeNames': {'#r': 'role'},
                'ExpressionAttributeValues': {':admin': {'S': 'admin'}, ':owner': {'S': 'owner'}},
                'ConditionExpression': '#r = :owner'}},  # two transfers at once must not leave two owners
            {'Update': {
                'TableName': _org.ORGS_TABLE,
                'Key': {'orgID': {'S': org_id}},
                'UpdateExpression': 'SET ownerUserID = :o',
                'ExpressionAttributeValues': {':o': {'S': target}}}},
        ])
    except _client.exceptions.TransactionCanceledException:
        return response(409, {'error': 'Transfer failed — member state changed, retry'})
    return response(200, {'message': 'Ownership transferred', 'newOwner': target})


def _delete_account(event, user_id):
    body, err = _logging.json_body(event)
    if err:
        return err
    now = int(_time.time())
    attempts = _attempts.get_item(Key={'email': user_id}).get('Item') or {}
    if attempts.get('failCount', 0) >= MAX_FAILURES and attempts.get('ttl', now) >= now:
        return response(429, {'error': 'Too many attempts. Please wait 15 minutes.'})
    user = _org._users.get_item(Key={'Email': user_id}).get('Item')
    if not user:
        return response(401, {'error': 'Unauthorized'})
    # Same parameters as Node's scryptSync defaults in Authentication.mjs.
    given = hashlib.scrypt(str(body.get('password') or '').encode(), salt=user['salt'].encode(),
                           n=16384, r=8, p=1, dklen=64).hex()
    if not hmac.compare_digest(given, user['passwordHash']):
        _attempts.update_item(
            Key={'email': user_id},
            UpdateExpression='ADD failCount :one SET #ttl = if_not_exists(#ttl, :ttl)',
            ExpressionAttributeNames={'#ttl': 'ttl'},
            ExpressionAttributeValues={':one': 1, ':ttl': now + LOCKOUT_SECONDS})
        # 403, not 401: the web client signs the user out on a 401.
        return response(403, {'error': 'That password is not right.'})
    return close_account(user_id, body.get('eraseStores') or [])


def close_account(user_id, shown=None):
    """Atomically remove the login and every membership, and mark the user's own stores deleted.

    Removing the Users row fires CascadeDeleteUser, which erases the data. Use this, not a manual row delete, for
    deletion requests by email: a manual delete leaves the memberships and the store behind.
    `shown`: the stores the user was told would be erased; None skips that check.
    """
    # shortcut: one transaction holds 100 writes (about 49 stores per person); split it if anyone gets near that
    rows = _org._members.query(IndexName='userID-index', KeyConditionExpression=Key('userID').eq(user_id))['Items']
    orgs = _org._batch_get_orgs([m['orgID'] for m in rows])
    live = {k: o for k, o in orgs.items() if not o.get('deletedAt')}
    shared = [{'orgID': m['orgID'], 'name': live[m['orgID']].get('name', '')} for m in rows
              if m.get('role') == 'owner' and m['orgID'] in live and int(live[m['orgID']].get('memberCount', 1)) > 1]
    if shared:
        return response(409, {'error': 'Choose a new owner for your store first.', 'stores': shared})
    erased = {m['orgID'] for m in rows if m.get('role') == 'owner' and m['orgID'] in live}
    if shown is not None and not erased <= set(shown):
        return response(409, {'error': 'Your stores changed just now. Check the list and try again.'})

    now = datetime.now(timezone.utc).isoformat()
    writes = [{'Delete': {'TableName': _org.USERS_TABLE, 'Key': {'Email': {'S': user_id}},
                          'ConditionExpression': 'attribute_exists(Email)'}},
              # Names the account until CascadeDeleteUser has finished, so a failed erasure can be found and rerun.
              # Upper case: the login lockout writes lowercase keys, so it can never touch this row.
              {'Put': {'TableName': AUTH_ATTEMPTS_TABLE,
                       'Item': {'email': {'S': f'DELETING#{user_id}'}, 'startedAt': {'S': now}}}}]
    for m in rows:
        org_id, role = m['orgID'], m.get('role')
        writes.append({'Delete': {
            'TableName': _org.MEMBERS_TABLE, 'Key': {'orgID': {'S': org_id}, 'userID': {'S': user_id}},
            # A transfer or role change since the read above must not slip through.
            'ConditionExpression': '#r = :r', 'ExpressionAttributeNames': {'#r': 'role'},
            'ExpressionAttributeValues': {':r': {'S': role}}}})
        if org_id not in live:
            continue
        update = {'TableName': _org.ORGS_TABLE, 'Key': {'orgID': {'S': org_id}}}
        if role == 'owner':
            update.update(UpdateExpression='SET deletedAt = :d',
                          ConditionExpression='attribute_not_exists(memberCount) OR memberCount <= :one',
                          ExpressionAttributeValues={':d': {'S': now}, ':one': {'N': '1'}})
        else:
            update.update(UpdateExpression='ADD memberCount :neg, seatCount :neg',
                          ConditionExpression='attribute_exists(orgID)',
                          ExpressionAttributeValues={':neg': {'N': '-1'}})
        writes.append({'Update': update})
    try:
        _client.transact_write_items(TransactItems=writes)
    except _client.exceptions.TransactionCanceledException:
        return response(409, {'error': 'Your stores changed just now. Check the list and try again.'})
    return response(200, {'message': 'Account deleted'})
