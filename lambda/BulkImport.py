"""CSV import: POST /items/import {rows} -> {inserted, failed, errors}. The app sends a file in batches of up to 100 rows."""
import json
import os
import time as _time
import uuid
from datetime import datetime, timezone
import boto3
from botocore.exceptions import ClientError
import _logging
import _org

FUNCTION_NAME = 'BulkImport'

TABLE = os.environ.get('DYNAMODB_TABLE', 'InventoryIQ')
TX_TABLE = os.environ.get('TRANSACTIONS_TABLE', 'InventoryTransactions')

MAX_ROWS = 100
CHUNK_SIZE = 25
CONFLICT_PAUSE = 0.5
# (column, whole number?, what the error says)
NUMBERS = (('quantity', True, 'must be a whole number, 0 or more'),
           ('price', False, 'must be a number, 0 or more'),
           ('lowStockThreshold', True, 'must be a whole number, 0 or more'))

dynamodb = boto3.resource('dynamodb')
ddb_client = boto3.client('dynamodb')
serializer = boto3.dynamodb.types.TypeSerializer()
response = _logging.response


def lambda_handler(event, context):
    t0 = _time.time()
    try:
        res = _handle(event)
    except Exception as e:
        _logging.capture_error(e, event=event)
        res = response(500, _logging.INTERNAL_ERROR)
    _logging.log_json(
        event=event,
        function=FUNCTION_NAME,
        latency_ms=(_time.time() - t0) * 1000,
        status=res.get('statusCode'),
        is_error=res.get('statusCode', 200) >= 500,
    )
    return res


def _handle(event):
    headers = event.get('headers') or {}
    ctx, err = _org.require_member(headers, minimum='editor')
    if err:
        return err
    body, err = _logging.json_body(event)
    if err:
        return err
    rows = body.get('rows')
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        return response(400, {'error': "'rows' must be a list of rows"})
    if len(rows) > MAX_ROWS:
        return response(413, {'error': f'Send at most {MAX_ROWS} rows at a time'})

    valid, errors = [], []
    for number, row in enumerate(rows, start=1):
        fields, problem = _parse_row(row)
        if problem:
            errors.append({'row': number, **problem})
        else:
            valid.append((number, fields))

    batch = _org.header(headers, 'idempotency-key') or str(uuid.uuid4())
    table = dynamodb.Table(TABLE)
    # Blocked before anything is written. A repeated batch passed this the first time and would now count its own items.
    err = _org.over_item_limit(table, ctx['org_id'], len(valid))
    if err and not (valid and table.get_item(Key={'itemID': _item_id(ctx, batch, valid[0][0])}).get('Item')):
        return err

    timestamp = datetime.now(timezone.utc).isoformat()
    inserted = 0
    for start in range(0, len(valid), CHUNK_SIZE):
        chunk = valid[start:start + CHUNK_SIZE]
        try:
            _write_chunk(chunk, ctx, batch, timestamp)
            inserted += len(chunk)
        except Exception as e:
            _logging.capture_error(e, event=event, step='write_chunk')
            errors += [{'row': number, 'field': 'item', 'message': "couldn't be saved"} for number, _ in chunk]
    return response(200, {'inserted': inserted, 'failed': len(errors), 'errors': errors})


def _parse_row(row):
    """(item fields, None) or (None, {field, message}). Blank numbers count as 0."""
    def text(column):
        return str(row.get(column) if row.get(column) is not None else '').strip()

    if not text('name'):
        return None, {'field': 'name', 'message': 'is required'}
    fields = {'name': text('name'), 'category': text('category') or 'Uncategorized', 'barcode': text('barcode')}
    for column, whole, message in NUMBERS:
        value, err = _logging.number_field({column: text(column) or 0}, column, whole)
        if err:
            return None, {'field': column, 'message': message}
        fields[column] = value
    return fields, None


def _item_id(ctx, batch, number):
    """The same batch sent again gets the same ids, so a retry after a lost answer can't add items twice."""
    return str(uuid.uuid5(uuid.NAMESPACE_OID, '|'.join((ctx['org_id'], ctx['user_id'], batch, str(number)))))


def _write_chunk(chunk, ctx, batch, timestamp):
    """Writes up to 25 items with their activity rows, all or nothing."""
    org = {'orgID': ctx['org_id']} if ctx['org_id'] else {}
    puts = []
    for number, fields in chunk:
        item_id = _item_id(ctx, batch, number)
        item = {'itemID': item_id, 'userID': ctx['user_id'], 'description': '', 'supplierID': '', 'expiresAt': '',
                'version': 1, 'createdAt': timestamp, 'updatedAt': timestamp, **fields, **org}
        tx = {'transactionID': str(uuid.uuid4()), 'itemID': item_id, 'itemName': fields['name'],
              'userID': ctx['user_id'], 'changeType': 'create', 'quantityBefore': 0,
              'quantityAfter': fields['quantity'], 'quantityDelta': fields['quantity'],
              'notes': 'Imported', 'createdAt': timestamp, **org}
        puts += [{'Put': {'TableName': TABLE, 'Item': _serialize(item),
                          'ConditionExpression': 'attribute_not_exists(itemID)'}},
                 {'Put': {'TableName': TX_TABLE, 'Item': _serialize(tx)}}]
    for last in (False, True):
        try:
            ddb_client.transact_write_items(TransactItems=puts)
            return
        except ClientError as e:
            reasons = {r.get('Code') for r in e.response.get('CancellationReasons', [])}
            if 'ConditionalCheckFailed' in reasons:
                return  # an earlier try already saved this chunk
            if last or 'TransactionConflict' not in reasons:
                raise
            _time.sleep(CONFLICT_PAUSE)  # the same batch is still being saved by an earlier try


def _serialize(row):
    return {k: serializer.serialize(v) for k, v in row.items()}
