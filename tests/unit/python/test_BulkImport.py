"""CSV import: rows become items with activity, bad rows are named, a repeated batch adds nothing."""
import json
from decimal import Decimal

import pytest
from botocore.exceptions import ClientError

from conftest import HEADERS


@pytest.fixture
def send(load):
    def _send(rows, key=None, **headers):
        event = {'httpMethod': 'POST', 'path': '/items/import', 'body': json.dumps({'rows': rows}),
                 'headers': {**HEADERS, **headers, **({'idempotency-key': key} if key else {})}}
        res = load('BulkImport').lambda_handler(event, None)
        return res['statusCode'], json.loads(res['body'])
    return _send


def rows_of(ddb, table):
    return ddb.Table(table).scan()['Items']


def test_a_row_becomes_an_item_with_activity(send, ddb):
    row = {'name': ' Rice ', 'category': '', 'quantity': '5', 'price': '9.50', 'lowStockThreshold': '', 'barcode': '480'}
    assert send([row]) == (200, {'inserted': 1, 'failed': 0, 'errors': []})
    item, tx = rows_of(ddb, 'InventoryIQ')[0], rows_of(ddb, 'InventoryTransactions')[0]
    assert (item['name'], item['category'], item['barcode'], item['orgID'], item['userID']) == ('Rice', 'Uncategorized', '480', 'o1', 'a@b.co')
    assert (item['quantity'], item['price'], item['lowStockThreshold'], item['version']) == (5, Decimal('9.5'), 0, 1)
    assert (tx['itemID'], tx['orgID'], tx['changeType'], tx['quantityDelta']) == (item['itemID'], 'o1', 'create', 5)


def test_bad_rows_are_named_and_good_ones_still_go_in(send, ddb):
    status, body = send([{'name': 'Rice'}, {'name': ' '}, {'name': 'a', 'quantity': '1.5'}, {'name': 'b', 'price': 'nan'},
                         {'name': 'c', 'lowStockThreshold': '-1'}, {'name': 'd', 'quantity': '1e999999999'}])
    assert (status, body['inserted'], body['failed']) == (200, 1, 5)
    assert [(e['row'], e['field']) for e in body['errors']] == [
        (2, 'name'), (3, 'quantity'), (4, 'price'), (5, 'lowStockThreshold'), (6, 'quantity')]
    assert [i['name'] for i in rows_of(ddb, 'InventoryIQ')] == ['Rice']


def test_the_same_batch_twice_adds_items_once(send, ddb):
    rows = [{'name': f'r{i}'} for i in range(60)]
    assert send(rows, key='k1') == send(rows, key='k1') == (200, {'inserted': 60, 'failed': 0, 'errors': []})
    assert len(rows_of(ddb, 'InventoryIQ')) == len(rows_of(ddb, 'InventoryTransactions')) == 60
    send(rows[:1], key='k2')
    assert len(rows_of(ddb, 'InventoryIQ')) == 61


def test_a_repeat_that_meets_the_first_try_still_saving_waits(load, ddb, monkeypatch):
    mod = load('BulkImport')
    monkeypatch.setattr(mod, 'CONFLICT_PAUSE', 0)
    answers = ['TransactionConflict', 'ConditionalCheckFailed']

    def busy(**_):
        raise ClientError({'Error': {'Code': 'TransactionCanceledException'}, 'CancellationReasons': [{'Code': answers.pop(0)}]}, 'x')
    monkeypatch.setattr(mod, 'ddb_client', type('Fake', (), {'transact_write_items': staticmethod(busy)}))
    res = mod.lambda_handler({'headers': HEADERS, 'body': json.dumps({'rows': [{'name': 'Rice'}]})}, None)
    assert json.loads(res['body']) == {'inserted': 1, 'failed': 0, 'errors': []} and answers == []


def test_a_failed_write_is_reported_per_row(load, send, ddb):
    ddb.Table('InventoryTransactions').delete()
    status, body = send([{'name': 'Rice'}, {'name': 'Milo'}])
    assert (status, body['inserted'], [e['row'] for e in body['errors']]) == (200, 0, [1, 2])
    assert rows_of(ddb, 'InventoryIQ') == []


@pytest.mark.parametrize('rows,status', [([{'name': 'x'}] * 101, 413), ('x', 400), (['x'], 400), (None, 400)])
def test_unusable_batches_are_refused(send, ddb, rows, status):
    assert send(rows)[0] == status
    assert rows_of(ddb, 'InventoryIQ') == []


def test_only_editors_and_up_can_import(send, ddb):
    ddb.Table('OrgMembers').put_item(Item={'orgID': 'o1', 'userID': 'v@b.co', 'role': 'viewer', 'status': 'active'})
    assert send([{'name': 'x'}], **{'x-iq-user': 'v@b.co'})[0] == 403
    assert send([{'name': 'x'}], **{'x-iq-user': 'stranger@b.co'})[0] == 403
