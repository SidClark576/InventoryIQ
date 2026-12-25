"""POST /account/delete (Orgs) and the CascadeDeleteUser stream job: only the person's own data goes."""
import hashlib
import json
import time

import pytest

from conftest import _table

ME, BOSS = 'me@b.co', 'boss@b.co'
PASSWORD = 'Correct1horse'
BEFORE, AFTER = '2026-01-01T00:00:00+00:00', '2099-01-01T00:00:00+00:00'


@pytest.fixture
def world(ddb):
    """ME owns `mine` alone and is an editor in BOSS's `shared` store."""
    _table(ddb, 'Organizations', 'orgID')
    _table(ddb, 'Sessions', 'sessionToken', gsis=('userID',))
    _table(ddb, 'PasswordResets', 'resetToken')
    salt = 'ab' * 16
    ddb.Table('Users').put_item(Item={'Email': ME, 'salt': salt, 'passwordHash': hashlib.scrypt(
        PASSWORD.encode(), salt=salt.encode(), n=16384, r=8, p=1, dklen=64).hex()})
    put(ddb, 'Organizations',
        {'orgID': 'mine', 'name': 'Mine', 'ownerUserID': ME, 'memberCount': 1, 'seatCount': 1},
        {'orgID': 'shared', 'name': 'Shared', 'ownerUserID': BOSS, 'memberCount': 2, 'seatCount': 3})
    put(ddb, 'OrgMembers',
        {'orgID': 'mine', 'userID': ME, 'role': 'owner', 'status': 'active'},
        {'orgID': 'shared', 'userID': BOSS, 'role': 'owner', 'status': 'active'},
        {'orgID': 'shared', 'userID': ME, 'role': 'editor', 'status': 'active'})
    return ddb


def put(ddb, table, *rows):
    for row in rows:
        ddb.Table(table).put_item(Item=row)


def ids(ddb, table, key):
    return {row[key] for row in ddb.Table(table).scan()['Items']}


def row(ddb, table, **key):
    return ddb.Table(table).get_item(Key=key).get('Item')


def ask(orgs, password=PASSWORD, shown=('mine',)):
    res = orgs.lambda_handler({'httpMethod': 'POST', 'path': '/account/delete', 'headers': {'x-iq-user': ME},
                               'body': json.dumps({'password': password, 'eraseStores': list(shown)})}, None)
    return res['statusCode'], json.loads(res['body'])


def cascade(load, at=None):
    record = {'eventName': 'REMOVE', 'dynamodb': {'OldImage': {'Email': {'S': ME}},
                                                  'ApproximateCreationDateTime': at or time.time()}}
    return load('CascadeDeleteUser').lambda_handler({'Records': [record]}, None)


def test_wrong_password_deletes_nothing_and_locks_after_five(world, load):
    orgs = load('Orgs')
    for _ in range(5):
        assert ask(orgs, 'nope')[0] == 403
    assert ask(orgs)[0] == 429
    assert row(world, 'Users', Email=ME) and row(world, 'OrgMembers', orgID='mine', userID=ME)


def test_delete_closes_own_store_and_leaves_the_shared_one(world, load):
    assert ask(load('Orgs'))[0] == 200
    assert not row(world, 'Users', Email=ME)
    assert row(world, 'Organizations', orgID='mine')['deletedAt']
    assert ids(world, 'OrgMembers', 'userID') == {BOSS, 'a@b.co'}
    shared = row(world, 'Organizations', orgID='shared')
    assert (shared['memberCount'], shared['seatCount'], shared.get('deletedAt')) == (1, 2, None)
    assert ask(load('Orgs'))[0] == 401


def test_owner_with_staff_must_hand_over_first(world, load):
    world.Table('Organizations').update_item(Key={'orgID': 'mine'}, UpdateExpression='SET memberCount = :n',
                                             ExpressionAttributeValues={':n': 2})
    status, body = ask(load('Orgs'))
    assert status == 409 and body['stores'] == [{'orgID': 'mine', 'name': 'Mine'}]
    assert row(world, 'Users', Email=ME) and row(world, 'OrgMembers', orgID='shared', userID=ME)


