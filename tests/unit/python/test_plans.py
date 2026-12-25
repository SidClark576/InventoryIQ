"""Plan limits: 100 items and 2 seats on Free, enforced by the server, and all of it off until PLANS_ON=1."""
import json
import time

import boto3
import pytest

from conftest import HEADERS, _table

SOON, PAST = int(time.time()) + 86400, int(time.time()) - 10 * 86400


@pytest.fixture
def shop(load, ddb, monkeypatch):
    monkeypatch.setenv('PLANS_ON', '1')
    _table(ddb, 'Organizations', 'orgID')
    _table(ddb, 'IdempotencyKeys', 'key')

    def _shop(items=0, deleted=0, **org):
        ddb.Table('Organizations').put_item(Item={'orgID': 'o1', 'name': 'Shop', 'seatCount': 1, **org})
        with ddb.Table('InventoryIQ').batch_writer() as batch:
            for i in range(items + deleted):
                gone = {'deletedAt': '2099-01-01T00:00:00+00:00'} if i >= items else {}
                batch.put_item(Item={'itemID': f'i{i}', 'orgID': 'o1', 'userID': 'a@b.co', 'name': f'n{i}', **gone})
    return _shop


def add(load):
    return load('AddItem').lambda_handler({'headers': HEADERS, 'body': json.dumps({'name': 'Milo'})}, None)


def restore(load, item):
    return load('RestoreItem').lambda_handler({'headers': HEADERS, 'pathParameters': {'itemID': item}}, None)


def test_free_store_stops_at_100_items_and_deleted_ones_do_not_count(load, ddb, shop):
    shop(items=99, deleted=5)
    assert add(load)['statusCode'] == 201
    res = add(load)
    assert res['statusCode'] == 402 and json.loads(res['body'])['code'] == 'plan_limit'
    assert restore(load, 'i99')['statusCode'] == 402
    assert ddb.Table('InventoryIQ').scan(Select='COUNT')['Count'] == 105


@pytest.mark.parametrize('org,status', [
    ({'plan': 'pro', 'planExpiresAt': SOON}, 201),
    ({'plan': 'business', 'planExpiresAt': SOON}, 201),
    ({'plan': 'pro', 'planExpiresAt': PAST}, 402),
    ({'plan': 'pro'}, 402),
    ({'plan': 'gold', 'planExpiresAt': SOON}, 402),
])
def test_only_a_known_plan_that_has_not_run_out_lifts_the_limit(load, shop, org, status):
    shop(items=100, **org)
    assert add(load)['statusCode'] == status


def test_import_over_the_limit_writes_nothing(load, ddb, shop):
    shop(items=95)
    rows = [{'name': f'r{i}'} for i in range(6)]
    res = load('BulkImport').lambda_handler(
        {'httpMethod': 'POST', 'path': '/items/import', 'headers': HEADERS, 'body': json.dumps({'rows': rows})}, None)
    assert res['statusCode'] == 402
    assert ddb.Table('InventoryIQ').scan(Select='COUNT')['Count'] == 95


@pytest.mark.parametrize('org,seats', [({}, 2), ({'plan': 'pro', 'planExpiresAt': SOON}, 5),
                                       ({'plan': 'business', 'planExpiresAt': SOON}, 25)])
def test_seats_follow_the_plan(load, ddb, shop, org, seats):
    shop(**org)
    ddb.Table('OrgMembers').put_item(Item={'orgID': 'o1', 'userID': 'boss@b.co', 'role': 'owner', 'status': 'active'})
    invites = load('OrgInvites')
    codes = [invites.lambda_handler({
        'httpMethod': 'POST', 'path': '/orgs/o1/invites', 'pathParameters': {'id': 'o1'},
        'headers': {'x-iq-user': 'boss@b.co'}, 'body': json.dumps({'email': f'n{i}@b.co'})}, None)['statusCode']
        for i in range(seats)]
    assert codes == [201] * (seats - 1) + [409]  # the owner holds the first seat


def orgs(load):
    res = load('Orgs').lambda_handler({'httpMethod': 'GET', 'path': '/orgs', 'headers': HEADERS}, None)
    return json.loads(res['body'])['orgs'][0]


def test_org_list_carries_the_plan(load, ddb, shop):
    shop()
    assert orgs(load)['plan'] == {'id': 'free', 'items': 100, 'seats': 2}
    shop(plan='pro', planExpiresAt=SOON, planRenews=True, planToken='secret')
    row = orgs(load)
    assert row['plan'] == {'id': 'pro', 'items': None, 'seats': 5, 'expiresAt': SOON, 'renews': True}
    assert 'secret' not in json.dumps(row)


def test_switched_off_there_are_no_limits_and_no_plan(load, shop, monkeypatch):
    shop(items=100)
    monkeypatch.delenv('PLANS_ON')
    assert add(load)['statusCode'] == 201
    assert 'plan' not in orgs(load)


def test_uploaded_import_over_the_limit_fails_the_job_and_writes_nothing(load, ddb, shop):
    shop(items=99)
    s3 = boto3.client('s3')
    s3.create_bucket(Bucket='imports-test')
    s3.put_object(Bucket='imports-test', Key='uploads/a@b.co/j1.csv', Body=b'name\nRice\nMilo\n')
    ddb.Table('ImportJobs').put_item(Item={'jobId': 'j1', 'userID': 'a@b.co', 'orgID': 'o1', 'status': 'pending'})
    load('BulkImportAsync').lambda_handler(
        {'Records': [{'s3': {'bucket': {'name': 'imports-test'}, 'object': {'key': 'uploads/a@b.co/j1.csv'}}}]}, None)
    job = ddb.Table('ImportJobs').get_item(Key={'jobId': 'j1'})['Item']
    assert job['status'] == 'failed' and 'Free plan' in job['errors'][0]['message']
    assert ddb.Table('InventoryIQ').scan(Select='COUNT')['Count'] == 99


def test_with_plans_on_an_item_needs_a_store(load, ddb, shop):
    shop()
    res = load('AddItem').lambda_handler({'headers': {'x-iq-user': 'a@b.co'}, 'body': json.dumps({'name': 'Milo'})}, None)
    assert res['statusCode'] == 400
    assert ddb.Table('InventoryIQ').scan(Select='COUNT')['Count'] == 0


def test_a_failed_payment_is_shown(load, shop):
    shop(planToken='held')
    assert orgs(load)['plan'] == {'id': 'free', 'items': 100, 'seats': 2, 'paymentProblem': True}


@pytest.mark.parametrize('org,status', [({}, 409), ({'plan': 'pro', 'planExpiresAt': SOON}, 200)])
def test_an_old_invite_cannot_pass_a_smaller_plan(load, ddb, shop, org, status):
    shop(memberCount=2, **org)
    invites = load('OrgInvites')
    ddb.Table('Users').put_item(Item={'Email': 'new@b.co'})
    ddb.Table('OrgInvites').put_item(Item={'inviteTokenHash': invites._hash('tok'), 'orgID': 'o1', 'email': 'new@b.co',
                                           'role': 'editor', 'status': 'pending', 'expiresAt': SOON})
    res = invites.lambda_handler({'httpMethod': 'POST', 'path': '/org-invites/tok/accept', 'pathParameters': {'token': 'tok'},
                                  'headers': {'x-iq-user': 'new@b.co'}}, None)
    assert res['statusCode'] == status
