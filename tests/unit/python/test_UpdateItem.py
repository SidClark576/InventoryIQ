"""AC3: both 412 responses carry the current item and its version as ETag."""
import json
import os
import sys
from decimal import Decimal

import pytest
from botocore.exceptions import ClientError
from moto import mock_aws

LAMBDA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '../../../lambda'))
ROW = {'itemID': 'i1', 'userID': 'a@b.co', 'name': 'Rice', 'quantity': Decimal(5),
       'price': Decimal('9.5'), 'version': Decimal(3)}


@pytest.fixture
def update_item(monkeypatch):
    for k, v in {'AWS_DEFAULT_REGION': 'us-east-1', 'AWS_ACCESS_KEY_ID': 'testing',
                 'AWS_SECRET_ACCESS_KEY': 'testing', 'LOG_STDOUT': '0'}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.syspath_prepend(LAMBDA_DIR)
    with mock_aws():
        for name in ('_logging', '_org', 'UpdateItem'):
            sys.modules.pop(name, None)
        import UpdateItem
        for name, key in (('InventoryIQ', 'itemID'), ('InventoryTransactions', 'transactionID')):
            UpdateItem.dynamodb.create_table(
                TableName=name, KeySchema=[{'AttributeName': key, 'KeyType': 'HASH'}],
                AttributeDefinitions=[{'AttributeName': key, 'AttributeType': 'S'}],
                BillingMode='PAY_PER_REQUEST')
        UpdateItem.table.put_item(Item=ROW)
        yield UpdateItem


def _event(version):
    return {'pathParameters': {'itemID': 'i1'}, 'body': json.dumps({'quantity': 6}),
            'headers': {'x-iq-user': 'a@b.co', 'if-match': str(version)}}


def _assert_conflict(res):
    assert res['statusCode'] == 412
    assert res['headers']['ETag'] == '3'
    item = json.loads(res['body'])['item']
    assert item['version'] == 3 and item['quantity'] == 5 and item['price'] == 9.5


def test_stale_version_412_returns_current_item(update_item):
    _assert_conflict(update_item.lambda_handler(_event(2), None))


def test_concurrent_412_returns_current_item(update_item, monkeypatch):
    def lost_race(**kw):
        raise ClientError({'Error': {'Code': 'TransactionCanceledException', 'Message': 'x'}}, 'TransactWriteItems')
    monkeypatch.setattr(update_item.ddb_client, 'transact_write_items', lost_race)
    _assert_conflict(update_item.lambda_handler(_event(3), None))


def _code(res):
    return json.loads(res['body']).get('code')


@pytest.mark.parametrize('field,value', [('quantity', -1), ('price', 'abc'), ('lowStockThreshold', 1.5)])
def test_bad_number_is_400_with_field(update_item, field, value):
    event = {**_event(3), 'body': json.dumps({field: value})}
    res = update_item.lambda_handler(event, None)
    assert res['statusCode'] == 400 and _code(res) == 'INVALID_FIELD'
    assert json.loads(res['body'])['field'] == field
    assert update_item.table.get_item(Key={'itemID': 'i1'})['Item']['version'] == 3


def test_bad_json_is_400(update_item):
    res = update_item.lambda_handler({**_event(3), 'body': '{bad'}, None)
    assert res['statusCode'] == 400 and _code(res) == 'INVALID_JSON'


def test_deleted_item_is_410_and_not_written(update_item, monkeypatch):
    update_item.table.update_item(Key={'itemID': 'i1'}, UpdateExpression='SET deletedAt = :d',
                                  ExpressionAttributeValues={':d': '2026-01-01T00:00:00+00:00'})
    calls = []
    monkeypatch.setattr(update_item.ddb_client, 'transact_write_items', lambda **kw: calls.append(kw))
    res = update_item.lambda_handler(_event(3), None)
    assert res['statusCode'] == 410 and _code(res) == 'ITEM_DELETED' and calls == []