def test_someone_joining_mid_delete_cancels_it(world, load, monkeypatch):
    orgs = load('Orgs')
    stale = orgs._org._batch_get_orgs(['mine', 'shared'])
    world.Table('Organizations').update_item(Key={'orgID': 'mine'}, UpdateExpression='SET memberCount = :n',
                                             ExpressionAttributeValues={':n': 2})
    monkeypatch.setattr(orgs._org, '_batch_get_orgs', lambda _ids: stale)
    assert ask(orgs)[0] == 409
    assert row(world, 'Users', Email=ME) and row(world, 'OrgMembers', orgID='shared', userID=ME)


def test_cascade_erases_own_data_and_keeps_shared_stock(world, load):
    put(world, 'InventoryIQ',
        {'itemID': 'own', 'orgID': 'mine', 'userID': ME, 'createdAt': BEFORE},
        {'itemID': 'old-style', 'userID': ME, 'createdAt': BEFORE},
        {'itemID': 'team', 'orgID': 'shared', 'userID': ME, 'deletedBy': ME, 'createdAt': BEFORE, 'quantity': 7},
        {'itemID': 'boss', 'orgID': 'shared', 'userID': BOSS, 'createdAt': BEFORE},
        {'itemID': f'alert_meta#{ME}', 'userID': '__system__'})
    put(world, 'InventoryTransactions',
        {'transactionID': 'own', 'orgID': 'mine', 'userID': ME, 'createdAt': BEFORE},
        {'transactionID': 'team', 'orgID': 'shared', 'userID': ME, 'createdAt': BEFORE},
        {'transactionID': 'boss', 'orgID': 'shared', 'userID': BOSS, 'createdAt': BEFORE})
    put(world, 'OrgInvites',
        {'inviteTokenHash': 'to-me', 'orgID': 'shared', 'email': ME, 'status': 'pending', 'createdAt': BEFORE},
        {'inviteTokenHash': 'from-mine', 'orgID': 'mine', 'email': 'x@b.co', 'status': 'pending', 'createdAt': BEFORE})
    put(world, 'Sessions', {'sessionToken': 's', 'userID': ME})
    put(world, 'PasswordResets', {'resetToken': 'r', 'userID': ME})
    assert ask(load('Orgs'))[0] == 200

    for _ in range(2):  # the stream may deliver a record twice
        cascade(load)
        assert ids(world, 'InventoryIQ', 'itemID') == {'team', 'boss'}
        assert ids(world, 'InventoryTransactions', 'transactionID') == {'team', 'boss'}
        assert ids(world, 'Organizations', 'orgID') == {'shared'}
        assert row(world, 'Organizations', orgID='shared')['seatCount'] == 1  # 3 - my seat - my invite's seat
        for table in ('OrgInvites', 'Sessions', 'PasswordResets', 'AuthAttempts'):  # AuthAttempts: no marker left
            assert world.Table(table).scan()['Items'] == [], table
    team = row(world, 'InventoryIQ', itemID='team')
    assert 'userID' not in team and 'deletedBy' not in team and team['quantity'] == 7
    everything = [world.Table(t).scan()['Items'] for t in ('InventoryIQ', 'InventoryTransactions', 'Organizations',
                                                           'OrgMembers')]
    assert ME not in str(everything)


def test_cascade_spares_a_new_account_with_the_same_email(world, load):
    assert ask(load('Orgs'))[0] == 200
    put(world, 'Organizations', {'orgID': 'new', 'ownerUserID': ME, 'memberCount': 1, 'seatCount': 1})
    put(world, 'OrgMembers', {'orgID': 'new', 'userID': ME, 'role': 'owner', 'status': 'active'})
    put(world, 'InventoryIQ', {'itemID': 'new', 'orgID': 'new', 'userID': ME, 'createdAt': AFTER})
    put(world, 'InventoryTransactions', {'transactionID': 'new', 'orgID': 'new', 'userID': ME, 'createdAt': AFTER})
    cascade(load)
    assert row(world, 'InventoryIQ', itemID='new')['userID'] == ME
    assert row(world, 'InventoryTransactions', transactionID='new')['userID'] == ME
    assert row(world, 'OrgMembers', orgID='new', userID=ME) and row(world, 'Organizations', orgID='new')


