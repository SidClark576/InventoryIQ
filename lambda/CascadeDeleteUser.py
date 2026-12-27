"""DynamoDB Streams trigger on Users REMOVE: erases a deleted account's data.

Orgs.close_account has already removed the memberships and stamped `deletedAt` on the stores the user owned.
Those stores are erased here. Stock in other people's stores stays, with this user's email removed.
Every step can run twice: a failure is raised, so the stream retries and then sends the record to the DLQ. The DLQ
message does not name the user: the `DELETING#<email>` rows left in AuthAttempts do. To rerun one, invoke this with
that email and its `startedAt` (epoch seconds) as ApproximateCreationDateTime.
"""
import os
from datetime import datetime, timezone
import boto3
from boto3.dynamodb.conditions import Attr, Key
import _logging
import _org

FUNCTION_NAME = 'CascadeDeleteUser'

dynamodb = boto3.resource('dynamodb')
_client = boto3.client('dynamodb')
_items = dynamodb.Table(os.environ.get('DYNAMODB_TABLE', 'InventoryIQ'))
_transactions = dynamodb.Table(os.environ.get('TRANSACTIONS_TABLE', 'InventoryTransactions'))
_sessions = dynamodb.Table(os.environ.get('SESSIONS_TABLE', 'Sessions'))
_auth_attempts = dynamodb.Table(os.environ.get('AUTH_ATTEMPTS_TABLE', 'AuthAttempts'))
_password_resets = dynamodb.Table(os.environ.get('PASSWORD_RESETS_TABLE', 'PasswordResets'))


def _scan(table, filter_expr):
    kwargs = {'FilterExpression': filter_expr}
    while True:
        res = table.scan(**kwargs)
        yield from res.get('Items', [])
        if 'LastEvaluatedKey' not in res:
            return
        kwargs['ExclusiveStartKey'] = res['LastEvaluatedKey']


def _delete(table, rows, *keys):
    with table.batch_writer() as batch:
        for row in rows:
            batch.delete_item(Key={k: row[k] for k in keys})
    return len(rows)


def _erase_or_unname(table, rows, key, email, before):
    """Rows with no store were private: delete. Rows in a store stay with it, minus the email."""
    # A new account with the same email may exist by now: leave everything newer than the deletion alone.
    rows = [r for r in rows if str(r.get('createdAt', ''))[:19] <= before]
    _delete(table, [r for r in rows if not r.get('orgID')], key)
    for row in (r for r in rows if r.get('orgID')):
        # Remove, never a placeholder name: userID-index serves rows by name, and anyone could register that name.
        names = 'REMOVE userID, deletedBy' if row.get('deletedBy') == email else 'REMOVE userID'
        try:
            table.update_item(Key={key: row[key]}, UpdateExpression=names, ConditionExpression='userID = :me',
                              ExpressionAttributeValues={':me': email})
        except table.meta.client.exceptions.ConditionalCheckFailedException:
            pass  # already done, or deleted while the index still listed it
    return len(rows)


def own_stores(email, _before):
    orgs = list(_scan(_org._orgs, Attr('ownerUserID').eq(email) & Attr('deletedAt').exists()))
    for org in orgs:
        org_id = org['orgID']
        _delete(_items, _org.query_gsi(_items, 'orgID-index', 'orgID', org_id), 'itemID')
        _delete(_transactions, _org.query_gsi(_transactions, 'orgID-index', 'orgID', org_id), 'transactionID')
        _delete(_org._invites, _org.query_gsi(_org._invites, 'orgID-index', 'orgID', org_id), 'inviteTokenHash')
        _delete(_org._members, _org._members.query(KeyConditionExpression=Key('orgID').eq(org_id))['Items'],
                'orgID', 'userID')
        _org._orgs.delete_item(Key={'orgID': org_id})  # last: a retry finds the store through this row
    return len(orgs)


def items(email, before):
    _items.delete_item(Key={'itemID': f'alert_meta#{email}'})  # LowItemInsight's cooldown marker
    return _erase_or_unname(_items, _org.query_gsi(_items, 'userID-index', 'userID', email), 'itemID', email, before)