def test_valid_update_keeps_integers(update_item):
    event = {**_event(3), 'body': json.dumps({'quantity': 6, 'price': '12.25', 'name': 'Rice 5kg'})}
    res = update_item.lambda_handler(event, None)
    assert res['statusCode'] == 200
    item = json.loads(res['body'])['item']
    assert type(item['quantity']) is int and type(item['version']) is int and item['price'] == 12.25
    row = update_item.table.get_item(Key={'itemID': 'i1'})['Item']
    assert row['name'] == 'Rice 5kg' and row['price'] == Decimal('12.25') and row['version'] == 4


@pytest.mark.parametrize('value,stored', [('2026-11-15', '2026-11-15'), ('', ''), (None, '')])
def test_expires_at_is_stored_or_cleared(update_item, value, stored):
    res = update_item.lambda_handler({**_event(3), 'body': json.dumps({'expiresAt': value})}, None)
    assert res['statusCode'] == 200
    assert update_item.table.get_item(Key={'itemID': 'i1'})['Item']['expiresAt'] == stored


@pytest.mark.parametrize('value', ['15/11/2026', 'soon', 20261115, '2026-02-30'])
def test_bad_expires_at_is_400_with_field(update_item, value):
    res = update_item.lambda_handler({**_event(3), 'body': json.dumps({'expiresAt': value})}, None)
    assert res['statusCode'] == 400 and _code(res) == 'INVALID_FIELD'
    assert json.loads(res['body'])['field'] == 'expiresAt'


def _adjust(update_item, delta, key='k1', **body):
    headers = {'x-iq-user': 'a@b.co', **({'idempotency-key': key} if key else {})}
    return update_item.lambda_handler({'pathParameters': {'itemID': 'i1'}, 'headers': headers,
                                       'body': json.dumps({'delta': delta, **body})}, None)


def _stock(update_item):
    item = update_item.table.get_item(Key={'itemID': 'i1'})['Item']
    rows = update_item.dynamodb.Table('InventoryTransactions').scan()['Items']
    return int(item['quantity']), int(item.get('version', 0)), sorted(int(r['quantityDelta']) for r in rows)


def test_two_phones_both_count(update_item):
    assert _adjust(update_item, -3, 'phone-a', notes='Used 3', at='2026-12-25T01:00:00Z')['statusCode'] == 200
    res = _adjust(update_item, 2, 'phone-b')
    assert json.loads(res['body'])['item']['quantity'] == 4 and res['headers']['ETag'] == '5'
    assert _stock(update_item) == (4, 5, [-3, 2])
    rows = update_item.dynamodb.Table('InventoryTransactions').scan()['Items']
    used = next(r for r in rows if r['notes'] == 'Used 3')
    assert used['changeType'] == 'stock_out' and used['madeAt'] == '2026-12-25T01:00:00Z'


def test_same_change_sent_again_applies_once(update_item):
    _adjust(update_item, -3)
    res = _adjust(update_item, -3)
    assert res['statusCode'] == 200 and json.loads(res['body'])['item']['quantity'] == 2
    assert _stock(update_item) == (2, 4, [-3])


def test_repeat_after_the_item_was_deleted_is_still_saved(update_item):
    _adjust(update_item, -3)
    update_item.table.delete_item(Key={'itemID': 'i1'})
    res = _adjust(update_item, -3)
    assert res['statusCode'] == 200 and json.loads(res['body']) == {'message': 'Already saved', 'item': None, 'applied': -3}


def test_stock_stops_at_zero_and_says_what_was_applied(update_item):
    for _ in range(2):
        assert json.loads(_adjust(update_item, -9)['body'])['applied'] == -5
    assert _stock(update_item) == (0, 4, [-5])


def test_item_from_before_versioning_can_be_adjusted(update_item):
    update_item.table.put_item(Item={k: v for k, v in ROW.items() if k != 'version'})
    assert _adjust(update_item, 1)['statusCode'] == 200
    assert _stock(update_item) == (6, 1, [1])