def test_cascade_failure_is_raised_so_the_stream_retries(world, load, monkeypatch):
    mod = load('CascadeDeleteUser')
    put(world, 'Sessions', {'sessionToken': 's', 'userID': ME})

    def broken(*_):
        raise RuntimeError('table down')
    monkeypatch.setattr(mod, 'STEPS', (broken, *mod.STEPS))
    record = {'eventName': 'REMOVE', 'dynamodb': {'OldImage': {'Email': {'S': ME}},
                                                  'ApproximateCreationDateTime': time.time()}}
    with pytest.raises(RuntimeError):
        mod.lambda_handler({'Records': [record]}, None)
    assert world.Table('Sessions').scan()['Items'] == []  # the other steps still ran


def test_unfinished_erasure_stays_named_until_it_succeeds(world, load, monkeypatch):
    marker = {'email': f'DELETING#{ME}'}
    assert ask(load('Orgs'))[0] == 200
    assert row(world, 'AuthAttempts', **marker)
    mod = load('CascadeDeleteUser')
    monkeypatch.setattr(mod, 'STEPS', (*mod.STEPS, lambda *_: 1 / 0))
    with pytest.raises(RuntimeError):
        mod.lambda_handler({'Records': [{'eventName': 'REMOVE', 'dynamodb': {'OldImage': {'Email': {'S': ME}},
                                                  'ApproximateCreationDateTime': time.time()}}]}, None)
    assert row(world, 'AuthAttempts', **marker)
    cascade(load)
    assert not row(world, 'AuthAttempts', **marker)


def test_store_the_user_was_not_shown_is_never_erased(world, load):
    assert ask(load('Orgs'), shown=())[0] == 409
    assert row(world, 'Users', Email=ME) and not row(world, 'Organizations', orgID='mine').get('deletedAt')


def test_two_transfers_at_once_leave_one_owner(world, load):
    orgs = load('Orgs')
    put(world, 'OrgMembers', {'orgID': 'mine', 'userID': BOSS, 'role': 'editor', 'status': 'active'},
        {'orgID': 'mine', 'userID': 'a@b.co', 'role': 'editor', 'status': 'active'})
    # Both requests read the caller's role as owner before either wrote.
    codes = [orgs._transfer({'body': json.dumps({'userID': to})}, 'mine', ME, 'owner')['statusCode']
             for to in (BOSS, 'a@b.co')]
    assert codes == [200, 409]
    members = world.Table('OrgMembers').scan()['Items']
    assert [m['userID'] for m in members if m['orgID'] == 'mine' and m['role'] == 'owner'] == [BOSS]


def test_deleted_account_cannot_join_a_store(world, load):
    put(world, 'Organizations', {'orgID': 'other', 'ownerUserID': BOSS, 'memberCount': 1, 'seatCount': 2})
    invites = load('OrgInvites')
    put(world, 'OrgInvites', {'inviteTokenHash': invites._hash('t'), 'orgID': 'other', 'email': ME, 'role': 'admin',
                              'status': 'pending', 'expiresAt': 4102444800, 'createdAt': BEFORE})
    assert ask(load('Orgs'))[0] == 200
    assert invites._accept('t', ME)['statusCode'] == 409
    assert not row(world, 'OrgMembers', orgID='other', userID=ME)


def test_cascade_removes_a_membership_the_index_was_late_to_show(world, load):
    assert ask(load('Orgs'))[0] == 200
    put(world, 'OrgMembers', {'orgID': 'shared', 'userID': ME, 'role': 'admin', 'status': 'active', 'joinedAt': BEFORE})
    for _ in range(2):
        cascade(load)
    assert not row(world, 'OrgMembers', orgID='shared', userID=ME)
    shared = row(world, 'Organizations', orgID='shared')
    assert (shared['memberCount'], shared['seatCount']) == (0, 1)


def test_invite_to_a_deleted_store_cannot_be_accepted(world, load):
    invites = load('OrgInvites')
    put(world, 'OrgInvites', {'inviteTokenHash': invites._hash('t'), 'orgID': 'mine', 'email': 'a@b.co',
                              'role': 'viewer', 'status': 'pending', 'expiresAt': 4102444800})
    assert ask(load('Orgs'))[0] == 200
    res = invites._accept('t', 'a@b.co')
    assert res['statusCode'] == 409 and not row(world, 'OrgMembers', orgID='mine', userID='a@b.co')