def transactions(email, before):
    rows = list(_scan(_transactions, Attr('userID').eq(email)))
    return _erase_or_unname(_transactions, rows, 'transactionID', email, before)


def memberships(email, before):
    """One that close_account missed: userID-index can lag behind an invite accepted just before the deletion."""
    rows = [m for m in _org.query_gsi(_org._members, 'userID-index', 'userID', email)
            if m.get('role') != 'owner' and str(m.get('joinedAt', ''))[:19] <= before]
    for row in rows:
        key = {'orgID': {'S': row['orgID']}}
        _client.transact_write_items(TransactItems=[
            {'Delete': {'TableName': _org.MEMBERS_TABLE, 'Key': {**key, 'userID': {'S': email}},
                        'ConditionExpression': 'attribute_exists(userID)'}},
            {'Update': {'TableName': _org.ORGS_TABLE, 'Key': key,
                        'UpdateExpression': 'ADD memberCount :neg, seatCount :neg',
                        'ConditionExpression': 'attribute_exists(orgID)',
                        'ExpressionAttributeValues': {':neg': {'N': '-1'}}}},
        ])
    return len(rows)


def invites(email, before):
    rows = [r for r in _org.query_gsi(_org._invites, 'email-index', 'email', email)
            if str(r.get('createdAt', ''))[:19] <= before]
    for row in rows:
        key = {'inviteTokenHash': row['inviteTokenHash']}
        if row.get('status') != 'pending' or 'Item' not in _org._orgs.get_item(Key={'orgID': row['orgID']}):
            _org._invites.delete_item(Key=key)
            continue
        # A pending invite holds a seat: give it back in the same write.
        _client.transact_write_items(TransactItems=[
            {'Delete': {'TableName': _org.INVITES_TABLE, 'Key': {'inviteTokenHash': {'S': row['inviteTokenHash']}},
                        'ConditionExpression': '#s = :pending', 'ExpressionAttributeNames': {'#s': 'status'},
                        'ExpressionAttributeValues': {':pending': {'S': 'pending'}}}},
            {'Update': {'TableName': _org.ORGS_TABLE, 'Key': {'orgID': {'S': row['orgID']}},
                        'UpdateExpression': 'ADD seatCount :neg', 'ConditionExpression': 'attribute_exists(orgID)',
                        'ExpressionAttributeValues': {':neg': {'N': '-1'}}}},
        ])
    return len(rows)


def sessions(email, _before):
    return _delete(_sessions, _org.query_gsi(_sessions, 'userID-index', 'userID', email), 'sessionToken')


def auth_records(email, _before):
    _auth_attempts.delete_item(Key={'email': email})
    return _delete(_password_resets, list(_scan(_password_resets, Attr('userID').eq(email))), 'resetToken')


STEPS = (own_stores, items, transactions, memberships, invites, sessions, auth_records)


def lambda_handler(event, context):
    failed = []
    for record in event.get('Records', []):
        if record.get('eventName') != 'REMOVE':
            continue
        data = record.get('dynamodb', {})
        email = data.get('OldImage', {}).get('Email', {}).get('S')
        if not email:
            continue
        # Required: guessing "now" on a late rerun would erase a new account with the same email.
        before = datetime.fromtimestamp(data['ApproximateCreationDateTime'], timezone.utc).isoformat()[:19]
        done = len(failed)
        for step in STEPS:
            try:
                count = step(email, before)
                # Never log the raw email (PII): hashed user ID only.
                _logging.log_json(function=FUNCTION_NAME, userID_hash=_logging.hash_user(email),
                                  step=step.__name__, count=count)
            except Exception as e:
                _logging.capture_error(e, event=event, step=step.__name__)
                failed.append(step.__name__)
        if len(failed) == done:
            _auth_attempts.delete_item(Key={'email': f'DELETING#{email}'})
    if failed:
        raise RuntimeError(f"account deletion incomplete: {', '.join(failed)}")
    return {'statusCode': 200, 'body': 'Cascade delete completed successfully'}