def test_adjust_retries_when_someone_else_saves_first(update_item, monkeypatch):
    real, calls = update_item.ddb_client.transact_write_items, []

    def other_phone_first(**kw):
        calls.append(kw)
        if len(calls) == 1:
            update_item.table.update_item(Key={'itemID': 'i1'}, UpdateExpression='SET quantity = :q, version = :v',
                                          ExpressionAttributeValues={':q': 10, ':v': 4})
        return real(**kw)
    monkeypatch.setattr(update_item.ddb_client, 'transact_write_items', other_phone_first)
    assert _adjust(update_item, -3)['statusCode'] == 200
    assert _stock(update_item) == (7, 5, [-3])


def test_adjust_that_keeps_losing_the_race_is_503(update_item, monkeypatch):
    def busy(**kw):
        raise ClientError({'Error': {'Code': 'TransactionCanceledException', 'Message': 'x'},
                           'CancellationReasons': [{'Code': 'TransactionConflict'}, {'Code': 'None'}]}, 'TransactWriteItems')
    monkeypatch.setattr(update_item.ddb_client, 'transact_write_items', busy)
    assert _adjust(update_item, -3)['statusCode'] == 503


@pytest.mark.parametrize('delta', [0, 1.5, '3', True, None, 10 ** 10])
def test_bad_delta_is_400(update_item, delta):
    res = _adjust(update_item, delta)
    assert res['statusCode'] == 400 and json.loads(res['body'])['field'] == 'delta'


def test_adjust_needs_a_key_and_short_text(update_item):
    assert _adjust(update_item, 1, key='')['statusCode'] == 400
    assert _adjust(update_item, 1, notes='x' * 501)['statusCode'] == 400
    assert _adjust(update_item, 1, at='x' * 501)['statusCode'] == 400
    assert _stock(update_item) == (5, 3, [])


def test_adjust_of_a_deleted_item_is_410(update_item):
    update_item.table.put_item(Item={**ROW, 'deletedAt': '2026-01-01T00:00:00+00:00'})
    assert _adjust(update_item, 1)['statusCode'] == 410


def test_adjust_of_someone_elses_item_is_403(update_item):
    update_item.table.put_item(Item={**ROW, 'userID': 'other@b.co'})
    assert _adjust(update_item, 1)['statusCode'] == 403


def _adjust_in_store(load, ddb, item, user='a@b.co', key='k1'):
    ddb.Table('InventoryIQ').put_item(Item={**ROW, **item})
    return load('UpdateItem').lambda_handler({
        'pathParameters': {'itemID': 'i1'}, 'body': json.dumps({'delta': 1}),
        'headers': {'x-iq-user': user, 'x-iq-org': 'o1', 'idempotency-key': key}}, None)


def _store_stock(ddb):
    item = ddb.Table('InventoryIQ').get_item(Key={'itemID': 'i1'})['Item']
    return int(item['quantity']), len(ddb.Table('InventoryTransactions').scan()['Items'])


def test_adjust_by_a_viewer_is_403_and_changes_nothing(load, ddb):
    ddb.Table('OrgMembers').put_item(Item={'orgID': 'o1', 'userID': 'v@b.co', 'role': 'viewer', 'status': 'active'})
    assert _adjust_in_store(load, ddb, {'orgID': 'o1'}, user='v@b.co')['statusCode'] == 403
    assert _store_stock(ddb) == (5, 0)


def test_adjust_of_another_stores_item_is_403_and_changes_nothing(load, ddb):
    assert _adjust_in_store(load, ddb, {'orgID': 'o2'})['statusCode'] == 403
    assert _store_stock(ddb) == (5, 0)


def test_same_key_from_another_user_is_a_new_change(load, ddb):
    ddb.Table('OrgMembers').put_item(Item={'orgID': 'o1', 'userID': 'c@b.co', 'role': 'editor', 'status': 'active'})
    assert _adjust_in_store(load, ddb, {'orgID': 'o1'})['statusCode'] == 200
    assert _store_stock(ddb) == (6, 1)
    res = _adjust_in_store(load, ddb, {'orgID': 'o1', 'quantity': 6, 'version': 4}, user='c@b.co')
    assert res['statusCode'] == 200 and json.loads(res['body'])['message'] == 'Item updated'
    assert _store_stock(ddb) == (7, 2)
